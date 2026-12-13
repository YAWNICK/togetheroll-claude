// Bluetooth Cycling Power Service — measurement parsing and cadence from crank revolutions.
// Used as a cadence fallback when the controllable service does not report cadence.
// Pure module, unit-testable in Node.

export const CPS_UUIDS = {
  service: 0x1818,
  measurement: 0x2a63,
};

/** Cycling Power Measurement (0x2A63). */
export function parseCyclingPowerMeasurement(dv) {
  if (dv.byteLength < 4) return null;
  const flags = dv.getUint16(0, true);
  const out = { power: dv.getInt16(2, true) };
  let i = 4;
  const has = (n) => i + n <= dv.byteLength;
  if (flags & 0x0001) { if (!has(1)) return out; i += 1; } // pedal power balance
  if (flags & 0x0004) { if (!has(2)) return out; i += 2; } // accumulated torque
  if (flags & 0x0010) { if (!has(6)) return out; i += 6; } // wheel revolution data
  if (flags & 0x0020) {
    if (!has(4)) return out;
    out.crankRevs = dv.getUint16(i, true);
    out.crankTime = dv.getUint16(i + 2, true); // 1/1024 s
    i += 4;
  }
  return out;
}

/**
 * Turns cumulative crank revolution counters into cadence (rpm).
 * Handles 16-bit rollover and reports 0 after `timeout` seconds without a new revolution.
 */
export class CrankCadence {
  constructor(timeout = 2.5) {
    this.timeout = timeout;
    this.prev = null;
    this.cadence = 0;
    this.lastChange = -Infinity;
  }

  /** @param now seconds (wall clock) — used for the stop timeout */
  push(revs, time1024, now) {
    if (this.prev) {
      const dRevs = (revs - this.prev.revs + 0x10000) & 0xffff;
      const dTime = ((time1024 - this.prev.time + 0x10000) & 0xffff) / 1024;
      if (dRevs > 0 && dTime > 0) {
        const rpm = (dRevs / dTime) * 60;
        if (rpm < 250) this.cadence = rpm;
        this.lastChange = now;
      }
    } else {
      this.lastChange = now;
    }
    this.prev = { revs, time: time1024 };
    if (now - this.lastChange > this.timeout) this.cadence = 0;
    return this.cadence;
  }
}
