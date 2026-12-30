// Plays one file that has a channel for each instrument, and gives every instrument its own volume.
export const CHANNELS = [['khuur', 'Khuur'], ['guitar', 'Guitar'], ['bass', 'Bass'], ['drums', 'Drums'], ['vocals', 'Vocals'], ['other', 'Other sounds']];
const HEADROOM = 0.7; // must match app/separate.py

export class Player {
  constructor() {
    this.audio = new Audio();
    this.audio.preservesPitch = true;
    this.mix = CHANNELS.map(() => ({ level: 1, mute: false, only: false }));
    this.loop = null;
    this.boost = {}; // dB to raise each instrument, every half second, when it is heard alone
    this.gains = [];
  }

  load(url) {
    this.audio.pause();
    this.audio.src = url;
    this.loop = null;
  }

  // Browsers only allow sound after a click, so the mixer is wired up on the first play.
  #wire() {
    if (this.context) return;
    this.context = new AudioContext();
    const split = this.context.createChannelSplitter(CHANNELS.length);
    const out = this.context.createDynamicsCompressor(); // a safety net against clipping only
    out.threshold.value = -1; out.ratio.value = 20; out.knee.value = 0; out.attack.value = 0.002;
    this.context.createMediaElementSource(this.audio).connect(split);
    out.connect(this.context.destination);
    this.gains = CHANNELS.map((_, i) => {
      const gain = this.context.createGain();
      split.connect(gain, i);
      gain.connect(out);
      return gain;
    });
    this.apply(true);
  }

  /** Separating loses more of an instrument the more others play, so alone it would fade in and out. This evens it out. */
  #lift(name) {
    const steps = this.boost[name], at = this.time * 2;
    if (!steps?.length) return 1;
    const a = steps[Math.min(steps.length - 1, Math.floor(at))], b = steps[Math.min(steps.length - 1, Math.floor(at) + 1)];
    return 10 ** ((a + (b - a) * (at % 1)) / 20);
  }

  apply(now = false) {
    const solo = this.mix.some(c => c.only);
    this.mix.forEach((c, i) => {
      const value = c.mute || (solo && !c.only) ? 0 : (c.level ** 2) / HEADROOM * (solo ? this.#lift(CHANNELS[i][0]) : 1);
      if (!this.gains[i]) return;
      if (now) this.gains[i].gain.value = value;
      else this.gains[i].gain.setTargetAtTime(value, this.context.currentTime, 0.015);
    });
  }

  async toggle() {
    this.#wire();
    await this.context.resume();
    if (!this.audio.paused) return this.audio.pause();
    if (this.loop && (this.time < this.loop[0] - 0.05 || this.time >= this.loop[1])) this.time = this.loop[0];
    await this.audio.play();
  }

  get time() { return this.audio.currentTime; }
  set time(t) { this.audio.currentTime = Math.max(0, t); }

  /** Called on every frame while playing. */
  tick() {
    if (this.loop && this.time >= this.loop[1]) this.time = this.loop[0];
    if (this.mix.some(c => c.only)) this.apply();
  }
}
