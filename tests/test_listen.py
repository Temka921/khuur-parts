import numpy as np

from app import listen, sounds

RATE = 8000
HERTZ = {name: 100 + 50 * i for i, name in enumerate(listen.CHANNELS)}


def tone(hertz, seconds=20, loud=.2):
    return loud * np.sin(2 * np.pi * hertz * np.arange(RATE * seconds) / RATE)


def finish(steps):
    try:
        next(steps)
    except StopIteration as done:
        return done.value


def test_a_doubtful_moment_counts_only_next_to_a_certain_one():
    sure = np.array([0, .2, .9, .3, .02, .3, .3, 0, .6])
    assert listen.playing(sure).tolist() == [False, True, True, True, False, False, False, False, True]


def test_khuur_is_sorted_from_background_and_nothing_else_is_touched(monkeypatch):
    """The khuur channel holds khuur for ten seconds, then noise."""
    def bowed(audio, rate):
        times = np.arange(0, 20.5, .5)
        return times, (times < 10).astype(float)
        yield
    monkeypatch.setattr(sounds, "bowed", bowed)
    samples = np.zeros((RATE * 20, len(listen.CHANNELS)), np.int16)
    for name in ("khuur", "guitar", "bass", "drums", "vocals"):
        samples[:, listen.CHANNELS.index(name)] = tone(HERTZ[name]) * 32767
    before = samples.copy()
    finish(listen.divide(samples, RATE))

    khuur, other = listen.CHANNELS.index("khuur"), listen.CHANNELS.index("other")
    first, second = slice(0, 9 * RATE), slice(11 * RATE, None)
    assert (samples[first, khuur] == before[first, khuur]).all() and not samples[first, other].any()
    assert (samples[second, other] == before[second, khuur]).all() and not samples[second, khuur].any()
    assert (samples.sum(1, dtype=int) == before.sum(1, dtype=int)).all()  # the whole song sounds the same
    for name in ("guitar", "bass", "drums", "vocals"):
        assert (samples[:, listen.CHANNELS.index(name)] == before[:, listen.CHANNELS.index(name)]).all()


def test_an_instrument_keeps_its_volume_when_heard_alone():
    sound = tone(440, 60)
    sound[20 * RATE:40 * RATE] *= .3  # the band comes in, and the separator loses 10 dB of it
    sound[50 * RATE:] = 0
    boost = np.array(listen.steady(sound.astype(np.float32), RATE))
    assert len(boost) == 120
    assert (abs(boost[46:74] - 10) <= 1).all() and boost[2:34].max() <= 1
    assert boost[102:].max() == 0  # silence is not turned up
    assert listen.steady(np.zeros(RATE * 5, np.float32), RATE) == [0] * 10


def test_steady_volume_never_turns_up_too_far():
    sound = tone(440, 40)
    sound[20 * RATE:] *= .05
    assert max(listen.steady(sound.astype(np.float32), RATE)) == 12
