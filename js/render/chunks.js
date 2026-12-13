// Builds and streams low-poly chunk meshes: terrain + trees/rocks/bushes merged into one
// flat-shaded, vertex-colored mesh per 64×64 m chunk (one draw call per chunk).
// Chunks load nearest-first within a time budget and are disposed when out of range.

import * as THREE from 'three';
import { CHUNK_SIZE, CHUNK_RES, CELL, WATER_LEVEL, chunkOf } from '../world/terrain.js';
import { hash2 } from '../world/noise.js';

const C = (hex) => new THREE.Color(hex);
const PAL = {
  grassA: C('#8cbf4f'), grassB: C('#b5cf5f'), forestFloor: C('#5b8a35'), hill: C('#c8c46a'),
  sand: C('#e6d396'), sandWet: C('#cdb57d'), underwater: C('#6f8f7f'), deep: C('#4f7a80'), cliff: C('#9a9a86'),
  trunk: C('#7a5230'), pine: C('#2e6b3c'), pine2: C('#3f8048'), oak: C('#5fa03d'), oak2: C('#86b84b'),
  rock: C('#8f918d'), bush: C('#4f9440'), bushFlower: C('#e86f9a'),
};

// ------------------------------------------------------------------ prop templates

function jitter(i) { return (hash2(0x51ed, i, 7) / 4294967296 - 0.5) * 2; }

function part(geo, color, { x = 0, y = 0, z = 0, sx = 1, sy = 1, sz = 1, j = 0.07 } = {}) {
  const g = geo.index ? geo.toNonIndexed() : geo;
  g.scale(sx, sy, sz);
  g.translate(x, y, z);
  const pos = g.getAttribute('position').array;
  const col = new Float32Array(pos.length);
  for (let f = 0; f < pos.length / 9; f++) {
    const k = 1 + jitter(f + Math.round(y * 100)) * j;
    for (let v = 0; v < 3; v++) {
      col[f * 9 + v * 3] = color.r * k;
      col[f * 9 + v * 3 + 1] = color.g * k;
      col[f * 9 + v * 3 + 2] = color.b * k;
    }
  }
  return { pos: Float32Array.from(pos), col };
}

function combine(parts) {
  const n = parts.reduce((s, p) => s + p.pos.length, 0);
  const pos = new Float32Array(n);
  const col = new Float32Array(n);
  let o = 0;
  for (const p of parts) { pos.set(p.pos, o); col.set(p.col, o); o += p.pos.length; }
  return { pos, col };
}

const TEMPLATES = {
  pine: combine([
    part(new THREE.CylinderGeometry(0.16, 0.24, 1.4, 5, 1, true), PAL.trunk, { y: 0.7 }),
    part(new THREE.ConeGeometry(1.55, 2.4, 7, 1, true), PAL.pine, { y: 2.3 }),
    part(new THREE.ConeGeometry(1.15, 2.0, 7, 1, true), PAL.pine2, { y: 3.5 }),
    part(new THREE.ConeGeometry(0.7, 1.5, 7, 1, true), PAL.pine, { y: 4.6 }),
  ]),
  oak: combine([
    part(new THREE.CylinderGeometry(0.18, 0.28, 2.0, 5, 1, true), PAL.trunk, { y: 1.0 }),
    part(new THREE.IcosahedronGeometry(1.7, 0), PAL.oak, { y: 3.1, sy: 0.85 }),
    part(new THREE.IcosahedronGeometry(1.05, 0), PAL.oak2, { x: 0.9, y: 2.7, z: 0.4 }),
    part(new THREE.IcosahedronGeometry(0.9, 0), PAL.oak2, { x: -0.7, y: 3.6, z: -0.5 }),
  ]),
  rock: combine([
    part(new THREE.DodecahedronGeometry(0.95, 0), PAL.rock, { y: 0.2, sy: 0.62, sz: 0.85, j: 0.12 }),
  ]),
  bush: combine([
    part(new THREE.IcosahedronGeometry(0.75, 0), PAL.bush, { y: 0.35, sy: 0.7 }),
    part(new THREE.IcosahedronGeometry(0.16, 0), PAL.bushFlower, { x: 0.45, y: 0.7, z: 0.2 }),
    part(new THREE.IcosahedronGeometry(0.14, 0), PAL.bushFlower, { x: -0.3, y: 0.75, z: -0.4 }),
  ]),
};

// ------------------------------------------------------------------ chunk geometry

const tmpA = new THREE.Vector3();
const tmpB = new THREE.Vector3();
const tmpN = new THREE.Vector3();
const tmpC = new THREE.Color();

function terrainColor(world, x, z, h, slope, i, j, t, out) {
  if (h < WATER_LEVEL - 0.25) {
    out.copy(PAL.underwater).lerp(PAL.deep, Math.min(1, (WATER_LEVEL - h) / 1.6));
  } else if (h < 0.35) {
    out.copy(PAL.sandWet);
  } else if (h < 0.8) {
    out.copy(PAL.sand);
  } else {
    out.copy(PAL.grassA).lerp(PAL.grassB, world.moistureAt(x, z));
    out.lerp(PAL.forestFloor, world.forestAt(x, z) * 0.85);
    out.lerp(PAL.hill, Math.min(0.5, Math.max(0, (h - 9) / 14)));
    if (slope > 0.12) out.lerp(PAL.cliff, Math.min(0.6, (slope - 0.12) * 3));
  }
  const k = 1 + (hash2(0xc0ffee, i * 2 + t, j) / 4294967296 - 0.5) * 0.1;
  out.r *= k; out.g *= k; out.b *= k;
  return out;
}

export function buildChunkGeometry(world, trail, cx, cz) {
  const N = CHUNK_RES;
  const ox = cx * CHUNK_SIZE;
  const oz = cz * CHUNK_SIZE;
  const gi0 = cx * N;
  const gj0 = cz * N;

  // height grid (N+1)²
  const H = new Float32Array((N + 1) * (N + 1));
  for (let a = 0; a <= N; a++) {
    for (let b = 0; b <= N; b++) H[a * (N + 1) + b] = world.heightAt((gi0 + a) * CELL, (gj0 + b) * CELL);
  }
  const hAt = (a, b) => H[a * (N + 1) + b];

  const objects = world.objectsInChunk(cx, cz).filter((o) => !trail || !trail.clearsObject(o.x, o.z));
  let propFloats = 0;
  for (const o of objects) propFloats += TEMPLATES[o.type].pos.length;

  const terrainFloats = N * N * 2 * 9;
  const pos = new Float32Array(terrainFloats + propFloats);
  const col = new Float32Array(terrainFloats + propFloats);
  let p = 0;

  const pushTri = (ax, ay, az, bx, by, bz, qx, qy, qz, i, j, t) => {
    tmpA.set(bx - ax, by - ay, bz - az);
    tmpB.set(qx - ax, qy - ay, qz - az);
    tmpN.crossVectors(tmpA, tmpB).normalize();
    if (tmpN.y < 0) {
      // keep counter-clockwise winding (seen from above)
      [bx, by, bz, qx, qy, qz] = [qx, qy, qz, bx, by, bz];
      tmpN.negate();
    }
    const slope = 1 - tmpN.y;
    const mx = (ax + bx + qx) / 3;
    const my = (ay + by + qy) / 3;
    const mz = (az + bz + qz) / 3;
    terrainColor(world, mx + ox, mz + oz, my, slope, i, j, t, tmpC);
    pos[p] = ax; pos[p + 1] = ay; pos[p + 2] = az;
    pos[p + 3] = bx; pos[p + 4] = by; pos[p + 5] = bz;
    pos[p + 6] = qx; pos[p + 7] = qy; pos[p + 8] = qz;
    for (let v = 0; v < 3; v++) { col[p + v * 3] = tmpC.r; col[p + v * 3 + 1] = tmpC.g; col[p + v * 3 + 2] = tmpC.b; }
    p += 9;
  };

  for (let a = 0; a < N; a++) {
    for (let b = 0; b < N; b++) {
      const x0 = a * CELL; const x1 = x0 + CELL;
      const z0 = b * CELL; const z1 = z0 + CELL;
      const h00 = hAt(a, b); const h10 = hAt(a + 1, b); const h01 = hAt(a, b + 1); const h11 = hAt(a + 1, b + 1);
      const gi = gi0 + a; const gj = gj0 + b;
      if (((gi + gj) & 1) === 0) {
        pushTri(x0, h00, z0, x1, h10, z0, x1, h11, z1, gi, gj, 0);
        pushTri(x0, h00, z0, x1, h11, z1, x0, h01, z1, gi, gj, 1);
      } else {
        pushTri(x0, h00, z0, x1, h10, z0, x0, h01, z1, gi, gj, 0);
        pushTri(x1, h10, z0, x1, h11, z1, x0, h01, z1, gi, gj, 1);
      }
    }
  }

  // props
  for (const o of objects) {
    const tpl = TEMPLATES[o.type];
    const cs = Math.cos(o.rot);
    const sn = Math.sin(o.rot);
    const s = o.scale;
    const tx = o.x - ox;
    const tz = o.z - oz;
    const ty = o.h - 0.05;
    const tint = 0.9 + (hash2(0xbeef, Math.round(o.x * 10), Math.round(o.z * 10)) / 4294967296) * 0.2;
    const src = tpl.pos;
    const sc = tpl.col;
    for (let k = 0; k < src.length; k += 3) {
      const x = src[k]; const y = src[k + 1]; const z = src[k + 2];
      pos[p + k] = (cs * x + sn * z) * s + tx;
      pos[p + k + 1] = y * s + ty;
      pos[p + k + 2] = (-sn * x + cs * z) * s + tz;
      col[p + k] = sc[k] * tint;
      col[p + k + 1] = sc[k + 1] * tint;
      col[p + k + 2] = sc[k + 2] * tint;
    }
    p += src.length;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.computeVertexNormals(); // non-indexed => face normals
  geo.computeBoundingSphere();
  return geo;
}

// ------------------------------------------------------------------ streaming

export class ChunkManager {
  constructor(scene) {
    this.scene = scene;
    this.group = new THREE.Group();
    scene.add(this.group);
    this.material = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
    this.chunks = new Map(); // key -> {mesh, cx, cz, dirty}
    this.radius = 6.5;
    this.shadows = true;
    this.world = null;
    this.trail = null;
  }

  setWorld(world, trail) {
    this.clear();
    this.world = world;
    this.trail = trail;
  }

  setShadows(on) {
    this.shadows = on;
    for (const c of this.chunks.values()) { c.mesh.castShadow = on; c.mesh.receiveShadow = on; }
  }

  clear() {
    for (const c of this.chunks.values()) {
      this.group.remove(c.mesh);
      c.mesh.geometry.dispose();
    }
    this.chunks.clear();
  }

  get loading() { return this._pending || 0; }

  /** Load/unload around (x, z). Builds nearest chunks first within `budgetMs`. */
  update(x, z, budgetMs = 5) {
    if (!this.world) return;
    if (this.trail && this.trail.dirtyChunks.size) {
      for (const key of this.trail.dirtyChunks) {
        const c = this.chunks.get(key);
        if (c) c.dirty = true;
      }
      this.trail.dirtyChunks.clear();
    }

    const ccx = chunkOf(x);
    const ccz = chunkOf(z);
    const R = this.radius;
    const r = Math.ceil(R);
    const todo = [];
    // distance from the rider to chunk centers (in chunk units)
    const fx = x / CHUNK_SIZE;
    const fz = z / CHUNK_SIZE;
    for (let dx = -r; dx <= r; dx++) {
      for (let dz = -r; dz <= r; dz++) {
        const cx = ccx + dx;
        const cz = ccz + dz;
        const d2 = (cx + 0.5 - fx) ** 2 + (cz + 0.5 - fz) ** 2;
        if (d2 > R * R) continue;
        const c = this.chunks.get(`${cx},${cz}`);
        if (!c || c.dirty) todo.push({ cx, cz, d2 });
      }
    }
    todo.sort((a, b) => a.d2 - b.d2);
    this._pending = todo.length;

    const t0 = performance.now();
    for (const item of todo) {
      this._build(item.cx, item.cz);
      this._pending--;
      if (performance.now() - t0 > budgetMs) break;
    }

    // unload far chunks
    const U = (R + 1.2) ** 2;
    for (const [key, c] of this.chunks) {
      const d2 = (c.cx + 0.5 - fx) ** 2 + (c.cz + 0.5 - fz) ** 2;
      if (d2 > U) {
        this.group.remove(c.mesh);
        c.mesh.geometry.dispose();
        this.chunks.delete(key);
      }
    }
  }

  _build(cx, cz) {
    const key = `${cx},${cz}`;
    const geo = buildChunkGeometry(this.world, this.trail, cx, cz);
    const existing = this.chunks.get(key);
    if (existing) {
      existing.mesh.geometry.dispose();
      existing.mesh.geometry = geo;
      existing.dirty = false;
      return;
    }
    const mesh = new THREE.Mesh(geo, this.material);
    mesh.position.set(cx * CHUNK_SIZE, 0, cz * CHUNK_SIZE);
    mesh.castShadow = this.shadows;
    mesh.receiveShadow = this.shadows;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    this.group.add(mesh);
    this.chunks.set(key, { mesh, cx, cz, dirty: false });
  }
}
