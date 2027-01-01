// ---------------------------------------------------------------------------
// The shrinking safe zone. Each phase waits, then contracts to a new circle
// that is always fully contained by the previous one.
// ---------------------------------------------------------------------------

import { clamp, lerp, smoothstep } from './math.js';

const PHASES = [
  { wait: 52, shrink: 40, factor: 0.66, dps: 1 },
  { wait: 42, shrink: 34, factor: 0.64, dps: 2 },
  { wait: 34, shrink: 30, factor: 0.60, dps: 4 },
  { wait: 30, shrink: 26, factor: 0.58, dps: 7 },
  { wait: 26, shrink: 22, factor: 0.56, dps: 10 },
  { wait: 22, shrink: 20, factor: 0.52, dps: 14 },
  { wait: 20, shrink: 18, factor: 0.48, dps: 18 },
  { wait: 18, shrink: 16, factor: 0.44, dps: 22 },
  { wait: 16, shrink: 14, factor: 0.40, dps: 26 }
];

export class Zone {
  constructor(world, rng, startRadius) {
    this.world = world;
    this.rng = rng;
    this.cx = 0;
    this.cz = 0;
    this.radius = startRadius || world.half * 0.98;
    this.fromCx = this.cx;
    this.fromCz = this.cz;
    this.fromRadius = this.radius;
    this.toCx = this.cx;
    this.toCz = this.cz;
    this.toRadius = this.radius;
    this.phase = 0;
    this.state = 'wait';           // 'wait' | 'shrink' | 'final'
    this.timer = PHASES[0].wait;
    this.dps = 0;
    this.warned = false;
    this.onPhase = null;
    this._pickNext();
  }

  get phaseCount() { return PHASES.length; }
  get nextDps() { return (PHASES[this.phase] || PHASES[PHASES.length - 1]).dps; }

  _pickNext() {
    const p = PHASES[this.phase];
    if (!p) {
      this.toCx = this.cx;
      this.toCz = this.cz;
      this.toRadius = this.radius;
      return;
    }
    const newR = Math.max(9, this.radius * p.factor);
    // keep the next circle inside the current one, biased toward the middle
    const maxOff = Math.max(0, this.radius - newR) * 0.82;
    const a = this.rng() * Math.PI * 2;
    const d = Math.sqrt(this.rng()) * maxOff;
    this.toCx = clamp(this.cx + Math.cos(a) * d, -this.world.half + newR, this.world.half - newR);
    this.toCz = clamp(this.cz + Math.sin(a) * d, -this.world.half + newR, this.world.half - newR);
    this.toRadius = newR;
    this.fromCx = this.cx;
    this.fromCz = this.cz;
    this.fromRadius = this.radius;
  }

  update(dt) {
    const p = PHASES[this.phase];
    if (!p) {
      this.state = 'final';
      this.dps = PHASES[PHASES.length - 1].dps;
      return;
    }
    this.timer -= dt;
    if (this.state === 'wait') {
      this.dps = this.phase === 0 ? 0 : PHASES[this.phase - 1].dps;
      if (this.timer <= 0) {
        this.state = 'shrink';
        this.timer = p.shrink;
        this.warned = false;
        if (this.onPhase) this.onPhase('shrink', this.phase);
      }
    } else {
      this.dps = p.dps;
      const t = 1 - clamp(this.timer / p.shrink, 0, 1);
      const e = smoothstep(t);
      this.cx = lerp(this.fromCx, this.toCx, e);
      this.cz = lerp(this.fromCz, this.toCz, e);
      this.radius = lerp(this.fromRadius, this.toRadius, e);
      if (this.timer <= 0) {
        this.cx = this.toCx;
        this.cz = this.toCz;
        this.radius = this.toRadius;
        this.phase++;
        const np = PHASES[this.phase];
        this.state = 'wait';
        this.timer = np ? np.wait : 9999;
        this._pickNext();
        if (this.onPhase) this.onPhase('wait', this.phase);
      }
    }
  }

  /** Metres the point is outside the circle (0 when safe). */
  distanceOutside(pos) {
    const d = Math.hypot(pos.x - this.cx, pos.z - this.cz);
    return Math.max(0, d - this.radius);
  }

  /** Human-readable countdown for the HUD. */
  get label() {
    if (this.state === 'final') return 'FINAL ZONE';
    return this.state === 'wait' ? 'ZONE SHRINKS' : 'SHRINKING';
  }

  get timeLeft() { return Math.max(0, this.timer); }
}
