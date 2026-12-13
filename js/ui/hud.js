// HUD: DOM updates for metrics, the steering bar, gate card, connection status and toasts.
import { FULL_LOCK_RPM } from '../game/steering.js';
import { angleDiff } from '../world/gates.js';

const $ = (id) => document.getElementById(id);

function fmtTime(s) {
  s = Math.floor(s);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

const STATUS_TEXT = {
  waiting: 'Waiting for cadence…',
  paused: 'Not pedaling — steering paused',
  arming: 'Spin up to the straight cadence to steer',
  off: 'Steering off — riding straight',
};

const HEAD_STATUS_TEXT = {
  waiting: 'Waiting for the camera…',
  calibrating: 'Calibrating — hold your head straight',
  lost: 'Face not found — riding straight',
  away: 'Looking away — riding straight',
  off: 'Steering off — riding straight',
};

const HEAD_HINT = {
  calibrating: 'Look at the screen and hold your head straight…',
  lost: 'Face not found: look at the screen to steer',
  away: 'Look back at the screen to steer',
};

const CAMERA_TEXT = {
  off: 'Camera off',
  starting: 'Starting camera…',
  running: 'Camera on',
};

export class Hud {
  constructor() {
    const ids = [
      'hud', 'conn-dot', 'conn-text', 'conn-detail', 'btn-connect', 'm-power', 'm-target-small', 'erg-value',
      'erg-slider', 'm-cadence', 'steer-status', 'needle', 'raw-tick', 'deadband', 'btn-steer', 'steer-label',
      'm-speed', 'm-grade', 'm-dist', 'm-time', 'm-avgpower', 'gate-num', 'gate-dist', 'gate-arrow',
      'gate-hits', 'gate-total', 'gate-streak', 'gate-best', 'toast', 'steer-hint', 'sim-panel', 'sim-cadence',
      'sim-slider', 'zone-left', 'zone-right', 'steer-title', 'cam-panel', 'cam-view', 'cam-video', 'cam-status',
    ];
    this.el = {};
    for (const id of ids) this.el[id] = $(id);
    this._toastTimer = null;
    this.mode = 'cadence';
  }

  show() { this.el.hud.hidden = false; }

  setConnection(s, rateHz) {
    const { state, message, protocol } = s;
    const dot = this.el['conn-dot'];
    dot.className = `dot ${state}`;
    const label = {
      connected: protocol === 'Simulator' ? 'Simulator' : 'Trainer connected',
      connecting: 'Connecting…',
      reconnecting: 'Reconnecting…',
      disconnected: 'Not connected',
    }[state] || state;
    this.el['conn-text'].textContent = label;
    const rate = rateHz ? ` · data ${rateHz.toFixed(1)} Hz` : '';
    this.el['conn-detail'].textContent = (message || '') + (state === 'connected' ? rate : '');
    this.el['btn-connect'].textContent = state === 'connected' && protocol !== 'Simulator' ? 'Disconnect' : 'Connect trainer';
  }

  setRate(message, rateHz) {
    if (rateHz) this.el['conn-detail'].textContent = `${message} · data ${rateHz.toFixed(1)} Hz`;
  }

  setTarget(w) {
    this.el['erg-value'].textContent = w;
    this.el['m-target-small'].textContent = w;
    if (Number(this.el['erg-slider'].value) !== w) this.el['erg-slider'].value = w;
  }

  setSteeringEnabled(on) {
    const b = this.el['btn-steer'];
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', String(on));
    this.el['steer-label'].textContent = on ? 'ON' : 'OFF';
  }

  setSimVisible(on) { this.el['sim-panel'].hidden = !on; }

  setSimCadence(rpm) {
    this.el['sim-cadence'].textContent = rpm;
    if (Number(this.el['sim-slider'].value) !== rpm) this.el['sim-slider'].value = rpm;
  }

  /** Labels and panels for the steering mode ('cadence' | 'head'). */
  setSteerMode(settings) {
    const head = settings.steerMode === 'head';
    this.mode = head ? 'head' : 'cadence';
    const invert = head ? settings.head.invert : settings.steering.invert;
    this.el['steer-title'].textContent = head ? 'Head steering' : 'Cadence steering';
    const [l, r] = head ? ['tilt left', 'tilt right'] : ['faster', 'slower'];
    this.el['zone-left'].textContent = `◀ LEFT · ${invert ? r : l}`;
    this.el['zone-right'].textContent = `${invert ? l : r} · RIGHT ▶`;
    this.el['cam-panel'].hidden = !head;
    this.el['cam-view'].classList.toggle('collapsed', !settings.head.preview);
    this.el['raw-tick'].title = head ? 'Unfiltered head tilt' : 'Latest trainer sample';
    if (!head) this.el['steer-hint'].classList.remove('show');
  }

  setCameraState(state, message) {
    const el = this.el['cam-status'];
    el.textContent = state === 'error' ? message : (CAMERA_TEXT[state] ?? message ?? state);
    el.classList.toggle('warn', state === 'error');
    const v = this.el['cam-video'];
    if (state === 'running' && v.videoWidth) this.el['cam-view'].style.aspectRatio = `${v.videoWidth} / ${v.videoHeight}`;
  }

  /** Called every frame: the steering needle should glide. */
  updateSteer(steering, settings, rawCadence) {
    const s = settings.steering;
    const range = s.deadzone + FULL_LOCK_RPM / Math.max(0.05, s.sensitivity);
    const sign = s.invert ? -1 : 1;
    const pos = (c) => 50 - sign * Math.max(-1, Math.min(1, (c - s.targetCadence) / range)) * 46;
    const c = steering.smoothCadence;
    const needle = this.el.needle;
    if (c == null) {
      needle.style.left = '50%';
      needle.style.opacity = '0.3';
    } else {
      needle.style.left = `${pos(c).toFixed(2)}%`;
      needle.style.opacity = '1';
    }
    const mag = Math.abs(steering.steer);
    needle.style.setProperty('--hot', mag.toFixed(3));
    if (rawCadence != null) this.el['raw-tick'].style.left = `${pos(rawCadence).toFixed(2)}%`;
    const band = (s.deadzone / range) * 46;
    this.el.deadband.style.left = `${50 - band}%`;
    this.el.deadband.style.width = `${band * 2}%`;
    this.el['steer-hint'].classList.toggle('show', steering.status === 'arming' && s.enabled);
    if (steering.status === 'arming') this.el['steer-hint'].textContent = `Spin up to ~${s.targetCadence} rpm — steering starts once you're in the band`;
  }

  /** Head-tilt version of updateSteer: the needle shows the tilt, the deadband the deadzone. */
  updateHeadSteer(head, settings) {
    const s = settings.head;
    const range = Math.max(1, s.fullTurn);
    const sign = s.invert ? -1 : 1;
    const pos = (deg) => 50 - sign * Math.max(-1, Math.min(1, deg / range)) * 46;
    const needle = this.el.needle;
    const live = head.calibrated && head.tilt != null && (head.status === 'active' || head.status === 'off');
    needle.style.left = live ? `${pos(head.tilt).toFixed(2)}%` : '50%';
    needle.style.opacity = live ? '1' : '0.3';
    needle.style.setProperty('--hot', Math.abs(head.steer).toFixed(3));
    if (live && head.rawTilt != null) this.el['raw-tick'].style.left = `${pos(head.rawTilt).toFixed(2)}%`;
    const band = (Math.min(s.deadzone, range) / range) * 46;
    this.el.deadband.style.left = `${50 - band}%`;
    this.el.deadband.style.width = `${band * 2}%`;
    const hint = settings.steering.enabled ? HEAD_HINT[head.status] : null;
    this.el['steer-hint'].classList.toggle('show', !!hint);
    if (hint) this.el['steer-hint'].textContent = hint;
  }

  /** Called ~10× per second. */
  update(v) {
    const e = this.el;
    e['m-power'].textContent = Math.round(v.power);
    e['m-cadence'].textContent = v.cadence == null ? '–' : Math.round(v.cadence);
    e['m-speed'].textContent = (v.speed * 3.6).toFixed(1);
    e['m-grade'].textContent = `${(v.grade * 100).toFixed(1)} % · ${v.surface}`;
    e['m-dist'].textContent = (v.distance / 1000).toFixed(2);
    e['m-time'].textContent = fmtTime(v.time);
    e['m-avgpower'].textContent = Math.round(v.avgPower);

    let status;
    const tilt = v.tilt != null ? ` · ${Math.abs(v.tilt).toFixed(0)}°` : '';
    if (v.steerStatus === 'active') {
      if (Math.abs(v.steerTarget) < 0.02) status = `Straight${tilt}`;
      else status = `${v.steerTarget > 0 ? 'Turning left' : 'Turning right'} · ${Math.round(Math.abs(v.steerTarget) * 100)} %${tilt}`;
    } else {
      status = (this.mode === 'head' ? HEAD_STATUS_TEXT : STATUS_TEXT)[v.steerStatus] || '';
    }
    e['steer-status'].textContent = status;

    const t = v.trail;
    const g = t?.activeGate;
    if (g) {
      const dx = g.x - v.x;
      const dz = g.z - v.z;
      const rel = angleDiff(Math.atan2(dx, dz), v.heading);
      e['gate-num'].textContent = g.i + 1;
      e['gate-dist'].textContent = Math.round(Math.hypot(dx, dz));
      e['gate-arrow'].style.transform = `rotate(${(-rel * 180) / Math.PI}deg)`;
      e['gate-hits'].textContent = t.hits;
      e['gate-total'].textContent = t.hits + t.misses;
      e['gate-streak'].textContent = t.streak;
      e['gate-best'].textContent = t.bestStreak;
    }
  }

  toast(text, kind = 'info', ms = 1800) {
    const el = this.el.toast;
    el.textContent = text;
    el.className = `toast show ${kind}`;
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => { el.className = `toast ${kind}`; }, ms);
  }
}
