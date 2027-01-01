// ---------------------------------------------------------------------------
// All sound is synthesised with the Web Audio API - there are no audio files
// to load, so the game stays a pure-code, offline-capable download.
// ---------------------------------------------------------------------------

export class Sfx {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.volume = 0.7;
    this.enabled = true;
    this.voices = 0;
    this.maxVoices = 28;
    this._noise = null;
  }

  /** Must be called from a user gesture (browsers block audio otherwise). */
  resume() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) { this.enabled = false; return; }
      try {
        this.ctx = new AC({ latencyHint: 'interactive' });
      } catch {
        this.enabled = false;
        return;
      }
      this.master = this.ctx.createGain();
      this.master.gain.value = this.volume;
      const comp = this.ctx.createDynamicsCompressor();
      comp.threshold.value = -14;
      comp.ratio.value = 8;
      comp.attack.value = 0.003;
      comp.release.value = 0.16;
      this.master.connect(comp).connect(this.ctx.destination);
    }
    if (this.ctx.state === 'suspended') this.ctx.resume();
  }

  setVolume(v) {
    this.volume = Math.max(0, Math.min(1, v));
    if (this.master) this.master.gain.value = this.volume;
  }

  get ready() { return this.enabled && this.ctx && this.ctx.state === 'running'; }

  _noiseBuffer() {
    if (this._noise) return this._noise;
    const ctx = this.ctx;
    const len = Math.floor(ctx.sampleRate * 1.2);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) {
      const white = Math.random() * 2 - 1;
      last = (last + white * 0.6) * 0.72;   // slightly brown - less hissy
      d[i] = last;
    }
    this._noise = buf;
    return buf;
  }

  _voice(dur) {
    if (this.voices >= this.maxVoices) return null;
    this.voices++;
    const ctx = this.ctx;
    const g = ctx.createGain();
    g.connect(this.master);
    const id = setTimeout(() => {
      this.voices--;
      try { g.disconnect(); } catch { /* already gone */ }
    }, (dur + 0.12) * 1000);
    g._timer = id;
    return g;
  }

  /** Distance attenuation used for other players' sounds. */
  _atten(dist) {
    if (!dist) return 1;
    return 1 / (1 + (dist * dist) / 900);
  }

  _burst(out, when, dur, freq, q, gain, type = 'bandpass') {
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = this._noiseBuffer();
    src.loop = true;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.setValueAtTime(freq, when);
    f.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, when);
    g.gain.linearRampToValueAtTime(gain, when + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0008, when + dur);
    src.connect(f).connect(g).connect(out);
    src.start(when, Math.random());
    src.stop(when + dur + 0.02);
    return f;
  }

  _tone(out, when, dur, f0, f1, gain, type = 'sine') {
    const ctx = this.ctx;
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(f0, when);
    o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), when + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, when);
    g.gain.linearRampToValueAtTime(gain, when + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0008, when + dur);
    o.connect(g).connect(out);
    o.start(when);
    o.stop(when + dur + 0.02);
  }

  /** cls: PISTOL | SMG | AR | LMG | SHOTGUN | DMR | SNIPER | MELEE */
  gunshot(cls, dist = 0) {
    if (!this.ready) return;
    const a = this._atten(dist);
    if (a < 0.015) return;
    const out = this._voice(0.6);
    if (!out) return;
    const t = this.ctx.currentTime;
    out.gain.value = a;
    const P = {
      PISTOL: { d: 0.13, f: 1500, q: 1.1, g: 0.5, body: 190 },
      SMG: { d: 0.10, f: 1900, q: 1.3, g: 0.42, body: 210 },
      AR: { d: 0.17, f: 1250, q: 0.9, g: 0.62, body: 150 },
      LMG: { d: 0.2, f: 1000, q: 0.8, g: 0.68, body: 120 },
      SHOTGUN: { d: 0.3, f: 850, q: 0.6, g: 0.85, body: 95 },
      DMR: { d: 0.24, f: 1100, q: 0.8, g: 0.75, body: 130 },
      SNIPER: { d: 0.42, f: 780, q: 0.5, g: 1.0, body: 82 },
      MELEE: { d: 0.12, f: 2600, q: 2.0, g: 0.3, body: 320 }
    }[cls] || { d: 0.16, f: 1300, q: 1, g: 0.6, body: 150 };
    this._burst(out, t, P.d, P.f, P.q, P.g);
    this._tone(out, t, P.d * 1.5, P.body, P.body * 0.35, P.g * 0.6, 'triangle');
    // distant crack + tail
    if (dist > 25) this._burst(out, t + 0.01, 0.5, 420, 0.7, P.g * 0.45, 'lowpass');
  }

  reload(stage) {
    if (!this.ready) return;
    const out = this._voice(0.3);
    if (!out) return;
    const t = this.ctx.currentTime;
    if (stage === 'out') {
      this._burst(out, t, 0.08, 2400, 3, 0.3);
      this._tone(out, t, 0.09, 420, 240, 0.16, 'square');
    } else if (stage === 'in') {
      this._burst(out, t, 0.07, 1500, 2.5, 0.34);
      this._tone(out, t + 0.02, 0.1, 260, 150, 0.2, 'square');
    } else {
      this._burst(out, t, 0.06, 3000, 4, 0.24);
    }
  }

  hitmark(headshot) {
    if (!this.ready) return;
    const out = this._voice(0.2);
    if (!out) return;
    const t = this.ctx.currentTime;
    if (headshot) {
      this._tone(out, t, 0.1, 1750, 1300, 0.3, 'square');
      this._tone(out, t + 0.05, 0.12, 2400, 1900, 0.22, 'sine');
    } else {
      this._tone(out, t, 0.07, 1150, 900, 0.22, 'square');
    }
  }

  /** Bullet hitting flesh, heard by the victim. */
  hurt(dmg) {
    if (!this.ready) return;
    const out = this._voice(0.4);
    if (!out) return;
    const t = this.ctx.currentTime;
    const g = Math.min(0.7, 0.22 + dmg / 200);
    this._burst(out, t, 0.16, 320, 0.8, g, 'lowpass');
    this._tone(out, t, 0.25, 120, 60, g * 0.7, 'sine');
  }

  impact(mat, dist = 0) {
    if (!this.ready) return;
    const a = this._atten(dist);
    if (a < 0.03) return;
    const out = this._voice(0.2);
    if (!out) return;
    out.gain.value = a;
    const t = this.ctx.currentTime;
    const table = [
      { f: 500, q: 0.7, g: 0.3, d: 0.12 },  // dirt
      { f: 1400, q: 1.6, g: 0.32, d: 0.1 }, // wood
      { f: 900, q: 1.0, g: 0.34, d: 0.11 }, // concrete
      { f: 3200, q: 3.0, g: 0.3, d: 0.13 }, // metal
      { f: 1100, q: 1.2, g: 0.32, d: 0.1 }, // stone
      { f: 5200, q: 4.0, g: 0.26, d: 0.16 } // glass
    ][mat] || { f: 900, q: 1, g: 0.3, d: 0.1 };
    this._burst(out, t, table.d, table.f, table.q, table.g);
  }

  step(dist = 0, water = false) {
    if (!this.ready) return;
    const a = this._atten(dist);
    if (a < 0.05) return;
    const out = this._voice(0.16);
    if (!out) return;
    out.gain.value = a * 0.5;
    const t = this.ctx.currentTime;
    if (water) this._burst(out, t, 0.14, 1800, 0.7, 0.3, 'lowpass');
    else this._burst(out, t, 0.07, 260 + Math.random() * 160, 0.9, 0.34, 'lowpass');
  }

  pickup() {
    if (!this.ready) return;
    const out = this._voice(0.25);
    if (!out) return;
    const t = this.ctx.currentTime;
    this._tone(out, t, 0.08, 700, 900, 0.2, 'triangle');
    this._tone(out, t + 0.06, 0.12, 1000, 1300, 0.18, 'triangle');
  }

  heal() {
    if (!this.ready) return;
    const out = this._voice(0.6);
    if (!out) return;
    const t = this.ctx.currentTime;
    for (let i = 0; i < 4; i++) this._tone(out, t + i * 0.12, 0.14, 520 + i * 130, 700 + i * 150, 0.12, 'sine');
  }

  gloo() {
    if (!this.ready) return;
    const out = this._voice(0.5);
    if (!out) return;
    const t = this.ctx.currentTime;
    this._burst(out, t, 0.3, 700, 0.6, 0.4, 'lowpass');
    this._tone(out, t, 0.36, 180, 520, 0.3, 'sine');
  }

  explosion(dist = 0) {
    if (!this.ready) return;
    const a = this._atten(dist * 0.5);
    if (a < 0.02) return;
    const out = this._voice(1.4);
    if (!out) return;
    out.gain.value = a;
    const t = this.ctx.currentTime;
    this._burst(out, t, 0.9, 260, 0.4, 1.0, 'lowpass');
    this._tone(out, t, 1.1, 90, 32, 0.9, 'sine');
    this._burst(out, t + 0.02, 0.35, 1800, 0.6, 0.45);
  }

  pin() {
    if (!this.ready) return;
    const out = this._voice(0.2);
    if (!out) return;
    this._tone(out, this.ctx.currentTime, 0.1, 2200, 1600, 0.24, 'square');
  }

  zoneWarn() {
    if (!this.ready) return;
    const out = this._voice(1.0);
    if (!out) return;
    const t = this.ctx.currentTime;
    this._tone(out, t, 0.5, 520, 380, 0.22, 'sawtooth');
    this._tone(out, t + 0.45, 0.5, 420, 300, 0.2, 'sawtooth');
  }

  zoneBurn() {
    if (!this.ready) return;
    const out = this._voice(0.3);
    if (!out) return;
    this._burst(out, this.ctx.currentTime, 0.25, 700, 0.5, 0.2, 'highpass');
  }

  ui(kind = 'click') {
    if (!this.ready) return;
    const out = this._voice(0.2);
    if (!out) return;
    const t = this.ctx.currentTime;
    if (kind === 'click') this._tone(out, t, 0.05, 900, 1200, 0.14, 'triangle');
    else if (kind === 'back') this._tone(out, t, 0.07, 700, 420, 0.14, 'triangle');
    else this._tone(out, t, 0.1, 1300, 1700, 0.16, 'triangle');
  }

  kill() {
    if (!this.ready) return;
    const out = this._voice(0.6);
    if (!out) return;
    const t = this.ctx.currentTime;
    this._tone(out, t, 0.1, 880, 1100, 0.2, 'square');
    this._tone(out, t + 0.09, 0.16, 1320, 1600, 0.18, 'square');
  }

  death() {
    if (!this.ready) return;
    const out = this._voice(1.2);
    if (!out) return;
    const t = this.ctx.currentTime;
    this._tone(out, t, 0.9, 300, 70, 0.3, 'sawtooth');
    this._burst(out, t, 0.7, 400, 0.5, 0.25, 'lowpass');
  }

  victory() {
    if (!this.ready) return;
    const out = this._voice(2.2);
    if (!out) return;
    const t = this.ctx.currentTime;
    const notes = [523, 659, 784, 1046];
    notes.forEach((n, i) => {
      this._tone(out, t + i * 0.16, 0.5, n, n, 0.2, 'triangle');
      this._tone(out, t + i * 0.16, 0.5, n * 2, n * 2, 0.08, 'sine');
    });
    this._tone(out, t + 0.7, 1.4, 1046, 1046, 0.16, 'triangle');
  }

  countdown() {
    if (!this.ready) return;
    const out = this._voice(0.3);
    if (!out) return;
    this._tone(out, this.ctx.currentTime, 0.16, 660, 660, 0.2, 'triangle');
  }

  plane() {
    if (!this.ready) return;
    const out = this._voice(3.0);
    if (!out) return;
    const t = this.ctx.currentTime;
    this._burst(out, t, 2.8, 320, 0.4, 0.3, 'lowpass');
    this._tone(out, t, 2.8, 70, 92, 0.14, 'sawtooth');
  }
}

export const sfx = new Sfx();
