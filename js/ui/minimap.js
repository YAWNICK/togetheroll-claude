// Heading-up circular minimap: terrain (lakes, sand, forests), the gate trail and you.
// The terrain image is rendered progressively (a few rows per frame) to avoid hitches.

import { WATER_LEVEL } from '../world/terrain.js';

const RANGE = 170; // metres from center to edge
const IMG = 112; // terrain image resolution
const EXTENT = RANGE * 2 * 1.5; // world metres covered by the terrain image
const ROWS_PER_FRAME = 14;

export class Minimap {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.front = document.createElement('canvas');
    this.front.width = this.front.height = IMG;
    this.back = document.createElement('canvas');
    this.back.width = this.back.height = IMG;
    this.backData = this.back.getContext('2d').createImageData(IMG, IMG);
    this.frontCenter = null;
    this.job = null;
    this.world = null;
    this.resize();
  }

  resize() {
    const css = this.canvas.clientWidth || 180;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.canvas.width = Math.round(css * dpr);
    this.canvas.height = Math.round(css * dpr);
    this.px = this.canvas.width;
  }

  reset(world) {
    this.world = world;
    this.frontCenter = null;
    this.job = null;
  }

  _work(x, z) {
    const w = this.world;
    if (!w) return;
    if (!this.job) {
      const need = !this.frontCenter || Math.hypot(x - this.frontCenter.x, z - this.frontCenter.z) > RANGE * 0.2;
      if (!need) return;
      this.job = { cx: x, cz: z, row: 0 };
    }
    const job = this.job;
    const d = this.backData.data;
    const step = EXTENT / IMG;
    const end = Math.min(IMG, job.row + (this.frontCenter ? ROWS_PER_FRAME : IMG));
    for (let v = job.row; v < end; v++) {
      const wz = job.cz + (v + 0.5) * step - EXTENT / 2;
      for (let u = 0; u < IMG; u++) {
        const wx = job.cx + (u + 0.5) * step - EXTENT / 2;
        const h = w.heightAt(wx, wz);
        let r; let g; let b;
        if (h < WATER_LEVEL - 0.15) { r = 58; g = 150; b = 205; }
        else if (h < 0.8) { r = 226; g = 208; b = 150; }
        else {
          const f = w.forestAt(wx, wz);
          const shade = Math.max(0, Math.min(1, (h - 1) / 16));
          r = 130 - f * 70 + shade * 30; g = 180 - f * 55 + shade * 10; b = 80 - f * 25;
        }
        const k = (v * IMG + u) * 4;
        d[k] = r; d[k + 1] = g; d[k + 2] = b; d[k + 3] = 255;
      }
    }
    job.row = end;
    if (job.row >= IMG) {
      this.back.getContext('2d').putImageData(this.backData, 0, 0);
      [this.front, this.back] = [this.back, this.front];
      this.backData = this.back.getContext('2d').createImageData(IMG, IMG);
      this.frontCenter = { x: job.cx, z: job.cz };
      this.job = null;
    }
  }

  draw(state, trail, t) {
    this._work(state.x, state.z);
    const ctx = this.ctx;
    const S = this.px;
    const C = S / 2;
    const k = (S / 2) / RANGE;
    const th = state.heading;
    const cos = Math.cos(th);
    const sin = Math.sin(th);
    // world offset -> screen
    const toScreen = (wx, wz) => {
      const dx = wx - state.x;
      const dz = wz - state.z;
      return [C + k * (-cos * dx + sin * dz), C + k * (-sin * dx - cos * dz)];
    };

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, S, S);
    ctx.save();
    ctx.beginPath();
    ctx.arc(C, C, C - 1, 0, Math.PI * 2);
    ctx.clip();
    ctx.fillStyle = '#6f9a4a';
    ctx.fillRect(0, 0, S, S);

    if (this.frontCenter) {
      ctx.save();
      ctx.setTransform(-k * cos, -k * sin, k * sin, -k * cos, C, C);
      ctx.imageSmoothingEnabled = true;
      const ox = this.frontCenter.x - state.x - EXTENT / 2;
      const oz = this.frontCenter.z - state.z - EXTENT / 2;
      ctx.drawImage(this.front, ox, oz, EXTENT, EXTENT);
      ctx.restore();
    }

    // trail line through the next gates
    if (trail) {
      const a = trail.active;
      ctx.setLineDash([S * 0.025, S * 0.02]);
      ctx.lineWidth = S * 0.012;
      ctx.strokeStyle = 'rgba(255,255,255,0.75)';
      ctx.beginPath();
      ctx.moveTo(C, C);
      for (let i = a; i < Math.min(trail.gates.length, a + 5); i++) {
        const [sx, sy] = toScreen(trail.gates[i].x, trail.gates[i].z);
        ctx.lineTo(sx, sy);
      }
      ctx.stroke();
      ctx.setLineDash([]);

      for (let i = Math.max(0, a - 3); i < Math.min(trail.gates.length, a + 5); i++) {
        const g = trail.gates[i];
        const [sx, sy] = toScreen(g.x, g.z);
        const half = (g.width / 2) * k + S * 0.012;
        const gh = g.heading - th; // gate orientation relative to map-up
        const lx = -Math.cos(gh); // gate's lateral axis, mapped to screen
        const ly = Math.sin(gh);
        let color = i === a ? '#ffd23f' : '#ffffff';
        if (g.state === 'hit') color = '#3ddc84';
        if (g.state === 'miss') color = '#ff5d5d';
        ctx.strokeStyle = color;
        ctx.lineWidth = i === a ? S * 0.03 : S * 0.02;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(sx - lx * half, sy - ly * half);
        ctx.lineTo(sx + lx * half, sy + ly * half);
        ctx.stroke();
        if (i === a) {
          const r = S * (0.05 + 0.015 * Math.sin(t * 5));
          ctx.lineWidth = S * 0.01;
          ctx.beginPath();
          ctx.arc(sx, sy, r, 0, Math.PI * 2);
          ctx.stroke();
        }
      }
    }

    // rider
    ctx.fillStyle = '#ff6b35';
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = S * 0.012;
    ctx.beginPath();
    ctx.moveTo(C, C - S * 0.05);
    ctx.lineTo(C + S * 0.032, C + S * 0.035);
    ctx.lineTo(C, C + S * 0.018);
    ctx.lineTo(C - S * 0.032, C + S * 0.035);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();

    // edge arrow when the active gate is off the map
    const g = trail?.activeGate;
    if (g) {
      const [sx, sy] = toScreen(g.x, g.z);
      const dx = sx - C;
      const dy = sy - C;
      const dist = Math.hypot(dx, dy);
      if (dist > C * 0.9) {
        const ux = dx / dist;
        const uy = dy / dist;
        const ex = C + ux * C * 0.86;
        const ey = C + uy * C * 0.86;
        ctx.fillStyle = '#ffd23f';
        ctx.beginPath();
        ctx.moveTo(ex + ux * S * 0.05, ey + uy * S * 0.05);
        ctx.lineTo(ex - uy * S * 0.035, ey + ux * S * 0.035);
        ctx.lineTo(ex + uy * S * 0.035, ey - ux * S * 0.035);
        ctx.closePath();
        ctx.fill();
      }
    }
    ctx.strokeStyle = 'rgba(255,255,255,0.35)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(C, C, C - 1, 0, Math.PI * 2);
    ctx.stroke();
  }
}
