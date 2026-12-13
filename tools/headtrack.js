// Head tracking test page: camera + live plot of the head-tilt steering pipeline, for tuning
// deadzone / full-turn / smoothing on the actual bike. Uses the same modules as the game and
// saves the head settings to the same place, so tuned values carry over.
import { FaceTracker, cameraSupport } from '../js/input/facetracker.js';
import { HeadSteering, tiltToSteer } from '../js/game/headsteering.js';
import { drawFaceOverlay } from '../js/ui/camerapreview.js';
import { loadSettings, saveSettings } from '../js/config.js';

const $ = (id) => document.getElementById(id);
const settings = loadSettings();
const hs = settings.head;
const head = new HeadSteering();
const tracker = new FaceTracker($('video'));

const WINDOW = 10; // s shown in the plot
const samples = []; // { t, raw, tilt, face }
let lastLandmarks = null;
let faceFrames = 0;
let allFrames = 0;
let recording = null;

// ------------------------------------------------------------------ controls

const ranges = [
  ['s-dead', 'o-dead', 'deadzone', (v) => `±${v}°`],
  ['s-full', 'o-full', 'fullTurn', (v) => `${v}°`],
  ['s-smooth', 'o-smooth', 'smoothing', (v) => (v < 0.03 ? 'off' : `${Math.round(v * 100)} %`)],
];
for (const [id, out, key, fmt] of ranges) {
  const input = $(id);
  input.value = hs[key];
  $(out).textContent = fmt(hs[key]);
  input.addEventListener('input', () => {
    hs[key] = Number(input.value);
    $(out).textContent = fmt(hs[key]);
    saveSettings(settings);
  });
}
$('s-invert').checked = hs.invert;
$('s-invert').addEventListener('change', () => { hs.invert = $('s-invert').checked; saveSettings(settings); });

const support = cameraSupport();
if (!support.ok) {
  $('status').textContent = support.reason;
  $('status').classList.add('warn');
  $('start').disabled = true;
}

$('start').addEventListener('click', async () => {
  if (tracker.state === 'running' || tracker.state === 'starting') {
    tracker.stop();
    return;
  }
  try {
    await tracker.start();
  } catch { /* the 'state' event already carries the message */ }
});

$('calibrate').addEventListener('click', () => head.calibrate(performance.now() / 1000));
window.addEventListener('keydown', (e) => {
  if (e.code === 'KeyR' && tracker.running) head.calibrate(performance.now() / 1000);
});

$('record').addEventListener('click', () => {
  if (!recording) {
    recording = [];
    $('record').textContent = 'Stop & download CSV';
    return;
  }
  const rows = ['t,face,raw_roll,yaw,tilt,steer_target,model_ms', ...recording.map((r) => r.join(','))];
  recording = null;
  $('record').textContent = 'Record';
  const blob = new Blob([rows.join('\n')], { type: 'text/csv' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `headtrack-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});

tracker.on('state', ({ state, message }) => {
  const running = state === 'running';
  $('start').textContent = running || state === 'starting' ? 'Stop camera' : 'Start camera';
  $('calibrate').disabled = !running;
  $('record').disabled = !running;
  $('status').textContent = message || (state === 'off' ? 'Camera off.' : state);
  $('status').classList.toggle('warn', state === 'error');
  if (running) {
    const v = $('video');
    $('cam').style.aspectRatio = `${v.videoWidth} / ${v.videoHeight}`;
    const s = tracker.stream?.getVideoTracks()[0]?.getSettings?.() ?? {};
    $('st-cam').textContent = `${v.videoWidth}×${v.videoHeight} @ ${s.frameRate ? Math.round(s.frameRate) : '?'} fps`;
  }
  if (state !== 'running') head.reset();
});

tracker.on('pose', ({ t, pose, landmarks, ms }) => {
  const ev = head.pushPose(t, pose, hs);
  if (ev === 'calibrated') $('status').textContent = `Calibrated: straight = ${head.neutralRoll.toFixed(1)}° on camera`;
  lastLandmarks = landmarks;
  allFrames++;
  if (pose) faceFrames++;
  samples.push({ t, raw: pose ? head.rawTilt : null, tilt: pose ? head.tilt : null });
  while (samples.length && samples[0].t < t - WINDOW) samples.shift();
  if (recording) {
    recording.push([
      t.toFixed(3), pose ? 1 : 0,
      pose ? pose.roll.toFixed(2) : '', pose ? pose.yaw.toFixed(2) : '',
      pose && head.calibrated ? head.tilt.toFixed(2) : '',
      head.calibrated && pose ? tiltToSteer(head.tilt, hs).toFixed(3) : '',
      ms.toFixed(1),
    ]);
  }
});

// ------------------------------------------------------------------ display loop

let lastT = performance.now() / 1000;
let statTimer = 0;

function frame(nowMs) {
  const t = nowMs / 1000;
  const dt = Math.min(0.1, t - lastT);
  lastT = t;
  head.update(dt, t, hs, true);

  drawFaceOverlay($('overlay'), tracker.running ? lastLandmarks : null, head.calibrated ? head.neutralRoll : null, head.status);
  plot(t);

  statTimer -= dt;
  if (statTimer <= 0 && tracker.running) {
    statTimer = 0.25;
    $('tilt').textContent = head.tilt == null || !head.calibrated ? '–' : head.tilt.toFixed(1);
    $('steer').textContent = head.status === 'active' ? `${Math.round(head.steer * 100)} %` : head.status;
    $('st-rate').textContent = tracker.rateHz ? `${tracker.rateHz.toFixed(1)} Hz · ${tracker.delegate}` : '…';
    $('st-ms').textContent = `${tracker.inferenceMs.toFixed(1)} ms`;
    $('st-face').textContent = allFrames ? `${Math.round((faceFrames / allFrames) * 100)} %` : '–';
    $('st-yaw').textContent = head.yaw == null ? '–' : `${Math.round(head.yaw - head.neutralYaw) || 0}° from straight`;
    $('st-wobble').textContent = wobble(t);
  }
  requestAnimationFrame(frame);
}

/** Spread of the raw tilt over the last 3 s: ± half the peak-to-peak, and the standard deviation. */
function wobble(t) {
  const v = samples.filter((s) => s.t > t - 3 && s.raw != null).map((s) => s.raw);
  if (v.length < 10) return '–';
  const mean = v.reduce((a, b) => a + b, 0) / v.length;
  const sd = Math.sqrt(v.reduce((a, b) => a + (b - mean) ** 2, 0) / v.length);
  const p2p = Math.max(...v) - Math.min(...v);
  return `±${(p2p / 2).toFixed(1)}° (sd ${sd.toFixed(1)}°)`;
}

function plot(t) {
  const c = $('plot');
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = c.clientWidth;
  const h = c.clientHeight;
  if (c.width !== Math.round(w * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); }
  const ctx = c.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const range = Math.max(10, hs.fullTurn * 1.4);
  const y = (deg) => h / 2 - (deg / range) * (h / 2);
  const x = (st) => w - ((t - st) / WINDOW) * w;

  ctx.fillStyle = 'rgba(61, 220, 132, 0.18)';
  ctx.fillRect(0, y(hs.deadzone), w, y(-hs.deadzone) - y(hs.deadzone));
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.12)';
  ctx.lineWidth = 1;
  ctx.font = '11px system-ui, sans-serif';
  ctx.fillStyle = 'rgba(255, 255, 255, 0.5)';
  for (const deg of [-hs.fullTurn, 0, hs.fullTurn]) {
    ctx.beginPath(); ctx.moveTo(0, y(deg)); ctx.lineTo(w, y(deg)); ctx.stroke();
    ctx.fillText(`${deg > 0 ? '+' : ''}${deg}°${deg > 0 ? ' left' : deg < 0 ? ' right' : ''}`, 6, y(deg) - 4);
  }

  const line = (key, color, width, map = (v) => v) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    let pen = false;
    for (const s of samples) {
      if (s[key] == null || !head.calibrated) { pen = false; continue; }
      const px = x(s.t);
      const py = y(map(s[key]));
      if (pen) ctx.lineTo(px, py); else ctx.moveTo(px, py);
      pen = true;
    }
    ctx.stroke();
  };
  line('raw', 'rgba(255, 255, 255, 0.45)', 1.5);
  line('tilt', '#ff8a3d', 2.5);
  line('tilt', '#3ddc84', 2, (v) => tiltToSteer(v, hs) * hs.fullTurn * (hs.invert ? -1 : 1));
}

requestAnimationFrame(frame);
window.headtrack = { tracker, head, settings, samples };
