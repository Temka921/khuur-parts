import numpy as np
import pytest

from app import hear, rhythm, transcribe
from tests import make_song as song

RATE = song.RATE


def heard(audio, rate):
    return hear.answer(transcribe.posteriors(audio, rate))


@pytest.fixture(scope="module")
def tracks():
    return song.render()


def test_khuur_melody(tracks):
    found = transcribe.melody(heard(tracks["khuur"], RATE), 46, 89)
    assert song.score(found, song.notes(song.KHUUR)) > .9
    assert all(a["end"] <= b["start"] + .02 for a, b in zip(found, found[1:]))


def test_bass_line(tracks):
    found = transcribe.melody(heard(tracks["bass"], RATE), 23, 60)
    assert song.score(found, song.notes(song.BASS)) > .9


def test_guitar_chords(tracks):
    found = transcribe.chords(heard(tracks["guitar"], RATE), 35, 88)
    assert song.score(found, song.notes(song.GUITAR)) > .7


def test_drums(tracks):
    found, truth = transcribe.drum_hits(tracks["drums"], RATE), song.notes(song.DRUMS)
    for pitch in (transcribe.KICK, transcribe.SNARE, transcribe.CYMBAL):
        assert song.score([n for n in found if n["pitch"] == pitch], [n for n in truth if n["pitch"] == pitch]) > .9


def test_beats(tracks):
    grid = rhythm.find_beats(tracks["drums"], tracks["bass"], tracks["guitar"] + tracks["khuur"], RATE)
    beats = np.array(grid["beats"])
    assert abs(60 / np.median(np.diff(beats)) - song.TEMPO) < .5
    bar = (beats[grid["first"]] - song.LEAD_IN) / (4 * song.BEAT)
    assert abs(bar - round(bar)) < .02
    assert grid["split"] == 4
    assert beats[-1] >= len(tracks["drums"]) / RATE and beats[0] >= 0 and (np.diff(beats) > 0).all()


def test_steady_stretches_are_evened_out_and_free_ones_kept():
    shake = np.random.default_rng(2).uniform(-.02, .02, 200)
    free = np.cumsum(np.r_[0, np.random.default_rng(3).uniform(.5, 1.1, 30)])
    steady = free[-1] + .7 * np.arange(1, 170)
    fixed = rhythm._straighten(np.r_[free, steady + shake[:169]])
    assert np.abs(fixed[60:] - steady[29:]).max() < .015
    assert np.abs(fixed[:20] - free[:20]).max() < .05 and (np.diff(fixed) > 0).all()


def test_times_do_not_drift():
    t = np.arange(RATE * 60) / RATE
    late = np.where((t > 57) & (t < 58), np.sin(2 * np.pi * 440 * t), 0) * .4
    found = transcribe.melody(heard(late, RATE), 46, 89)
    assert [n["pitch"] for n in found] == [69] and abs(found[0]["start"] - 57) < .05


def test_silence_has_no_notes():
    silence = np.zeros(RATE * 5, np.float32)
    post = heard(silence, RATE)
    assert transcribe.melody(post, 46, 89) == [] and transcribe.chords(post, 35, 88) == []
    assert transcribe.drum_hits(silence, RATE) == []
    assert len(rhythm.find_beats(silence, silence, silence, RATE)["beats"]) > 8
