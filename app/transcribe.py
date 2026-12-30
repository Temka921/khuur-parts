"""Turn separated audio into notes.

A note is {"start", "end", "pitch"}: seconds, seconds, MIDI number.
"""
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

import numpy as np
import onnxruntime as ort
import soxr
from scipy.signal import butter, find_peaks, sosfiltfilt, stft

RATE = 22050
HOP = 256
LOWEST = 21  # MIDI number of the model's first pitch
WINDOW = 2 * RATE - HOP
EDGE = 15  # frames dropped from each side of a window, where the model has no context
FPS = RATE / HOP

KICK, SNARE, CYMBAL = 36, 38, 42


@dataclass
class Posteriors:
    """How strongly the model hears each pitch sounding (note) and starting (onset), frame by frame."""
    times: np.ndarray
    note: np.ndarray
    onset: np.ndarray


@lru_cache(1)
def _session():
    path = Path(__file__).parent / "models" / "basic_pitch.onnx"
    return ort.InferenceSession(str(path), providers=["CPUExecutionProvider"])


def posteriors(audio: np.ndarray, rate: int) -> Posteriors:
    audio = soxr.resample(audio.astype(np.float32), rate, RATE)
    stride = WINDOW - 2 * EDGE * HOP
    padded = np.concatenate([np.zeros(EDGE * HOP, np.float32), audio, np.zeros(WINDOW, np.float32)])
    session, name = _session(), _session().get_inputs()[0].name
    times, notes, onsets = [], [], []
    for start in range(0, len(audio), stride):
        out = session.run(None, {name: padded[start:start + WINDOW][None, :, None]})
        note, onset = _note_and_onset(out)
        keep = slice(EDGE, len(note) - EDGE)
        notes.append(note[keep])
        onsets.append(onset[keep])
        times.append((start + np.arange(len(notes[-1])) * HOP) / RATE)
    times = np.concatenate(times)
    inside = times < len(audio) / RATE
    return Posteriors(times[inside], np.concatenate(notes)[inside], np.concatenate(onsets)[inside])


def _note_and_onset(outputs):
    order = {o.name: i for i, o in enumerate(_session().get_outputs())}
    return (outputs[order["StatefulPartitionedCall:1"]][0], outputs[order["StatefulPartitionedCall:2"]][0])


def melody(post: Posteriors, low: int, high: int, quiet: float = 0.25, change: float = 1.2) -> list[dict]:
    """The single strongest line between two pitches.

    Finds the path through the pitches (or silence) that collects the most strength, where every change of pitch has a
    price. The price keeps vibrato, slides and overtones from being written as extra notes.
    """
    heard = post.note[:, low - LOWEST:high - LOWEST + 1]
    gain = np.concatenate([np.full((len(heard), 1), quiet, np.float32), heard], axis=1)
    score = gain[0].copy()
    back = np.zeros(gain.shape, np.int16)
    stay = np.arange(gain.shape[1])
    for t in range(1, len(gain)):
        best = int(score.argmax())
        jump = score[best] - change
        back[t] = np.where(score >= jump, stay, best)
        score = np.maximum(score, jump) + gain[t]
    path = np.empty(len(gain), int)
    path[-1] = score.argmax()
    for t in range(len(gain) - 1, 0, -1):
        path[t - 1] = back[t, path[t]]

    notes = []
    edges = np.flatnonzero(np.diff(path)) + 1
    for a, b in zip(np.r_[0, edges], np.r_[edges, len(path)]):
        if path[a]:
            pitch = int(path[a]) - 1 + low
            starts = [a] + [p for p in _onset_peaks(post, pitch, a, b) if p - a > 0.09 * FPS]
            notes += [_note(post, s, e, pitch) for s, e in zip(starts, starts[1:] + [b])]
    return [n for n in notes if n["end"] - n["start"] >= 0.07]


def chords(post: Posteriors, low: int, high: int, sounding: float = 0.3, starting: float = 0.5) -> list[dict]:
    """Every note between two pitches, for instruments that play several at once."""
    notes = []
    for pitch in range(low, high + 1):
        on = post.note[:, pitch - LOWEST] > sounding
        gaps = np.flatnonzero(np.diff(np.r_[0, on.astype(np.int8), 0]))
        runs = []
        for a, b in zip(gaps[::2], gaps[1::2]):
            if runs and a - runs[-1][1] <= 4:
                runs[-1][1] = b
            else:
                runs.append([a, b])
        for a, b in runs:
            peaks = _onset_peaks(post, pitch, max(0, a - 3), b, starting)
            strong = post.note[a:b, pitch - LOWEST].mean() > 0.55 and b - a > 0.15 * FPS
            starts = peaks or ([a] if strong else [])
            notes += [_note(post, s, e, pitch) for s, e in zip(starts, starts[1:] + [b])]
    return sorted((n for n in notes if n["end"] - n["start"] >= 0.06), key=lambda n: (n["start"], n["pitch"]))


def _onset_peaks(post, pitch, a, b, height=0.5):
    peaks, _ = find_peaks(np.r_[0, post.onset[a:b, pitch - LOWEST], 0], height=height, distance=int(0.08 * FPS))
    return [int(a + p - 1) for p in peaks]


def _note(post, a, b, pitch):
    end = post.times[b] if b < len(post.times) else post.times[-1] + HOP / RATE
    return {"start": round(float(post.times[a]), 3), "end": round(float(end), 3), "pitch": int(pitch)}


def band_attacks(audio: np.ndarray, rate: int, bands) -> tuple[np.ndarray, np.ndarray]:
    """How sharply the sound gets louder over time, for each (low, high) band in Hz."""
    hop = rate // 200
    rows = []
    for low, high in bands:
        size = 3072 if low < 100 else 1024  # must span several cycles, or every cycle looks like an attack
        lag = 6 if low < 100 else 2
        freqs, times, spec = stft(audio, rate, nperseg=size, noverlap=size - hop, boundary="zeros", padded=True)
        level = np.log1p(200 * np.abs(spec[(freqs >= low) & (freqs < high)]).astype(np.float32)).mean(axis=0)
        rise = np.maximum(0, level[lag:] - level[:-lag])
        rows.append(np.r_[np.zeros(lag // 2), rise, np.zeros(lag)][:len(audio) // hop])
    return np.arange(len(rows[0])) * hop / rate, np.stack(rows)


def _thump(audio, rate, times):
    """How fast the low end swells. Plain loudness, so the rumble between kicks stays small next to a kick."""
    def filtered(sound, cut, kind):
        return sosfiltfilt(butter(4 if kind == "band" else 2, cut, kind, fs=rate, output="sos"), sound)
    swell = np.sqrt(np.maximum(filtered(filtered(audio, [35, 110], "band") ** 2, 20, "low"), 0))[::rate // 200]
    return np.pad(np.maximum(0, swell[6:] - swell[:-6]), (3, len(times)))[:len(times)]


def drum_hits(audio: np.ndarray, rate: int) -> list[dict]:
    """Kick by its low thump, snare by the rattle of its wires, cymbals by their hiss."""
    times, (snare, cymbal) = band_attacks(audio, rate, [(1500, 6000), (7000, 16000)])
    step = 1 / (times[1] - times[0])
    hits, curves = {}, {KICK: _thump(audio, rate, times), SNARE: snare, CYMBAL: cymbal}
    for pitch, share, least in ((KICK, .3, .003), (SNARE, .45, .05), (CYMBAL, .3, .05)):
        top = np.percentile(curves[pitch], 99.5)
        found = find_peaks(curves[pitch], height=share * top, prominence=share * top * .7, distance=int(.07 * step))[0]
        hits[pitch] = times[found] if top > least else np.array([])
    # A snare's body also thumps. Next to a snare, only a full-strength thump counts as a kick.
    low = np.interp(hits[KICK], times, curves[KICK]) / (np.percentile(curves[KICK], 99.5) + 1e-9)
    beside = np.array([np.abs(hits[SNARE] - t).min(initial=9) < .04 for t in hits[KICK]], bool)
    hits[KICK] = hits[KICK][~beside | (low > .6)]
    return [{"start": round(float(t), 3), "end": round(float(t) + .1, 3), "pitch": pitch}
            for t, pitch in sorted((t, pitch) for pitch, found in hits.items() for t in found)]
