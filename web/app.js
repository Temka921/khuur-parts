import * as backend from './backend.js';
import { CHANNELS, Player } from './player.js';
import { PARTS, asTab, noteName, shiftOf, writePart } from './tex.js';
import { TUNINGS } from './tab.js';
import { drawLetters } from './letters.js';
import { tempo, withTempo } from './grid.js';
import * as edit from './edit.js';

const $ = id => document.getElementById(id);
const player = new Player();
const DRUM_NAMES = { 36: 'Kick', 38: 'Snare', 42: 'Cymbal' };

let songs = [];
let polling = 0;
let song = null;      // the open song's entry in the list
let data = null;      // its notes.json
let part = null;      // the part being read
let view = null;      // what writePart returned for it
let places = [];      // where each written beat is on the page, in playing order
let picked = null;    // {step, id}: the selected beat, and its note unless it is a rest
let history = [];
let current = -1;

const clock = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

const fonts = new URL('vendor/alphatab/font/', location.href).href;

// ---- songs ----

async function refresh() {
  clearTimeout(polling);
  try {
    songs = await backend.list();
  } catch (error) {
    $('add-error').textContent = error.message;
    return;
  }
  drawSongs();
  if (songs.some(s => s.status === 'waiting' || s.status === 'working')) polling = setTimeout(refresh, 2000);
  if (!song) open(location.hash.slice(1));
}

function drawSongs() {
  $('songs').replaceChildren(...songs.map(s => {
    const item = document.createElement('li'), button = document.createElement('button');
    button.type = 'button';
    button.append(Object.assign(document.createElement('strong'), { textContent: s.title }));
    if (s.status !== 'ready') {
      const state = document.createElement('small');
      state.textContent = s.status === 'waiting' ? 'Waiting its turn'
        : s.status === 'failed' ? `${s.error} Click to try again.`
          : s.step + (s.done ? `, ${Math.round(s.done * 100)}%` : '');
      button.append(state);
      if (s.status === 'working' && s.done) button.append(Object.assign(document.createElement('progress'), { value: s.done }));
    }
    button.disabled = s.status === 'waiting' || s.status === 'working';
    button.setAttribute('aria-current', String(s.id === song?.id));
    button.onclick = async () => {
      if (s.status === 'ready') return open(s.id);
      await backend.retry(s.id);
      refresh();
    };
    item.append(button);
    if (s.status === 'ready' && (s.version ?? 1) < 2) {
      const update = Object.assign(document.createElement('button'), { type: 'button', className: 'small', textContent: 'Update: sort khuur from other sounds' });
      update.onclick = async () => {
        if (!confirm(`Listen to "${s.title}" again? It takes a few minutes and replaces its notes, with any fixes you made.`)) return;
        await backend.update(s.id);
        if (s.id !== song?.id) return refresh();
        unsaved = false;
        location.hash = '';
        location.reload();
      };
      item.append(update);
    }
    if (backend.remove && !button.disabled) {
      const remove = Object.assign(document.createElement('button'), { type: 'button', className: 'small', textContent: 'Remove' });
      remove.setAttribute('aria-label', 'Remove ' + s.title);
      remove.onclick = async () => {
        if (!confirm(`Remove "${s.title}" and your fixes to it from this device?`)) return;
        await backend.remove(s.id);
        if (s.id !== song?.id) return refresh();
        unsaved = false;
        location.hash = '';
        location.reload();
      };
      item.append(remove);
    }
    return item;
  }));
}

async function add(adding) {
  $('add-error').textContent = '';
  try {
    const added = await adding;
    $('add').reset();
    if (added.status === 'ready') open(added.id);
    refresh();
  } catch (error) {
    $('add-error').textContent = error.message;
  }
}

$('add').onsubmit = event => {
  event.preventDefault();
  add(backend.addLink($('link').value));
};
$('file').onchange = () => {
  if (!$('file').files.length) return;
  add(backend.addFile($('file').files[0]));
};

async function open(id) {
  const next = songs.find(s => s.id === id && s.status === 'ready');
  if (!next || next.id === song?.id) return;
  await save();
  if (unsaved) return; // stay here: the message beside the title says why
  song = next;
  data = await backend.notes(id);
  history = [];
  picked = null;
  history_changed();
  location.hash = id;
  player.load(await backend.audio(id));
  player.boost = data.boost ?? {};
  $('mixer').lastElementChild.hidden = data.version < 2; // earlier versions did not tell other sounds from the khuur
  $('empty').hidden = true;
  $('practice').hidden = false;
  $('title').textContent = song.title;
  $('seek').max = data.duration;
  $('length').textContent = clock(data.duration);
  $('loop-on').checked = false;
  $('saved').textContent = '';
  const names = Object.keys(PARTS).filter(p => data.parts[p]);
  $('parts').replaceChildren(...names.map(name => {
    const tab = Object.assign(document.createElement('button'), { type: 'button', textContent: PARTS[name].label });
    tab.setAttribute('role', 'tab');
    tab.dataset.part = name;
    tab.onclick = () => show(name);
    return tab;
  }));
  drawSongs();
  show(names[0]);
}

// ---- the written part ----

const score = new alphaTab.AlphaTabApi($('score'), {
  core: { fontDirectory: fonts, includeNoteBounds: true },
  display: { scale: 0.9, resources: { barNumberColor: '#2b7ba3', mainGlyphColor: '#10181d', secondaryGlyphColor: '#5b6a73' } },
  notation: { elements: { scoreTitle: false, scoreSubTitle: false, trackNames: false, effectTempo: false } },
  player: { playerMode: alphaTab.PlayerMode.Disabled },
});
drawLetters($('score'), () => view);
score.error.on(error => { $('notice').textContent = 'This part could not be drawn: ' + error.message; });

function show(name) {
  part = name;
  picked = null;
  $('sheet').scrollTop = 0;
  draw();
}

function draw() {
  view = writePart(data, part, song.title);
  const kind = PARTS[part];
  for (const tab of $('parts').children) tab.setAttribute('aria-selected', String(tab.dataset.part === part));
  const tab = asTab(data.parts[part], part);
  $('view-box').hidden = part !== 'khuur';
  $('view').value = tab ? 'tab' : 'notes';
  $('tuning-box').hidden = !tab;
  $('shift-box').hidden = !!(kind.tab || kind.drums);
  if (tab) {
    const same = t => String(t.strings) === String(view.tuning);
    $('tuning').replaceChildren(...TUNINGS[part].map(t => new Option(t.name, t.name, false, same(t))));
  }
  $('shift').value = data.parts[part].shift ?? 0;
  $('bpm').value = tempo(data.grid).toFixed(1);
  $('per-bar').value = data.grid.per_bar;
  $('split').value = data.grid.split;
  const gaps = data.grid.beats.slice(1).map((b, i) => b - data.grid.beats[i]);
  $('bpm-hint').textContent = Math.max(...gaps) > 1.02 * Math.min(...gaps)
    ? 'The tempo changes during this song and the bars follow it. A number typed here sets one steady tempo instead.' : '';
  const hint = (tab && kind.tabHint) || kind.hint || '';
  $('notice').textContent = (view.missing
    ? `${view.missing} ${view.missing === 1 ? 'note does' : 'notes do'} not fit this tuning and ${view.missing === 1 ? 'is' : 'are'} left out. ` : '') + hint;
  for (const end of ['loop-from', 'loop-to']) $(end).max = view.line.bars;
  places = [];
  score.settings.display.stretchForce = view.letters ? 1.35 : 1; // letters need more room than numbers
  score.updateSettings();
  score.tex(view.tex);
}

score.postRenderFinished.on(() => {
  const bars = score.score?.tracks[0].staves[0].bars;
  if (!bars || bars.length !== view.bars.length) return;
  places = view.bars.flatMap((bar, i) => bar.map((piece, j) => {
    const beat = bars[i].voices[0].beats[j], box = beat && score.boundsLookup?.findBeat(beat);
    if (!box) return null;
    const row = box.barBounds.masterBarBounds.visualBounds;
    return { piece, beat, box, time: view.line.times[piece.at], x: box.visualBounds.x, y: row.y, h: row.h, right: row.x + row.w };
  })).filter(Boolean);
  current = -1;
  drawPicked();
  follow();
});

const placeOf = beat => view.bars[beat.voice.bar.index]?.[beat.index];

score.beatMouseDown.on(beat => {
  const piece = placeOf(beat);
  if (piece) pick(piece, piece.slice?.notes[0].id ?? null, true);
});
score.noteMouseDown.on(note => {
  const piece = placeOf(note.beat);
  if (!piece?.slice) return;
  const shift = shiftOf(data.parts[part], part);
  const hit = PARTS[part].drums ? piece.slice.notes[note.index] : piece.slice.notes.find(n => n.pitch + shift === note.realValue);
  if (hit) pick(piece, hit.id, false);
});

function pick(piece, id, seek) {
  picked = { step: piece.at, id };
  if (seek) player.time = view.line.times[piece.at];
  drawPicked();
  follow();
}

/** The selected place, found again after every redraw. */
function pickedPlace() {
  if (!picked) return null;
  return (picked.id && places.find(p => p.piece.slice?.notes.some(n => n.id === picked.id)))
    || places.find(p => p.piece.at <= picked.step && picked.step < p.piece.at + p.piece.length) || null;
}

function drawPicked() {
  const place = pickedPlace(), box = $('picked');
  box.hidden = !place;
  const slice = place?.piece.slice, note = slice?.notes.find(n => n.id === picked.id);
  for (const button of $('fix').querySelectorAll('[data-do]'))
    if (button.dataset.do !== 'undo') button.disabled = !place || (!note && button.dataset.do !== 'add') || (PARTS[part].drums && /longer|shorter/.test(button.dataset.do));
  $('fix').querySelector('[data-do=add]').textContent = note ? 'Split in two' : 'Add note';
  $('bar-here').disabled = !place;
  if (!place) { $('which').textContent = 'Click a note to fix it'; return; }
  const bar = Math.floor(place.piece.at / view.line.size) + 1, shift = shiftOf(data.parts[part], part);
  $('which').textContent = `Bar ${bar}: ` + (note ? DRUM_NAMES[PARTS[part].drums ? note.pitch : -1] ?? noteName(note.pitch + shift, view.key).replace('#', '♯').replace('b', '♭') : 'rest');
  const heads = place.box.notes ?? [];
  const head = note && heads.find(h => PARTS[part].drums ? slice.notes[h.note.index]?.id === note.id : h.note.realValue === note.pitch + shift);
  const at = head?.noteHeadBounds ?? place.box.visualBounds;
  Object.assign(box.style, { left: at.x - 5 + 'px', top: at.y - 5 + 'px', width: at.w + 10 + 'px', height: at.h + 10 + 'px' });
}

// ---- fixing notes ----

function history_changed() { $('fix').querySelector('[data-do=undo]').disabled = !history.length; }

/** Every change goes through here, so every change can be undone and is saved. */
function change(next) {
  history = [...history.slice(-99), { grid: data.grid, parts: data.parts }];
  data = { ...data, ...next };
  history_changed();
  draw();
  saveSoon();
}
const changePart = next => change({ parts: { ...data.parts, [part]: { ...data.parts[part], ...next } } });

const actions = {
  undo() {
    if (!history.length) return;
    data = { ...data, ...history.pop() };
    history_changed();
    if (!data.parts[part]) part = Object.keys(data.parts)[0];
    draw();
    saveSoon();
  },
  edit(what) {
    const place = pickedPlace();
    if (!place) return;
    const { notes } = data.parts[part], { slice, at, length } = place.piece, { line } = view, { id } = picked;
    let next = notes;
    if (what === 'add') {
      const before = view.bars.flat().filter(p => p.slice && p.at < at).at(-1) ?? view.bars.flat().find(p => p.slice);
      const added = slice ? edit.split(notes, slice, line)
        : edit.fillRest(notes, at, at + length, before?.slice.notes[0].pitch ?? 60, line);
      next = added.notes;
      picked = { step: at, id: added.id };
    } else if (id === null) return;
    else if (what === 'up' || what === 'down') next = edit.movePitch(notes, id, what === 'up' ? 1 : -1, PARTS[part].drums);
    else if (what === 'longer') next = edit.longer(notes, slice, line);
    else if (what === 'shorter') next = edit.shorter(notes, slice, line);
    else if (what === 'remove') { next = edit.remove(notes, id); picked = { step: at, id: null }; }
    if (next !== notes) changePart({ notes: next });
  },
};
for (const button of $('fix').querySelectorAll('[data-do]'))
  button.onclick = () => button.dataset.do === 'undo' ? actions.undo() : actions.edit(button.dataset.do);

let waiting = 0, unsaved = false;
function saveSoon() {
  unsaved = true;
  $('saved').textContent = 'Saving';
  clearTimeout(waiting);
  waiting = setTimeout(save, 700);
}
async function save() {
  clearTimeout(waiting);
  if (!unsaved) return;
  unsaved = false;
  try {
    await backend.saveNotes(song.id, data);
    if (!unsaved) $('saved').textContent = 'Saved';
  } catch (error) {
    unsaved = true;
    $('saved').textContent = 'Not saved. ' + error.message;
  }
}
addEventListener('beforeunload', event => { if (unsaved) { save(); event.preventDefault(); } });

// ---- tuning, pitch and beat ----

$('tuning').onchange = () => changePart({ tuning: TUNINGS[part].find(t => t.name === $('tuning').value).strings });
$('shift').replaceChildren(...Array.from({ length: 25 }, (_, i) => {
  const by = 12 - i, size = Math.abs(by) === 12 ? 'One octave' : `${Math.abs(by)} half step${Math.abs(by) === 1 ? '' : 's'}`;
  return new Option(by === 0 ? 'As heard' : `${size} ${by > 0 ? 'higher' : 'lower'}`, by, by === 0);
}));
$('view').onchange = () => changePart({ view: $('view').value });
$('shift').onchange = () => changePart({ shift: Number($('shift').value) });
$('bpm').onchange = () => {
  const bpm = Number($('bpm').value);
  if (bpm >= 30 && bpm <= 300) change({ grid: withTempo(data.grid, bpm, data.duration) });
  else $('bpm').value = tempo(data.grid).toFixed(1);
};
$('per-bar').onchange = () => change({ grid: { ...data.grid, per_bar: Number($('per-bar').value) } });
$('split').onchange = () => change({ grid: { ...data.grid, split: Number($('split').value) } });
$('bar-here').onclick = () => {
  const { per_bar: size, first, split } = data.grid, lead = (size - (first % size)) % size;
  const beat = Math.floor(pickedPlace().piece.at / split) - lead;
  change({ grid: { ...data.grid, first: ((beat % size) + size) % size } });
};
/** Draws the part once more at paper width, then opens the browser's print window. Only #paper is visible in print. */
$('print').onclick = () => {
  const host = document.createElement('div');
  $('paper').replaceChildren(host);
  $('print').disabled = true;
  const paper = new alphaTab.AlphaTabApi(host, {
    core: { fontDirectory: fonts, enableLazyLoading: false },
    display: { scale: 0.8, stretchForce: view.letters ? 1.35 : 1 },
    notation: { elements: { trackNames: false } },
    player: { playerMode: alphaTab.PlayerMode.Disabled },
  });
  const printed = view, stop = drawLetters(host, () => printed);
  const done = () => { stop(); paper.destroy(); $('paper').replaceChildren(); $('print').disabled = false; };
  paper.error.on(error => { done(); $('notice').textContent = 'This part could not be printed: ' + error.message; });
  let ready = false;
  paper.postRenderFinished.on(async () => {
    if (ready) return;
    ready = true;
    await document.fonts.ready;
    addEventListener('afterprint', done, { once: true });
    const name = document.title;
    document.title = `${song.title} - ${PARTS[part].label}`; // becomes the PDF's file name
    print();
    document.title = name;
  });
  paper.tex(view.tex);
};

// ---- playing ----

$('play').onclick = () => player.toggle().catch(() => { $('notice').textContent = 'This song\'s audio could not be played.'; });
player.audio.onplay = () => { $('play').textContent = 'Pause'; requestAnimationFrame(frame); };
player.audio.onpause = () => { $('play').textContent = 'Play'; };
player.audio.onseeked = () => follow();
$('seek').oninput = () => { player.time = Number($('seek').value); };
$('speed').oninput = () => {
  player.audio.defaultPlaybackRate = player.audio.playbackRate = $('speed').value / 100;
  $('speed-now').textContent = $('speed').value + '%';
};

function frame() {
  if (player.audio.paused) return;
  player.tick();
  follow();
  requestAnimationFrame(frame);
}

/** Moves the blue band to the note being played, and turns the page. */
function follow() {
  const t = player.time;
  $('clock').textContent = clock(t);
  if (document.activeElement !== $('seek') || !player.audio.paused) $('seek').value = t;
  if (!places.length) return;
  let lo = 0, hi = places.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (places[mid].time <= t + 0.001) lo = mid; else hi = mid - 1; }
  const here = places[lo], next = places[lo + 1];
  const until = next?.time ?? data.duration, share = Math.min(1, Math.max(0, (t - here.time) / Math.max(0.01, until - here.time)));
  const to = next && next.y === here.y ? next.x : here.right;
  $('now').style.transform = `translate(${here.x + (to - here.x) * share - 6}px, ${here.y - 8}px)`;
  $('now').style.height = here.h + 16 + 'px';
  if (current >= 0 && places[current]?.y === here.y) { current = lo; return; }
  current = lo;
  const sheet = $('sheet');
  if (here.y < sheet.scrollTop + 10 || here.y + here.h > sheet.scrollTop + sheet.clientHeight - 60 || !player.audio.paused)
    sheet.scrollTo({ top: Math.max(0, here.y - 40), behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}

function setLoop() {
  const last = view.line.bars, on = $('loop-on').checked;
  const from = Math.min(last, Math.max(1, Math.round($('loop-from').value) || 1));
  const to = Math.min(last, Math.max(from, Math.round($('loop-to').value) || from));
  $('loop-from').value = from;
  $('loop-to').value = to;
  const { times, size } = view.line;
  player.loop = on ? [Math.max(0, times[(from - 1) * size]), Math.min(data.duration - 0.05, times[to * size] ?? data.duration)] : null;
  if (on && !player.audio.paused && (player.time < player.loop[0] || player.time >= player.loop[1])) player.time = player.loop[0];
}
$('loop-on').onchange = () => {
  if ($('loop-on').checked) {
    const step = pickedPlace()?.piece.at ?? places[Math.max(0, current)]?.piece.at ?? 0;
    $('loop-from').value = Math.floor(step / view.line.size) + 1;
    $('loop-to').value = Number($('loop-from').value) + 3;
  }
  setLoop();
};
$('loop-from').onchange = $('loop-to').onchange = setLoop;

$('mixer').append(...CHANNELS.map(([, label], i) => {
  const strip = document.createElement('div'), name = document.createElement('span'), level = document.createElement('input');
  strip.className = 'strip';
  name.textContent = label;
  Object.assign(level, { type: 'range', min: 0, max: 1.4, step: 0.02, value: 1 });
  level.setAttribute('aria-label', label + ' volume');
  level.oninput = () => { player.mix[i].level = Number(level.value); player.apply(); };
  const toggle = (key, text) => {
    const button = Object.assign(document.createElement('button'), { type: 'button', textContent: text });
    button.setAttribute('aria-label', key === 'only' ? `Hear only ${label}` : `Mute ${label}`);
    button.setAttribute('aria-pressed', 'false');
    button.onclick = () => {
      player.mix[i][key] = !player.mix[i][key];
      button.setAttribute('aria-pressed', String(player.mix[i][key]));
      player.apply();
      const solo = player.mix.some(c => c.only);
      [...$('mixer').children].forEach((s, k) => s.classList.toggle('silent', player.mix[k].mute || (solo && !player.mix[k].only)));
    };
    return button;
  };
  strip.append(name, toggle('only', 'Only'), toggle('mute', 'Mute'), level);
  return strip;
}));

addEventListener('keydown', event => {
  if (!song || event.target.matches('input, select, textarea') || event.altKey) return;
  const key = event.key, onButton = event.target.matches('button, summary');
  const go = action => { event.preventDefault(); action(); };
  if ((event.ctrlKey || event.metaKey) && key.toLowerCase() === 'z') return go(actions.undo);
  if (event.ctrlKey || event.metaKey) return;
  if (key === ' ' && !onButton) go(() => $('play').click());
  else if (key === 'ArrowUp' && picked) go(() => actions.edit('up'));
  else if (key === 'ArrowDown' && picked) go(() => actions.edit('down'));
  else if (key === 'Delete' || key === 'Backspace') go(() => actions.edit('remove'));
  else if (key === 'ArrowRight' || key === 'ArrowLeft') {
    const by = key === 'ArrowRight' ? 1 : -1;
    if (event.shiftKey) return go(() => actions.edit(by > 0 ? 'longer' : 'shorter'));
    const next = places[(pickedPlace() ? places.indexOf(pickedPlace()) + by : Math.max(0, current))];
    if (next) go(() => pick(next.piece, next.piece.slice?.notes[0].id ?? null, true));
  }
});

addEventListener('hashchange', () => open(location.hash.slice(1)));
for (const part of document.querySelectorAll('[data-for]')) part.hidden = part.dataset.for !== (backend.links ? 'desktop' : 'web');
await backend.start();
refresh();
