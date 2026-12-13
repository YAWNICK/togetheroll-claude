// Chase camera that trails the rider's heading with a little lag (so turns read clearly),
// plus a far view and a top-down "map" view.

import * as THREE from 'three';
import { angleDiff } from '../world/gates.js';
import { WATER_LEVEL } from '../world/terrain.js';

export const CAMERA_MODES = {
  chase: { label: 'Chase', dist: 6.2, height: 2.4, look: 1.3, ahead: 5, fov: 62 },
  far: { label: 'Far', dist: 15, height: 7, look: 1.0, ahead: 10, fov: 58 },
  top: { label: 'Top-down', dist: 0.01, height: 42, look: 0, ahead: 8, fov: 55 },
};

export class ChaseCamera {
  constructor(camera) {
    this.camera = camera;
    this.mode = 'chase';
    this.yaw = 0;
    this.pos = new THREE.Vector3();
    this.target = new THREE.Vector3();
    this.initialized = false;
  }

  setMode(mode) {
    if (!CAMERA_MODES[mode]) mode = 'chase';
    this.mode = mode;
    this.initialized = false;
  }

  cycle() {
    const keys = Object.keys(CAMERA_MODES);
    this.setMode(keys[(keys.indexOf(this.mode) + 1) % keys.length]);
    return this.mode;
  }

  update(dt, r, world) {
    const m = CAMERA_MODES[this.mode];
    if (!this.initialized) this.yaw = r.heading;
    this.yaw += angleDiff(r.heading, this.yaw) * (1 - Math.exp(-dt * (this.mode === 'top' ? 6 : 3)));
    const fx = Math.sin(this.yaw);
    const fz = Math.cos(this.yaw);

    const dx = r.x - fx * m.dist;
    const dz = r.z - fz * m.dist;
    let dy = r.y + m.height;
    const ground = Math.max(world.meshHeightAt(dx, dz), WATER_LEVEL);
    dy = Math.max(dy, ground + 1.2);
    const desired = new THREE.Vector3(dx, dy, dz);
    const look = new THREE.Vector3(r.x + fx * m.ahead, r.y + m.look, r.z + fz * m.ahead);

    if (!this.initialized) {
      this.pos.copy(desired);
      this.target.copy(look);
      this.initialized = true;
      if (this.camera.fov !== m.fov) { this.camera.fov = m.fov; this.camera.updateProjectionMatrix(); }
    } else {
      this.pos.lerp(desired, 1 - Math.exp(-dt * 8));
      this.target.lerp(look, 1 - Math.exp(-dt * 10));
    }
    this.camera.position.copy(this.pos);
    if (this.mode === 'top') this.camera.up.set(fx, 0, fz);
    else this.camera.up.set(0, 1, 0);
    this.camera.lookAt(this.target);
  }
}
