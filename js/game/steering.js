// Cadence steering: pedal at the "straight" cadence (default 80 rpm) to ride straight,
// slower to turn right, faster to turn left.
//
// Trainers report cadence roughly once per second, which would make steering jump in steps.
// The pipeline below turns those coarse samples into a smooth steering signal:
//
//   sample ──► spike guard ──► target cadence ──► critically damped spring ──► smooth cadence
//                                                  (user "smoothing", ~0.7 s)
//   smooth cadence ──► deadzone + sensitivity ──► steer target ──► short spring ──► steer (-1..1)
//
// - The spike guard holds a single implausible jump (> 35 rpm) until the next sample confirms it.
// - The spring has continuous velocity, so the bike never "snaps" when a new sample arrives.
// - Auto-pause: when you stop pedaling, steering goes neutral; it re-arms once you are back
//   within the straight band. So you can stop/start pedaling without veering off.
//
// Positive steer = turn LEFT. Pure module, unit-testable.

export const STEERING_DEFAULTS = {
  enabled: true,
  targetCadence: 80, // rpm that means "straight"
  sensitivity: 1.0, // 1.0 = full lock at 20 rpm beyond the deadzone
  deadzone: 2, // ± rpm around target that still counts as straight
  smoothing: 0.7, // seconds (spring smooth time on cadence)
  autoPause: true,
  minCadence: 30, // below this, steering pauses (auto-pause)
  invert: false,
};

export const FULL_LOCK_RPM = 20;
const SPIKE_RPM = 35;
const CONFIRM_RPM = 15;
const STEER_SMOOTH_TIME = 0.25;

/** Unity-style critically damped smoothing. Returns [value, velocity]. */
export function smoothDamp(current, target, velocity, smoothTime, dt) {
  if (dt <= 0) return [current, velocity];
  const st = Math.max(1e-4, smoothTime);
  const omega = 2 / st;
  const x = omega * dt;
  const exp = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
  const change = current - target;
  const temp = (velocity + omega * change) * dt;
  let vel = (velocity - omega * temp) * exp;
  let out = target + (change + temp) * exp;
  // Prevent overshoot.
  if ((target - current > 0) === (out > target)) {
    out = target;
    vel = 0;
  }
  return [out, vel];
}

/** Map a cadence to a steer value in [-1, 1] (positive = left). */
export function cadenceToSteer(cadence, s) {
  const dev = cadence - s.targetCadence;
  const beyond = Math.abs(dev) - s.deadzone;
  if (beyond <= 0) return 0;
  const fullLock = FULL_LOCK_RPM / Math.max(0.05, s.sensitivity);
  const mag = Math.min(1, beyond / fullLock);
  return Math.sign(dev) * mag * (s.invert ? -1 : 1);
}

export class CadenceSteering {
  constructor() { this.reset(); }

  reset() {
    this.target = null; // latest accepted cadence sample
    this.pending = null; // suspicious sample awaiting confirmation
    this.smoothCadence = null;
    this.cadVel = 0;
    this.steer = 0;
    this.steerVel = 0;
    this.steerTarget = 0;
    this.armed = false; // auto-pause state
    this.status = 'waiting'; // 'waiting' | 'paused' | 'arming' | 'active' | 'off'
  }

  pushSample(cadence) {
    if (!Number.isFinite(cadence)) return;
    if (this.target == null) {
      this.target = cadence;
      if (this.smoothCadence == null) this.smoothCadence = cadence;
      return;
    }
    const jump = Math.abs(cadence - this.target);
    if (this.pending == null) {
      if (jump > SPIKE_RPM) { this.pending = cadence; return; }
      this.target = cadence;
      return;
    }
    // A pending outlier exists: accept this sample either way, the question is only
    // whether the outlier was real (confirmed) or a glitch (discarded).
    this.pending = null;
    this.target = cadence;
  }

  /**
   * Advance the filter.
   * @param dt     seconds since last update
   * @param s      steering settings
   * @param stale  true when no cadence data arrived recently (treated as not pedaling)
   * @returns steer in [-1, 1], positive = left
   */
  update(dt, s, stale = false) {
    if (this.target != null) {
      if (this.smoothCadence == null) this.smoothCadence = this.target;
      if (s.smoothing <= 0.02) {
        this.smoothCadence = this.target;
        this.cadVel = 0;
      } else {
        [this.smoothCadence, this.cadVel] = smoothDamp(this.smoothCadence, this.target, this.cadVel, s.smoothing, dt);
      }
    }

    const cadence = this.smoothCadence;
    const latest = stale ? 0 : (this.target ?? 0);

    if (!s.autoPause) {
      this.armed = !stale && cadence != null;
    } else if (stale || latest < s.minCadence) {
      this.armed = false;
    } else if (!this.armed && cadence != null &&
               Math.abs(cadence - s.targetCadence) <= Math.max(s.deadzone, 3)) {
      this.armed = true;
    }

    if (!s.enabled) this.status = 'off';
    else if (cadence == null) this.status = 'waiting';
    else if (this.armed) this.status = 'active';
    else if (stale || latest < s.minCadence) this.status = 'paused';
    else this.status = 'arming';

    this.steerTarget = (s.enabled && this.armed && cadence != null) ? cadenceToSteer(cadence, s) : 0;
    [this.steer, this.steerVel] = smoothDamp(this.steer, this.steerTarget, this.steerVel, STEER_SMOOTH_TIME, dt);
    if (Math.abs(this.steer) < 1e-4 && this.steerTarget === 0) this.steer = 0;
    return this.steer;
  }
}
