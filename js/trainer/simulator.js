// A pretend trainer for riding without hardware (and for development).
// Behaves like an ERG trainer: holds the target power while you pedal, and reports data
// at a fixed, coarse interval (default 1 s) — just like a real trainer — so the steering
// smoothing gets exercised. Cadence is set from the keyboard / on-screen controls and
// changes gradually, like real legs.

import { Emitter } from '../util/emitter.js';

const now = () => performance.now() / 1000;

export class SimulatorTrainer extends Emitter {
  constructor({ interval = 1.0 } = {}) {
    super();
    this.kind = 'sim';
    this.protocol = 'Simulator';
    this.name = 'Simulator';
    this.state = 'disconnected';
    this.interval = interval;
    this.targetPower = 150;
    this.cadenceCommand = 80;
    this.cadence = 0; // starts from standstill; spins up toward the command
    this.power = 0;
    this._physics = null;
    this._report = null;
    this._lastStep = 0;
  }

  get connected() { return this.state === 'connected'; }

  async connect() {
    this.state = 'connected';
    this._lastStep = now();
    this._physics = setInterval(() => this._step(), 50);
    this._startReporting();
    this.emit('status', { state: 'connected', message: 'Simulator', name: this.name, protocol: this.protocol });
  }

  async disconnect() {
    clearInterval(this._physics);
    clearInterval(this._report);
    this.state = 'disconnected';
    this.emit('status', { state: 'disconnected', message: 'Simulator stopped', name: this.name, protocol: this.protocol });
  }

  setTargetPower(watts) {
    this.targetPower = Math.round(watts);
    this.emit('target', { watts: this.targetPower });
  }

  setCadence(rpm) { this.cadenceCommand = Math.max(0, Math.min(140, Math.round(rpm))); }
  adjustCadence(delta) { this.setCadence(this.cadenceCommand + delta); }

  setInterval(seconds) {
    this.interval = Math.max(0.1, seconds);
    if (this.connected) this._startReporting();
  }

  _startReporting() {
    clearInterval(this._report);
    this._report = setInterval(() => this._emitSample(), this.interval * 1000);
  }

  _step() {
    const t = now();
    const dt = Math.min(0.2, t - this._lastStep);
    this._lastStep = t;
    // Legs change cadence at ~25 rpm/s.
    const dc = this.cadenceCommand - this.cadence;
    this.cadence += Math.sign(dc) * Math.min(Math.abs(dc), 25 * dt);
    // ERG: holds target while pedaling (ramps ~200 W/s), nothing when not pedaling.
    const goal = this.cadence > 20 ? this.targetPower : 0;
    const dp = goal - this.power;
    this.power += Math.sign(dp) * Math.min(Math.abs(dp), 200 * dt);
  }

  _emitSample() {
    const pedaling = this.cadence > 1;
    const noise = (a) => (Math.random() * 2 - 1) * a;
    this.emit('data', {
      cadence: pedaling ? Math.max(0, Math.round(this.cadence + noise(1.2))) : 0,
      power: this.power > 1 ? Math.max(0, Math.round(this.power + noise(4))) : 0,
      t: now(),
    });
  }
}
