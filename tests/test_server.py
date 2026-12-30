import io
import itertools
import json
import threading
import time

import numpy as np
import pytest
import soundfile as sf

from app import fetch, listen, pipeline, separate, server, sounds
from tests import make_song as song

ID = "jM8dCGIm6yc"
LINK = f"https://www.youtube.com/watch?v={ID}&list=RD{ID}&start_radio=1"
HERE = {"Origin": "http://localhost"}


def fake_download(video, folder):
    sf.write(str(folder / "source.wav"), np.zeros((44100, 2)), 44100)
    return "A song"


def fake_separate(folder, progress=lambda p: None):
    progress(.5)
    tracks = song.render()
    silent = np.zeros_like(tracks["bass"])
    sf.write(str(folder / "separated.flac"), np.stack([tracks.get(c, silent) for c in listen.CHANNELS], 1) * .7, 44100)


@pytest.fixture(autouse=True)
def ears(monkeypatch):
    """Stands in for the model that names sounds. It is asked about the khuur channel, then about the guitar channel."""
    verdicts = itertools.cycle([1.0, 0.0])

    def bowed(audio, rate):
        times = np.arange(0, len(audio) / rate + .5, .5)
        return times, np.full(len(times), next(verdicts))
        yield
    monkeypatch.setattr(sounds, "bowed", bowed)


@pytest.fixture
def fakes(monkeypatch):
    monkeypatch.setattr(fetch, "download", fake_download)
    monkeypatch.setattr(separate, "separate", fake_separate)


def wait(client, status):
    for _ in range(600):
        found = client.get("/api/songs").json[0]
        if found["status"] == status:
            return found
        assert found["status"] in ("waiting", "working"), found
        time.sleep(.1)
    raise AssertionError(found)


def test_link_to_notes(tmp_path, fakes):
    client = server.create_app(tmp_path).test_client()
    assert client.post("/api/songs", json={"link": LINK}, headers=HERE).json["id"] == ID
    assert client.post("/api/songs", json={"link": LINK}, headers=HERE).json["id"] == ID
    assert wait(client, "ready")["title"] == "A song"
    assert len(client.get("/api/songs").json) == 1
    notes = client.get(f"/api/songs/{ID}/notes").json
    assert set(notes["parts"]) == {"khuur", "guitar", "bass", "drums"}  # no singer in this song
    assert server.check_notes(notes)
    assert not (tmp_path / ID / "source.wav").exists()

    piece = client.get(f"/api/songs/{ID}/audio", headers={"Range": "bytes=0-3"})
    assert piece.status_code == 206 and piece.data == b"fLaC"

    notes["parts"]["khuur"]["notes"][0]["pitch"] = 70
    notes["parts"]["khuur"]["view"] = "tab"
    assert client.put(f"/api/songs/{ID}/notes", json=notes, headers=HERE).status_code == 204
    assert client.get(f"/api/songs/{ID}/notes").json["parts"]["khuur"]["notes"][0]["pitch"] == 70
    for ruin in ({}, [], notes | {"parts": {"x": {}}}, notes | {"grid": notes["grid"] | {"beats": [2, 1]}},
                 notes | {"grid": notes["grid"] | {"split": 7}}, notes | {"boost": {"khuur": [99]}},
                 notes | {"parts": {"khuur": notes["parts"]["khuur"] | {"view": "x"}}}):
        assert client.put(f"/api/songs/{ID}/notes", json=ruin, headers=HERE).status_code == 400
    assert client.get(f"/api/songs/{ID}/notes").json == notes


def test_saving_waits_for_a_reader(tmp_path):
    path = tmp_path / "song.json"
    pipeline.write_json(path, {"a": 1})
    reader = open(path)
    threading.Timer(.3, reader.close).start()
    pipeline.write_json(path, {"a": 2})
    assert pipeline.read_json(path) == {"a": 2}


def test_notes_heard_only_as_leakage_are_dropped():
    t = np.arange(44100 * 4) / 44100
    song_sound = .3 * np.sin(2 * np.pi * 110 * t)
    own = np.where(t < 2, .1, .004) * np.sin(2 * np.pi * 440 * t)
    notes = [{"start": s, "end": s + .5, "pitch": 69} for s in (0, 1, 2.5, 3.2)]
    assert [n["start"] for n in listen.audible(notes, own, song_sound, 44100)] == [0, 1]
    assert [n["start"] for n in listen.audible(notes, own, own, 44100)] == [0, 1, 2.5, 3.2]  # quiet solo stays


def test_a_melody_is_one_line():
    grid = {"beats": [0, 1, 2, 3], "split": 4}
    note = lambda start, end, pitch: {"start": start, "end": end, "pitch": pitch}
    slide, held, later = note(.95, 1.02, 58), note(1.02, 1.8, 59), note(1.8, 2.5, 61)
    assert listen.one_line([slide, held, later], grid) == [held, later]


def test_reopening_continues_from_the_last_finished_step(tmp_path, monkeypatch):
    folder = tmp_path / ID
    folder.mkdir()
    fake_separate(folder)
    (folder / "song.json").write_text(json.dumps({"id": ID, "title": "Half done", "source": "youtube", "added": 1,
                                                  "status": "working", "step": "", "done": .4, "error": ""}))
    monkeypatch.setattr(fetch, "download", lambda *a: pytest.fail("downloaded again"))
    monkeypatch.setattr(separate, "separate", lambda *a: pytest.fail("separated again"))
    assert wait(server.create_app(tmp_path).test_client(), "ready")["title"] == "Half done"


def test_a_song_from_an_earlier_version_can_be_updated(tmp_path, monkeypatch):
    monkeypatch.setattr(separate, "separate", lambda *a: pytest.fail("separated again"))
    folder = tmp_path / ID
    folder.mkdir()
    fake_separate(folder)
    old, rate = sf.read(str(folder / "separated.flac"))
    sf.write(str(folder / "mixer.flac"), old[:, :5], rate)  # it had no channel for other sounds
    (folder / "separated.flac").unlink()
    (folder / "notes.json").write_text(json.dumps({"version": 1}))
    (folder / "song.json").write_text(json.dumps({"id": ID, "title": "Old", "source": "youtube", "added": 1,
                                                  "status": "ready", "step": "", "done": 1, "error": ""}))
    client = server.create_app(tmp_path).test_client()
    assert client.post(f"/api/songs/{ID}/update", headers=HERE).status_code == 204
    assert wait(client, "ready")["version"] == 2
    assert sf.info(str(folder / "mixer.flac")).channels == 6
    assert "khuur" in client.get(f"/api/songs/{ID}/notes").json["parts"]
    before = (folder / "notes.json").read_bytes()
    client.post(f"/api/songs/{ID}/update", headers=HERE)  # nothing left to update, so fixes are safe
    assert (folder / "notes.json").read_bytes() == before


def test_failure_names_the_step_and_retry_works(tmp_path, fakes, monkeypatch):
    def broken(*_):
        raise fetch.FetchError("This video is private.")
    monkeypatch.setattr(fetch, "download", broken)
    client = server.create_app(tmp_path).test_client()
    client.post("/api/songs", json={"link": LINK}, headers=HERE)
    failed = wait(client, "failed")
    assert (failed["step"], failed["error"]) == ("Getting the audio", "This video is private.")
    monkeypatch.setattr(fetch, "download", fake_download)
    assert client.post(f"/api/songs/{ID}/retry", headers=HERE).status_code == 204
    wait(client, "ready")


def test_recording_without_music(tmp_path, fakes, monkeypatch):
    monkeypatch.setattr(separate, "separate", lambda folder, progress: sf.write(
        str(folder / "separated.flac"), np.zeros((44100 * 3, len(listen.CHANNELS))), 44100))
    client = server.create_app(tmp_path).test_client()
    client.post("/api/songs", json={"link": LINK}, headers=HERE)
    assert "No notes" in wait(client, "failed")["error"]


def test_upload_of_something_that_is_not_audio(tmp_path):
    client = server.create_app(tmp_path).test_client()
    client.post("/api/songs", data={"file": (io.BytesIO(b"nope"), "Хүн.mp3")}, headers=HERE)
    failed = wait(client, "failed")
    assert failed["title"] == "Хүн" and "no audio" in failed["error"]
    assert list(tmp_path.glob("*.upload")) == []


@pytest.mark.parametrize("link", ["", "https://vimeo.com/1", "file:///c:/x"])
def test_other_links_are_refused(tmp_path, link):
    reply = server.create_app(tmp_path).test_client().post("/api/songs", json={"link": link}, headers=HERE)
    assert reply.status_code == 400 and "YouTube" in reply.json["error"]


def test_other_sites_cannot_use_the_app(tmp_path):
    client = server.create_app(tmp_path).test_client()
    assert client.get("/api/songs", headers={"Host": "evil.test"}).status_code == 403
    assert client.post("/api/songs", json={"link": LINK}, headers={"Origin": "https://evil.test"}).status_code == 403
    assert client.post("/api/songs", json={"link": LINK}).status_code == 403
    assert client.get("/api/songs").json == []


def test_the_page_talks_to_this_app(tmp_path):
    page = server.create_app(tmp_path).test_client().get("/backend.js").get_data(as_text=True)
    assert "/api/songs" in page and "indexedDB" not in page


@pytest.mark.parametrize("path", ["/api/songs/..%2f..%2fapp/notes", "/api/songs/aaaaaaaaaaa/notes", "/..%2fapp%2fserver.py",
                                  "/../requirements.txt"])
def test_paths_stay_inside(tmp_path, path):
    assert server.create_app(tmp_path).test_client().get(path).status_code == 404
