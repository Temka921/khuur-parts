"""Take a song from a link or file to notes, one song at a time, picking up where it left off."""
import json
import logging
import queue
import re
import threading
import time
from pathlib import Path

import numpy as np
import soundfile as sf

from . import fetch, hear, listen, separate

SONG_ID = re.compile(r"[A-Za-z0-9_-]{11}")
log = logging.getLogger("khuur-parts")


def move(old: Path, new: Path) -> None:
    for wait in (.02, .05, .1, .2, .5, 1, 2, 4, None):
        try:
            old.replace(new)
            return
        except PermissionError:  # Windows refuses while anything is reading either file: a player, a virus scanner
            if wait is None:
                raise
            time.sleep(wait)


def write_json(path: Path, data) -> None:
    part = path.with_suffix(".part")
    part.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    move(part, path)


def read_json(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


def find_parts(song_dir: Path, progress=lambda step, done: None) -> dict:
    """separated.flac becomes mixer.flac, with the khuur sorted from other sounds, and the parts."""
    samples, rate = sf.read(str(song_dir / "separated.flac"), dtype="int16", always_2d=True)
    if samples.shape[1] < len(listen.CHANNELS):  # separated by an earlier version, which had no channel for other sounds
        samples = np.pad(samples, ((0, 0), (0, len(listen.CHANNELS) - samples.shape[1])))
    seconds = len(samples) / rate
    expected = {"sounds": 2 * seconds / 2.5 + 1, "notes": 4 * seconds / 1.64 + 1}
    names = {"sounds": "Telling the instruments apart", "notes": "Finding the notes"}
    count = dict.fromkeys(expected, 0)

    def tell(model):
        count[model] += 1
        if count[model] % 10 == 1:
            progress(names[model], min(.99, count[model] / expected[model]))
    parts = hear.answer(listen.find_parts(samples, rate), tell)
    part = song_dir / "mixer.part.flac"
    sf.write(str(part), samples, rate, "PCM_16", format="FLAC")
    move(part, song_dir / "mixer.flac")
    return parts


def notes_version(song_dir: Path) -> int:
    return read_json(song_dir / "notes.json")["version"]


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

    def update(self, song_id: str) -> None:
        """Listens again to a song an earlier version separated. Fixes made to its notes are lost."""
        folder = self.root / song_id
        if read_json(folder / "song.json")["status"] != "ready" or notes_version(folder) >= 2:
            return
        move(folder / "mixer.flac", folder / "separated.flac")
        (folder / "notes.json").unlink()
        self._set(song_id, status="waiting", done=0)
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
            finished = (folder / "notes.json").exists() and (folder / "mixer.flac").exists()
            if not finished and not (folder / "separated.flac").exists():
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
            if not finished:
                notes = find_parts(folder, lambda name, done: self._set(song_id, status="working", step=name, done=round(done, 3)))
                if not notes["parts"]:
                    raise fetch.FetchError("No notes were found in this recording.")
                write_json(folder / "notes.json", notes)
            (folder / "separated.flac").unlink(missing_ok=True)
            self._set(song_id, status="ready", step="", done=1, error="", version=notes_version(folder))
        except fetch.FetchError as error:
            self._set(song_id, status="failed", step=step, error=str(error))
        except Exception as error:
            log.exception("%s failed while: %s", song_id, step)
            self._set(song_id, status="failed", step=step, error=f"Something went wrong: {type(error).__name__}: {error}"[:300])
