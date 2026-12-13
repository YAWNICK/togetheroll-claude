// Renderer, camera, lights, sky dome, water and clouds.
import * as THREE from 'three';
import { WATER_LEVEL, CHUNK_SIZE } from '../world/terrain.js';

export const SKY_TOP = new THREE.Color('#4f9fe6');
export const SKY_HORIZON = new THREE.Color('#d4ecf7');
const SUN_DIR = new THREE.Vector3(-0.45, 0.8, 0.4).normalize();

export const QUALITY = {
  high: { radius: 6.5, shadows: true, pixelRatio: 2, antialias: true },
  low: { radius: 4.5, shadows: false, pixelRatio: 1, antialias: false },
};

export class SceneRig {
  constructor(canvas, quality = 'high') {
    this.canvas = canvas;
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(62, 1, 0.1, 2500);
    this._createRenderer(quality);

    this.scene.fog = new THREE.Fog(SKY_HORIZON.clone(), 120, 350);

    this.hemi = new THREE.HemisphereLight(0xdcefff, 0x6b7d3f, 1.6);
    this.scene.add(this.hemi);

    this.sun = new THREE.DirectionalLight(0xfff0d8, 2.4);
    this.sun.shadow.mapSize.set(2048, 2048);
    const sc = this.sun.shadow.camera;
    sc.left = -45; sc.right = 45; sc.top = 45; sc.bottom = -45; sc.near = 1; sc.far = 260;
    this.sun.shadow.bias = -0.0008;
    this.sun.shadow.normalBias = 0.04;
    this.scene.add(this.sun);
    this.scene.add(this.sun.target);

    this.sky = this._createSky();
    this.scene.add(this.sky);

    this.water = this._createWater();
    this.scene.add(this.water);

    this.clouds = this._createClouds();
    this.scene.add(this.clouds);

    this.setQuality(quality);
    this.resize();
    window.addEventListener('resize', () => this.resize());
  }

  _createRenderer(quality) {
    const q = QUALITY[quality] || QUALITY.high;
    this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: q.antialias, powerPreference: 'high-performance' });
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.setClearColor(SKY_HORIZON);
    this._antialias = q.antialias;
  }

  setQuality(quality) {
    const q = QUALITY[quality] || QUALITY.high;
    this.quality = quality;
    this.radius = q.radius;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, q.pixelRatio));
    this.renderer.shadowMap.enabled = q.shadows;
    this.sun.castShadow = q.shadows;
    this.scene.traverse((o) => { if (o.material) o.material.needsUpdate = true; });
    const far = (q.radius - 0.6) * CHUNK_SIZE;
    this.scene.fog.far = far;
    this.scene.fog.near = far * 0.35;
    this.resize();
  }

  resize() {
    const w = this.canvas.clientWidth || window.innerWidth;
    const h = this.canvas.clientHeight || window.innerHeight;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / Math.max(1, h);
    this.camera.updateProjectionMatrix();
  }

  _createSky() {
    const geo = new THREE.SphereGeometry(1800, 24, 12);
    const pos = geo.getAttribute('position');
    const colors = new Float32Array(pos.count * 3);
    const c = new THREE.Color();
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i) / 1800;
      const t = Math.pow(Math.max(0, y), 0.6);
      c.copy(SKY_HORIZON).lerp(SKY_TOP, t);
      colors[i * 3] = c.r; colors[i * 3 + 1] = c.g; colors[i * 3 + 2] = c.b;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    const mat = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide, depthWrite: false, fog: false });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.renderOrder = -10;
    mesh.frustumCulled = false;
    return mesh;
  }

  _createWater() {
    const size = 2000;
    const geo = new THREE.PlaneGeometry(size, size, 1, 1);
    geo.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshPhongMaterial({
      color: 0x3796cf, specular: 0x9fd2ff, shininess: 70, transparent: true, opacity: 0.82, flatShading: true,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.y = WATER_LEVEL;
    mesh.receiveShadow = false;
    return mesh;
  }

  _createClouds() {
    const group = new THREE.Group();
    const mat = new THREE.MeshLambertMaterial({ color: 0xffffff, emissive: 0x9fb6c8, emissiveIntensity: 0.35, flatShading: true });
    const geo = new THREE.IcosahedronGeometry(1, 0);
    let seed = 1234567;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < 16; i++) {
      const cloud = new THREE.Group();
      const puffs = 3 + Math.floor(rnd() * 3);
      for (let k = 0; k < puffs; k++) {
        const m = new THREE.Mesh(geo, mat);
        const s = 10 + rnd() * 14;
        m.scale.set(s * 1.4, s * 0.55, s);
        m.position.set((k - puffs / 2) * 14 + rnd() * 6, rnd() * 5, rnd() * 10 - 5);
        cloud.add(m);
      }
      const a = rnd() * Math.PI * 2;
      const r = 150 + rnd() * 500;
      cloud.position.set(Math.cos(a) * r, 120 + rnd() * 60, Math.sin(a) * r);
      cloud.rotation.y = rnd() * Math.PI;
      group.add(cloud);
    }
    return group;
  }

  /** Keep sky, water, sun shadow box and clouds around the rider. */
  follow(x, z, dt) {
    this.sky.position.set(x, 0, z);
    const snap = CHUNK_SIZE;
    this.water.position.set(Math.round(x / snap) * snap, WATER_LEVEL, Math.round(z / snap) * snap);
    this.sun.target.position.set(x, 0, z);
    this.sun.position.set(x + SUN_DIR.x * 150, SUN_DIR.y * 150, z + SUN_DIR.z * 150);
    // clouds drift with the wind and wrap around the rider
    for (const c of this.clouds.children) {
      c.position.x += 2.5 * dt;
      const dx = c.position.x - x;
      const dz = c.position.z - z;
      if (dx > 650) c.position.x -= 1300;
      if (dx < -650) c.position.x += 1300;
      if (dz > 650) c.position.z -= 1300;
      if (dz < -650) c.position.z += 1300;
    }
  }

  render() { this.renderer.render(this.scene, this.camera); }
}
