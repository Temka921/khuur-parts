"""Find the beat, so notes can be written into bars."""
import librosa
import numpy as np

from .transcribe import band_attacks

HOP = 256


def find_beats(drums: np.ndarray, bass: np.ndarray, others: np.ndarray, rate: int) -> dict:
    """{"beats": seconds of every beat, "per_bar": 4, "first": index of the beat that starts bar 1, "split": 4 or 3}

    split is how many equal parts a beat divides into: 4 for straight rhythm, 3 for a triplet feel.
    """
    length = len(drums) / rate
    mix = drums + bass + 0.5 * others
    if np.abs(mix).max() < 1e-3:
        return _grid(np.arange(0, length + .5, .5), 0, 4)
    strength = librosa.onset.onset_strength(y=mix, sr=rate, hop_length=HOP, aggregate=np.median)
    _, beats = librosa.beat.beat_track(onset_envelope=strength, sr=rate, hop_length=HOP, start_bpm=105, units="time",
                                       trim=False)
    beats = np.asarray(beats, float)
    if len(beats) < 8:
        return _grid(np.arange(0, length + .5, .5), 0, 4)
    beats = _extend(_straighten(beats), length)
    times, (low, mid) = band_attacks(mix, rate, [(35, 160), (180, 2500)])
    return _grid(beats, _downbeat(beats, times, low, mid, bass, rate), _split(beats, times, low + mid))


def _grid(beats, first, split):
    return {"beats": [round(float(b), 4) for b in beats], "per_bar": 4, "first": int(first), "split": split}


def _straighten(beats, slack=.04, enough=16):
    """Songs recorded to a click keep a steady tempo for long stretches. Wherever at least `enough` beats in a row sit
    within `slack` of an even pulse, use the pulse, and leave the free passages as they were heard."""
    beats, start = beats.copy(), 0
    while start + enough <= len(beats):
        fit, end = None, start + enough
        while end <= len(beats):
            index = np.arange(end - start)
            line = np.polyval(np.polyfit(index, beats[start:end], 1), index)
            if np.abs(line - beats[start:end]).max() > slack:
                break
            fit, end = line, end + 1
        if fit is None:
            start += 1
        else:
            beats[start:start + len(fit)] = fit
            start += len(fit)
    return np.maximum.accumulate(beats + np.arange(len(beats)) * 1e-6)


def _extend(beats, length):
    before, after = beats[1] - beats[0], beats[-1] - beats[-2]
    head = np.arange(beats[0] - before, -before * .5, -before)[::-1]
    tail = np.arange(beats[-1] + after, length + after, after)
    return np.r_[np.maximum(head, 0), beats, tail]


def _near(times, curve, at, reach=.04):
    """The strongest value of the curve close to each moment."""
    a, b = np.searchsorted(times, at - reach), np.searchsorted(times, at + reach)
    return np.array([curve[i:j].max() if j > i else 0 for i, j in zip(a, b)])


def _downbeat(beats, times, low, mid, bass, rate):
    """Bar 1 starts where the bass tends to change note, the low drum lands hardest, and the snare does not."""
    size = 8192
    freqs = np.fft.rfftfreq(size, 1 / rate)
    keep = (freqs > 30) & (freqs < 300)
    sound = []
    for at in (beats[:-1] * rate).astype(int) + int(.05 * rate):
        piece = bass[at:at + size]
        spec = np.abs(np.fft.rfft(np.pad(piece, (0, size - len(piece))) * np.hanning(size)))[keep]
        sound.append(spec / (np.linalg.norm(spec) + 1e-6))
    sound = np.array(sound)
    change = np.r_[0, 1 - (sound[1:] * sound[:-1]).sum(axis=1), 0]
    pull = 2 * change + _near(times, low, beats) / (low.max() + 1e-9) - _near(times, mid, beats) / (mid.max() + 1e-9)
    return int(np.argmax([pull[k::4].mean() for k in range(4)]))


def _split(beats, times, curve):
    gap = np.diff(beats)

    def at(fractions):
        return np.mean([_near(times, curve, beats[:-1] + gap * f, .025).mean() for f in fractions])
    return 3 if at((1 / 3, 2 / 3)) > 1.25 * at((1 / 4, 1 / 2, 3 / 4)) else 4
