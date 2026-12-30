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

from . import fetch, rhythm, separate, transcribe

SONG_ID = re.compile(r"[A-Za-z0-9_-]{11}")
PARTS = ("khuur", "guitar", "bass", "vocals", "drums")
_PRESENT = 0.05  # a part quieter than this share of the song is leftovers, not an instrument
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


def find_notes(song_dir: Path) -> dict:
    """Listen to each separated instrument. Instruments the song does not have are left out."""
    audio, rate = sf.read(str(song_dir / "mixer.flac"), dtype="float32", always_2d=True)
    track = {name: audio[:, i] / separate.HEADROOM for i, name in enumerate(separate.CHANNELS)}
    song = audio.sum(axis=1) / separate.HEADROOM
    loud = {name: float(np.sqrt(np.mean(sound ** 2))) for name, sound in track.items()}
    whole = np.sqrt(sum(v ** 2 for v in loud.values())) + 1e-9
    listen = {
        "khuur": lambda post: transcribe.melody(post, 46, 89),
        "guitar": lambda post: transcribe.chords(post, 35, 88),
        "bass": lambda post: transcribe.melody(post, 23, 60),
        "vocals": lambda post: transcribe.melody(post, 36, 81),
    }
    grid = rhythm.find_beats(track["drums"], track["bass"], track["guitar"] + track["khuur"], rate)
    parts = {}
    for name in PARTS:
        if loud[name] < _PRESENT * whole or loud[name] < 1e-4:
            continue
        found = (transcribe.drum_hits(track[name], rate) if name == "drums"
                 else listen[name](transcribe.posteriors(track[name], rate)))
        found = audible(found, track[name], song, rate)
        if name in ("khuur", "bass", "vocals"):
            found = one_line(found, grid)
        if len(found) >= 8:
            parts[name] = {"notes": [{"id": i + 1, **n} for i, n in enumerate(found)]}
    return {"version": 1, "duration": round(len(audio) / rate, 3), "grid": grid, "parts": parts}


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
