// The web version of the desktop app's processing: separates a song and finds its notes, inside the visitor's browser.
// The separating follows app/separate.py; the note finding is the same Python, run by Pyodide.
const ORT = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/';
const PYODIDE = 'https://cdn.jsdelivr.net/pyodide/v314.0.8/full/';
const MODEL = 'https://huggingface.co/StemSplitio/htdemucs-6s-onnx/resolve/49df9b6989cf2150840ea65b0bef77a2e471b678/htdemucs_6s_fp16weights.onnx';
const WINDOW = 343980, STRIDE = WINDOW - WINDOW / 4, RATE = 44100, HEADROOM = 0.7;
// The model answers drums, bass, other, vocals, guitar, piano. The khuur is spread over "other" and "piano".
const CHANNELS = [[2, 5], [4], [1], [0], [3]];

const say = (step, done = 0) => postMessage({ step, done });
let ort;

async function model() {
  const cache = await caches.open('khuur-parts-model');
  const kept = await cache.match(MODEL);
  if (kept) return new Uint8Array(await kept.arrayBuffer());
  const reply = await fetch(MODEL);
  if (!reply.ok) throw new Error('The separation model could not be downloaded.');
  const size = Number(reply.headers.get('content-length')) || 136428532, bytes = new Uint8Array(size), reader = reply.body.getReader();
  let at = 0;
  for (let part; !(part = await reader.read()).done;) {
    bytes.set(part.value, at);
    at += part.value.length;
    say('Downloading the separation model (only once)', at / size);
  }
  if (at !== size) throw new Error('The download of the separation model was cut off.');
  await cache.put(MODEL, new Response(bytes)).catch(() => {}); // a full disk only means downloading again next time
  return bytes;
}

/** Returns 16-bit samples, five channels side by side. */
async function separate(left, right) {
  // Skipping the model's own tuning step keeps memory under 1 GB. With it, a browser runs out.
  const session = await ort.InferenceSession.create(await model(),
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

async function findNotes(samples) {
  say('Finding the notes');
  const { loadPyodide } = await import(PYODIDE + 'pyodide.mjs');
  const python = await loadPyodide({ indexURL: PYODIDE });
  await python.loadPackage(['numpy', 'scipy', 'soxr', 'soundfile'], { messageCallback() {} });
  python.FS.mkdir('app');
  for (const file of ['__init__.py', 'transcribe.py', 'rhythm.py', 'listen.py']) {
    const reply = await fetch(new URL('../app/' + file, import.meta.url));
    if (!reply.ok) throw new Error('A part of the app is missing: ' + file);
    python.FS.writeFile('app/' + file, new Uint8Array(await reply.arrayBuffer()));
  }
  const notes = await ort.InferenceSession.create(new Uint8Array(await (await fetch(new URL('../app/models/basic_pitch.onnx', import.meta.url))).arrayBuffer()));
  python.globals.set('given', samples);
  const [step, flac] = python.runPython(`
import io, json, sys
sys.path.insert(0, '.')
import numpy as np, soundfile
from app import listen
samples = np.frombuffer(given.to_py(), np.int16).reshape(-1, len(listen.CHANNELS))
del given
steps = listen.find_notes(samples, ${RATE})

def step(note=None, onset=None):
    """The next window for the note model, or None when the parts are ready in result."""
    global result
    try:
        window = steps.send(None if note is None else [np.asarray(x.to_py(), np.float32).reshape(1, -1, 88) for x in (note, onset)])
        return window.astype(np.float32).ravel()
    except StopIteration as done:
        result = json.dumps(done.value)

def flac():
    out = io.BytesIO()
    soundfile.write(out, samples, ${RATE}, 'PCM_16', format='FLAC')
    return out.getvalue()
(step, flac)`);
  let window = step(), count = 0;
  const expected = Math.ceil(samples.length / CHANNELS.length / RATE / 1.64) * 4;
  while (window) {
    const data = window.toJs();
    window.destroy();
    const answer = await notes.run({ [notes.inputNames[0]]: new ort.Tensor('float32', data, [1, data.length, 1]) });
    window = step(answer['StatefulPartitionedCall:1'].data, answer['StatefulPartitionedCall:2'].data);
    if (++count % 10 === 0) say('Finding the notes', Math.min(0.95, count / expected));
  }
  const bytes = flac(), audio = bytes.toJs();
  return { notes: JSON.parse(python.globals.get('result')), audio: new Blob([audio], { type: 'audio/flac' }) };
}

/** Python errors arrive as a page of code; only their last line says what happened. */
const plain = error => String(error?.message ?? error).trim().split('\n').at(-1).slice(0, 200);

onmessage = async ({ data: { left, right } }) => {
  try {
    ort = await import(ORT + 'ort.wasm.min.mjs');
    ort.env.wasm.wasmPaths = ORT;
    ort.env.wasm.numThreads = crossOriginIsolated ? Math.max(1, Math.min(8, Math.ceil(navigator.hardwareConcurrency / 2))) : 1;
    const result = await findNotes(await separate(left, right));
    if (!Object.keys(result.notes.parts).length) throw new Error('No notes were found in this recording.');
    postMessage({ result });
  } catch (error) {
    const memory = /bad_alloc|out of memory|allocation failed|RangeError/i.test(String(error?.stack ?? error));
    postMessage({ error: memory ? 'This device ran out of memory. Close other tabs, or use a computer.' : plain(error) });
  }
};
