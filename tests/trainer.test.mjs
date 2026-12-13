import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseIndoorBikeData, parseControlPointResponse, encodeSetTargetPower, encodeRequestControl,
  parseSupportedPowerRange, parseMachineStatus,
} from '../js/trainer/ftms.js';
import { encodeTargetPower, parseMessage, checksum, encodeMessage } from '../js/trainer/fec.js';
import { parseCyclingPowerMeasurement, CrankCadence } from '../js/trainer/cps.js';

const dv = (bytes) => new DataView(Uint8Array.from(bytes).buffer);

test('FTMS indoor bike data: speed + cadence + power (typical Tacx packet)', () => {
  // flags 0x0044: speed present (bit0 = 0), cadence (bit2), power (bit6)
  // speed 30.00 km/h = 3000 = 0x0BB8, cadence 85 rpm = 170 = 0x00AA, power 210 W = 0x00D2
  const d = parseIndoorBikeData(dv([0x44, 0x00, 0xb8, 0x0b, 0xaa, 0x00, 0xd2, 0x00]));
  assert.equal(d.speed, 30);
  assert.equal(d.cadence, 85);
  assert.equal(d.power, 210);
});

test('FTMS indoor bike data: "more data" packet without speed, with distance and heart rate', () => {
  // flags: bit0 (more data => no speed), bit4 distance, bit6 power, bit9 heart rate => 0x0251
  const d = parseIndoorBikeData(dv([0x51, 0x02, 0x10, 0x27, 0x00, 0x2c, 0x01, 0x8c]));
  assert.equal(d.speed, undefined);
  assert.equal(d.distance, 10000);
  assert.equal(d.power, 300);
  assert.equal(d.heartRate, 140);
});

test('FTMS indoor bike data: truncated packet does not throw', () => {
  const d = parseIndoorBikeData(dv([0x44, 0x00, 0xb8, 0x0b, 0xaa]));
  assert.equal(d.speed, 30);
  assert.equal(d.cadence, undefined);
});

test('FTMS control point encoding and responses', () => {
  assert.deepEqual([...encodeRequestControl()], [0x00]);
  assert.deepEqual([...encodeSetTargetPower(250)], [0x05, 0xfa, 0x00]);
  assert.deepEqual([...encodeSetTargetPower(1000.4)], [0x05, 0xe8, 0x03]);
  assert.deepEqual([...encodeSetTargetPower(-5)], [0x05, 0x00, 0x00]);
  const ok = parseControlPointResponse(dv([0x80, 0x05, 0x01]));
  assert.deepEqual({ op: ok.requestOpCode, ok: ok.ok }, { op: 0x05, ok: true });
  const denied = parseControlPointResponse(dv([0x80, 0x05, 0x05]));
  assert.equal(denied.ok, false);
  assert.equal(denied.message, 'control not permitted');
  assert.equal(parseControlPointResponse(dv([0x05, 0x01])), null);
  assert.deepEqual(parseSupportedPowerRange(dv([0x00, 0x00, 0xd0, 0x07, 0x01, 0x00])), { min: 0, max: 2000, increment: 1 });
  assert.equal(parseMachineStatus(dv([0xff])).name, 'control permission lost');
});

test('FE-C target power message (page 49) framing and checksum', () => {
  const msg = encodeTargetPower(200); // 800 quarter-watts = 0x0320
  assert.equal(msg.length, 13);
  assert.deepEqual([...msg.slice(0, 4)], [0xa4, 0x09, 0x4f, 0x05]);
  assert.deepEqual([...msg.slice(4, 12)], [0x31, 0xff, 0xff, 0xff, 0xff, 0xff, 0x20, 0x03]);
  assert.equal(msg[12], checksum(msg, 12));
  assert.throws(() => encodeMessage(new Uint8Array(7)));
});

test('FE-C page 25 (trainer data) parsing', () => {
  // cadence 90, power 0x123 = 291 W, trainer status nibble 0, flags 0, state 3 (in use)
  const page = [0x19, 0x07, 90, 0x10, 0x20, 0x23, 0x01, 0x30];
  const raw = [0xa4, 0x09, 0x4e, 0x05, ...page];
  raw.push(checksum(raw));
  const m = parseMessage(dv(raw));
  assert.equal(m.page, 0x19);
  assert.equal(m.cadence, 90);
  assert.equal(m.power, 291);
  assert.equal(m.feState, 3);
});

test('FE-C page 16 (general data) speed conversion and invalid values', () => {
  // speed 8333 mm/s => 30.0 km/h
  const raw = [0xa4, 0x09, 0x4e, 0x05, 0x10, 0x19, 0x00, 0x00, 0x8d, 0x20, 0xff, 0x30];
  raw.push(checksum(raw));
  const m = parseMessage(dv(raw));
  assert.ok(Math.abs(m.speed - 29.9988) < 0.01);
  assert.equal(m.heartRate, undefined);
  // invalid cadence/power in page 25
  const inv = parseMessage(dv([0x19, 0, 0xff, 0, 0, 0xff, 0x0f, 0]));
  assert.equal(inv.cadence, undefined);
  assert.equal(inv.power, undefined);
});

test('Cycling power measurement + crank cadence with rollover', () => {
  // flags 0x0020 (crank data), power 180, revs 0xFFFF, time 0xFC00
  const a = parseCyclingPowerMeasurement(dv([0x20, 0x00, 0xb4, 0x00, 0xff, 0xff, 0x00, 0xfc]));
  assert.equal(a.power, 180);
  const cc = new CrankCadence();
  cc.push(a.crankRevs, a.crankTime, 0);
  // +2 revs (rolls over to 1) in 1.5 s (1536/1024) => 80 rpm
  const rpm = cc.push(0x0001, (0xfc00 + 1536) & 0xffff, 1.5);
  assert.ok(Math.abs(rpm - 80) < 0.01, `rpm ${rpm}`);
  // no new revolutions for > 2.5 s => 0
  cc.push(0x0001, (0xfc00 + 1536) & 0xffff, 4.5);
  assert.equal(cc.cadence, 0);
});
