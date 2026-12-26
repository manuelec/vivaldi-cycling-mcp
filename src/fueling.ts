/**
 * Pure-TypeScript endurance cycling fueling, hydration, sodium, caffeine,
 * and GI distress risk engine.
 *
 * Includes explicit Exercise-Associated Hyponatremia (EAH) fluid caps
 * (never prescribes >100% sweat-loss replacement; caps target fluid intake
 * conservatively with drink-to-thirst guidance and embedded EN/IT safety disclaimers).
 */

import {
  DEFAULT_ALTITUDE_M,
  DEFAULT_HUMIDITY_PCT,
  DEFAULT_TEMP_C,
  SAFETY_DISCLAIMERS,
  SOURCE_URLS,
  type SafetyDisclaimerPair,
} from "./types.ts";

export type FuelingScenario = "recovery" | "endurance" | "tempo" | "gran_fondo" | "race";
export type CaffeineSensitivity = "low" | "moderate" | "high" | "avoid";
export type GlucoseFructoseRatio = "none" | "1:0" | "2:1" | "1:0.8";

export interface FuelingPlanInput {
  durationMinutes: number;
  intensityFactor?: number;
  scenario?: FuelingScenario;
  weightKg: number;
  choToleranceGPerH?: number;
  tempC?: number;
  humidityPct?: number;
  altitudeM?: number;
  sweatRateLPerH?: number;
  sweatSodiumMgPerL?: number;
  includeCaffeine?: boolean;
  caffeineSensitivity?: CaffeineSensitivity;
}

export interface FuelingScheduleBlock {
  startMin: number;
  endMin: number;
  choG: number;
  fluidMl: number;
  sodiumMg: number;
  note: string;
}

export interface CaffeinePlan {
  doseMgKg: number;
  totalDoseMg: number;
  timingMinute: number;
  timingNote: string;
  safetyCeilingMg: number;
}

export interface FuelingPlanOutput {
  durationMinutes: number;
  intensityFactor: number;
  scenario: FuelingScenario;
  choGPerH: number;
  totalChoG: number;
  glucoseFructoseRatio: GlucoseFructoseRatio;
  sweatRateLPerH: number;
  sweatRateSource: "user_override" | "modeled";
  fluidMlPerH: number;
  totalFluidL: number;
  eahSafetyCapMlPerH: number;
  sodiumMgPerH: number;
  totalSodiumMg: number;
  sweatSodiumMgPerL: number;
  caffeinePlan: CaffeinePlan | null;
  giDistressRisk: {
    score: number; // 0..100
    level: "low" | "moderate" | "high";
    drivers: string[];
  };
  scheduleBlocks: FuelingScheduleBlock[];
  assumptionsUsed: string[];
  defaultsApplied: string[];
  safetyDisclaimer: SafetyDisclaimerPair;
  sourceUrl: string;
}

const SCENARIO_DEFAULT_IF: Record<FuelingScenario, number> = {
  recovery: 0.55,
  endurance: 0.65,
  tempo: 0.75,
  gran_fondo: 0.78,
  race: 0.85,
};

const SCENARIO_CHO_MULT: Record<FuelingScenario, number> = {
  recovery: 0.85,
  endurance: 0.95,
  tempo: 1.0,
  gran_fondo: 1.08,
  race: 1.12,
};

const VALID_CAFFEINE_SENSITIVITIES: Record<CaffeineSensitivity, true> = {
  low: true,
  moderate: true,
  high: true,
  avoid: true,
};

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return v < lo ? lo : v > hi ? hi : v;
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function assertFiniteOptional(val: number | undefined, field: string): void {
  if (val !== undefined && !Number.isFinite(val)) {
    throw new RangeError(`${field} must be a finite number.`);
  }
}

/**
 * Estimate hourly sweat rate (L/h) from body mass, intensity, ambient temperature,
 * relative humidity, and altitude (conservative empirical endurance model).
 */
export function estimateSweatRateLPerH(params: {
  weightKg: number;
  intensityFactor: number;
  tempC: number;
  humidityPct: number;
  altitudeM: number;
}): number {
  const { weightKg, intensityFactor, tempC, humidityPct, altitudeM } = params;
  if (
    !Number.isFinite(weightKg) ||
    weightKg <= 0 ||
    !Number.isFinite(intensityFactor) ||
    !Number.isFinite(tempC) ||
    !Number.isFinite(humidityPct) ||
    !Number.isFinite(altitudeM)
  ) {
    throw new RangeError("estimateSweatRateLPerH inputs must be finite (and weightKg > 0).");
  }
  // Base sweat rate at moderate intensity (~0.75 IF), 18°C, 50% RH for 70 kg ≈ 0.70 L/h
  const massScale = clamp(weightKg / 70, 0.65, 1.45);
  const intensityTerm = clamp(0.65 + (intensityFactor - 0.55) * 1.15, 0.55, 1.35);
  const tempTerm =
    tempC <= 10
      ? 0.55
      : tempC <= 20
        ? 0.55 + ((tempC - 10) / 10) * 0.45
        : 1.0 + (tempC - 20) * 0.055;
  const humidityFactor = tempC >= 20 ? 1.0 + Math.max(0, humidityPct - 50) * 0.004 : 1.0;
  // Higher altitude has drier air (slightly increased respiratory/insensible loss)
  const altitudeBonus = altitudeM > 1000 ? 0.05 * ((altitudeM - 1000) / 1000) : 0;
  const rate = 0.72 * massScale * intensityTerm * tempTerm * humidityFactor + altitudeBonus;
  return clamp(rate, 0.35, 2.2);
}

export function calculateFuelingPlan(input: FuelingPlanInput): FuelingPlanOutput {
  if (!input || !Number.isFinite(input.durationMinutes) || input.durationMinutes <= 0) {
    throw new RangeError("durationMinutes must be a finite positive number.");
  }
  if (!Number.isFinite(input.weightKg) || input.weightKg <= 0) {
    throw new RangeError("weightKg must be a finite positive number.");
  }
  assertFiniteOptional(input.intensityFactor, "intensityFactor");
  assertFiniteOptional(input.choToleranceGPerH, "choToleranceGPerH");
  assertFiniteOptional(input.tempC, "tempC");
  assertFiniteOptional(input.humidityPct, "humidityPct");
  assertFiniteOptional(input.altitudeM, "altitudeM");
  assertFiniteOptional(input.sweatSodiumMgPerL, "sweatSodiumMgPerL");
  if (input.sweatRateLPerH !== undefined && (!Number.isFinite(input.sweatRateLPerH) || input.sweatRateLPerH <= 0)) {
    throw new RangeError("sweatRateLPerH must be a finite positive number.");
  }

  const defaultsApplied: string[] = [];
  const assumptionsUsed: string[] = [];

  const durationMinutes = clamp(input.durationMinutes, 15, 1440);
  const durationHours = durationMinutes / 60;
  const weightKg = clamp(input.weightKg, 35, 160);

  let scenario: FuelingScenario = "gran_fondo";
  if (input.scenario !== undefined) {
    if (typeof input.scenario !== "string" || !Object.hasOwn(SCENARIO_DEFAULT_IF, input.scenario)) {
      throw new RangeError(`Invalid scenario '${String(input.scenario)}'.`);
    }
    scenario = input.scenario;
  } else {
    defaultsApplied.push("scenario=gran_fondo");
  }

  let caffeineSensitivity: CaffeineSensitivity = "moderate";
  if (input.caffeineSensitivity !== undefined) {
    if (
      typeof input.caffeineSensitivity !== "string" ||
      !Object.hasOwn(VALID_CAFFEINE_SENSITIVITIES, input.caffeineSensitivity)
    ) {
      throw new RangeError(`Invalid caffeineSensitivity '${String(input.caffeineSensitivity)}'.`);
    }
    caffeineSensitivity = input.caffeineSensitivity;
  } else if (input.includeCaffeine) {
    defaultsApplied.push("caffeineSensitivity=moderate");
  }

  let intensityFactor = SCENARIO_DEFAULT_IF[scenario];
  if (input.intensityFactor !== undefined) {
    intensityFactor = clamp(input.intensityFactor, 0.4, 1.2);
  } else {
    defaultsApplied.push(`intensityFactor=${intensityFactor} (from scenario=${scenario})`);
  }

  let choToleranceGPerH = 75;
  if (input.choToleranceGPerH !== undefined) {
    choToleranceGPerH = clamp(input.choToleranceGPerH, 30, 120);
  } else {
    defaultsApplied.push("choToleranceGPerH=75 g/h");
  }

  let tempC = DEFAULT_TEMP_C;
  if (input.tempC !== undefined) {
    tempC = clamp(input.tempC, -15, 45);
  } else {
    defaultsApplied.push(`tempC=${DEFAULT_TEMP_C}°C`);
  }

  let humidityPct = DEFAULT_HUMIDITY_PCT;
  if (input.humidityPct !== undefined) {
    humidityPct = clamp(input.humidityPct, 0, 100);
  } else {
    defaultsApplied.push(`humidityPct=${DEFAULT_HUMIDITY_PCT}%`);
  }

  let altitudeM = DEFAULT_ALTITUDE_M;
  if (input.altitudeM !== undefined) {
    altitudeM = clamp(input.altitudeM, 0, 4500);
  } else {
    defaultsApplied.push(`altitudeM=${DEFAULT_ALTITUDE_M} m`);
  }

  // 1. Exogenous carbohydrate target (0 g/h for <45 min low-intensity; otherwise 30–120 g/h)
  const isShortEasyRide = durationMinutes < 45 && intensityFactor < 0.7;
  let rawChoGPerH = 0;
  let choGPerH = 0;

  if (!isShortEasyRide) {
    if (durationMinutes <= 60) {
      rawChoGPerH = intensityFactor >= 0.85 ? 40 : 30;
    } else if (durationMinutes <= 90) {
      rawChoGPerH = 35 + Math.max(0, intensityFactor - 0.6) * 60;
    } else if (durationMinutes <= 180) {
      rawChoGPerH = 55 + Math.max(0, intensityFactor - 0.6) * 90;
    } else {
      rawChoGPerH = 65 + Math.max(0, intensityFactor - 0.6) * 115;
    }
    // Altitude increases relative glycolytic carbohydrate reliance slightly (~+4% per 1000 m above 1500 m, capped +10%)
    const altitudeChoBump = altitudeM > 1500 ? 1 + Math.min(0.1, ((altitudeM - 1500) / 1000) * 0.04) : 1.0;
    const massChoScale = clamp(Math.pow(weightKg / 70, 0.2), 0.9, 1.12);
    rawChoGPerH = rawChoGPerH * SCENARIO_CHO_MULT[scenario] * altitudeChoBump * massChoScale;

    // Strictly cap intake at declared gut tolerance (ceiling bounded within 30..120 g/h)
    const choCeiling = Math.min(120, Math.max(30, choToleranceGPerH));
    choGPerH = Math.round(clamp(rawChoGPerH, 30, choCeiling));
  }

  const totalChoG = Math.round(choGPerH * durationHours);
  const glucoseFructoseRatio: GlucoseFructoseRatio =
    choGPerH === 0
      ? "none"
      : choGPerH <= 50
        ? "1:0"
        : choGPerH <= 80
          ? "2:1"
          : "1:0.8";

  if (isShortEasyRide) {
    assumptionsUsed.push(
      "Short low-intensity ride (<45 min, IF < 0.70): water only (0 g/h CHO; optional carbohydrate mouth rinse).",
    );
  } else {
    assumptionsUsed.push(
      `CHO ratio uses ${glucoseFructoseRatio} (none at 0 g/h; 1:0 single-source glucose <=50 g/h; 2:1 for 51–80 g/h; 1:0.8 above 80 g/h).`,
    );
  }

  // 2. Sweat rate & EAH-safe hydration target
  const hasSweatOverride = input.sweatRateLPerH !== undefined;
  const sweatRateLPerH = round2(
    hasSweatOverride
      ? clamp(input.sweatRateLPerH as number, 0.25, 3.0)
      : estimateSweatRateLPerH({ weightKg, intensityFactor, tempC, humidityPct, altitudeM }),
  );
  if (!hasSweatOverride) {
    defaultsApplied.push(`sweatRateLPerH=modeled (${sweatRateLPerH} L/h)`);
  }

  // EAH SAFETY CAP: min(950 ml/h, 85% of sweatRateMlPerH). Use Math.floor so <= 85.0% holds strictly.
  const eahSafetyCapMlPerH = Math.min(950, Math.floor(sweatRateLPerH * 1000 * 0.85));
  const replacementFraction = durationMinutes <= 90 ? 0.65 : tempC >= 25 ? 0.8 : 0.72;
  const rawFluidMlPerH = sweatRateLPerH * 1000 * replacementFraction;
  const lowerFluidMlPerH = Math.min(250, eahSafetyCapMlPerH);
  const fluidMlPerH = Math.min(eahSafetyCapMlPerH, Math.round(Math.max(lowerFluidMlPerH, rawFluidMlPerH)));
  const totalFluidL = round2((fluidMlPerH * durationHours) / 1000);

  assumptionsUsed.push(
    `Hydration target (${fluidMlPerH} ml/h) is safely capped at <= ${eahSafetyCapMlPerH} ml/h (85% of estimated sweat loss, max 950 ml/h) to reduce risk of exercise-associated hyponatremia (EAH). Drink to thirst.`,
  );

  // 3. Sodium replacement (default 900 mg/L sweat Na with transparent 400–1800 mg/L caveat)
  let sweatSodiumMgPerL = 900;
  if (input.sweatSodiumMgPerL !== undefined) {
    sweatSodiumMgPerL = Math.round(clamp(input.sweatSodiumMgPerL, 300, 2000));
  } else {
    defaultsApplied.push("sweatSodiumMgPerL=900 mg/L (population range ~400–1800 mg/L)");
  }
  // Replace ~55–68% of sweat sodium losses, bounded conservatively to 200–1200 mg/h
  const sodiumReplacementFraction = durationMinutes >= 180 || tempC >= 26 ? 0.68 : 0.55;
  const rawSodiumMgPerH = sweatRateLPerH * sweatSodiumMgPerL * sodiumReplacementFraction;
  const sodiumMgPerH = Math.round(clamp(rawSodiumMgPerH, 200, 1200));
  const totalSodiumMg = Math.round(sodiumMgPerH * durationHours);
  assumptionsUsed.push(
    `Sweat sodium varies widely (400–1800 mg/L); default 900 mg/L is used unless measured via sweat patch test.`,
  );

  // 4. Optional caffeine dosing (safe ceiling <= 400 mg and <= 6 mg/kg; "avoid" ALWAYS prescribes 0 mg / null)
  let caffeinePlan: CaffeinePlan | null = null;
  if (caffeineSensitivity === "avoid") {
    caffeinePlan = null;
    assumptionsUsed.push("Caffeine explicitly avoided (caffeineSensitivity='avoid'); 0 mg prescribed.");
  } else if (input.includeCaffeine) {
    const targetMgKg = caffeineSensitivity === "high" ? 1.5 : caffeineSensitivity === "low" ? 3.5 : 2.5;
    const safetyCeilingMg = Math.min(400, Math.round(weightKg * 6));
    const totalDoseMg = Math.min(safetyCeilingMg, Math.round(weightKg * targetMgKg));
    const timingMinute =
      durationMinutes > 180
        ? Math.round(durationMinutes - 60)
        : durationMinutes > 90
          ? Math.round(durationMinutes * 0.55)
          : 0;
    caffeinePlan = {
      doseMgKg: round2(totalDoseMg / weightKg),
      totalDoseMg,
      timingMinute,
      timingNote:
        timingMinute === 0
          ? "Optional pre-start (~45 min before start); avoid if racing late evening."
          : `Take ~${timingMinute} min into the ride (about ${Math.max(30, Math.round(durationMinutes - timingMinute))} min before the key effort/finish).`,
      safetyCeilingMg,
    };
  }

  // 5. Quantitative GI distress risk index (0..100)
  // Compute base CHO load from demand (independent of capping down to lower gut tolerance)
  // so lowering choToleranceGPerH is guaranteed monotonically non-decreasing in GI risk score.
  const drivers: string[] = [];
  let riskScore = 10;
  const choDemandForRisk = isShortEasyRide ? 0 : Math.min(120, Math.max(choGPerH, Math.round(rawChoGPerH)));
  const wasCappedByTolerance = !isShortEasyRide && rawChoGPerH > choToleranceGPerH;
  if (choDemandForRisk > 90) {
    riskScore += 28;
    drivers.push(
      wasCappedByTolerance
        ? "Uncapped CHO demand (>90 g/h before gut-tolerance cap; raising ceiling requires gut training and 1:0.8 ratio)."
        : "Very high CHO demand (>90 g/h requires prior gut training and 1:0.8 ratio).",
    );
  } else if (choDemandForRisk > 70) {
    riskScore += 15;
    drivers.push(
      wasCappedByTolerance
        ? "Elevated uncapped CHO demand (71–90 g/h before gut-tolerance cap)."
        : "Elevated CHO demand (71–90 g/h).",
    );
  }
  const excessOverRawDemand = wasCappedByTolerance ? rawChoGPerH - choToleranceGPerH : 0;
  if (excessOverRawDemand > 0) {
    riskScore += Math.min(20, Math.round(excessOverRawDemand * 0.8));
    drivers.push("Energy demand exceeds declared gut tolerance; intake was capped at tolerance.");
  }
  if (tempC >= 30 || (tempC >= 26 && humidityPct >= 70)) {
    riskScore += 20;
    drivers.push("High thermal load diverts blood away from the gut.");
  } else if (tempC >= 25) {
    riskScore += 10;
    drivers.push("Warm conditions increase GI sensitivity.");
  }
  if (intensityFactor >= 0.85) {
    riskScore += 18;
    drivers.push("High intensity (>=0.85 IF) slows gastric emptying.");
  } else if (intensityFactor >= 0.78) {
    riskScore += 8;
    drivers.push("Sustained race/tempo intensity modestly reduces gut perfusion.");
  }
  if (durationMinutes >= 240) {
    riskScore += 10;
    drivers.push("Long duration (>4 h) increases cumulative GI fatigue.");
  }
  const score = Math.round(clamp(riskScore, 0, 100));
  const level: "low" | "moderate" | "high" = score >= 60 ? "high" : score >= 35 ? "moderate" : "low";
  if (drivers.length === 0) {
    drivers.push("Moderate intake, temperate conditions, and manageable intensity.");
  }

  // 6. Schedule blocks (20–30 min intervals)
  const blockSizeMin = durationMinutes <= 90 ? 20 : 30;
  const scheduleBlocks: FuelingScheduleBlock[] = [];
  for (let start = 0; start < durationMinutes; start += blockSizeMin) {
    const end = Math.min(durationMinutes, start + blockSizeMin);
    const blockHours = (end - start) / 60;
    const isFinal = end === durationMinutes && durationMinutes - start >= 15;
    const note =
      choGPerH === 0
        ? "Water only (sip to thirst); optional carbohydrate mouth rinse."
        : start === 0
          ? "Start fueling early; sip fluids gradually."
          : isFinal
            ? "Prefer fast-absorbing liquids/gels in final block; avoid heavy solids."
            : choGPerH > 80
              ? `Use ${glucoseFructoseRatio} mix (bottle + gel/chew).`
              : choGPerH <= 50
                ? "Single-source glucose (1:0) or light chew/drink mix; sip steadily."
                : "Sip bottle consistently and alternate chews/bars/gels.";
    scheduleBlocks.push({
      startMin: start,
      endMin: end,
      choG: Math.round(choGPerH * blockHours),
      fluidMl: Math.round(fluidMlPerH * blockHours),
      sodiumMg: Math.round(sodiumMgPerH * blockHours),
      note,
    });
  }

  return {
    durationMinutes: Math.round(durationMinutes),
    intensityFactor: round2(intensityFactor),
    scenario,
    choGPerH,
    totalChoG,
    glucoseFructoseRatio,
    sweatRateLPerH,
    sweatRateSource: hasSweatOverride ? "user_override" : "modeled",
    fluidMlPerH,
    totalFluidL,
    eahSafetyCapMlPerH,
    sodiumMgPerH,
    totalSodiumMg,
    sweatSodiumMgPerL,
    caffeinePlan,
    giDistressRisk: { score, level, drivers },
    scheduleBlocks,
    assumptionsUsed,
    defaultsApplied,
    safetyDisclaimer: { ...SAFETY_DISCLAIMERS },
    sourceUrl: SOURCE_URLS.fueling,
  };
}
