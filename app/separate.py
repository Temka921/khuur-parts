"""Split source.wav into its instruments, stored as one file with a channel for each.

One file keeps every instrument on the same clock, so the mixer can never drift.
"""
from pathlib import Path
from typing import Callable

import numpy as np
import soundfile as sf
from demucs_onnx.inference import MODEL_REGISTRY, N_SAMPLES as WINDOW, _make_transition_window, download_single_model
import onnxruntime as ort

CHANNELS = ("khuur", "guitar", "bass", "drums", "vocals")
# The model does not know the khuur. It puts most of a bowed string into "piano" and the rest into "other"
# (measured with tests/measure.py), so the khuur channel is both together.
_STEMS = (("other", "piano"), ("guitar",), ("bass",), ("drums",), ("vocals",))
HEADROOM = 0.7  # separated parts can be louder than the song they came from
RATE = 44100


def separate(song_dir: Path, progress: Callable[[float], None] = lambda done: None) -> None:
    """Works through the song in overlapping windows, writing as it goes, so memory use stays flat."""
    sources = MODEL_REGISTRY["htdemucs_6s"].sources
    rows = [[sources.index(s) for s in stems] for stems in _STEMS]
    session = ort.InferenceSession(str(download_single_model("htdemucs_6s")), providers=["CPUExecutionProvider"])
    fade = _make_transition_window(WINDOW)
    stride = WINDOW - WINDOW // 4

    part = song_dir / "mixer.part.flac"
    with sf.SoundFile(str(song_dir / "source.wav")) as src, \
            sf.SoundFile(str(part), "w", RATE, len(CHANNELS), "PCM_16", format="FLAC") as out:
        total = src.frames
        held = np.zeros((WINDOW, len(CHANNELS)), np.float32)
        weight = np.zeros((WINDOW, 1), np.float32)
        for start in range(0, total, stride):
            src.seek(start)
            chunk = src.read(WINDOW, dtype="float32", always_2d=True)
            size = len(chunk)
            mix = np.pad(chunk, ((0, WINDOW - size), (0, 0))).T[None]
            stems = session.run(["stems"], {"mix": mix})[0][0].mean(axis=1)
            stems = np.stack([stems[r].sum(axis=0) for r in rows], axis=1)
            held[:size] += stems[:size] * fade[:size, None]
            weight[:size, 0] += fade[:size]
            ready = min(stride, total - start)
            out.write(np.clip(held[:ready] / np.maximum(weight[:ready], 1e-8) * HEADROOM, -1, 1))
            held = np.concatenate([held[stride:], np.zeros((stride, len(CHANNELS)), np.float32)])
            weight = np.concatenate([weight[stride:], np.zeros((stride, 1), np.float32)])
            progress(min(1.0, (start + stride) / total))
    part.replace(song_dir / "mixer.flac")
