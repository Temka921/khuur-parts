"""Tells what kind of sound is playing, moment by moment, so that only a bowed string is ever taken for the khuur.

LAION's CLAP model puts a sound and a written description into the same space, where close means alike. The descriptions
were turned into numbers beforehand (models/sounds.json, made by tests/samples/describe.mjs), so only the half of the
model that listens is needed here.
"""
import json
from pathlib import Path

import numpy as np
import soxr

RATE = 48000
WINDOW, STEP = 5.0, 2.5  # seconds listened to at once, and between listens
_SIZE, _HOP, _MELS = 1024, 480, 64


def _mel_filters():
    def to_mel(hz):
        return np.where(hz < 1000, hz * 3 / 200, 15 + np.log(np.maximum(hz, 1e-9) / 1000) * 27 / np.log(6.4))

    def to_hz(mel):
        return np.where(mel < 15, mel * 200 / 3, 1000 * np.exp((mel - 15) * np.log(6.4) / 27))

    edges = to_hz(np.linspace(to_mel(np.array(50.)), to_mel(np.array(14000.)), _MELS + 2))
    freqs = np.linspace(0, RATE / 2, _SIZE // 2 + 1)[:, None]
    rise, fall = (freqs - edges[:-2]) / np.diff(edges)[:-1], (edges[2:] - freqs) / np.diff(edges)[1:]
    return np.maximum(0, np.minimum(rise, fall)) * 2 / (edges[2:] - edges[:-2])


def _features(audio):
    """What CLAP expects: ten seconds of log-mel spectrum. Shorter sound is repeated to fill them."""
    full = np.zeros(10 * RATE, np.float32)
    repeated = np.tile(audio, len(full) // len(audio))
    full[:len(repeated)] = repeated
    padded = np.pad(full, _SIZE // 2, mode="reflect")
    frames = np.lib.stride_tricks.sliding_window_view(padded, _SIZE)[::_HOP]
    power = np.abs(np.fft.rfft(frames * np.hanning(_SIZE + 1)[:-1], axis=1)) ** 2
    return (10 * np.log10(np.maximum(1e-10, power @ _mel_filters()))).astype(np.float32)[None, None]


def bowed(audio: np.ndarray, rate: int, silence: float = 0.0018):
    """A generator: yields ("sounds", input) for the model, is sent its answers, and returns how sure it is, 0 to 1, that
    a bowed string is what is playing: two arrays, times in seconds and certainty."""
    known = json.loads((Path(__file__).parent / "models" / "sounds.json").read_text(encoding="utf-8"))
    texts = np.array(known["embeddings"], np.float32)
    is_bowed = np.array([kind == "khuur" for kind, _ in known["from"]])
    audio = soxr.resample(audio.astype(np.float32), rate, RATE)
    size, length = int(WINDOW * RATE), len(audio) / RATE
    times = np.arange(0, length + .5, .5)
    total, votes = np.zeros(len(times)), np.zeros(len(times))
    for start in np.arange(0, max(length - WINDOW, 0) + STEP, STEP):
        piece = audio[int(start * RATE):int(start * RATE) + size]
        if len(piece) < RATE:
            continue
        sure = 0.0
        if np.sqrt(np.mean(piece ** 2)) > silence:
            heard, = yield "sounds", _features(piece)
            heard = heard.ravel() / np.linalg.norm(heard)
            alike = np.exp(100 * (texts @ heard) - 100 * (texts @ heard).max())
            sure = alike[is_bowed].sum() / alike.sum()
        covers = (times >= start) & (times < start + WINDOW)
        total[covers] += sure
        votes[covers] += 1
    return times, total / np.maximum(votes, 1)
