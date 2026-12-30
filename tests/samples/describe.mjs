// Turns descriptions of sounds into app/models/sounds.json, which app/sounds.py compares recordings with.
// Needed only after changing a description:  npm install --no-save @huggingface/transformers  then  node tests/samples/describe.mjs
import fs from 'node:fs';
import { AutoTokenizer, ClapTextModelWithProjection } from '@huggingface/transformers';

// Only "khuur" counts as the khuur. The others are there to be a better match for everything else.
const labels = {
  khuur: ['the sound of a morin khuur, a Mongolian horsehead fiddle', 'a bowed string instrument playing a melody', 'a cello playing', 'an erhu playing', 'a violin playing', 'a double bass played with a bow'],
  jaw: ['the sound of a jaw harp', 'a khomus jaw harp twanging'], flute: ['the sound of a flute', 'a bamboo flute playing'], reed: ['an oboe playing', 'bagpipes playing', 'a clarinet playing', 'a brass horn playing'],
  pluck: ['a plucked lute', 'an acoustic guitar being plucked'], guitar: ['a distorted electric guitar', 'heavy metal guitar riff'], bass: ['an electric bass guitar'], drum: ['drums and percussion', 'a cymbal'], keys: ['a piano playing', 'an organ playing'],
  noise: ['wind noise', 'background noise', 'static hiss', 'a rumbling sound effect'], animal: ['horses galloping', 'a wolf howling', 'footsteps'], voice: ['a man singing', 'throat singing', 'people shouting', 'a choir singing'], synth: ['a synthesizer pad', 'ambient drone music'], silence: ['silence'] };

const model = 'Xenova/clap-htsat-unfused';
const tokenizer = await AutoTokenizer.from_pretrained(model), text = await ClapTextModelWithProjection.from_pretrained(model, { dtype: 'q8' });
const from = Object.entries(labels).flatMap(([kind, texts]) => texts.map(t => [kind, t]));
const { text_embeds: found } = await text(tokenizer(from.map(([, t]) => t), { padding: true, truncation: true }));
const embeddings = found.tolist().map(v => { const size = Math.hypot(...v); return v.map(x => +(x / size).toFixed(6)); });
fs.writeFileSync(new URL('../../app/models/sounds.json', import.meta.url), JSON.stringify({ from, embeddings }));
