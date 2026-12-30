"""Turn separated instruments into parts. Shared by the desktop app and the web page, so it needs only numpy, scipy, soxr.

The note model runs differently in each place. find_notes is therefore a generator: it yields a stretch of audio, is sent
what the model heard in it, and in the end returns the parts.
"""
import numpy as np

from . import rhythm, transcribe

CHANNELS = ("khuur", "guitar", "bass", "drums", "vocals")  # the order in the mixer file
HEADROOM = 0.7  # separated parts can be louder than the song they came from, so they are stored a little quieter
PARTS = ("khuur", "guitar", "bass", "vocals", "drums")
_PRESENT = 0.05  # a part quieter than this share of the song is leftovers, not an instrument


def audible(notes: list[dict], sound: np.ndarray, song: np.ndarray, rate: int) -> list[dict]:
    """Drops notes where an instrument is so faint next to the song that what is left is leakage from the others."""
    def level(audio):
        power = np.cumsum(np.r_[0, audio.astype(np.float64) ** 2])
        a = np.clip((np.array([n["start"] for n in notes]) - .15) * rate, 0, len(audio)).astype(int)
        b = np.clip((np.array([n["end"] for n in notes]) + .15) * rate, 0, len(audio)).astype(int)
        return np.sqrt((power[b] - power[a]) / np.maximum(1, b - a))
    if not notes:
        return []
    own = level(sound)
    return [n for n, keep in zip(notes, (own > .0018) & (own > .08 * level(song))) if keep]


def one_line(notes: list[dict], grid: dict) -> list[dict]:
    """Where two notes of a melody would be written at the same instant, keeps the longer one."""
    beats, split = grid["beats"], grid["split"]
    steps = np.interp(np.arange(0, len(beats) - 1 + 1e-9, 1 / split), np.arange(len(beats)), beats)
    longest = {}
    for note in notes:
        step = int(np.abs(steps - note["start"]).argmin())
        if step not in longest or note["end"] - note["start"] > longest[step]["end"] - longest[step]["start"]:
            longest[step] = note
    return list(longest.values())


def find_notes(samples: np.ndarray, rate: int):
    """samples: 16-bit, one column per channel. Instruments the song does not have are left out."""
    def track(name):
        return samples[:, CHANNELS.index(name)].astype(np.float32) / (32768 * HEADROOM)

    song = sum(track(name) for name in CHANNELS)
    loud = {name: float(np.sqrt(np.mean(track(name) ** 2))) for name in CHANNELS}
    whole = np.sqrt(sum(v ** 2 for v in loud.values())) + 1e-9
    line, several = transcribe.melody, transcribe.chords
    kinds = {"khuur": (line, 46, 89), "guitar": (several, 35, 88), "bass": (line, 23, 60), "vocals": (line, 36, 81)}
    grid = rhythm.find_beats(track("drums"), track("bass"), track("guitar") + track("khuur"), rate)
    parts = {}
    for name in PARTS:
        if loud[name] < _PRESENT * whole or loud[name] < 1e-4:
            continue
        if name == "drums":
            found = transcribe.drum_hits(track(name), rate)
        else:
            read, low, high = kinds[name]
            found = read((yield from transcribe.posteriors(track(name), rate)), low, high)
        found = audible(found, track(name), song, rate)
        if name in kinds and kinds[name][0] is line:
            found = one_line(found, grid)
        if len(found) >= 8:
            parts[name] = {"notes": [{"id": i + 1, **n} for i, n in enumerate(found)]}
    return {"version": 1, "duration": round(len(samples) / rate, 3), "grid": grid, "parts": parts}
