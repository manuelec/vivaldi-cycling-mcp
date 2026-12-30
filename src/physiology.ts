// Copyright 2026 Manuele Caddeo (Vivaldi Cycling)
// SPDX-License-Identifier: Apache-2.0

/**
 * Pure-TypeScript cycling physiology & mechanical calculators.
 *
 * Covers all 6 discriminated modes:
 * 1. "zones" — Coggan 7-zone power, sweet spot (88–94%), Coggan HR (LTHR), Tanaka HRmax, Karvonen HRR
 * 2. "climb_vam" — VAM, gravity W/kg, modeled real total power via unified physics.ts
 * 3. "cp_wprime" — power-space 2-param hyperbolic fit (t >= 120s, positivity check, honest R²/SEE)
 *                  + bounded Levenberg-Marquardt Morton 3-param fit + TTE & 2h durability caveat
 * 4. "substrate_fatmax" — Jeukendrup & Wallis (2005) stoichiometry + Cheneviere SIN curve
 * 5. "load_tss" — canonical Coggan NP (>=30 samples, skips partial windows), IF, TSS clamped at 700,
 *                 mechanical kJ, Banister TRIMPexp hrTss clamped at 700
 * 6. "altitude_adjustment" — acclimatized vs non-acclimatized CP/FTP power decrement
 */

import {
  GRAVITY,
  MAX_TSS,
  SAFETY_DISCLAIMERS,
  SOURCE_URLS,
  type BikeProfileKey,
  type RoadSurfaceKey,
  type SafetyDisclaimerPair,
} from "./types.ts";
import {
  calculateAirDensity,
  calculateAltitudePowerFactor,
  calculateHeatPowerFactor,
  computeClimbTimeAtConstantPower,
  estimateWPrime,
  formatClimbTimeLabel,
  ftpToCp,
  resolvePhysics,
} from "./physics.ts";

// ============================================================================
// SHARED HELPERS
// ============================================================================

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}
function round2(v: number): number {
  return Math.round(v * 100) / 100;
}
function round3(v: number): number {
  return Math.round(v * 1000) / 1000;
}
function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export interface ZoneBand {
  id: string;
  nameEn: string;
  nameIt: string;
  min: number;
  max: number | null;
}

// ============================================================================
// DISCRIMINATED INPUT TYPES
// ============================================================================

export type CpEffortSource = "fresh_exhaustive_tests" | "single_ride_or_race";

export type PhysiologyInput =
  | {
      mode: "zones";
      ftpWatts: number;
      hrMax?: number;
      hrRest?: number;
      lthr?: number;
      age?: number;
    }
  | {
      mode: "climb_vam";
      lengthKm: number;
      gainM: number;
      weightKg: number;
      timeMinutes?: number;
      powerWatts?: number;
      bikeProfile?: BikeProfileKey;
      roadSurface?: RoadSurfaceKey;
      bikeMassKg?: number;
      gearMassKg?: number;
      waterMassKg?: number;
      cdaM2?: number;
      crr?: number;
      tempC?: number;
      altitudeM?: number;
      startElevationM?: number;
      humidityPct?: number;
      windMs?: number;
      draftFactor?: number;
      drivetrainEff?: number;
      ftpWatts?: number;
      cpWatts?: number;
      wPrimeJ?: number;
      applyAltitudePhysiology?: boolean;
      acclimatized?: boolean;
      applyHeatPenalty?: boolean;
    }
  | {
      mode: "cp_wprime";
      efforts: Array<{ durationSec: number; watts: number }>;
      model?: "2p" | "morton3p";
      weightKg?: number;
      effortSource?: CpEffortSource;
      knownFtpWatts?: number;
      knownCpWatts?: number;
    }
  | {
      mode: "substrate_fatmax";
      weightKg: number;
      ftpWatts?: number;
      vo2maxMlKgMin?: number;
      hrMax?: number;
      hrRest?: number;
      profile?: "low" | "active" | "trained" | "very_trained";
      sex?: "male" | "female" | "other";
      fedState?: "fasted" | "fed";
    }
  | {
      mode: "load_tss";
      movingTimeSec: number;
      ftpWatts: number;
      avgWatts?: number;
      normalizedPowerWatts?: number;
      wattsSamples?: number[];
      avgHr?: number;
      maxHr?: number;
      hrRest?: number;
      lthr?: number;
      sex?: "male" | "female" | "other";
    }
  | {
      mode: "altitude_adjustment";
      powerWatts: number;
      altitudeM: number;
      acclimatized?: boolean;
    };

export interface PhysiologyOutput {
  mode: PhysiologyInput["mode"];
  result: Record<string, unknown>;
  assumptionsUsed: string[];
  defaultsApplied: string[];
  caveats: string[];
  safetyDisclaimer: SafetyDisclaimerPair;
  sourceUrl: string;
}

// ============================================================================
// MODE 1: ZONES
// ============================================================================

function contiguousZones(
  anchor: number,
  meta: ReadonlyArray<{ id: string; cut: number | null; nameIt: string; nameEn: string }>,
  startMin = 0,
): ZoneBand[] {
  let min = startMin;
  return meta.map((z) => {
    const rawMax = z.cut == null ? null : Math.round(anchor * z.cut);
    const max = rawMax == null ? null : Math.max(min, rawMax);
    const band: ZoneBand = { id: z.id, nameEn: z.nameEn, nameIt: z.nameIt, min, max };
    min = max == null ? min : max + 1;
    return band;
  });
}

function calcZones(input: Extract<PhysiologyInput, { mode: "zones" }>): PhysiologyOutput {
  const assumptionsUsed: string[] = [];
  const defaultsApplied: string[] = [];
  const caveats: string[] = [];

  if (!Number.isFinite(input.ftpWatts) || input.ftpWatts <= 0) {
    throw new RangeError("ftpWatts must be a finite positive number.");
  }

  const powerZones = contiguousZones(input.ftpWatts, [
    { id: "z1", cut: 0.55, nameIt: "Recupero", nameEn: "Recovery" },
    { id: "z2", cut: 0.75, nameIt: "Fondo", nameEn: "Endurance" },
    { id: "z3", cut: 0.90, nameIt: "Medio", nameEn: "Tempo" },
    { id: "z4", cut: 1.05, nameIt: "Soglia", nameEn: "Threshold" },
    { id: "z5", cut: 1.20, nameIt: "VO2max", nameEn: "VO2max" },
    { id: "z6", cut: 1.50, nameIt: "Anaerobico", nameEn: "Anaerobic" },
    { id: "z7", cut: null, nameIt: "Sprint", nameEn: "Sprint" },
  ]);

  const sweetSpotWatts = {
    min: Math.round(input.ftpWatts * 0.88),
    max: Math.round(input.ftpWatts * 0.94),
  };

  let hrMaxEstimated: { tanaka: number; fox: number } | null = null;
  if (input.hrMax !== undefined && (!Number.isFinite(input.hrMax) || input.hrMax <= 0)) {
    throw new RangeError("hrMax must be a finite positive number.");
  }
  let effectiveHrMax = input.hrMax;
  if (input.age !== undefined && (!Number.isFinite(input.age) || input.age < 10 || input.age > 100)) {
    caveats.push(`Age (${input.age}) is outside the Tanaka HRmax estimation range (10–100 years); HRmax not estimated.`);
  }
  if (input.age !== undefined && Number.isFinite(input.age) && input.age >= 10 && input.age <= 100) {
    hrMaxEstimated = {
      tanaka: Math.round(208 - 0.7 * input.age),
      fox: Math.round(220 - input.age),
    };
    if (effectiveHrMax === undefined) {
      effectiveHrMax = hrMaxEstimated.tanaka;
      defaultsApplied.push(`hrMax=${effectiveHrMax} bpm (Tanaka 2001 from age=${input.age})`);
      caveats.push("Estimated HRmax (208 - 0.7 × age) has ~±10–12 bpm individual scatter.");
    }
  }

  let cogganHrZones: ZoneBand[] | null = null;
  if (input.lthr !== undefined && Number.isFinite(input.lthr) && input.lthr > 0) {
    cogganHrZones = contiguousZones(input.lthr, [
      { id: "z1", cut: 0.68, nameIt: "Recupero", nameEn: "Recovery" },
      { id: "z2", cut: 0.83, nameIt: "Fondo", nameEn: "Endurance" },
      { id: "z3", cut: 0.94, nameIt: "Medio", nameEn: "Tempo" },
      { id: "z4", cut: 1.05, nameIt: "Soglia", nameEn: "Threshold" },
      { id: "z5", cut: null, nameIt: "VO2max", nameEn: "VO2max" },
    ]);
    assumptionsUsed.push(`HR zones anchored to LTHR=${Math.round(input.lthr)} bpm (Coggan 5-zone model).`);
    if (effectiveHrMax !== undefined && input.lthr > effectiveHrMax) {
      caveats.push(
        `Contradictory heart-rate inputs: lthr (${Math.round(input.lthr)} bpm) exceeds hrMax (${Math.round(effectiveHrMax)} bpm); Coggan HR Z4/Z5 bands may exceed physiological maximum.`,
      );
    }
  }

  let karvonenHrrZones: ZoneBand[] | null = null;
  if (effectiveHrMax !== undefined && input.hrRest !== undefined) {
    if (effectiveHrMax <= input.hrRest) {
      caveats.push(
        `Invalid heart-rate range: hrMax (${Math.round(effectiveHrMax)} bpm) <= hrRest (${Math.round(input.hrRest)} bpm); Karvonen HRR zones omitted.`,
      );
    } else if (input.hrRest < 25) {
      caveats.push(
        `hrRest (${Math.round(input.hrRest)} bpm) is below the physiological floor (25 bpm); Karvonen HRR zones omitted.`,
      );
    }
  }
  if (
    effectiveHrMax !== undefined &&
    input.hrRest !== undefined &&
    effectiveHrMax > input.hrRest &&
    input.hrRest >= 25
  ) {
    const reserve = effectiveHrMax - input.hrRest;
    const cuts = [0.6, 0.7, 0.8, 0.9];
    const names: Array<[string, string]> = [
      ["Recupero", "Recovery"],
      ["Fondo", "Endurance"],
      ["Medio", "Tempo"],
      ["Soglia", "Threshold"],
      ["Massimo", "Max"],
    ];
    let min = Math.round(input.hrRest);
    karvonenHrrZones = names.map(([nameIt, nameEn], i) => {
      const cut = cuts[i];
      const max = cut == null ? null : Math.round(input.hrRest! + reserve * cut);
      const band = { id: `z${i + 1}`, nameEn, nameIt, min, max };
      min = max == null ? min : max + 1;
      return band;
    });
    assumptionsUsed.push(`Karvonen HRR zones computed with HRmax=${Math.round(effectiveHrMax)}, HRrest=${Math.round(input.hrRest)}.`);
  }

  assumptionsUsed.push("Coggan 7-zone power model anchored to FTP; Sweet Spot = 88–94% FTP (not an 8th zone).");

  return {
    mode: "zones",
    result: {
      ftpWatts: Math.round(input.ftpWatts),
      powerZones,
      sweetSpotWatts,
      hrMaxEstimated,
      cogganHrZones,
      karvonenHrrZones,
    },
    assumptionsUsed,
    defaultsApplied,
    caveats,
    safetyDisclaimer: { ...SAFETY_DISCLAIMERS },
    sourceUrl: SOURCE_URLS.physiology,
  };
}

// ============================================================================
// MODE 2: CLIMB VAM & MODELED POWER (UNIFIED physics.ts)
// ============================================================================

function calcClimbVam(input: Extract<PhysiologyInput, { mode: "climb_vam" }>): PhysiologyOutput {
  const caveats: string[] = [];

  if (
    !Number.isFinite(input.lengthKm) ||
    input.lengthKm <= 0 ||
    !Number.isFinite(input.gainM) ||
    input.gainM <= 0 ||
    !Number.isFinite(input.weightKg) ||
    input.weightKg <= 0
  ) {
    throw new RangeError("lengthKm, gainM, and weightKg must all be finite positive numbers.");
  }

  const hasTime = input.timeMinutes !== undefined;
  const hasPower = input.powerWatts !== undefined;
  if (hasTime === hasPower) {
    throw new RangeError(
      "For mode 'climb_vam', provide exactly one of 'timeMinutes' (to solve required power) or 'powerWatts' (to solve climb duration).",
    );
  }
  if (hasTime && (!Number.isFinite(input.timeMinutes) || input.timeMinutes! <= 0)) {
    throw new RangeError("timeMinutes must be a finite positive number.");
  }
  if (hasPower && (!Number.isFinite(input.powerWatts) || input.powerWatts! <= 0)) {
    throw new RangeError("powerWatts must be a finite positive number.");
  }

  const resolvedPhysics = resolvePhysics({
    environment: {
      tempC: input.tempC,
      altitudeM: input.altitudeM,
      humidityPct: input.humidityPct,
      windMs: input.windMs,
      acclimatized: input.acclimatized,
    },
    equipment: {
      bikeProfile: input.bikeProfile,
      roadSurface: input.roadSurface,
      bikeMassKg: input.bikeMassKg,
      gearMassKg: input.gearMassKg,
      waterMassKg: input.waterMassKg,
      cdaM2: input.cdaM2,
      crr: input.crr,
      drivetrainEff: input.drivetrainEff,
    },
    riderWeightKg: input.weightKg,
    draftFactor: input.draftFactor,
    applyAltitudePhysiology: input.applyAltitudePhysiology ?? true,
    applyHeatPenalty: input.applyHeatPenalty ?? true,
  });

  const avgGradientPct = (input.gainM / (input.lengthKm * 1000)) * 100;
  const startElevationM = input.startElevationM ?? resolvedPhysics.altitudeM ?? 0;
  if (!Number.isFinite(startElevationM)) {
    throw new RangeError("startElevationM must be a finite number.");
  }
  const midAltM = resolvedPhysics.altitudeM ?? startElevationM + input.gainM * 0.5;
  const totalMassKg =
    input.weightKg +
    resolvedPhysics.bikeMassKg +
    resolvedPhysics.gearMassKg +
    resolvedPhysics.waterMassKg;
  const climbSpec = {
    lengthKm: input.lengthKm,
    avgGradientPct,
    startElevationM,
    gainM: input.gainM,
  };

  let durationSec: number;
  let modeledPowerW: number;
  let solvedFor: "power_from_time" | "time_from_power";
  let solverSaturated = false;

  if (hasPower) {
    solvedFor = "time_from_power";
    modeledPowerW = input.powerWatts!;
    durationSec = computeClimbTimeAtConstantPower(climbSpec, modeledPowerW, totalMassKg, resolvedPhysics);
  } else {
    solvedFor = "power_from_time";
    const targetSec = input.timeMinutes! * 60;
    let lo = 5;
    let hi = 4000;
    while (
      hi < 20_000 &&
      computeClimbTimeAtConstantPower(climbSpec, hi, totalMassKg, resolvedPhysics) > targetSec
    ) {
      hi *= 2;
    }
    if (computeClimbTimeAtConstantPower(climbSpec, hi, totalMassKg, resolvedPhysics) > targetSec) {
      solverSaturated = true;
    }
    for (let iter = 0; iter < 56; iter++) {
      const mid = 0.5 * (lo + hi);
      const tMid = computeClimbTimeAtConstantPower(climbSpec, mid, totalMassKg, resolvedPhysics);
      if (tMid > targetSec) lo = mid;
      else hi = mid;
    }
    modeledPowerW = 0.5 * (lo + hi);
    durationSec = targetSec;
  }

  const hours = durationSec / 3600;
  const vamMPerH = input.gainM / hours;
  const gravityWkg = (vamMPerH * GRAVITY) / 3600;
  const speedKmh = input.lengthKm / hours;
  const airDensityKgM3 = calculateAirDensity(resolvedPhysics.tempC, midAltM, {
    humidityPct: resolvedPhysics.humidityPct,
  });
  const altFactor = resolvedPhysics.applyAltitudePhysiology
    ? calculateAltitudePowerFactor(midAltM, resolvedPhysics.acclimatized)
    : 1.0;
  const heatFactor = resolvedPhysics.applyHeatPenalty
    ? calculateHeatPowerFactor(resolvedPhysics.tempC, resolvedPhysics.humidityPct)
    : 1.0;

  const assumptionsUsed = [
    ...resolvedPhysics.assumptionsUsed,
    `Bidirectional multi-block solver (solve=${solvedFor}) matched 1:1 with optimizeClimbPacing (computeClimbTimeAtConstantPower), totalMass=${round1(totalMassKg)} kg, midAlt=${Math.round(midAltM)} m, ρ=${round3(airDensityKgM3)} kg/m³.`,
  ];
  const defaultsApplied = [...resolvedPhysics.defaultsApplied];
  caveats.push(
    "Gravity W/kg excludes rolling resistance, aero drag, bike/gear mass, and drivetrain loss; modeledPowerW includes them all.",
  );
  if (solverSaturated) {
    caveats.push(
      `Target time (${input.timeMinutes} min) exceeded the solver upper power bound (${Math.round(modeledPowerW)} W); verify timeMinutes, lengthKm, and gainM units.`,
    );
  } else if (modeledPowerW > 2500) {
    caveats.push(
      `Required power (${Math.round(modeledPowerW)} W) exceeds realistic human sustained output (>2,500 W); verify timeMinutes, lengthKm, and gainM units.`,
    );
  }

  let feasibility: Record<string, unknown> | undefined;
  if (input.ftpWatts !== undefined || input.cpWatts !== undefined) {
    if (input.ftpWatts !== undefined && (!Number.isFinite(input.ftpWatts) || input.ftpWatts <= 0)) {
      throw new RangeError("ftpWatts must be a finite positive number.");
    }
    if (input.cpWatts !== undefined && (!Number.isFinite(input.cpWatts) || input.cpWatts <= 0)) {
      throw new RangeError("cpWatts must be a finite positive number.");
    }
    const baseFtp = input.ftpWatts ?? Math.round(input.cpWatts! * 0.95);
    const baseCp = input.cpWatts ?? ftpToCp(baseFtp);
    const effectiveAltitudeCpW = Math.max(
      1,
      Math.min(Math.round(baseCp), Math.round(baseCp * altFactor * heatFactor)),
    );
    const wPrimeBudgetJ =
      input.wPrimeJ !== undefined && Number.isFinite(input.wPrimeJ) && input.wPrimeJ > 0
        ? Math.round(input.wPrimeJ)
        : estimateWPrime(baseFtp, input.weightKg);
    const wPrimeRequiredJ =
      modeledPowerW > effectiveAltitudeCpW
        ? Math.round((modeledPowerW - effectiveAltitudeCpW) * durationSec)
        : 0;
    const sustainable = modeledPowerW <= effectiveAltitudeCpW || wPrimeRequiredJ <= wPrimeBudgetJ;
    const percentFtp = Math.round((modeledPowerW / baseFtp) * 100);
    const percentEffectiveCp = Math.round((modeledPowerW / effectiveAltitudeCpW) * 100);
    const cpLabel =
      altFactor < 1 && heatFactor < 1
        ? "altitude- and heat-adjusted CP"
        : heatFactor < 1
          ? "heat-adjusted CP"
          : "altitude-adjusted CP";
    const summary = sustainable
      ? modeledPowerW <= effectiveAltitudeCpW
        ? `Sustainable aerobically (${percentEffectiveCp}% of ${cpLabel} ${effectiveAltitudeCpW} W).`
        : `Above CP (${percentEffectiveCp}%), requires ${wPrimeRequiredJ} J of W′ within estimated ${wPrimeBudgetJ} J budget.`
      : `Exceeds physiological budget: requires ${wPrimeRequiredJ} J of W′ (> ${wPrimeBudgetJ} J available above ${effectiveAltitudeCpW} W ${cpLabel}).`;

    feasibility = {
      ftpWatts: Math.round(baseFtp),
      effectiveAltitudeCpW,
      altitudeFactor: round3(altFactor),
      heatFactor: round3(heatFactor),
      percentFtp,
      percentEffectiveCp,
      wPrimeRequiredJ,
      estimatedWPrimeBudgetJ: wPrimeBudgetJ,
      sustainable,
      summary,
    };
  }

  return {
    mode: "climb_vam",
    result: {
      solvedFor,
      timeSeconds: Math.max(1, Math.round(durationSec)),
      timeMinutes: round2(durationSec / 60),
      timeLabel: formatClimbTimeLabel(durationSec),
      vamMPerH: Math.round(vamMPerH),
      gravityWkg: round2(gravityWkg),
      avgGradientPct: round2(avgGradientPct),
      avgSpeedKmh: round2(speedKmh),
      modeledPowerW: Math.round(modeledPowerW),
      modeledWkg: round2(modeledPowerW / input.weightKg),
      totalMassKg: round1(totalMassKg),
      airDensityKgM3: round3(airDensityKgM3),
      altitudeFactor: round3(altFactor),
      heatFactor: round3(heatFactor),
      ...(feasibility ? { feasibility } : {}),
    },
    assumptionsUsed,
    defaultsApplied,
    caveats,
    safetyDisclaimer: { ...SAFETY_DISCLAIMERS },
    sourceUrl: SOURCE_URLS.physiology,
  };
}

// ============================================================================
// MODE 3: CP / W' (POWER-SPACE 2P + BOUNDED LM MORTON 3P)
// ============================================================================

function predictMorton3P(tSec: number, cp: number, wPrimeJ: number, pMax: number): number {
  const diff = Math.max(1e-6, pMax - cp);
  const tau = wPrimeJ / diff;
  return cp + wPrimeJ / (Math.max(0, tSec) + tau);
}

function powerSpaceStats(
  pts: ReadonlyArray<{ durationSec: number; watts: number }>,
  predict: (tSec: number) => number,
  paramCount: number,
): { r2Power: number | null; seeWatts: number | null } {
  const n = pts.length;
  if (n === 0) return { r2Power: null, seeWatts: null };
  const meanP = pts.reduce((a, p) => a + p.watts, 0) / n;
  let sse = 0;
  let sst = 0;
  for (const pt of pts) {
    const r = pt.watts - predict(pt.durationSec);
    sse += r * r;
    sst += (pt.watts - meanP) ** 2;
  }
  const r2Power = sst > 1e-9 ? 1 - sse / sst : null;
  const dof = n > paramCount ? n - paramCount : n;
  const seeWatts = Math.sqrt(sse / Math.max(1, dof));
  return {
    r2Power: r2Power !== null && Number.isFinite(r2Power) ? round3(r2Power) : null,
    seeWatts: Number.isFinite(seeWatts) ? round2(seeWatts) : null,
  };
}

function invert3x3(mat: number[][]): number[][] | null {
  const aug = mat.map((row, i) => [...row, i === 0 ? 1 : 0, i === 1 ? 1 : 0, i === 2 ? 1 : 0]);
  for (let col = 0; col < 3; col++) {
    let pivotRow = col;
    for (let r = col + 1; r < 3; r++) {
      if (Math.abs(aug[r][col]) > Math.abs(aug[pivotRow][col])) pivotRow = r;
    }
    if (Math.abs(aug[pivotRow][col]) < 1e-12) return null;
    if (pivotRow !== col) {
      const tmp = aug[col];
      aug[col] = aug[pivotRow];
      aug[pivotRow] = tmp;
    }
    const piv = aug[col][col];
    for (let j = 0; j < 6; j++) aug[col][j] /= piv;
    for (let r = 0; r < 3; r++) {
      if (r === col) continue;
      const f = aug[r][col];
      for (let j = 0; j < 6; j++) aug[r][j] -= f * aug[col][j];
    }
  }
  return aug.map((row) => row.slice(3));
}

function calcCpWPrime(input: Extract<PhysiologyInput, { mode: "cp_wprime" }>): PhysiologyOutput {
  const assumptionsUsed: string[] = [];
  const defaultsApplied: string[] = [];
  const caveats: string[] = [];

  const model = input.model ?? "2p";
  if (model !== "2p" && model !== "morton3p") {
    throw new RangeError(`Invalid model '${String(model)}'. Expected '2p' or 'morton3p'.`);
  }
  if (!input.model) defaultsApplied.push("model=2p");
  const effortSource: CpEffortSource = input.effortSource ?? "fresh_exhaustive_tests";
  if (effortSource !== "fresh_exhaustive_tests" && effortSource !== "single_ride_or_race") {
    throw new RangeError(
      `Invalid effortSource '${String(effortSource)}'. Expected 'fresh_exhaustive_tests' or 'single_ride_or_race'.`,
    );
  }
  if (!input.effortSource) defaultsApplied.push("effortSource=fresh_exhaustive_tests");
  if (input.weightKg !== undefined && (!Number.isFinite(input.weightKg) || input.weightKg <= 0)) {
    throw new RangeError("weightKg must be a finite positive number.");
  }
  if (input.knownFtpWatts !== undefined && (!Number.isFinite(input.knownFtpWatts) || input.knownFtpWatts <= 0)) {
    throw new RangeError("knownFtpWatts must be a finite positive number.");
  }
  if (input.knownCpWatts !== undefined && (!Number.isFinite(input.knownCpWatts) || input.knownCpWatts <= 0)) {
    throw new RangeError("knownCpWatts must be a finite positive number.");
  }

  const fit2pPowerSpace = (
    subset: ReadonlyArray<{ durationSec: number; watts: number }>,
  ): { cp: number; wPrimeJ: number } | null => {
    if (subset.length < 2) return null;
    if (subset.length === 2) {
      if (subset[0].durationSec === subset[1].durationSec) return null;
      const wp = (subset[0].watts - subset[1].watts) / (1 / subset[0].durationSec - 1 / subset[1].durationSec);
      const c = subset[0].watts - wp / subset[0].durationSec;
      return { cp: c, wPrimeJ: wp };
    }
    const n = subset.length;
    let sx = 0;
    let sy = 0;
    let sxx = 0;
    let sxy = 0;
    for (const pt of subset) {
      const x = 1 / pt.durationSec;
      const y = pt.watts;
      sx += x;
      sy += y;
      sxx += x * x;
      sxy += x * y;
    }
    const den = n * sxx - sx * sx;
    if (Math.abs(den) < 1e-14) return null;
    const wp = (n * sxy - sx * sy) / den;
    const c = (sy - wp * sx) / n;
    return { cp: c, wPrimeJ: wp };
  };

  const buildSafetyFields = (
    fittedCp: number,
    usedPts: ReadonlyArray<{ durationSec: number; watts: number }>,
    canonical2To30MinFit?: {
      cpWatts: number;
      wPrimeJ: number;
      r2Power: number | null;
      seeWatts: number | null;
      pointCount: number;
      excludedDurationsSec: number[];
    },
  ) => {
    const cpRounded = Math.round(fittedCp);
    let best20mWatts: number | null = null;
    let best60mWatts: number | null = null;
    for (const pt of usedPts) {
      if (pt.durationSec >= 1080 && pt.durationSec <= 1800) {
        if (best20mWatts === null || pt.watts > best20mWatts) best20mWatts = pt.watts;
      }
      if (pt.durationSec >= 3000 && pt.durationSec <= 4500) {
        if (best60mWatts === null || pt.watts > best60mWatts) best60mWatts = pt.watts;
      }
    }
    const impliedMinFtpFrom20mW = best20mWatts !== null ? Math.round(0.95 * best20mWatts) : null;
    const impliedMinFtpFrom60mW = best60mWatts !== null ? Math.round(best60mWatts) : null;
    const estimatedFtpWatts = Math.max(
      Math.round(fittedCp * 0.96),
      impliedMinFtpFrom20mW ?? 0,
      impliedMinFtpFrom60mW ?? 0,
    );
    const maxDurSec = usedPts[usedPts.length - 1]?.durationSec ?? 0;
    const isLowerBoundOnly =
      effortSource === "single_ride_or_race" ||
      maxDurSec > 1_800 ||
      (input.knownFtpWatts !== undefined && input.knownFtpWatts > estimatedFtpWatts) ||
      (input.knownCpWatts !== undefined && input.knownCpWatts > cpRounded);

    const lowerBoundGuidance =
      "Fitted cpWatts already subtracts anaerobic W'/t, so multiplying cpWatts by 0.95 double-discounts W' below 0.95 × P_20min (use estimatedFtpWatts instead). Peak windows from a single ride or race (even with R² >= 0.98) are strictly a physiological LOWER BOUND under pacing, drafting, and accumulated-kJ fatigue and must never downgrade a higher declared or multi-test FTP/CP.";

    caveats.push(
      `Do not apply an additional 0.95× discount to fitted cpWatts (${cpRounded} W): the hyperbolic model already removes W'/t, so 0.95 × CP double-discounts W' below 0.95 × 20-min power (use estimatedFtpWatts=${estimatedFtpWatts} W).`,
    );
    if (isLowerBoundOnly) {
      caveats.push(
        `Single-ride / lower-bound fit (effortSource=${effortSource}): peak windows reflect race pacing, drafting, and accumulated kJ fatigue — never downgrade a higher declared or multi-test fresh FTP/CP baseline.`,
      );
    }

    const hasDeclared = input.knownFtpWatts !== undefined || input.knownCpWatts !== undefined;
    const declaredFtp =
      input.knownFtpWatts !== undefined
        ? Math.round(input.knownFtpWatts)
        : input.knownCpWatts !== undefined
          ? Math.round(input.knownCpWatts * 0.95)
          : 0;
    const knownCpRounded = input.knownCpWatts !== undefined ? Math.round(input.knownCpWatts) : 0;
    const ftpWatts = Math.max(estimatedFtpWatts, declaredFtp);
    const cpWatts = Math.max(
      cpRounded,
      canonical2To30MinFit?.cpWatts ?? 0,
      knownCpRounded,
      effortSource === "single_ride_or_race" || maxDurSec > 1_800 || cpRounded < ftpWatts
        ? ftpToCp(ftpWatts)
        : cpRounded,
    );
    const retainDeclaredBaseline =
      hasDeclared &&
      ((input.knownFtpWatts !== undefined && Math.round(input.knownFtpWatts) > estimatedFtpWatts) ||
        (input.knownCpWatts !== undefined && knownCpRounded > cpRounded));
    const summary = retainDeclaredBaseline
      ? `Single-activity peaks (fitted CP ${cpRounded} W, estimated FTP ${estimatedFtpWatts} W) validate and stay within the athlete's higher fresh baseline; pass recommendedPacingBaseline (ftpWatts=${ftpWatts} W, cpWatts=${cpWatts} W) into forward climb/route pacing tools rather than downgrading.`
      : cpWatts > cpRounded
        ? `Raw OLS CP (${cpRounded} W) is depressed by single-ride fatigue or >30 min coasting below physiological CP >= FTP; pass recommendedPacingBaseline (ftpWatts=${ftpWatts} W, cpWatts=${cpWatts} W) into forward climb/route pacing tools.`
        : `Pass recommendedPacingBaseline (ftpWatts=${ftpWatts} W, cpWatts=${cpWatts} W) into forward climb/route pacing tools.`;

    const recommendedPacingBaseline = { ftpWatts, cpWatts, retainDeclaredBaseline, summary };

    return {
      effortSource,
      isLowerBoundOnly,
      estimatedFtpWatts,
      doNotApplyAdditional095Discount: true as const,
      lowerBoundGuidance,
      ...(canonical2To30MinFit ? { canonical2To30MinFit } : {}),
      recommendedPacingBaseline,
    };
  };

  const validAll = (input.efforts ?? [])
    .filter((e) => Number.isFinite(e.durationSec) && Number.isFinite(e.watts) && e.durationSec > 0 && e.watts > 0)
    .sort((a, b) => a.durationSec - b.durationSec);

  if (model === "2p") {
    const pts = validAll.filter((e) => e.durationSec >= 120);
    if (pts.length < 2) {
      throw new Error("2-parameter hyperbolic CP/W' requires at least 2 maximal efforts with durationSec >= 120.");
    }

    if (pts.length === 2 && pts[0].durationSec === pts[1].durationSec) {
      throw new Error("Efforts must have distinct durations.");
    }
    const fit = fit2pPowerSpace(pts);
    if (!fit) throw new Error("Degenerate effort durations.");
    const { cp, wPrimeJ } = fit;

    if (!(cp > 0) || !(wPrimeJ > 0)) {
      throw new Error(
        `Non-physiological fit (CP=${Math.round(cp)} W, W'=${Math.round(wPrimeJ)} J). Check that shorter efforts have higher power and efforts are truly maximal.`,
      );
    }

    const cleanPts = pts.filter((e) => e.durationSec <= 1_800);
    const excludedPts = pts.filter((e) => e.durationSec > 1_800);
    let canonical2To30MinFit:
      | {
          cpWatts: number;
          wPrimeJ: number;
          r2Power: number | null;
          seeWatts: number | null;
          pointCount: number;
          excludedDurationsSec: number[];
        }
      | undefined;
    if (cleanPts.length >= 2 && excludedPts.length >= 1) {
      const cleanFit = fit2pPowerSpace(cleanPts);
      if (cleanFit && cleanFit.cp > 0 && cleanFit.wPrimeJ > 0) {
        const cleanStats = powerSpaceStats(
          cleanPts,
          (t) => cleanFit.cp + cleanFit.wPrimeJ / t,
          2,
        );
        canonical2To30MinFit = {
          cpWatts: Math.round(cleanFit.cp),
          wPrimeJ: Math.round(cleanFit.wPrimeJ),
          r2Power: cleanStats.r2Power,
          seeWatts: cleanStats.seeWatts,
          pointCount: cleanPts.length,
          excludedDurationsSec: excludedPts.map((p) => Math.round(p.durationSec)),
        };
      }
    }

    const stats = powerSpaceStats(pts, (t) => cp + wPrimeJ / t, 2);
    const tteAt110PctCpSec = Math.round(wPrimeJ / (cp * 0.1));
    assumptionsUsed.push("2-parameter hyperbolic model fit directly in POWER space P(t) = CP + W'/t (duration >= 120 s).");
    assumptionsUsed.push("Goodness-of-fit R² and SEE are computed in power space (W), never inflated work-time space.");
    if (wPrimeJ < 5_000) {
      caveats.push(
        `Fitted W' (${Math.round(wPrimeJ)} J) is unusually low (<5,000 J), suggesting non-maximal efforts or aerobic drift across trials.`,
      );
    }
    if (stats.r2Power !== null && stats.r2Power < 0.7) {
      caveats.push(
        `Poor model fit (R²=${stats.r2Power} < 0.70, SEE=${stats.seeWatts ?? "n/a"} W); efforts may be non-maximal, poorly spaced, or inconsistent.`,
      );
    } else if (
      (stats.r2Power !== null && stats.r2Power < 0.9) ||
      (stats.seeWatts !== null && stats.seeWatts > 15)
    ) {
      caveats.push(
        `Moderate/noisy CP fit (R²=${stats.r2Power ?? "n/a"}, SEE=${stats.seeWatts ?? "n/a"} W; clean maximal TT trials typically achieve R² >= 0.95 and SEE < 10 W). Non-maximal or mass-start race peaks underestimate CP and inflate W'.`,
      );
    }
    const maxDurSec = pts[pts.length - 1]?.durationSec ?? 0;
    if (maxDurSec > 1_800) {
      caveats.push(
        `Long effort duration (${Math.round(maxDurSec / 60)} min > 30 min) included in 2-parameter hyperbolic fit (optimal validity is 2-20 min fresh maximal exhaustive trials). Longer mass-start race or group-ride intervals with drafting, descents, or pacing lulls systematically depress fitted CP and inflate W' — cross-check against dedicated 20-min power (~95% FTP) before downgrading FTP.`,
      );
    }
    if (pts.some((p, i) => i > 0 && p.durationSec > pts[i - 1].durationSec && p.watts > pts[i - 1].watts)) {
      caveats.push(
        "Non-monotonic effort curve detected (a longer duration effort exceeds a shorter duration effort); verify efforts are maximal and clean.",
      );
    }
    if (pts.some((p, i) => i > 0 && p.durationSec === pts[i - 1].durationSec)) {
      caveats.push("Duplicate effort durations were supplied; fit treats repeated durations as separate observations.");
    }
    caveats.push(
      `Theoretical literature projection (Clark et al. 2018 — NOT measured from the submitted efforts/activity): after ~2h of heavy riding, effective CP typically drops ~8% (${Math.round(cp * 0.92)} W) and W' ~20% (${Math.round(wPrimeJ * 0.8)} J).`,
    );

    const safety2p = buildSafetyFields(cp, pts, canonical2To30MinFit);

    return {
      mode: "cp_wprime",
      result: {
        model: "2p",
        cpWatts: Math.round(cp),
        wPrimeJ: Math.round(wPrimeJ),
        ...(input.weightKg && input.weightKg > 0 ? { cpWkg: round2(cp / input.weightKg) } : {}),
        r2Power: stats.r2Power,
        seeWatts: stats.seeWatts,
        tteAt110PctCpSec,
        durability2hEstimate: {
          cpWatts: Math.round(cp * 0.92),
          wPrimeJ: Math.round(wPrimeJ * 0.8),
        },
        pointCount: pts.length,
        ...safety2p,
      },
      assumptionsUsed,
      defaultsApplied,
      caveats,
      safetyDisclaimer: { ...SAFETY_DISCLAIMERS },
      sourceUrl: SOURCE_URLS.physiology,
    };
  }

  // Morton 3-parameter nonlinear fit via bounded Levenberg-Marquardt
  const sprintPts = validAll.filter((p) => p.durationSec <= 15);
  const longPts = validAll.filter((p) => p.durationSec >= 300);
  if (validAll.length < 4 || sprintPts.length === 0 || longPts.length === 0) {
    throw new Error(
      "Morton 3-parameter model requires at least 4 maximal efforts including a short sprint anchor (<= 15 s) and a long anchor (>= 300 s).",
    );
  }

  const obsPmax = Math.max(...sprintPts.map((p) => p.watts));
  const minLong = Math.min(...longPts.map((p) => p.watts));
  const cpMin = Math.max(40, minLong * 0.6);
  const cpMax = Math.max(cpMin + 10, minLong * 1.05);
  const wpMin = 5_000;
  const wpMax = 45_000;
  const pmMin = Math.max(obsPmax * 0.9, cpMax + 50);
  const pmMax = Math.min(2500, Math.max(pmMin + 20, obsPmax * 1.15));

  const weights = validAll.map((p) => {
    const scale = Math.max(0.5, p.watts / 400);
    return 1 / (scale * scale);
  });

  const costFn = (cp: number, wp: number, pm: number) => {
    let s = 0;
    for (let i = 0; i < validAll.length; i++) {
      const r = validAll[i].watts - predictMorton3P(validAll[i].durationSec, cp, wp, pm);
      s += weights[i] * r * r;
    }
    return s;
  };

  const seeds: Array<[number, number, number]> = [
    [clamp(minLong * 0.95, cpMin, cpMax), 20_000, clamp(obsPmax, pmMin, pmMax)],
    [clamp(minLong * 0.88, cpMin, cpMax), 25_000, clamp(obsPmax * 1.05, pmMin, pmMax)],
    [clamp(minLong * 0.98, cpMin, cpMax), 15_000, clamp(obsPmax * 1.02, pmMin, pmMax)],
  ];

  let bestParams = seeds[0];
  let bestCost = costFn(...seeds[0]);

  for (const seed of seeds) {
    let [cp, wp, pm] = seed;
    let cost = costFn(cp, wp, pm);
    let lambda = 1e-3;
    const cpS = 300;
    const wpS = 20_000;
    const pmS = 1200;

    for (let iter = 0; iter < 80; iter++) {
      const jtwj = [
        [0, 0, 0],
        [0, 0, 0],
        [0, 0, 0],
      ];
      const g = [0, 0, 0];
      for (let i = 0; i < validAll.length; i++) {
        const t = validAll[i].durationSec;
        const w = weights[i];
        const res = validAll[i].watts - predictMorton3P(t, cp, wp, pm);
        const j0 = ((predictMorton3P(t, cp + 0.05, wp, pm) - predictMorton3P(t, cp - 0.05, wp, pm)) / 0.1) * cpS;
        const j1 = ((predictMorton3P(t, cp, wp + 20, pm) - predictMorton3P(t, cp, wp - 20, pm)) / 40) * wpS;
        const j2 = ((predictMorton3P(t, cp, wp, pm + 0.5) - predictMorton3P(t, cp, wp, pm - 0.5)) / 1.0) * pmS;
        const J = [j0, j1, j2];
        for (let a = 0; a < 3; a++) {
          g[a] += w * J[a] * res;
          for (let b = 0; b < 3; b++) jtwj[a][b] += w * J[a] * J[b];
        }
      }
      const damped = [
        [jtwj[0][0] * (1 + lambda) + 1e-8, jtwj[0][1], jtwj[0][2]],
        [jtwj[1][0], jtwj[1][1] * (1 + lambda) + 1e-8, jtwj[1][2]],
        [jtwj[2][0], jtwj[2][1], jtwj[2][2] * (1 + lambda) + 1e-8],
      ];
      const inv = invert3x3(damped);
      if (!inv) {
        lambda *= 10;
        if (lambda > 1e8) break;
        continue;
      }
      const step = [
        inv[0][0] * g[0] + inv[0][1] * g[1] + inv[0][2] * g[2],
        inv[1][0] * g[0] + inv[1][1] * g[1] + inv[1][2] * g[2],
        inv[2][0] * g[0] + inv[2][1] * g[1] + inv[2][2] * g[2],
      ];
      const candCp = clamp(cp + step[0] * cpS, cpMin, cpMax);
      const candWp = clamp(wp + step[1] * wpS, wpMin, wpMax);
      const candPm = clamp(pm + step[2] * pmS, pmMin, pmMax);
      const candCost = costFn(candCp, candWp, candPm);
      if (candCost < cost) {
        const rel = (cost - candCost) / Math.max(1e-9, cost);
        cp = candCp;
        wp = candWp;
        pm = candPm;
        cost = candCost;
        lambda = Math.max(1e-7, lambda * 0.3);
        if (rel < 1e-9) break;
      } else {
        lambda *= 5;
        if (lambda > 1e8) break;
      }
    }

    if (cost < bestCost) {
      bestCost = cost;
      bestParams = [cp, wp, pm];
    }
  }

  const [cp, wPrimeJ, pMax] = bestParams;
  const stats = powerSpaceStats(validAll, (t) => predictMorton3P(t, cp, wPrimeJ, pMax), 3);
  assumptionsUsed.push("Anchored Morton 3-parameter hyperbolic model fit via bounded Levenberg-Marquardt in power space.");
  if (stats.r2Power !== null && stats.r2Power < 0.7) {
    caveats.push(
      `Poor model fit (R²=${stats.r2Power} < 0.70, SEE=${stats.seeWatts ?? "n/a"} W); efforts may be non-maximal, poorly spaced, or inconsistent.`,
    );
  } else if (
    (stats.r2Power !== null && stats.r2Power < 0.9) ||
    (stats.seeWatts !== null && stats.seeWatts > 15)
  ) {
    caveats.push(
      `Moderate/noisy CP fit (R²=${stats.r2Power ?? "n/a"}, SEE=${stats.seeWatts ?? "n/a"} W; clean maximal trials typically achieve R² >= 0.95 and SEE < 10 W). Non-maximal or mass-start race peaks underestimate CP and inflate W'.`,
    );
  }
  const hasNonMonotonic3p = validAll.some(
    (p, i) => i > 0 && p.durationSec > validAll[i - 1].durationSec && p.watts > validAll[i - 1].watts,
  );
  if (hasNonMonotonic3p) {
    caveats.push(
      "Non-monotonic effort curve detected (a longer duration effort exceeds a shorter duration effort); verify efforts are maximal and clean.",
    );
  }
  const hasDuplicateDur3p = validAll.some((p, i) => i > 0 && p.durationSec === validAll[i - 1].durationSec);
  if (hasDuplicateDur3p) {
    caveats.push("Duplicate effort durations were supplied; fit treats repeated durations as separate observations.");
  }
  caveats.push(
    `Theoretical literature projection (Clark et al. 2018 — NOT measured from the submitted efforts/activity): after ~2h of heavy riding, effective CP typically drops ~8% (${Math.round(cp * 0.92)} W) and W' ~20% (${Math.round(wPrimeJ * 0.8)} J).`,
  );

  const safety3p = buildSafetyFields(cp, validAll);

  return {
    mode: "cp_wprime",
    result: {
      model: "morton3p",
      cpWatts: Math.round(cp),
      wPrimeJ: Math.round(wPrimeJ),
      pMaxWatts: Math.round(pMax),
      tauSec: round1(wPrimeJ / Math.max(1, pMax - cp)),
      ...(input.weightKg && input.weightKg > 0 ? { cpWkg: round2(cp / input.weightKg) } : {}),
      r2Power: stats.r2Power,
      seeWatts: stats.seeWatts,
      durability2hEstimate: {
        cpWatts: Math.round(cp * 0.92),
        wPrimeJ: Math.round(wPrimeJ * 0.8),
      },
      pointCount: validAll.length,
      ...safety3p,
    },
    assumptionsUsed,
    defaultsApplied,
    caveats,
    safetyDisclaimer: { ...SAFETY_DISCLAIMERS },
    sourceUrl: SOURCE_URLS.physiology,
  };
}

// ============================================================================
// MODE 4: SUBSTRATE / FATMAX (JEUKENDRUP & WALLIS + CHENEVIERE SIN)
// ============================================================================

const M_11 = 1.695;
const M_12 = -1.701;
const M_21 = -2.962;
const M_22 = 4.210;
const DET = M_11 * M_22 - M_12 * M_21;
const A_F = M_22 / DET;
const A_C = -M_12 / DET;
const B_F = -M_21 / DET;
const B_C = M_11 / DET;
// Energy equivalents (kcal/g) per Jeukendrup & Wallis (2005), moderate-to-high intensity table.
const E_F = 9.75;
const E_C = 4.07;
const K_PI = Math.PI / 100;

const VALID_PROFILES: Record<"low" | "active" | "trained" | "very_trained", true> = {
  low: true,
  active: true,
  trained: true,
  very_trained: true,
};

const VALID_SEX: Record<"male" | "female" | "other", true> = {
  male: true,
  female: true,
  other: true,
};

const VALID_FED_STATES: Record<"fasted" | "fed", true> = {
  fasted: true,
  fed: true,
};

const SUBSTRATE_PRESETS = {
  male: {
    low: { mfo: 0.25, fatmax: 43.5 },
    active: { mfo: 0.46, fatmax: 51.0 },
    trained: { mfo: 0.53, fatmax: 56.0 },
    very_trained: { mfo: 0.67, fatmax: 63.0 },
  },
  female: {
    low: { mfo: 0.19, fatmax: 43.5 },
    active: { mfo: 0.35, fatmax: 50.0 },
    trained: { mfo: 0.40, fatmax: 56.0 },
    very_trained: { mfo: 0.51, fatmax: 63.0 },
  },
} as const;

function calcSubstrateFatmax(input: Extract<PhysiologyInput, { mode: "substrate_fatmax" }>): PhysiologyOutput {
  const assumptionsUsed: string[] = [];
  const defaultsApplied: string[] = [];
  const caveats: string[] = [];

  if (!Number.isFinite(input.weightKg) || input.weightKg <= 0) {
    throw new RangeError("weightKg must be a finite positive number.");
  }
  if (input.vo2maxMlKgMin !== undefined && (!Number.isFinite(input.vo2maxMlKgMin) || input.vo2maxMlKgMin <= 3.5)) {
    throw new RangeError("vo2maxMlKgMin must be a finite number greater than resting VO2 (3.5 ml/kg/min).");
  }
  if (input.ftpWatts !== undefined && (!Number.isFinite(input.ftpWatts) || input.ftpWatts <= 0)) {
    throw new RangeError("ftpWatts must be a finite positive number.");
  }

  let vo2max = input.vo2maxMlKgMin;
  if (vo2max === undefined) {
    if (input.ftpWatts && input.ftpWatts > 0) {
      // ACSM leg cycling equation assuming FTP ≈ 85% VO2max
      const vo2AtFtp = (10.8 * input.ftpWatts) / input.weightKg + 7;
      vo2max = vo2AtFtp / 0.85;
      defaultsApplied.push(`vo2maxMlKgMin=${round1(vo2max)} (estimated from ftpWatts at 85% VO2max via ACSM equation)`);
    } else {
      throw new RangeError("Provide either vo2maxMlKgMin or ftpWatts for substrate_fatmax mode.");
    }
  }

  if (vo2max > 100) {
    caveats.push(
      `Estimated or provided VO2max (${round1(vo2max)} ml/kg/min) exceeds realistic elite human ceiling (~90–96 ml/kg/min); verify weightKg, ftpWatts, and vo2maxMlKgMin units.`,
    );
  } else if (vo2max < 15) {
    caveats.push(
      `VO2max (${round1(vo2max)} ml/kg/min) is unusually low (<15 ml/kg/min); verify input units.`,
    );
  }

  const profile = input.profile ?? "trained";
  if (typeof profile !== "string" || !Object.hasOwn(VALID_PROFILES, profile)) {
    throw new RangeError(`Invalid profile '${String(profile)}'. Expected one of: low, active, trained, very_trained.`);
  }
  if (!input.profile) defaultsApplied.push("profile=trained");

  if (input.sex !== undefined && (typeof input.sex !== "string" || !Object.hasOwn(VALID_SEX, input.sex))) {
    throw new RangeError(`Invalid sex '${String(input.sex)}'. Expected one of: male, female, other.`);
  }
  if (input.sex === undefined) {
    defaultsApplied.push("sex=unspecified (male/female average)");
  }

  const fedState = input.fedState ?? "fasted";
  if (typeof fedState !== "string" || !Object.hasOwn(VALID_FED_STATES, fedState)) {
    throw new RangeError(`Invalid fedState '${String(fedState)}'. Expected one of: fasted, fed.`);
  }
  if (!input.fedState) defaultsApplied.push("fedState=fasted");

  const hrMax = input.hrMax ?? 190;
  if (!Number.isFinite(hrMax) || hrMax <= 0) {
    throw new RangeError("hrMax must be a finite positive number.");
  }
  if (input.hrMax === undefined) defaultsApplied.push("hrMax=190 bpm");
  if (input.hrRest !== undefined && input.hrRest >= hrMax) {
    caveats.push(
      `Invalid heart-rate range: hrRest (${Math.round(input.hrRest)} bpm) >= hrMax (${Math.round(hrMax)} bpm); falling back to %HRmax linear estimate.`,
    );
  }

  const basePreset =
    input.sex === "male" || input.sex === "female"
      ? SUBSTRATE_PRESETS[input.sex][profile]
      : {
          mfo: (SUBSTRATE_PRESETS.male[profile].mfo + SUBSTRATE_PRESETS.female[profile].mfo) / 2,
          fatmax: (SUBSTRATE_PRESETS.male[profile].fatmax + SUBSTRATE_PRESETS.female[profile].fatmax) / 2,
        };

  const mfo = fedState === "fed" ? basePreset.mfo * 0.72 : basePreset.mfo;
  const fatmaxPct = fedState === "fed" ? basePreset.fatmax * 0.866 : basePreset.fatmax;
  const x0 = 0;
  const x1 = 87.0;
  const d = (K_PI * (x1 - x0) - Math.PI) / 2;
  const t = -K_PI * x0 - d;
  const s = Math.log(0.5) / Math.log((fatmaxPct - x0) / (x1 - x0));

  const evalAt = (x: number) => {
    const vo2 = ((x / 100) * vo2max! * input.weightKg) / 1000; // L/min
    const u = (K_PI * x + d + t) / (Math.PI + 2 * d);
    const rel = u <= 0 || u >= 1 ? 0 : Math.sin(Math.PI * Math.pow(u, s));
    const fatGMin = Math.min(mfo * rel, vo2 / A_F);
    const choGMin = Math.max(0, (vo2 - A_F * fatGMin) / A_C);
    const fatGh = fatGMin * 60;
    const choGh = choGMin * 60;
    const rer = vo2 > 0 ? (B_F * fatGMin + B_C * choGMin) / vo2 : 0;
    const powerW = Math.max(0, (((x / 100) * vo2max! - 7) * input.weightKg) / 10.8);
    const vo2Reserve = vo2max! - 3.5;
    const hr =
      input.hrRest && input.hrRest > 0 && hrMax > input.hrRest && vo2Reserve > 0
        ? clamp(
            input.hrRest + ((hrMax - input.hrRest) * ((x / 100) * vo2max! - 3.5)) / vo2Reserve,
            input.hrRest,
            hrMax,
          )
        : Math.min(hrMax, (hrMax * (0.64 * x + 37)) / 100);
    return { xPctVo2max: round1(x), fatGPerH: round1(fatGh), choGPerH: round1(choGh), rer: round2(rer), powerW: Math.round(powerW), hrBpm: Math.round(hr) };
  };

  const grid = [];
  for (let x = 30; x <= 95; x += 0.5) grid.push(evalAt(x));
  let maxPt = grid[0];
  for (const pt of grid) {
    if (pt.fatGPerH > maxPt.fatGPerH) maxPt = pt;
  }
  const zonePts = grid.filter((p) => p.fatGPerH >= 0.9 * maxPt.fatGPerH);
  const zoneLow = zonePts[0] ?? maxPt;
  const zoneHigh = zonePts[zonePts.length - 1] ?? maxPt;

  let crossover: ReturnType<typeof evalAt> | null = null;
  for (let i = 0; i < grid.length - 1; i++) {
    if (grid[i].fatGPerH * E_F >= grid[i].choGPerH * E_C && grid[i + 1].fatGPerH * E_F < grid[i + 1].choGPerH * E_C) {
      crossover = grid[i + 1];
    }
  }

  assumptionsUsed.push("Jeukendrup & Wallis (2005) stoichiometry + Cheneviere (2009/2010) SIN curve; fed multiplier per Achten & Jeukendrup (2003).");
  caveats.push("Energy equivalents E_F = 9.75 kcal/g and E_C = 4.07 kcal/g match Jeukendrup & Wallis (2005) moderate-to-high intensity table.");
  caveats.push("Population-based substrate curves have large inter-individual variance; lab gas-exchange testing is required for clinical or elite precision.");

  return {
    mode: "substrate_fatmax",
    result: {
      vo2maxMlKgMin: round1(vo2max),
      fedState,
      fatMax: maxPt,
      fatMaxZone90PctMfo: { low: zoneLow, high: zoneHigh },
      crossoverPoint: crossover,
      energyCoefficients: { eFatKcalPerG: E_F, eChoKcalPerG: E_C },
    },
    assumptionsUsed,
    defaultsApplied,
    caveats,
    safetyDisclaimer: { ...SAFETY_DISCLAIMERS },
    sourceUrl: SOURCE_URLS.physiology,
  };
}

// ============================================================================
// MODE 5: LOAD / TSS / CANONICAL NP / BANISTER TRIMPexp hrTSS
// ============================================================================

function computeCanonicalNp(watts: number[], window = 30): number | null {
  if (!Array.isArray(watts) || watts.length < window) return null;
  let sum = 0;
  let sumFourth = 0;
  let count = 0;
  for (let i = 0; i < watts.length; i++) {
    const val = watts[i];
    if (typeof val !== "number" || !Number.isFinite(val)) return null;
    sum += val;
    if (i >= window) sum -= watts[i - window];
    if (i >= window - 1) {
      const avg = sum / window;
      sumFourth += avg ** 4;
      count += 1;
    }
  }
  if (count === 0) return null;
  return Math.pow(sumFourth / count, 0.25);
}

function calcLoadTss(input: Extract<PhysiologyInput, { mode: "load_tss" }>): PhysiologyOutput {
  const assumptionsUsed: string[] = [];
  const defaultsApplied: string[] = [];
  const caveats: string[] = [];

  if (!Number.isFinite(input.movingTimeSec) || input.movingTimeSec <= 0 || !Number.isFinite(input.ftpWatts) || input.ftpWatts <= 0) {
    throw new RangeError("movingTimeSec and ftpWatts must be finite positive numbers.");
  }
  if (input.avgWatts !== undefined && (!Number.isFinite(input.avgWatts) || input.avgWatts < 0)) {
    throw new RangeError("avgWatts must be a finite non-negative number.");
  }
  if (
    input.normalizedPowerWatts !== undefined &&
    (!Number.isFinite(input.normalizedPowerWatts) || input.normalizedPowerWatts < 0)
  ) {
    throw new RangeError("normalizedPowerWatts must be a finite non-negative number.");
  }
  if (input.sex !== undefined && (typeof input.sex !== "string" || !Object.hasOwn(VALID_SEX, input.sex))) {
    throw new RangeError(`Invalid sex '${String(input.sex)}'. Expected one of: male, female, other.`);
  }

  let normalizedPowerW: number | null = null;
  let avgWatts: number | null = input.avgWatts !== undefined ? input.avgWatts : null;

  if (input.wattsSamples !== undefined) {
    if (!Array.isArray(input.wattsSamples)) {
      throw new RangeError("wattsSamples must be an array of finite numbers.");
    }
    if (input.wattsSamples.length > 50_000) {
      throw new RangeError("wattsSamples exceeds maximum length of 50,000 samples.");
    }
    for (let i = 0; i < input.wattsSamples.length; i++) {
      const s = input.wattsSamples[i];
      if (typeof s !== "number" || !Number.isFinite(s) || s < 0) {
        throw new RangeError(`wattsSamples[${i}] must be a finite non-negative number.`);
      }
    }
    if (input.wattsSamples.length > 0) {
      normalizedPowerW = computeCanonicalNp(input.wattsSamples, 30);
      if (normalizedPowerW === null) {
        caveats.push("Canonical Coggan NP requires >= 30 valid 1 Hz samples (partial leading windows are never averaged).");
      }
      const sampleDiffPct = Math.abs(input.wattsSamples.length - input.movingTimeSec) / input.movingTimeSec;
      if (sampleDiffPct > 0.1) {
        caveats.push(
          `Sample count (${input.wattsSamples.length}) diverges by ${Math.round(sampleDiffPct * 100)}% from movingTimeSec (${Math.round(input.movingTimeSec)} s); canonical NP assumes 1 Hz sampling.`,
        );
      }
      if (avgWatts === null) {
        avgWatts = input.wattsSamples.reduce((a, b) => a + b, 0) / input.wattsSamples.length;
      }
    }
  }

  if (normalizedPowerW === null && input.normalizedPowerWatts !== undefined) {
    normalizedPowerW = input.normalizedPowerWatts;
    assumptionsUsed.push(
      `Using caller-supplied pre-computed Normalized Power (${Math.round(input.normalizedPowerWatts)} W).`,
    );
    if (avgWatts !== null && input.normalizedPowerWatts < avgWatts * 0.98) {
      caveats.push(
        `Caller-supplied normalizedPowerWatts (${Math.round(input.normalizedPowerWatts)} W) is below avgWatts (${Math.round(avgWatts)} W); Normalized Power is normally >= average power, so verify units and inputs.`,
      );
    }
  } else if (normalizedPowerW === null && input.wattsSamples === undefined && avgWatts !== null) {
    normalizedPowerW = avgWatts;
    defaultsApplied.push("normalizedPowerW=avgWatts (no 1 Hz wattsSamples or normalizedPowerWatts provided)");
  }

  const variabilityIndex =
    normalizedPowerW !== null && avgWatts !== null && avgWatts > 0
      ? round3(normalizedPowerW / avgWatts)
      : null;

  let intensityFactor: number | null = null;
  let tss: number | null = null;
  let tssClamped = false;
  if (normalizedPowerW !== null && normalizedPowerW > 0) {
    intensityFactor = normalizedPowerW / input.ftpWatts;
    const rawTss = ((input.movingTimeSec * normalizedPowerW * intensityFactor) / (input.ftpWatts * 3600)) * 100;
    if (rawTss > MAX_TSS) tssClamped = true;
    tss = Math.min(rawTss, MAX_TSS);
  }

  const kilojoules = avgWatts !== null ? (avgWatts * input.movingTimeSec) / 1000 : null;

  // Banister exponential TRIMP-based hrTSS.
  let hrTss: number | null = null;
  let hrTssClamped = false;
  if (
    input.avgHr !== undefined &&
    input.maxHr !== undefined &&
    Number.isFinite(input.avgHr) &&
    Number.isFinite(input.maxHr) &&
    input.avgHr > 0 &&
    input.maxHr > 0
  ) {
    const restHr = input.hrRest ?? 55;
    if (input.hrRest === undefined) defaultsApplied.push("hrRest=55 bpm");
    const lthr = input.lthr ?? Math.round(input.maxHr * 0.92);
    if (input.lthr === undefined) defaultsApplied.push(`lthr=${lthr} bpm (92% maxHr)`);
    if (lthr > input.maxHr) {
      caveats.push(
        `Contradictory heart-rate inputs: lthr (${Math.round(lthr)} bpm) exceeds maxHr (${Math.round(input.maxHr)} bpm); hrTss may be distorted.`,
      );
    }
    const hrRange = input.maxHr - restHr;
    if (hrRange <= 0) {
      caveats.push(
        `Invalid heart-rate range: maxHr (${Math.round(input.maxHr)} bpm) <= hrRest (${Math.round(restHr)} bpm); hrTss omitted.`,
      );
    } else if (input.avgHr <= restHr) {
      caveats.push(
        `avgHr (${Math.round(input.avgHr)} bpm) <= hrRest (${Math.round(restHr)} bpm); hrTss omitted.`,
      );
    } else if (lthr <= restHr) {
      caveats.push(
        `Invalid heart-rate range: lthr (${Math.round(lthr)} bpm) <= hrRest (${Math.round(restHr)} bpm); hrTss omitted.`,
      );
    } else {
      if (input.avgHr > input.maxHr) {
        caveats.push(
          `avgHr (${Math.round(input.avgHr)} bpm) exceeds maxHr (${Math.round(input.maxHr)} bpm); HRR clamped to 1.0.`,
        );
      }
      if (input.sex === undefined) {
        defaultsApplied.push("sex=unspecified (Banister TRIMPexp k=1.67 fallback)");
        caveats.push("sex omitted for hrTss; used conservative Banister TRIMPexp coefficient k=1.67 (male uses k=1.92).");
      }
      const k = input.sex === "male" ? 1.92 : 1.67;
      const hrr = Math.min((input.avgHr - restHr) / hrRange, 1.0);
      const trimpExp = (input.movingTimeSec / 60) * hrr * 0.64 * Math.exp(k * hrr);
      const hrrLthr = (lthr - restHr) / hrRange;
      const trimp1h = 60 * hrrLthr * 0.64 * Math.exp(k * hrrLthr);
      if (trimp1h > 0) {
        const rawHrTss = Math.round((trimpExp / trimp1h) * 100);
        if (rawHrTss > MAX_TSS) {
          hrTssClamped = true;
          tssClamped = true;
        }
        hrTss = Math.min(rawHrTss, MAX_TSS);
      } else {
        caveats.push("Reference 1 h LTHR TRIMP was non-positive; hrTss omitted.");
      }
      assumptionsUsed.push(`hrTss computed via Banister TRIMPexp (k=${k}).`);
    }
  }

  assumptionsUsed.push(`Canonical NP skips first 29 partial samples; TSS and hrTSS are clamped at MAX_TSS=${MAX_TSS}.`);
  if (tssClamped && !hrTssClamped) {
    caveats.push(`Raw TSS exceeded safety ceiling MAX_TSS=${MAX_TSS} and was clamped.`);
  } else if (hrTssClamped) {
    caveats.push(`Raw TSS/hrTSS exceeded safety ceiling MAX_TSS=${MAX_TSS} and was clamped.`);
  }

  return {
    mode: "load_tss",
    result: {
      movingTimeSec: Math.round(input.movingTimeSec),
      ftpWatts: Math.round(input.ftpWatts),
      avgWatts: avgWatts !== null ? Math.round(avgWatts) : null,
      normalizedPowerW: normalizedPowerW !== null ? Math.round(normalizedPowerW) : null,
      variabilityIndex,
      intensityFactor: intensityFactor !== null ? round3(intensityFactor) : null,
      tss: tss !== null ? round1(tss) : null,
      tssClamped,
      kilojoules: kilojoules !== null ? Math.round(kilojoules) : null,
      hrTss,
    },
    assumptionsUsed,
    defaultsApplied,
    caveats,
    safetyDisclaimer: { ...SAFETY_DISCLAIMERS },
    sourceUrl: SOURCE_URLS.physiology,
  };
}

// ============================================================================
// MODE 6: ALTITUDE ADJUSTMENT
// ============================================================================

function calcAltitudeAdjustment(
  input: Extract<PhysiologyInput, { mode: "altitude_adjustment" }>,
): PhysiologyOutput {
  if (!Number.isFinite(input.powerWatts) || input.powerWatts <= 0 || !Number.isFinite(input.altitudeM) || input.altitudeM < 0) {
    throw new RangeError("powerWatts must be a finite positive number and altitudeM must be finite and >= 0.");
  }
  const acclimatized = input.acclimatized ?? false;
  const nonAcclFactor = calculateAltitudePowerFactor(input.altitudeM, false);
  const acclFactor = calculateAltitudePowerFactor(input.altitudeM, true);
  const chosenFactor = acclimatized ? acclFactor : nonAcclFactor;

  return {
    mode: "altitude_adjustment",
    result: {
      seaLevelPowerW: Math.round(input.powerWatts),
      altitudeM: Math.round(input.altitudeM),
      acclimatized,
      retentionFactor: round3(chosenFactor),
      adjustedPowerW: Math.round(input.powerWatts * chosenFactor),
      comparison: {
        nonAcclimatizedPowerW: Math.round(input.powerWatts * nonAcclFactor),
        nonAcclimatizedRetention: round3(nonAcclFactor),
        acclimatizedPowerW: Math.round(input.powerWatts * acclFactor),
        acclimatizedRetention: round3(acclFactor),
      },
    },
    assumptionsUsed: [
      "Altitude aerobic power decrement modeled at ~6.3%/1,000 m above 300 m (non-acclimatized) and ~4.0%/1,000 m (acclimatized), inspired by Wehrlin & Hallen (2006) / Peronnet et al. (1991).",
    ],
    defaultsApplied: input.acclimatized === undefined ? ["acclimatized=false"] : [],
    caveats: [
      "Individual hypoxic sensitivity varies substantially; short anaerobic efforts (W') are far less affected than sustained aerobic power (CP/FTP).",
    ],
    safetyDisclaimer: { ...SAFETY_DISCLAIMERS },
    sourceUrl: SOURCE_URLS.physiology,
  };
}

// ============================================================================
// DISPATCHER
// ============================================================================

export function calculateCyclingPhysiology(input: PhysiologyInput): PhysiologyOutput {
  switch (input.mode) {
    case "zones":
      return calcZones(input);
    case "climb_vam":
      return calcClimbVam(input);
    case "cp_wprime":
      return calcCpWPrime(input);
    case "substrate_fatmax":
      return calcSubstrateFatmax(input);
    case "load_tss":
      return calcLoadTss(input);
    case "altitude_adjustment":
      return calcAltitudeAdjustment(input);
    default:
      throw new RangeError(`Unsupported mode '${String((input as { mode?: unknown }).mode)}'.`);
  }
}
