// Low-poly cyclist: bike with spinning wheels and cranks, rider whose legs follow the
// pedals (2-bone IK), leaning into turns and pitching with the slope.
// Local space: +z forward, +y up, origin on the ground between the wheels.

import * as THREE from 'three';

const Y = new THREE.Vector3(0, 1, 0);
const WHEEL_R = 0.34;
const CRANK = 0.17;
const THIGH = 0.45;
const SHIN = 0.47;

function mat(color, opts = {}) { return new THREE.MeshLambertMaterial({ color, flatShading: true, ...opts }); }

function rod(radius, material, sides = 5) {
  const geo = new THREE.CylinderGeometry(radius, radius, 1, sides, 1);
  const m = new THREE.Mesh(geo, material);
  m.castShadow = true;
  return m;
}

function place(mesh, a, b) {
  const d = new THREE.Vector3().subVectors(b, a);
  const len = d.length();
  mesh.position.copy(a).addScaledVector(d, 0.5);
  mesh.quaternion.setFromUnitVectors(Y, d.divideScalar(len || 1));
  mesh.scale.set(1, len, 1);
}

export class RiderModel {
  constructor({ jersey = '#ff6b35', frame = '#18a999' } = {}) {
    this.root = new THREE.Group();
    this.pitchGroup = new THREE.Group();
    this.leanGroup = new THREE.Group();
    this.root.add(this.pitchGroup);
    this.pitchGroup.add(this.leanGroup);

    const M = {
      frame: mat(frame), tire: mat('#1d1f22'), rim: mat('#d0d7db'), metal: mat('#9aa3a8'),
      jersey: mat(jersey), shorts: mat('#23262d'), skin: mat('#e9b98f'), helmet: mat('#fafafa'),
      shoe: mat('#f4f4f4'), saddle: mat('#2b2b2b'),
    };
    const L = this.leanGroup;
    const V = (x, y, z) => new THREE.Vector3(x, y, z);

    // wheels
    this.wheels = [];
    for (const z of [-0.52, 0.5]) {
      const w = new THREE.Group();
      w.position.set(0, WHEEL_R, z);
      const tire = new THREE.Mesh(new THREE.TorusGeometry(WHEEL_R - 0.02, 0.028, 5, 16), M.tire);
      tire.rotation.y = Math.PI / 2;
      tire.castShadow = true;
      w.add(tire);
      const rim = new THREE.Mesh(new THREE.TorusGeometry(WHEEL_R - 0.06, 0.012, 3, 16), M.rim);
      rim.rotation.y = Math.PI / 2;
      w.add(rim);
      for (let k = 0; k < 3; k++) {
        const spoke = new THREE.Mesh(new THREE.BoxGeometry(0.01, (WHEEL_R - 0.06) * 2, 0.012), M.metal);
        spoke.rotation.x = (k * Math.PI) / 3;
        w.add(spoke);
      }
      const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.1, 6), M.metal);
      hub.rotation.z = Math.PI / 2;
      w.add(hub);
      L.add(w);
      this.wheels.push(w);
    }

    // frame
    const BB = V(0, 0.3, -0.08);
    const seatTop = V(0, 0.84, -0.27);
    const headTop = V(0, 0.82, 0.36);
    const headBot = V(0, 0.64, 0.41);
    const rear = V(0, WHEEL_R, -0.52);
    const front = V(0, WHEEL_R, 0.5);
    const tubes = [
      [BB, seatTop], [seatTop, headTop], [BB, headBot], [headBot, headTop],
      [V(0.05, 0.3, -0.08), V(0.05, WHEEL_R, -0.52)], [V(-0.05, 0.3, -0.08), V(-0.05, WHEEL_R, -0.52)],
      [V(0.05, 0.78, -0.28), V(0.05, WHEEL_R, -0.52)], [V(-0.05, 0.78, -0.28), V(-0.05, WHEEL_R, -0.52)],
      [V(0.04, 0.64, 0.41), V(0.04, WHEEL_R, 0.5)], [V(-0.04, 0.64, 0.41), V(-0.04, WHEEL_R, 0.5)],
      [headTop, V(0, 0.9, 0.42)], [seatTop, V(0, 0.9, -0.28)],
    ];
    for (const [a, b] of tubes) { const r = rod(0.022, M.frame); place(r, a, b); L.add(r); }
    void rear; void front;
    const bar = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.03, 0.03), M.metal);
    bar.position.set(0, 0.9, 0.44);
    L.add(bar);
    const saddle = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.045, 0.26), M.saddle);
    saddle.position.set(0, 0.92, -0.29);
    saddle.castShadow = true;
    L.add(saddle);

    // cranks
    this.BB = BB;
    this.crank = new THREE.Group();
    this.crank.position.copy(BB);
    for (const side of [1, -1]) {
      const arm = new THREE.Mesh(new THREE.BoxGeometry(0.02, CRANK, 0.03), M.metal);
      arm.position.set(side * 0.09, (-side * CRANK) / 2, 0);
      this.crank.add(arm);
    }
    const ring = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, 0.012, 10), M.metal);
    ring.rotation.z = Math.PI / 2;
    ring.position.x = 0.07;
    this.crank.add(ring);
    L.add(this.crank);
    this.crankAngle = 0;

    // rider body
    this.hip = V(0, 0.98, -0.25);
    const shoulder = V(0, 1.36, 0.12);
    const torso = new THREE.Mesh(new THREE.BoxGeometry(0.34, 1, 0.2), M.jersey);
    place(torso, V(0, 0.98, -0.24), shoulder);
    torso.scale.x = 1; torso.castShadow = true;
    L.add(torso);
    const pelvis = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.16, 0.22), M.shorts);
    pelvis.position.copy(this.hip).add(V(0, 0.02, 0));
    L.add(pelvis);
    const head = new THREE.Mesh(new THREE.IcosahedronGeometry(0.11, 0), M.skin);
    head.position.set(0, 1.5, 0.25);
    head.castShadow = true;
    L.add(head);
    const helmet = new THREE.Mesh(new THREE.SphereGeometry(0.13, 7, 4, 0, Math.PI * 2, 0, Math.PI / 2), M.helmet);
    helmet.position.set(0, 1.52, 0.23);
    helmet.scale.set(1, 0.9, 1.25);
    helmet.rotation.x = -0.25;
    L.add(helmet);
    for (const side of [1, -1]) {
      const sh = V(side * 0.17, 1.33, 0.1);
      const elbow = V(side * 0.2, 1.12, 0.27);
      const hand = V(side * 0.19, 0.92, 0.43);
      const upper = rod(0.045, M.jersey); place(upper, sh, elbow); L.add(upper);
      const fore = rod(0.038, M.skin); place(fore, elbow, hand); L.add(fore);
    }

    // legs (positioned every frame)
    this.legs = [1, -1].map((side) => {
      const thigh = rod(0.065, M.shorts, 6);
      const shin = rod(0.048, M.skin, 6);
      const shoe = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.06, 0.2), M.shoe);
      shoe.castShadow = true;
      L.add(thigh, shin, shoe);
      return { side, thigh, shin, shoe };
    });

    this._a = new THREE.Vector3();
    this._b = new THREE.Vector3();
    this._k = new THREE.Vector3();
    this.update(0, { cadence: 0, speed: 0, lean: 0, pitch: 0 });
  }

  /** @param s {cadence rpm, speed m/s, lean rad (positive = lean left), pitch rad (positive = nose up)} */
  update(dt, s) {
    this.crankAngle += (s.cadence / 60) * Math.PI * 2 * dt;
    for (const w of this.wheels) w.rotation.x += (s.speed / WHEEL_R) * dt;
    this.crank.rotation.x = this.crankAngle;
    this.leanGroup.rotation.z = -s.lean;
    this.pitchGroup.rotation.x = -s.pitch;

    for (const leg of this.legs) {
      const a = this.crankAngle + (leg.side > 0 ? 0 : Math.PI);
      // pedal position in the sagittal (z, y) plane — matches the crank group's rotation about +x
      const pz = this.BB.z - Math.sin(a) * CRANK;
      const py = this.BB.y - Math.cos(a) * CRANK;
      const x = leg.side * 0.11;
      const hip = this._a.set(x, this.hip.y, this.hip.z);
      const pedal = this._b.set(x, py, pz);
      // 2-bone IK, knee bends forward (+z)
      const dz = pedal.z - hip.z;
      const dy = pedal.y - hip.y;
      let d = Math.hypot(dz, dy);
      d = Math.min(THIGH + SHIN - 1e-3, Math.max(Math.abs(THIGH - SHIN) + 1e-3, d));
      const cosA = (THIGH * THIGH + d * d - SHIN * SHIN) / (2 * THIGH * d);
      const ang = Math.acos(Math.max(-1, Math.min(1, cosA)));
      const base = Math.atan2(dy, dz);
      const k1 = base + ang;
      const k2 = base - ang;
      const kz1 = Math.cos(k1);
      const kz2 = Math.cos(k2);
      const k = kz1 > kz2 ? k1 : k2;
      const knee = this._k.set(x, hip.y + Math.sin(k) * THIGH, hip.z + Math.cos(k) * THIGH);
      place(leg.thigh, hip, knee);
      place(leg.shin, knee, pedal);
      leg.shoe.position.set(x, pedal.y + 0.02, pedal.z + 0.04);
    }
  }
}
