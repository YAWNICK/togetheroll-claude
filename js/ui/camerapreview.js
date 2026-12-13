// Draws the tracked eye line over the camera picture, plus a dashed line showing "straight".
// The canvas sits exactly over the <video> and both are mirrored with CSS, so drawing happens
// in raw (unmirrored) image coordinates.
import { EYE_LEFT, EYE_RIGHT } from '../game/headsteering.js';

const COLORS = {
  active: '#ffd23f',
  calibrating: '#4f9fe6',
  away: '#ffb547',
  lost: '#ff5d5d',
  off: '#9fb0bf',
  waiting: '#9fb0bf',
};

/**
 * @param canvas       overlay canvas
 * @param landmarks    face landmarks of the latest frame, or null
 * @param neutralRoll  calibrated straight roll in degrees, or null if not calibrated yet
 * @param status       head steering status (picks the color)
 */
export function drawFaceOverlay(canvas, landmarks, neutralRoll, status = 'active') {
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  if (!landmarks) return;

  const r = landmarks[EYE_RIGHT];
  const l = landmarks[EYE_LEFT];
  const rx = r.x * w; const ry = r.y * h;
  const lx = l.x * w; const ly = l.y * h;
  const mx = (rx + lx) / 2; const my = (ry + ly) / 2;
  const half = Math.hypot(lx - rx, ly - ry) * 0.9;

  if (neutralRoll != null) {
    const a = (neutralRoll * Math.PI) / 180;
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.7)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(mx - Math.cos(a) * half, my - Math.sin(a) * half);
    ctx.lineTo(mx + Math.cos(a) * half, my + Math.sin(a) * half);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  const color = COLORS[status] ?? COLORS.active;
  const ext = 0.4;
  ctx.strokeStyle = color;
  ctx.lineWidth = 3;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(rx - (lx - rx) * ext, ry - (ly - ry) * ext);
  ctx.lineTo(lx + (lx - rx) * ext, ly + (ly - ry) * ext);
  ctx.stroke();
  ctx.fillStyle = color;
  for (const [x, y] of [[rx, ry], [lx, ly]]) {
    ctx.beginPath();
    ctx.arc(x, y, 3.5, 0, Math.PI * 2);
    ctx.fill();
  }
}
