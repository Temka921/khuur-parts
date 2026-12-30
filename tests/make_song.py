"""A made-up song with known notes: khuur melody, distorted guitar, bass and drums."""
import numpy as np
from scipy.signal import butter, lfilter

RATE = 44100
TEMPO = 96
BEAT = 60 / TEMPO
LEAD_IN = 0.37  # the song does not start exactly on a beat

KHUUR = [(0, 1, 58), (1, .5, 60), (1.5, .5, 62), (2, 2, 65), (4, .5, 65), (4.5, .5, 67), (5, 1, 65), (6, 1, 62),
         (7, 1, 60), (8, 1.5, 62), (9.5, .5, 60), (10, 1, 58), (11, 1, 55), (12, 1, 58), (13, 1, 60), (14, 2, 58)]
ROOTS = [34, 34, 39, 41]
GUITAR = [(bar * 4 + b, d, n) for bar in range(4) for b, d in ((0, .5), (.5, .25), (.75, .25), (1, 1), (2, .5), (2.5, .5), (3, 1))
          for n in (ROOTS[bar] + 12, ROOTS[bar] + 19)]
BASS = [(bar * 4 + b, d, ROOTS[bar]) for bar in range(4) for b, d in ((0, 1), (1, .5), (1.5, .5), (2, 1), (3, 1))]
DRUMS = [(bar * 4 + b, .1, p) for bar in range(4) for b, p in
         [(0, 36), (1.5, 36), (2, 36), (1, 38), (3, 38)] + [(i / 2, 42) for i in range(8)]]
TURNS = 2  # times the four bars repeat


def notes(part):
    return [{"start": LEAD_IN + (r * 16 + b) * BEAT, "end": LEAD_IN + (r * 16 + b + d) * BEAT, "pitch": p}
            for r in range(TURNS) for b, d, p in part]


def _hz(pitch):
    return 440 * 2 ** ((pitch - 69) / 12)


def _bowed(pitch, t):
    phase = 2 * np.pi * np.cumsum(_hz(pitch) * (1 + .004 * np.sin(2 * np.pi * 5.5 * t) * np.minimum(1, t / .3))) / RATE
    wave = sum(np.sin(k * phase) / k ** 1.1 for k in range(1, 16))
    return wave * np.minimum(1, t / .04)


def _plucked(pitch, t, bright):
    return sum(np.sin(2 * np.pi * k * _hz(pitch) * t) / k ** bright * np.exp(-t * (1 + .4 * k)) for k in range(1, 12))


def _drum(pitch, t, rng):
    noise = rng.standard_normal(len(t))
    if pitch == 36:
        return 1.6 * np.sin(2 * np.pi * (50 * t + 4 * (1 - np.exp(-t * 35)))) * np.exp(-t * 14)
    if pitch == 38:
        return .7 * np.sin(2 * np.pi * 190 * t) * np.exp(-t * 22) + .5 * noise * np.exp(-t * 20)
    return .35 * lfilter(*butter(4, 7000 / (RATE / 2), "high"), noise) * np.exp(-t * 45)


def render():
    """{"khuur": audio, ...}, each as long as the song."""
    size = int((LEAD_IN + 16 * TURNS * BEAT + 1.5) * RATE)
    rng = np.random.default_rng(1)
    out = {}
    for name, part, level in (("khuur", KHUUR, .11), ("guitar", GUITAR, .3), ("bass", BASS, .3), ("drums", DRUMS, .4)):
        track = np.zeros(size)
        for n in notes(part):
            a = int(n["start"] * RATE)
            ring = .35 if name == "drums" else n["end"] - n["start"]
            t = np.arange(int(ring * RATE)) / RATE
            sound = (_bowed(n["pitch"], t) if name == "khuur" else _drum(n["pitch"], t, rng) if name == "drums"
                     else _plucked(n["pitch"], t, 1.0 if name == "guitar" else 1.6))
            sound = sound * np.minimum(1, (ring - t) / .015)
            track[a:a + len(t)] += sound[:size - a]
        if name == "guitar":
            track = lfilter(*butter(2, 4500 / (RATE / 2)), np.tanh(3 * track))
        out[name] = (track * level).astype(np.float32)
    return out


def score(found, truth, slack=.07):
    """F1: 1.0 means every note found at the right time and pitch, and nothing extra."""
    left, hit = list(found), 0
    for n in truth:
        match = next((f for f in left if f["pitch"] == n["pitch"] and abs(f["start"] - n["start"]) <= slack), None)
        if match:
            left.remove(match)
            hit += 1
    return 2 * hit / max(1, len(found) + len(truth))
