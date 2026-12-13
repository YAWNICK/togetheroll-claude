// Head-tilt steering: tilt your head toward a shoulder to turn that way.
//
// A webcam and a face-landmark model (see js/input/facetracker.js) deliver a pose about 15× per
// second. This module turns those poses into the same steering signal cadence steering produces:
//
//   landmarks ──► roll° (eye line) ──► One Euro filter ──► minus calibrated neutral ──► tilt°
//   tilt° ──► deadzone + full-turn angle ──► steer target ──► short spring ──► steer (-1..1)
//
// - Roll comes from the line between the outer eye corners, so it barely depends on where the
//   camera sits, and needs no 3D maths.
// - Calibration: the first steady second after the face is seen sets "straight" (camera mounted
//   crooked, natural posture). It can't tell a steadily held tilt from straight, so the HUD asks
//   you to hold your head straight, and R recalibrates any time. There is no continuous
//   auto-recentering, because that would slowly cancel a turn you are holding around a lake.
// - The One Euro filter smooths jitter when the head is still and follows quick, deliberate
//   tilts with little lag. Pedaling sway (once per crank turn) is mostly absorbed by the
//   deadzone.
// - Face lost (drinking, looking down, standing up): the last steer is held briefly, then
//   steering eases back to straight. Looking far away from the screen counts as lost too.
//
// Positive tilt = head toward the rider's LEFT shoulder = positive steer = turn LEFT, the same
// sign convention as cadence steering. Pure module, unit-testable.

import { smoothDamp } from './steering.js';

export const HEAD_DEFAULTS = {
  deadzone: 3, // ± degrees of tilt that still count as straight
  fullTurn: 15, // tilt in degrees that gives full lock
  smoothing: 0.5, // 0 = off .. 1 = strongest (One Euro minimum cutoff, see smoothingToCutoff)
  invert: false,
  preview: true, // show the small camera picture in the HUD
};

// Outer eye corners in MediaPipe's 478-point face mesh.
export const EYE_RIGHT = 33; // the rider's right eye (left side of the unmirrored camera image)
export const EYE_LEFT = 263; // the rider's left eye

export const FACE_LOST_HOLD = 0.35; // s: keep the last steer this long after the face disappears
export const STALE_AFTER = 1.0; // s without any camera frame => camera stopped / stalled
export const AWAY_DEG = 35; // looking this far sideways from the calibrated direction pauses steering
export const CALIBRATE_SECONDS = 1.0;
const CALIBRATE_MIN_SAMPLES = 6;
// Calibration waits for a steady second: a standard deviation above this means the head is
// moving (e.g. turning back to the screen), and the median would land somewhere in between.
// Normal pedaling sway (±3°: sd ≈ 2°) still passes.
export const CALIBRATE_MAX_SD = 3;
const FILTER_RESET_GAP = 0.5; // s: after a longer gap the filter restarts instead of gliding over it
const STEER_SMOOTH_TIME = 0.15; // shorter than cadence steering's: head tracking has no 1 Hz steps
const BETA = 0.03; // One Euro speed coefficient (per °/s)
const D_CUTOFF = 1.0; // Hz, cutoff for the speed estimate

const DEG = 180 / Math.PI;

/**
 * Head pose from face landmarks (normalized image coordinates, as MediaPipe returns them).
 * @param lm  landmarks, each { x, y, z } with x, y in [0, 1] of the image width / height
 * @param w   video width in pixels (x and y are normalized separately, so the aspect matters)
 * @param h   video height in pixels
 * @returns { roll, yaw } in degrees. roll > 0: head tilted toward the rider's left shoulder.
 *          yaw: how far the eye line turns out of the image plane (sign is not reliable, only
 *          its size is used).
 */
export function facePose(lm, w, h) {
  const r = lm[EYE_RIGHT];
  const l = lm[EYE_LEFT];
  const dx = (l.x - r.x) * w;
  const dy = (l.y - r.y) * h;
  const dz = ((l.z ?? 0) - (r.z ?? 0)) * w; // MediaPipe: z uses roughly the same scale as x
  return {
    roll: Math.atan2(dy, dx) * DEG,
    yaw: Math.atan2(dz, Math.hypot(dx, dy)) * DEG,
  };
}

/** Map a tilt (degrees from straight) to a steer value in [-1, 1] (positive = left). */
export function tiltToSteer(tilt, s) {
  const beyond = Math.abs(tilt) - s.deadzone;
  if (beyond <= 0) return 0;
  const span = Math.max(1, s.fullTurn - s.deadzone);
  return Math.sign(tilt) * Math.min(1, beyond / span) * (s.invert ? -1 : 1);
}

/** Smoothing setting (0..1) → One Euro minimum cutoff in Hz: 3 Hz (light) .. 0.3 Hz (strong). */
export function smoothingToCutoff(smoothing) {
  if (smoothing <= 0.02) return Infinity; // off
  return 3 * Math.pow(0.1, Math.min(1, smoothing));
}

/**
 * One Euro filter (Casiez, Roussel, Vogel 2012): a low-pass filter whose cutoff rises with
 * the signal's speed. Still → heavy smoothing; moving fast → little lag.
 */
export class OneEuroFilter {
  constructor() { this.reset(); }

  reset() {
    this.x = null;
    this.dx = 0;
    this.t = null;
  }

  /**
   * @param value       new sample
   * @param t           its time in seconds
   * @param minCutoff   Hz; Infinity = pass-through
   * @param beta        how much the cutoff rises per unit/s of speed
   */
  filter(value, t, minCutoff, beta = BETA, dCutoff = D_CUTOFF) {
    if (this.x == null || !Number.isFinite(minCutoff)) {
      this.dx = this.x == null || this.t == null || t <= this.t ? 0 : (value - this.x) / (t - this.t);
      this.x = value;
      this.t = t;
      return value;
    }
    const dt = t - this.t;
    if (dt <= 0) return this.x;
    const alpha = (cutoff) => 1 / (1 + 1 / (2 * Math.PI * cutoff * dt));
    this.dx += alpha(dCutoff) * ((value - this.x) / dt - this.dx);
    this.x += alpha(minCutoff + beta * Math.abs(this.dx)) * (value - this.x);
    this.t = t;
    return this.x;
  }
}

function median(values) {
  const v = [...values].sort((a, b) => a - b);
  const m = v.length >> 1;
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

function stdev(values) {
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  return Math.sqrt(values.reduce((a, b) => a + (b - mean) ** 2, 0) / values.length);
}

export class HeadSteering {
  constructor() { this.reset(); }

  reset() {
    this.filter = new OneEuroFilter();
    this.neutralRoll = 0;
    this.neutralYaw = 0;
    this.calibrated = false;
    this.calib = null; // { start, samples: [{ t, roll, yaw }] } while calibrating
    this.rawRoll = null; // latest unfiltered roll, degrees
    this.yaw = null;
    this.tilt = null; // filtered roll minus neutral, degrees
    this.rawTilt = null; // unfiltered roll minus neutral, degrees
    this.away = false;
    this.lastSampleT = -Infinity; // any camera frame, face or not
    this.lastFaceT = -Infinity;
    this.steer = 0;
    this.steerVel = 0;
    this.steerTarget = 0;
    this.status = 'waiting'; // 'waiting' | 'calibrating' | 'active' | 'lost' | 'away' | 'off'
  }

  /** Start (or restart) calibration: the next steady second of face samples defines "straight". */
  calibrate(t) {
    this.calib = { start: t, samples: [] };
  }

  /**
   * Feed one camera frame.
   * @param t     seconds (same clock as update())
   * @param pose  { roll, yaw } in degrees, or null when no face was found in the frame
   * @param s     head steering settings
   * @returns 'calibrated' when this sample completed a calibration, else undefined
   */
  pushPose(t, pose, s) {
    this.lastSampleT = t;
    if (!pose || !Number.isFinite(pose.roll)) return undefined;
    if (t - this.lastFaceT > FILTER_RESET_GAP) this.filter.reset();
    this.lastFaceT = t;
    this.rawRoll = pose.roll;
    this.yaw = Number.isFinite(pose.yaw) ? pose.yaw : 0;
    const roll = this.filter.filter(pose.roll, t, smoothingToCutoff(s.smoothing));

    let event;
    if (!this.calibrated && !this.calib) this.calibrate(t); // first sight of the face
    if (this.calib) {
      // sliding window over the last second; done as soon as one full second was steady
      const c = this.calib;
      c.samples.push({ t, roll: pose.roll, yaw: this.yaw });
      while (c.samples.length && c.samples[0].t < t - CALIBRATE_SECONDS) c.samples.shift();
      const rolls = c.samples.map((p) => p.roll);
      if (t - c.start >= CALIBRATE_SECONDS && rolls.length >= CALIBRATE_MIN_SAMPLES && stdev(rolls) <= CALIBRATE_MAX_SD) {
        this.neutralRoll = median(rolls);
        this.neutralYaw = median(c.samples.map((p) => p.yaw));
        this.calibrated = true;
        this.calib = null;
        event = 'calibrated';
      }
    }

    this.tilt = roll - this.neutralRoll;
    this.rawTilt = pose.roll - this.neutralRoll;
    this.away = Math.abs(this.yaw - this.neutralYaw) > AWAY_DEG;
    return event;
  }

  /**
   * Advance the steering spring.
   * @param dt       seconds since the last update
   * @param t        current time in seconds (same clock as pushPose)
   * @param s        head steering settings
   * @param enabled  steering switched on (Space)
   * @returns steer in [-1, 1], positive = left
   */
  update(dt, t, s, enabled = true) {
    if (!enabled) this.status = 'off';
    else if (t - this.lastSampleT > STALE_AFTER) this.status = 'waiting';
    else if (t - this.lastFaceT > FACE_LOST_HOLD) this.status = 'lost';
    else if (this.calib || !this.calibrated) this.status = 'calibrating';
    else if (this.away) this.status = 'away';
    else this.status = 'active';

    this.steerTarget = this.status === 'active' ? tiltToSteer(this.tilt, s) : 0;
    [this.steer, this.steerVel] = smoothDamp(this.steer, this.steerTarget, this.steerVel, STEER_SMOOTH_TIME, dt);
    if (Math.abs(this.steer) < 1e-4 && this.steerTarget === 0) this.steer = 0;
    return this.steer;
  }
}
