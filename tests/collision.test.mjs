import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveCollisions, createContact, RIDER_RADIUS } from '../js/game/collision.js';
import { stepSpeed } from '../js/game/physics.js';
import { World } from '../js/world/terrain.js';

const DT = 1 / 60;
const MAX_CURVATURE = 1 / 9; // as in main.js
const MAX_YAW_RATE = 1.3;

/**
 * Ride with constant power and steer through a set of obstacles, using the same motion and
 * bonk rules as main.js. Returns the seconds from first contact until the rider is clear of
 * every obstacle by 1.5 m (Infinity if that never happens), plus some trace data.
 */
function ride({ obstacles, x = 0, z = 0, heading = 0, speed = 8, power = 150, steer = 0, preferSide = 0, seconds = 20 }) {
  const body = { x, z, heading, speed };
  const contact = createContact();
  let bump = 0;
  let firstHit = null;
  let firstSide = 0;
  let maxOverlap = 0;
  for (let t = 0; t < seconds; t += DT) {
    body.speed = stepSpeed(body.speed, power, DT);
    body.heading += Math.max(-MAX_YAW_RATE, Math.min(MAX_YAW_RATE, body.speed * steer * MAX_CURVATURE)) * DT;
    const prev = { x: body.x, z: body.z };
    body.x += Math.sin(body.heading) * body.speed * DT;
    body.z += Math.cos(body.heading) * body.speed * DT;
    const hit = resolveCollisions(body, prev, obstacles, DT, contact, { steer, preferSide });
    if (hit) {
      if (firstHit == null) { firstHit = t; firstSide = hit.side; }
      if (hit.impact > 0.35 && bump <= 0) { body.speed *= 1 - 0.6 * hit.impact; bump = 1.2; }
    }
    bump -= DT;
    for (const o of obstacles) {
      maxOverlap = Math.max(maxOverlap, o.radius + RIDER_RADIUS - Math.hypot(body.x - o.x, body.z - o.z));
    }
    const clear = obstacles.every((o) => Math.hypot(body.x - o.x, body.z - o.z) > o.radius + RIDER_RADIUS + 1.5);
    if (firstHit != null && clear) return { free: t - firstHit, side: firstSide, body, maxOverlap };
  }
  return { free: firstHit == null ? null : Infinity, side: firstSide, body, maxOverlap };
}

const TREE = [{ x: 0, z: 10, radius: 0.55 }];

test('collision: no contact leaves the rider untouched', () => {
  const body = { x: 0, z: 0, heading: 0.3, speed: 7 };
  const hit = resolveCollisions(body, { x: 0, z: -0.1 }, TREE, DT, createContact());
  assert.equal(hit, null);
  assert.deepEqual(body, { x: 0, z: 0, heading: 0.3, speed: 7 });
});

test('collision: a dead-centre hit on a tree no longer pins you, the bike swings around it', () => {
  for (const x of [0, 0.001, 0.05, 0.2]) {
    const r = ride({ obstacles: TREE, x });
    assert.ok(r.free < 3.5, `offset ${x}: free after ${r.free} s`);
    assert.ok(Math.abs(r.body.heading) > 1, `offset ${x}: swung around (heading ${r.body.heading})`);
    assert.ok(r.maxOverlap < 1e-6, `offset ${x}: overlap ${r.maxOverlap}`);
  }
});

test('collision: slow riders and big rocks get free too', () => {
  assert.ok(ride({ obstacles: TREE, power: 60 }).free < 5);
  assert.ok(ride({ obstacles: TREE, speed: 0.5 }).free < 3.5);
  assert.ok(ride({ obstacles: [{ x: 0.1, z: 10, radius: 1.5 }] }).free < 4);
});

test('collision: head-on, the side follows steering, then the next gate, then the offset', () => {
  // start close so the steering cannot curve you past the trunk before the hit
  assert.equal(ride({ obstacles: TREE, z: 8.5, steer: -0.5 }).side, -1, 'steering right → right');
  assert.equal(ride({ obstacles: TREE, z: 8.5, steer: 0.5 }).side, 1, 'steering left → left');
  assert.equal(ride({ obstacles: TREE, preferSide: -1 }).side, -1, 'gate on the right → right');
  assert.equal(ride({ obstacles: TREE, preferSide: 1 }).side, 1, 'gate on the left → left');
  assert.equal(ride({ obstacles: TREE, x: -0.1 }).side, -1, 'riding straight, slightly right → right');
  // a gentle steer is not intent; the gate decides
  assert.equal(ride({ obstacles: TREE, z: 8.5, steer: 0.05, preferSide: -1 }).side, -1);
});

test('collision: a glancing hit glances off on your side and keeps most of the speed', () => {
  // rider left of the trunk, steering right: geometry wins, you slide off to the left
  const r = ride({ obstacles: TREE, x: 0.7, z: 7, steer: -0.1 });
  assert.equal(r.side, 1);
  assert.ok(r.free < 2, `free after ${r.free} s`);
  const clip = ride({ obstacles: TREE, x: 0.95, speed: 8, seconds: 3 });
  assert.ok(clip.body.speed > 7, `kept ${clip.body.speed} m/s`);
  assert.ok(Math.abs(clip.body.heading) < 0.2, 'barely deflected');
});

test('collision: wedged between trees or in a pocket, you still get out', () => {
  const wedge = [{ x: -0.89, z: 10, radius: 0.74 }, { x: 0.89, z: 10, radius: 0.74 }]; // gap 0.3 m < rider
  for (const preferSide of [1, -1, 0]) {
    const r = ride({ obstacles: wedge, preferSide, x: preferSide ? 0 : 0.2 });
    assert.ok(r.free < 5, `wedge (${preferSide}): free after ${r.free} s`);
    assert.ok(r.maxOverlap < 1e-6);
  }
  const pocket = [{ x: -1.2, z: 9, radius: 0.74 }, { x: 1.2, z: 9, radius: 0.74 }, { x: 0, z: 10.6, radius: 0.74 }];
  const r = ride({ obstacles: pocket });
  assert.ok(r.free < 6, `pocket: free after ${r.free} s`);
});

test('collision: the chosen side is forgotten once you are clear', () => {
  const contact = createContact();
  const body = { x: 0, z: 9.05, heading: 0, speed: 3 }; // 5 cm into the trunk, head-on
  resolveCollisions(body, { x: 0, z: 9 }, TREE, DT, contact, { preferSide: 1 });
  assert.equal(contact.side, 1);
  body.x = 5; // somewhere else entirely
  resolveCollisions(body, { x: 5, z: body.z - 0.05 }, TREE, DT, contact);
  assert.equal(contact.side, 0);
  assert.equal(contact.touched.size, 0);
});

test('collision: riding straight through dense real forest, you are never stuck for long', () => {
  // No steering at all: the worst case. Before the deflection fix most of these rides
  // ended pinned against a trunk for good.
  const w = new World('mossy-glade-123');
  let rides = 0;
  for (let i = 0; i < 400 && rides < 4; i++) {
    const x = 200 + i * 37.3;
    const z = -300 + i * 23.1;
    if (w.forestAt(x, z) < 0.9 || w.obstaclesNear(x, z, 3).length) continue;
    rides++;
    const body = { x, z, heading: i, speed: 6 };
    const contact = createContact();
    let bump = 0;
    let slowRun = 0;
    let longest = 0;
    for (let t = 0; t < 60; t += DT) {
      body.speed = stepSpeed(body.speed, 150, DT, 0, 0.008);
      const prev = { x: body.x, z: body.z };
      body.x += Math.sin(body.heading) * body.speed * DT;
      body.z += Math.cos(body.heading) * body.speed * DT;
      const hit = resolveCollisions(body, prev, w.obstaclesNear(body.x, body.z, 4), DT, contact);
      if (hit && hit.impact > 0.35 && bump <= 0) { body.speed *= 1 - 0.6 * hit.impact; bump = 1.2; }
      bump -= DT;
      slowRun = body.speed < 1 ? slowRun + DT : 0;
      longest = Math.max(longest, slowRun);
    }
    assert.ok(longest < 3, `ride ${rides}: stuck below 3.6 km/h for ${longest.toFixed(1)} s`);
  }
  assert.equal(rides, 4, 'found dense forest to ride through');
});
