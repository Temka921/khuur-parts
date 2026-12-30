"""Turn separated instruments into parts. Shared by the desktop app and the web page, so it needs only numpy, scipy, soxr.

The listening models run differently in each place. find_parts is therefore a generator: it yields a model's name and what
to give it, is sent the model's answer, and in the end returns the parts.
"""
import numpy as np

from . import rhythm, sounds, transcribe

CHANNELS = ("khuur", "guitar", "bass", "drums", "vocals", "other")  # the order in the mixer file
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


def playing(sure: np.ndarray, certain: float = .5, doubtful: float = .03) -> np.ndarray:
    """Where something is bowed. A doubtful moment counts when it runs on from a certain one."""
    edges = np.flatnonzero(np.diff(np.r_[0, sure > doubtful, 0].astype(np.int8)))
    found = np.zeros(len(sure), bool)
    for a, b in zip(edges[::2], edges[1::2]):
        found[a:b] = (sure[a:b] > certain).any()
    return found


def divide(samples: np.ndarray, rate: int):
    """Sorts the khuur from everything else, in place. A generator, like find_parts.

    The separator does not know the khuur. It leaves it among all sounds it cannot name, and where the band is loud it
    often files it under guitar. So listen to both channels: what is bowed is the khuur, the unnamed rest is "other".
    """
    khuur, guitar, other = (CHANNELS.index(name) for name in ("khuur", "guitar", "other"))
    share = {}
    for channel in (khuur, guitar):
        times, sure = yield from sounds.bowed(samples[:, channel].astype(np.float32) / (32768 * HEADROOM), rate)
        share[channel] = times, playing(sure).astype(np.float32)
    for start in range(0, len(samples), 10 * rate):  # ten seconds at a time keeps memory small
        piece = samples[start:start + 10 * rate]
        now = (start + np.arange(len(piece))) / rate
        named, misfiled = (np.interp(now, *share[c]) * piece[:, c] for c in (khuur, guitar))
        piece[:, other] = np.round(piece[:, khuur] - named)
        piece[:, guitar] = np.round(piece[:, guitar] - misfiled)
        piece[:, khuur] = np.clip(np.round(named + misfiled), -32768, 32767)


def steady(sound: np.ndarray, rate: int, most: float = 12) -> list[int]:
    """How many dB to raise an instrument, every half second, so that it keeps its volume when heard alone.

    The more instruments play at once, the more of each one the separator loses to the others.
    """
    step = rate // 2
    count = -(-len(sound) // step)
    power = np.array([np.mean(sound[i * step:(i + 1) * step] ** 2) for i in range(count)])
    heard = power > max(1e-5, np.percentile(power, 95) / 1000)  # not silence, and within 30 dB of its loudest
    if not heard.any():
        return [0] * count
    around = np.ones(9)  # the four seconds around each moment, so that the music's own accents stay
    smooth = np.convolve(power * heard, around, "same") / np.maximum(np.convolve(heard, around, "same"), 1)
    level = 10 * np.log10(np.maximum(smooth, 1e-9))
    lift = np.clip(np.percentile(level[heard], 80) - level, 0, most)
    return [int(v) for v in np.round(np.where(heard, lift, 0))]


def find_parts(samples: np.ndarray, rate: int):
    """samples: 16-bit, one column per channel, with "other" still empty. Sorts the channels in place and returns the
    parts. Instruments the song does not have are left out."""
    tab = samples[:, CHANNELS.index("guitar")].copy()  # the tab keeps what is sorted away, in case it was guitar after all
    yield from divide(samples, rate)

    def track(name):
        return samples[:, CHANNELS.index(name)].astype(np.float32) / (32768 * HEADROOM)

    song = sum(track(name) for name in CHANNELS)
    loud = {name: float(np.sqrt(np.mean(track(name) ** 2))) for name in CHANNELS}
    whole = np.sqrt(sum(v ** 2 for v in loud.values())) + 1e-9
    line, several = transcribe.melody, transcribe.chords
    kinds = {"khuur": (line, 46, 89), "guitar": (several, 35, 88), "bass": (line, 23, 60), "vocals": (line, 36, 81)}
    boost = {name: steady(track(name), rate) for name in CHANNELS}
    grid = rhythm.find_beats(track("drums"), track("bass"), track("guitar") + track("khuur") + track("other"), rate)
    parts = {}
    for name in PARTS:
        if name != "guitar" and (loud[name] < _PRESENT * whole or loud[name] < 1e-4):
            continue
        if name == "drums":
            found = audible(transcribe.drum_hits(track(name), rate), track(name), song, rate)
        else:
            read, low, high = kinds[name]
            sound = tab.astype(np.float32) / (32768 * HEADROOM) if name == "guitar" else track(name)
            found = audible(read((yield from transcribe.posteriors(sound, rate)), low, high), sound, song, rate)
        if name in kinds and kinds[name][0] is line:
            found = one_line(found, grid)
        if len(found) >= 8:
            parts[name] = {"notes": [{"id": i + 1, **n} for i, n in enumerate(found)]}
    return {"version": 2, "duration": round(len(samples) / rate, 3), "grid": grid, "parts": parts, "boost": boost}
