# Khuur Parts

Turns a song into parts you can practise: notes for the morin khuur (horse head fiddle), tab for guitar and bass, notes
for vocals, and a simple drum part. Made for songs, like The HU's, that have no published notes.

- **Mixer:** hear one instrument alone, or mute it and play along with the band.
- **Practice:** slow a song down without changing its pitch, loop bars, follow the moving marker.
- **Fix:** click a wrong note and correct it. Correct the tempo or where a bar starts.
- **Print:** one part at a time, on paper or as a PDF.

## Start

You need Windows, [Node.js](https://nodejs.org) 22 or newer, [ffmpeg](https://ffmpeg.org) and about 1 GB of free disk space.
No graphics card needed. 8 GB of memory works, but close other big programs while a song is being processed.

1. Download this repository (Code, then Download ZIP) and unpack it.
2. Double-click `start.bat`. The first start installs what is missing and takes a few minutes.
3. The app opens in your browser. Paste a YouTube link, or choose an audio file.

A new song takes one and a half to two times its playing time on an older laptop, then stays in the list. Close the app's
window to stop it.

The app runs on your own computer and only that computer can open it. It is not built to be put on the internet: it has no
accounts, and it would hand out other people's music. YouTube's terms restrict downloading, so use it for your own
practice, with music you may use.

Keys: arrows up/down change the pitch, Shift + left/right the length, Delete removes, Ctrl+Z undoes, Space plays.

## How accurate is it?

A draft to correct by ear. Measured with known notes played by recorded instruments (a cello stands in for the khuur),
where 100% means every note right and nothing extra:

| Part | Alone | Mixed, no guitar | Full loud band |
|---|---|---|---|
| Khuur | 100% | 93% | 34% |
| Bass | 100% | 97% | 85% |
| Drums | 81% | 81% | 82% |
| Guitar | 89% | | not measurable this way |

The weak spot is separating the instruments, not reading the notes. The separation model has never heard of a khuur. It
also does not recognise the sampled guitar in this test, though it does pick out real recorded guitars.

## If something goes wrong

- **The bars look wrong:** open *Fix the beat*.
- **YouTube links stop working:** YouTube has changed something. Update the downloader:

      %USERPROFILE%\.khuur-parts\env\Scripts\python.exe -m pip install -U "yt-dlp[default]"

## For developers

- `app/` fetches, separates and finds notes, in seconds. `web/` turns them into bars, frets and pages.
- Tests: `python -m pytest tests` (with the Python above) and `node --test tests/web.test.mjs`.
- `python -m tests.measure` produces the table above.

Built on [Demucs](https://github.com/adefossez/demucs) (MIT) through
[demucs-onnx](https://github.com/StemSplit/demucs-onnx) (MIT), Spotify's
[Basic Pitch](https://github.com/spotify/basic-pitch) (Apache 2.0), [yt-dlp](https://github.com/yt-dlp/yt-dlp)
(Unlicense), [alphaTab](https://alphatab.net) (MPL 2.0) and the Bravura font (OFL). The licences of the files included
here are next to them.
