// Plays one file that has a channel for each instrument, and gives every instrument its own volume.
export const CHANNELS = [['khuur', 'Khuur etc.'], ['guitar', 'Guitar'], ['bass', 'Bass'], ['drums', 'Drums'], ['vocals', 'Vocals']];
const HEADROOM = 0.7; // must match app/separate.py

export class Player {
  constructor() {
    this.audio = new Audio();
    this.audio.preservesPitch = true;
    this.mix = CHANNELS.map(() => ({ level: 1, mute: false, only: false }));
    this.loop = null;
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

  apply(now = false) {
    const solo = this.mix.some(c => c.only);
    this.mix.forEach((c, i) => {
      const value = c.mute || (solo && !c.only) ? 0 : (c.level ** 2) / HEADROOM;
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
  }
}
