// Chooses a tuning, and where on the neck to play each note. Strings run from highest to lowest.

const down = (strings, by) => strings.map(s => s - by);
const drop = strings => [...strings.slice(0, -1), strings.at(-1) - 2];
const E_GUITAR = [64, 59, 55, 50, 45, 40], E_BASS = [43, 38, 33, 28];
const family = base => [
  ['E standard', base], ['Drop D', drop(base)],
  ['E♭ standard', down(base, 1)], ['Drop D♭', drop(down(base, 1))],
  ['D standard', down(base, 2)], ['Drop C', drop(down(base, 2))],
  ['C♯ standard', down(base, 3)], ['Drop B', drop(down(base, 3))],
  ['C standard', down(base, 4)], ['Drop B♭', drop(down(base, 4))],
  ['B standard', down(base, 5)], ['Drop A', drop(down(base, 5))],
].map(([name, strings]) => ({ name, strings }));
export const TUNINGS = { guitar: family(E_GUITAR), bass: family(E_BASS) };

/**
 * Standard tuning if it reaches the low notes. Otherwise the tuning whose lowest string is at, or just under, the lowest
 * note and whose open strings are played most. A few stray lower notes are ignored as mishearings.
 */
export function suggestTuning(notes, kind) {
  const pitches = notes.map(n => n.pitch).sort((a, b) => a - b);
  const lowest = pitches[Math.floor(pitches.length * 0.02)] ?? 127;
  const standard = TUNINGS[kind][0].strings;
  if (standard.at(-1) <= lowest) return standard;
  const open = strings => pitches.filter(p => strings.includes(p)).length;
  const near = TUNINGS[kind].map(t => t.strings).filter(s => s.at(-1) <= lowest && s.at(-1) >= lowest - 2);
  return near.length ? near.reduce((a, b) => (open(b) > open(a) ? b : a)) : TUNINGS[kind].at(-1).strings;
}

const FRETS = 20, STRETCH = 4, KEEP = 24;

/** Every way to hold these pitches (high to low), one string each, within reach of one hand. */
function shapes(pitches, tuning) {
  const found = [];
  const place = (i, string, held) => {
    if (i === pitches.length) {
      const pressed = held.filter(h => h.fret > 0).map(h => h.fret);
      const low = Math.min(...pressed), high = Math.max(...pressed);
      if (pressed.length && high - low > STRETCH) return;
      const skipped = held.length ? held.at(-1).string - held[0].string + 1 - held.length : 0; // must be muted
      found.push({ held, hand: pressed.length ? low : null, cost: skipped * 2 +
                   (pressed.length ? (high - low) * 0.5 + low * 0.12 + Math.max(0, high - 12) * 0.5 : 0) });
      return;
    }
    for (let s = string; s < tuning.length; s++) {
      const fret = pitches[i] - tuning[s];
      if (fret >= 0 && fret <= FRETS) place(i + 1, s + 1, [...held, { string: s + 1, fret, pitch: pitches[i] }]);
    }
  };
  place(0, 0, []);
  return found.sort((a, b) => a.cost - b.cost).slice(0, KEEP);
}

/** As many of the pitches as can be held at once; the lowest note matters most, then the highest. */
function playable(pitches, tuning) {
  let left = pitches.filter(p => tuning.some(s => p >= s && p - s <= FRETS));
  while (left.length) {
    const found = shapes(left, tuning);
    if (found.length) return found;
    left = left.length > 2 ? left.filter((_, i) => i !== left.length - 2) : left.slice(-1);
  }
  return [];
}

/** For each chord, [{string, fret, pitch}], choosing the path with the least hand movement. */
export function fret(chords, tuning) {
  const steps = [];
  chords.forEach((pitches, at) => {
    const options = playable(pitches, tuning);
    if (!options.length) return;
    const before = steps.at(-1)?.options;
    steps.push({ at, options: options.map(o => {
      let best = { total: 0, from: null, hand: o.hand ?? 0 };
      if (before) {
        best = { total: Infinity };
        for (const p of before) {
          const hand = o.hand ?? p.hand, total = p.total + Math.abs(hand - p.hand);
          if (total < best.total) best = { total, from: p, hand };
        }
      }
      return { ...o, ...best, total: best.total + o.cost };
    }) });
  });
  const result = chords.map(() => []);
  let pick = steps.at(-1)?.options.reduce((a, b) => (b.total < a.total ? b : a));
  for (let i = steps.length - 1; i >= 0; i--) {
    result[steps[i].at] = pick.held;
    pick = pick.from;
  }
  return result;
}
