"""The local web server. Only this PC can reach it."""
import hashlib
import logging
import math
import os
import sys
import tempfile
import time
from pathlib import Path
from urllib.parse import urlsplit

from flask import Flask, abort, jsonify, request, send_from_directory

from . import fetch
from .listen import CHANNELS, PARTS
from .pipeline import Library, write_json

HOME = Path(__file__).parent.parent
PORT = 8765
_LOCAL = {"127.0.0.1", "localhost"}
_NOTE = {"id", "start", "end", "pitch"}


def _number(value, low, high) -> bool:
    return type(value) in (int, float) and math.isfinite(value) and low <= value <= high


def check_notes(data) -> bool:
    """Whether saved notes have the shape the app writes, so a bad save cannot ruin a song."""
    try:
        grid, parts, length = data["grid"], data["parts"], data["duration"]
        beats = grid["beats"]
        return (
            data["version"] in (1, 2) and _number(length, 0, 3600)
            and set(data.get("boost", {})) <= set(CHANNELS)
            and all(len(b) <= 10000 and all(_number(v, 0, 24) for v in b) for b in data.get("boost", {}).values())
            and 2 <= len(beats) <= 20000 and all(_number(b, -10, 3700) for b in beats)
            and all(a < b for a, b in zip(beats, beats[1:]))
            and grid["per_bar"] in range(2, 13) and grid["first"] in range(len(beats)) and grid["split"] in (3, 4)
            and set(parts) <= set(PARTS)
            and all(
                len(part["notes"]) <= 50000 and all(
                    set(n) - {"fixed"} == _NOTE and type(n["id"]) is int and type(n["pitch"]) is int and 0 <= n["pitch"] <= 127
                    and _number(n["start"], -10, 3700) and _number(n["end"], n["start"], 3700)
                    for n in part["notes"])
                and _number(part.get("shift", 0), -24, 24) and part.get("view", "notes") in ("notes", "tab")
                and all(type(p) is int and 0 <= p <= 127 for p in part.get("tuning", []))
                and len(part.get("tuning", [])) <= 8
                for part in parts.values()))
    except (KeyError, TypeError, IndexError):
        return False


def create_app(songs: Path) -> Flask:
    app = Flask(__name__, static_folder=None)
    app.config["MAX_CONTENT_LENGTH"] = 500 * 2 ** 20
    library = Library(songs)

    @app.before_request
    def only_this_pc():
        """Stops other websites open in the same browser from using the app."""
        if urlsplit("//" + request.host).hostname not in _LOCAL:
            abort(403)
        origin = request.headers.get("Origin")
        if request.method not in ("GET", "HEAD") and origin != request.host_url.rstrip("/"):
            abort(403)

    @app.errorhandler(413)
    def too_big(_):
        return jsonify(error="That file is too big. Pick a single song."), 413

    def folder(song_id):
        return library.folder(song_id) or abort(404)

    @app.get("/api/songs")
    def list_songs():
        return jsonify(library.songs())

    @app.post("/api/songs")
    def add_song():
        upload = request.files.get("file")
        if upload:
            handle, name = tempfile.mkstemp(dir=songs, suffix=".upload")
            os.close(handle)
            try:
                upload.save(name)
                with open(name, "rb") as data:
                    song_id = hashlib.file_digest(data, "sha256").hexdigest()[:11]
                if not library.folder(song_id):
                    (songs / song_id).mkdir(exist_ok=True)
                    os.replace(name, songs / song_id / "upload")
            finally:
                Path(name).unlink(missing_ok=True)
            return jsonify(library.add(song_id, Path(upload.filename or "Song").stem[:200], "file", time.time()))
        song_id = fetch.video_id(str((request.get_json(silent=True) or {}).get("link", "")))
        if not song_id:
            return jsonify(error="That is not a link to a YouTube video."), 400
        return jsonify(library.add(song_id, "YouTube video", "youtube", time.time()))

    @app.post("/api/songs/<song_id>/retry")
    def retry(song_id):
        folder(song_id)
        library.retry(song_id)
        return "", 204

    @app.post("/api/songs/<song_id>/update")
    def update(song_id):
        folder(song_id)
        library.update(song_id)
        return "", 204

    @app.get("/api/songs/<song_id>/notes")
    def get_notes(song_id):
        return send_from_directory(folder(song_id), "notes.json", max_age=0)

    @app.put("/api/songs/<song_id>/notes")
    def put_notes(song_id):
        data = request.get_json(silent=True)
        if not check_notes(data):
            return jsonify(error="These notes are damaged, so they were not saved."), 400
        write_json(folder(song_id) / "notes.json", data)
        return "", 204

    @app.get("/api/songs/<song_id>/audio")
    def audio(song_id):
        return send_from_directory(folder(song_id), "mixer.flac", conditional=True, mimetype="audio/flac")

    @app.get("/backend.js")
    def backend():
        return send_from_directory(HOME / "web", "backend-server.js", max_age=0)

    @app.get("/")
    @app.get("/<path:name>")
    def page(name="index.html"):
        return send_from_directory(HOME / "web", name, max_age=0)

    return app


if __name__ == "__main__":
    import socket
    import threading
    import webbrowser

    address = f"http://127.0.0.1:{PORT}"
    with socket.socket() as probe:
        running = probe.connect_ex(("127.0.0.1", PORT)) == 0
    if running:
        webbrowser.open(address)
    else:
        if "--no-browser" not in sys.argv:
            threading.Timer(1.5, webbrowser.open, [address]).start()
        logging.getLogger("werkzeug").setLevel(logging.ERROR)
        print(f"Khuur Parts is running at {address}\nClose this window to stop it.")
        create_app(HOME / "songs").run("127.0.0.1", PORT, threaded=True)
