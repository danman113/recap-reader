/** Velocity estimate from the last ~100 ms of pointer samples (px/s). */
export class VelocityTracker {
  private samples: { t: number; x: number; y: number }[] = [];

  reset() { this.samples.length = 0; }

  add(x: number, y: number, t = performance.now()) {
    this.samples.push({ t, x, y });
    while (this.samples.length > 2 && t - this.samples[0].t > 100) this.samples.shift();
  }

  velocity(): { x: number; y: number } {
    const s = this.samples;
    if (s.length < 2) return { x: 0, y: 0 };
    const a = s[0], b = s[s.length - 1];
    const dt = Math.max(8, b.t - a.t) / 1000;
    // A finger held still before lifting should not fling.
    if (performance.now() - b.t > 60) return { x: 0, y: 0 };
    return { x: (b.x - a.x) / dt, y: (b.y - a.y) / dt };
  }
}

/**
 * 2D damped spring, integrated with fixed sub-steps so it is frame-rate independent.
 * Starting it with the finger's release velocity is what makes a flick feel continuous.
 */
export class Spring2D {
  x = 0; y = 0; vx = 0; vy = 0;
  tx = 0; ty = 0;
  constructor(public stiffness = 140, public damping = 22) {}

  set(x: number, y: number, vx: number, vy: number, tx: number, ty: number) {
    Object.assign(this, { x, y, vx, vy, tx, ty });
  }

  /** Advances by dt seconds; returns true once settled. */
  step(dt: number): boolean {
    const h = 1 / 240;
    let t = Math.min(dt, 0.05);
    while (t > 0) {
      const s = Math.min(h, t);
      const ax = -this.stiffness * (this.x - this.tx) - this.damping * this.vx;
      const ay = -this.stiffness * (this.y - this.ty) - this.damping * this.vy;
      this.vx += ax * s; this.vy += ay * s;
      this.x += this.vx * s; this.y += this.vy * s;
      t -= s;
    }
    const done = Math.hypot(this.x - this.tx, this.y - this.ty) < 0.6 && Math.hypot(this.vx, this.vy) < 12;
    if (done) { this.x = this.tx; this.y = this.ty; this.vx = this.vy = 0; }
    return done;
  }
}
