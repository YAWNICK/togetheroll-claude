import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  facePose, tiltToSteer, smoothingToCutoff, OneEuroFilter, HeadSteering, HEAD_DEFAULTS,
  EYE_LEFT, EYE_RIGHT, FACE_LOST_HOLD, AWAY_DEG,
} from '../js/game/headsteering.js';

const S = { ...HEAD_DEFAULTS };
const W = 640;
const H = 480;
const RAD = Math.PI / 180;

/**
 * Synthetic landmarks for a face in an unmirrored webcam image.
 * roll > 0 tilts the head toward the rider's left shoulder: the rider's left eye (which appears
 * on the image's right side) moves down. yaw turns the eye line out of the image plane.
 */
function landmarks(rollDeg, yawDeg = 0, w = W, h = H) {
  const half = 45; // px, half the distance between the outer eye corners
  const cx = w / 2;
  const cy = h / 2;
  const ex = Math.cos(rollDeg * RAD) * Math.cos(yawDeg * RAD) * half;
  const ey = Math.sin(rollDeg * RAD) * Math.cos(yawDeg * RAD) * half;
  const ez = Math.sin(yawDeg * RAD) * half;
  const lm = Array.from({ length: 478 }, () => ({ x: 0.5, y: 0.5, z: 0 }));
  lm[EYE_LEFT] = { x: (cx + ex) / w, y: (cy + ey) / h, z: ez / w };
  lm[EYE_RIGHT] = { x: (cx - ex) / w, y: (cy - ey) / h, z: -ez / w };
  return lm;
}

test('facePose: level face is 0°, tilt toward the left shoulder is positive, aspect ratio handled', () => {
  assert.ok(Math.abs(facePose(landmarks(0), W, H).roll) < 1e-9);
  assert.ok(Math.abs(facePose(landmarks(10), W, H).roll - 10) < 1e-9);
  assert.ok(Math.abs(facePose(landmarks(-12), W, H).roll + 12) < 1e-9);
  // 16:9 video: normalized x and y have different pixel scales, the angle must not change
  assert.ok(Math.abs(facePose(landmarks(10, 0, 1280, 720), 1280, 720).roll - 10) < 1e-9);
  // yaw size is recovered from depth, and does not disturb roll much
  const p = facePose(landmarks(8, 40), W, H);
  assert.ok(Math.abs(Math.abs(p.yaw) - 40) < 1e-6, `yaw ${p.yaw}`);
  assert.ok(Math.abs(p.roll - 8) < 3, `roll under yaw ${p.roll}`);
});

test('tiltToSteer: deadzone, full turn, clamp, invert', () => {
  assert.equal(tiltToSteer(0, S), 0);
  assert.equal(tiltToSteer(2.9, S), 0); // inside the ±3° deadzone
  assert.ok(tiltToSteer(8, S) > 0 && tiltToSteer(8, S) < 1);
  assert.ok(tiltToSteer(-8, S) < 0);
  assert.equal(tiltToSteer(15, S), 1);
  assert.equal(tiltToSteer(-40, S), -1);
  assert.ok(Math.abs(tiltToSteer(9, S) - 0.5) < 1e-9); // halfway between 3° and 15°
  assert.ok(tiltToSteer(8, { ...S, invert: true }) < 0);
  // a full-turn angle at or below the deadzone must not divide by zero
  assert.ok(Number.isFinite(tiltToSteer(5, { ...S, deadzone: 4, fullTurn: 4 })));
});

test('smoothingToCutoff: off, then stronger smoothing = lower cutoff', () => {
  assert.equal(smoothingToCutoff(0), Infinity);
  assert.ok(smoothingToCutoff(0.2) > smoothingToCutoff(0.5));
  assert.ok(smoothingToCutoff(0.5) > smoothingToCutoff(1));
  assert.ok(Math.abs(smoothingToCutoff(1) - 0.3) < 1e-9);
});

test('OneEuroFilter: converges, reduces jitter, passes through when off', () => {
  const f = new OneEuroFilter();
  let y = 0;
  for (let i = 0; i < 60; i++) y = f.filter(10, i / 15, 1);
  assert.ok(Math.abs(y - 10) < 0.05, `converged to ${y}`);

  // deterministic "noise": ±1° alternating jitter around 5°
  const g = new OneEuroFilter();
  const out = [];
  for (let i = 0; i < 90; i++) out.push(g.filter(5 + (i % 2 ? 1 : -1), i / 15, 1));
  const tail = out.slice(30);
  const spread = Math.max(...tail) - Math.min(...tail);
  assert.ok(spread < 0.8, `jitter spread ${spread} (input 2)`);

  const off = new OneEuroFilter();
  off.filter(0, 0, Infinity);
  assert.equal(off.filter(7, 1 / 15, Infinity), 7);
});

/** Feed poses at `hz` while advancing the steering at 60 fps. pose(t) -> {roll, yaw} | null */
function ride(hs, seconds, pose, { hz = 15, s = S, enabled = true, t0 = 0 } = {}) {
  const dt = 1 / 60;
  let next = t0;
  let t = t0;
  const trace = [];
  const events = [];
  while (t < t0 + seconds - 1e-9) {
    if (t >= next - 1e-9) {
      const p = pose(t);
      const ev = hs.pushPose(t, p, s);
      if (ev) events.push(ev);
      next += 1 / hz;
    }
    trace.push(hs.update(dt, t, s, enabled));
    t += dt;
  }
  return { trace, events, t };
}

test('head steering: auto-calibrates to a crooked camera, then steers by tilt relative to it', () => {
  const hs = new HeadSteering();
  assert.equal(hs.status, 'waiting');
  // camera mounted 6° crooked: the "straight" head reads 6°
  let r = ride(hs, 1.5, () => ({ roll: 6, yaw: 0 }));
  assert.deepEqual(r.events, ['calibrated']);
  assert.ok(Math.abs(hs.neutralRoll - 6) < 1e-9);
  assert.equal(hs.status, 'active');
  assert.ok(Math.abs(r.trace.at(-1)) < 1e-3, 'straight after calibration');

  r = ride(hs, 2, () => ({ roll: 6 + 12, yaw: 0 }), { t0: r.t });
  assert.ok(r.trace.at(-1) > 0.7, `turns left, steer ${r.trace.at(-1)}`);
  r = ride(hs, 2, () => ({ roll: 6 - 20, yaw: 0 }), { t0: r.t });
  assert.equal(Math.round(r.trace.at(-1) * 1000) / 1000, -1, 'full lock right');
});

test('head steering: 15 Hz samples give a smooth signal without per-frame jumps', () => {
  const hs = new HeadSteering();
  let r = ride(hs, 1.5, () => ({ roll: 0, yaw: 0 }));
  r = ride(hs, 3, (t) => ({ roll: t < r.t + 0.5 ? 0 : 14, yaw: 0 }), { t0: r.t });
  let maxStep = 0;
  for (let i = 1; i < r.trace.length; i++) maxStep = Math.max(maxStep, Math.abs(r.trace[i] - r.trace[i - 1]));
  assert.ok(maxStep < 0.08, `max per-frame step ${maxStep}`);
  assert.ok(r.trace.at(-1) > 0.85);
});

test('head steering: pedaling sway inside the deadzone does not steer', () => {
  const hs = new HeadSteering();
  let r = ride(hs, 1.5, () => ({ roll: 0, yaw: 0 }));
  // ±2.5° rocking once per crank turn at 80 rpm
  const f = 80 / 60;
  r = ride(hs, 6, (t) => ({ roll: 2.5 * Math.sin(2 * Math.PI * f * t), yaw: 0 }), { t0: r.t });
  const peak = Math.max(...r.trace.map(Math.abs));
  assert.ok(peak < 0.02, `sway steered ${peak}`);
});

test('head steering: face lost holds briefly, then goes straight; comes back when found', () => {
  const hs = new HeadSteering();
  let r = ride(hs, 1.5, () => ({ roll: 0, yaw: 0 }));
  r = ride(hs, 2, () => ({ roll: 15, yaw: 0 }), { t0: r.t });
  assert.ok(r.trace.at(-1) > 0.9);
  // face disappears: a short hold keeps steering
  r = ride(hs, FACE_LOST_HOLD * 0.6, () => null, { t0: r.t });
  assert.equal(hs.status, 'active');
  assert.ok(r.trace.at(-1) > 0.85, 'held through a blink-length dropout');
  r = ride(hs, 1.5, () => null, { t0: r.t });
  assert.equal(hs.status, 'lost');
  assert.ok(Math.abs(r.trace.at(-1)) < 0.01, 'straight while the face is lost');
  r = ride(hs, 1, () => ({ roll: -15, yaw: 0 }), { t0: r.t });
  assert.equal(hs.status, 'active');
  assert.ok(r.trace.at(-1) < -0.8, 'steers again without recalibrating');
});

test('head steering: looking away, camera stall and the off switch all mean straight', () => {
  const hs = new HeadSteering();
  let r = ride(hs, 1.5, () => ({ roll: 0, yaw: 10 })); // camera a bit to the side
  r = ride(hs, 1, () => ({ roll: 15, yaw: 10 + AWAY_DEG + 5 }), { t0: r.t });
  assert.equal(hs.status, 'away');
  assert.ok(Math.abs(r.trace.at(-1)) < 0.01);
  r = ride(hs, 1, () => ({ roll: 15, yaw: 10 + AWAY_DEG - 5 }), { t0: r.t });
  assert.equal(hs.status, 'active', 'yaw is judged relative to the calibrated direction');

  // no frames at all (camera stopped): waiting
  for (let i = 0; i < 120; i++) hs.update(1 / 60, r.t + i / 60, S, true);
  assert.equal(hs.status, 'waiting');
  assert.ok(Math.abs(hs.steer) < 0.01);

  const off = ride(hs, 1, () => ({ roll: 15, yaw: 10 }), { t0: r.t + 3, enabled: false });
  assert.equal(hs.status, 'off');
  assert.ok(Math.abs(off.trace.at(-1)) < 1e-3);
});

test('head steering: calibration waits for a steady second, but tolerates pedaling sway', () => {
  const hs = new HeadSteering();
  // head swinging back and forth by 12° (looking around, settling in): no calibration
  let r = ride(hs, 4, (t) => ({ roll: Math.floor(t * 2) % 2 ? 12 : 0, yaw: 0 }));
  assert.deepEqual(r.events, []);
  assert.equal(hs.status, 'calibrating');
  assert.ok(Math.abs(r.trace.at(-1)) < 1e-3, 'no steering until calibrated');
  // then held steady at 2° with ±2.5° pedaling sway: calibrates on the steady part only
  const f = 80 / 60;
  r = ride(hs, 2.5, (t) => ({ roll: 2 + 2.5 * Math.sin(2 * Math.PI * f * t), yaw: 0 }), { t0: r.t });
  assert.deepEqual(r.events, ['calibrated']);
  assert.ok(Math.abs(hs.neutralRoll - 2) < 1.5, `neutral ${hs.neutralRoll}`);
});

test('head steering: recalibration moves "straight" to the current head position', () => {
  const hs = new HeadSteering();
  let r = ride(hs, 1.5, () => ({ roll: 0, yaw: 0 }));
  hs.calibrate(r.t);
  r = ride(hs, 0.5, () => ({ roll: 9, yaw: 0 }), { t0: r.t });
  assert.equal(hs.status, 'calibrating');
  assert.ok(Math.abs(r.trace.at(-1)) < 0.05, 'no steering while calibrating');
  r = ride(hs, 1.5, () => ({ roll: 9, yaw: 0 }), { t0: r.t });
  assert.deepEqual(r.events, ['calibrated']);
  assert.ok(Math.abs(hs.neutralRoll - 9) < 1e-9);
  assert.ok(Math.abs(r.trace.at(-1)) < 1e-3);
});
