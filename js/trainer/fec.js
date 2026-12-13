// Tacx "FE-C over BLE": ANT+ FE-C data pages wrapped in ANT messages and sent over a
// Nordic-UART-like custom service. Used by Tacx trainers on firmware without FTMS
// (and still present alongside FTMS on newer firmware).
//
// Message framing (13 bytes):
//   [0] 0xA4 sync  [1] 0x09 length  [2] message id (0x4E broadcast / 0x4F acknowledged)
//   [3] 0x05 channel  [4..11] 8-byte data page  [12] XOR checksum of bytes 0..11
// Pure module (no Web Bluetooth) so it can be unit-tested in Node.

export const FEC_UUIDS = {
  service: '6e40fec1-b5a3-f393-e0a9-e50e24dcca9e',
  rx: '6e40fec2-b5a3-f393-e0a9-e50e24dcca9e', // notifications trainer -> app
  tx: '6e40fec3-b5a3-f393-e0a9-e50e24dcca9e', // writes app -> trainer
};

const SYNC = 0xa4;
const MSG_BROADCAST = 0x4e;
const MSG_ACKNOWLEDGED = 0x4f;
const CHANNEL = 0x05;

export function checksum(bytes, length = bytes.length) {
  let x = 0;
  for (let i = 0; i < length; i++) x ^= bytes[i];
  return x;
}

/** Wrap an 8-byte data page in an ANT acknowledged-data message. */
export function encodeMessage(page) {
  if (page.length !== 8) throw new Error('FE-C data page must be 8 bytes');
  const msg = new Uint8Array(13);
  msg[0] = SYNC; msg[1] = 0x09; msg[2] = MSG_ACKNOWLEDGED; msg[3] = CHANNEL;
  msg.set(page, 4);
  msg[12] = checksum(msg, 12);
  return msg;
}

/** Data page 49 (0x31) — Target Power, 0.25 W resolution. This is ERG mode. */
export function encodeTargetPower(watts) {
  const v = Math.max(0, Math.min(16383, Math.round(watts * 4)));
  return encodeMessage(Uint8Array.of(0x31, 0xff, 0xff, 0xff, 0xff, 0xff, v & 0xff, (v >> 8) & 0xff));
}

/**
 * Parse a notification from the RX characteristic. Accepts a full ANT message
 * (sync 0xA4) or a bare 8-byte data page. Returns {page, ...fields} or null.
 * Speed is converted to km/h.
 */
export function parseMessage(dv) {
  let o;
  if (dv.byteLength >= 12 && dv.getUint8(0) === SYNC) {
    const id = dv.getUint8(2);
    if (id !== MSG_BROADCAST && id !== MSG_ACKNOWLEDGED && id !== 0x4d) return null;
    o = 4;
  } else if (dv.byteLength === 8) {
    o = 0;
  } else {
    return null;
  }
  const b = (k) => dv.getUint8(o + k);
  const page = b(0);
  const out = { page };
  switch (page) {
    case 0x10: { // General FE data
      out.equipmentType = b(1);
      out.elapsed = b(2) * 0.25;
      out.distance = b(3);
      const speedRaw = b(4) | (b(5) << 8); // 0.001 m/s
      if (speedRaw !== 0xffff) out.speed = (speedRaw / 1000) * 3.6;
      const hr = b(6);
      if (hr !== 0xff && hr !== 0) out.heartRate = hr;
      out.feState = (b(7) >> 4) & 0x07;
      break;
    }
    case 0x19: { // Specific trainer / stationary bike data
      out.eventCount = b(1);
      const cad = b(2);
      if (cad !== 0xff) out.cadence = cad;
      out.accumulatedPower = b(3) | (b(4) << 8);
      const pw = b(5) | ((b(6) & 0x0f) << 8);
      if (pw !== 0xfff) out.power = pw;
      out.trainerStatus = (b(6) >> 4) & 0x0f;
      out.flags = b(7) & 0x0f; // bits 0-1: target power limits (0 = at target)
      out.feState = (b(7) >> 4) & 0x07;
      break;
    }
    case 0x47: { // Command status (response to a control page)
      out.lastCommand = b(1);
      out.sequence = b(2);
      out.status = b(3); // 0 pass, 1 fail, 2 not supported, 3 rejected, 4 pending, 255 uninitialized
      break;
    }
    default:
      break;
  }
  return out;
}
