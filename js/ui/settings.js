// Settings dialog bindings.
import { FULL_LOCK_RPM } from '../game/steering.js';
import { saveSettings } from '../config.js';
import { randomSeedName } from '../world/noise.js';

const $ = (id) => document.getElementById(id);

export function bindSettings(settings, h) {
  const st = settings.steering;
  const hd = settings.head;
  const ranges = [
    ['s-target', 'o-target', () => st.targetCadence, (v) => { st.targetCadence = v; }, (v) => `${v} rpm`],
    ['s-sens', 'o-sens', () => st.sensitivity, (v) => { st.sensitivity = v; },
      (v) => `${v.toFixed(2)}× · full turn at ±${Math.round(st.deadzone + FULL_LOCK_RPM / v)} rpm`],
    ['s-dead', 'o-dead', () => st.deadzone, (v) => { st.deadzone = v; }, (v) => `±${v} rpm`],
    ['s-smooth', 'o-smooth', () => st.smoothing, (v) => { st.smoothing = v; }, (v) => (v < 0.03 ? 'off' : `${v.toFixed(2)} s`)],
    ['s-min', 'o-min', () => st.minCadence, (v) => { st.minCadence = v; }, (v) => `${v} rpm`],
    ['s-hdead', 'o-hdead', () => hd.deadzone, (v) => { hd.deadzone = v; }, (v) => `±${v}°`],
    ['s-hfull', 'o-hfull', () => hd.fullTurn, (v) => { hd.fullTurn = v; }, (v) => `${v}°`],
    ['s-hsmooth', 'o-hsmooth', () => hd.smoothing, (v) => { hd.smoothing = v; }, (v) => (v < 0.03 ? 'off' : `${Math.round(v * 100)} %`)],
    ['s-hill', 'o-hill', () => settings.hillEffect, (v) => { settings.hillEffect = v; }, (v) => `${Math.round(v * 100)} %`],
    ['s-mass', 'o-mass', () => settings.mass, (v) => { settings.mass = v; }, (v) => `${v} kg`],
    ['s-simint', 'o-simint', () => settings.simInterval, (v) => { settings.simInterval = v; h.simInterval?.(v); }, (v) => `${v.toFixed(2)} s`],
  ];

  const refreshOutputs = () => {
    for (const [id, out, get, , fmt] of ranges) {
      $(out).textContent = fmt(Number(get()));
      if (Number($(id).value) !== Number(get())) $(id).value = get();
    }
  };

  for (const [id, , get, set] of ranges) {
    const input = $(id);
    input.value = get();
    input.addEventListener('input', () => {
      set(Number(input.value));
      refreshOutputs();
      saveSettings(settings);
      h.changed?.();
    });
  }

  const checks = [
    ['s-autopause', () => st.autoPause, (v) => { st.autoPause = v; }],
    ['s-invert', () => st.invert, (v) => { st.invert = v; }],
    ['s-hinvert', () => hd.invert, (v) => { hd.invert = v; }],
    ['s-hpreview', () => hd.preview, (v) => { hd.preview = v; }],
  ];
  for (const [id, get, set] of checks) {
    const input = $(id);
    input.checked = get();
    input.addEventListener('change', () => { set(input.checked); saveSettings(settings); h.changed?.(); });
  }

  const selects = [
    ['s-steermode', () => settings.steerMode, (v) => { settings.steerMode = v; h.steerMode?.(v); }],
    ['s-quality', () => settings.quality, (v) => { settings.quality = v; h.quality?.(v); }],
    ['s-camera', () => settings.camera, (v) => { settings.camera = v; h.camera?.(v); }],
    ['s-protocol', () => settings.protocol, (v) => { settings.protocol = v; }],
    ['s-difficulty', () => settings.difficulty, (v) => { settings.difficulty = v; }],
  ];
  for (const [id, get, set] of selects) {
    const input = $(id);
    input.value = get();
    input.addEventListener('change', () => { set(input.value); saveSettings(settings); h.changed?.(); });
  }

  const seed = $('s-seed');
  seed.value = settings.seed;
  seed.addEventListener('change', () => {
    settings.seed = seed.value.trim() || randomSeedName();
    seed.value = settings.seed;
    saveSettings(settings);
  });
  $('s-dice').addEventListener('click', () => {
    settings.seed = randomSeedName();
    seed.value = settings.seed;
    saveSettings(settings);
  });
  $('s-recenter').addEventListener('click', () => h.recenter?.());
  $('s-newride').addEventListener('click', () => {
    settings.seed = seed.value.trim() || settings.seed;
    saveSettings(settings);
    h.newRide?.();
  });

  refreshOutputs();
  return {
    refresh() {
      refreshOutputs();
      for (const [id, get] of checks) $(id).checked = get();
      for (const [id, get] of selects) $(id).value = get();
      seed.value = settings.seed;
    },
  };
}
