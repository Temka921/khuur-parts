"""Runs the note model (Spotify's Basic Pitch) on the desktop."""
from functools import lru_cache
from pathlib import Path

import onnxruntime as ort


@lru_cache(1)
def _session():
    return ort.InferenceSession(str(Path(__file__).parent / "models" / "basic_pitch.onnx"),
                                providers=["CPUExecutionProvider"])


def answer(steps):
    """Drives a generator from listen.py or transcribe.py to its result."""
    heard = None
    while True:
        try:
            window = steps.send(heard)
        except StopIteration as done:
            return done.value
        heard = _session().run(["StatefulPartitionedCall:1", "StatefulPartitionedCall:2"],
                               {"serving_default_input_2:0": window})
