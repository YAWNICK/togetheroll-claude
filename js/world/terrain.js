// The world: an endless, seeded, low-poly landscape — rolling meadows, forests, shallow lakes.
//
// Everything here is a pure function of (seed, x, z). Chunks are generated when you approach
// them and thrown away when you leave; coming back regenerates exactly the same terrain and
// trees, so nothing needs to be stored. A new seed gives a brand-new world.
//
// Coordinates: x/z on the ground plane, y up, metres. Heading 0 faces +z.

import { hashString, createSimplex2, fbm, rand2, smoothstep, lerp } from './noise.js';

export const CHUNK_SIZE = 64; // m
export const CHUNK_RES = 16; // terrain cells per chunk side (must be even)
export const CELL = CHUNK_SIZE / CHUNK_RES; // 4 m
export const WATER_LEVEL = 0;
export const TREE_CELL = 8; // one candidate object per 8×8 m
export const START_CLEAR_RADIUS = 30;

export class World {
  constructor(seedName) {
    this.seedName = String(seedName);
    const s = hashString(this.seedName);
    this.seed = s;
    this.nBase = createSimplex2(s ^ 0x1234abcd);
    this.nHill = createSimplex2(s ^ 0x9e3779b9);
    this.nForest = createSimplex2(s ^ 0x5bd1e995);
    this.nMoist = createSimplex2(s ^ 0x7f4a7c15);
    this.objSeed = hashString(`${this.seedName}:objects`);
    this._objCache = new Map();
  }

  /** Smooth terrain height (the mesh samples this at grid points). */
  heightAt(x, z) {
    const base = fbm(this.nBase, x * 0.0015, z * 0.0015, 3); // ~650 m features
    const hills = this.nHill(x * 0.0065, z * 0.0065); // ~150 m bumps
    // Tuned for ERG riding: median grade ~2.4 %, 95th percentile ~7 %, ~10 % of the land is lake.
    let h = 4 + base * 10 + hills * 1.2;
    if (h < -1) h = -1 + (h + 1) * 0.25; // keep lakes shallow
    // Dry, gentle ground around the start.
    const r = Math.hypot(x, z);
    if (r < 140) h = lerp(Math.max(h, 2.5), h, smoothstep(50, 140, r));
    return h;
  }

  /** Forest density 0..1. */
  forestAt(x, z) {
    const f = fbm(this.nForest, x * 0.004, z * 0.004, 2);
    return smoothstep(0.05, 0.45, f);
  }

  /** Meadow color variation 0..1. */
  moistureAt(x, z) {
    return 0.5 + 0.5 * this.nMoist(x * 0.01, z * 0.01);
  }

  /** Height of the rendered (triangulated) surface — matches the mesh exactly. */
  meshHeightAt(x, z) {
    const gx = x / CELL;
    const gz = z / CELL;
    const i = Math.floor(gx);
    const j = Math.floor(gz);
    const fx = gx - i;
    const fz = gz - j;
    const h00 = this.heightAt(i * CELL, j * CELL);
    const h10 = this.heightAt((i + 1) * CELL, j * CELL);
    const h01 = this.heightAt(i * CELL, (j + 1) * CELL);
    const h11 = this.heightAt((i + 1) * CELL, (j + 1) * CELL);
    if (((i + j) & 1) === 0) {
      // diagonal (0,0)-(1,1)
      if (fx >= fz) return h00 + (h10 - h00) * fx + (h11 - h10) * fz;
      return h00 + (h11 - h01) * fx + (h01 - h00) * fz;
    }
    // diagonal (1,0)-(0,1)
    if (fx + fz <= 1) return h00 + (h10 - h00) * fx + (h01 - h00) * fz;
    return h11 + (h01 - h11) * (1 - fx) + (h10 - h11) * (1 - fz);
  }

  /** Surface type at a point, given its height. */
  surfaceAt(x, z, h = this.meshHeightAt(x, z)) {
    if (h < WATER_LEVEL - 0.15) return 'water';
    if (h < 0.7) return 'sand';
    if (this.forestAt(x, z) > 0.5) return 'forest';
    return 'grass';
  }

  /**
   * Trees, rocks and bushes in a chunk. Deterministic; cached (bounded).
   * Each: {x, z, h, type: 'pine'|'oak'|'rock'|'bush', scale, rot, radius}
   * radius = collision radius in metres (0 = no collision).
   */
  objectsInChunk(cx, cz) {
    const key = `${cx},${cz}`;
    const cached = this._objCache.get(key);
    if (cached) return cached;

    const list = [];
    const n = CHUNK_SIZE / TREE_CELL;
    const s = this.objSeed;
    for (let gx = 0; gx < n; gx++) {
      for (let gz = 0; gz < n; gz++) {
        const gi = cx * n + gx;
        const gj = cz * n + gz;
        const r1 = rand2(s, gi, gj);
        const r2 = rand2(s + 1, gi, gj);
        const r3 = rand2(s + 2, gi, gj);
        const r4 = rand2(s + 3, gi, gj);
        const r5 = rand2(s + 4, gi, gj);
        const x = (gi + 0.1 + 0.8 * r1) * TREE_CELL;
        const z = (gj + 0.1 + 0.8 * r2) * TREE_CELL;
        if (x * x + z * z < START_CLEAR_RADIUS * START_CLEAR_RADIUS) continue;
        const forest = this.forestAt(x, z);
        const h = this.meshHeightAt(x, z);
        const rot = r4 * Math.PI * 2;

        if (r3 < 0.03 + forest * 0.6) {
          if (h < 0.8) continue;
          const pine = forest > 0.45 ? r4 < 0.75 : r4 < 0.25;
          const scale = 0.75 + r5 * 0.6;
          list.push({ x, z, h, type: pine ? 'pine' : 'oak', scale, rot, radius: 0.55 * scale });
        } else if (r3 > 0.985) {
          if (h < -0.8) continue;
          const scale = 0.7 + r5 * 1.1;
          list.push({ x, z, h, type: 'rock', scale, rot, radius: 0.85 * scale });
        } else if (r3 > 0.93 && forest < 0.35 && h > 0.8) {
          list.push({ x, z, h, type: 'bush', scale: 0.6 + r5 * 0.6, rot, radius: 0 });
        }
      }
    }
    if (this._objCache.size > 1500) this._objCache.delete(this._objCache.keys().next().value);
    this._objCache.set(key, list);
    return list;
  }

  /** Solid objects whose centers are within `range` of (x, z). */
  obstaclesNear(x, z, range, filter = null) {
    const out = [];
    const c0x = Math.floor((x - range) / CHUNK_SIZE);
    const c1x = Math.floor((x + range) / CHUNK_SIZE);
    const c0z = Math.floor((z - range) / CHUNK_SIZE);
    const c1z = Math.floor((z + range) / CHUNK_SIZE);
    for (let cx = c0x; cx <= c1x; cx++) {
      for (let cz = c0z; cz <= c1z; cz++) {
        for (const o of this.objectsInChunk(cx, cz)) {
          if (o.radius <= 0) continue;
          const dx = o.x - x;
          const dz = o.z - z;
          if (dx * dx + dz * dz > range * range) continue;
          if (filter && !filter(o)) continue;
          out.push(o);
        }
      }
    }
    return out;
  }
}

export const chunkKey = (cx, cz) => `${cx},${cz}`;
export const chunkOf = (v) => Math.floor(v / CHUNK_SIZE);
