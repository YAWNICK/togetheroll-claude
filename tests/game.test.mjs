import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cadenceToSteer, CadenceSteering, smoothDamp, STEERING_DEFAULTS } from '../js/game/steering.js';
import { steadySpeed, SURFACES } from '../js/game/physics.js';
import { Telemetry } from '../js/game/telemetry.js';

const S = { ...STEERING_DEFAULTS };

test('cadence mapping: 80 straight, slower = right (negative), faster = left (positive)', () => {
  assert.equal(cadenceToSteer(80, S), 0);
  assert.equal(cadenceToSteer(81.5, S), 0); // inside deadzone
  assert.ok(cadenceToSteer(90, S) > 0);
  assert.ok(cadenceToSteer(70, S) < 0);
  assert.equal(cadenceToSteer(140, S), 1);
  assert.equal(cadenceToSteer(20, S), -1);
  // 2x sensitivity reaches full lock at half the deviation
  assert.equal(cadenceToSteer(80 + 2 + 10, { ...S, sensitivity: 2 }), 1);
  assert.ok(cadenceToSteer(80 + 2 + 10, S) < 1);
  // invert
  assert.ok(cadenceToSteer(90, { ...S, invert: true }) < 0);
});

test('smoothDamp converges without overshoot and keeps velocity continuous', () => {
  let v = 0;
  let x = 0;
  let maxX = 0;
  for (let i = 0; i < 300; i++) {
    [x, v] = smoothDamp(x, 10, v, 0.7, 1 / 60);
    maxX = Math.max(maxX, x);
  }
  assert.ok(Math.abs(x - 10) < 0.01);
  assert.ok(maxX <= 10 + 1e-9);
});

function run(st, settings, seconds, samples, dt = 1 / 60) {
  // samples: function(t) -> cadence, sampled at 1 Hz
  let nextSample = 0;
  let t = 0;
  const trace = [];
  while (t < seconds) {
    if (t >= nextSample) { st.pushSample(samples(t)); nextSample += 1; }
    trace.push(st.update(dt, settings, false));
    t += dt;
  }
  return trace;
}

test('steering: 1 Hz samples produce a smooth signal (no jumps between frames)', () => {
  const st = new CadenceSteering();
  // ride at 80 to arm, then step to 95 rpm
  const trace = run(st, S, 12, (t) => (t < 4 ? 80 : 95));
  let maxStep = 0;
  for (let i = 1; i < trace.length; i++) maxStep = Math.max(maxStep, Math.abs(trace[i] - trace[i - 1]));
  assert.ok(maxStep < 0.03, `max per-frame step ${maxStep}`);
  assert.ok(trace.at(-1) > 0.5, 'turns left at high cadence');
  assert.equal(st.status, 'active');
});

test('steering: auto-pause when pedaling stops, re-arms only near target cadence', () => {
  const st = new CadenceSteering();
  run(st, S, 4, () => 80);
  assert.equal(st.armed, true);
  run(st, S, 4, () => 0); // stop pedaling
  assert.equal(st.armed, false);
  assert.equal(st.status, 'paused');
  assert.ok(Math.abs(st.steer) < 0.01, 'neutral while paused');
  run(st, S, 3, () => 55); // spinning up, still far from 80
  assert.equal(st.armed, false);
  assert.equal(st.status, 'arming');
  assert.ok(Math.abs(st.steer) < 0.01, 'no hard right turn while spinning up');
  run(st, S, 4, () => 80);
  assert.equal(st.armed, true);
});

test('steering: disabled means straight; single-sample spikes are ignored', () => {
  const st = new CadenceSteering();
  run(st, S, 4, () => 80);
  const off = run(st, { ...S, enabled: false }, 3, () => 100);
  assert.ok(Math.abs(off.at(-1)) < 1e-3);
  assert.equal(st.status, 'off');
  const st2 = new CadenceSteering();
  run(st2, S, 4, () => 80);
  // one glitch sample of 0 rpm between normal samples
  const trace = run(st2, S, 3, (t) => (t < 1 ? 0 : 80));
  assert.ok(Math.max(...trace.map(Math.abs)) < 0.01, 'glitch did not steer');
  assert.equal(st2.armed, true);
});

test('physics: ~150 W on the flat is around 29 km/h; climbs are slower, water much slower', () => {
  const flat = steadySpeed(150) * 3.6;
  assert.ok(flat > 26 && flat < 32, `flat ${flat}`);
  const climb = steadySpeed(150, 0.05) * 3.6;
  assert.ok(climb < 15, `climb ${climb}`);
  const water = steadySpeed(150, 0, SURFACES.water.crr) * 3.6;
  assert.ok(water < 10, `water ${water}`);
});

test('telemetry: data rate estimate and staleness', () => {
  const tm = new Telemetry();
  for (let i = 0; i < 6; i++) tm.ingest({ cadence: 80, power: 150 }, i * 1.0);
  assert.ok(Math.abs(tm.rateHz - 1) < 1e-6);
  assert.equal(tm.cadenceStale(6), false);
  assert.equal(tm.cadenceStale(9), true);
});
