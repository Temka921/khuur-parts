// Places notes that were heard at some second onto the sixteenths (or triplets) of written bars.

/** The time of every smallest step in the song. Step 0 is the start of the first written bar. */
export function timeline(grid) {
  const { beats, per_bar: perBar, first, split } = grid;
  const lead = (perBar - (first % perBar)) % perBar; // beats missing before the first beat to fill its bar
  const gap = beats[1] - beats[0];
  const all = [...Array.from({ length: lead }, (_, i) => beats[0] - (lead - i) * gap), ...beats];
  const times = [];
  for (let b = 0; b + 1 < all.length; b++)
    for (let k = 0; k < split; k++) times.push(all[b] + ((all[b + 1] - all[b]) * k) / split);
  const size = perBar * split;
  const last = all[all.length - 1], step = (last - all[all.length - 2]) / split;
  for (let k = 0; times.length % size || k === 0; k++) times.push(last + k * step);
  return { times, size, split, bars: times.length / size };
}

export function nearest(times, t) {
  let lo = 0, hi = times.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (times[mid] < t) lo = mid + 1; else hi = mid;
  }
  return lo > 0 && t - times[lo - 1] <= times[lo] - t ? lo - 1 : lo;
}

/** Notes that start together become one slice. A slice lasts until its notes end or the next slice starts. */
export function slices(notes, line) {
  const groups = new Map();
  for (const note of notes) {
    const from = nearest(line.times, note.start);
    const to = Math.max(from + 1, nearest(line.times, note.end));
    if (!groups.has(from)) groups.set(from, { from, to, notes: [] });
    const group = groups.get(from);
    group.to = Math.max(group.to, to);
    if (!group.notes.some(n => n.pitch === note.pitch)) group.notes.push(note);
  }
  const found = [...groups.values()].sort((a, b) => a.from - b.from);
  found.forEach((s, i) => {
    const next = found[i + 1]?.from ?? line.times.length;
    const chosen = s.notes.some(n => n.fixed); // its length was set by hand
    if (s.to > next || (next - s.to === 1 && !chosen)) s.to = next; // a one-step gap is breath, not a written rest
    s.notes.sort((a, b) => b.pitch - a.pitch);
  });
  return found;
}

const LENGTHS = { 4: [16, 12, 8, 6, 4, 3, 2, 1], 3: [12, 6, 3, 2, 1] };

/** Cuts a stretch into lengths that can be written as single notes, keeping the beats visible. */
export function pieces(from, to, { size, split }) {
  const cut = [];
  for (let at = from; at < to;) {
    const room = Math.min(to - at, size - (at % size)), offset = (at % size) % split;
    const fits = d => d <= room &&
      (offset === 0 || offset + d <= split || (split === 4 && offset === 2 && d === 4));
    const length = LENGTHS[split].find(fits);
    cut.push({ at, length });
    at += length;
  }
  return cut;
}

/** Bars of {at, length, slice|null, tied}. Every bar is exactly full. */
export function writeBars(found, line, { ties = true } = {}) {
  const bars = Array.from({ length: line.bars }, () => []);
  const put = (from, to, slice) => pieces(from, to, line).forEach((p, i) => {
    const sounding = slice && (ties || i === 0);
    bars[Math.floor(p.at / line.size)].push({ ...p, slice: sounding ? slice : null, tied: !!sounding && i > 0 });
  });
  let at = 0;
  for (const s of found) {
    if (s.from > at) put(at, s.from, null);
    put(s.from, s.to, s);
    at = s.to;
  }
  if (at < line.times.length) put(at, line.times.length, null);
  return bars;
}

export const tempo = grid => {
  const gaps = grid.beats.slice(1).map((b, i) => b - grid.beats[i]).sort((a, b) => a - b);
  return 60 / gaps[gaps.length >> 1];
};

/** An even beat at a chosen tempo, lined up with the beat that starts a bar. */
export function withTempo(grid, bpm, length) {
  const gap = 60 / bpm, anchor = grid.beats[grid.first];
  const before = Math.floor(Math.max(0, anchor) / gap);
  const count = before + Math.ceil(Math.max(0, length - anchor) / gap) + 2;
  return { ...grid, beats: Array.from({ length: count }, (_, i) => anchor + (i - before) * gap), first: before };
}
