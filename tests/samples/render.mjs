// Plays the parts in spec.json with recorded instrument samples. A fiddle stands in for the khuur.
// node render.mjs <folder>: reads <folder>/spec.json, writes <folder>/<part>.f32 (44100 Hz, stereo, 32-bit float)
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { writePart } from '../../web/tex.js';

const at = createRequire(import.meta.url)('../../web/vendor/alphatab/alphaTab.min.js');
const folder = process.argv[2], { grid, parts, lead } = JSON.parse(fs.readFileSync(folder + '/spec.json', 'utf8'));
const samples = new Uint8Array(fs.readFileSync(new URL('sonivox.sf3', import.meta.url)));
for (const name of Object.keys(parts)) {
  const { tex } = writePart({ grid, parts }, name, name);
  const score = at.importer.ScoreLoader.loadAlphaTex(tex.replace('instrument 40', 'instrument 110'));
  const midi = new at.midi.MidiFile();
  new at.midi.MidiFileGenerator(score, new at.Settings(), new at.midi.AlphaSynthMidiFileHandler(midi)).generate();
  const options = Object.assign(new at.synth.AudioExportOptions(), { sampleRate: 44100, masterVolume: 1, metronomeVolume: 0 });
  const synth = new at.synth.AlphaSynthAudioExporter(options);
  synth.loadSoundFont(samples);
  synth.loadMidiFile(midi);
  synth.setup();
  const pieces = [Buffer.alloc(Math.round(lead * 44100) * 8)];
  for (let chunk, i = 0; i < 600 && (chunk = synth.render(1000)); i++) pieces.push(Buffer.from(Float32Array.from(chunk.samples).buffer));
  fs.writeFileSync(`${folder}/${name}.f32`, Buffer.concat(pieces));
}
