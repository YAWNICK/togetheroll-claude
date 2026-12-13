// The gate trail: an endless chain of gates through the procedural world.
// There is no road and no fixed line — just the next gate somewhere ahead. How you get
// there (around the lake? through the forest?) is up to your legs.
//
// Deterministic per (seed, difficulty): the same world always has the same trail.
// Pure module, unit-testable.

import { mulberry32, hashString } from './noise.js';
import { CHUNK_SIZE, WATER_LEVEL } from './terrain.js';

export const DIFFICULTIES = {
  easy: { label: 'Easy', minDist: 120, maxDist: 180, maxTurn: 40, width: 12 },
  medium: { label: 'Medium', minDist: 95, maxDist: 150, maxTurn: 65, width: 9 },
  hard: { label: 'Hard', minDist: 75, maxDist: 120, maxTurn: 95, width: 7 },
};

const DEG = Math.PI / 180;
const LOOKAHEAD = 14; // gates generated beyond the active one
const MISS_MARGIN = 50; // crossing the gate line this far outside the posts counts as a miss

export function angleDiff(a, b) {
  let d = (a - b) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

/** Did the segment a→b pass through gate g (forward)? Returns 'hit' | 'miss' | null. */
export function crossGate(g, a, b) {
  const fx = Math.sin(g.heading);
  const fz = Math.cos(g.heading);
  const sa = (a.x - g.x) * fx + (a.z - g.z) * fz;
  const sb = (b.x - g.x) * fx + (b.z - g.z) * fz;
  if (!(sa < 0 && sb >= 0)) return null;
  const t = sa / (sa - sb);
  const px = a.x + (b.x - a.x) * t;
  const pz = a.z + (b.z - a.z) * t;
  const lat = (px - g.x) * Math.cos(g.heading) - (pz - g.z) * Math.sin(g.heading);
  if (Math.abs(lat) <= g.width / 2) return 'hit';
  if (Math.abs(lat) <= g.width / 2 + MISS_MARGIN) return 'miss';
  return null;
}

/** Post positions of a gate (left/right as seen when riding through it). */
export function gatePosts(g) {
  const lx = Math.cos(g.heading);
  const lz = -Math.sin(g.heading);
  const w = g.width / 2;
  return [
    { x: g.x + lx * w, z: g.z + lz * w },
    { x: g.x - lx * w, z: g.z - lz * w },
  ];
}

export class GateTrail {
  constructor(world, difficulty = 'medium') {
    this.world = world;
    this.difficulty = DIFFICULTIES[difficulty] ? difficulty : 'medium';
    this.cfg = DIFFICULTIES[this.difficulty];
    this.rng = mulberry32(world.seed ^ hashString(`gates:${this.difficulty}`));
    this.gates = [];
    this.active = 0;
    this.hits = 0;
    this.misses = 0;
    this.streak = 0;
    this.bestStreak = 0;
    this.dirtyChunks = new Set(); // chunks whose tree clearing changed
    this._byChunk = new Map();
    this._dir = 0;
    this._add(0, 70, 0); // first gate straight ahead of the start
    this.ensure();
  }

  get activeGate() { return this.gates[this.active]; }

  ensure() {
    while (this.gates.length < this.active + LOOKAHEAD) this._generateNext();
  }

  _add(x, z, inDir) {
    const g = {
      i: this.gates.length,
      x, z,
      inDir,
      heading: inDir,
      width: this.cfg.width,
      h: this.world.meshHeightAt(x, z),
      state: 'pending', // 'pending' | 'hit' | 'miss'
    };
    const prev = this.gates[this.gates.length - 1];
    if (prev) {
      prev.heading = prev.inDir + angleDiff(inDir, prev.inDir) / 2; // face the bisector
      this._index(prev, false); // its tree clearing changed
    }
    this.gates.push(g);
    this._index(g, true);
    return g;
  }

  _index(g, register) {
    const r = 20;
    const c0x = Math.floor((g.x - r) / CHUNK_SIZE);
    const c1x = Math.floor((g.x + r) / CHUNK_SIZE);
    const c0z = Math.floor((g.z - r) / CHUNK_SIZE);
    const c1z = Math.floor((g.z + r) / CHUNK_SIZE);
    for (let cx = c0x; cx <= c1x; cx++) {
      for (let cz = c0z; cz <= c1z; cz++) {
        const key = `${cx},${cz}`;
        if (register) {
          if (!this._byChunk.has(key)) this._byChunk.set(key, []);
          this._byChunk.get(key).push(g);
        }
        this.dirtyChunks.add(key);
      }
    }
  }

  _score(x, z, from) {
    const w = this.world;
    const lx = x - from.x;
    const lz = z - from.z;
    const len = Math.hypot(lx, lz) || 1;
    // gate itself (center and approximate post area) must be dry
    const px = (-lz / len) * (this.cfg.width / 2 + 1);
    const pz = (lx / len) * (this.cfg.width / 2 + 1);
    for (const [sx, sz] of [[x, z], [x + px, z + pz], [x - px, z - pz]]) {
      if (w.meshHeightAt(sx, sz) < WATER_LEVEL + 0.6) return 0;
    }
    // prefer dry approaches
    let wet = 0;
    const N = 8;
    for (let k = 1; k < N; k++) {
      const t = k / N;
      if (w.meshHeightAt(from.x + lx * t, from.z + lz * t) < WATER_LEVEL) wet++;
    }
    let score = 1 - wet / (N - 1);
    // keep away from earlier gates so the trail does not tangle
    const n = this.gates.length;
    for (let k = Math.max(0, n - 40); k < n - 1; k++) {
      const g = this.gates[k];
      if ((g.x - x) ** 2 + (g.z - z) ** 2 < 50 * 50) { score *= 0.3; break; }
    }
    return score;
  }

  _generateNext() {
    const last = this.gates[this.gates.length - 1];
    const { minDist, maxDist, maxTurn } = this.cfg;
    let best = null;
    for (let attempt = 0; attempt < 24; attempt++) {
      // widen the search if the obvious directions are wet (big lake ahead)
      const spread = attempt < 10 ? maxTurn * DEG : attempt < 18 ? maxTurn * DEG * 2 : Math.PI;
      const turn = (this.rng() * 2 - 1) * spread;
      const dist = minDist + this.rng() * (maxDist - minDist);
      const dir = this._dir + turn;
      const x = last.x + Math.sin(dir) * dist;
      const z = last.z + Math.cos(dir) * dist;
      const score = this._score(x, z, last);
      if (!best || score > best.score) best = { x, z, dir, score };
      if (score >= 0.999) break;
    }
    this._dir = best.dir;
    this._add(best.x, best.z, best.dir);
  }

  /** Should the tree at (x, z) be removed to keep a gate and its approach clear? */
  clearsObject(x, z) {
    const key = `${Math.floor(x / CHUNK_SIZE)},${Math.floor(z / CHUNK_SIZE)}`;
    const list = this._byChunk.get(key);
    if (!list) return false;
    for (const g of list) {
      const dx = x - g.x;
      const dz = z - g.z;
      const fwd = dx * Math.sin(g.heading) + dz * Math.cos(g.heading);
      const lat = dx * Math.cos(g.heading) - dz * Math.sin(g.heading);
      if (Math.abs(fwd) < 14 && Math.abs(lat) < g.width / 2 + 2.5) return true;
    }
    return false;
  }

  /**
   * Check the rider's movement a→b against the active gate (and the one after, in case
   * the rider skipped one). Returns a list of events [{type: 'hit'|'miss', gate}].
   */
  update(a, b) {
    const events = [];
    const g0 = this.gates[this.active];
    const g1 = this.gates[this.active + 1];
    const r0 = crossGate(g0, a, b);
    if (r0) {
      this._resolve(g0, r0, events);
    } else if (g1 && crossGate(g1, a, b) === 'hit') {
      this._resolve(g0, 'miss', events);
      this._resolve(g1, 'hit', events);
    }
    return events;
  }

  _resolve(g, result, events) {
    g.state = result;
    if (result === 'hit') {
      this.hits++;
      this.streak++;
      this.bestStreak = Math.max(this.bestStreak, this.streak);
    } else {
      this.misses++;
      this.streak = 0;
    }
    this.active = g.i + 1;
    this.ensure();
    events.push({ type: result, gate: g, streak: this.streak });
  }
}
