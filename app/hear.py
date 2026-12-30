"""Runs the two listening models on the desktop: Spotify's Basic Pitch for notes, LAION's CLAP for kinds of sound."""
from functools import lru_cache
from pathlib import Path

import onnxruntime as ort
from huggingface_hub import hf_hub_download

CLAP = {"repo_id": "Xenova/clap-htsat-unfused", "filename": "onnx/audio_model_quantized.onnx",
        "revision": "c28f2883575e590e04d3146ff0713c2448d691ba"}
_ANSWERS = {"notes": ["StatefulPartitionedCall:1", "StatefulPartitionedCall:2"], "sounds": ["audio_embeds"]}


@lru_cache(2)
def _session(model):
    path = Path(__file__).parent / "models" / "basic_pitch.onnx" if model == "notes" else hf_hub_download(**CLAP)
    return ort.InferenceSession(str(path), providers=["CPUExecutionProvider"])


def answer(steps, tell=lambda model: None):
    """Drives a generator from listen.py, transcribe.py or sounds.py to its result. tell hears which model is next."""
    heard = None
    while True:
        try:
            model, given = steps.send(heard)
        except StopIteration as done:
            return done.value
        tell(model)
        session = _session(model)
        heard = session.run(_ANSWERS[model], {session.get_inputs()[0].name: given})
