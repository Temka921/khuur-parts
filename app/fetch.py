"""Get a song's audio, from YouTube or from a file, as song_dir/source.wav."""
import re
import subprocess
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import soundfile as sf
import yt_dlp

MAX_SECONDS = 15 * 60
_HOSTS = {"youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com"}
_ID = re.compile(r"[A-Za-z0-9_-]{11}")


class FetchError(Exception):
    """Carries a message written for the person using the app."""


def video_id(url: str) -> str | None:
    """The id of the one video a YouTube link points at, ignoring any playlist around it."""
    url = url.strip()
    try:
        link = urlsplit(url if "://" in url else "https://" + url)
        host = (link.hostname or "").lower()
    except ValueError:
        return None
    if link.scheme not in ("http", "https"):
        return None
    path = [p for p in link.path.split("/") if p]
    if host == "youtu.be" and path:
        found = path[0]
    elif host in _HOSTS and path == ["watch"]:
        found = parse_qs(link.query).get("v", [""])[0]
    elif host in _HOSTS and len(path) == 2 and path[0] in ("shorts", "embed", "live"):
        found = path[1]
    else:
        return None
    return found if _ID.fullmatch(found) else None


def explain(error: str) -> str:
    """Turn a yt-dlp error into something worth reading."""
    text = re.sub(r"\x1b\[[0-9;]*m", "", error)
    text = re.sub(r"^ERROR:\s*(\[[^\]]+\]\s*)?([A-Za-z0-9_-]{11}:\s*)?", "", text).strip()
    low = text.lower()
    if "private video" in low:
        return "This video is private."
    if "confirm your age" in low or "age-restricted" in low:
        return "YouTube only shows this video to signed-in adults. Try another upload, or add an audio file."
    if "not a bot" in low or "429" in low:
        return "YouTube is refusing downloads from this connection right now. Try later, or add an audio file."
    if "getaddrinfo" in low or "timed out" in low or "failed to resolve" in low:
        return "Could not reach YouTube. Check the internet connection."
    if "unavailable" in low or "removed" in low or "terminated" in low:
        return "This video is not available."
    return "YouTube did not give the audio: " + text.split("\n")[0][:200]


def _check_length(seconds: float) -> None:
    if seconds > MAX_SECONDS:
        raise FetchError(f"This is longer than {MAX_SECONDS // 60} minutes. Pick a single song.")


def _to_wav(src: Path, song_dir: Path) -> None:
    part = song_dir / "source.part.wav"
    done = subprocess.run(
        ["ffmpeg", "-nostdin", "-v", "error", "-y", "-i", str(src), "-map", "0:a:0",
         "-t", str(MAX_SECONDS + 1), "-ar", "44100", "-ac", "2", str(part)],
        capture_output=True, text=True, errors="replace")
    if done.returncode or not part.exists() or sf.info(str(part)).frames < 44100:
        part.unlink(missing_ok=True)
        raise FetchError("There is no audio in this file that the app can read.")
    if sf.info(str(part)).duration > MAX_SECONDS:
        part.unlink()
        _check_length(MAX_SECONDS + 1)
    part.replace(song_dir / "source.wav")


def download(video: str, song_dir: Path) -> str:
    """Download one video's audio. Returns its title."""
    options = {
        "format": "bestaudio/best", "noplaylist": True, "quiet": True, "no_warnings": True,
        "noprogress": True, "outtmpl": str(song_dir / "download.%(ext)s"),
        "js_runtimes": {"node": {}}, "socket_timeout": 30,
    }
    try:
        with yt_dlp.YoutubeDL(options) as ydl:
            info = ydl.extract_info(f"https://www.youtube.com/watch?v={video}", download=False)
            if info.get("is_live"):
                raise FetchError("This is a live stream. Pick a finished video.")
            _check_length(info.get("duration") or 0)
            info = ydl.process_ie_result(info, download=True)
    except yt_dlp.utils.YoutubeDLError as error:
        raise FetchError(explain(str(error))) from error
    _to_wav(Path(info["requested_downloads"][0]["filepath"]), song_dir)
    for leftover in song_dir.glob("download.*"):
        leftover.unlink()
    return info.get("title") or video


def import_file(src: Path, song_dir: Path) -> None:
    _to_wav(src, song_dir)
