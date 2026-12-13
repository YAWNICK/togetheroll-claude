// togetheroll — entry point: wires trainer → telemetry → steering/physics → world → render/HUD.
import { SceneRig, QUALITY } from './render/scene.js';
import { ChunkManager } from './render/chunks.js';
import { RiderModel } from './render/rider.js';
import { GateRenderer } from './render/gates3d.js';
import { ChaseCamera } from './render/camera.js';
import { World, WATER_LEVEL } from './world/terrain.js';
import { GateTrail, angleDiff } from './world/gates.js';
import { randomSeedName } from './world/noise.js';
import { CadenceSteering } from './game/steering.js';
import { stepSpeed, SURFACES, RIDER } from './game/physics.js';
import { Telemetry } from './game/telemetry.js';
import { BluetoothTrainer, bluetoothSupport } from './trainer/bluetooth.js';
import { SimulatorTrainer } from './trainer/simulator.js';
import { loadSettings, saveSettings } from './config.js';
import { Hud } from './ui/hud.js';
import { Minimap } from './ui/minimap.js';
import { bindSettings } from './ui/settings.js';

const MAX_CURVATURE = 1 / 9; // full steering lock = 9 m turning radius
const MAX_YAW_RATE = 1.3; // rad/s
const RIDER_RADIUS = 0.45; // m, for collisions
const TARGET_MIN = 25;
const TARGET_MAX = 1000;

const $ = (id) => document.getElementById(id);

// ------------------------------------------------------------------ setup

const settings = loadSettings();
const params = new URLSearchParams(location.search);
if (params.get('seed')) settings.seed = params.get('seed').slice(0, 64);
if (!settings.seed) settings.seed = randomSeedName();
if (params.get('quality') && QUALITY[params.get('quality')]) settings.quality = params.get('quality');

let rig;
try {
  rig = new SceneRig($('scene'), settings.quality);
} catch (err) {
  $('fatal').hidden = false;
  throw err;
}

const chunks = new ChunkManager(rig.scene);
const rider = new RiderModel();
rig.scene.add(rider.root);
const gates3d = new GateRenderer(rig.scene);
const cam = new ChaseCamera(rig.camera);
cam.setMode(settings.camera);
const telemetry = new Telemetry();
const steering = new CadenceSteering();
const hud = new Hud();
const minimap = new Minimap($('minimap'));

applyQuality(settings.quality);

const state = {
  phase: 'start', // 'start' | 'riding'
  paused: false,
  world: null,
  trail: null,
  x: 0, y: 0, z: 0,
  heading: 0,
  speed: 0,
  yawRate: 0,
  grade: 0,
  pitch: 0,
  lean: 0,
  surface: 'grass',
  distance: 0,
  time: 0,
  energy: 0,
  bumpCooldown: 0,
  waterCooldown: 0,
  orbit: 0,
};

let trainer = null;
let pendingTrainer = null;
let lastRaw = null;
let statusMessage = '';

// ------------------------------------------------------------------ world / ride

function newWorld() {
  state.world = new World(settings.seed);
  state.trail = new GateTrail(state.world, settings.difficulty);
  chunks.setWorld(state.world, state.trail);
  gates3d.clear();
  minimap.reset(state.world);
  resetRide();
  chunks.update(state.x, state.z, 250); // build the surroundings before the first frame
  try { history.replaceState(null, '', `?seed=${encodeURIComponent(settings.seed)}`); } catch { /* ignore */ }
  $('start-seed').value = settings.seed;
}

function resetRide() {
  Object.assign(state, {
    x: 0, z: 0, heading: 0, speed: 0, yawRate: 0, grade: 0, pitch: 0, lean: 0,
    distance: 0, time: 0, energy: 0, bumpCooldown: 0, waterCooldown: 0,
  });
  state.y = state.world.meshHeightAt(0, 0);
  steering.reset();
  cam.initialized = false;
}

function startRiding() {
  if (!state.world || state.world.seedName !== settings.seed || state.trail.difficulty !== settings.difficulty) newWorld();
  else resetRide();
  state.phase = 'riding';
  state.paused = false;
  $('start').hidden = true;
  hud.show();
  hud.setSimVisible(trainer?.kind === 'sim');
  hud.setSteeringEnabled(settings.steering.enabled);
  hud.setInvert(settings.steering.invert);
  hud.setTarget(settings.targetPower);
  minimap.resize();
}

// ------------------------------------------------------------------ trainer

function routeStatus(t, s) {
  if (t !== trainer && t !== pendingTrainer) return;
  statusMessage = s.message || '';
  hud.setConnection(s, t === trainer ? telemetry.rateHz : null);
  $('btn-sim').hidden = trainer?.kind === 'sim';
  if (t === trainer && s.state === 'connected' && t.kind === 'bluetooth') hud.toast(`Connected: ${s.message}`, 'good');
  if (t === trainer && s.state === 'reconnecting') hud.toast('Trainer connection lost — reconnecting…', 'warn', 3000);
}

function attachTrainer(t) {
  const old = trainer;
  trainer = t; // switch first, so the old trainer's "disconnected" status is ignored
  if (old && old !== t) old.disconnect();
  telemetry.reset();
  t.on('data', (d) => {
    if (t !== trainer) return;
    if (telemetry.ingest(d, d.t)) {
      steering.pushSample(d.cadence);
      lastRaw = d.cadence;
    }
  });
  t.on('target', ({ watts }) => { if (t === trainer) $('erg-ack').textContent = `trainer holding ${watts} W`; });
  t.setTargetPower(settings.targetPower);
  hud.setSimVisible(t.kind === 'sim');
  $('btn-sim').hidden = t.kind === 'sim';
  if (t.kind === 'sim') hud.setSimCadence(t.cadenceCommand);
  hud.setConnection({ state: t.state, message: t.kind === 'sim' ? 'Simulator · keyboard legs' : statusMessage, protocol: t.protocol }, null);
}

async function connectBluetooth() {
  const support = bluetoothSupport();
  if (!support.ok) throw new Error(support.reason);
  const t = new BluetoothTrainer({ protocol: settings.protocol });
  t.on('status', (s) => routeStatus(t, s));
  t.on('log', (m) => { if (t === trainer && /lost|failed|refused/.test(m)) hud.toast(m, 'warn', 3000); });
  pendingTrainer = t;
  try {
    await t.connect();
    attachTrainer(t);
    routeStatus(t, { state: t.state, message: `${t.name} · ${t.protocol}`, protocol: t.protocol });
  } finally {
    pendingTrainer = null;
  }
  return t;
}

async function useSimulator() {
  const t = new SimulatorTrainer({ interval: settings.simInterval });
  t.on('status', (s) => routeStatus(t, s));
  attachTrainer(t);
  await t.connect();
  hud.setConnection({ state: 'connected', message: 'Simulator · keyboard legs', protocol: 'Simulator' }, null);
}

function bluetoothErrorText(err) {
  if (err?.name === 'NotFoundError') return 'No trainer selected. Wake the trainer up (pedal a few strokes), then try again.';
  if (err?.name === 'SecurityError') return 'Bluetooth was blocked by the browser. Check site permissions.';
  if (err?.name === 'NotSupportedError') return 'Bluetooth is not supported or is turned off on this device.';
  return err?.message || String(err);
}

function setTarget(w) {
  settings.targetPower = Math.max(TARGET_MIN, Math.min(TARGET_MAX, Math.round(w)));
  trainer?.setTargetPower(settings.targetPower);
  hud.setTarget(settings.targetPower);
  saveSettings(settings);
}

function setSteering(on) {
  settings.steering.enabled = on;
  hud.setSteeringEnabled(on);
  saveSettings(settings);
}

function setSimCadence(rpm) {
  if (trainer?.kind !== 'sim') return;
  trainer.setCadence(rpm);
  hud.setSimCadence(trainer.cadenceCommand);
}

function applyQuality(q) {
  rig.setQuality(q);
  chunks.radius = rig.radius;
  chunks.setShadows(QUALITY[q]?.shadows ?? true);
}

function setPaused(p) {
  if (state.phase !== 'riding') return;
  state.paused = p;
  $('paused').hidden = !p;
  $('btn-pause').textContent = p ? 'Resume' : 'Pause';
}

// ------------------------------------------------------------------ simulation

function simulate(dt, t) {
  const { world, trail } = state;
  const s = settings.steering;

  const steer = steering.update(dt, s, telemetry.cadenceStale(t));
  const power = telemetry.updatePower(dt, t);

  // slope along the direction of travel
  const fx = Math.sin(state.heading);
  const fz = Math.cos(state.heading);
  const rawGrade = (world.meshHeightAt(state.x + fx * 2, state.z + fz * 2) -
                    world.meshHeightAt(state.x - fx * 2, state.z - fz * 2)) / 4;
  state.grade += (rawGrade - state.grade) * (1 - Math.exp(-dt * 4));
  const ground = world.meshHeightAt(state.x, state.z);
  const surface = world.surfaceAt(state.x, state.z, ground);
  if (surface === 'water' && state.surface !== 'water' && state.waterCooldown <= 0) {
    hud.toast('Splash! Water is slow — ride around lakes', 'warn');
    state.waterCooldown = 8;
  }
  state.surface = surface;
  const grade = surface === 'water' ? 0 : state.grade * settings.hillEffect;

  state.speed = stepSpeed(state.speed, power, dt, grade, SURFACES[surface].crr, { ...RIDER, mass: settings.mass });

  // cadence steering → turning radius (no turning on the spot)
  const yawRate = Math.max(-MAX_YAW_RATE, Math.min(MAX_YAW_RATE, state.speed * steer * MAX_CURVATURE));
  state.yawRate = yawRate;
  state.heading += yawRate * dt;

  const prev = { x: state.x, z: state.z };
  state.x += Math.sin(state.heading) * state.speed * dt;
  state.z += Math.cos(state.heading) * state.speed * dt;
  collide(dt, prev);

  const moved = Math.hypot(state.x - prev.x, state.z - prev.z);
  for (const ev of trail.update(prev, state)) {
    if (ev.type === 'hit') hud.toast(`Gate ${ev.gate.i + 1} ✓${ev.streak >= 3 ? ` · streak ${ev.streak}` : ''}`, 'good');
    else hud.toast(`Missed gate ${ev.gate.i + 1}`, 'bad');
  }

  state.distance += moved;
  state.time += dt;
  state.energy += power * dt;
  state.bumpCooldown -= dt;
  state.waterCooldown -= dt;

  state.y = Math.max(world.meshHeightAt(state.x, state.z), WATER_LEVEL - 0.35);
  const leanTarget = Math.max(-0.6, Math.min(0.6, Math.atan((state.speed * yawRate) / 9.81)));
  state.lean += (leanTarget - state.lean) * (1 - Math.exp(-dt * 6));
  state.pitch += (Math.atan(rawGrade) - state.pitch) * (1 - Math.exp(-dt * 6));
}

function collide(dt, prev) {
  const { world, trail } = state;
  const obstacles = world.obstaclesNear(state.x, state.z, 4, (o) => !trail.clearsObject(o.x, o.z));
  let hit = null;
  for (const o of obstacles) {
    const dx = state.x - o.x;
    const dz = state.z - o.z;
    const d = Math.hypot(dx, dz);
    const min = o.radius + RIDER_RADIUS;
    if (d >= min) continue;
    const nx = d > 1e-6 ? dx / d : -Math.sin(state.heading);
    const nz = d > 1e-6 ? dz / d : -Math.cos(state.heading);
    state.x = o.x + nx * min;
    state.z = o.z + nz * min;
    const impact = -(Math.sin(state.heading) * nx + Math.cos(state.heading) * nz); // 1 = head-on
    if (!hit || impact > hit.impact) hit = { o, impact };
  }
  if (!hit) return;
  // you only keep the speed you actually made along the obstacle
  const actual = Math.hypot(state.x - prev.x, state.z - prev.z) / Math.max(dt, 1e-3);
  state.speed = Math.min(state.speed, actual);
  if (hit.impact > 0.35 && state.bumpCooldown <= 0) {
    state.speed *= 1 - 0.6 * hit.impact;
    state.bumpCooldown = 1.2;
    hud.toast(hit.o.type === 'rock' ? 'Bonk! That was a rock.' : 'Bonk! Trees don\'t move.', 'warn');
  }
}

// ------------------------------------------------------------------ frame loop

let lastT = performance.now() / 1000;
let hudTimer = 0;
let rateTimer = 0;

function frame(nowMs) {
  const t = nowMs / 1000;
  const dt = Math.min(0.1, Math.max(0, t - lastT));
  lastT = t;

  if (state.phase === 'riding' && !state.paused) simulate(dt, t);

  const riding = state.phase === 'riding';
  chunks.update(state.x, state.z, riding ? 4 : 8);
  gates3d.sync(state.trail, state.world, t, dt);
  const cadenceForLegs = riding ? (steering.smoothCadence ?? 0) * (telemetry.cadenceStale(t) ? 0 : 1) : 0;
  rider.update(state.paused ? 0 : dt, { cadence: cadenceForLegs, speed: state.speed, lean: state.lean, pitch: state.pitch });
  rider.root.position.set(state.x, state.y, state.z);
  rider.root.rotation.y = state.heading;

  if (riding) {
    cam.update(dt, state, state.world);
  } else {
    // slow orbit behind the start screen
    state.orbit += dt * 0.12;
    const a = state.heading + Math.PI + Math.sin(state.orbit) * 1.1;
    rig.camera.up.set(0, 1, 0);
    rig.camera.position.set(state.x + Math.sin(a) * 8, state.y + 2.6, state.z + Math.cos(a) * 8);
    rig.camera.lookAt(state.x, state.y + 1.1, state.z);
  }
  rig.follow(state.x, state.z, dt);
  rig.render();

  if (riding) {
    hud.updateSteer(steering, settings, telemetry.cadenceStale(t) ? null : lastRaw);
    minimap.draw(state, state.trail, t);
    hudTimer -= dt;
    if (hudTimer <= 0) {
      hudTimer = 0.1;
      hud.update({
        power: telemetry.smoothPower,
        cadence: telemetry.cadenceStale(t) ? null : steering.smoothCadence,
        speed: state.speed,
        grade: state.grade,
        surface: SURFACES[state.surface].label,
        distance: state.distance,
        time: state.time,
        avgPower: state.time > 0 ? state.energy / state.time : 0,
        steerStatus: steering.status,
        steerTarget: steering.steerTarget,
        trail: state.trail,
        x: state.x, z: state.z, heading: state.heading,
      });
    }
    rateTimer -= dt;
    if (rateTimer <= 0 && trainer?.connected) {
      rateTimer = 2;
      hud.setRate(trainer.kind === 'sim' ? 'Simulator · keyboard legs' : `${trainer.name} · ${trainer.protocol}`, telemetry.rateHz);
    }
  }
  requestAnimationFrame(frame);
}

// ------------------------------------------------------------------ DOM wiring

function blurAfter(fn) {
  return (e) => { e.currentTarget.blur?.(); fn(e); };
}

const support = bluetoothSupport();
if (!support.ok) {
  $('ble-note').textContent = support.reason;
  $('ble-note').classList.add('warn');
}

$('start-ble').addEventListener('click', blurAfter(async () => {
  $('ble-note').textContent = 'Choose your trainer in the browser dialog…';
  $('ble-note').classList.remove('warn');
  try {
    await connectBluetooth();
    $('ble-note').textContent = '';
    startRiding();
  } catch (err) {
    $('ble-note').textContent = bluetoothErrorText(err);
    $('ble-note').classList.add('warn');
  }
}));

$('start-sim').addEventListener('click', blurAfter(async () => {
  await useSimulator();
  startRiding();
  hud.toast('Simulator: W / S change cadence. 80 rpm = straight.', 'info', 4000);
}));

$('start-seed').value = settings.seed;
$('start-seed').addEventListener('change', () => {
  settings.seed = $('start-seed').value.trim() || randomSeedName();
  $('start-seed').value = settings.seed;
  saveSettings(settings);
  newWorld();
});
$('start-dice').addEventListener('click', blurAfter(() => {
  settings.seed = randomSeedName();
  saveSettings(settings);
  newWorld();
}));
$('start-difficulty').value = settings.difficulty;
$('start-difficulty').addEventListener('change', () => {
  settings.difficulty = $('start-difficulty').value;
  saveSettings(settings);
  newWorld();
});

$('btn-connect').addEventListener('click', blurAfter(async () => {
  if (trainer?.kind === 'bluetooth' && trainer.state !== 'disconnected') {
    await trainer.disconnect();
    return;
  }
  try {
    await connectBluetooth();
  } catch (err) {
    hud.toast(bluetoothErrorText(err), 'bad', 4500);
    if (trainer) hud.setConnection({ state: trainer.state, message: statusMessage, protocol: trainer.protocol }, null);
  }
}));
$('btn-sim').addEventListener('click', blurAfter(() => { useSimulator(); hud.toast('Switched to the simulator', 'info'); }));
$('btn-pause').addEventListener('click', blurAfter(() => setPaused(!state.paused)));
$('paused').addEventListener('click', () => setPaused(false));

$('btn-steer').addEventListener('click', blurAfter(() => setSteering(!settings.steering.enabled)));
$('erg-down').addEventListener('click', blurAfter((e) => setTarget(settings.targetPower - (e.shiftKey ? 25 : 5))));
$('erg-up').addEventListener('click', blurAfter((e) => setTarget(settings.targetPower + (e.shiftKey ? 25 : 5))));
$('erg-slider').addEventListener('input', () => setTarget(Number($('erg-slider').value)));
$('erg-slider').addEventListener('change', () => $('erg-slider').blur());
$('sim-down').addEventListener('click', blurAfter(() => setSimCadence((trainer?.cadenceCommand ?? 80) - 5)));
$('sim-up').addEventListener('click', blurAfter(() => setSimCadence((trainer?.cadenceCommand ?? 80) + 5)));
$('sim-slider').addEventListener('input', () => setSimCadence(Number($('sim-slider').value)));
$('sim-slider').addEventListener('change', () => $('sim-slider').blur());

const settingsUi = bindSettings(settings, {
  changed: () => hud.setInvert(settings.steering.invert),
  quality: (q) => applyQuality(q),
  camera: (m) => cam.setMode(m),
  simInterval: (v) => { if (trainer?.kind === 'sim') trainer.setInterval(v); },
  newRide: () => { newWorld(); closeSettings(); hud.toast(`New ride: ${settings.seed}`, 'info'); },
});

function openSettings() {
  settingsUi.refresh();
  $('settings').hidden = false;
}
function closeSettings() { $('settings').hidden = true; }
$('btn-settings').addEventListener('click', blurAfter(openSettings));
$('start-settings').addEventListener('click', blurAfter(openSettings));
$('settings-close').addEventListener('click', closeSettings);
$('settings').addEventListener('click', (e) => { if (e.target === $('settings')) closeSettings(); });

window.addEventListener('keydown', (e) => {
  const tag = e.target.tagName;
  const typing = tag === 'TEXTAREA' || tag === 'SELECT' || (tag === 'INPUT' && e.target.type !== 'range' && e.target.type !== 'checkbox');
  if (typing) return;
  if (!$('settings').hidden) {
    if (e.key === 'Escape') closeSettings();
    return;
  }
  if (state.phase !== 'riding') return;
  const onRange = tag === 'INPUT' && e.target.type === 'range';
  switch (e.code) {
    case 'Space': e.preventDefault(); setSteering(!settings.steering.enabled); break;
    case 'ArrowUp': if (!onRange) { e.preventDefault(); setTarget(settings.targetPower + (e.shiftKey ? 25 : 5)); } break;
    case 'ArrowDown': if (!onRange) { e.preventDefault(); setTarget(settings.targetPower - (e.shiftKey ? 25 : 5)); } break;
    case 'Equal': case 'NumpadAdd': setTarget(settings.targetPower + 5); break;
    case 'Minus': case 'NumpadSubtract': setTarget(settings.targetPower - 5); break;
    case 'KeyW': setSimCadence((trainer?.cadenceCommand ?? 80) + (e.shiftKey ? 1 : 5)); break;
    case 'KeyS': setSimCadence((trainer?.cadenceCommand ?? 80) - (e.shiftKey ? 1 : 5)); break;
    case 'KeyC': settings.camera = cam.cycle(); saveSettings(settings); hud.toast(`Camera: ${settings.camera}`, 'info', 900); break;
    case 'KeyP': setPaused(!state.paused); break;
    case 'Escape': if (state.paused) setPaused(false); break;
    default: break;
  }
});

window.addEventListener('resize', () => minimap.resize());

newWorld();
requestAnimationFrame(frame);

// Handy for debugging from the console (and for automated tests).
window.togetheroll = { state, settings, steering, telemetry, rig, get trainer() { return trainer; }, startRiding, useSimulator };
