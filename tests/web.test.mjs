import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { timeline, slices, writeBars, withTempo, tempo } from '../web/grid.js';
import { fret, handFor, suggestTuning, TUNINGS } from '../web/tab.js';
import { letterFor, writePart, findKey, noteName } from '../web/tex.js';

const alphaTab = createRequire(import.meta.url)('../web/vendor/alphatab/alphaTab.min.js');
const E = TUNINGS.guitar[0].strings;
const even = (bpm, count, more = {}) => ({ beats: Array.from({ length: count }, (_, i) => 0.3 + i * 60 / bpm), per_bar: 4, first: 0, split: 4, ...more });
const n = (id, start, end, pitch) => ({ id, start, end, pitch });

// Repeatable random numbers.
const random = seed => () => ((seed = (seed * 48271) % 2147483647) / 2147483647);
function randomNotes(seed, count, low, high, voices = 1) {
  const r = random(seed), notes = [];
  for (let t = 0; notes.length < count; t += r() * 0.7)
    for (let v = 0; v < voices; v++) notes.push(n(notes.length + 1, t, t + 0.05 + r() * 2, low + Math.floor(r() * (high - low))));
  return notes;
}

test('every bar is exactly full, whatever the notes', () => {
  for (const split of [3, 4]) for (const per_bar of [2, 3, 4, 5, 6, 7]) for (let seed = 1; seed < 15; seed++) {
    const line = timeline(even(97, 60, { split, per_bar, first: seed % 9 }));
    const bars = writeBars(slices(randomNotes(seed, 60, 50, 80, 2), line), line);
    assert.equal(bars.length, line.bars);
    for (const bar of bars) assert.equal(bar.reduce((sum, p) => sum + p.length, 0), per_bar * split);
  }
});

test('a note across a bar line is tied, not struck twice', () => {
  const line = timeline(even(60, 12));
  const bars = writeBars(slices([n(1, 3.3, 5.3, 60)], line), line); // beat 4 to beat 6
  const sounding = bars.flat().filter(p => p.slice);
  assert.deepEqual(sounding.map(p => [p.at, p.length, p.tied]), [[12, 4, false], [16, 4, true]]);
});

test('a bar can start on any beat without losing the notes before it', () => {
  const notes = [n(1, 0.3, 1.3, 60), n(2, 2.3, 3.3, 62)];
  const line = timeline(even(60, 12, { first: 2 }));
  const found = slices(notes, line);
  assert.deepEqual(found.map(s => s.from), [8, 16]);
  assert.ok(Math.abs(line.times[16] - 2.3) < 1e-9);
});

test('changing the tempo keeps every note and its fixes', () => {
  const song = { grid: even(120, 40), parts: { khuur: { notes: [n(1, 0.3, 0.8, 61), n(2, 2.3, 3.3, 66)] } } };
  const before = structuredClone(song.parts);
  const slower = { ...song, grid: withTempo(song.grid, 60, 20) };
  assert.equal(Math.round(tempo(slower.grid)), 60);
  assert.ok(slower.grid.beats.at(-1) >= 20 && slower.grid.beats[0] >= 0);
  assert.equal(slower.grid.beats[slower.grid.first], song.grid.beats[song.grid.first]);
  const written = writePart(slower, 'khuur', 'x').bars.flat().filter(p => p.slice && !p.tied).flatMap(p => p.slice.notes);
  assert.deepEqual(written.map(w => [w.id, w.pitch]), [[1, 61], [2, 66]]);
  assert.deepEqual(song.parts, before);
});

test('tab sounds the right pitch, one note per string, within reach', () => {
  for (const { strings } of TUNINGS.guitar) for (let seed = 1; seed < 6; seed++) {
    const r = random(seed);
    const chords = Array.from({ length: 80 }, () => {
      const root = strings.at(-1) + Math.floor(r() * 20);
      return [...new Set([root, root + 7, root + 12, root + Math.floor(r() * 24)])].slice(0, 1 + Math.floor(r() * 4)).sort((a, b) => b - a);
    });
    fret(chords, strings).forEach((held, i) => {
      assert.ok(held.length >= 1);
      assert.equal(new Set(held.map(h => h.string)).size, held.length);
      for (const h of held) assert.ok(strings[h.string - 1] + h.fret === h.pitch && chords[i].includes(h.pitch));
      const pressed = held.map(h => h.fret).filter(Boolean);
      if (pressed.length) assert.ok(Math.max(...pressed) - Math.min(...pressed) <= 4);
    });
  }
});

test('familiar shapes come out the familiar way', () => {
  assert.deepEqual(fret([[52, 47, 40]], E)[0].map(h => `${h.fret}.${h.string}`), ['2.4', '2.5', '0.6']); // E5
  assert.deepEqual(fret([[55, 50, 43]], E)[0].map(h => `${h.fret}.${h.string}`), ['5.4', '5.5', '3.6']); // G5
});

test('khuur tab follows the marks on the neck', () => {
  const [high, low] = TUNINGS.khuur[0].strings; // B♭ and F
  // F G A B♭ C D E F on the low string, then G A B♭ C D E F G A B♭ on the high one, as in the Book of Morin Khuur
  const scale = [53, 55, 57, 58, 60, 62, 64, 65, 67, 69, 70, 72, 74, 76, 77, 79, 81, 82];
  const where = fret(scale.map(p => [p]), [high, low], handFor('khuur')).map(h => `${h[0].string === 1 ? 'B♭' : 'F'}${h[0].fret}`);
  assert.deepEqual(where.filter((_, i) => i !== 3), ['F0', 'F2', 'F4', 'F7', 'F9', 'F11', 'F12', 'B♭9', 'B♭11', 'B♭12', 'B♭14', 'B♭16', 'B♭18', 'B♭19', 'B♭21', 'B♭23', 'B♭24']);
  assert.ok(['F5', 'B♭0'].includes(where[3])); // the open high string, or the same note on the low one
});

test('khuur can be read as notes or tab, and both sound the same', () => {
  const notes = [n(1, 0.3, 0.9, 58), n(2, 0.9, 1.5, 65), n(3, 1.5, 2.1, 67)];
  const read = more => { const w = writePart({ grid: even(100, 12), parts: { khuur: { notes, ...more } } }, 'khuur', 'x');
    return [w, alphaTab.importer.ScoreLoader.loadAlphaTex(w.tex).tracks[0].staves[0]]; };
  const pitches = staff => staff.bars.flatMap(b => b.voices[0].beats).flatMap(b => b.notes).filter(x => !x.isTieDestination).map(x => x.realValue);
  const [asNotes, staff] = read({}), [tab, two] = read({ view: 'tab', shift: -1 });
  assert.equal(asNotes.tuning, null);
  assert.deepEqual(tab.tuning, [58, 53]);
  assert.ok(two.showTablature && !two.showStandardNotation);
  assert.deepEqual(pitches(two), pitches(staff).map(p => p - 1));
  assert.equal(tab.missing, 0);
});

test('khuur tab is read in letters, with a mark for each octave above the low string', () => {
  const read = (pitches, low, key) => pitches.map(p => letterFor(p - 12, low, key)).join(' ');
  assert.equal(read([53, 55, 57, 58, 60, 62, 64, 65, 67, 69, 70, 77, 82], 53, 'Bb'), 'F G A B♭ C D E F′ G′ A′ B♭′ F″ B♭″');
  assert.equal(read([51, 56, 63, 75], 51, 'Db'), 'E♭ A♭ E♭′ E♭″');
  assert.equal(read([54, 66], 52, 'D'), 'F♯ F♯′');
});

test('khuur tuning goes down with the song', () => {
  const at = pitches => suggestTuning(pitches.map((p, i) => n(i, i, i + 1, p)), 'khuur');
  assert.deepEqual(at([53, 58, 65]), [58, 53]);
  assert.deepEqual(at([51, 58, 63, 75, 80]), [56, 51]); // Wolf Totem's melody: E♭ and A♭
  assert.deepEqual(at([46, 46, 46, 51, 63, 80]), [56, 51]); // low guitar notes do not drag it down
});

test('notes below the tuning are counted, not written wrongly', () => {
  assert.deepEqual(fret([[30]], E), [[]]);
  const song = { grid: even(100, 20), parts: { guitar: { tuning: E, notes: [n(1, 1, 2, 30), n(2, 3, 4, 45)] } } };
  assert.equal(writePart(song, 'guitar', 'x').missing, 1);
});

test('tuning follows the low notes and ignores a stray one', () => {
  const at = pitches => suggestTuning(pitches.map((p, i) => n(i, i, i + 1, p)), 'guitar');
  assert.deepEqual(at([40, 45, 52]), E);
  assert.equal(at([38, 45, 38]).at(-1), 38);
  assert.equal(at([36, 43, 48]).at(-1), 36);
  assert.deepEqual(at([20, ...Array(99).fill(47)]), E);
  assert.deepEqual(at([39, 46, 51, 39, 58, 54, 44]), [63, 58, 54, 49, 44, 39]); // Wolf Totem's low notes: E♭ standard, not Drop D
});

test('key signature', () => {
  const scale = root => [0, 2, 4, 5, 7, 9, 11, 0].map((s, i) => n(i, i, i + 1, 60 + root + s));
  for (const root of [0, 2, 5, 7, 10]) assert.equal(findKey(scale(root)), root);
});

test('notes are spelled the way the key spells them', () => {
  const song = { grid: even(100, 20), parts: { khuur: { notes: [63, 66, 68, 70, 73, 65].map((p, i) => n(i + 1, i * 1.2 + 0.3, i * 1.2 + 1.5, p)) } } };
  const { tex } = writePart(song, 'khuur', 'x');
  assert.match(tex, /\\ks (Gb|Db)/);
  assert.match(tex, /Eb4.*Gb4/s);
  assert.ok(!/[A-G]#\d/.test(tex));
  assert.equal(noteName(71, 'Gb'), 'Cb5');
});

test('the notation library reads back exactly what was written', () => {
  for (const split of [4, 3]) for (const [name, low, high, voices] of
    [['khuur', 53, 80, 1], ['guitar', 40, 70, 3], ['bass', 28, 50, 1], ['vocals', 45, 70, 1]]) {
    const notes = randomNotes(7, 60, low, high, voices);
    const song = { grid: even(110, 100, { split, first: 1 }), parts: { [name]: { notes, shift: name === 'khuur' ? 2 : 0 } } };
    const { tex, bars } = writePart(song, name, 'The "HU" \\ Тэст');
    const score = alphaTab.importer.ScoreLoader.loadAlphaTex(tex);
    const read = score.tracks[0].staves[0].bars;
    assert.equal(read.length, bars.length);
    bars.forEach((bar, i) => {
      const beats = read[i].voices[0].beats;
      assert.equal(beats.length, bar.length, `${name} bar ${i}`);
      bar.forEach((piece, j) => {
        const want = !piece.slice ? [] : piece.slice.held?.map(h => h.pitch) ?? piece.slice.notes.map(x => x.pitch + (name === 'khuur' ? 2 : 0));
        assert.deepEqual(beats[j].notes.map(x => x.realValue).sort(), want.sort());
        assert.ok(beats[j].notes.every(x => x.isTieDestination === piece.tied));
        assert.equal(beats[j].playbackDuration, piece.length * (split === 4 ? 240 : 480));
      });
    });
  }
});

test('drums are read back too', () => {
  const notes = Array.from({ length: 40 }, (_, i) => n(i + 1, 0.3 + i * 0.25, 0.35 + i * 0.25, [36, 38, 42][i % 3]));
  const { tex, bars } = writePart({ grid: even(120, 30), parts: { drums: { notes } } }, 'drums', 'x');
  const score = alphaTab.importer.ScoreLoader.loadAlphaTex(tex);
  const heads = score.tracks[0].staves[0].bars.flatMap(b => b.voices[0].beats).flatMap(b => b.notes);
  assert.ok(score.tracks[0].staves[0].isPercussion);
  assert.equal(heads.length, bars.flat().filter(p => p.slice).length);
  assert.equal(heads.length, 40);
  assert.ok(!tex.includes('r.16') && !tex.includes('r.8{d}')); // steady eighths need no short rests
});

const edit = await import('../web/edit.js');
const flat = (notes, line) => slices(notes, line).map(s => [s.from, s.to, ...s.notes.map(x => x.pitch)]);

test('fixing notes', () => {
  const line = timeline({ beats: Array.from({ length: 13 }, (_, i) => i), per_bar: 4, first: 0, split: 4 });
  const start = [n(1, 0, 1, 60), n(2, 1, 1.5, 62), n(3, 1.5, 1.75, 64), n(4, 3, 4, 65)];
  const pick = (notes, id) => slices(notes, line).find(s => s.notes.some(x => x.id === id));
  assert.deepEqual(flat(start, line), [[0, 4, 60], [4, 6, 62], [6, 7, 64], [12, 16, 65]]);

  assert.deepEqual(flat(edit.movePitch(start, 2, 1), line)[1], [4, 6, 63]);
  let now = edit.longer(start, pick(start, 1), line);
  assert.deepEqual(flat(now, line), [[0, 5, 60], [5, 6, 62], [6, 7, 64], [12, 16, 65]]); // takes from its neighbour
  now = edit.longer(now, pick(now, 1), line);
  assert.deepEqual(flat(now, line), [[0, 6, 60], [6, 7, 64], [12, 16, 65]]); // which had one step left
  now = edit.shorter(now, pick(now, 1), line);
  assert.deepEqual(flat(now, line)[0], [0, 5, 60]); // a rest you made stays a rest
  assert.equal(edit.shorter(start, pick(start, 3), line), start);

  const added = edit.fillRest(start, 7, 12, 70, line);
  assert.deepEqual(flat(added.notes, line)[3], [7, 11, 70]);
  assert.equal(added.id, 5);
  const halved = edit.split(start, pick(start, 1), line);
  assert.deepEqual(flat(halved.notes, line).slice(0, 2), [[0, 2, 60], [2, 4, 60]]);
  assert.deepEqual(flat(edit.remove(start, 2), line), [[0, 4, 60], [6, 7, 64], [12, 16, 65]]);
  assert.deepEqual(edit.movePitch([n(1, 0, 1, 42)], 1, 1, true)[0].pitch, 36);
});

test('both backends offer the same things', async () => {
  const { readFile } = await import('node:fs/promises');
  const names = async file => [...(await readFile(new URL('../web/' + file, import.meta.url), 'utf8')).matchAll(/^export (?:const|async function|function) (\w+)/gm)].map(m => m[1]).sort();
  const [web, desktop] = [await names('backend.js'), await names('backend-server.js')];
  assert.deepEqual(desktop.filter(n => n !== 'addLink'), web); // only the desktop can fetch links
});
