import subprocess

import pytest

from app import fetch

ID = "jM8dCGIm6yc"


@pytest.mark.parametrize("url", [
    f"https://www.youtube.com/watch?v={ID}",
    f"https://www.youtube.com/watch?v={ID}&list=RD{ID}&start_radio=1",
    f"https://www.youtube.com/watch?list=RD{ID}&v={ID}&t=43s",
    f"https://youtu.be/{ID}?si=abc",
    f"https://music.youtube.com/watch?v={ID}",
    f"https://m.youtube.com/watch?v={ID}",
    f"https://www.youtube.com/shorts/{ID}",
    f"https://www.youtube.com/embed/{ID}",
    f"  youtube.com/watch?v={ID} ",
])
def test_finds_the_one_video(url):
    assert fetch.video_id(url) == ID


@pytest.mark.parametrize("url", [
    "", "hello", "https://vimeo.com/12345", f"https://youtube.com.evil.test/watch?v={ID}",
    f"https://evil.test/watch?v={ID}", f"https://youtube.com@evil.test/watch?v={ID}",
    "https://www.youtube.com/playlist?list=PL123", "https://www.youtube.com/watch?v=short",
    f"file:///youtube.com/watch?v={ID}", f"https://www.youtube.com/watch?v={ID}/../../x", "https://[bad",
])
def test_refuses_anything_else(url):
    assert fetch.video_id(url) is None


@pytest.mark.parametrize("raw, says", [
    (f"\x1b[0;31mERROR:\x1b[0m [youtube] {ID}: Private video. Sign in if you've been granted access", "private"),
    (f"ERROR: [youtube] {ID}: Video unavailable", "not available"),
    (f"ERROR: [youtube] {ID}: Sign in to confirm you’re not a bot", "refusing"),
    ("ERROR: Unable to download API page: [Errno 11001] getaddrinfo failed", "internet"),
])
def test_errors_are_readable(raw, says):
    message = fetch.explain(raw)
    assert says in message and "ERROR" not in message and "\x1b" not in message


def tone(path, seconds):
    subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", f"sine=d={seconds}", str(path)], check=True)


def test_imports_a_file(tmp_path):
    tone(tmp_path / "in.mp3", 2)
    fetch.import_file(tmp_path / "in.mp3", tmp_path)
    info = fetch.sf.info(str(tmp_path / "source.wav"))
    assert (info.samplerate, info.channels) == (44100, 2) and 1.9 < info.duration < 2.2


def test_file_without_audio_is_refused(tmp_path):
    (tmp_path / "in.mp3").write_text("not audio")
    with pytest.raises(fetch.FetchError, match="no audio"):
        fetch.import_file(tmp_path / "in.mp3", tmp_path)
    assert not (tmp_path / "source.wav").exists()


def test_long_file_is_refused(tmp_path, monkeypatch):
    monkeypatch.setattr(fetch, "MAX_SECONDS", 3)
    tone(tmp_path / "in.wav", 6)
    with pytest.raises(fetch.FetchError, match="longer"):
        fetch.import_file(tmp_path / "in.wav", tmp_path)
    assert not (tmp_path / "source.wav").exists()
