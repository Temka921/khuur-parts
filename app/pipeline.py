"""Take a song from a link or file to notes, one song at a time, picking up where it left off."""
import json
import logging
import queue
import re
import threading
import time
from pathlib import Path

import soundfile as sf

from . import fetch, hear, listen, separate

SONG_ID = re.compile(r"[A-Za-z0-9_-]{11}")
log = logging.getLogger("khuur-parts")


def write_json(path: Path, data) -> None:
    part = path.with_suffix(".part")
    part.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    for wait in (.02, .05, .1, .2, .5, 1, None):
        try:
            part.replace(path)
            return
        except PermissionError:  # Windows refuses while anything, such as a virus scanner, is reading the old file
            if wait is None:
                raise
            time.sleep(wait)


def read_json(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


def find_notes(song_dir: Path) -> dict:
    return hear.answer(listen.find_notes(*sf.read(str(song_dir / "mixer.flac"), dtype="int16", always_2d=True)))


class Library:
    """Every song, each in its own folder, and the one worker that processes them."""

    def __init__(self, root: Path):
        self.root = root
        root.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()
        self._queue: queue.Queue[str] = queue.Queue()
        for song in self.songs():
            if song["status"] in ("waiting", "working"):  # the app was closed part-way
                self._set(song["id"], status="waiting", step="", done=0)
                self._queue.put(song["id"])
        threading.Thread(target=self._work, daemon=True).start()

    def folder(self, song_id: str) -> Path | None:
        path = self.root / song_id
        return path if SONG_ID.fullmatch(song_id) and (path / "song.json").exists() else None

    def songs(self) -> list[dict]:
        with self._lock:
            found = [read_json(p) for p in self.root.glob("*/song.json")]
        return sorted(found, key=lambda s: s["added"], reverse=True)

    def add(self, song_id: str, title: str, source: str, added: float) -> dict:
        with self._lock:
            path = self.root / song_id / "song.json"
            if path.exists():
                return read_json(path)
            path.parent.mkdir(exist_ok=True)
            song = {"id": song_id, "title": title, "source": source, "added": added,
                    "status": "waiting", "step": "", "done": 0, "error": ""}
            write_json(path, song)
        self._queue.put(song_id)
        return song

    def retry(self, song_id: str) -> None:
        with self._lock:
            path = self.root / song_id / "song.json"
            song = read_json(path)
            if song["status"] != "failed":
                return
            write_json(path, song | {"status": "waiting", "error": "", "done": 0})
        self._queue.put(song_id)

    def _set(self, song_id: str, **changes) -> None:
        with self._lock:
            path = self.root / song_id / "song.json"
            write_json(path, read_json(path) | changes)

    def _work(self) -> None:
        while True:
            song_id = self._queue.get()
            try:
                self.process(song_id)
            except Exception:
                log.exception("could not record the state of %s", song_id)

    def process(self, song_id: str) -> None:
        """Each step is skipped if its result is already there."""
        folder = self.root / song_id
        step = "Getting the audio"
        try:
            if not (folder / "mixer.flac").exists():
                if not (folder / "source.wav").exists():
                    self._set(song_id, status="working", step=step, done=0)
                    if read_json(folder / "song.json")["source"] == "youtube":
                        self._set(song_id, title=fetch.download(song_id, folder))
                    else:
                        fetch.import_file(folder / "upload", folder)
                        (folder / "upload").unlink()
                step = "Separating the instruments"
                self._set(song_id, status="working", step=step, done=0)
                separate.separate(folder, lambda done: self._set(song_id, done=round(done, 3)))
            (folder / "source.wav").unlink(missing_ok=True)
            step = "Finding the notes"
            if not (folder / "notes.json").exists():
                self._set(song_id, status="working", step=step, done=0)
                notes = find_notes(folder)
                if not notes["parts"]:
                    raise fetch.FetchError("No notes were found in this recording.")
                write_json(folder / "notes.json", notes)
            self._set(song_id, status="ready", step="", done=1, error="")
        except fetch.FetchError as error:
            self._set(song_id, status="failed", step=step, error=str(error))
        except Exception as error:
            log.exception("%s failed while: %s", song_id, step)
            self._set(song_id, status="failed", step=step, error=f"Something went wrong: {type(error).__name__}: {error}"[:300])
