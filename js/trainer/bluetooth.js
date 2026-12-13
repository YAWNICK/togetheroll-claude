// Web Bluetooth smart-trainer connection.
//
// Supports, in order of preference (configurable):
//   1. FTMS (Fitness Machine Service, 0x1826) — the standard; Tacx Flux 2 has it on newer firmware.
//   2. Tacx FE-C over BLE (6e40fec1-…) — Tacx' proprietary channel, present on all Tacx smart trainers.
// Cycling Power (0x1818) is used only as a cadence fallback.
//
// Emits:
//   'status' {state: 'connecting'|'connected'|'reconnecting'|'disconnected', message, name, protocol}
//   'data'   {power?, cadence?, speed?, heartRate?, t}   (t = performance.now() seconds)
//   'target' {watts}                                       (target power acknowledged)
//   'log'    string

import { Emitter } from '../util/emitter.js';
import {
  FTMS_UUIDS, parseIndoorBikeData, parseControlPointResponse, parseSupportedPowerRange,
  parseMachineStatus, encodeRequestControl, encodeStartOrResume, encodeSetTargetPower,
} from './ftms.js';
import { FEC_UUIDS, parseMessage, encodeTargetPower } from './fec.js';
import { CPS_UUIDS, parseCyclingPowerMeasurement, CrankCadence } from './cps.js';

const now = () => performance.now() / 1000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function bluetoothSupport() {
  if (typeof navigator === 'undefined' || !('bluetooth' in navigator)) {
    // Chrome on desktop Linux ships Web Bluetooth only behind a flag, so "use Chrome" would mislead.
    const ua = typeof navigator === 'undefined' ? '' : navigator.userAgent;
    if (/Linux/.test(ua) && !/Android/.test(ua) && /Chrome\//.test(ua)) {
      return {
        ok: false,
        reason: 'Chrome on Linux keeps Web Bluetooth behind a flag. Open ' +
          'chrome://flags/#enable-experimental-web-platform-features, set it to Enabled, ' +
          'and relaunch the browser.',
      };
    }
    return {
      ok: false,
      reason: 'This browser has no Web Bluetooth. Use Chrome or Edge on desktop or Android ' +
        '(on iPhone/iPad, the Bluefy browser works).',
    };
  }
  if (!window.isSecureContext) return { ok: false, reason: 'Web Bluetooth needs HTTPS (or localhost).' };
  return { ok: true };
}

export class BluetoothTrainer extends Emitter {
  constructor({ protocol = 'auto' } = {}) {
    super();
    this.kind = 'bluetooth';
    this.preferredProtocol = protocol; // 'auto' (FTMS first) | 'fec' (FE-C first)
    this.device = null;
    this.protocol = null;
    this.name = '';
    this.state = 'disconnected';
    this.powerRange = null;
    this.targetPower = null;

    this._sentPower = null;
    this._lastPowerSend = -Infinity;
    this._powerTimer = null;
    this._keepalive = null;
    this._queue = Promise.resolve();
    this._pendingCp = null;
    this._userDisconnect = false;
    this._reconnecting = false;
    this._reconnectAttempt = 0;
    this._lastCtrlCadenceT = -Infinity;
    this._crank = new CrankCadence();
    this._subscribed = [];

    // Stable handler references so re-subscribing after a reconnect never doubles listeners.
    this._h = {
      disconnected: () => this._onDisconnected(),
      cp: (e) => this._onControlPoint(e.target.value),
      bike: (e) => this._onIndoorBikeData(e.target.value),
      status: (e) => this._onMachineStatus(e.target.value),
      fec: (e) => this._onFec(e.target.value),
      cps: (e) => this._onCyclingPower(e.target.value),
    };
  }

  get connected() { return this.state === 'connected'; }

  async connect() {
    this._userDisconnect = false;
    const device = await navigator.bluetooth.requestDevice({
      filters: [
        { services: [FTMS_UUIDS.service] },
        { services: [FEC_UUIDS.service] },
        { namePrefix: 'Tacx' },
      ],
      optionalServices: [FTMS_UUIDS.service, FEC_UUIDS.service, CPS_UUIDS.service, 'device_information'],
    });
    if (this.device && this.device !== device) {
      this.device.removeEventListener('gattserverdisconnected', this._h.disconnected);
      try { this.device.gatt.disconnect(); } catch { /* ignore */ }
    }
    this.device = device;
    this.name = device.name || 'Smart trainer';
    device.addEventListener('gattserverdisconnected', this._h.disconnected);
    try {
      await this._connectGatt();
    } catch (err) {
      this._userDisconnect = true;
      try { device.gatt.disconnect(); } catch { /* ignore */ }
      this._setState('disconnected', err.message);
      throw err;
    }
  }

  async disconnect() {
    this._userDisconnect = true;
    this._clearTimers();
    if (this.device?.gatt?.connected) this.device.gatt.disconnect();
    else this._setState('disconnected', 'Disconnected');
  }

  setTargetPower(watts) {
    let w = Math.round(watts);
    if (this.powerRange && this.powerRange.max > this.powerRange.min) {
      w = Math.max(this.powerRange.min, Math.min(this.powerRange.max, w));
    }
    this.targetPower = w;
    if (this.connected) this._schedulePowerSend();
  }

  // ---------------------------------------------------------------- connection

  async _connectGatt() {
    this._setState('connecting', `Connecting to ${this.name}…`);
    const server = await this.device.gatt.connect();
    const ftms = await server.getPrimaryService(FTMS_UUIDS.service).catch(() => null);
    const fec = await server.getPrimaryService(FEC_UUIDS.service).catch(() => null);
    const order = this.preferredProtocol === 'fec'
      ? [['FE-C', fec], ['FTMS', ftms]]
      : [['FTMS', ftms], ['FE-C', fec]];

    let chosen = null;
    let lastErr = null;
    this._subscribed = [];
    for (const [name, svc] of order) {
      if (!svc) continue;
      try {
        if (name === 'FTMS') await this._setupFtms(svc);
        else await this._setupFec(svc);
        chosen = name;
        break;
      } catch (err) {
        lastErr = err;
        this._log(`${name} setup failed: ${err.message}`);
        // stop data from the abandoned service so samples are not counted twice
        for (const c of this._subscribed.splice(0)) c.stopNotifications?.().catch(() => {});
      }
    }
    if (!chosen) {
      throw new Error(lastErr
        ? `Could not take control of the trainer: ${lastErr.message}`
        : 'This device offers neither FTMS nor Tacx FE-C control. Is it a smart trainer?');
    }
    this.protocol = chosen;

    // Cadence fallback (only used if the control service stays silent about cadence).
    try {
      const cps = await server.getPrimaryService(CPS_UUIDS.service);
      const m = await cps.getCharacteristic(CPS_UUIDS.measurement);
      m.addEventListener('characteristicvaluechanged', this._h.cps);
      await m.startNotifications();
    } catch { /* optional */ }

    this._reconnectAttempt = 0;
    this._setState('connected', `${this.name} · ${chosen}`);
    if (chosen === 'FE-C') {
      // Re-assert the ERG target periodically; harmless, and guards against the trainer
      // dropping back to basic resistance after a missed command.
      this._keepalive = setInterval(() => this._schedulePowerSend(true), 5000);
    }
    if (this.targetPower != null) this._schedulePowerSend(true);
  }

  async _setupFtms(svc) {
    const cp = await svc.getCharacteristic(FTMS_UUIDS.controlPoint);
    const bike = await svc.getCharacteristic(FTMS_UUIDS.indoorBikeData);
    this._cp = cp;
    cp.addEventListener('characteristicvaluechanged', this._h.cp);
    await cp.startNotifications(); // indications must be on before the control point accepts writes
    bike.addEventListener('characteristicvaluechanged', this._h.bike);
    await bike.startNotifications();
    this._subscribed.push(bike);
    try {
      const st = await svc.getCharacteristic(FTMS_UUIDS.status);
      st.addEventListener('characteristicvaluechanged', this._h.status);
      await st.startNotifications();
    } catch { /* optional */ }
    try {
      const pr = await svc.getCharacteristic(FTMS_UUIDS.supportedPowerRange);
      this.powerRange = parseSupportedPowerRange(await pr.readValue());
      if (this.powerRange) this._log(`power range ${this.powerRange.min}–${this.powerRange.max} W`);
    } catch { /* optional */ }

    const res = await this._ftmsCommand(encodeRequestControl());
    if (!res.ok && !res.timeout) throw new Error(`trainer refused control (${res.message})`);
    if (res.timeout) this._log('no answer to "request control" — continuing anyway');
    const start = await this._ftmsCommand(encodeStartOrResume());
    if (!start.ok) this._log(`start/resume: ${start.message} (ignored)`);
  }

  async _setupFec(svc) {
    const rx = await svc.getCharacteristic(FEC_UUIDS.rx);
    const tx = await svc.getCharacteristic(FEC_UUIDS.tx);
    rx.addEventListener('characteristicvaluechanged', this._h.fec);
    await rx.startNotifications();
    this._subscribed.push(rx);
    this._fecTx = tx;
  }

  _onDisconnected() {
    this._clearTimers();
    if (this._pendingCp) this._pendingCp.resolve({ ok: false, message: 'disconnected' });
    if (this._userDisconnect) {
      this._setState('disconnected', 'Disconnected');
      return;
    }
    if (!this._reconnecting) this._reconnect();
  }

  async _reconnect() {
    this._reconnecting = true;
    try {
      while (!this._userDisconnect && this._reconnectAttempt < 20) {
        this._reconnectAttempt++;
        this._setState('reconnecting', `Connection lost — reconnecting (try ${this._reconnectAttempt})…`);
        await sleep(Math.min(8000, 1000 * this._reconnectAttempt));
        if (this._userDisconnect) return;
        try {
          await this._connectGatt();
          return;
        } catch (err) {
          this._log(`reconnect failed: ${err.message}`);
          this._clearTimers();
        }
      }
      if (!this._userDisconnect) this._setState('disconnected', 'Connection lost. Click "Connect trainer" to retry.');
    } finally {
      this._reconnecting = false;
    }
  }

  _clearTimers() {
    clearTimeout(this._powerTimer);
    this._powerTimer = null;
    clearInterval(this._keepalive);
    this._keepalive = null;
  }

  // ---------------------------------------------------------------- writes

  /** Serialize every GATT write: Chrome rejects overlapping operations. */
  _enqueue(fn) {
    const run = this._queue.then(() => fn());
    this._queue = run.catch(() => {});
    return run;
  }

  _write(char, bytes) {
    if (char.properties.write && char.writeValueWithResponse) return char.writeValueWithResponse(bytes);
    if (char.properties.writeWithoutResponse && char.writeValueWithoutResponse) return char.writeValueWithoutResponse(bytes);
    return char.writeValue(bytes);
  }

  /** Write an FTMS control point command and wait for its indication. Never throws on timeout. */
  _ftmsCommand(bytes, timeoutMs = 3000) {
    return this._enqueue(async () => {
      const op = bytes[0];
      const response = new Promise((resolve) => {
        const timer = setTimeout(() => {
          this._pendingCp = null;
          resolve({ ok: false, timeout: true, message: 'no response', requestOpCode: op });
        }, timeoutMs);
        this._pendingCp = {
          op,
          resolve: (r) => { clearTimeout(timer); this._pendingCp = null; resolve(r); },
        };
      });
      try {
        await this._write(this._cp, bytes);
      } catch (err) {
        this._pendingCp?.resolve({ ok: false, message: err.message, requestOpCode: op });
        throw err;
      }
      return response;
    });
  }

  _schedulePowerSend(force = false) {
    if (force) this._sentPower = null;
    if (this._powerTimer) return;
    const wait = Math.max(0, this._lastPowerSend + 300 - performance.now());
    this._powerTimer = setTimeout(() => this._flushPower(), wait);
  }

  async _flushPower() {
    this._powerTimer = null;
    if (!this.connected || this.targetPower == null) return;
    const w = this.targetPower;
    if (w === this._sentPower) return;
    this._lastPowerSend = performance.now();
    try {
      if (this.protocol === 'FTMS') {
        let r = await this._ftmsCommand(encodeSetTargetPower(w));
        if (r.resultCode === 0x05) { // control not permitted — take control again and retry once
          await this._ftmsCommand(encodeRequestControl());
          r = await this._ftmsCommand(encodeSetTargetPower(w));
        }
        if (!r.ok) this._log(`set target ${w} W: ${r.message}`);
        if (r.ok || r.timeout) this._sentPower = w;
      } else {
        await this._enqueue(() => this._write(this._fecTx, encodeTargetPower(w)));
        this._sentPower = w;
      }
      if (this._sentPower === w) this.emit('target', { watts: w });
    } catch (err) {
      this._log(`set target power failed: ${err.message}`);
      this._lastPowerSend = performance.now() + 1500; // back off before retrying
    }
    if (this.connected && this.targetPower !== this._sentPower) this._schedulePowerSend();
  }

  // ---------------------------------------------------------------- notifications

  _onControlPoint(dv) {
    const r = parseControlPointResponse(dv);
    if (!r) return;
    if (this._pendingCp && this._pendingCp.op === r.requestOpCode) this._pendingCp.resolve(r);
  }

  _onMachineStatus(dv) {
    const s = parseMachineStatus(dv);
    if (!s) return;
    if (s.op === 0xff) {
      this._log('control permission lost — requesting it again');
      this._ftmsCommand(encodeRequestControl()).then(() => this._schedulePowerSend(true)).catch(() => {});
    }
  }

  _onIndoorBikeData(dv) {
    const d = parseIndoorBikeData(dv);
    const out = {};
    if (d.power != null) out.power = d.power;
    if (d.cadence != null) { out.cadence = d.cadence; this._lastCtrlCadenceT = now(); }
    if (d.speed != null) out.speed = d.speed;
    if (d.heartRate) out.heartRate = d.heartRate;
    if (Object.keys(out).length) this._emitData(out);
  }

  _onFec(dv) {
    const m = parseMessage(dv);
    if (!m) return;
    if (m.page === 0x19) {
      const out = {};
      if (m.power != null) out.power = m.power;
      if (m.cadence != null) { out.cadence = m.cadence; this._lastCtrlCadenceT = now(); }
      if (Object.keys(out).length) this._emitData(out);
    } else if (m.page === 0x10) {
      const out = {};
      if (m.speed != null) out.speed = m.speed;
      if (m.heartRate) out.heartRate = m.heartRate;
      if (Object.keys(out).length) this._emitData(out);
    } else if (m.page === 0x47 && m.status !== 0 && m.status !== 255) {
      this._log(`FE-C command 0x${m.lastCommand.toString(16)} status ${m.status}`);
    }
  }

  _onCyclingPower(dv) {
    const m = parseCyclingPowerMeasurement(dv);
    if (!m || m.crankRevs == null) return;
    const t = now();
    const cadence = this._crank.push(m.crankRevs, m.crankTime, t);
    if (t - this._lastCtrlCadenceT > 3) this._emitData({ cadence });
  }

  _emitData(d) { this.emit('data', { ...d, t: now() }); }

  _setState(state, message = '') {
    this.state = state;
    this.emit('status', { state, message, name: this.name, protocol: this.protocol });
  }

  _log(msg) {
    console.info('[trainer]', msg);
    this.emit('log', msg);
  }
}
