// Writes one part in alphaTex, the text format the notation library draws.
import { timeline, slices, writeBars, tempo } from './grid.js';
import { fret, handFor, suggestTuning } from './tab.js';

export const PARTS = {
  khuur: { label: 'Khuur', clef: 'treble', hint: 'Bars are left empty where no khuur could be heard clearly.', tabHint: 'Upper line: thin string. Lower line: thick string. ′ and ″ are one and two octaves higher.' },
  guitar: { label: 'Guitar', tab: true },
  bass: { label: 'Bass', tab: true },
  vocals: { label: 'Vocals' },
  drums: { label: 'Drums', drums: true },
};
/** Whether a part is shown as tab. The khuur can be either. */
export const asTab = (part, name) => !!PARTS[name].tab || (name === 'khuur' && part.view === 'tab');
/** Half steps between what is heard and what is written. Guitar tab shows where to press, so it is never shifted. */
export const shiftOf = (part, name) => PARTS[name].tab ? 0 : part.shift ?? 0;

/**
 * A khuur has no frets, so its tab names the note to find on each string. The notation library can only draw numbers
 * there. It is given the note's own number, counted from C0, and web/letters.js draws the letter in its place.
 */
const C0 = 12;
/** ′ and ″ mark the second and third octave above the low string. */
export function letterFor(number, lowString, key) {
  const pitch = number + C0, name = noteName(pitch, key).replace(/-?\d+$/, '').replace('#', '♯').replace('b', '♭');
  return name + ['', '′', '″', '‴'][Math.max(0, Math.min(3, Math.floor((pitch - lowString) / 12)))];
}

const DRUMS = { 36: 'KickHit', 38: 'SnareHit', 42: 'HiHatClosed' };
const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const KEYS = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
const SIGNS = [0, 5, 2, 3, 4, 1, 6, 1, 4, 3, 2, 5];
const LENGTH = {
  4: { 1: '16', 2: '8', 3: '8{d}', 4: '4', 6: '4{d}', 8: '2', 12: '2{d}', 16: '1' },
  3: { 1: '8', 2: '4', 3: '4{d}', 6: '2{d}', 12: '1{d}' },
};
const FLATS = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
const FLAT_KEYS = ['Db', 'Eb', 'F', 'Gb', 'Ab', 'Bb'];

/** A note's name the way its key spells it: E♭ in a flat key, D♯ in a sharp one. */
export function noteName(pitch, key = 'C') {
  const octave = Math.floor(pitch / 12) - 1;
  if (key === 'Gb' && pitch % 12 === 11) return 'Cb' + (octave + 1);
  return (FLAT_KEYS.includes(key) ? FLATS : NAMES)[pitch % 12] + octave;
}

/** The key signature that needs the fewest extra sharps and flats. */
export function findKey(notes) {
  const weight = Array(12).fill(0);
  for (const n of notes) weight[n.pitch % 12] += n.end - n.start;
  const total = weight.reduce((a, b) => a + b, 0) || 1;
  const fit = KEYS.map((_, k) => [0, 2, 4, 5, 7, 9, 11].reduce((sum, s) => sum + weight[(k + s) % 12], 0) / total - SIGNS[k] * 0.002);
  return fit.indexOf(Math.max(...fit));
}

/**
 * Everything needed to show a part:
 * tex, the bars, the timeline, the tuning used, and how many notes cannot be played in it.
 */
export function writePart(song, name, title) {
  const kind = PARTS[name], part = song.parts[name], line = timeline(song.grid);
  const tab = asTab(part, name), shift = shiftOf(part, name);
  let found = slices(part.notes, line);
  const heard = shift ? part.notes.map(n => ({ ...n, pitch: n.pitch + shift })) : part.notes;
  const tuning = tab ? part.tuning ?? suggestTuning(heard, name) : null, letters = tab && !kind.tab;
  let missing = 0;
  if (tab) {
    fret(found.map(s => s.notes.map(n => n.pitch + shift)), tuning, handFor(name)).forEach((held, i) => {
      missing += found[i].notes.length - held.length;
      found[i].held = held;
    });
    found = found.filter(s => s.held.length); // a note that cannot be played leaves a rest
  }
  if (kind.drums) found.forEach((s, i) => { // a hit has no length, so write it up to the next hit or beat
    s.to = Math.min(found[i + 1]?.from ?? Infinity, (Math.floor(s.from / line.split) + 1) * line.split);
  });
  const bars = writeBars(found, line, { ties: !kind.drums });
  const pitched = Object.entries(song.parts).filter(([p]) => p !== 'drums').flatMap(([, p]) => p.notes);
  const key = KEYS[(findKey(pitched) + shift + 120) % 12];
  const write = (piece) => {
    const { slice, tied, length } = piece, value = LENGTH[line.split][length];
    let heads = [];
    if (slice && kind.drums) heads = slice.notes.map(n => DRUMS[n.pitch]).filter(Boolean);
    else if (slice && tab) heads = slice.held.map(h => `${letters ? h.pitch - C0 : h.fret}.${h.string}${tied ? '{t}' : ''}`);
    else if (slice) heads = slice.notes.map(n => noteName(n.pitch + shift, key) + (tied ? '{t}' : ''));
    return (heads.length ? `(${heads.join(' ')})` : 'r') + '.' + value;
  };
  const text = s => '"' + s.replace(/["\\]/g, "'") + '"';
  const { per_bar: perBar } = song.grid, straight = line.split === 4;
  const middle = part.notes.map(n => n.pitch + shift).sort((a, b) => a - b)[part.notes.length >> 1] ?? 60;
  const head = [
    `\\title ${text(title)}`, `\\subtitle ${text(kind.label + (letters ? `, strings ${tuning.map(t => letterFor(t - C0, t, key)).reverse().join(' and ')}` : ''))}`,
    `\\tempo ${Math.round(tempo(song.grid) * (straight ? 1 : 1.5))}`,
    `\\track ${text(kind.label)} ${text(kind.label)} { instrument ${kind.drums ? 'percussion' : { guitar: 30, bass: 33 }[name] ?? 40} }`,
    `\\staff {${tab ? 'tabs' : 'score'}}`,
    letters ? `\\tuning (${tuning.map(() => 'C0').join(' ')}) { hide }` : tab ? `\\tuning (${tuning.map(t => noteName(t)).join(' ')})` : '',
    kind.drums ? '\\articulation defaults' : '',
    `\\ts ${straight ? `${perBar} 4` : `${perBar * 3} 8`}`,
    kind.drums ? '\\clef neutral' : `\\ks ${key} \\clef ${kind.clef ?? (middle < 57 ? 'bass' : 'treble')}`,
  ].filter(Boolean).join('\n');
  return { tex: head + '\n' + bars.map(b => b.map(write).join(' ')).join(' |\n'), bars, line, tuning, missing, key, letters };
}
