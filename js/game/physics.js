// Virtual speed from power. In ERG mode the trainer holds the wattage, so the game decides
// how fast that wattage moves you: aero drag + rolling resistance + gravity on slopes.
// Pure module, unit-testable.

export const RIDER = {
  mass: 85, // kg, rider + bike
  cda: 0.32, // m²
  rho: 1.225, // kg/m³
  g: 9.81,
};

// Rolling resistance per surface. Grass is treated as a fast hard-pack trail so the
// open world stays fun; sand and water are deliberately slow to make you steer around them.
export const SURFACES = {
  grass: { crr: 0.006, label: 'Meadow' },
  forest: { crr: 0.008, label: 'Forest floor' },
  sand: { crr: 0.02, label: 'Sand' },
  water: { crr: 0.08, label: 'Water' },
};

/**
 * Advance speed by dt seconds.
 * @param v       current speed m/s
 * @param power   W
 * @param grade   rise/run (0.05 = 5 %)
 * @param crr     rolling resistance coefficient
 */
export function stepSpeed(v, power, dt, grade = 0, crr = SURFACES.grass.crr, rider = RIDER) {
  const { mass, cda, rho, g } = rider;
  const theta = Math.atan(grade);
  const drive = Math.min(power / Math.max(v, 1.5), mass * 2.5);
  const aero = 0.5 * rho * cda * v * v;
  const rolling = v > 0.01 || drive > 0 ? crr * mass * g * Math.cos(theta) : 0;
  const gravity = mass * g * Math.sin(theta);
  const a = (drive - aero - rolling - gravity) / mass;
  return Math.max(0, v + a * dt);
}

/** Steady-state speed for a power on a given grade (for tests / display). */
export function steadySpeed(power, grade = 0, crr = SURFACES.grass.crr) {
  let v = 5;
  for (let i = 0; i < 20000; i++) v = stepSpeed(v, power, 0.05, grade, crr);
  return v;
}
