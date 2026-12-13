// Collects trainer samples, tracks freshness and the data rate.
// Times are in seconds (performance.now() / 1000).

export const STALE_AFTER = 3.0; // s without data => treat as not pedaling / no power

export class Telemetry {
  constructor() { this.reset(); }

  reset() {
    this.power = null;
    this.cadence = null;
    this.heartRate = null;
    this.trainerSpeed = null;
    this.powerT = -Infinity;
    this.cadenceT = -Infinity;
    this.interval = null; // EMA of seconds between cadence samples
    this.smoothPower = 0;
    this.samples = 0;
  }

  /** @returns true if the sample carried a new cadence value */
  ingest(d, t = d.t) {
    if (d.power != null) { this.power = d.power; this.powerT = t; }
    if (d.heartRate != null) this.heartRate = d.heartRate;
    if (d.speed != null) this.trainerSpeed = d.speed;
    if (d.cadence != null) {
      if (Number.isFinite(this.cadenceT)) {
        const gap = t - this.cadenceT;
        if (gap > 0.02 && gap < 5) this.interval = this.interval == null ? gap : this.interval * 0.8 + gap * 0.2;
      }
      this.cadence = d.cadence;
      this.cadenceT = t;
      this.samples++;
      return true;
    }
    return false;
  }

  cadenceStale(t) { return t - this.cadenceT > STALE_AFTER; }
  powerStale(t) { return t - this.powerT > STALE_AFTER; }

  /** Low-passed power (tau ~1 s) — the bike's inertia does the rest. */
  updatePower(dt, t) {
    const p = this.powerStale(t) ? 0 : (this.power ?? 0);
    const k = 1 - Math.exp(-dt / 1.0);
    this.smoothPower += (p - this.smoothPower) * k;
    return this.smoothPower;
  }

  get rateHz() { return this.interval ? 1 / this.interval : null; }
}
