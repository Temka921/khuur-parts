// The web version of the desktop app's processing: separates a song and finds its notes, inside the visitor's browser.
// The separating follows app/separate.py; the note finding is the same Python, run by Pyodide.
const ORT = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/';
const PYODIDE = 'https://cdn.jsdelivr.net/pyodide/v314.0.8/full/';
const MODEL = 'https://huggingface.co/StemSplitio/htdemucs-6s-onnx/resolve/49df9b6989cf2150840ea65b0bef77a2e471b678/htdemucs_6s_fp16weights.onnx';
const EARS = 'https://huggingface.co/Xenova/clap-htsat-unfused/resolve/c28f2883575e590e04d3146ff0713c2448d691ba/onnx/audio_model_quantized.onnx';
const WINDOW = 343980, STRIDE = WINDOW - WINDOW / 4, RATE = 44100, HEADROOM = 0.7;
// The model answers drums, bass, other, vocals, guitar, piano. The khuur is spread over "other" and "piano". The sixth
// channel, for other sounds, is filled by app/listen.py.
const CHANNELS = [[2, 5], [4], [1], [0], [3], []];

const say = (step, done = 0) => postMessage({ step, done });
let ort;

async function download(address, usualSize, what) {
  const cache = await caches.open('khuur-parts-model');
  const kept = await cache.match(address);
  if (kept) return new Uint8Array(await kept.arrayBuffer());
  const reply = await fetch(address);
  if (!reply.ok) throw new Error(`The ${what} model could not be downloaded.`);
  const size = Number(reply.headers.get('content-length')) || usualSize, bytes = new Uint8Array(size), reader = reply.body.getReader();
  let at = 0;
  for (let part; !(part = await reader.read()).done;) {
    bytes.set(part.value, at);
    at += part.value.length;
    say(`Downloading the ${what} model (only once)`, at / size);
  }
  if (at !== size) throw new Error(`The download of the ${what} model was cut off.`);
  await cache.put(address, new Response(bytes)).catch(() => {}); // a full disk only means downloading again next time
  return bytes;
}

/** Returns 16-bit samples, five channels side by side. */
async function separate(left, right) {
  // Skipping the model's own tuning step keeps memory under 1 GB. With it, a browser runs out.
  const session = await ort.InferenceSession.create(await download(MODEL, 136428532, 'separation'),
    { executionProviders: ['wasm'], graphOptimizationLevel: 'disabled', enableCpuMemArena: false, enableMemPattern: false });
  const total = left.length, width = CHANNELS.length, out = new Int16Array(total * width);
  const fade = new Float32Array(WINDOW).fill(1), ramp = WINDOW / 4;
  for (let i = 0; i < ramp; i++) fade[i] = fade[WINDOW - 1 - i] = i / (ramp - 1);
  let held = CHANNELS.map(() => new Float32Array(WINDOW)), weight = new Float32Array(WINDOW);
  for (let start = 0; start < total; start += STRIDE) {
    say('Separating the instruments', start / total);
    const mix = new Float32Array(2 * WINDOW);
    mix.set(left.subarray(start, start + WINDOW));
    mix.set(right.subarray(start, start + WINDOW), WINDOW);
    const answer = (await session.run({ mix: new ort.Tensor('float32', mix, [1, 2, WINDOW]) })).stems.data;
    const size = Math.min(WINDOW, total - start), ready = Math.min(STRIDE, total - start);
    for (let i = 0; i < size; i++) weight[i] += fade[i];
    CHANNELS.forEach((stems, c) => {
      for (const stem of stems) {
        const l = stem * 2 * WINDOW, r = l + WINDOW;
        for (let i = 0; i < size; i++) held[c][i] += (answer[l + i] + answer[r + i]) / 2 * fade[i];
      }
      for (let i = 0; i < ready; i++) {
        const value = held[c][i] / Math.max(weight[i], 1e-8) * HEADROOM;
        out[(start + i) * width + c] = Math.round(Math.max(-1, Math.min(1, value)) * 32767);
      }
      held[c].copyWithin(0, STRIDE);
      held[c].fill(0, WINDOW - STRIDE);
    });
    weight.copyWithin(0, STRIDE);
    weight.fill(0, WINDOW - STRIDE);
  }
  await session.release();
  return out;
}

/** given: 16-bit samples from separate(), or the bytes of a FLAC file that an earlier version separated. */
async function findParts(given) {
  const ears = await download(EARS, 34000000, 'listening');
  say('Telling the instruments apart');
  const { loadPyodide } = await import(PYODIDE + 'pyodide.mjs');
  const python = await loadPyodide({ indexURL: PYODIDE });
  await python.loadPackage(['numpy', 'scipy', 'soxr', 'soundfile'], { messageCallback() {} });
  const own = async file => {
    const reply = await fetch(new URL('../app/' + file, import.meta.url));
    if (!reply.ok) throw new Error('A part of the app is missing: ' + file);
    return new Uint8Array(await reply.arrayBuffer());
  };
  python.FS.mkdirTree('app/models');
  for (const file of ['__init__.py', 'transcribe.py', 'rhythm.py', 'sounds.py', 'listen.py', 'models/sounds.json'])
    python.FS.writeFile('app/' + file, await own(file));
  const models = {
    sounds: { session: await ort.InferenceSession.create(ears), answers: ['audio_embeds'] },
    notes: { session: await ort.InferenceSession.create(await own('models/basic_pitch.onnx')), answers: ['StatefulPartitionedCall:1', 'StatefulPartitionedCall:2'] },
  };
  python.globals.set('given', given);
  const [step, flac] = python.runPython(`
import io, json, sys
sys.path.insert(0, '.')
import numpy as np, soundfile
from app import listen
if given.constructor.name == 'Int16Array':
    samples = np.frombuffer(given.to_py(), np.int16).reshape(-1, len(listen.CHANNELS))
else:
    samples, _ = soundfile.read(io.BytesIO(given.to_py()), dtype='int16', always_2d=True)
    samples = np.pad(samples, ((0, 0), (0, len(listen.CHANNELS) - samples.shape[1])))
del given
steps = listen.find_parts(samples, ${RATE})

def step(*heard):
    """The next model to run, with its input and shape, or None when the parts are ready in result."""
    global result
    try:
        model, window = steps.send([np.asarray(data.to_py(), np.float32).reshape(shape.to_py()) for data, shape in heard] or None)
        return model, window.astype(np.float32).ravel(), window.shape
    except StopIteration as done:
        result = json.dumps(done.value)

def flac():
    out = io.BytesIO()
    soundfile.write(out, samples, ${RATE}, 'PCM_16', format='FLAC')
    return out.getvalue()
(step, flac)`);
  const seconds = python.runPython('len(samples)') / RATE, count = { sounds: 0, notes: 0 };
  const stages = { sounds: ['Telling the instruments apart', 2 * seconds / 2.5], notes: ['Finding the notes', 4 * seconds / 1.64] };
  for (let next = step(); next;) {
    const [name, data, shape] = next.toJs();
    next.destroy();
    const { session, answers } = models[name];
    const heard = await session.run({ [session.inputNames[0]]: new ort.Tensor('float32', data, shape) }, answers);
    next = step(...answers.map(a => [heard[a].data, heard[a].dims]));
    if (count[name]++ % 10 === 0) say(stages[name][0], Math.min(0.99, count[name] / stages[name][1]));
  }
  const audio = flac().toJs();
  return { notes: JSON.parse(python.globals.get('result')), audio: new Blob([audio], { type: 'audio/flac' }) };
}

/** Python errors arrive as a page of code; only their last line says what happened. */
const plain = error => String(error?.message ?? error).trim().split('\n').at(-1).slice(0, 200);

onmessage = async ({ data: { left, right, separated } }) => {
  try {
    ort = await import(ORT + 'ort.wasm.min.mjs');
    ort.env.wasm.wasmPaths = ORT;
    ort.env.wasm.numThreads = crossOriginIsolated ? Math.max(1, Math.min(8, Math.ceil(navigator.hardwareConcurrency / 2))) : 1;
    const result = await findParts(separated ? new Uint8Array(separated) : await separate(left, right));
    if (!Object.keys(result.notes.parts).length) throw new Error('No notes were found in this recording.');
    postMessage({ result });
  } catch (error) {
    const memory = /bad_alloc|out of memory|allocation failed|RangeError/i.test(String(error?.stack ?? error));
    postMessage({ error: memory ? 'This device ran out of memory. Close other tabs, or use a computer.' : plain(error) });
  }
};
