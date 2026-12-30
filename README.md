# Khuur Parts

Turns a song into parts you can practise: notes or two-string tab for the morin khuur (horse head fiddle), tab for guitar and bass, notes
for vocals, and a simple drum part. Made for songs, like The HU's, that have no published notes.

**Open it: https://temka921.github.io/khuur-parts/**

- **Mixer:** hear one instrument alone at a steady volume, or mute it and play along with the band.
- **Practice:** slow a song down without changing its pitch, loop bars, follow the moving marker.
- **Fix:** click a wrong note and correct it. Correct the tempo or where a bar starts.
- **Print:** one part at a time, on paper or as a PDF.

## Two ways to use it

**In your browser**, at the link above. Nothing to install. Choose a song file and keep the page open while it works. Your
own device does everything, so the song is never uploaded, and finished songs stay in that browser. A web page cannot
download from YouTube, so this version needs a file. Use a computer: phones may not have enough memory.

**On a Windows PC**, which is about twice as fast and also takes YouTube links. You need [Node.js](https://nodejs.org) 22 or
newer, [ffmpeg](https://ffmpeg.org) and about 1 GB of free disk space. No graphics card needed.

1. Download this repository (Code, then Download ZIP) and unpack it.
2. Double-click `start.bat`. The first start installs what is missing and takes a few minutes.
3. The app opens in your browser. Paste a YouTube link, or choose an audio file.

Close the app's window to stop it. Only your own PC can open this version. YouTube's terms restrict downloading, so use it
for your own practice, with music you may use.

Keys: arrows up/down change the pitch, Shift + left/right the length, Delete removes, Ctrl+Z undoes, Space plays.

## How accurate is it?

A draft to correct by ear. Measured with known notes played by recorded instruments (a fiddle stands in for the khuur),
where 100% means every note right and nothing extra:

| Part | Alone | Mixed, no guitar | Full loud band |
|---|---|---|---|
| Khuur | 100% | 76% | 30% |
| Bass | 100% | 96% | 88% |
| Drums | 81% | 81% | 81% |
| Guitar | 89% | | not measurable this way |

The weak spot is separating the instruments, not reading the notes. The separation model has never heard of a khuur and
drops it among all sounds it cannot name. So a second model listens there and picks out what is bowed; the rest goes to
"Other sounds". It is strict, so that noise is not written down as khuur: if a bar seems to miss some khuur, listen for it
there. Where the band is loud, some khuur may also be hidden in the Guitar channel, and the app cannot get it out.

## Khuur tab

A khuur has no frets, so its tab has letters, not numbers: two lines for the two strings, and on them the note to find.
′ and ″ mark the second and third octave above the thick string. Choose *Show: Khuur tab*, and the tuning of your strings.

## If something goes wrong

- **The bars look wrong:** open *Fix the beat*.
- **YouTube links stop working:** YouTube has changed something. Update the downloader:

      %USERPROFILE%\.khuur-parts\env\Scripts\python.exe -m pip install -U "yt-dlp[default]"

## For developers

- `web/` is the page: bars, frets, notation, mixer, printing. It talks to one of two backends with the same functions:
  `backend-server.js` (the Windows app) or `backend.js` with `worker.js` (everything in the browser).
- `app/` is the Windows app. `listen.py`, `sounds.py`, `transcribe.py` and `rhythm.py` sort the sounds and find the notes, and the
  web page runs the same files through [Pyodide](https://pyodide.org).
- To try the web version locally: `python -m http.server` in this folder, then open http://localhost:8000.
- Tests: `python -m pytest tests` (with the Python above) and `node --test tests/web.test.mjs`.
- `python -m tests.measure` produces the table above.

Built on [Demucs](https://github.com/adefossez/demucs) (MIT) through
[demucs-onnx](https://github.com/StemSplit/demucs-onnx) (MIT), Spotify's
[Basic Pitch](https://github.com/spotify/basic-pitch) (Apache 2.0), LAION's
[CLAP](https://github.com/LAION-AI/CLAP) (Apache 2.0), [yt-dlp](https://github.com/yt-dlp/yt-dlp)
(Unlicense), [alphaTab](https://alphatab.net) (MPL 2.0) and the Bravura font (OFL). The licences of the files included
here are next to them.
