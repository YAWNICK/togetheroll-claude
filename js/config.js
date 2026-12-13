// Settings with defaults, persisted in localStorage (best effort — works without it).
import { STEERING_DEFAULTS } from './game/steering.js';
import { HEAD_DEFAULTS } from './game/headsteering.js';

const KEY = 'togetheroll.settings.v1';

export const DEFAULTS = {
  targetPower: 150,
  steerMode: 'cadence', // 'cadence' | 'head'
  steering: { ...STEERING_DEFAULTS }, // cadence steering; `enabled` (Space) applies to both modes
  head: { ...HEAD_DEFAULTS },
  hillEffect: 0.5,
  mass: 85,
  seed: '',
  difficulty: 'medium',
  quality: 'high',
  camera: 'chase',
  protocol: 'auto',
  simInterval: 1.0,
};

function merge(base, extra) {
  const out = Array.isArray(base) ? [...base] : { ...base };
  if (!extra || typeof extra !== 'object') return out;
  for (const [k, v] of Object.entries(extra)) {
    if (!(k in base)) continue;
    if (base[k] && typeof base[k] === 'object' && !Array.isArray(base[k])) out[k] = merge(base[k], v);
    else if (typeof v === typeof base[k]) out[k] = v;
  }
  return out;
}

export function loadSettings() {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return merge(DEFAULTS, JSON.parse(raw));
  } catch { /* private mode / blocked storage */ }
  return merge(DEFAULTS, {});
}

let saveTimer = null;
export function saveSettings(s) {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* ignore */ }
  }, 250);
}
