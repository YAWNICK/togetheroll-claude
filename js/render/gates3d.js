// Gate meshes: two posts, a numbered banner, and a light beacon over the active gate so it
// can be found from far away (even behind trees).

import * as THREE from 'three';
import { gatePosts } from '../world/gates.js';

const COLORS = {
  pending: { post: '#f5f5f5', banner: '#ff8a3d' },
  active: { post: '#ffd23f', banner: '#ffb400' },
  hit: { post: '#5ad17a', banner: '#2fbf5f' },
  miss: { post: '#f0605d', banner: '#d64541' },
};

function numberTexture(n) {
  const c = document.createElement('canvas');
  c.width = 256; c.height = 112;
  const g = c.getContext('2d');
  g.fillStyle = '#ffffff';
  g.font = 'bold 84px system-ui, -apple-system, Segoe UI, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(String(n), 128, 60);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export class GateRenderer {
  constructor(scene) {
    this.group = new THREE.Group();
    scene.add(this.group);
    this.items = new Map();
    this.postGeo = new THREE.BoxGeometry(0.35, 1, 0.35);
    this.bannerGeo = new THREE.BoxGeometry(1, 1.0, 0.14);
    this.labelGeo = new THREE.PlaneGeometry(2.3, 1.0);
    this.beaconGeo = new THREE.CylinderGeometry(0.55, 0.55, 80, 8, 1, true);
    this.beaconMat = new THREE.MeshBasicMaterial({
      color: 0xffc21a, transparent: true, opacity: 0.5, depthWrite: false, fog: false, side: THREE.DoubleSide,
    });
    this.beacon = new THREE.Mesh(this.beaconGeo, this.beaconMat);
    this.beacon.visible = false;
    this.group.add(this.beacon);
  }

  clear() {
    for (const it of this.items.values()) this._dispose(it);
    this.items.clear();
    this.beacon.visible = false;
  }

  _dispose(it) {
    this.group.remove(it.group);
    it.postMat.dispose();
    it.bannerMat.dispose();
    it.labelMat.map.dispose();
    it.labelMat.dispose();
  }

  _create(g, world) {
    const group = new THREE.Group();
    group.position.set(g.x, g.h, g.z);
    group.rotation.y = g.heading;
    const postMat = new THREE.MeshLambertMaterial({ color: COLORS.pending.post, flatShading: true });
    const bannerMat = new THREE.MeshLambertMaterial({ color: COLORS.pending.banner, flatShading: true });
    const [pl, pr] = gatePosts(g);
    const offs = [world.meshHeightAt(pl.x, pl.z) - g.h, world.meshHeightAt(pr.x, pr.z) - g.h];
    const top = Math.max(...offs) + 3.6;
    [g.width / 2, -g.width / 2].forEach((lx, k) => {
      const post = new THREE.Mesh(this.postGeo, postMat);
      const bottom = offs[k] - 0.6;
      post.scale.y = top - bottom;
      post.position.set(lx, (top + bottom) / 2, 0);
      post.castShadow = true;
      group.add(post);
    });
    const banner = new THREE.Mesh(this.bannerGeo, bannerMat);
    banner.scale.x = g.width + 0.35;
    banner.position.y = top;
    banner.castShadow = true;
    group.add(banner);
    const labelMat = new THREE.MeshBasicMaterial({ map: numberTexture(g.i + 1), transparent: true });
    for (const side of [1, -1]) {
      const label = new THREE.Mesh(this.labelGeo, labelMat);
      label.position.set(0, top, side * 0.08);
      if (side < 0) label.rotation.y = Math.PI;
      group.add(label);
    }
    this.group.add(group);
    return { group, banner, postMat, bannerMat, labelMat, state: null, top, pulse: 0 };
  }

  sync(trail, world, time, dt) {
    const from = Math.max(0, trail.active - 3);
    const to = Math.min(trail.gates.length - 2, trail.active + 8);
    for (const [i, it] of this.items) {
      if (i < from || i > to) { this._dispose(it); this.items.delete(i); }
    }
    for (let i = from; i <= to; i++) {
      const g = trail.gates[i];
      let it = this.items.get(i);
      if (!it) { it = this._create(g, world); this.items.set(i, it); }
      const state = g.state === 'pending' ? (i === trail.active ? 'active' : 'pending') : g.state;
      if (state !== it.state) {
        if (it.state && (state === 'hit' || state === 'miss')) it.pulse = 1;
        it.state = state;
        it.postMat.color.set(COLORS[state].post);
        it.bannerMat.color.set(COLORS[state].banner);
      }
      // a little self-illumination keeps banners readable when they face away from the sun
      const glow = state === 'active' ? 0.45 + 0.2 * Math.sin(time * 5) : 0.3;
      it.bannerMat.emissive.copy(it.bannerMat.color).multiplyScalar(glow);
      if (it.pulse > 0) {
        it.pulse = Math.max(0, it.pulse - dt * 1.5);
        const s = 1 + Math.sin(it.pulse * Math.PI) * 0.25;
        it.banner.scale.y = s;
      }
      // dim upcoming gates the further they are down the trail
      const far = i - trail.active;
      it.group.visible = far <= 6 || state !== 'pending';
    }
    const g = trail.activeGate;
    if (g) {
      this.beacon.visible = true;
      this.beacon.position.set(g.x, g.h + 40, g.z);
      this.beaconMat.opacity = 0.42 + 0.12 * Math.sin(time * 3);
    }
  }
}
