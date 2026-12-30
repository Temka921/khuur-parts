// Changes to notes. Each one takes the slice that was clicked and returns the part's new list of notes.
import { slices } from './grid.js';

const DRUM_ORDER = [36, 38, 42];
const at = (line, step) => line.times[Math.min(step, line.times.length - 1)];
const swap = (notes, changed) => notes.map(n => changed.get(n.id) ?? n);

export function movePitch(notes, id, by, drums) {
  return notes.map(n => {
    if (n.id !== id) return n;
    const pitch = drums ? DRUM_ORDER[(DRUM_ORDER.indexOf(n.pitch) + by + 3) % 3] : n.pitch + by;
    return pitch < 0 || pitch > 127 ? n : { ...n, pitch };
  });
}

const resize = (notes, slice, to, line) =>
  swap(notes, new Map(slice.notes.map(n => [n.id, { ...n, end: at(line, to), fixed: true }])));

/** One step longer. If something follows directly, it gives up that step, or disappears if it has none to spare. */
export function longer(notes, slice, line) {
  const to = slice.to + 1;
  if (to >= line.times.length) return notes;
  const next = slices(notes, line).find(s => s.from > slice.from);
  let rest = notes;
  if (next && next.from < to) {
    const ids = new Set(next.notes.map(n => n.id));
    rest = next.to > to ? notes.map(n => ids.has(n.id) ? { ...n, start: at(line, to) } : n)
      : notes.filter(n => !ids.has(n.id));
  }
  return resize(rest, slice, to, line);
}

export function shorter(notes, slice, line) {
  return slice.to - slice.from < 2 ? notes : resize(notes, slice, slice.to - 1, line);
}

export const remove = (notes, id) => notes.filter(n => n.id !== id);

const newId = notes => notes.reduce((top, n) => Math.max(top, n.id), 0) + 1;

/** A new note in a rest, up to one beat long. */
export function fillRest(notes, from, to, pitch, line) {
  const id = newId(notes), end = Math.min(to, from + line.split);
  return { id, notes: [...notes, { id, start: at(line, from), end: at(line, end), pitch, fixed: true }] };
}

/** One held note becomes two shorter ones. */
export function split(notes, slice, line) {
  if (slice.to - slice.from < 2) return { id: slice.notes[0].id, notes };
  const middle = slice.from + ((slice.to - slice.from + 1) >> 1);
  let id = newId(notes) - 1;
  const halves = slice.notes.map(n => ({ ...n, id: ++id, start: at(line, middle), end: at(line, slice.to), fixed: true }));
  return { id: halves[0].id, notes: [...resize(notes, slice, middle, line), ...halves] };
}
