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


def test_khuur_is_gathered_and_other_sounds_leave_it(monkeypatch):
    """The khuur channel holds khuur, then noise. The guitar channel holds guitar, then misfiled khuur."""
    verdicts = iter([lambda t: t < 10, lambda t: t >= 10])

    def bowed(audio, rate):
        times = np.arange(0, 20.5, .5)
        return times, next(verdicts)(times).astype(float)
        yield
    monkeypatch.setattr(sounds, "bowed", bowed)
    samples = np.zeros((RATE * 20, len(listen.CHANNELS)), np.int16)
    for name in ("khuur", "guitar", "bass", "drums", "vocals"):
        samples[:, listen.CHANNELS.index(name)] = tone(HERTZ[name]) * 32767
    before = samples.copy()
    finish(listen.divide(samples, RATE))

    def holds(name, half):
        """Which channels' original sound is found in this channel now."""
        part = slice(RATE, 9 * RATE) if half == 1 else slice(11 * RATE, 19 * RATE)
        now = samples[part, listen.CHANNELS.index(name)].astype(float)
        return {n for n in HERTZ if now.any() and before[part, listen.CHANNELS.index(n)].any()
                and abs(np.corrcoef(now, before[part, listen.CHANNELS.index(n)])[0, 1]) > .5}
    assert (holds("khuur", 1), holds("khuur", 2)) == ({"khuur"}, {"guitar"})
    assert (holds("guitar", 1), holds("guitar", 2)) == ({"guitar"}, set())
    assert (holds("other", 1), holds("other", 2)) == (set(), {"khuur"})
    assert np.abs(samples.sum(1, dtype=int) - before.sum(1, dtype=int)).max() <= 3  # the whole song sounds the same
    for name in ("bass", "drums", "vocals"):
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
