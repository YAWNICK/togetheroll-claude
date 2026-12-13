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

export class Hud {
  constructor() {
    const ids = [
      'hud', 'conn-dot', 'conn-text', 'conn-detail', 'btn-connect', 'm-power', 'm-target-small', 'erg-value',
      'erg-slider', 'm-cadence', 'steer-status', 'needle', 'raw-tick', 'deadband', 'btn-steer', 'steer-label',
      'm-speed', 'm-grade', 'm-dist', 'm-time', 'm-avgpower', 'gate-num', 'gate-dist', 'gate-arrow',
      'gate-hits', 'gate-total', 'gate-streak', 'gate-best', 'toast', 'steer-hint', 'sim-panel', 'sim-cadence',
      'sim-slider', 'zone-left', 'zone-right',
    ];
    this.el = {};
    for (const id of ids) this.el[id] = $(id);
    this._toastTimer = null;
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

  setInvert(invert) {
    this.el['zone-left'].textContent = invert ? '◀ LEFT · slower' : '◀ LEFT · faster';
    this.el['zone-right'].textContent = invert ? 'faster · RIGHT ▶' : 'slower · RIGHT ▶';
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
    if (v.steerStatus === 'active') {
      if (Math.abs(v.steerTarget) < 0.02) status = 'Straight';
      else status = `${v.steerTarget > 0 ? 'Turning left' : 'Turning right'} · ${Math.round(Math.abs(v.steerTarget) * 100)} %`;
    } else {
      status = STATUS_TEXT[v.steerStatus] || '';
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
