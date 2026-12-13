// Obstacle collisions (trees, rocks): push the rider back out, and deflect them around the
// obstacle instead of pinning them against it.
//
// Steering sets a turning radius, not a turn rate, so a rider who hits a trunk head-on ends
// up at ~0 speed with no way to steer away. Pushing out alone left only a crawl around the
// trunk that took tens of seconds, or never ended on a dead-centre hit. So while the rider
// pushes into an obstacle, the bike pivots toward the obstacle's tangent ("foot down, swing
// the bike around"). Keep pedaling and you roll past it.
//
// Which way around:
//   - glancing hit: the side you are already on (you glance off it, the short way);
//   - near head-on: the way you are steering; riding straight, the side of the next gate;
//     failing that, whichever side you are fractionally on.
// Head-on hits keep the side until you are clear of every obstacle you touched, so when you
// are wedged between trees the bike keeps swinging the same way until it faces out of the gap
// instead of flip-flopping.
//
// Heading 0 faces +z; a positive heading change turns LEFT (same as steering).
// Pure module, unit-testable.

import { angleDiff } from '../world/gates.js';

export const RIDER_RADIUS = 0.45; // m
export const PIVOT_RATE = 2.5; // rad/s: how fast the bike swings around while pushing into an obstacle
export const HEAD_ON = 0.35; // hits within ~20° (sin) of dead centre count as head-on
const STEER_INTENT = 0.15; // |steer| above this picks the side of a head-on hit
const CLEAR_GAP = 0.6; // m of clearance from everything touched before the side is forgotten
const PASSES = 4; // push-out iterations (clusters of trees)

const keyOf = (o) => `${o.x},${o.z}`;

/** Persistent per-rider contact state for resolveCollisions. */
export function createContact() {
  return { side: 0, touched: new Set() };
}

/**
 * Resolve the rider against nearby obstacles after this frame's move.
 * Mutates body (x, z, heading, speed) and contact.
 *
 * @param body       {x, z, heading, speed}
 * @param prev       {x, z} position before this frame's move
 * @param obstacles  [{x, z, radius}]
 * @param dt         seconds
 * @param contact    from createContact(), kept between frames
 * @param opts.steer       current steer (-1..1, positive = left)
 * @param opts.preferSide  +1 / -1 / 0: tie-break for head-on hits (e.g. toward the next gate)
 * @returns null without contact, else {o, impact (1 = head-on), side, pivot (rad)}
 */
export function resolveCollisions(body, prev, obstacles, dt, contact, { steer = 0, preferSide = 0 } = {}) {
  const hx = Math.sin(body.heading);
  const hz = Math.cos(body.heading);

  // Push out. Repeat a few times: leaving one trunk can put you into its neighbour.
  const contacts = new Map();
  for (let pass = 0; pass < PASSES; pass++) {
    let moved = false;
    for (const o of obstacles) {
      const dx = body.x - o.x;
      const dz = body.z - o.z;
      const d = Math.hypot(dx, dz);
      const min = o.radius + RIDER_RADIUS;
      if (d >= min) continue;
      const nx = d > 1e-6 ? dx / d : -hx;
      const nz = d > 1e-6 ? dz / d : -hz;
      body.x = o.x + nx * min;
      body.z = o.z + nz * min;
      moved = true;
      contacts.set(keyOf(o), { o, nx, nz, impact: -(hx * nx + hz * nz) });
    }
    if (!moved) break;
  }

  if (contacts.size === 0) {
    if (contact.touched.size && clearOfTouched(body, obstacles, contact.touched)) {
      contact.side = 0;
      contact.touched.clear();
    }
    return null;
  }

  let hit = null;
  let sx = 0;
  let sz = 0;
  for (const [k, c] of contacts) {
    contact.touched.add(k);
    sx += c.nx;
    sz += c.nz;
    if (!hit || c.impact > hit.impact) hit = c;
  }
  // Combined normal (wedged between trees: the way out of the gap).
  let len = Math.hypot(sx, sz);
  if (len < 1e-6) { sx = -hx; sz = -hz; len = 1; }
  const nx = sx / len;
  const nz = sz / len;

  let pivot = 0;
  const into = -(hx * nx + hz * nz); // > 0: still riding into it
  if (into > 1e-9) {
    // Lateral side of the rider relative to the obstacle: > 0 = rider is left of it.
    const lat = nx * hz - nz * hx; // n · left, where left = (cos h, -sin h)
    if (Math.abs(lat) >= HEAD_ON) contact.side = Math.sign(lat);
    else if (contact.side === 0) {
      if (Math.abs(steer) > STEER_INTENT) contact.side = Math.sign(steer);
      else if (preferSide) contact.side = Math.sign(preferSide);
      else contact.side = lat >= 0 ? 1 : -1;
    }
    // Swing the heading toward the tangent on the chosen side.
    const target = Math.atan2(-nx, -nz) + contact.side * Math.PI / 2;
    const want = angleDiff(target, body.heading);
    const max = PIVOT_RATE * dt;
    pivot = Math.max(-max, Math.min(max, want));
    body.heading += pivot;
  }

  // You only keep the speed you actually made along the obstacle.
  const actual = Math.hypot(body.x - prev.x, body.z - prev.z) / Math.max(dt, 1e-3);
  body.speed = Math.min(body.speed, actual);

  return { o: hit.o, impact: hit.impact, side: contact.side, pivot };
}

function clearOfTouched(body, obstacles, touched) {
  for (const o of obstacles) {
    if (!touched.has(keyOf(o))) continue;
    if (Math.hypot(body.x - o.x, body.z - o.z) - o.radius - RIDER_RADIUS < CLEAR_GAP) return false;
  }
  return true; // touched obstacles out of range count as clear
}
