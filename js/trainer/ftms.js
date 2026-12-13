// Bluetooth Fitness Machine Service (FTMS) — encoding and parsing.
// Spec: Bluetooth SIG "Fitness Machine Service 1.0". All multi-byte fields are little-endian.
// Pure module (no DOM / Web Bluetooth) so it can be unit-tested in Node.

export const FTMS_UUIDS = {
  service: 0x1826,
  feature: 0x2acc,
  indoorBikeData: 0x2ad2,
  trainingStatus: 0x2ad3,
  supportedResistanceRange: 0x2ad6,
  supportedPowerRange: 0x2ad8,
  controlPoint: 0x2ad9,
  status: 0x2ada,
};

export const OP = {
  requestControl: 0x00,
  reset: 0x01,
  setTargetResistance: 0x04,
  setTargetPower: 0x05,
  startOrResume: 0x07,
  stopOrPause: 0x08,
  setIndoorBikeSimulation: 0x11,
  responseCode: 0x80,
};

export const RESULT = {
  0x01: 'success',
  0x02: 'op code not supported',
  0x03: 'invalid parameter',
  0x04: 'operation failed',
  0x05: 'control not permitted',
};

/**
 * Parse an Indoor Bike Data (0x2AD2) notification.
 * Returns only the fields that are present. Speed in km/h, cadence in rpm, power in W.
 * Tolerates truncated packets: parsing stops at the first field that does not fit.
 */
export function parseIndoorBikeData(dv) {
  const out = {};
  if (dv.byteLength < 2) return out;
  const flags = dv.getUint16(0, true);
  let i = 2;
  const has = (n) => i + n <= dv.byteLength;

  // Bit 0 is "More Data": when it is 0 the Instantaneous Speed field IS present.
  if (!(flags & 0x0001)) {
    if (!has(2)) return out;
    out.speed = dv.getUint16(i, true) / 100; i += 2;
  }
  if (flags & 0x0002) { if (!has(2)) return out; out.avgSpeed = dv.getUint16(i, true) / 100; i += 2; }
  if (flags & 0x0004) { if (!has(2)) return out; out.cadence = dv.getUint16(i, true) / 2; i += 2; }
  if (flags & 0x0008) { if (!has(2)) return out; out.avgCadence = dv.getUint16(i, true) / 2; i += 2; }
  if (flags & 0x0010) {
    if (!has(3)) return out;
    out.distance = dv.getUint16(i, true) | (dv.getUint8(i + 2) << 16); i += 3;
  }
  if (flags & 0x0020) { if (!has(2)) return out; out.resistance = dv.getInt16(i, true); i += 2; }
  if (flags & 0x0040) { if (!has(2)) return out; out.power = dv.getInt16(i, true); i += 2; }
  if (flags & 0x0080) { if (!has(2)) return out; out.avgPower = dv.getInt16(i, true); i += 2; }
  if (flags & 0x0100) { if (!has(5)) return out; out.energy = dv.getUint16(i, true); i += 5; }
  if (flags & 0x0200) { if (!has(1)) return out; out.heartRate = dv.getUint8(i); i += 1; }
  if (flags & 0x0400) { if (!has(1)) return out; i += 1; } // metabolic equivalent
  if (flags & 0x0800) { if (!has(2)) return out; out.elapsedTime = dv.getUint16(i, true); i += 2; }
  if (flags & 0x1000) { if (!has(2)) return out; out.remainingTime = dv.getUint16(i, true); i += 2; }
  return out;
}

/** Parse a Control Point indication: [0x80, requestOpCode, resultCode, ...]. */
export function parseControlPointResponse(dv) {
  if (dv.byteLength < 3 || dv.getUint8(0) !== OP.responseCode) return null;
  const requestOpCode = dv.getUint8(1);
  const resultCode = dv.getUint8(2);
  return { requestOpCode, resultCode, ok: resultCode === 0x01, message: RESULT[resultCode] || `code ${resultCode}` };
}

/** Supported Power Range (0x2AD8): min sint16, max sint16, increment uint16. */
export function parseSupportedPowerRange(dv) {
  if (dv.byteLength < 6) return null;
  return { min: dv.getInt16(0, true), max: dv.getInt16(2, true), increment: dv.getUint16(4, true) };
}

/** Fitness Machine Status (0x2ADA) — we only care about a few op codes. */
export function parseMachineStatus(dv) {
  if (dv.byteLength < 1) return null;
  const op = dv.getUint8(0);
  const names = {
    0x01: 'reset', 0x02: 'stopped or paused', 0x04: 'started or resumed',
    0x08: 'target power changed', 0x12: 'indoor bike simulation changed', 0xff: 'control permission lost',
  };
  const out = { op, name: names[op] || `status 0x${op.toString(16)}` };
  if (op === 0x08 && dv.byteLength >= 3) out.targetPower = dv.getInt16(1, true);
  return out;
}

export function encodeRequestControl() { return Uint8Array.of(OP.requestControl); }
export function encodeStartOrResume() { return Uint8Array.of(OP.startOrResume); }
export function encodeReset() { return Uint8Array.of(OP.reset); }

/** Set Target Power — ERG mode. Watts as sint16. */
export function encodeSetTargetPower(watts) {
  const w = Math.max(0, Math.min(4000, Math.round(watts)));
  const buf = new Uint8Array(3);
  const dv = new DataView(buf.buffer);
  dv.setUint8(0, OP.setTargetPower);
  dv.setInt16(1, w, true);
  return buf;
}
