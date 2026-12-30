// The web version: this browser does the work and keeps the songs. Nothing is uploaded anywhere.
const RATE = 44100, LONGEST = 15 * 60;
const working = new Map(); // songs not finished yet; they are lost if the page is closed
let queue = Promise.resolve(), opening, url;

const database = () => opening ??= new Promise((done, failed) => {
  const request = indexedDB.open('khuur-parts', 1);
  request.onupgradeneeded = () => ['songs', 'notes', 'audio'].forEach(name => request.result.createObjectStore(name));
  request.onsuccess = () => done(request.result);
  request.onerror = () => failed(new Error('This browser does not let the page keep songs. Private windows often do not.'));
});

async function change(stores, action) {
  const all = (await database()).transaction(stores, 'readwrite');
  action(name => all.objectStore(name));
  return new Promise((done, failed) => {
    all.oncomplete = () => done();
    all.onabort = all.onerror = () => failed(new Error(all.error?.name === 'QuotaExceededError'
      ? 'There is no room left on this device for the song. Remove one first.' : 'The song could not be saved.'));
  });
}
async function read(store, method, ...args) {
  const request = (await database()).transaction(store).objectStore(store)[method](...args);
  return new Promise((done, failed) => { request.onsuccess = () => done(request.result); request.onerror = () => failed(request.error); });
}

export const links = false; // web pages are not allowed to download from YouTube

/** Turns on the use of several processor cores, which needs one reload on the first visit. */
export async function start() {
  if (crossOriginIsolated || !navigator.serviceWorker) return;
  try {
    await navigator.serviceWorker.register('sw.js');
    await navigator.serviceWorker.ready;
  } catch {
    return; // blocked here, so work with one core: slower, same result
  }
  if (sessionStorage.reloaded) return; // this browser cannot do it
  sessionStorage.reloaded = 1;
  location.reload();
  await new Promise(() => {});
}

export async function list() {
  const kept = await read('songs', 'getAll');
  return [...working.values(), ...kept.filter(s => !working.has(s.id))].sort((a, b) => b.added - a.added);
}

export async function addFile(file) {
  const bytes = await file.arrayBuffer();
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const id = [...hash].map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 11);
  const known = working.get(id) ?? await read('songs', 'get', id);
  if (known && known.status !== 'failed') return known;
  const song = { id, title: file.name.replace(/\.[^.]+$/, ''), added: Date.now(), status: 'waiting', step: '', done: 0, error: '', file };
  working.set(id, song);
  queue = queue.then(() => work(song));
  return song;
}

export async function retry(id) {
  const song = working.get(id);
  if (song?.status !== 'failed') return;
  Object.assign(song, { status: 'waiting', error: '', done: 0 });
  queue = queue.then(() => work(song));
}

/** Runs the worker on a decoded song, or on one an earlier version already separated. */
const run = (song, message, give) => new Promise((done, failed) => {
  const worker = new Worker(new URL('worker.js', import.meta.url), { type: 'module' });
  const end = (settle, value) => { worker.terminate(); settle(value); };
  worker.onmessage = ({ data }) => data.result ? end(done, data.result)
    : data.error ? end(failed, new Error(data.error)) : Object.assign(song, data);
  worker.onerror = event => end(failed, new Error(event.message || 'The page could not start its work. Check the internet connection.'));
  worker.postMessage(message, give);
});

async function work(song) {
  let awake;
  try {
    Object.assign(song, { status: 'working', step: 'Opening the file' });
    awake = await navigator.wakeLock?.request('screen').catch(() => null); // a sleeping device would stop the work
    navigator.storage?.persist?.();
    const { notes, audio } = song.separated ? await run(song, { separated: song.separated }, []) : await decode(song);
    const { file, separated, ...kept } = song;
    Object.assign(kept, { status: 'ready', step: '', done: 1, version: notes.version });
    await change(['songs', 'notes', 'audio'], store => {
      store('songs').put(kept, song.id);
      store('notes').put(notes, song.id);
      store('audio').put(audio, song.id);
    });
    working.delete(song.id);
  } catch (error) {
    Object.assign(song, { status: 'failed', error: error.message });
  } finally {
    awake?.release();
  }
}

async function decode(song) {
  const sound = await new OfflineAudioContext(2, 1, RATE).decodeAudioData(await song.file.arrayBuffer())
    .catch(() => { throw new Error('There is no audio in this file that the browser can read.'); });
  if (sound.duration > LONGEST) throw new Error('This is longer than 15 minutes. Pick a single song.');
  if (sound.duration < 1) throw new Error('This recording is too short.');
  const left = sound.getChannelData(0).slice(), right = sound.getChannelData(Math.min(1, sound.numberOfChannels - 1)).slice();
  return run(song, { left, right }, [left.buffer, right.buffer]);
}

/** Listens again to a song an earlier version separated. */
export async function update(id) {
  const kept = await read('songs', 'get', id);
  if (!kept || kept.version >= 2 || working.has(id)) return;
  const song = { ...kept, status: 'waiting', step: '', done: 0, error: '', separated: await (await read('audio', 'get', id)).arrayBuffer() };
  working.set(id, song);
  queue = queue.then(() => work(song));
}

export const notes = id => read('notes', 'get', id);
export const saveNotes = (id, data) => change(['notes'], store => store('notes').put(data, id));
export async function audio(id) {
  if (url) URL.revokeObjectURL(url);
  return url = URL.createObjectURL(await read('audio', 'get', id));
}
export async function remove(id) {
  working.delete(id);
  await change(['songs', 'notes', 'audio'], store => ['songs', 'notes', 'audio'].forEach(name => store(name).delete(id)));
}
addEventListener('beforeunload', event => {
  if ([...working.values()].some(s => s.status !== 'failed')) event.preventDefault();
});
