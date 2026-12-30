"""How accurate is the whole chain? Plays known notes with recorded instruments, mixes them, separates the mix with the
real model, and scores every part. 100% means every note at the right time and pitch and nothing extra.

Run from the project folder:  python -m tests.measure
"""
import json
import subprocess
import tempfile
import time
from pathlib import Path

import numpy as np
import soundfile as sf

from app import listen, pipeline, separate
from tests import make_song as song

PARTS = {"khuur": song.KHUUR, "guitar": song.GUITAR, "bass": song.BASS, "drums": song.DRUMS}
LOUDNESS = {"khuur": .06, "guitar": .07, "bass": .07, "drums": .05}


def report(title, folder, names=tuple(PARTS)):
    found = pipeline.find_parts(folder)
    print(title)
    for name in names:
        part = PARTS[name]
        notes = found["parts"].get(name, {"notes": []})["notes"]
        truth = song.notes(part)
        print(f"  {name:7}{song.score(notes, truth):5.0%}   {len(notes)} found, {len(truth)} played")
    print("  invented parts:", ", ".join(set(found["parts"]) - set(names)) or "none",
          f"  tempo {60 / np.median(np.diff(found['grid']['beats'])):.1f}, played at {song.TEMPO}")


with tempfile.TemporaryDirectory() as folder:
    folder = Path(folder)
    beats = [song.LEAD_IN + i * song.BEAT for i in range(16 * song.TURNS + 1)]
    spec = {"lead": song.LEAD_IN, "grid": {"beats": beats, "per_bar": 4, "first": 0, "split": 4},
            "parts": {name: {"notes": [{"id": i, **n} for i, n in enumerate(song.notes(part), 1)]}
                      for name, part in PARTS.items()}}
    (folder / "spec.json").write_text(json.dumps(spec))
    subprocess.run(["node", str(Path(__file__).parent / "samples" / "render.mjs"), str(folder)], check=True)
    tracks = {name: np.fromfile(folder / f"{name}.f32", np.float32).reshape(-1, 2) for name in PARTS}
    tracks = {name: t * LOUDNESS[name] / np.sqrt((t ** 2).mean()) for name, t in tracks.items()}

    silent = np.zeros(len(tracks["bass"]))
    alone = [tracks[c].mean(axis=1) if c in tracks else silent for c in listen.CHANNELS]
    sf.write(str(folder / "separated.flac"), np.stack(alone, 1) * listen.HEADROOM, song.RATE)
    report("Each instrument recorded alone:", folder)

    for title, names in (("Without guitar", ["khuur", "bass", "drums"]), ("Full band", list(PARTS))):
        sf.write(str(folder / "source.wav"), sum(tracks[n] for n in names), song.RATE)
        start = time.time()
        separate.separate(folder)
        report(f"{title}, mixed together and then separated ({time.time() - start:.0f} s):", folder, names)
