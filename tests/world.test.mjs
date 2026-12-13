import { test } from 'node:test';
import assert from 'node:assert/strict';
import { World, CELL, WATER_LEVEL } from '../js/world/terrain.js';
import { GateTrail, crossGate, gatePosts } from '../js/world/gates.js';
import { createSimplex2 } from '../js/world/noise.js';

test('noise is deterministic and bounded', () => {
  const a = createSimplex2(42);
  const b = createSimplex2(42);
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < 5000; i++) {
    const x = i * 0.137;
    const y = i * 0.071;
    assert.equal(a(x, y), b(x, y));
    min = Math.min(min, a(x, y));
    max = Math.max(max, a(x, y));
  }
  assert.ok(min >= -1.05 && max <= 1.05, `${min}..${max}`);
});

test('same seed => same world; different seed => different world', () => {
  const w1 = new World('mossy-glade-123');
  const w2 = new World('mossy-glade-123');
  const w3 = new World('sunny-ridge-456');
  assert.equal(w1.heightAt(512.5, -300.25), w2.heightAt(512.5, -300.25));
  assert.deepEqual(w1.objectsInChunk(3, -2), w2.objectsInChunk(3, -2));
  assert.notEqual(w1.heightAt(512.5, -300.25), w3.heightAt(512.5, -300.25));
});

test('start area is dry and clear of obstacles', () => {
  for (const seed of ['a', 'b', 'c', 'quiet-moor-777', 'zesty-pond-101']) {
    const w = new World(seed);
    for (let z = -20; z <= 80; z += 5) assert.ok(w.meshHeightAt(0, z) > WATER_LEVEL + 0.5, `${seed} wet at z=${z}`);
    assert.equal(w.obstaclesNear(0, 0, 25).length, 0, `${seed} has trees at start`);
  }
});

test('mesh height matches grid samples at vertices and interpolates between them', () => {
  const w = new World('x');
  for (const [i, j] of [[0, 0], [3, 7], [-5, 2], [10, -11]]) {
    assert.ok(Math.abs(w.meshHeightAt(i * CELL, j * CELL) - w.heightAt(i * CELL, j * CELL)) < 1e-9);
  }
  const h = w.meshHeightAt(1.3, 2.1);
  const corners = [w.heightAt(0, 0), w.heightAt(CELL, 0), w.heightAt(0, CELL), w.heightAt(CELL, CELL)];
  assert.ok(h >= Math.min(...corners) - 1e-9 && h <= Math.max(...corners) + 1e-9);
});

test('gate trail is deterministic, dry, reasonably spaced', () => {
  for (const diff of ['easy', 'medium', 'hard']) {
    const w = new World('willow-heath-555');
    const t1 = new GateTrail(w, diff);
    const t2 = new GateTrail(new World('willow-heath-555'), diff);
    assert.equal(t1.gates.length, t2.gates.length);
    for (let k = 0; k < t1.gates.length; k++) {
      assert.equal(t1.gates[k].x, t2.gates[k].x);
      const g = t1.gates[k];
      assert.ok(w.meshHeightAt(g.x, g.z) > WATER_LEVEL + 0.5, `gate ${k} wet`);
      if (k > 0) {
        const p = t1.gates[k - 1];
        const d = Math.hypot(g.x - p.x, g.z - p.z);
        assert.ok(d >= t1.cfg.minDist - 1e-6 && d <= t1.cfg.maxDist + 1e-6, `spacing ${d}`);
      }
    }
  }
});

test('gate crossing: through = hit, beside = miss, backwards = nothing', () => {
  const g = { x: 0, z: 0, heading: 0, width: 8 };
  assert.equal(crossGate(g, { x: 1, z: -1 }, { x: 1, z: 1 }), 'hit');
  assert.equal(crossGate(g, { x: 10, z: -1 }, { x: 10, z: 1 }), 'miss');
  assert.equal(crossGate(g, { x: 100, z: -1 }, { x: 100, z: 1 }), null);
  assert.equal(crossGate(g, { x: 1, z: 1 }, { x: 1, z: -1 }), null);
  const [l, r] = gatePosts(g);
  assert.ok(Math.abs(Math.abs(l.x - r.x) - 8) < 1e-9);
});

test('trail progression: hits advance and extend the trail; trees near gates get cleared', () => {
  const w = new World('golden-cove-321');
  const trail = new GateTrail(w, 'medium');
  const n0 = trail.gates.length;
  const g = trail.activeGate;
  const fx = Math.sin(g.heading);
  const fz = Math.cos(g.heading);
  const ev = trail.update({ x: g.x - fx, z: g.z - fz }, { x: g.x + fx, z: g.z + fz });
  assert.equal(ev.length, 1);
  assert.equal(ev[0].type, 'hit');
  assert.equal(trail.active, 1);
  assert.equal(trail.gates.length, n0 + 1);
  assert.equal(trail.clearsObject(g.x, g.z), true);
  assert.equal(trail.clearsObject(g.x + 500, g.z + 500), false);
});
