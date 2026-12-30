// Copyright 2026 Manuele Caddeo (Vivaldi Cycling)
// SPDX-License-Identifier: Apache-2.0

/**
 * Unified pure-TypeScript cycling physics & DP climb pacing engine.
 *
 * Pure-TypeScript cycling physics & dynamic-programming climb pacing engine:
 * - Zero Node/DOM/SDK dependencies (portable across Node 22+ and edge runtimes).
 * - Exact sin(atan(grade)) / cos(atan(grade)) gravity and normal-force math.
 * - Explicit environment.altitudeM applied uniformly across air density, DP optimizer, and physiology.
 * - Unique climb-index keying and exact DP W' integral computed over optimized climb duration.
 * - Humid air density at altitude using hypsometric pressure (or QFE station pressure),
 *   Magnus-Tetens vapor pressure, and ambient temperature AT altitude (no double lapse rate).
 * - Toggleable altitude VO2max/CP decrement and heat/thermal drift penalty.
 * - Full aero, rolling resistance, system mass, drivetrain efficiency, drafting, and yaw controls.
 * - Baseline-consistent sensitivityHints computed when key defaults are applied.
 */

import {
  BIKE_PROFILES,
  CLIMB_BLOCK_LENGTH_M,
  DEFAULT_DRIVETRAIN_EFF,
  DEFAULT_GEAR_MASS_KG,
  DEFAULT_HUMIDITY_PCT,
  DEFAULT_TEMP_C,
  DEFAULT_WATER_MASS_KG,
  DEFAULT_WIND_MS,
  DP_MIN_WPRIME_J,
  DRAFT_FACTOR,
  ELITE_WPRIME_CAP_WKG,
  FTP_TO_CP_FACTOR,
  GRAVITY,
  PHYSICS_BOUNDS,
  RIDE_CONTEXT_DEFAULT_DRAFT,
  ROAD_SURFACE_CRR,
  SAFETY_DISCLAIMERS,
  SOURCE_URLS,
  TAU_COEFFICIENTS,
  W_PRIME_DEFAULT_J,
  W_PRIME_DEFAULTS,
  type AthleteInput,
  type BikeProfileKey,
  type ClimbInput,
  type EnvironmentInput,
  type EquipmentInput,
  type PacingIntent,
  type ResolvedPhysics,
  type RideContext,
  type RoadSurfaceKey,
  type SafetyDisclaimerPair,
  type SensitivityHint,
} from "./types.ts";

const R_DRY_AIR = 287.058; // J/(kg·K)
const R_WATER_VAPOR = 461.495; // J/(kg·K)
const ISA_P0_PA = 101_325; // Pa
const ISA_T0_K = 288.15; // K
const ISA_LAPSE = 0.0065; // K/m
const ISA_EXP = 5.255876; // g*M / (R*L)
const CLIMB_EFFORT_RACE_FRACTION_OF_MAX = 0.9;
const CLIMB_EFFORT_TEMPO_FLOOR_CP = 0.8;
const CLIMB_EFFORT_COMFORT_FLOOR_CP = 0.75;
const CLIMB_EFFORT_SOLO_TEMPO_FLOOR_CP = 0.76;
const CLIMB_EFFORT_SOLO_COMFORT_FLOOR_CP = 0.65;

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return value < min ? min : value > max ? max : value;
}

function positiveOrFallback(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) && value > 0 ? value : fallback;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

export function formatClimbTimeLabel(totalSeconds: number): string {
  const sec = Math.max(0, Math.round(totalSeconds));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }
  return `${m}:${String(s).padStart(2, "0")}`;
}

// ============================================================================
// ATMOSPHERIC & PHYSIOLOGICAL ENVIRONMENT MODELS
// ============================================================================

/**
 * Hypsometric ISA barometric pressure (Pa) at altitude (m).
 */
export function calculateBarometricPressurePa(altitudeM: number): number {
  const h = clamp(altitudeM, 0, 10_000);
  return ISA_P0_PA * Math.pow(1 - (ISA_LAPSE * h) / ISA_T0_K, ISA_EXP);
}

/**
 * Saturation vapor pressure (Pa) using Magnus-Tetens approximation (Alduchov & Eskridge 1996).
 */
export function calculateSaturationVaporPressurePa(tempC: number): number {
  return 610.94 * Math.exp((17.625 * tempC) / (tempC + 243.04));
}

/**
 * Humid-air density (kg/m³) at ride altitude using ambient temperature AT altitude.
 *
 * `tempC` is ALWAYS treated as the ambient air temperature at `altitudeM`
 * (no sea-level lapse-rate subtraction applied).
 */
export function calculateAirDensity(
  tempC: number,
  altitudeM: number,
  options?: {
    humidityPct?: number;
    barometricPressureHpa?: number | null;
  },
): number {
  const t = clamp(tempC, -40, 60);
  const tK = t + 273.15;
  const rh = clamp(options?.humidityPct ?? DEFAULT_HUMIDITY_PCT, 0, 100) / 100;
  const pressurePa =
    options?.barometricPressureHpa != null && Number.isFinite(options.barometricPressureHpa)
      ? clamp(options.barometricPressureHpa, 400, 1100) * 100
      : calculateBarometricPressurePa(altitudeM);

  const vaporPressurePa = Math.min(pressurePa * 0.5, rh * calculateSaturationVaporPressurePa(t));
  const dryPressurePa = Math.max(100, pressurePa - vaporPressurePa);
  return dryPressurePa / (R_DRY_AIR * tK) + vaporPressurePa / (R_WATER_VAPOR * tK);
}

/**
 * Physiological aerobic power (CP/FTP/VO2max) retention factor at altitude.
 * Based on Wehrlin & Hallen (2006) / Peronnet et al. (1991) trend:
 * - Sea level to 300 m: 1.00 (no meaningful drop).
 * - Non-acclimatized: ~6.3% loss per 1,000 m above 300 m (clamped >= 0.55).
 * - Acclimatized (2–3+ weeks): ~4.0% loss per 1,000 m above 300 m (clamped >= 0.65).
 */
export function calculateAltitudePowerFactor(
  altitudeM: number,
  acclimatized = false,
): number {
  const h = Math.max(0, altitudeM);
  if (h <= 300) return 1.0;
  const ratePer1000m = acclimatized ? 0.04 : 0.063;
  const floor = acclimatized ? 0.65 : 0.55;
  const drop = ((h - 300) / 1000) * ratePer1000m;
  return clamp(1.0 - drop, floor, 1.0);
}

/**
 * Approximate Apparent Temperature / simplified heat stress index (°C)
 * combining ambient temperature and relative humidity (Steadman / humidex inspired).
 */
export function calculateHeatIndexC(tempC: number, humidityPct: number): number {
  const rh = clamp(humidityPct, 0, 100);
  if (tempC < 20) return tempC;
  const eHpa = (calculateSaturationVaporPressurePa(tempC) * rh) / 100 / 100;
  // Steadman shade apparent temperature with wind=0
  const apparent = tempC + 0.33 * eHpa - 4.0;
  return Math.max(tempC, apparent);
}

/**
 * Conservative sustainable power retention factor under heat / thermal drift.
 * - Below 24°C effective heat index: 1.00 (no heat penalty).
 * - Above 24°C: 0.5% per °C of excess heat index, capped at -15% (0.85 floor).
 */
export function calculateHeatPowerFactor(
  tempC: number,
  humidityPct = DEFAULT_HUMIDITY_PCT,
): number {
  const hi = calculateHeatIndexC(tempC, humidityPct);
  if (hi <= 24) return 1.0;
  const drop = (hi - 24) * 0.005;
  return clamp(1.0 - drop, 0.85, 1.0);
}

// ============================================================================
// CORE CYCLING FORCE & VELOCITY SOLVER (EXACT TRIGONOMETRY)
// ============================================================================

export interface VelocityParams {
  cdaM2: number;
  crr: number;
  windMs: number; // + headwind, - tailwind (already yaw-projected if needed)
  gradePct: number; // e.g. 8 for 8%
  totalMassKg: number;
  powerW: number;
  tempC: number;
  altitudeM: number;
  drivetrainEff: number;
  humidityPct?: number;
  barometricPressureHpa?: number | null;
  draftFactor?: number;
}

/**
 * Exact mechanical power required at the pedals (W) for a given ground speed (m/s).
 * Uses exact sin(atan(grade)) and cos(atan(grade)) components.
 */
export function calculatePowerFromSpeed(
  params: Omit<VelocityParams, "powerW"> & { speedMs: number },
): number {
  if (!Number.isFinite(params.totalMassKg) || params.totalMassKg <= 0) {
    throw new RangeError("totalMassKg must be a finite positive number.");
  }
  if (!Number.isFinite(params.drivetrainEff) || params.drivetrainEff <= 0 || params.drivetrainEff > 1) {
    throw new RangeError("drivetrainEff must be a finite number in (0, 1].");
  }
  if (
    !Number.isFinite(params.speedMs) ||
    !Number.isFinite(params.cdaM2) ||
    params.cdaM2 < 0 ||
    !Number.isFinite(params.crr) ||
    params.crr < 0 ||
    !Number.isFinite(params.windMs) ||
    !Number.isFinite(params.gradePct) ||
    !Number.isFinite(params.tempC) ||
    !Number.isFinite(params.altitudeM)
  ) {
    throw new RangeError("Physics parameters for calculatePowerFromSpeed must be finite and non-negative where required.");
  }

  const v = Math.max(0.05, params.speedMs);
  const grade = params.gradePct / 100;
  const theta = Math.atan(grade);
  const sinTheta = Math.sin(theta);
  const cosTheta = Math.cos(theta);

  const density = calculateAirDensity(params.tempC, params.altitudeM, {
    humidityPct: params.humidityPct,
    barometricPressureHpa: params.barometricPressureHpa,
  });
  const effectiveCda = params.cdaM2 * clamp(params.draftFactor ?? 1.0, 0.4, 1.0);
  const weightN = params.totalMassKg * GRAVITY;
  const gravityForce = weightN * sinTheta;
  const rollingForce = weightN * cosTheta * params.crr;
  const airSpeed = v + params.windMs;
  const aeroSign = airSpeed >= 0 ? 1.0 : -1.0;
  const dragForce = aeroSign * 0.5 * effectiveCda * density * airSpeed * airSpeed;
  const wheelPower = (gravityForce + rollingForce + dragForce) * v;
  return Math.max(0, wheelPower / params.drivetrainEff);
}

/**
 * Safeguarded Newton-bisection velocity solver from pedal power (W).
 * Uses exact sin(atan(grade)) / cos(atan(grade)) and humid-air density at altitude.
 * Properly brackets steep descents and strong tailwinds so equilibrium speeds never collapse to 0.1 m/s.
 */
export function solveVelocityFromPower(params: VelocityParams): number {
  if (!Number.isFinite(params.totalMassKg) || params.totalMassKg <= 0) {
    throw new RangeError("totalMassKg must be a finite positive number.");
  }
  if (!Number.isFinite(params.drivetrainEff) || params.drivetrainEff <= 0 || params.drivetrainEff > 1) {
    throw new RangeError("drivetrainEff must be a finite number in (0, 1].");
  }
  if (
    !Number.isFinite(params.powerW) ||
    !Number.isFinite(params.cdaM2) ||
    params.cdaM2 < 0 ||
    !Number.isFinite(params.crr) ||
    params.crr < 0 ||
    !Number.isFinite(params.windMs) ||
    !Number.isFinite(params.gradePct) ||
    !Number.isFinite(params.tempC) ||
    !Number.isFinite(params.altitudeM)
  ) {
    throw new RangeError("Physics parameters for solveVelocityFromPower must be finite and non-negative where required.");
  }

  const grade = params.gradePct / 100;
  const theta = Math.atan(grade);
  const sinTheta = Math.sin(theta);
  const cosTheta = Math.cos(theta);

  const density = calculateAirDensity(params.tempC, params.altitudeM, {
    humidityPct: params.humidityPct,
    barometricPressureHpa: params.barometricPressureHpa,
  });
  const effectiveCda = params.cdaM2 * clamp(params.draftFactor ?? 1.0, 0.4, 1.0);
  const aeroCoeff = 0.5 * effectiveCda * density;
  const weightN = params.totalMassKg * GRAVITY;
  const gravityForce = weightN * sinTheta;
  const rollingForce = weightN * cosTheta * params.crr;
  const wheelPower = Math.max(0, params.drivetrainEff * params.powerW);

  const evalF = (v: number): number => {
    const airV = v + params.windMs;
    const sign = airV >= 0 ? 1.0 : -1.0;
    const drag = sign * aeroCoeff * airV * airV;
    return (drag + rollingForce + gravityForce) * v - wheelPower;
  };

  let lo = 0.1;
  const fLo = evalF(lo);
  if (fLo >= 0) {
    return lo;
  }

  let hi = Math.max(45, Math.abs(params.windMs) + 30);
  let fHi = evalF(hi);
  while (fHi <= 0 && hi < 120) {
    hi = Math.min(120, hi * 1.5);
    fHi = evalF(hi);
  }
  if (fHi <= 0) {
    return hi;
  }

  let velocity = clamp(
    grade > 0.04 ? 3.5 : grade < -0.02 ? 18.0 : 8.0,
    lo,
    hi,
  );
  const MAX_ITER = 64;
  const TOL = 1e-5;

  for (let i = 0; i < MAX_ITER; i++) {
    const f = evalF(velocity);
    if (Math.abs(f) < 1e-7 || hi - lo < TOL) {
      return velocity;
    }

    if (f < 0) {
      lo = velocity;
    } else {
      hi = velocity;
    }

    const dv = 0.005;
    const deriv = (evalF(velocity + dv) - f) / dv;
    let next = NaN;
    if (Number.isFinite(deriv) && Math.abs(deriv) > 1e-12) {
      const newton = velocity - f / deriv;
      if (Number.isFinite(newton) && newton > lo && newton < hi) {
        next = newton;
      }
    }
    if (!Number.isFinite(next)) {
      next = 0.5 * (lo + hi);
    }

    if (Math.abs(next - velocity) < TOL) {
      return next;
    }
    velocity = next;
  }

  return Math.max(0.1, velocity);
}

// ============================================================================
// SHARED GRADE-BINNED NON-CLIMB POWER, DESCENT PHYSICS & ALLOMETRIC SCALING
// ============================================================================

export const GRADE_KNOTS = [-7, -5, -3, -1.5, 0, 2, 4.5] as const;

export const NON_CLIMB_POWER_CURVES: Record<RideContext, Record<PacingIntent, readonly number[]>> = {
  solo_training: {
    comfort: [0.08, 0.09, 0.19, 0.32, 0.47, 0.55, 0.65],
    tempo: [0.10, 0.12, 0.26, 0.44, 0.60, 0.70, 0.81],
    race: [0.12, 0.16, 0.32, 0.52, 0.68, 0.78, 0.90],
    max_effort: [0.14, 0.18, 0.36, 0.56, 0.74, 0.84, 0.96],
  },
  group_granfondo: {
    comfort: [0.12, 0.14, 0.26, 0.42, 0.53, 0.63, 0.75],
    tempo: [0.15, 0.18, 0.32, 0.50, 0.63, 0.73, 0.84],
    race: [0.20, 0.26, 0.42, 0.58, 0.69, 0.79, 0.90],
    max_effort: [0.24, 0.30, 0.46, 0.63, 0.75, 0.85, 0.95],
  },
  competitive_race: {
    comfort: [0.15, 0.18, 0.32, 0.46, 0.55, 0.65, 0.76],
    tempo: [0.22, 0.26, 0.40, 0.56, 0.65, 0.75, 0.86],
    race: [0.34, 0.42, 0.56, 0.68, 0.71, 0.82, 0.93],
    max_effort: [0.38, 0.46, 0.60, 0.72, 0.77, 0.88, 0.98],
  },
};

export const DESCENT_PHYSICS_BY_CONTEXT: Record<
  RideContext,
  { cornerDragPerPct: number; maxCapKmh: number; steepCapKmh: number }
> = {
  solo_training: { cornerDragPerPct: 0.16, maxCapKmh: 52, steepCapKmh: 43 },
  group_granfondo: { cornerDragPerPct: 0.09, maxCapKmh: 58, steepCapKmh: 49 },
  competitive_race: { cornerDragPerPct: 0.06, maxCapKmh: 62, steepCapKmh: 52.5 },
};

export const SURGE_VI_BASE: Record<RideContext, Record<PacingIntent, number>> = {
  solo_training: { comfort: 1.02, tempo: 1.03, race: 1.04, max_effort: 1.05 },
  group_granfondo: { comfort: 1.03, tempo: 1.05, race: 1.07, max_effort: 1.08 },
  competitive_race: { comfort: 1.04, tempo: 1.06, race: 1.09, max_effort: 1.10 },
};

export function interpolateGradePowerFactor(
  gradePct: number,
  rideContext: RideContext,
  intent: PacingIntent,
): number {
  const curve = NON_CLIMB_POWER_CURVES[rideContext][intent];
  if (gradePct <= GRADE_KNOTS[0]) return curve[0];
  const last = GRADE_KNOTS.length - 1;
  if (gradePct >= GRADE_KNOTS[last]) return curve[last];
  for (let i = 0; i < last; i++) {
    const g0 = GRADE_KNOTS[i];
    const g1 = GRADE_KNOTS[i + 1];
    if (gradePct <= g1) {
      const t = (gradePct - g0) / (g1 - g0);
      return curve[i] + t * (curve[i + 1] - curve[i]);
    }
  }
  return curve[last];
}

/**
 * Allometric frontal-area CdA scale relative to a 70 kg reference cyclist:
 * clamp((weightKg / 70)^0.4, 0.85, 1.18). Exact 1.000 at 70 kg.
 */
export function computeAllometricCdaScale(riderWeightKg: number | undefined): number {
  if (riderWeightKg === undefined || !Number.isFinite(riderWeightKg) || riderWeightKg <= 0) {
    return 1.0;
  }
  return clamp(Math.pow(riderWeightKg / 70, 0.4), 0.85, 1.18);
}

/**
 * Gradient-relaxed climb drafting for implicit rideContext defaults:
 * tapers linearly from draftFactor at <= 3.0% up to 1.00 (solo) at >= 6.5%.
 * Explicit caller draftFactor is kept unrelaxed.
 */
export function computeClimbEffectiveDraftFactor(
  gradePct: number,
  draftFactor: number,
  implicitFromRideContext: boolean,
): number {
  if (!implicitFromRideContext || draftFactor >= 0.99 || gradePct <= 3.0) {
    return draftFactor;
  }
  const relax = clamp((gradePct - 3.0) / 3.5, 0, 1);
  return draftFactor + relax * (1.0 - draftFactor);
}

// ============================================================================
// PARAMETER RESOLUTION & TRANSPARENCY
// ============================================================================

export function resolvePhysics(input: {
  environment?: EnvironmentInput;
  equipment?: EquipmentInput;
  riderWeightKg?: number;
  rideContext?: RideContext;
  draftFactor?: number;
  applyAltitudePhysiology?: boolean;
  applyHeatPenalty?: boolean;
}): ResolvedPhysics {
  const defaultsApplied: string[] = [];
  const assumptionsUsed: string[] = [];

  const env = input.environment ?? {};
  const eq = input.equipment ?? {};

  let tempC = DEFAULT_TEMP_C;
  if (env.tempC !== undefined) {
    if (!Number.isFinite(env.tempC)) throw new RangeError("environment.tempC must be a finite number.");
    tempC = clamp(env.tempC, PHYSICS_BOUNDS.tempC.min, PHYSICS_BOUNDS.tempC.max);
  } else {
    defaultsApplied.push(`environment.tempC=${DEFAULT_TEMP_C}°C`);
  }
  assumptionsUsed.push(
    `Ambient air temperature at ride altitude: ${round1(tempC)}°C (no sea-level lapse-rate subtraction applied).`,
  );

  let altitudeM: number | null = null;
  if (env.altitudeM !== undefined) {
    if (!Number.isFinite(env.altitudeM)) throw new RangeError("environment.altitudeM must be a finite number.");
    altitudeM = clamp(env.altitudeM, PHYSICS_BOUNDS.altitudeM.min, PHYSICS_BOUNDS.altitudeM.max);
    assumptionsUsed.push(`Altitude setting applied to air density, DP optimizer, and physiology: ${Math.round(altitudeM)} m.`);
  } else {
    defaultsApplied.push("environment.altitudeM=per-climb startElevationM (or 0 m if unspecified)");
  }

  let humidityPct = DEFAULT_HUMIDITY_PCT;
  if (env.humidityPct !== undefined) {
    if (!Number.isFinite(env.humidityPct)) throw new RangeError("environment.humidityPct must be a finite number.");
    humidityPct = clamp(env.humidityPct, PHYSICS_BOUNDS.humidityPct.min, PHYSICS_BOUNDS.humidityPct.max);
  } else {
    defaultsApplied.push(`environment.humidityPct=${DEFAULT_HUMIDITY_PCT}%`);
  }

  let barometricPressureHpa: number | null = null;
  if (env.barometricPressureHpa !== undefined) {
    if (!Number.isFinite(env.barometricPressureHpa)) {
      throw new RangeError("environment.barometricPressureHpa must be a finite number.");
    }
    barometricPressureHpa = clamp(
      env.barometricPressureHpa,
      PHYSICS_BOUNDS.barometricPressureHpa.min,
      PHYSICS_BOUNDS.barometricPressureHpa.max,
    );
    assumptionsUsed.push(
      `Station/ambient barometric pressure at ride altitude (QFE, not sea-level QNH): ${round1(barometricPressureHpa)} hPa.`,
    );
  }

  let windMs = DEFAULT_WIND_MS;
  if (env.windMs !== undefined) {
    if (!Number.isFinite(env.windMs)) throw new RangeError("environment.windMs must be a finite number.");
    windMs = clamp(env.windMs, PHYSICS_BOUNDS.windMs.min, PHYSICS_BOUNDS.windMs.max);
  } else {
    defaultsApplied.push(`environment.windMs=${DEFAULT_WIND_MS} m/s`);
  }

  let windYawDeg = 0;
  if (env.windYawDeg !== undefined) {
    if (!Number.isFinite(env.windYawDeg)) throw new RangeError("environment.windYawDeg must be a finite number.");
    windYawDeg = clamp(env.windYawDeg, PHYSICS_BOUNDS.windYawDeg.min, PHYSICS_BOUNDS.windYawDeg.max);
  }
  const effectiveHeadwindMs = windMs * Math.cos((windYawDeg * Math.PI) / 180);
  if (windMs !== 0) {
    assumptionsUsed.push(
      `Wind: ${round1(windMs)} m/s at yaw ${round1(windYawDeg)}° → effective headwind ${round1(effectiveHeadwindMs)} m/s.`,
    );
  }

  let bikeProfile: BikeProfileKey = "standard_road_hoods";
  if (eq.bikeProfile !== undefined) {
    if (typeof eq.bikeProfile !== "string" || !Object.hasOwn(BIKE_PROFILES, eq.bikeProfile)) {
      throw new RangeError(`Invalid equipment.bikeProfile '${String(eq.bikeProfile)}'.`);
    }
    bikeProfile = eq.bikeProfile as BikeProfileKey;
  }

  const baseProfileCda: number = BIKE_PROFILES[bikeProfile].cdaM2;
  let cdaWeightScale = 1.0;
  let cdaM2: number = baseProfileCda;
  if (eq.cdaM2 !== undefined && Number.isFinite(eq.cdaM2)) {
    cdaM2 = clamp(eq.cdaM2, PHYSICS_BOUNDS.cdaM2.min, PHYSICS_BOUNDS.cdaM2.max);
  } else if (eq.cdaM2 !== undefined) {
    throw new RangeError("equipment.cdaM2 must be a finite number.");
  } else if (
    input.riderWeightKg !== undefined &&
    Number.isFinite(input.riderWeightKg) &&
    input.riderWeightKg > 0
  ) {
    cdaWeightScale = computeAllometricCdaScale(input.riderWeightKg);
    cdaM2 = round3(baseProfileCda * cdaWeightScale);
  }

  if (eq.bikeProfile === undefined && eq.cdaM2 === undefined) {
    if (Math.abs(cdaWeightScale - 1.0) > 0.0005 && input.riderWeightKg !== undefined) {
      defaultsApplied.push(
        `equipment.bikeProfile=standard_road_hoods (CdA=${cdaM2} m² allometric ×${round3(cdaWeightScale)} for ${round1(input.riderWeightKg)} kg)`,
      );
    } else {
      defaultsApplied.push(
        `equipment.bikeProfile=standard_road_hoods (CdA=${BIKE_PROFILES.standard_road_hoods.cdaM2} m²)`,
      );
    }
  }

  let roadSurface: RoadSurfaceKey = "standard_road_tarmac";
  if (eq.roadSurface !== undefined) {
    if (typeof eq.roadSurface !== "string" || !Object.hasOwn(ROAD_SURFACE_CRR, eq.roadSurface)) {
      throw new RangeError(`Invalid equipment.roadSurface '${String(eq.roadSurface)}'.`);
    }
    roadSurface = eq.roadSurface as RoadSurfaceKey;
  } else if (eq.crr === undefined) {
    defaultsApplied.push(`equipment.roadSurface=standard_road_tarmac (Crr=${ROAD_SURFACE_CRR.standard_road_tarmac})`);
  }

  let crr: number = ROAD_SURFACE_CRR[roadSurface];
  if (eq.crr !== undefined && Number.isFinite(eq.crr)) {
    crr = clamp(eq.crr, PHYSICS_BOUNDS.crr.min, PHYSICS_BOUNDS.crr.max);
  } else if (eq.crr !== undefined) {
    throw new RangeError("equipment.crr must be a finite number.");
  }

  let bikeMassKg: number = BIKE_PROFILES[bikeProfile].bikeMassKg;
  if (eq.bikeMassKg !== undefined && Number.isFinite(eq.bikeMassKg)) {
    bikeMassKg = clamp(eq.bikeMassKg, PHYSICS_BOUNDS.bikeMassKg.min, PHYSICS_BOUNDS.bikeMassKg.max);
  } else if (eq.bikeMassKg !== undefined) {
    throw new RangeError("equipment.bikeMassKg must be a finite number.");
  } else if (!eq.bikeProfile) {
    defaultsApplied.push(`equipment.bikeMassKg=${bikeMassKg} kg`);
  }

  let gearMassKg = DEFAULT_GEAR_MASS_KG;
  if (eq.gearMassKg !== undefined && Number.isFinite(eq.gearMassKg)) {
    gearMassKg = clamp(eq.gearMassKg, PHYSICS_BOUNDS.gearMassKg.min, PHYSICS_BOUNDS.gearMassKg.max);
  } else if (eq.gearMassKg !== undefined) {
    throw new RangeError("equipment.gearMassKg must be a finite number.");
  } else {
    defaultsApplied.push(`equipment.gearMassKg=${DEFAULT_GEAR_MASS_KG} kg`);
  }

  let waterMassKg = DEFAULT_WATER_MASS_KG;
  if (eq.waterMassKg !== undefined && Number.isFinite(eq.waterMassKg)) {
    waterMassKg = clamp(eq.waterMassKg, PHYSICS_BOUNDS.waterMassKg.min, PHYSICS_BOUNDS.waterMassKg.max);
  } else if (eq.waterMassKg !== undefined) {
    throw new RangeError("equipment.waterMassKg must be a finite number.");
  } else {
    defaultsApplied.push(`equipment.waterMassKg=${DEFAULT_WATER_MASS_KG} kg`);
  }

  let drivetrainEff = DEFAULT_DRIVETRAIN_EFF;
  if (eq.drivetrainEff !== undefined && Number.isFinite(eq.drivetrainEff)) {
    drivetrainEff = clamp(eq.drivetrainEff, PHYSICS_BOUNDS.drivetrainEff.min, PHYSICS_BOUNDS.drivetrainEff.max);
  } else if (eq.drivetrainEff !== undefined) {
    throw new RangeError("equipment.drivetrainEff must be a finite number.");
  } else {
    defaultsApplied.push(`equipment.drivetrainEff=${DEFAULT_DRIVETRAIN_EFF}`);
  }

  let rideContext: RideContext = "solo_training";
  if (input.rideContext !== undefined) {
    if (
      typeof input.rideContext !== "string" ||
      !Object.hasOwn(RIDE_CONTEXT_DEFAULT_DRAFT, input.rideContext)
    ) {
      throw new RangeError(`Invalid rideContext '${String(input.rideContext)}'.`);
    }
    rideContext = input.rideContext as RideContext;
  } else {
    defaultsApplied.push("rideContext=solo_training");
  }

  const draftFactorImplicit = input.draftFactor === undefined;
  let draftFactor: number = RIDE_CONTEXT_DEFAULT_DRAFT[rideContext];
  if (input.draftFactor !== undefined && Number.isFinite(input.draftFactor)) {
    draftFactor = clamp(input.draftFactor, PHYSICS_BOUNDS.draftFactor.min, PHYSICS_BOUNDS.draftFactor.max);
  } else if (input.draftFactor !== undefined) {
    throw new RangeError("draftFactor must be a finite number.");
  } else {
    const label =
      rideContext === "solo_training"
        ? "solo"
        : rideContext === "group_granfondo"
          ? "group_granfondo pack default"
          : "competitive_race front-group default";
    defaultsApplied.push(`draftFactor=${draftFactor} (${label})`);
  }

  if (env.acclimatized !== undefined && typeof env.acclimatized !== "boolean") {
    throw new RangeError("environment.acclimatized must be a boolean.");
  }
  const acclimatized = env.acclimatized ?? false;
  const applyAltitudePhysiology = input.applyAltitudePhysiology ?? true;
  const applyHeatPenalty = input.applyHeatPenalty ?? true;

  const cdaNote =
    eq.cdaM2 === undefined && Math.abs(cdaWeightScale - 1.0) > 0.0005 && input.riderWeightKg !== undefined
      ? ` (allometric ×${round3(cdaWeightScale)} from ${baseProfileCda} m² at ${round1(input.riderWeightKg)} kg, ref 70 kg)`
      : "";
  assumptionsUsed.push(
    `Physics constants: g=${GRAVITY} m/s², exact sin/cos(atan(grade)), η=${drivetrainEff}, CdA=${cdaM2} m²${cdaNote}, Crr=${crr}, rideContext=${rideContext}, draft=${draftFactor}, equipment+water=${round2(bikeMassKg + gearMassKg + waterMassKg)} kg.`,
  );
  if (draftFactorImplicit && draftFactor < 0.99) {
    assumptionsUsed.push(
      `Implicit rideContext climb drafting (${draftFactor}) relaxes linearly from 3.0% grade to 1.00 (solo) at >=6.5% grade; pass explicit draftFactor to keep drafting constant across all gradients.`,
    );
  }
  const altitudePhysLabel = !applyAltitudePhysiology
    ? "disabled"
    : acclimatized
      ? "enabled (acclimatized ~4.0%/1000 m above 300 m, floor 0.65)"
      : "enabled (non-acclimatized ~6.3%/1000 m above 300 m)";
  assumptionsUsed.push(
    `Physiological adjustments: altitude decrement ${altitudePhysLabel}, heat penalty ${applyHeatPenalty ? "enabled (0.5%/°C above 24°C heat index, max -15%)" : "disabled"}.`,
  );

  return {
    tempC,
    altitudeM,
    humidityPct,
    barometricPressureHpa,
    windMs,
    effectiveHeadwindMs,
    windYawDeg,
    bikeProfile,
    cdaM2,
    cdaWeightScale,
    roadSurface,
    crr,
    bikeMassKg,
    gearMassKg,
    waterMassKg,
    drivetrainEff,
    rideContext,
    draftFactor,
    draftFactorImplicit,
    applyAltitudePhysiology,
    acclimatized,
    applyHeatPenalty,
    defaultsApplied,
    assumptionsUsed,
  };
}

// ============================================================================
// ATHLETE PARAMS & SKIBA W' BALANCE
// ============================================================================

export function ftpToCp(ftp: number): number {
  return Math.round(ftp / FTP_TO_CP_FACTOR);
}

export function estimateWPrime(ftp: number, weightKg: number): number {
  const wkg = ftp / weightKg;
  if (wkg >= 4.5) {
    if (wkg < ELITE_WPRIME_CAP_WKG) return W_PRIME_DEFAULTS.eliteClimber;
    return W_PRIME_DEFAULTS.elite;
  }
  if (wkg >= 3.5) return W_PRIME_DEFAULTS.trained;
  return W_PRIME_DEFAULTS.amateur;
}

export function getAthleteParams(athlete: AthleteInput): {
  ftp: number;
  weightKg: number;
  cp: number;
  wPrimeJ: number;
  wkg: number;
} {
  if (!athlete || !Number.isFinite(athlete.ftpWatts) || athlete.ftpWatts <= 0) {
    throw new RangeError("athlete.ftpWatts must be a finite positive number.");
  }
  if (!Number.isFinite(athlete.weightKg) || athlete.weightKg <= 0) {
    throw new RangeError("athlete.weightKg must be a finite positive number.");
  }
  if (athlete.cpWatts !== undefined && (!Number.isFinite(athlete.cpWatts) || athlete.cpWatts <= 0)) {
    throw new RangeError("athlete.cpWatts must be a finite positive number.");
  }
  if (athlete.wPrimeJ !== undefined && (!Number.isFinite(athlete.wPrimeJ) || athlete.wPrimeJ <= 0)) {
    throw new RangeError("athlete.wPrimeJ must be a finite positive number.");
  }

  const ftp = athlete.ftpWatts;
  const weightKg = athlete.weightKg;
  const cp = athlete.cpWatts ?? ftpToCp(ftp);
  const wPrimeJ = athlete.wPrimeJ ?? (estimateWPrime(ftp, weightKg) || W_PRIME_DEFAULT_J);
  return { ftp, weightKg, cp, wPrimeJ, wkg: ftp / weightKg };
}

export class WPrimeBalance {
  #wPrimeMax: number;
  #wBalance: number;

  constructor(wPrimeJ: number) {
    this.#wPrimeMax = positiveOrFallback(wPrimeJ, W_PRIME_DEFAULT_J);
    this.#wBalance = this.#wPrimeMax;
  }

  update(powerW: number, cpW: number, durationSec: number, useRecovery = false): void {
    if (
      !Number.isFinite(durationSec) ||
      durationSec <= 0 ||
      !Number.isFinite(powerW) ||
      powerW < 0 ||
      !Number.isFinite(cpW) ||
      cpW <= 0
    ) {
      return;
    }
    if (powerW > cpW) {
      this.#wBalance = Math.max(0, this.#wBalance - (powerW - cpW) * durationSec);
    } else if (useRecovery) {
      const dcp = cpW - powerW;
      const tau = TAU_COEFFICIENTS.base * Math.exp(TAU_COEFFICIENTS.exponent * dcp) + TAU_COEFFICIENTS.offset;
      const recovery = (this.#wPrimeMax - this.#wBalance) * (1 - Math.exp(-durationSec / tau));
      this.#wBalance = Math.min(this.#wPrimeMax, this.#wBalance + recovery);
    }
  }

  deplete(joules: number): void {
    if (joules > 0 && Number.isFinite(joules)) {
      this.#wBalance = Math.max(0, this.#wBalance - joules);
    }
  }

  getBalance(): number {
    return this.#wBalance;
  }

  getPercentage(): number {
    return this.#wPrimeMax > 0 ? (this.#wBalance / this.#wPrimeMax) * 100 : 0;
  }

  getMax(): number {
    return this.#wPrimeMax;
  }
}

// ============================================================================
// PARTIAL DP CLIMB OPTIMIZER
// ============================================================================

export interface DpSegmentPoint {
  distanceKm: number;
  elevationM: number;
  gradientPct: number;
}

export interface DpParams {
  cp: number;
  wPrimeJ: number;
  totalMassKg: number;
  cdaM2: number;
  crr: number;
  tempC: number;
  windMs: number;
  humidityPct: number;
  barometricPressureHpa: number | null;
  drivetrainEff: number;
  draftFactor: number;
  draftFactorImplicit?: boolean;
  /** Explicit altitude override applied uniformly to every segment in DP. */
  altitudeOverrideM: number | null;
  safetyMarginJ?: number;
  minWPrimeJ?: number;
  numWSteps?: number;
  kPerState?: number;
  kGlobal?: number;
  maxPowerJump?: number;
  currentWPrimeJ?: number;
}

interface DPEntry {
  time: number;
  prevW: number;
  prevK: number;
  P: number | null;
  segTime: number;
}

function adaptivePowerGrid(cp: number, gradePct: number, step = 2): number[] {
  let pMin: number;
  let pMax: number;
  if (gradePct >= 5) {
    pMin = Math.floor(0.9 * cp);
    pMax = Math.floor(1.35 * cp);
  } else if (gradePct >= 3) {
    pMin = Math.floor(0.85 * cp);
    pMax = Math.floor(1.3 * cp);
  } else {
    pMin = Math.floor(0.7 * cp);
    pMax = Math.floor(1.2 * cp);
  }
  const lo = Math.max(50, Math.ceil(pMin / step) * step);
  const hi = Math.max(lo, Math.floor(pMax / step) * step);
  const arr: number[] = [];
  for (let p = lo; p <= hi; p += step) arr.push(p);
  return arr;
}

export function dpOptimizePartial(
  points: DpSegmentPoint[],
  p: DpParams,
): {
  profile: number[];
  totalTime: number;
  segTimes: number[];
  wPrimeUsedJ: number;
  timeWeightedMeanPowerW: number;
} | null {
  if (points.length < 2) return null;

  const safety = p.safetyMarginJ ?? 0;
  const minWPrime = p.minWPrimeJ ?? DP_MIN_WPRIME_J;
  const minWPrimeEffective = Math.max(0, minWPrime - safety);
  const wTotal = p.wPrimeJ;
  const wEff = Math.max(0, wTotal - safety);
  const numW = p.numWSteps ?? 200;
  const wSpan = Math.max(1, wEff);
  const wStep = wSpan / numW;
  const kPer = p.kPerState ?? 3;
  const kGlob = p.kGlobal ?? 8;
  const maxJump = p.maxPowerJump ?? 20;

  const blocks: Array<{ distM: number; gradePct: number; altitudeM: number }> = [];
  for (let i = 0; i < points.length - 1; i++) {
    const distM = Math.max(1, Math.round((points[i + 1].distanceKm - points[i].distanceKm) * 1000));
    const gradePct = points[i + 1].gradientPct;
    // Explicit altitude override takes precedence over segment elevation.
    const altitudeM = p.altitudeOverrideM ?? points[i + 1].elevationM ?? points[i].elevationM ?? 0;
    blocks.push({ distM, gradePct, altitudeM });
  }
  const S = blocks.length;
  if (S === 0) return null;

  const powerGrids = blocks.map((b) => adaptivePowerGrid(p.cp, b.gradePct, 2));
  const allPowers = Array.from(new Set(powerGrids.flat())).sort((a, b) => a - b);

  const velLookupBySeg: Array<Map<number, number>> = [];
  for (let s = 0; s < S; s++) {
    const block = blocks[s];
    const blockDraft = computeClimbEffectiveDraftFactor(
      block.gradePct,
      p.draftFactor,
      p.draftFactorImplicit ?? false,
    );
    const lookup = new Map<number, number>();
    for (const pw of allPowers) {
      const v = solveVelocityFromPower({
        cdaM2: p.cdaM2,
        crr: p.crr,
        windMs: p.windMs,
        gradePct: block.gradePct,
        totalMassKg: p.totalMassKg,
        powerW: pw,
        tempC: p.tempC,
        altitudeM: block.altitudeM,
        drivetrainEff: p.drivetrainEff,
        humidityPct: p.humidityPct,
        barometricPressureHpa: p.barometricPressureHpa,
        draftFactor: blockDraft,
      });
      const secPerKm = 1000 / v;
      if (Number.isFinite(secPerKm) && secPerKm < 1e6) {
        lookup.set(pw, secPerKm);
      }
    }
    velLookupBySeg.push(lookup);
  }

  const dp: DPEntry[][][] = Array.from({ length: S + 1 }, () =>
    Array.from({ length: numW + 1 }, () => []),
  );

  const currentW = p.currentWPrimeJ ?? wTotal;
  const currentWEffective = Math.max(0, currentW - safety);
  // Conservative floor prevents granting phantom starting W'
  const startIdx = Math.max(0, Math.min(numW, Math.floor(currentWEffective / wStep)));

  dp[0][startIdx] = [{ time: 0, prevW: -1, prevK: -1, P: null, segTime: 0 }];

  for (let s = 1; s <= S; s++) {
    const { distM } = blocks[s - 1];
    const grid = powerGrids[s - 1];
    const lookup = velLookupBySeg[s - 1];
    for (let wIdx = 0; wIdx <= numW; wIdx++) {
      const entries = dp[s - 1][wIdx];
      if (!entries.length) continue;
      const wStart = wIdx * wStep;
      for (let ek = 0; ek < entries.length; ek++) {
        const prevP = entries[ek].P;
        for (const pwr of grid) {
          if (prevP !== null && Math.abs(pwr - prevP) > maxJump) continue;
          const secPerKm = lookup.get(pwr);
          if (secPerKm === undefined) continue;
          const segTime = (distM / 1000) * secPerKm;
          let wEnd = wStart;
          if (pwr > p.cp) {
            const need = (pwr - p.cp) * segTime;
            wEnd = wStart - need;
            if (need > wStart || wEnd < minWPrimeEffective) continue;
          }
          if (wEnd < minWPrimeEffective) continue;
          // Conservative floor guarantees W' is NEVER rounded upward (no phantom W' leak)
          const wEndIdx = Math.max(0, Math.min(numW, Math.floor(wEnd / wStep)));
          if (wEndIdx * wStep < minWPrimeEffective) continue;
          const bucket = dp[s][wEndIdx];
          const newTime = entries[ek].time + segTime;
          if (bucket.length >= kPer && newTime >= bucket[bucket.length - 1].time) {
            continue;
          }
          bucket.push({ time: newTime, prevW: wIdx, prevK: ek, P: pwr, segTime });
          bucket.sort((a, b) => a.time - b.time);
          if (bucket.length > kPer) bucket.length = kPer;
        }
      }
    }
  }

  const finals: Array<{ time: number; wIdx: number; k: number }> = [];
  for (let wIdx = 0; wIdx <= numW; wIdx++) {
    const bucket = dp[S][wIdx];
    for (let k = 0; k < bucket.length; k++) {
      finals.push({ time: bucket[k].time, wIdx, k });
    }
  }
  if (!finals.length) return null;
  finals.sort((a, b) => a.time - b.time);
  const best = finals.slice(0, kGlob)[0];

  const profile: number[] = [];
  const segTimes: number[] = [];
  let totalTime = 0;
  let weightedPowerSum = 0;
  let wPrimeUsedJ = 0;
  let curW = best.wIdx;
  let curK = best.k;
  for (let s = S; s >= 1; s--) {
    const e = dp[s][curW][curK];
    const pw = e.P ?? p.cp;
    profile.push(pw);
    segTimes.push(e.segTime);
    totalTime += e.segTime;
    weightedPowerSum += pw * e.segTime;
    if (pw > p.cp) {
      wPrimeUsedJ += (pw - p.cp) * e.segTime;
    }
    curW = e.prevW;
    curK = e.prevK;
  }
  profile.reverse();
  segTimes.reverse();
  const timeWeightedMeanPowerW = totalTime > 0 ? weightedPowerSum / totalTime : p.cp;
  return { profile, totalTime, segTimes, wPrimeUsedJ, timeWeightedMeanPowerW };
}

// ============================================================================
// CLIMB TIME, EFFORTS & FULL OPTIMIZATION
// ============================================================================

const MAX_CLIMB_TIME_BLOCKS = 50_000;

export function computeClimbTimeAtConstantPower(
  climb: { lengthKm: number; avgGradientPct: number; startElevationM?: number; gainM: number },
  powerW: number,
  totalMassKg: number,
  physics: ResolvedPhysics,
): number {
  if (!Number.isFinite(climb.lengthKm) || climb.lengthKm <= 0) {
    throw new RangeError("climb.lengthKm must be a finite positive number.");
  }
  if (!Number.isFinite(climb.avgGradientPct) || !Number.isFinite(climb.gainM)) {
    throw new RangeError("climb.avgGradientPct and climb.gainM must be finite numbers.");
  }
  if (!Number.isFinite(powerW) || powerW <= 0) {
    throw new RangeError("powerW must be a finite positive number.");
  }
  if (!Number.isFinite(totalMassKg) || totalMassKg <= 0) {
    throw new RangeError("totalMassKg must be a finite positive number.");
  }

  const lengthM = climb.lengthKm * 1000;
  const blocks = Math.min(
    MAX_CLIMB_TIME_BLOCKS,
    Math.max(3, Math.round(lengthM / CLIMB_BLOCK_LENGTH_M)),
  );
  const blockDistM = lengthM / blocks;
  const baseElev = climb.startElevationM ?? 0;
  const effectiveDraft = computeClimbEffectiveDraftFactor(
    climb.avgGradientPct,
    physics.draftFactor,
    physics.draftFactorImplicit,
  );

  let totalSec = 0;
  for (let i = 0; i < blocks; i++) {
    const frac = (i + 0.5) / blocks;
    const elev = physics.altitudeM ?? (baseElev + climb.gainM * frac);
    const v = solveVelocityFromPower({
      cdaM2: physics.cdaM2,
      crr: physics.crr,
      windMs: physics.effectiveHeadwindMs,
      gradePct: climb.avgGradientPct,
      totalMassKg,
      powerW,
      tempC: physics.tempC,
      altitudeM: elev,
      drivetrainEff: physics.drivetrainEff,
      humidityPct: physics.humidityPct,
      barometricPressureHpa: physics.barometricPressureHpa,
      draftFactor: effectiveDraft,
    });
    totalSec += blockDistM / v;
  }
  return totalSec;
}

function buildClimbProfilePoints(climb: {
  lengthKm: number;
  avgGradientPct: number;
  gainM: number;
  startElevationM?: number;
  startKm?: number;
}): DpSegmentPoint[] {
  const lengthM = climb.lengthKm * 1000;
  const blocks = Math.min(60, Math.max(3, Math.round(lengthM / CLIMB_BLOCK_LENGTH_M)));
  const baseElev = climb.startElevationM ?? 0;
  const startKm = climb.startKm ?? 0;
  const pts: DpSegmentPoint[] = [];
  for (let k = 0; k <= blocks; k++) {
    const frac = k / blocks;
    pts.push({
      distanceKm: startKm + climb.lengthKm * frac,
      elevationM: baseElev + climb.gainM * frac,
      gradientPct: climb.avgGradientPct,
    });
  }
  return pts;
}

function tempoDurationFactor(durationSec: number, rideContext: RideContext): number {
  const minutes = durationSec / 60;
  const [hi, lo] = rideContext === "solo_training" ? [0.87, 0.80] : [0.95, 0.88];
  if (minutes <= 8) return hi;
  if (minutes >= 25) return lo;
  return hi - ((hi - lo) * (minutes - 8)) / (25 - 8);
}

function comfortDurationFactor(durationSec: number, rideContext: RideContext): number {
  const minutes = durationSec / 60;
  const [hi, lo] = rideContext === "solo_training" ? [0.68, 0.65] : [0.82, 0.78];
  if (minutes <= 8) return hi;
  if (minutes >= 25) return lo;
  return hi - ((hi - lo) * (minutes - 8)) / (25 - 8);
}

function lateRaceDurabilityFactor(climbPosFrac: number): number {
  const frac = Math.min(1, Math.max(0, (climbPosFrac - 0.66) / 0.34));
  return 1.0 - 0.04 * frac;
}

export interface EffortTargetResult {
  targetPowerW: number;
  targetWkg: number;
  percentFtp: number;
  percentCp: number;
  wPrimeUsageJ: number;
  wPrimeDepleteFraction: number;
  timeSeconds: number;
  timeLabel: string;
}

export interface ClimbReservePoint {
  wPrimeStartJ: number;
  wPrimeAfterJ: number;
  wPrimePctAfter: number;
}

export type PacingSplitSector = "lower" | "middle" | "upper" | "full";

export interface ClimbPacingSplit {
  sector: PacingSplitSector;
  startKm: number;
  endKm: number;
  lengthKm: number;
  startElevationM: number;
  endElevationM: number;
  midAltitudeM: number;
  avgGradientPct: number;
  airDensityKgM3: number;
  localEffectiveCpW: number;
  targetPowerW: number;
  singleClimbMaxEffortW: number | null;
  estimatedTimeSec: number;
  estimatedTimeLabel: string;
}

export interface ClimbTierGuidance {
  singleClimbTtOrPr: {
    tier: "max_effort" | "race";
    targetPowerW: number;
    timeSeconds: number;
    timeLabel: string;
    wPrimeAfterJ: number;
    rationale: string;
  };
  steadyAerobicThreshold: {
    targetPowerW: number;
    timeSeconds: number;
    timeLabel: string;
    rationale: string;
  };
  multiClimbGranfondo: {
    tier: "race";
    targetPowerW: number;
    timeSeconds: number;
    timeLabel: string;
    wPrimeAfterJ: number;
    rationale: string;
  };
}

export interface ClimbPacingOutputItem {
  index: number;
  name: string;
  lengthKm: number;
  gainM: number;
  avgGradientPct: number;
  category: string;
  startElevationM: number;
  endElevationM: number;
  effectiveMidAltitudeM: number;
  startKm?: number;
  endKm?: number;
  effectiveCpW: number;
  altitudeFactor: number;
  heatFactor: number;
  airDensityKgM3: number;
  heuristicTargetW: number;
  recommendedIntent: PacingIntent;
  recommendedTargetW: number;
  recommendedTimeSec: number;
  recommendedTimeLabel: string;
  workKj: number;
  efforts: {
    comfort: EffortTargetResult;
    tempo: EffortTargetResult;
    race: EffortTargetResult;
    max_effort: EffortTargetResult | null;
  };
  raceReserve: {
    comfort: ClimbReservePoint;
    tempo: ClimbReservePoint;
    race: ClimbReservePoint;
    max_effort: ClimbReservePoint | null;
  };
  pacingSplits: ClimbPacingSplit[];
  tierGuidance: ClimbTierGuidance;
}

export interface OptimizeClimbPacingInput {
  climbs: ClimbInput[];
  athlete: AthleteInput;
  intent?: PacingIntent;
  rideContext?: RideContext;
  environment?: EnvironmentInput;
  equipment?: EquipmentInput;
  draftFactor?: number;
  applyAltitudePhysiology?: boolean;
  applyHeatPenalty?: boolean;
  totalDistanceKm?: number;
}

export interface OptimizeClimbPacingOutput {
  athleteSummary: {
    ftpWatts: number;
    cpWatts: number;
    wPrimeJ: number;
    weightKg: number;
    totalMassKg: number;
    wkg: number;
  };
  intent: PacingIntent;
  rideContext: RideContext;
  totalTimeSec: number;
  totalTimeLabel: string;
  totalClimbTimeSec: number;
  estimatedNonClimbDistanceKm?: number;
  estimatedNonClimbTimeSec?: number;
  estimatedTotalRouteTimeSec?: number;
  estimatedTotalRouteTimeLabel?: string;
  climbs: ClimbPacingOutputItem[];
  assumptionsUsed: string[];
  defaultsApplied: string[];
  sensitivityHints: SensitivityHint[];
  safetyDisclaimer: SafetyDisclaimerPair;
  sourceUrl: string;
}

function buildEffortTarget(
  powerW: number,
  effectiveCp: number,
  nominalFtp: number,
  durationSec: number,
  wPrimeStartJ: number,
  weightKg: number,
  allowBelowCp: boolean,
  exactWPrimeUsageJ?: number,
): EffortTargetResult {
  const rounded = Math.round(powerW);
  const targetPowerW = allowBelowCp ? Math.max(1, rounded) : Math.max(Math.round(effectiveCp), rounded);
  const timeSeconds = Math.max(1, Math.round(durationSec));
  const wPrimeUsageJ =
    exactWPrimeUsageJ !== undefined
      ? Math.max(0, Math.round(exactWPrimeUsageJ))
      : targetPowerW > effectiveCp
        ? Math.round((targetPowerW - effectiveCp) * timeSeconds)
        : 0;
  const wPrimeDepleteFraction =
    wPrimeStartJ > 0 ? round3(Math.min(1, wPrimeUsageJ / wPrimeStartJ)) : 0;
  return {
    targetPowerW,
    targetWkg: round2(targetPowerW / weightKg),
    percentFtp: Math.round((targetPowerW / nominalFtp) * 100),
    percentCp: Math.round((targetPowerW / effectiveCp) * 100),
    wPrimeUsageJ,
    wPrimeDepleteFraction,
    timeSeconds,
    timeLabel: formatClimbTimeLabel(timeSeconds),
  };
}

function computeHeuristicPowerTarget(
  gainM: number,
  avgGradientPct: number,
  wkg: number,
  effectiveCp: number,
  climbNumber: number,
  totalClimbs: number,
): number {
  const estVam = wkg >= 4.5 ? 1400 : wkg >= 3.5 ? 1200 : 1000;
  const estMin = (gainM / estVam) * 60;
  let mult = 0.92;
  if (estMin < 5) mult = 1.12;
  else if (estMin < 10) mult = 1.06;
  else if (estMin < 20) mult = 1.02;
  else if (estMin < 40) mult = 0.97;

  if (avgGradientPct >= 9) mult *= 1.03;
  else if (avgGradientPct >= 7) mult *= 1.01;
  if (climbNumber / Math.max(1, totalClimbs) > 0.7) mult *= 0.97;
  return Math.round(effectiveCp * mult);
}

function formatSigned(value: number): string {
  return value >= 0 ? `+${value}` : String(value);
}

function describeDraftFactor(draftFactor: number): string {
  const rounded = round2(draftFactor);
  if (rounded >= 0.99) return "1.00 (solo)";
  if (Math.abs(rounded - RIDE_CONTEXT_DEFAULT_DRAFT.group_granfondo) < 0.015) return `${rounded.toFixed(2)} (granfondo pack)`;
  if (Math.abs(rounded - DRAFT_FACTOR.two_rider) < 0.015) return `${rounded.toFixed(2)} (two-rider / front group)`;
  if (Math.abs(rounded - DRAFT_FACTOR.small_group) < 0.015) return `${rounded.toFixed(2)} (small group)`;
  if (Math.abs(rounded - DRAFT_FACTOR.peloton) < 0.015) return `${rounded.toFixed(2)} (peloton)`;
  return `${rounded.toFixed(2)} (group draft)`;
}

function computeSensitivityHints(
  climbs: Array<{
    lengthKm: number;
    gainM: number;
    avgGradientPct: number;
    startElevationM: number;
    recommendedTargetW: number;
  }>,
  totalMassKg: number,
  physics: ResolvedPhysics,
  rawEnv: EnvironmentInput | undefined,
  rawEq: EquipmentInput | undefined,
  rawDraft: number | undefined,
): SensitivityHint[] {
  if (climbs.length === 0) return [];
  const hints: SensitivityHint[] = [];
  const sumTime = (altPhysics: ResolvedPhysics, altMassKg = totalMassKg, powerScale = 1.0) =>
    climbs.reduce(
      (acc, c) =>
        acc +
        computeClimbTimeAtConstantPower(
          c,
          Math.max(1, c.recommendedTargetW * powerScale),
          altMassKg,
          altPhysics,
        ),
      0,
    );

  // Use each climb's own recommendedTargetW under constant-power physics so every
  // sensitivity delta is strictly consistent with its own baseline (no scalar avg bias).
  const baselineRecomputed = sumTime(physics, totalMassKg, 1.0);
  if (baselineRecomputed <= 0) return [];

  if (!rawEq?.bikeProfile && rawEq?.cdaM2 === undefined) {
    const aeroMass = totalMassKg - physics.bikeMassKg + BIKE_PROFILES.pro_aero_road.bikeMassKg;
    const aeroCda = round3(BIKE_PROFILES.pro_aero_road.cdaM2 * physics.cdaWeightScale);
    const altTime = sumTime(
      { ...physics, bikeProfile: "pro_aero_road", cdaM2: aeroCda, bikeMassKg: BIKE_PROFILES.pro_aero_road.bikeMassKg },
      aeroMass,
    );
    const delta = Math.round(altTime - baselineRecomputed);
    const deltaPct = round2((delta / baselineRecomputed) * 100);
    if (Math.abs(delta) >= 5) {
      hints.push({
        parameter: "bikeProfile",
        defaultUsed: `standard_road_hoods (CdA ${physics.cdaM2}, 8.0 kg)`,
        alternativeTested: `pro_aero_road (CdA ${aeroCda}, 6.8 kg)`,
        timeDeltaSec: delta,
        timeDeltaPct: deltaPct,
        powerDeltaW: 0,
        message: `Climb-only delta: switching from default road bike (hoods) to pro aero road changes total climb time by ${formatSigned(delta)}s (${formatSigned(deltaPct)}%).`,
      });
    }
  }

  if (!rawEq?.roadSurface && rawEq?.crr === undefined) {
    const altTime = sumTime({
      ...physics,
      roadSurface: "rough_tarmac_chipseal",
      crr: ROAD_SURFACE_CRR.rough_tarmac_chipseal,
    });
    const delta = Math.round(altTime - baselineRecomputed);
    const deltaPct = round2((delta / baselineRecomputed) * 100);
    if (Math.abs(delta) >= 3) {
      hints.push({
        parameter: "roadSurface",
        defaultUsed: `standard_road_tarmac (Crr ${ROAD_SURFACE_CRR.standard_road_tarmac})`,
        alternativeTested: `rough_tarmac_chipseal (Crr ${ROAD_SURFACE_CRR.rough_tarmac_chipseal})`,
        timeDeltaSec: delta,
        timeDeltaPct: deltaPct,
        powerDeltaW: 0,
        message:
          delta >= 0
            ? `Climb-only delta: rough tarmac / chipseal increases total climb time by +${delta}s (+${deltaPct}%).`
            : `Climb-only delta: rough tarmac / chipseal changes total climb time by ${formatSigned(delta)}s (${formatSigned(deltaPct)}%).`,
      });
    }
  }

  if (rawEnv?.tempC === undefined && physics.applyHeatPenalty) {
    const hotFactor = calculateHeatPowerFactor(32, physics.humidityPct);
    const hotTime = sumTime({ ...physics, tempC: 32 }, totalMassKg, hotFactor);
    const avgBaseW = climbs.reduce((acc, c) => acc + c.recommendedTargetW, 0) / climbs.length;
    const avgHotW =
      climbs.reduce((acc, c) => acc + Math.max(1, c.recommendedTargetW * hotFactor), 0) /
      climbs.length;
    const powerDeltaW = Math.round(avgHotW - avgBaseW);
    const delta = Math.round(hotTime - baselineRecomputed);
    const deltaPct = round2((delta / baselineRecomputed) * 100);
    hints.push({
      parameter: "tempC",
      defaultUsed: `${DEFAULT_TEMP_C}°C ambient`,
      alternativeTested: "32°C hot summer ride",
      timeDeltaSec: delta,
      timeDeltaPct: deltaPct,
      powerDeltaW,
      message: `Climb-only delta: at 32°C ambient (with heat penalty active), sustainable total climb time shifts by ${formatSigned(delta)}s (${formatSigned(powerDeltaW)} W avg).`,
    });
  }

  if (physics.draftFactor >= 0.99) {
    if (rawDraft === undefined) {
      const altTime = sumTime({
        ...physics,
        draftFactor: DRAFT_FACTOR.small_group,
        draftFactorImplicit: false,
      });
      const delta = Math.round(altTime - baselineRecomputed);
      const deltaPct = round2((delta / baselineRecomputed) * 100);
      if (Math.abs(delta) >= 3) {
        hints.push({
          parameter: "draftFactor",
          defaultUsed: "1.00 (solo)",
          alternativeTested: "0.65 (small group)",
          timeDeltaSec: delta,
          timeDeltaPct: deltaPct,
          powerDeltaW: 0,
          message:
            delta <= 0
              ? `Climb-only delta: drafting in a small group (0.65 vs 1.00 solo) saves ${Math.abs(delta)}s (${round2((Math.abs(delta) / baselineRecomputed) * 100)}%) on climbs (flat/valley savings are larger).`
              : `Climb-only delta: drafting in a small group changes total climb time by ${formatSigned(delta)}s (${formatSigned(deltaPct)}%).`,
        });
      }
    }
  } else {
    const soloTime = sumTime({ ...physics, draftFactor: DRAFT_FACTOR.solo });
    const delta = Math.round(soloTime - baselineRecomputed);
    const deltaPct = round2((delta / baselineRecomputed) * 100);
    if (Math.abs(delta) >= 1) {
      const activeDesc = describeDraftFactor(physics.draftFactor);
      hints.push({
        parameter: "draftFactor",
        defaultUsed: activeDesc,
        alternativeTested: "1.00 (solo)",
        timeDeltaSec: delta,
        timeDeltaPct: deltaPct,
        powerDeltaW: 0,
        message: `Climb-only delta: riding solo (1.00 vs ${activeDesc}) changes total climb time by ${formatSigned(delta)}s (${formatSigned(deltaPct)}%; flat/valley solo penalty is larger).`,
      });
    }
  }

  return hints;
}

const CLIMB_CAT_TH = {
  HC: { gain: 1000, len: 14, avg: 7 },
  C1: { gain: 700, len: 12, avg: 6 },
  C2: { gain: 600, len: 8, avg: 6 },
  C3: { gain: 350, len: 5, avg: 5 },
  C4S: { gain: 200, len: 2.5, avg: 4 },
  C4B: { gain: 100, len: 1.2, avg: 7 },
} as const;
const CLIMB_CAT_ORDER = ["Cat 4", "Cat 3", "Cat 2", "Cat 1", "HC"] as const;

function pass2of3(t: { gain: number; len: number; avg: number }, lenKm: number, gainM: number, avg: number): boolean {
  let c = 0;
  if (gainM >= t.gain) c++;
  if (lenKm >= t.len) c++;
  if (avg >= t.avg) c++;
  return c >= 2;
}

/**
 * Multi-threshold climb difficulty classifier (HC / Cat 1..4 / Unclassified).
 */
export function classifyClimb(
  lengthKm: number,
  gainM: number,
  avgGradientPctOverride?: number,
): string {
  const avg =
    avgGradientPctOverride !== undefined && Number.isFinite(avgGradientPctOverride)
      ? avgGradientPctOverride
      : Number.isFinite(lengthKm) && lengthKm > 0
        ? gainM / (lengthKm * 10)
        : 0;
  let base = "Unclassified";
  if (pass2of3(CLIMB_CAT_TH.HC, lengthKm, gainM, avg)) base = "HC";
  else if (pass2of3(CLIMB_CAT_TH.C1, lengthKm, gainM, avg)) base = "Cat 1";
  else if (pass2of3(CLIMB_CAT_TH.C2, lengthKm, gainM, avg)) base = "Cat 2";
  else if (pass2of3(CLIMB_CAT_TH.C3, lengthKm, gainM, avg)) base = "Cat 3";
  else if (pass2of3(CLIMB_CAT_TH.C4S, lengthKm, gainM, avg)) base = "Cat 4";
  else if (pass2of3(CLIMB_CAT_TH.C4B, lengthKm, gainM, avg)) base = "Cat 4";
  else if (lengthKm < 1.2 && avg >= 12 && gainM >= 80) base = "Cat 4";

  if (base === "Unclassified" || base === "HC") return base;
  if (avg >= 9.5) {
    const idx = CLIMB_CAT_ORDER.indexOf(base as (typeof CLIMB_CAT_ORDER)[number]);
    if (idx >= 0) return CLIMB_CAT_ORDER[Math.min(idx + 1, CLIMB_CAT_ORDER.length - 1)];
  }
  return base;
}

function computeInterClimbTransition(params: {
  gapKm: number;
  prevEndElevM: number;
  nextStartElevM: number;
  effectiveCp: number;
  totalMassKg: number;
  intent: PacingIntent;
  physics: ResolvedPhysics;
}): { powerW: number; durationSec: number } {
  const gradePct =
    params.gapKm > 0.1
      ? clamp(((params.nextStartElevM - params.prevEndElevM) / (params.gapKm * 1000)) * 100, -8, 2)
      : 0;
  const rideContext = params.physics.rideContext;
  const descCfg = DESCENT_PHYSICS_BY_CONTEXT[rideContext];
  const powerFactor = interpolateGradePowerFactor(gradePct, rideContext, params.intent);
  const powerW = Math.max(1, Math.round(params.effectiveCp * powerFactor));
  const midAlt =
    params.physics.altitudeM ?? Math.max(0, 0.5 * (params.prevEndElevM + params.nextStartElevM));
  const descRelax = gradePct < -1 ? clamp((-gradePct - 1) / 4, 0, 1) : 0;
  const segDraft = params.physics.draftFactor + descRelax * (1.0 - params.physics.draftFactor);
  const segCda =
    gradePct < -2
      ? params.physics.cdaM2 * (1 + descCfg.cornerDragPerPct * Math.min(10, -gradePct - 2))
      : params.physics.cdaM2;
  const vMs = solveVelocityFromPower({
    cdaM2: segCda,
    crr: params.physics.crr,
    windMs: params.physics.effectiveHeadwindMs,
    gradePct,
    totalMassKg: params.totalMassKg,
    powerW,
    tempC: params.physics.tempC,
    altitudeM: midAlt,
    drivetrainEff: params.physics.drivetrainEff,
    humidityPct: params.physics.humidityPct,
    barometricPressureHpa: params.physics.barometricPressureHpa,
    draftFactor: segDraft,
  });
  let descentCapKmh = descCfg.maxCapKmh;
  if (gradePct < -4) {
    const steepFrac = clamp((-gradePct - 4) / 3.5, 0, 1);
    descentCapKmh = descCfg.maxCapKmh - steepFrac * (descCfg.maxCapKmh - descCfg.steepCapKmh);
  }
  const speedKmh = Math.max(12, Math.min(vMs * 3.6, descentCapKmh));
  return {
    powerW,
    durationSec: (params.gapKm / speedKmh) * 3600,
  };
}

export function optimizeClimbPacing(input: OptimizeClimbPacingInput): OptimizeClimbPacingOutput {
  if (!Array.isArray(input.climbs) || input.climbs.length === 0) {
    throw new RangeError("climbs must be a non-empty array.");
  }
  if (input.totalDistanceKm !== undefined && (!Number.isFinite(input.totalDistanceKm) || input.totalDistanceKm <= 0)) {
    throw new RangeError("totalDistanceKm must be a finite positive number.");
  }
  const athlete = getAthleteParams(input.athlete);
  const intent: PacingIntent = input.intent ?? "race";
  const physics = resolvePhysics({
    environment: input.environment,
    equipment: input.equipment,
    riderWeightKg: athlete.weightKg,
    rideContext: input.rideContext,
    draftFactor: input.draftFactor,
    applyAltitudePhysiology: input.applyAltitudePhysiology,
    applyHeatPenalty: input.applyHeatPenalty,
  });

  const totalMassKg = athlete.weightKg + physics.bikeMassKg + physics.gearMassKg + physics.waterMassKg;

  // Normalize climbs with unique 1-based index (never keyed by gainM/lengthKm).
  const normalized = input.climbs.map((c, idx) => {
    if (!c || !Number.isFinite(c.lengthKm) || c.lengthKm <= 0) {
      throw new RangeError(`climbs[${idx}].lengthKm must be a finite positive number.`);
    }
    if (!Number.isFinite(c.gainM) || c.gainM <= 0) {
      throw new RangeError(`climbs[${idx}].gainM must be a finite positive number.`);
    }
    if (c.avgGradientPct !== undefined && (!Number.isFinite(c.avgGradientPct) || c.avgGradientPct <= 0)) {
      throw new RangeError(`climbs[${idx}].avgGradientPct must be a finite positive number.`);
    }
    if (c.startElevationM !== undefined && !Number.isFinite(c.startElevationM)) {
      throw new RangeError(`climbs[${idx}].startElevationM must be a finite number.`);
    }
    if (c.startKm !== undefined && (!Number.isFinite(c.startKm) || c.startKm < 0)) {
      throw new RangeError(`climbs[${idx}].startKm must be a finite non-negative number.`);
    }
    if (c.endKm !== undefined && (!Number.isFinite(c.endKm) || c.endKm < 0)) {
      throw new RangeError(`climbs[${idx}].endKm must be a finite non-negative number.`);
    }
    if (c.startKm !== undefined && c.endKm !== undefined && c.endKm < c.startKm) {
      throw new RangeError(
        `climbs[${idx}].endKm (${c.endKm}) must be >= climbs[${idx}].startKm (${c.startKm}).`,
      );
    }

    const lengthKm = Math.max(0.1, c.lengthKm);
    const gainM = Math.max(1, c.gainM);
    const impliedGradientPct = (gainM / (lengthKm * 1000)) * 100;
    const isRoundedMatch =
      c.avgGradientPct !== undefined && Math.abs(c.avgGradientPct - impliedGradientPct) <= 0.15;
    const avgGradientPct =
      c.avgGradientPct !== undefined && !isRoundedMatch ? c.avgGradientPct : impliedGradientPct;
    const name = c.name?.trim() || `Climb ${idx + 1}`;
    if (
      c.avgGradientPct !== undefined &&
      !isRoundedMatch &&
      Math.abs(c.avgGradientPct - impliedGradientPct) / Math.max(0.1, impliedGradientPct) > 0.2
    ) {
      physics.assumptionsUsed.push(
        `Caveat: '${name}' explicit avgGradientPct (${round2(c.avgGradientPct)}%) diverges >20% from gainM/(lengthKm*10) (${round2(impliedGradientPct)}%); explicit avgGradientPct used consistently for pacing and classification.`,
      );
    }
    const startElevationM = c.startElevationM !== undefined ? c.startElevationM : physics.altitudeM ?? 0;
    const category =
      typeof c.category === "string" && c.category.trim()
        ? c.category.trim()
        : classifyClimb(lengthKm, gainM, isRoundedMatch ? undefined : c.avgGradientPct);
    const sectorElevationsM =
      Array.isArray(c.sectorElevationsM) &&
      c.sectorElevationsM.length === 4 &&
      c.sectorElevationsM.every((v) => typeof v === "number" && Number.isFinite(v))
        ? (c.sectorElevationsM as readonly [number, number, number, number])
        : undefined;
    return {
      index: idx + 1,
      name,
      lengthKm: round2(lengthKm),
      rawLengthKm: lengthKm,
      gainM: Math.round(gainM),
      rawGainM: gainM,
      avgGradientPct: round2(avgGradientPct),
      rawAvgGradientPct: avgGradientPct,
      category,
      startElevationM: Math.round(startElevationM),
      rawStartElevationM: startElevationM,
      startKm: c.startKm,
      endKm: c.endKm,
      sectorElevationsM,
    };
  });

  // First pass: compute unique-index heuristic targets & climb-start W' balances
  const heuristicByIndex = new Map<number, number>();
  const wStartByIndex = new Map<number, number>();
  const wBalHeuristic = new WPrimeBalance(athlete.wPrimeJ);
  const haveStarts = normalized.every((c) => c.startKm !== undefined && Number.isFinite(c.startKm));
  let cursorKm = 0;
  let prevEndElevHeur: number | null = null;

  for (const climb of normalized) {
    const physicsClimb = {
      lengthKm: climb.rawLengthKm,
      gainM: climb.rawGainM,
      avgGradientPct: climb.rawAvgGradientPct,
      startElevationM: climb.rawStartElevationM,
    };
    const midAlt = physics.altitudeM ?? climb.rawStartElevationM + climb.rawGainM * 0.5;
    const altFactor = physics.applyAltitudePhysiology
      ? calculateAltitudePowerFactor(midAlt, physics.acclimatized)
      : 1.0;
    const heatFactor = physics.applyHeatPenalty ? calculateHeatPowerFactor(physics.tempC, physics.humidityPct) : 1.0;
    const effectiveCp = Math.max(
      1,
      Math.min(Math.round(athlete.cp), Math.round(athlete.cp * altFactor * heatFactor)),
    );

    if (haveStarts) {
      const gapKm = Math.max(0, (climb.startKm as number) - cursorKm);
      if (gapKm > 0.1) {
        const tr = computeInterClimbTransition({
          gapKm,
          prevEndElevM: prevEndElevHeur ?? climb.rawStartElevationM,
          nextStartElevM: climb.rawStartElevationM,
          effectiveCp,
          totalMassKg,
          intent,
          physics,
        });
        wBalHeuristic.update(tr.powerW, effectiveCp, tr.durationSec, true);
      }
      cursorKm = climb.endKm ?? (climb.startKm as number) + climb.rawLengthKm;
      prevEndElevHeur = climb.rawStartElevationM + climb.rawGainM;
    } else if (climb.index > 1) {
      const tr = computeInterClimbTransition({
        gapKm: 5,
        prevEndElevM: climb.rawStartElevationM,
        nextStartElevM: climb.rawStartElevationM,
        effectiveCp,
        totalMassKg,
        intent,
        physics,
      });
      wBalHeuristic.update(tr.powerW, effectiveCp, tr.durationSec, true);
    }

    wStartByIndex.set(climb.index, wBalHeuristic.getBalance());
    // Keyed strictly by unique 1-based climb.index.
    const heurW = computeHeuristicPowerTarget(
      climb.rawGainM,
      climb.rawAvgGradientPct,
      athlete.wkg,
      effectiveCp,
      climb.index,
      normalized.length,
    );
    heuristicByIndex.set(climb.index, heurW);

    const estSec = computeClimbTimeAtConstantPower(physicsClimb, heurW, totalMassKg, physics);
    wBalHeuristic.update(heurW, effectiveCp, estSec, false);
  }

  // Second pass: per-climb DP + 4-intent effort targets.
  // Track max_effort W' sequentially so Pass 2 DP start and Pass 3 raceReserve.max_effort match EXACTLY.
  const comfortW = new Map<number, number>();
  const tempoW = new Map<number, number>();
  const raceW = new Map<number, number>();
  const maxW = new Map<number, number | null>();

  const comfortDur = new Map<number, number>();
  const tempoDur = new Map<number, number>();
  const raceDur = new Map<number, number>();
  const maxDur = new Map<number, number>();
  const maxExactUsedJ = new Map<number, number>();

  const wBalMaxEffort = new WPrimeBalance(athlete.wPrimeJ);
  let maxCursorKm = 0;
  let prevEndElevMax: number | null = null;

  const climbPlans = normalized.map((climb) => {
    const physicsClimb = {
      lengthKm: climb.rawLengthKm,
      gainM: climb.rawGainM,
      avgGradientPct: climb.rawAvgGradientPct,
      startElevationM: climb.rawStartElevationM,
    };
    const midAlt = physics.altitudeM ?? climb.rawStartElevationM + climb.rawGainM * 0.5;
    const altFactor = physics.applyAltitudePhysiology
      ? calculateAltitudePowerFactor(midAlt, physics.acclimatized)
      : 1.0;
    const heatFactor = physics.applyHeatPenalty ? calculateHeatPowerFactor(physics.tempC, physics.humidityPct) : 1.0;
    const effectiveCp = Math.max(
      1,
      Math.min(Math.round(athlete.cp), Math.round(athlete.cp * altFactor * heatFactor)),
    );
    const airDensityKgM3 = calculateAirDensity(physics.tempC, midAlt, {
      humidityPct: physics.humidityPct,
      barometricPressureHpa: physics.barometricPressureHpa,
    });

    if (haveStarts) {
      const gapKm = Math.max(0, (climb.startKm as number) - maxCursorKm);
      if (gapKm > 0.1) {
        const tr = computeInterClimbTransition({
          gapKm,
          prevEndElevM: prevEndElevMax ?? climb.rawStartElevationM,
          nextStartElevM: climb.rawStartElevationM,
          effectiveCp,
          totalMassKg,
          intent: "max_effort",
          physics,
        });
        wBalMaxEffort.update(tr.powerW, effectiveCp, tr.durationSec, true);
      }
      maxCursorKm = climb.endKm ?? (climb.startKm as number) + climb.rawLengthKm;
      prevEndElevMax = climb.rawStartElevationM + climb.rawGainM;
    } else if (climb.index > 1) {
      const tr = computeInterClimbTransition({
        gapKm: 5,
        prevEndElevM: climb.rawStartElevationM,
        nextStartElevM: climb.rawStartElevationM,
        effectiveCp,
        totalMassKg,
        intent: "max_effort",
        physics,
      });
      wBalMaxEffort.update(tr.powerW, effectiveCp, tr.durationSec, true);
    }

    const wPrimeStartHeuristic = wStartByIndex.get(climb.index) ?? athlete.wPrimeJ;
    const wPrimeStartMax = wBalMaxEffort.getBalance();
    const profilePoints = buildClimbProfilePoints(physicsClimb);

    // Pass explicit altitudeOverrideM into DP so ambient altitude override is uniform.
    const dpResult = dpOptimizePartial(profilePoints, {
      cp: effectiveCp,
      wPrimeJ: athlete.wPrimeJ,
      totalMassKg,
      cdaM2: physics.cdaM2,
      crr: physics.crr,
      tempC: physics.tempC,
      windMs: physics.effectiveHeadwindMs,
      humidityPct: physics.humidityPct,
      barometricPressureHpa: physics.barometricPressureHpa,
      drivetrainEff: physics.drivetrainEff,
      draftFactor: physics.draftFactor,
      draftFactorImplicit: physics.draftFactorImplicit,
      altitudeOverrideM: physics.altitudeM,
      minWPrimeJ: DP_MIN_WPRIME_J,
      currentWPrimeJ: wPrimeStartMax,
    });

    let maxEffortTarget: EffortTargetResult | null = null;
    if (dpResult && dpResult.profile.length > 0) {
      // Compute time-weighted average power and exact DP W' integral over optimized duration.
      const optimizedTimeSec = Math.max(1, dpResult.totalTime);
      maxEffortTarget = buildEffortTarget(
        dpResult.timeWeightedMeanPowerW,
        effectiveCp,
        athlete.ftp,
        optimizedTimeSec,
        wPrimeStartMax,
        athlete.weightKg,
        false,
        dpResult.wPrimeUsedJ,
      );
      maxExactUsedJ.set(climb.index, dpResult.wPrimeUsedJ);
      wBalMaxEffort.deplete(dpResult.wPrimeUsedJ);
    }

    const timeAtFtpSec = computeClimbTimeAtConstantPower(
      physicsClimb,
      Math.max(1, athlete.ftp * altFactor * heatFactor),
      totalMassKg,
      physics,
    );
    const posFrac = normalized.length > 0 ? climb.index / normalized.length : 1;

    const comfortFloorCp =
      physics.rideContext === "solo_training"
        ? CLIMB_EFFORT_SOLO_COMFORT_FLOOR_CP
        : CLIMB_EFFORT_COMFORT_FLOOR_CP;
    const tempoFloorCp =
      physics.rideContext === "solo_training"
        ? CLIMB_EFFORT_SOLO_TEMPO_FLOOR_CP
        : CLIMB_EFFORT_TEMPO_FLOOR_CP;
    const comfortRaw = effectiveCp * comfortDurationFactor(timeAtFtpSec, physics.rideContext);
    const tempoRaw =
      effectiveCp * tempoDurationFactor(timeAtFtpSec, physics.rideContext) * lateRaceDurabilityFactor(posFrac);

    let comfortPower = Math.max(
      Math.min(Math.round(effectiveCp * comfortFloorCp), effectiveCp - 2),
      Math.min(Math.round(comfortRaw), effectiveCp - 2),
    );
    let tempoPower = Math.max(
      Math.min(Math.round(effectiveCp * tempoFloorCp), effectiveCp - 1),
      Math.min(Math.round(tempoRaw), effectiveCp - 1),
    );
    if (tempoPower <= comfortPower) tempoPower = Math.min(effectiveCp - 1, comfortPower + 1);

    const racePower =
      maxEffortTarget != null
        ? Math.min(
            maxEffortTarget.targetPowerW - 1,
            Math.max(
              tempoPower + 1,
              Math.round(maxEffortTarget.targetPowerW * CLIMB_EFFORT_RACE_FRACTION_OF_MAX),
            ),
          )
        : Math.max(tempoPower + 1, Math.round(effectiveCp * 0.96));

    // Re-ensure strict ordering comfort < tempo < race (< max_effort when feasible)
    comfortPower = Math.max(1, Math.min(comfortPower, tempoPower - 1));
    tempoPower = Math.max(comfortPower + 1, Math.min(tempoPower, racePower - 1));

    const comfortTimeSec = computeClimbTimeAtConstantPower(physicsClimb, comfortPower, totalMassKg, physics);
    const tempoTimeSec = computeClimbTimeAtConstantPower(physicsClimb, tempoPower, totalMassKg, physics);
    const raceTimeSec = computeClimbTimeAtConstantPower(physicsClimb, racePower, totalMassKg, physics);

    const comfort = buildEffortTarget(
      comfortPower,
      effectiveCp,
      athlete.ftp,
      comfortTimeSec,
      wPrimeStartHeuristic,
      athlete.weightKg,
      true,
    );
    const tempo = buildEffortTarget(
      tempoPower,
      effectiveCp,
      athlete.ftp,
      tempoTimeSec,
      wPrimeStartHeuristic,
      athlete.weightKg,
      true,
    );
    const race = buildEffortTarget(
      racePower,
      effectiveCp,
      athlete.ftp,
      raceTimeSec,
      wPrimeStartHeuristic,
      athlete.weightKg,
      true,
    );

    if (!dpResult) {
      wBalMaxEffort.update(race.targetPowerW, effectiveCp, race.timeSeconds, false);
    }

    comfortW.set(climb.index, comfort.targetPowerW);
    tempoW.set(climb.index, tempo.targetPowerW);
    raceW.set(climb.index, race.targetPowerW);
    maxW.set(climb.index, maxEffortTarget?.targetPowerW ?? null);

    comfortDur.set(climb.index, comfort.timeSeconds);
    tempoDur.set(climb.index, tempo.timeSeconds);
    raceDur.set(climb.index, race.timeSeconds);
    maxDur.set(climb.index, maxEffortTarget?.timeSeconds ?? race.timeSeconds);

    return {
      climb,
      midAlt: Math.round(midAlt),
      effectiveCp,
      altFactor: round3(altFactor),
      heatFactor: round3(heatFactor),
      airDensityKgM3: round3(airDensityKgM3),
      heuristicTargetW: heuristicByIndex.get(climb.index) ?? race.targetPowerW,
      efforts: { comfort, tempo, race, max_effort: maxEffortTarget },
    };
  });

  // Third pass: independent per-intent whole-race W' reserve trajectories
  const simulateReserves = (
    wattsMap: Map<number, number>,
    durMap: Map<number, number>,
    simIntent: PacingIntent,
    exactUsedMap?: Map<number, number>,
  ) => {
    const wBal = new WPrimeBalance(athlete.wPrimeJ);
    const out = new Map<number, ClimbReservePoint>();
    let curKm = 0;
    let prevEndElev: number | null = null;
    for (const plan of climbPlans) {
      const c = plan.climb;
      if (haveStarts) {
        const gapKm = Math.max(0, (c.startKm as number) - cursorKmOr(curKm));
        if (gapKm > 0.1) {
          const tr = computeInterClimbTransition({
            gapKm,
            prevEndElevM: prevEndElev ?? c.rawStartElevationM,
            nextStartElevM: c.rawStartElevationM,
            effectiveCp: plan.effectiveCp,
            totalMassKg,
            intent: simIntent,
            physics,
          });
          wBal.update(tr.powerW, plan.effectiveCp, tr.durationSec, true);
        }
        curKm = c.endKm ?? (c.startKm as number) + c.rawLengthKm;
        prevEndElev = c.rawStartElevationM + c.rawGainM;
      } else if (c.index > 1) {
        const tr = computeInterClimbTransition({
          gapKm: 5,
          prevEndElevM: c.rawStartElevationM,
          nextStartElevM: c.rawStartElevationM,
          effectiveCp: plan.effectiveCp,
          totalMassKg,
          intent: simIntent,
          physics,
        });
        wBal.update(tr.powerW, plan.effectiveCp, tr.durationSec, true);
      }
      const startJ = wBal.getBalance();
      const exactUsed = exactUsedMap?.get(c.index);
      if (exactUsed !== undefined) {
        wBal.deplete(exactUsed);
      } else {
        const pw = wattsMap.get(c.index) ?? plan.effectiveCp;
        const dur = durMap.get(c.index) ?? 600;
        wBal.update(pw, plan.effectiveCp, dur, false);
      }
      out.set(c.index, {
        wPrimeStartJ: Math.round(startJ),
        wPrimeAfterJ: Math.round(wBal.getBalance()),
        wPrimePctAfter: Math.round(wBal.getPercentage()),
      });
    }
    return out;
  };

  const cursorKmOr = (v: number) => v;
  const maxWattsFilled = new Map<number, number>();
  for (const plan of climbPlans) {
    maxWattsFilled.set(plan.climb.index, maxW.get(plan.climb.index) ?? raceW.get(plan.climb.index) ?? plan.effectiveCp);
  }

  const consRes = simulateReserves(comfortW, comfortDur, "comfort");
  const tempoRes = simulateReserves(tempoW, tempoDur, "tempo");
  const raceRes = simulateReserves(raceW, raceDur, "race");
  const maxRes = simulateReserves(maxWattsFilled, maxDur, "max_effort", maxExactUsedJ);

  const climbsOut: ClimbPacingOutputItem[] = climbPlans.map((plan) => {
    const idx = plan.climb.index;
    const selected =
      intent === "max_effort" && plan.efforts.max_effort
        ? plan.efforts.max_effort
        : intent === "comfort"
          ? plan.efforts.comfort
          : intent === "tempo"
            ? plan.efforts.tempo
            : plan.efforts.race;
    const effectiveIntent: PacingIntent =
      intent === "max_effort" && !plan.efforts.max_effort ? "race" : intent;

    const resolvedStartKm =
      plan.climb.startKm !== undefined ? round2(plan.climb.startKm) : undefined;
    const resolvedEndKm =
      plan.climb.endKm !== undefined
        ? round2(plan.climb.endKm)
        : resolvedStartKm !== undefined
          ? round2(resolvedStartKm + plan.climb.rawLengthKm)
          : undefined;
    const endElevationM = plan.climb.startElevationM + plan.climb.gainM;
    const workKj = Math.round((selected.targetPowerW * selected.timeSeconds) / 1000);
    const reserveComfort = consRes.get(idx) ?? { wPrimeStartJ: athlete.wPrimeJ, wPrimeAfterJ: athlete.wPrimeJ, wPrimePctAfter: 100 };
    const reserveTempo = tempoRes.get(idx) ?? { wPrimeStartJ: athlete.wPrimeJ, wPrimeAfterJ: athlete.wPrimeJ, wPrimePctAfter: 100 };
    const reserveRace = raceRes.get(idx) ?? { wPrimeStartJ: athlete.wPrimeJ, wPrimeAfterJ: athlete.wPrimeJ, wPrimePctAfter: 100 };
    const reserveMax = plan.efforts.max_effort ? (maxRes.get(idx) ?? null) : null;

    const baseStartKm = resolvedStartKm ?? 0;
    const sectorHeatFactor = physics.applyHeatPenalty
      ? calculateHeatPowerFactor(physics.tempC, physics.humidityPct)
      : 1.0;

    let pacingSplits: ClimbPacingSplit[];
    if (plan.climb.rawLengthKm >= 1.5) {
      const sectorNames = ["lower", "middle", "upper"] as const;
      const secLenKm = plan.climb.rawLengthKm / 3;
      const elevs: readonly [number, number, number, number] = plan.climb.sectorElevationsM ?? [
        plan.climb.rawStartElevationM,
        plan.climb.rawStartElevationM + plan.climb.rawGainM / 3,
        plan.climb.rawStartElevationM + (2 * plan.climb.rawGainM) / 3,
        plan.climb.rawStartElevationM + plan.climb.rawGainM,
      ];
      const rawSectors = sectorNames.map((sector, k) => {
        const sStartKm = baseStartKm + secLenKm * k;
        const sEndKm = k === 2 ? baseStartKm + plan.climb.rawLengthKm : baseStartKm + secLenKm * (k + 1);
        const rawStartEle = elevs[k];
        const rawEndEle = elevs[k + 1];
        const rawSecGain = rawEndEle - rawStartEle;
        const sectorMidAlt = 0.5 * (rawStartEle + rawEndEle);
        const effectiveAlt = physics.altitudeM ?? Math.max(0, sectorMidAlt);
        const sectorAltFactor = physics.applyAltitudePhysiology
          ? calculateAltitudePowerFactor(effectiveAlt, physics.acclimatized)
          : 1.0;
        const localEffectiveCpW = Math.max(
          1,
          Math.min(Math.round(athlete.cp), Math.round(athlete.cp * sectorAltFactor * sectorHeatFactor)),
        );
        const airDensityKgM3 = round3(
          calculateAirDensity(physics.tempC, effectiveAlt, {
            humidityPct: physics.humidityPct,
            barometricPressureHpa: physics.barometricPressureHpa,
          }),
        );
        const rawGradePct = plan.climb.sectorElevationsM
          ? (rawSecGain / (secLenKm * 1000)) * 100
          : plan.climb.rawAvgGradientPct;
        const physicsGradePct = Math.max(0.1, rawGradePct);
        return {
          sector,
          sStartKm,
          sEndKm,
          rawStartEle,
          rawEndEle,
          rawSecGain,
          sectorMidAlt,
          localEffectiveCpW,
          airDensityKgM3,
          rawGradePct,
          physicsGradePct,
        };
      });
      const meanSectorEffectiveCp =
        rawSectors.reduce((acc, s) => acc + s.localEffectiveCpW, 0) / rawSectors.length;
      pacingSplits = rawSectors.map((s) => {
        const cpRatio = meanSectorEffectiveCp > 0 ? s.localEffectiveCpW / meanSectorEffectiveCp : 1;
        const targetPowerW = Math.max(1, Math.round(selected.targetPowerW * cpRatio));
        const singleClimbMaxEffortW = plan.efforts.max_effort
          ? Math.max(1, Math.round(plan.efforts.max_effort.targetPowerW * cpRatio))
          : null;
        const estimatedTimeSec = Math.max(
          1,
          Math.round(
            computeClimbTimeAtConstantPower(
              {
                lengthKm: secLenKm,
                avgGradientPct: s.physicsGradePct,
                startElevationM: s.rawStartEle,
                gainM: s.rawSecGain,
              },
              targetPowerW,
              totalMassKg,
              physics,
            ),
          ),
        );
        return {
          sector: s.sector,
          startKm: round2(s.sStartKm),
          endKm: round2(s.sEndKm),
          lengthKm: round2(secLenKm),
          startElevationM: Math.round(s.rawStartEle),
          endElevationM: Math.round(s.rawEndEle),
          midAltitudeM: Math.round(s.sectorMidAlt),
          avgGradientPct: round2(s.rawGradePct),
          airDensityKgM3: s.airDensityKgM3,
          localEffectiveCpW: s.localEffectiveCpW,
          targetPowerW,
          singleClimbMaxEffortW,
          estimatedTimeSec,
          estimatedTimeLabel: formatClimbTimeLabel(estimatedTimeSec),
        };
      });
    } else {
      pacingSplits = [
        {
          sector: "full",
          startKm: round2(baseStartKm),
          endKm: round2(baseStartKm + plan.climb.rawLengthKm),
          lengthKm: plan.climb.lengthKm,
          startElevationM: plan.climb.startElevationM,
          endElevationM,
          midAltitudeM: plan.midAlt,
          avgGradientPct: plan.climb.avgGradientPct,
          airDensityKgM3: plan.airDensityKgM3,
          localEffectiveCpW: plan.effectiveCp,
          targetPowerW: selected.targetPowerW,
          singleClimbMaxEffortW: plan.efforts.max_effort ? plan.efforts.max_effort.targetPowerW : null,
          estimatedTimeSec: selected.timeSeconds,
          estimatedTimeLabel: selected.timeLabel,
        },
      ];
    }

    const thresholdTimeSec = Math.max(
      1,
      Math.round(
        computeClimbTimeAtConstantPower(
          {
            lengthKm: plan.climb.rawLengthKm,
            gainM: plan.climb.rawGainM,
            avgGradientPct: plan.climb.rawAvgGradientPct,
            startElevationM: plan.climb.rawStartElevationM,
          },
          plan.effectiveCp,
          totalMassKg,
          physics,
        ),
      ),
    );
    const tierGuidance: ClimbTierGuidance = {
      singleClimbTtOrPr: plan.efforts.max_effort
        ? {
            tier: "max_effort",
            targetPowerW: plan.efforts.max_effort.targetPowerW,
            timeSeconds: plan.efforts.max_effort.timeSeconds,
            timeLabel: plan.efforts.max_effort.timeLabel,
            wPrimeAfterJ: reserveMax ? reserveMax.wPrimeAfterJ : DP_MIN_WPRIME_J,
            rationale:
              "Primary target for a single dry hill-climb TT, PR, or KOM record attempt: uses W'-balance DP while retaining >=2,000 J W' safety reserve at the summit. Exact required watts and feasibility for a specific external KOM or event record time are solved via calculate_cycling_physiology (mode 'climb_vam', timeMinutes).",
          }
        : {
            tier: "race",
            targetPowerW: plan.efforts.race.targetPowerW,
            timeSeconds: plan.efforts.race.timeSeconds,
            timeLabel: plan.efforts.race.timeLabel,
            wPrimeAfterJ: reserveRace.wPrimeAfterJ,
            rationale:
              "Fallback to race tier because W'-balance DP max_effort was not feasible within the >=2,000 J summit safety reserve.",
          },
      steadyAerobicThreshold: {
        targetPowerW: plan.effectiveCp,
        timeSeconds: thresholdTimeSec,
        timeLabel: formatClimbTimeLabel(thresholdTimeSec),
        rationale:
          "100% of altitude- and heat-adjusted effectiveCpW (zero W' depletion): hard, repeatable solo threshold climb benchmark.",
      },
      multiClimbGranfondo: {
        tier: "race",
        targetPowerW: plan.efforts.race.targetPowerW,
        timeSeconds: plan.efforts.race.timeSeconds,
        timeLabel: plan.efforts.race.timeLabel,
        wPrimeAfterJ: reserveRace.wPrimeAfterJ,
        rationale:
          "Multi-climb granfondo or road-race sustainable target (~90% of max_effort): conserves W' and glycogen for subsequent climbs; do not use as the ceiling for a single-climb record attempt.",
      },
    };

    return {
      index: idx,
      name: plan.climb.name,
      lengthKm: plan.climb.lengthKm,
      gainM: plan.climb.gainM,
      avgGradientPct: plan.climb.avgGradientPct,
      category: plan.climb.category,
      startElevationM: plan.climb.startElevationM,
      endElevationM,
      effectiveMidAltitudeM: plan.midAlt,
      ...(resolvedStartKm !== undefined ? { startKm: resolvedStartKm } : {}),
      ...(resolvedEndKm !== undefined ? { endKm: resolvedEndKm } : {}),
      effectiveCpW: plan.effectiveCp,
      altitudeFactor: plan.altFactor,
      heatFactor: plan.heatFactor,
      airDensityKgM3: plan.airDensityKgM3,
      heuristicTargetW: plan.heuristicTargetW,
      recommendedIntent: effectiveIntent,
      recommendedTargetW: selected.targetPowerW,
      recommendedTimeSec: selected.timeSeconds,
      recommendedTimeLabel: selected.timeLabel,
      workKj,
      efforts: plan.efforts,
      raceReserve: {
        comfort: reserveComfort,
        tempo: reserveTempo,
        race: reserveRace,
        max_effort: reserveMax,
      },
      pacingSplits,
      tierGuidance,
    };
  });

  const totalTimeSec = climbsOut.reduce((sum, c) => sum + c.recommendedTimeSec, 0);
  const totalClimbTimeSec = totalTimeSec;
  const sumClimbDistKm = climbsOut.reduce((sum, c) => sum + c.lengthKm, 0);

  const routeSpanKm = Math.max(input.totalDistanceKm ?? 0, sumClimbDistKm);
  if (routeSpanKm > 30 && physics.windMs > 0 && physics.effectiveHeadwindMs > 0.05) {
    physics.assumptionsUsed.push(
      `Wind (${round1(physics.windMs)} m/s) applied as a constant headwind across the entire route; on loop or multi-directional courses, use windMs: 0 (or windYawDeg: 90).`,
    );
  }
  if (climbsOut.some((c) => c.effectiveCpW < athlete.cp)) {
    physics.assumptionsUsed.push(
      `Sea-level CP (${athlete.cp} W) is scaled to altitude/heat-adjusted effectiveCpW per climb; recompute if athlete FTP/CP/W' changes rather than comparing sea-level CP against altitude-adjusted targets.`,
    );
  }
  if (physics.bikeProfile === "tt_aero" && climbsOut.some((c) => c.avgGradientPct >= 6.0)) {
    physics.assumptionsUsed.push(
      "Modeled bikeProfile='tt_aero' (8.2 kg aero-bar TT bike) on a steep climb (>= 6% grade); mountain hill-climb TTs typically use lighter road bikes (race_road_drops 7.4 kg or pro_aero_road 6.8 kg) unless a TT frame was explicitly chosen.",
    );
  }

  let nonClimbFields: {
    estimatedNonClimbDistanceKm?: number;
    estimatedNonClimbTimeSec?: number;
    estimatedTotalRouteTimeSec?: number;
    estimatedTotalRouteTimeLabel?: string;
  } = {};

  if (input.totalDistanceKm !== undefined) {
    if (input.totalDistanceKm > sumClimbDistKm + 0.05) {
      const estimatedNonClimbDistanceKm = round2(input.totalDistanceKm - sumClimbDistKm);
      const meanBaseElevM =
        climbsOut.reduce((sum, c) => sum + c.startElevationM, 0) / climbsOut.length;
      const meanEffCp = Math.max(
        1,
        Math.round(climbsOut.reduce((sum, c) => sum + c.effectiveCpW, 0) / climbsOut.length),
      );

      let nonClimbSec = 0;
      const lastClimbEndKm =
        haveStarts
          ? (normalized[normalized.length - 1].endKm ??
              (normalized[normalized.length - 1].startKm as number) +
                normalized[normalized.length - 1].rawLengthKm)
          : Infinity;

      if (haveStarts && lastClimbEndKm <= input.totalDistanceKm + 0.05) {
        let curKm = 0;
        let prevEndElev: number | null = null;
        for (const plan of climbPlans) {
          const c = plan.climb;
          const gapKm = Math.max(0, (c.startKm as number) - curKm);
          if (gapKm > 0) {
            nonClimbSec += computeInterClimbTransition({
              gapKm,
              prevEndElevM: prevEndElev ?? c.rawStartElevationM,
              nextStartElevM: c.rawStartElevationM,
              effectiveCp: plan.effectiveCp,
              totalMassKg,
              intent,
              physics,
            }).durationSec;
          }
          curKm = c.endKm ?? (c.startKm as number) + c.rawLengthKm;
          prevEndElev = c.rawStartElevationM + c.rawGainM;
        }
        const tailKm = Math.max(0, input.totalDistanceKm - curKm);
        if (tailKm > 0) {
          nonClimbSec += computeInterClimbTransition({
            gapKm: tailKm,
            prevEndElevM: prevEndElev ?? meanBaseElevM,
            nextStartElevM: prevEndElev ?? meanBaseElevM,
            effectiveCp: meanEffCp,
            totalMassKg,
            intent,
            physics,
          }).durationSec;
        }
        if (nonClimbSec === 0) {
          nonClimbSec = computeInterClimbTransition({
            gapKm: estimatedNonClimbDistanceKm,
            prevEndElevM: meanBaseElevM,
            nextStartElevM: meanBaseElevM,
            effectiveCp: meanEffCp,
            totalMassKg,
            intent,
            physics,
          }).durationSec;
        }
      } else {
        nonClimbSec = computeInterClimbTransition({
          gapKm: estimatedNonClimbDistanceKm,
          prevEndElevM: meanBaseElevM,
          nextStartElevM: meanBaseElevM,
          effectiveCp: meanEffCp,
          totalMassKg,
          intent,
          physics,
        }).durationSec;
      }

      const estimatedNonClimbTimeSec = Math.max(1, Math.round(nonClimbSec));
      const estimatedTotalRouteTimeSec = totalClimbTimeSec + estimatedNonClimbTimeSec;
      const estimatedTotalRouteTimeLabel = formatClimbTimeLabel(estimatedTotalRouteTimeSec);
      nonClimbFields = {
        estimatedNonClimbDistanceKm,
        estimatedNonClimbTimeSec,
        estimatedTotalRouteTimeSec,
        estimatedTotalRouteTimeLabel,
      };
      const descCfg = DESCENT_PHYSICS_BY_CONTEXT[physics.rideContext];
      physics.assumptionsUsed.push(
        `totalTimeSec reports climb-only time (${formatClimbTimeLabel(totalClimbTimeSec)}). Remaining non-climb distance (${estimatedNonClimbDistanceKm} km) estimated using rideContext='${physics.rideContext}' / intent='${intent}' grade-binned transition physics (tapered descent cap ${descCfg.maxCapKmh}->${descCfg.steepCapKmh} km/h) giving estimatedTotalRouteTimeSec=${estimatedTotalRouteTimeSec} (${estimatedTotalRouteTimeLabel}).`,
      );
    } else if (input.totalDistanceKm < sumClimbDistKm - 0.5) {
      physics.assumptionsUsed.push(
        `Caveat: supplied totalDistanceKm (${input.totalDistanceKm} km) is shorter than sum of climb lengths (${round2(sumClimbDistKm)} km); non-climb transit time omitted.`,
      );
    }
  }

  const sensitivityHints = computeSensitivityHints(
    normalized.map((c, i) => ({
      lengthKm: c.rawLengthKm,
      gainM: c.rawGainM,
      avgGradientPct: c.rawAvgGradientPct,
      startElevationM: c.rawStartElevationM,
      recommendedTargetW: climbsOut[i].recommendedTargetW,
    })),
    totalMassKg,
    physics,
    input.environment,
    input.equipment,
    input.draftFactor,
  );

  return {
    athleteSummary: {
      ftpWatts: Math.round(athlete.ftp),
      cpWatts: Math.round(athlete.cp),
      wPrimeJ: Math.round(athlete.wPrimeJ),
      weightKg: round1(athlete.weightKg),
      totalMassKg: round1(totalMassKg),
      wkg: round2(athlete.wkg),
    },
    intent,
    rideContext: physics.rideContext,
    totalTimeSec,
    totalTimeLabel: formatClimbTimeLabel(totalTimeSec),
    totalClimbTimeSec,
    ...nonClimbFields,
    climbs: climbsOut,
    assumptionsUsed: physics.assumptionsUsed,
    defaultsApplied: physics.defaultsApplied,
    sensitivityHints,
    safetyDisclaimer: { ...SAFETY_DISCLAIMERS },
    sourceUrl: SOURCE_URLS.climbPacing,
  };
}
