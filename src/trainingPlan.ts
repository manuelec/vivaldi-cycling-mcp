// Copyright 2026 Manuele Caddeo (Vivaldi Cycling)
// SPDX-License-Identifier: Apache-2.0

/**
 * Vivaldi Cycling — Deterministic Periodized Training Plan Engine (v2).
 *
 * Pure, stateless, zero-dependency TypeScript (Cloudflare Workers portable).
 * Replaces the legacy template-ID builder with:
 * - Coggan-exact NP/IF/TSS/zone-time math derived directly from structured
 *   interval blocks (zero impossible IF > 1.00 hour-long prescriptions).
 * - Full multi-phase macrocycle builder (1..12 weeks) supporting granfondo_prep,
 *   Bosquet 2-week taper, Buchheit 3-week VO2max overload cap, and readiness
 *   gates (off_season_transition, returning_from_break, acute fatigue TSB < -25).
 * - Hard-constrained day scheduling honoring availableDays, trainingDaysPerWeek,
 *   per-day maxSessionMinutesByDay caps, recovery-week rest guarantees, and
 *   cross-week HIT spacing (minimum 48 h gap including Sunday -> Monday).
 * - Daily Banister/Coggan PMC simulation (CTL tau=42, ATL tau=7, TSB) with
 *   automatic weekly CTL ramp-rate trimming (<= +8 CTL/week on build weeks).
 * - Built-in 10-invariant self-auditor returned transparently to callers.
 */

import { SAFETY_DISCLAIMERS, SOURCE_URLS, type SafetyDisclaimerPair } from "./types.ts";

// ============================================================================
// PUBLIC TYPES & CONSTANTS
// ============================================================================

export type TrainingPlanMode = "hours" | "tss";
export type RiderProfile =
  | "all_rounder"
  | "climber"
  | "sprinter"
  | "time_trialist"
  | "puncheur"
  | "gravel";
export type ReadinessState =
  | "normal"
  | "fatigued"
  | "returning_from_break"
  | "off_season_transition";
export type MesocycleType =
  | "base_building"
  | "polarized"
  | "pyramidal"
  | "threshold_development"
  | "norwegian_subthreshold"
  | "vo2max_block"
  | "race_specific"
  | "peak_taper"
  | "sprint_power"
  | "maintenance"
  | "granfondo_prep";
export type WorkoutZone =
  | "rest"
  | "recovery"
  | "endurance"
  | "long_endurance"
  | "tempo"
  | "sweetspot"
  | "norwegian_subthreshold"
  | "threshold"
  | "vo2max"
  | "anaerobic"
  | "openers"
  | "race";

export const RIDER_PROFILES: readonly RiderProfile[] = [
  "all_rounder",
  "climber",
  "sprinter",
  "time_trialist",
  "puncheur",
  "gravel",
];

export const READINESS_STATES: readonly ReadinessState[] = [
  "normal",
  "fatigued",
  "returning_from_break",
  "off_season_transition",
];

export const MESOCYCLE_TYPES: readonly MesocycleType[] = [
  "base_building",
  "polarized",
  "pyramidal",
  "threshold_development",
  "norwegian_subthreshold",
  "vo2max_block",
  "race_specific",
  "peak_taper",
  "sprint_power",
  "maintenance",
  "granfondo_prep",
];

const DAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;

export interface TrainingPlanInput {
  athlete: {
    ftpWatts: number;
    weightKg: number;
    cpWatts?: number;
    currentCtl?: number;
    currentAtl?: number;
    riderProfile?: RiderProfile;
    readinessState?: ReadinessState;
  };
  goal: {
    mesocycleType: MesocycleType;
    numWeeks: number;
    mode: TrainingPlanMode;
    weeklyHours?: number;
    weeklyTss?: number;
    targetRaceDayIndex?: number;
  };
  schedule: {
    availableDays: boolean[];
    trainingDaysPerWeek?: number;
    preferredLongDay?: "saturday" | "sunday";
    maxSessionMinutesByDay?: Array<number | null>;
  };
}

export interface IntervalBlockTemplate {
  phase: "warmup" | "work" | "recovery" | "cooldown";
  durationMin: number;
  pctFtpLow: number;
  pctFtpHigh: number;
  repeats?: number;
  recoveryMin?: number;
  recoveryPctFtp?: number;
  cadenceRpm?: string;
  description: string;
}

export interface WorkoutIntervalBlock extends IntervalBlockTemplate {
  wattsLow: number;
  wattsHigh: number;
}

export interface ZoneTimeBreakdown {
  lowMin: number;
  moderateMin: number;
  highMin: number;
}

export interface WorkoutCatalogEntry {
  id: string;
  name: string;
  zone: WorkoutZone;
  intensity: "rest" | "easy" | "moderate" | "hard" | "very_hard";
  minWkg: number;
  durationMin: number;
  intensityFactor: number;
  tss: number;
  zoneTimeMin: ZoneTimeBreakdown;
  blocks: IntervalBlockTemplate[];
}

export interface AthleteLevelInfo {
  label: string;
  minWkg: number;
  maxWkg: number;
  maxDailyTss: number;
  maxHardDurationMin: number;
}

export interface PlannedSession {
  dayIndex: number;
  dayName: string;
  workoutId: string;
  name: string;
  zone: WorkoutZone;
  intensity: "rest" | "easy" | "moderate" | "hard" | "very_hard";
  durationMin: number;
  intensityFactor: number;
  tss: number;
  intervals: WorkoutIntervalBlock[];
  fuelingHint: string;
  rationale: string;
}

export interface PlannedWeek {
  weekNumber: number;
  phase: string;
  blockType: MesocycleType | "transition" | "recovery" | "sharpening" | "race_taper";
  isRecoveryWeek: boolean;
  targetTss: number;
  actualTss: number;
  targetMinutes: number | null;
  actualMinutes: number;
  trainingDaysCount: number;
  restDaysCount: number;
  zoneDistributionPct: {
    lowPct: number;
    moderatePct: number;
    highPct: number;
  };
  projectedPmcEnd: {
    ctl: number;
    atl: number;
    tsb: number;
    ctlRampFromPrevWeek: number;
  };
  sessions: PlannedSession[];
  notes: string;
}

export interface PlanValidationReport {
  valid: boolean;
  checksPassed: string[];
  warnings: string[];
}

export interface TrainingPlanOutput {
  summary: {
    athleteLevel: string;
    wkg: number;
    ftpWatts: number;
    effectiveMesocycle: MesocycleType | "transition";
    numWeeks: number;
    mode: TrainingPlanMode;
    requestedWeeklyHours: number | null;
    requestedWeeklyTss: number | null;
    adjustedWeeklyTss: number;
    adjustedWeeklyHours: number | null;
    totalPlannedTss: number;
    totalPlannedHours: number;
    startingCtl: number;
    startingAtl: number;
    startingTsb: number;
    endingCtl: number;
    endingAtl: number;
    endingTsb: number;
    readinessState: ReadinessState;
  };
  weeks: PlannedWeek[];
  adjustmentsApplied: string[];
  validation: PlanValidationReport;
  assumptionsUsed: string[];
  defaultsApplied: string[];
  safetyDisclaimer: SafetyDisclaimerPair;
  sourceUrl: string;
}

// ============================================================================
// MATH HELPERS
// ============================================================================

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function pctToWatts(ftp: number, pct: number): number {
  return Math.max(0, Math.round((ftp * pct) / 100));
}

function computeCogganMetrics(blocks: IntervalBlockTemplate[]): {
  durationMin: number;
  intensityFactor: number;
  tss: number;
  zoneTimeMin: ZoneTimeBreakdown;
} {
  if (blocks.length === 0) {
    return {
      durationMin: 0,
      intensityFactor: 0,
      tss: 0,
      zoneTimeMin: { lowMin: 0, moderateMin: 0, highMin: 0 },
    };
  }

  let totalMin = 0;
  let fourthSum = 0;
  let lowMin = 0;
  let moderateMin = 0;
  let highMin = 0;

  const addSeg = (min: number, pctMid: number) => {
    if (min <= 0) return;
    totalMin += min;
    const ratio = pctMid / 100;
    fourthSum += min * Math.pow(ratio, 4);
    if (pctMid < 76) lowMin += min;
    else if (pctMid <= 102) moderateMin += min;
    else highMin += min;
  };

  for (const b of blocks) {
    const mid = (b.pctFtpLow + b.pctFtpHigh) * 0.5;
    const reps = b.repeats && b.repeats > 1 ? b.repeats : 1;
    for (let r = 0; r < reps; r++) {
      addSeg(b.durationMin, mid);
      if (r < reps - 1 && b.recoveryMin && b.recoveryMin > 0) {
        addSeg(b.recoveryMin, b.recoveryPctFtp ?? 50);
      }
    }
  }

  if (totalMin <= 0) {
    return {
      durationMin: 0,
      intensityFactor: 0,
      tss: 0,
      zoneTimeMin: { lowMin: 0, moderateMin: 0, highMin: 0 },
    };
  }

  const intensityFactor = Math.pow(fourthSum / totalMin, 0.25);
  const tss = Math.round(intensityFactor * intensityFactor * (totalMin / 60) * 100);

  return {
    durationMin: Math.round(totalMin * 10) / 10,
    intensityFactor: round2(intensityFactor),
    tss,
    zoneTimeMin: {
      lowMin: Math.round(lowMin * 10) / 10,
      moderateMin: Math.round(moderateMin * 10) / 10,
      highMin: Math.round(highMin * 10) / 10,
    },
  };
}

function makeWorkout(
  spec: Omit<WorkoutCatalogEntry, "durationMin" | "intensityFactor" | "tss" | "zoneTimeMin">,
): WorkoutCatalogEntry {
  const metrics = computeCogganMetrics(spec.blocks);
  return {
    ...spec,
    durationMin: metrics.durationMin,
    intensityFactor: metrics.intensityFactor,
    tss: metrics.tss,
    zoneTimeMin: metrics.zoneTimeMin,
  };
}

// ============================================================================
// STRUCTURED COGGAN-EXACT WORKOUT CATALOG (44 TEMPLATES)
// ============================================================================

const WORKOUT_CATALOG_INTERNAL: readonly WorkoutCatalogEntry[] = [
  makeWorkout({
    id: "rest_day",
    name: "Rest Day",
    zone: "rest",
    intensity: "rest",
    minWkg: 0,
    blocks: [],
  }),
  // Recovery (Z1)
  makeWorkout({
    id: "rec_30",
    name: "Easy Spin 30'",
    zone: "recovery",
    intensity: "easy",
    minWkg: 0,
    blocks: [
      { phase: "work", durationMin: 30, pctFtpLow: 45, pctFtpHigh: 55, cadenceRpm: "85-95", description: "Very light active recovery spin" },
    ],
  }),
  makeWorkout({
    id: "rec_45",
    name: "Active Recovery 45'",
    zone: "recovery",
    intensity: "easy",
    minWkg: 0,
    blocks: [
      { phase: "work", durationMin: 45, pctFtpLow: 48, pctFtpHigh: 56, cadenceRpm: "85-95", description: "Relaxed aerobic flush, low torque" },
    ],
  }),
  makeWorkout({
    id: "rec_60",
    name: "Active Recovery 60'",
    zone: "recovery",
    intensity: "easy",
    minWkg: 0,
    blocks: [
      { phase: "work", durationMin: 60, pctFtpLow: 48, pctFtpHigh: 56, cadenceRpm: "85-95", description: "Steady Z1 recovery ride on flat terrain" },
    ],
  }),
  // Endurance (Z2)
  makeWorkout({
    id: "end_45",
    name: "Endurance Z2 45'",
    zone: "endurance",
    intensity: "easy",
    minWkg: 0,
    blocks: [
      { phase: "warmup", durationMin: 10, pctFtpLow: 50, pctFtpHigh: 60, description: "Gradual spin-up" },
      { phase: "work", durationMin: 30, pctFtpLow: 64, pctFtpHigh: 72, cadenceRpm: "85-95", description: "Steady conversational Z2" },
      { phase: "cooldown", durationMin: 5, pctFtpLow: 48, pctFtpHigh: 56, description: "Easy cooldown" },
    ],
  }),
  makeWorkout({
    id: "end_60",
    name: "Endurance Z2 60'",
    zone: "endurance",
    intensity: "easy",
    minWkg: 0,
    blocks: [
      { phase: "warmup", durationMin: 10, pctFtpLow: 50, pctFtpHigh: 62, description: "Easy progressive warmup" },
      { phase: "work", durationMin: 45, pctFtpLow: 65, pctFtpHigh: 73, cadenceRpm: "85-95", description: "Steady aerobic endurance Z2" },
      { phase: "cooldown", durationMin: 5, pctFtpLow: 48, pctFtpHigh: 56, description: "Easy cooldown" },
    ],
  }),
  makeWorkout({
    id: "end_75",
    name: "Endurance Z2 75'",
    zone: "endurance",
    intensity: "easy",
    minWkg: 0,
    blocks: [
      { phase: "warmup", durationMin: 10, pctFtpLow: 50, pctFtpHigh: 62, description: "Progressive warmup" },
      { phase: "work", durationMin: 60, pctFtpLow: 65, pctFtpHigh: 73, cadenceRpm: "85-95", description: "Steady Z2 base riding" },
      { phase: "cooldown", durationMin: 5, pctFtpLow: 48, pctFtpHigh: 56, description: "Easy spin down" },
    ],
  }),
  makeWorkout({
    id: "end_90",
    name: "Endurance Z2 90'",
    zone: "endurance",
    intensity: "easy",
    minWkg: 0,
    blocks: [
      { phase: "warmup", durationMin: 10, pctFtpLow: 50, pctFtpHigh: 62, description: "Warmup" },
      { phase: "work", durationMin: 70, pctFtpLow: 66, pctFtpHigh: 74, cadenceRpm: "85-95", description: "Consistent aerobic Z2" },
      { phase: "cooldown", durationMin: 10, pctFtpLow: 48, pctFtpHigh: 58, description: "Cooldown" },
    ],
  }),
  makeWorkout({
    id: "end_105",
    name: "Endurance Z2 105'",
    zone: "endurance",
    intensity: "easy",
    minWkg: 0,
    blocks: [
      { phase: "warmup", durationMin: 10, pctFtpLow: 50, pctFtpHigh: 62, description: "Warmup" },
      { phase: "work", durationMin: 85, pctFtpLow: 65, pctFtpHigh: 73, cadenceRpm: "85-95", description: "Steady Z2 endurance" },
      { phase: "cooldown", durationMin: 10, pctFtpLow: 48, pctFtpHigh: 58, description: "Cooldown" },
    ],
  }),
  makeWorkout({
    id: "end_120",
    name: "Endurance Z2 2h",
    zone: "endurance",
    intensity: "easy",
    minWkg: 0,
    blocks: [
      { phase: "warmup", durationMin: 10, pctFtpLow: 50, pctFtpHigh: 62, description: "Warmup" },
      { phase: "work", durationMin: 100, pctFtpLow: 65, pctFtpHigh: 73, cadenceRpm: "85-95", description: "Aerobic base Z2 ride" },
      { phase: "cooldown", durationMin: 10, pctFtpLow: 48, pctFtpHigh: 58, description: "Cooldown" },
    ],
  }),
  makeWorkout({
    id: "end_150",
    name: "Endurance Z2 2h30'",
    zone: "endurance",
    intensity: "moderate",
    minWkg: 1.8,
    blocks: [
      { phase: "warmup", durationMin: 10, pctFtpLow: 50, pctFtpHigh: 62, description: "Warmup" },
      { phase: "work", durationMin: 130, pctFtpLow: 64, pctFtpHigh: 72, cadenceRpm: "85-95", description: "Sustained Z2 aerobic durability" },
      { phase: "cooldown", durationMin: 10, pctFtpLow: 48, pctFtpHigh: 58, description: "Cooldown" },
    ],
  }),
  // Long Endurance Rides
  makeWorkout({
    id: "long_150",
    name: "Long Aerobic Ride 2h30'",
    zone: "long_endurance",
    intensity: "moderate",
    minWkg: 0,
    blocks: [
      { phase: "warmup", durationMin: 15, pctFtpLow: 50, pctFtpHigh: 62, description: "Easy start" },
      { phase: "work", durationMin: 125, pctFtpLow: 62, pctFtpHigh: 70, cadenceRpm: "82-92", description: "Steady Z2 long ride, practice fueling" },
      { phase: "cooldown", durationMin: 10, pctFtpLow: 48, pctFtpHigh: 56, description: "Easy finish" },
    ],
  }),
  makeWorkout({
    id: "long_180",
    name: "Long Aerobic Ride 3h",
    zone: "long_endurance",
    intensity: "moderate",
    minWkg: 2.2,
    blocks: [
      { phase: "warmup", durationMin: 15, pctFtpLow: 50, pctFtpHigh: 62, description: "Easy start" },
      { phase: "work", durationMin: 155, pctFtpLow: 63, pctFtpHigh: 71, cadenceRpm: "82-92", description: "Long Z2 durability ride, steady intake" },
      { phase: "cooldown", durationMin: 10, pctFtpLow: 48, pctFtpHigh: 56, description: "Easy spin home" },
    ],
  }),
  makeWorkout({
    id: "long_210",
    name: "Long Aerobic Ride 3h30'",
    zone: "long_endurance",
    intensity: "moderate",
    minWkg: 2.5,
    blocks: [
      { phase: "warmup", durationMin: 15, pctFtpLow: 50, pctFtpHigh: 62, description: "Easy start" },
      { phase: "work", durationMin: 185, pctFtpLow: 63, pctFtpHigh: 71, cadenceRpm: "82-92", description: "Extended Z2 endurance, practice race fueling" },
      { phase: "cooldown", durationMin: 10, pctFtpLow: 48, pctFtpHigh: 56, description: "Easy finish" },
    ],
  }),
  makeWorkout({
    id: "long_240",
    name: "Long Aerobic Ride 4h",
    zone: "long_endurance",
    intensity: "moderate",
    minWkg: 2.5,
    blocks: [
      { phase: "warmup", durationMin: 15, pctFtpLow: 50, pctFtpHigh: 62, description: "Gentle rollout" },
      { phase: "work", durationMin: 215, pctFtpLow: 62, pctFtpHigh: 70, cadenceRpm: "80-92", description: "4h Z2 granfondo base ride" },
      { phase: "cooldown", durationMin: 10, pctFtpLow: 48, pctFtpHigh: 56, description: "Easy finish" },
    ],
  }),
  makeWorkout({
    id: "long_270",
    name: "Long Aerobic Ride 4h30'",
    zone: "long_endurance",
    intensity: "moderate",
    minWkg: 3.0,
    blocks: [
      { phase: "warmup", durationMin: 15, pctFtpLow: 50, pctFtpHigh: 62, description: "Gentle rollout" },
      { phase: "work", durationMin: 245, pctFtpLow: 62, pctFtpHigh: 70, cadenceRpm: "80-92", description: "4h30' Z2 endurance with fueling test" },
      { phase: "cooldown", durationMin: 10, pctFtpLow: 48, pctFtpHigh: 56, description: "Easy finish" },
    ],
  }),
  makeWorkout({
    id: "long_300",
    name: "Long Aerobic Ride 5h",
    zone: "long_endurance",
    intensity: "moderate",
    minWkg: 3.0,
    blocks: [
      { phase: "warmup", durationMin: 20, pctFtpLow: 50, pctFtpHigh: 62, description: "Easy rollout" },
      { phase: "work", durationMin: 265, pctFtpLow: 62, pctFtpHigh: 69, cadenceRpm: "80-92", description: "5h endurance durability ride" },
      { phase: "cooldown", durationMin: 15, pctFtpLow: 48, pctFtpHigh: 56, description: "Easy finish" },
    ],
  }),
  makeWorkout({
    id: "long_tempo_180",
    name: "Long Ride w/ 2×20' Tempo 3h",
    zone: "long_endurance",
    intensity: "hard",
    minWkg: 2.8,
    blocks: [
      { phase: "warmup", durationMin: 45, pctFtpLow: 60, pctFtpHigh: 70, description: "Progressive Z2 rollout" },
      { phase: "work", durationMin: 20, repeats: 2, recoveryMin: 20, recoveryPctFtp: 62, pctFtpLow: 78, pctFtpHigh: 84, cadenceRpm: "82-90", description: "2×20' steady Tempo climbs inside Z2" },
      { phase: "work", durationMin: 60, pctFtpLow: 62, pctFtpHigh: 70, description: "Steady Z2 endurance finish" },
      { phase: "cooldown", durationMin: 15, pctFtpLow: 48, pctFtpHigh: 58, description: "Easy spin down" },
    ],
  }),
  makeWorkout({
    id: "long_tempo_240",
    name: "Granfondo Sim w/ 3×20' Tempo 4h",
    zone: "long_endurance",
    intensity: "hard",
    minWkg: 2.8,
    blocks: [
      { phase: "warmup", durationMin: 45, pctFtpLow: 60, pctFtpHigh: 68, description: "Z2 opening" },
      { phase: "work", durationMin: 20, repeats: 3, recoveryMin: 20, recoveryPctFtp: 60, pctFtpLow: 78, pctFtpHigh: 84, cadenceRpm: "78-88", description: "3×20' steady race-tempo climbs" },
      { phase: "work", durationMin: 80, pctFtpLow: 62, pctFtpHigh: 69, description: "Fatigued Z2 endurance ride" },
      { phase: "cooldown", durationMin: 15, pctFtpLow: 48, pctFtpHigh: 58, description: "Easy spin down" },
    ],
  }),
  // Tempo (Z3)
  makeWorkout({
    id: "tempo_60",
    name: "Tempo 2×15' (60')",
    zone: "tempo",
    intensity: "moderate",
    minWkg: 1.8,
    blocks: [
      { phase: "warmup", durationMin: 12, pctFtpLow: 52, pctFtpHigh: 68, description: "Warmup" },
      { phase: "work", durationMin: 15, repeats: 2, recoveryMin: 6, recoveryPctFtp: 55, pctFtpLow: 78, pctFtpHigh: 84, cadenceRpm: "80-90", description: "2×15' controlled Z3 tempo" },
      { phase: "cooldown", durationMin: 12, pctFtpLow: 50, pctFtpHigh: 60, description: "Cooldown" },
    ],
  }),
  makeWorkout({
    id: "tempo_75",
    name: "Tempo 2×20' (75')",
    zone: "tempo",
    intensity: "moderate",
    minWkg: 1.8,
    blocks: [
      { phase: "warmup", durationMin: 15, pctFtpLow: 52, pctFtpHigh: 68, description: "Warmup" },
      { phase: "work", durationMin: 20, repeats: 2, recoveryMin: 8, recoveryPctFtp: 55, pctFtpLow: 78, pctFtpHigh: 84, cadenceRpm: "80-90", description: "2×20' steady Z3 tempo" },
      { phase: "cooldown", durationMin: 12, pctFtpLow: 50, pctFtpHigh: 60, description: "Cooldown" },
    ],
  }),
  makeWorkout({
    id: "tempo_90",
    name: "Tempo 3×20' (90')",
    zone: "tempo",
    intensity: "moderate",
    minWkg: 2.0,
    blocks: [
      { phase: "warmup", durationMin: 12, pctFtpLow: 52, pctFtpHigh: 68, description: "Warmup" },
      { phase: "work", durationMin: 20, repeats: 3, recoveryMin: 5, recoveryPctFtp: 55, pctFtpLow: 78, pctFtpHigh: 84, cadenceRpm: "80-90", description: "3×20' aerobic power tempo" },
      { phase: "cooldown", durationMin: 8, pctFtpLow: 50, pctFtpHigh: 58, description: "Cooldown" },
    ],
  }),
  makeWorkout({
    id: "tempo_110",
    name: "Tempo 2×35' (110')",
    zone: "tempo",
    intensity: "moderate",
    minWkg: 2.3,
    blocks: [
      { phase: "warmup", durationMin: 15, pctFtpLow: 52, pctFtpHigh: 68, description: "Warmup" },
      { phase: "work", durationMin: 35, repeats: 2, recoveryMin: 10, recoveryPctFtp: 55, pctFtpLow: 78, pctFtpHigh: 84, cadenceRpm: "80-90", description: "2×35' sustained muscular endurance tempo" },
      { phase: "cooldown", durationMin: 15, pctFtpLow: 50, pctFtpHigh: 58, description: "Cooldown" },
    ],
  }),
  // Sweet Spot (88-92% FTP)
  makeWorkout({
    id: "ss_50",
    name: "Sweet Spot 2×12' (50')",
    zone: "sweetspot",
    intensity: "hard",
    minWkg: 1.8,
    blocks: [
      { phase: "warmup", durationMin: 12, pctFtpLow: 52, pctFtpHigh: 72, description: "Warmup with 2 easy pick-ups" },
      { phase: "work", durationMin: 12, repeats: 2, recoveryMin: 6, recoveryPctFtp: 52, pctFtpLow: 88, pctFtpHigh: 92, cadenceRpm: "82-92", description: "2×12' Sweet Spot" },
      { phase: "cooldown", durationMin: 8, pctFtpLow: 48, pctFtpHigh: 56, description: "Cooldown" },
    ],
  }),
  makeWorkout({
    id: "ss_60",
    name: "Sweet Spot 3×10' (60')",
    zone: "sweetspot",
    intensity: "hard",
    minWkg: 1.8,
    blocks: [
      { phase: "warmup", durationMin: 12, pctFtpLow: 52, pctFtpHigh: 72, description: "Warmup" },
      { phase: "work", durationMin: 10, repeats: 3, recoveryMin: 5, recoveryPctFtp: 52, pctFtpLow: 88, pctFtpHigh: 92, cadenceRpm: "82-92", description: "3×10' Sweet Spot" },
      { phase: "cooldown", durationMin: 8, pctFtpLow: 48, pctFtpHigh: 56, description: "Cooldown" },
    ],
  }),
  makeWorkout({
    id: "ss_75",
    name: "Sweet Spot 3×15' (75')",
    zone: "sweetspot",
    intensity: "hard",
    minWkg: 2.0,
    blocks: [
      { phase: "warmup", durationMin: 12, pctFtpLow: 52, pctFtpHigh: 72, description: "Warmup" },
      { phase: "work", durationMin: 15, repeats: 3, recoveryMin: 5, recoveryPctFtp: 52, pctFtpLow: 88, pctFtpHigh: 92, cadenceRpm: "82-92", description: "3×15' Sweet Spot" },
      { phase: "cooldown", durationMin: 8, pctFtpLow: 48, pctFtpHigh: 56, description: "Cooldown" },
    ],
  }),
  makeWorkout({
    id: "ss_90",
    name: "Sweet Spot 3×20' (90')",
    zone: "sweetspot",
    intensity: "hard",
    minWkg: 2.3,
    blocks: [
      { phase: "warmup", durationMin: 12, pctFtpLow: 52, pctFtpHigh: 72, description: "Warmup" },
      { phase: "work", durationMin: 20, repeats: 3, recoveryMin: 5, recoveryPctFtp: 52, pctFtpLow: 88, pctFtpHigh: 92, cadenceRpm: "82-92", description: "3×20' Sweet Spot progression" },
      { phase: "cooldown", durationMin: 8, pctFtpLow: 48, pctFtpHigh: 56, description: "Cooldown" },
    ],
  }),
  // Norwegian Sub-Threshold (87-91% FTP controlled lactate)
  makeWorkout({
    id: "nor_60",
    name: "Norwegian Sub-Threshold 4×8' (60')",
    zone: "norwegian_subthreshold",
    intensity: "hard",
    minWkg: 2.3,
    blocks: [
      { phase: "warmup", durationMin: 14, pctFtpLow: 52, pctFtpHigh: 72, description: "Progressive warmup" },
      { phase: "work", durationMin: 8, repeats: 4, recoveryMin: 2, recoveryPctFtp: 48, pctFtpLow: 87, pctFtpHigh: 91, cadenceRpm: "85-95", description: "4×8' controlled LT2 sub-threshold (2' Z1 float)" },
      { phase: "cooldown", durationMin: 8, pctFtpLow: 48, pctFtpHigh: 56, description: "Easy cooldown" },
    ],
  }),
  makeWorkout({
    id: "nor_75",
    name: "Norwegian Sub-Threshold 5×8' (75')",
    zone: "norwegian_subthreshold",
    intensity: "hard",
    minWkg: 2.3,
    blocks: [
      { phase: "warmup", durationMin: 15, pctFtpLow: 52, pctFtpHigh: 72, description: "Warmup" },
      { phase: "work", durationMin: 8, repeats: 5, recoveryMin: 2, recoveryPctFtp: 48, pctFtpLow: 87, pctFtpHigh: 91, cadenceRpm: "85-95", description: "5×8' controlled sub-threshold (keep RPE ~7/10)" },
      { phase: "cooldown", durationMin: 12, pctFtpLow: 48, pctFtpHigh: 58, description: "Easy cooldown" },
    ],
  }),
  makeWorkout({
    id: "nor_90",
    name: "Norwegian Sub-Threshold 5×10' (90')",
    zone: "norwegian_subthreshold",
    intensity: "hard",
    minWkg: 2.8,
    blocks: [
      { phase: "warmup", durationMin: 18, pctFtpLow: 52, pctFtpHigh: 72, description: "Warmup" },
      { phase: "work", durationMin: 10, repeats: 5, recoveryMin: 2.5, recoveryPctFtp: 48, pctFtpLow: 87, pctFtpHigh: 91, cadenceRpm: "85-95", description: "5×10' high-volume sub-threshold blocks" },
      { phase: "cooldown", durationMin: 12, pctFtpLow: 48, pctFtpHigh: 58, description: "Easy cooldown" },
    ],
  }),
  // Threshold (96-100% FTP)
  makeWorkout({
    id: "thr_55",
    name: "Threshold 3×10' (55')",
    zone: "threshold",
    intensity: "hard",
    minWkg: 2.3,
    blocks: [
      { phase: "warmup", durationMin: 10, pctFtpLow: 52, pctFtpHigh: 72, description: "Warmup" },
      { phase: "work", durationMin: 10, repeats: 3, recoveryMin: 4, recoveryPctFtp: 50, pctFtpLow: 96, pctFtpHigh: 100, cadenceRpm: "85-95", description: "3×10' FTP threshold" },
      { phase: "cooldown", durationMin: 7, pctFtpLow: 48, pctFtpHigh: 56, description: "Cooldown" },
    ],
  }),
  makeWorkout({
    id: "thr_65",
    name: "Threshold 2×20' (65')",
    zone: "threshold",
    intensity: "hard",
    minWkg: 2.3,
    blocks: [
      { phase: "warmup", durationMin: 12, pctFtpLow: 52, pctFtpHigh: 72, description: "Warmup" },
      { phase: "work", durationMin: 20, repeats: 2, recoveryMin: 5, recoveryPctFtp: 50, pctFtpLow: 95, pctFtpHigh: 100, cadenceRpm: "85-95", description: "2×20' classic FTP threshold" },
      { phase: "cooldown", durationMin: 8, pctFtpLow: 48, pctFtpHigh: 56, description: "Cooldown" },
    ],
  }),
  makeWorkout({
    id: "thr_75",
    name: "Threshold 3×15' (75')",
    zone: "threshold",
    intensity: "hard",
    minWkg: 2.5,
    blocks: [
      { phase: "warmup", durationMin: 12, pctFtpLow: 52, pctFtpHigh: 72, description: "Warmup" },
      { phase: "work", durationMin: 15, repeats: 3, recoveryMin: 5, recoveryPctFtp: 50, pctFtpLow: 96, pctFtpHigh: 101, cadenceRpm: "85-95", description: "3×15' threshold cruise intervals" },
      { phase: "cooldown", durationMin: 8, pctFtpLow: 48, pctFtpHigh: 56, description: "Cooldown" },
    ],
  }),
  makeWorkout({
    id: "thr_90",
    name: "Threshold 2×25' (90')",
    zone: "threshold",
    intensity: "hard",
    minWkg: 3.0,
    blocks: [
      { phase: "warmup", durationMin: 18, pctFtpLow: 52, pctFtpHigh: 72, description: "Warmup" },
      { phase: "work", durationMin: 25, repeats: 2, recoveryMin: 8, recoveryPctFtp: 50, pctFtpLow: 95, pctFtpHigh: 100, cadenceRpm: "85-95", description: "2×25' extended FTP TTE build" },
      { phase: "cooldown", durationMin: 14, pctFtpLow: 48, pctFtpHigh: 56, description: "Cooldown" },
    ],
  }),
  // VO2max (112-120% FTP) — Coggan-valid IF <= 0.96 for 50–85 min sessions
  makeWorkout({
    id: "vo2_50",
    name: "VO2max 4×4' (50')",
    zone: "vo2max",
    intensity: "very_hard",
    minWkg: 2.5,
    blocks: [
      { phase: "warmup", durationMin: 12, pctFtpLow: 52, pctFtpHigh: 70, description: "Warmup w/ 2×1' spin-ups" },
      { phase: "work", durationMin: 4, repeats: 4, recoveryMin: 4, recoveryPctFtp: 48, pctFtpLow: 112, pctFtpHigh: 116, cadenceRpm: "95-105", description: "4×4' Seiler aerobic ceiling intervals" },
      { phase: "cooldown", durationMin: 10, pctFtpLow: 48, pctFtpHigh: 55, description: "Cooldown" },
    ],
  }),
  makeWorkout({
    id: "vo2_60",
    name: "VO2max 5×4' (60')",
    zone: "vo2max",
    intensity: "very_hard",
    minWkg: 2.8,
    blocks: [
      { phase: "warmup", durationMin: 14, pctFtpLow: 52, pctFtpHigh: 70, description: "Warmup" },
      { phase: "work", durationMin: 4, repeats: 5, recoveryMin: 4, recoveryPctFtp: 48, pctFtpLow: 112, pctFtpHigh: 117, cadenceRpm: "95-105", description: "5×4' VO2max repeats" },
      { phase: "cooldown", durationMin: 10, pctFtpLow: 48, pctFtpHigh: 55, description: "Cooldown" },
    ],
  }),
  makeWorkout({
    id: "vo2_ronnestad_65",
    name: "VO2max 30/15s Rønnestad 3×13 (65')",
    zone: "vo2max",
    intensity: "very_hard",
    minWkg: 2.8,
    blocks: [
      { phase: "warmup", durationMin: 14.5, pctFtpLow: 52, pctFtpHigh: 70, description: "Warmup with 2 easy pick-ups" },
      { phase: "work", durationMin: 0.5, repeats: 13, recoveryMin: 0.25, recoveryPctFtp: 48, pctFtpLow: 118, pctFtpHigh: 122, cadenceRpm: "95-110", description: "Set 1: 13×(30s @ 118-122% / 15s @ 48%)" },
      { phase: "recovery", durationMin: 4, pctFtpLow: 48, pctFtpHigh: 52, description: "Easy Z1 spin between sets" },
      { phase: "work", durationMin: 0.5, repeats: 13, recoveryMin: 0.25, recoveryPctFtp: 48, pctFtpLow: 118, pctFtpHigh: 122, cadenceRpm: "95-110", description: "Set 2: 13×(30s @ 118-122% / 15s @ 48%)" },
      { phase: "recovery", durationMin: 4, pctFtpLow: 48, pctFtpHigh: 52, description: "Easy Z1 spin between sets" },
      { phase: "work", durationMin: 0.5, repeats: 13, recoveryMin: 0.25, recoveryPctFtp: 48, pctFtpLow: 118, pctFtpHigh: 122, cadenceRpm: "95-110", description: "Set 3: 13×(30s @ 118-122% / 15s @ 48%)" },
      { phase: "cooldown", durationMin: 14, pctFtpLow: 48, pctFtpHigh: 56, description: "Easy cooldown" },
    ],
  }),
  makeWorkout({
    id: "vo2_75",
    name: "VO2max 4×6' (75')",
    zone: "vo2max",
    intensity: "very_hard",
    minWkg: 3.0,
    blocks: [
      { phase: "warmup", durationMin: 16, pctFtpLow: 52, pctFtpHigh: 70, description: "Warmup" },
      { phase: "work", durationMin: 6, repeats: 4, recoveryMin: 5, recoveryPctFtp: 48, pctFtpLow: 108, pctFtpHigh: 114, cadenceRpm: "90-100", description: "4×6' long VO2max climbing efforts" },
      { phase: "cooldown", durationMin: 20, pctFtpLow: 52, pctFtpHigh: 62, description: "Extended easy Z1-Z2 cooldown" },
    ],
  }),
  makeWorkout({
    id: "vo2_85",
    name: "VO2max 5×5' (85')",
    zone: "vo2max",
    intensity: "very_hard",
    minWkg: 3.2,
    blocks: [
      { phase: "warmup", durationMin: 18, pctFtpLow: 52, pctFtpHigh: 70, description: "Warmup" },
      { phase: "work", durationMin: 5, repeats: 5, recoveryMin: 5, recoveryPctFtp: 48, pctFtpLow: 112, pctFtpHigh: 116, cadenceRpm: "95-105", description: "5×5' high-dose VO2max" },
      { phase: "cooldown", durationMin: 22, pctFtpLow: 52, pctFtpHigh: 62, description: "Extended easy Z1-Z2 cooldown" },
    ],
  }),
  // Anaerobic / Sprint
  makeWorkout({
    id: "ana_50",
    name: "Anaerobic Capacity 8×1' (50')",
    zone: "anaerobic",
    intensity: "very_hard",
    minWkg: 2.5,
    blocks: [
      { phase: "warmup", durationMin: 12, pctFtpLow: 52, pctFtpHigh: 70, description: "Warmup" },
      { phase: "work", durationMin: 1, repeats: 8, recoveryMin: 3, recoveryPctFtp: 45, pctFtpLow: 132, pctFtpHigh: 142, cadenceRpm: "95-110", description: "8×1' hard anaerobic surges" },
      { phase: "cooldown", durationMin: 9, pctFtpLow: 48, pctFtpHigh: 55, description: "Cooldown" },
    ],
  }),
  makeWorkout({
    id: "ana_60",
    name: "Sprint Power 2×6×30\" (60')",
    zone: "anaerobic",
    intensity: "very_hard",
    minWkg: 2.5,
    blocks: [
      { phase: "warmup", durationMin: 14, pctFtpLow: 52, pctFtpHigh: 70, description: "Warmup" },
      { phase: "work", durationMin: 0.5, repeats: 6, recoveryMin: 2.5, recoveryPctFtp: 45, pctFtpLow: 148, pctFtpHigh: 162, cadenceRpm: "100-120", description: "Set 1: 6×30\" neuromuscular/anaerobic sprints (long recovery)" },
      { phase: "recovery", durationMin: 5, pctFtpLow: 45, pctFtpHigh: 52, description: "Easy Z1 spin between sets" },
      { phase: "work", durationMin: 0.5, repeats: 6, recoveryMin: 2.5, recoveryPctFtp: 45, pctFtpLow: 148, pctFtpHigh: 162, cadenceRpm: "100-120", description: "Set 2: 6×30\" neuromuscular/anaerobic sprints (long recovery)" },
      { phase: "cooldown", durationMin: 10, pctFtpLow: 48, pctFtpHigh: 55, description: "Cooldown" },
    ],
  }),
  makeWorkout({
    id: "ana_70",
    name: "Anaerobic Repeatability 8×1.5' (70')",
    zone: "anaerobic",
    intensity: "very_hard",
    minWkg: 3.2,
    blocks: [
      { phase: "warmup", durationMin: 16, pctFtpLow: 52, pctFtpHigh: 70, description: "Warmup" },
      { phase: "work", durationMin: 1.5, repeats: 8, recoveryMin: 3.5, recoveryPctFtp: 46, pctFtpLow: 128, pctFtpHigh: 138, cadenceRpm: "95-105", description: "8×90\" punchy attack repeatability" },
      { phase: "cooldown", durationMin: 17.5, pctFtpLow: 48, pctFtpHigh: 56, description: "Cooldown" },
    ],
  }),
  // Pre-Race Openers
  makeWorkout({
    id: "openers_40",
    name: "Pre-Race Openers 40'",
    zone: "openers",
    intensity: "moderate",
    minWkg: 0,
    blocks: [
      { phase: "warmup", durationMin: 15, pctFtpLow: 55, pctFtpHigh: 66, description: "Easy Z1-Z2 spin" },
      { phase: "work", durationMin: 1.5, repeats: 3, recoveryMin: 3, recoveryPctFtp: 50, pctFtpLow: 102, pctFtpHigh: 108, cadenceRpm: "95-105", description: "3×90\" crisp race-pace openers" },
      { phase: "work", durationMin: 0.5, repeats: 2, recoveryMin: 2.5, recoveryPctFtp: 50, pctFtpLow: 130, pctFtpHigh: 140, cadenceRpm: "105-115", description: "2×30\" fast cadence rev-ups" },
      { phase: "cooldown", durationMin: 11, pctFtpLow: 48, pctFtpHigh: 56, description: "Easy cooldown" },
    ],
  }),
  makeWorkout({
    id: "openers_50",
    name: "Race-Week Sharpening 50'",
    zone: "openers",
    intensity: "moderate",
    minWkg: 0,
    blocks: [
      { phase: "warmup", durationMin: 15, pctFtpLow: 55, pctFtpHigh: 68, description: "Easy warmup" },
      { phase: "work", durationMin: 2, repeats: 3, recoveryMin: 4, recoveryPctFtp: 50, pctFtpLow: 102, pctFtpHigh: 108, cadenceRpm: "95-100", description: "3×2' sharp priming efforts" },
      { phase: "cooldown", durationMin: 21, pctFtpLow: 50, pctFtpHigh: 60, description: "Relaxed aerobic finish" },
    ],
  }),
];

const WORKOUT_BY_ID = new Map<string, WorkoutCatalogEntry>(
  WORKOUT_CATALOG_INTERNAL.map((w) => [w.id, w]),
);

export function getTrainingWorkoutCatalog(): WorkoutCatalogEntry[] {
  return WORKOUT_CATALOG_INTERNAL.map((w) => ({
    ...w,
    zoneTimeMin: { ...w.zoneTimeMin },
    blocks: w.blocks.map((b) => ({ ...b })),
  }));
}

// ============================================================================
// ATHLETE CLASSIFICATION & MESOCYCLE PROFILES
// ============================================================================

export const ATHLETE_LEVELS: readonly AthleteLevelInfo[] = [
  { label: "Untrained", minWkg: 0, maxWkg: 2.0, maxDailyTss: 65, maxHardDurationMin: 45 },
  { label: "Cat5 Beginner", minWkg: 2.0, maxWkg: 2.5, maxDailyTss: 90, maxHardDurationMin: 60 },
  { label: "Cat4 Novice", minWkg: 2.5, maxWkg: 3.2, maxDailyTss: 135, maxHardDurationMin: 75 },
  { label: "Cat3 Intermediate", minWkg: 3.2, maxWkg: 3.7, maxDailyTss: 180, maxHardDurationMin: 90 },
  { label: "Cat2 Advanced", minWkg: 3.7, maxWkg: 4.2, maxDailyTss: 220, maxHardDurationMin: 100 },
  { label: "Cat1 Expert", minWkg: 4.2, maxWkg: 4.7, maxDailyTss: 265, maxHardDurationMin: 110 },
  { label: "Elite", minWkg: 4.7, maxWkg: 5.2, maxDailyTss: 320, maxHardDurationMin: 120 },
  { label: "Pro", minWkg: 5.2, maxWkg: 99, maxDailyTss: 400, maxHardDurationMin: 120 },
];

export function classifyAthleteLevel(wkg: number): AthleteLevelInfo {
  return (
    ATHLETE_LEVELS.find((l) => wkg >= l.minWkg && wkg < l.maxWkg) ??
    ATHLETE_LEVELS[ATHLETE_LEVELS.length - 1]
  );
}

// Aligned with Coggan-exact WORKOUT_CATALOG average TSS/h
const MESOCYCLE_TSS_PER_HOUR: Record<MesocycleType, number> = {
  base_building: 48,
  polarized: 55,
  pyramidal: 56,
  norwegian_subthreshold: 58,
  threshold_development: 60,
  vo2max_block: 62,
  race_specific: 62,
  peak_taper: 58,
  sprint_power: 56,
  maintenance: 52,
  granfondo_prep: 56,
};

interface BlockRule {
  qualityCount: number;
  qualityZones: WorkoutZone[];
  fillZones: WorkoutZone[];
  wantsLongRide: boolean;
  strictPolarized?: boolean;
}

const BLOCK_RULES: Record<MesocycleType, BlockRule> = {
  base_building: {
    qualityCount: 1,
    qualityZones: ["tempo", "sweetspot"],
    fillZones: ["endurance"],
    wantsLongRide: true,
  },
  polarized: {
    qualityCount: 2,
    qualityZones: ["vo2max"],
    fillZones: ["endurance"], // Strict 80/20: zero tempo/sweetspot/threshold
    wantsLongRide: true,
    strictPolarized: true,
  },
  pyramidal: {
    qualityCount: 2,
    qualityZones: ["sweetspot", "threshold", "vo2max"],
    fillZones: ["endurance", "tempo"],
    wantsLongRide: true,
  },
  norwegian_subthreshold: {
    qualityCount: 2,
    qualityZones: ["norwegian_subthreshold"],
    fillZones: ["endurance"], // Strict low-intensity fill around controlled LT2 blocks
    wantsLongRide: true,
  },
  threshold_development: {
    qualityCount: 2,
    qualityZones: ["threshold", "sweetspot"],
    fillZones: ["endurance"],
    wantsLongRide: true,
  },
  vo2max_block: {
    qualityCount: 3,
    qualityZones: ["vo2max"],
    fillZones: ["endurance"],
    wantsLongRide: true,
  },
  race_specific: {
    qualityCount: 2,
    qualityZones: ["vo2max", "threshold", "anaerobic"],
    fillZones: ["endurance"],
    wantsLongRide: true,
  },
  peak_taper: {
    qualityCount: 1,
    qualityZones: ["openers", "vo2max"],
    fillZones: ["endurance", "recovery"],
    wantsLongRide: false,
  },
  sprint_power: {
    qualityCount: 2,
    qualityZones: ["anaerobic"],
    fillZones: ["endurance"],
    wantsLongRide: false,
  },
  maintenance: {
    qualityCount: 1,
    qualityZones: ["sweetspot", "threshold"],
    fillZones: ["endurance"],
    wantsLongRide: true,
  },
  granfondo_prep: {
    qualityCount: 2,
    qualityZones: ["sweetspot", "threshold"],
    fillZones: ["endurance"],
    wantsLongRide: true,
  },
};

const PROFILE_AVOID_ZONES: Record<RiderProfile, Set<WorkoutZone>> = {
  all_rounder: new Set(),
  climber: new Set(["anaerobic"]),
  sprinter: new Set(),
  time_trialist: new Set(["anaerobic"]),
  puncheur: new Set(),
  gravel: new Set(["anaerobic"]),
};

const HIT_ZONES = new Set<WorkoutZone>([
  "tempo",
  "sweetspot",
  "norwegian_subthreshold",
  "threshold",
  "vo2max",
  "anaerobic",
]);

const HARD_HIT_ZONES = new Set<WorkoutZone>([
  "sweetspot",
  "norwegian_subthreshold",
  "threshold",
  "vo2max",
  "anaerobic",
]);

// ============================================================================
// MULTI-PHASE WEEK BLUEPRINT BUILDER
// ============================================================================

interface WeekBlueprint {
  weekNumber: number;
  phase: string;
  blockType: PlannedWeek["blockType"];
  effectiveMesocycle: MesocycleType;
  loadMultiplier: number;
  isRecoveryWeek: boolean;
  isEasyOnly: boolean;
  isRaceTaperFinal: boolean;
}

function buildWeekBlueprints(
  mesocycleType: MesocycleType,
  numWeeks: number,
  readinessState: ReadinessState,
  acuteFatigueTriggered: boolean,
  adjustments: string[],
): WeekBlueprint[] {
  const blueprints: WeekBlueprint[] = [];

  if (readinessState === "off_season_transition") {
    adjustments.push(
      "Off-season transition active: all weeks restricted to easy Z1/Z2 riding with zero high-intensity sessions and at least 2 rest days/week.",
    );
    const pattern = [0.6, 0.68, 0.72, 0.58];
    for (let i = 0; i < numWeeks; i++) {
      blueprints.push({
        weekNumber: i + 1,
        phase: "transition",
        blockType: "transition",
        effectiveMesocycle: "base_building",
        loadMultiplier: pattern[i % pattern.length],
        isRecoveryWeek: true,
        isEasyOnly: true,
        isRaceTaperFinal: false,
      });
    }
    return blueprints;
  }

  // Build base macrocycle sequence for requested 1..12 weeks
  if (mesocycleType === "peak_taper") {
    if (numWeeks === 1) {
      blueprints.push({
        weekNumber: 1,
        phase: "race_taper",
        blockType: "race_taper",
        effectiveMesocycle: "peak_taper",
        loadMultiplier: 0.55,
        isRecoveryWeek: true,
        isEasyOnly: false,
        isRaceTaperFinal: true,
      });
    } else if (numWeeks === 2) {
      blueprints.push(
        {
          weekNumber: 1,
          phase: "sharpening",
          blockType: "sharpening",
          effectiveMesocycle: "peak_taper",
          loadMultiplier: 0.88,
          isRecoveryWeek: false,
          isEasyOnly: false,
          isRaceTaperFinal: false,
        },
        {
          weekNumber: 2,
          phase: "race_taper",
          blockType: "race_taper",
          effectiveMesocycle: "peak_taper",
          loadMultiplier: 0.52,
          isRecoveryWeek: true,
          isEasyOnly: false,
          isRaceTaperFinal: true,
        },
      );
    } else {
      adjustments.push(
        `Bosquet (2007) peak taper is optimal over 1-2 weeks: expanded leading ${numWeeks - 2} week(s) into progressive build / race_specific ending with a 2-week taper.`,
      );
      const lead = numWeeks - 2;
      for (let i = 0; i < lead; i++) {
        const isDeload = lead >= 4 && (i + 1) % 4 === 0;
        const pct = isDeload ? 0.62 : i < lead / 2 ? 0.96 + (i % 3) * 0.04 : 1.02;
        blueprints.push({
          weekNumber: i + 1,
          phase: isDeload ? "recovery" : i < lead / 2 ? "build" : "race_specific",
          blockType: isDeload ? "recovery" : i < lead / 2 ? "threshold_development" : "race_specific",
          effectiveMesocycle: isDeload ? "base_building" : i < lead / 2 ? "threshold_development" : "race_specific",
          loadMultiplier: round2(pct),
          isRecoveryWeek: isDeload,
          isEasyOnly: isDeload,
          isRaceTaperFinal: false,
        });
      }
      blueprints.push(
        {
          weekNumber: lead + 1,
          phase: "sharpening",
          blockType: "sharpening",
          effectiveMesocycle: "peak_taper",
          loadMultiplier: 0.85,
          isRecoveryWeek: false,
          isEasyOnly: false,
          isRaceTaperFinal: false,
        },
        {
          weekNumber: lead + 2,
          phase: "race_taper",
          blockType: "race_taper",
          effectiveMesocycle: "peak_taper",
          loadMultiplier: 0.52,
          isRecoveryWeek: true,
          isEasyOnly: false,
          isRaceTaperFinal: true,
        },
      );
    }
  } else if (mesocycleType === "granfondo_prep" || (mesocycleType === "race_specific" && numWeeks >= 5)) {
    if (mesocycleType === "race_specific" && numWeeks >= 5) {
      adjustments.push(
        `race_specific over ${numWeeks} weeks automatically structured as a multi-phase macrocycle ending with a 2-week Bosquet taper (avoids detraining / monotony).`,
      );
    }
    const lead = Math.max(0, numWeeks - 2);
    for (let i = 0; i < lead; i++) {
      const cyclePos = (i + 1) % 4;
      const isDeload = lead >= 4 && cyclePos === 0;
      const inFirstHalf = i < Math.ceil(lead * 0.5);
      if (isDeload) {
        blueprints.push({
          weekNumber: i + 1,
          phase: "recovery",
          blockType: "recovery",
          effectiveMesocycle: "base_building",
          loadMultiplier: 0.62,
          isRecoveryWeek: true,
          isEasyOnly: true,
          isRaceTaperFinal: false,
        });
      } else if (inFirstHalf) {
        const mult = cyclePos === 1 ? 0.94 : cyclePos === 2 ? 1.0 : 1.06;
        blueprints.push({
          weekNumber: i + 1,
          phase: i === 0 ? "base" : "build",
          blockType: i === 0 ? "base_building" : "granfondo_prep",
          effectiveMesocycle: i === 0 ? "base_building" : "granfondo_prep",
          loadMultiplier: mult,
          isRecoveryWeek: false,
          isEasyOnly: false,
          isRaceTaperFinal: false,
        });
      } else {
        const mult = cyclePos === 1 ? 1.0 : cyclePos === 2 ? 1.05 : 1.08;
        blueprints.push({
          weekNumber: i + 1,
          phase: "race_specific",
          blockType: "race_specific",
          effectiveMesocycle: "race_specific",
          loadMultiplier: mult,
          isRecoveryWeek: false,
          isEasyOnly: false,
          isRaceTaperFinal: false,
        });
      }
    }
    if (numWeeks === 1) {
      blueprints.push({
        weekNumber: 1,
        phase: "race_taper",
        blockType: "race_taper",
        effectiveMesocycle: "peak_taper",
        loadMultiplier: 0.55,
        isRecoveryWeek: true,
        isEasyOnly: false,
        isRaceTaperFinal: true,
      });
    } else {
      blueprints.push(
        {
          weekNumber: numWeeks - 1,
          phase: "sharpening",
          blockType: "sharpening",
          effectiveMesocycle: "peak_taper",
          loadMultiplier: 0.84,
          isRecoveryWeek: false,
          isEasyOnly: false,
          isRaceTaperFinal: false,
        },
        {
          weekNumber: numWeeks,
          phase: "race_taper",
          blockType: "race_taper",
          effectiveMesocycle: "peak_taper",
          loadMultiplier: 0.52,
          isRecoveryWeek: true,
          isEasyOnly: false,
          isRaceTaperFinal: true,
        },
      );
    }
  } else if (mesocycleType === "vo2max_block") {
    if (numWeeks > 3) {
      adjustments.push(
        `Buchheit & Laursen (2013) VO2max overload cap: max 2-3 high-intensity weeks before mandatory recovery. Remaining week(s) transition to threshold/maintenance.`,
      );
    }
    for (let i = 0; i < numWeeks; i++) {
      const wn = i + 1;
      if (wn === 1) {
        blueprints.push({
          weekNumber: wn,
          phase: "vo2max_build",
          blockType: "vo2max_block",
          effectiveMesocycle: "vo2max_block",
          loadMultiplier: 0.96,
          isRecoveryWeek: false,
          isEasyOnly: false,
          isRaceTaperFinal: false,
        });
      } else if (wn === 2 && numWeeks >= 3) {
        blueprints.push({
          weekNumber: wn,
          phase: "vo2max_peak",
          blockType: "vo2max_block",
          effectiveMesocycle: "vo2max_block",
          loadMultiplier: 1.0,
          isRecoveryWeek: false,
          isEasyOnly: false,
          isRaceTaperFinal: false,
        });
      } else if (wn === 2 && numWeeks === 2) {
        blueprints.push({
          weekNumber: wn,
          phase: "recovery",
          blockType: "recovery",
          effectiveMesocycle: "base_building",
          loadMultiplier: 0.6,
          isRecoveryWeek: true,
          isEasyOnly: true,
          isRaceTaperFinal: false,
        });
      } else if (wn === 3 || wn % 4 === 0) {
        blueprints.push({
          weekNumber: wn,
          phase: "recovery",
          blockType: "recovery",
          effectiveMesocycle: "base_building",
          loadMultiplier: 0.6,
          isRecoveryWeek: true,
          isEasyOnly: true,
          isRaceTaperFinal: false,
        });
      } else {
        blueprints.push({
          weekNumber: wn,
          phase: "consolidation",
          blockType: "threshold_development",
          effectiveMesocycle: "threshold_development",
          loadMultiplier: 0.94,
          isRecoveryWeek: false,
          isEasyOnly: false,
          isRaceTaperFinal: false,
        });
      }
    }
  } else if (mesocycleType === "race_specific") {
    const mults =
      numWeeks === 1
        ? [0.6]
        : numWeeks === 2
          ? [0.95, 0.55]
          : numWeeks === 3
            ? [0.98, 0.88, 0.52]
            : [0.98, 1.02, 0.86, 0.52];
    for (let i = 0; i < numWeeks; i++) {
      const isFinal = i === numWeeks - 1;
      blueprints.push({
        weekNumber: i + 1,
        phase: isFinal ? "race_taper" : i === numWeeks - 2 ? "sharpening" : "race_specific",
        blockType: isFinal ? "race_taper" : i === numWeeks - 2 ? "sharpening" : "race_specific",
        effectiveMesocycle: isFinal ? "peak_taper" : "race_specific",
        loadMultiplier: mults[i] ?? 0.9,
        isRecoveryWeek: isFinal,
        isEasyOnly: false,
        isRaceTaperFinal: isFinal,
      });
    }
  } else {
    // Cyclic 4-week mesocycles: base_building, polarized, pyramidal,
    // threshold_development, norwegian_subthreshold, sprint_power, maintenance
    const baseMults: Record<string, number[]> = {
      base_building: [0.95, 1.02, 1.08, 0.62],
      polarized: [0.96, 1.02, 1.06, 0.64],
      pyramidal: [0.96, 1.02, 1.08, 0.64],
      norwegian_subthreshold: [0.94, 1.0, 1.05, 0.62],
      threshold_development: [0.96, 1.02, 1.06, 0.6],
      sprint_power: [0.9, 0.98, 1.04, 0.62],
      maintenance: [0.92, 0.88, 0.92, 0.65],
    };
    const pattern = baseMults[mesocycleType] ?? [0.96, 1.02, 1.06, 0.62];
    for (let i = 0; i < numWeeks; i++) {
      const isRecovery =
        pattern[i % pattern.length] < 0.72 ||
        (numWeeks >= 4 && i === numWeeks - 1 && mesocycleType !== "maintenance");
      const mult = isRecovery ? Math.min(pattern[i % pattern.length], 0.64) : pattern[i % pattern.length];
      blueprints.push({
        weekNumber: i + 1,
        phase: isRecovery ? "recovery" : i % 4 === 0 ? "base" : "build",
        blockType: isRecovery ? "recovery" : mesocycleType,
        effectiveMesocycle: mesocycleType,
        loadMultiplier: mult,
        isRecoveryWeek: isRecovery,
        isEasyOnly: isRecovery,
        isRaceTaperFinal: false,
      });
    }
  }

  // Apply Readiness / Acute Fatigue Gates to initial week(s)
  if (readinessState === "returning_from_break") {
    const reintroWeeks = Math.min(numWeeks >= 3 ? 2 : 1, blueprints.length);
    for (let i = 0; i < reintroWeeks; i++) {
      blueprints[i] = {
        ...blueprints[i],
        phase: "reintroduction",
        blockType: "recovery",
        loadMultiplier: i === 0 ? 0.62 : 0.74,
        isRecoveryWeek: true,
        isEasyOnly: true,
        isRaceTaperFinal: false,
      };
    }
    adjustments.push(
      `Meeusen et al. (2013) return-from-break protocol: Week ${reintroWeeks === 2 ? "1-2" : "1"} capped to easy Z1/Z2 reintroduction with zero HIT.`,
    );
  } else if (readinessState === "fatigued" || acuteFatigueTriggered) {
    blueprints[0] = {
      ...blueprints[0],
      phase: "fatigue_deload",
      blockType: "recovery",
      loadMultiplier: Math.min(blueprints[0].loadMultiplier, 0.58),
      isRecoveryWeek: true,
      isEasyOnly: true,
      isRaceTaperFinal: false,
    };
    adjustments.push(
      acuteFatigueTriggered
        ? "Acute fatigue gate triggered (starting TSB < -25): Week 1 automatically converted to active recovery deload (Z1/Z2 only, >=1 rest day)."
        : "Readiness flagged as fatigued: Week 1 automatically converted to active recovery deload (Z1/Z2 only, >=1 rest day).",
    );
  }

  return blueprints;
}

// ============================================================================
// DAY SELECTION & WORKOUT MATCHING
// ============================================================================

function getDayCap(maxSessionMinutesByDay: Array<number | null>, dayIndex: number): number {
  const val = maxSessionMinutesByDay[dayIndex];
  return typeof val === "number" && Number.isFinite(val) ? val : 420;
}

function selectTrainingDaysForWeek(params: {
  availableDays: boolean[];
  desiredCount: number;
  preferredLongDay: "saturday" | "sunday";
  isRecoveryWeek: boolean;
  isOffSeason: boolean;
  maxSessionMinutesByDay: Array<number | null>;
}): number[] {
  const {
    availableDays,
    preferredLongDay,
    isRecoveryWeek,
    isOffSeason,
    maxSessionMinutesByDay,
  } = params;
  const avail = availableDays
    .map((ok, i) => (ok && getDayCap(maxSessionMinutesByDay, i) >= 30 ? i : -1))
    .filter((i) => i >= 0);

  if (avail.length === 0) return [];

  let targetCount = Math.min(params.desiredCount, avail.length);
  if (isOffSeason) {
    targetCount = Math.min(targetCount, 5); // >= 2 rest days
  } else if (isRecoveryWeek && targetCount >= 7) {
    targetCount = 6; // >= 1 rest day guaranteed
  }
  targetCount = Math.max(1, targetCount);

  if (targetCount === avail.length) return avail;

  // Choose preferred long day first (if available) then maximize minimum spacing
  const prefIdx = preferredLongDay === "saturday" ? 5 : 6;
  const altIdx = preferredLongDay === "saturday" ? 6 : 5;
  const anchor = avail.includes(prefIdx)
    ? prefIdx
    : avail.includes(altIdx)
      ? altIdx
      : avail[avail.length - 1];

  // For recovery week dropping 1 day from 7, prefer dropping Monday (0) or day after anchor
  if (isRecoveryWeek && avail.length === 7 && targetCount === 6) {
    const dropDay = prefIdx === 5 ? 6 : 0;
    return avail.filter((d) => d !== dropDay);
  }

  const chosen: number[] = [anchor];
  while (chosen.length < targetCount) {
    let bestDay = -1;
    let bestScore = -1;
    for (const d of avail) {
      if (chosen.includes(d)) continue;
      // Circular distance in 7-day week
      const minGap = Math.min(
        ...chosen.map((c) => {
          const diff = Math.abs(d - c);
          return Math.min(diff, 7 - diff);
        }),
      );
      // Tie-break: prefer Tue/Thu (1,3), weekend (5,6), and higher duration cap
      const bonus =
        (d === 1 || d === 3 ? 0.15 : d === 5 || d === 6 ? 0.1 : 0) +
        Math.min(0.05, getDayCap(maxSessionMinutesByDay, d) / 10000);
      const score = minGap + bonus;
      if (score > bestScore) {
        bestScore = score;
        bestDay = d;
      }
    }
    if (bestDay === -1) break;
    chosen.push(bestDay);
  }
  return chosen.sort((a, b) => a - b);
}

function pickBestWorkout(params: {
  zones: WorkoutZone[];
  wkg: number;
  maxDailyTss: number;
  maxDurationMin: number;
  targetTss: number;
  targetMinutes: number | null;
  preferMode: TrainingPlanMode;
  usedIds: Set<string>;
  allowFallbackLowerZone?: boolean;
}): WorkoutCatalogEntry {
  const {
    zones,
    wkg,
    maxDailyTss,
    maxDurationMin,
    targetTss,
    targetMinutes,
    preferMode,
    usedIds,
    allowFallbackLowerZone = true,
  } = params;

  const rest = WORKOUT_BY_ID.get("rest_day")!;
  const filterPool = (zoneList: WorkoutZone[], ignoreUsed: boolean) =>
    WORKOUT_CATALOG_INTERNAL.filter(
      (w) =>
        w.id !== "rest_day" &&
        zoneList.includes(w.zone) &&
        w.durationMin <= maxDurationMin &&
        w.tss <= maxDailyTss &&
        wkg >= w.minWkg &&
        (ignoreUsed || !usedIds.has(w.id)),
    );

  let pool = filterPool(zones, false);
  if (pool.length === 0) pool = filterPool(zones, true);

  if (pool.length === 0 && allowFallbackLowerZone) {
    for (const z of ["sweetspot", "tempo", "endurance", "recovery"] as WorkoutZone[]) {
      pool = filterPool([z], false);
      if (pool.length === 0) pool = filterPool([z], true);
      if (pool.length > 0) break;
    }
  }

  if (pool.length === 0) return rest;

  const score = (w: WorkoutCatalogEntry) => {
    if (preferMode === "hours" && targetMinutes !== null) {
      return Math.abs(w.durationMin - targetMinutes) * 2 + Math.abs(w.tss - targetTss) * 0.25;
    }
    return Math.abs(w.tss - targetTss) * 2 + Math.abs(w.durationMin - (targetMinutes ?? w.durationMin)) * 0.1;
  };

  pool.sort((a, b) => score(a) - score(b));
  return pool[0];
}

function fuelingHintForSession(w: WorkoutCatalogEntry): string {
  if (w.id === "rest_day") return "Hydrate normally; prioritize protein and sleep.";
  if (w.durationMin <= 60 && (w.intensity === "easy" || w.zone === "recovery")) {
    return "Water or electrolytes only (no carbs needed unless fasted/depleted).";
  }
  if (w.durationMin <= 75 && (w.intensity === "hard" || w.intensity === "very_hard")) {
    return "30-45 g/h easy carbs (drink mix or gel) + fluids to thirst.";
  }
  if (w.durationMin <= 120) {
    return w.intensity === "easy"
      ? "30-45 g/h carbs optional; sip water/electrolytes to thirst."
      : "45-60 g/h carbs (glucose or 2:1) + electrolytes.";
  }
  if (w.durationMin <= 180) {
    return "60 g/h carbs (2:1 glucose:fructose) + sodium/fluids (cap <= min(950 mL/h, 85% sweat rate); drink to thirst).";
  }
  return "60-90 g/h carbs (2:1 or 1:0.8 dual-transport); practice race fueling & sodium strategy.";
}

function renderSession(
  dayIndex: number,
  w: WorkoutCatalogEntry,
  ftpWatts: number,
  rationale: string,
): PlannedSession {
  return {
    dayIndex,
    dayName: DAY_NAMES[dayIndex],
    workoutId: w.id,
    name: w.name,
    zone: w.zone,
    intensity: w.intensity,
    durationMin: w.durationMin,
    intensityFactor: w.intensityFactor,
    tss: w.tss,
    intervals: w.blocks.map((b) => ({
      ...b,
      wattsLow: pctToWatts(ftpWatts, b.pctFtpLow),
      wattsHigh: pctToWatts(ftpWatts, b.pctFtpHigh),
    })),
    fuelingHint: fuelingHintForSession(w),
    rationale,
  };
}

// ============================================================================
// DAILY PMC SIMULATION (BANISTER / COGGAN)
// ============================================================================

function simulateWeekPmc(
  startCtl: number,
  startAtl: number,
  sessions: PlannedSession[],
): { endCtl: number; endAtl: number; endTsb: number } {
  let ctl = startCtl;
  let atl = startAtl;
  const byDay = new Array<number>(7).fill(0);
  for (const s of sessions) {
    if (s.dayIndex >= 0 && s.dayIndex < 7) byDay[s.dayIndex] = s.tss;
  }
  for (let d = 0; d < 7; d++) {
    const tss = byDay[d];
    ctl = ctl + (tss - ctl) / 42;
    atl = atl + (tss - atl) / 7;
  }
  return {
    endCtl: round1(ctl),
    endAtl: round1(atl),
    endTsb: round1(ctl - atl),
  };
}

// ============================================================================
// BUILT-IN 10-INVARIANT SELF-AUDITOR
// ============================================================================

function validateGeneratedPlan(
  weeks: PlannedWeek[],
  input: TrainingPlanInput,
  level: AthleteLevelInfo,
  effectiveMesocycle: MesocycleType,
  maxSessionMinutesByDay: Array<number | null>,
): PlanValidationReport {
  const checksPassed: string[] = [];
  const warnings: string[] = [];
  let valid = true;

  const fail = (msg: string) => {
    valid = false;
    warnings.push(msg);
  };

  let allDaysPresent = true;
  let capRespected = true;
  let tssCapRespected = true;
  let recoveryOk = true;
  let hitSpacingOk = true;
  let polarizedOk = true;
  let catalogMathOk = true;
  let hoursBoundOk = true;
  let rampOk = true;
  let daysCountOk = true;

  const maxAllowedDays =
    input.schedule.trainingDaysPerWeek ??
    input.schedule.availableDays.filter(Boolean).length;

  let lastHardGlobalDay = -99;
  let maxPriorBuildSessionMin = 0;

  for (let wi = 0; wi < weeks.length; wi++) {
    const w = weeks[wi];
    if (w.sessions.length !== 7) {
      allDaysPresent = false;
      fail(`W${w.weekNumber}: expected 7 day slots, got ${w.sessions.length}.`);
    }

    const active = w.sessions.filter((s) => s.workoutId !== "rest_day");
    if (active.length > maxAllowedDays) {
      daysCountOk = false;
      fail(`W${w.weekNumber}: ${active.length} active days exceeds trainingDaysPerWeek=${maxAllowedDays}.`);
    }

    if (w.isRecoveryWeek && active.length >= 7) {
      recoveryOk = false;
      fail(`W${w.weekNumber}: recovery week has zero rest days.`);
    }

    const tssSum = active.reduce((acc, s) => acc + s.tss, 0);
    if (tssSum !== w.actualTss) {
      catalogMathOk = false;
      fail(`W${w.weekNumber}: actualTss (${w.actualTss}) != sum of session TSS (${tssSum}).`);
    }

    for (const s of w.sessions) {
      if (!input.schedule.availableDays[s.dayIndex] && s.workoutId !== "rest_day") {
        daysCountOk = false;
        fail(`W${w.weekNumber} ${s.dayName}: session assigned on unavailable day.`);
      }

      if (s.workoutId === "rest_day") continue;

      const cap = getDayCap(maxSessionMinutesByDay, s.dayIndex);
      if (s.durationMin > cap) {
        capRespected = false;
        fail(`W${w.weekNumber} ${s.dayName}: ${s.durationMin} min exceeds day cap ${cap} min.`);
      }

      if (s.tss > level.maxDailyTss) {
        tssCapRespected = false;
        fail(`W${w.weekNumber} ${s.dayName}: ${s.tss} TSS exceeds athlete maxDailyTss=${level.maxDailyTss}.`);
      }

      if (s.durationMin >= 60 && s.intensityFactor > 1.0) {
        catalogMathOk = false;
        fail(`W${w.weekNumber} ${s.dayName}: impossible IF=${s.intensityFactor} for ${s.durationMin} min.`);
      }

      if (w.isRecoveryWeek && HIT_ZONES.has(s.zone)) {
        // Taper final week may have short openers, never tempo/SS/threshold/VO2/anaerobic blocks
        recoveryOk = false;
        fail(`W${w.weekNumber} ${s.dayName}: HIT zone '${s.zone}' placed inside recovery week.`);
      }

      if (
        effectiveMesocycle === "polarized" &&
        !w.isRecoveryWeek &&
        (s.zone === "tempo" || s.zone === "sweetspot" || s.zone === "threshold")
      ) {
        polarizedOk = false;
        fail(`W${w.weekNumber} ${s.dayName}: polarized plan contains mid-zone '${s.zone}'.`);
      }

      const globalDay = wi * 7 + s.dayIndex;
      if (HARD_HIT_ZONES.has(s.zone)) {
        if (globalDay - lastHardGlobalDay < 2) {
          hitSpacingOk = false;
          fail(`W${w.weekNumber} ${s.dayName}: hard HIT session within <48h of previous hard session.`);
        }
        lastHardGlobalDay = globalDay;
      }
    }

    if (w.isRecoveryWeek && maxPriorBuildSessionMin > 0) {
      const longestRec = Math.max(0, ...active.map((s) => s.durationMin));
      if (longestRec > maxPriorBuildSessionMin) {
        recoveryOk = false;
        fail(
          `W${w.weekNumber}: recovery longest session (${longestRec} min) exceeds prior build max (${maxPriorBuildSessionMin} min).`,
        );
      }
    } else if (!w.isRecoveryWeek) {
      maxPriorBuildSessionMin = Math.max(
        maxPriorBuildSessionMin,
        ...active.map((s) => s.durationMin),
      );
    }

    if (input.goal.mode === "hours" && w.targetMinutes !== null) {
      const allowedMaxMin = Math.max(w.targetMinutes * 1.25, w.targetMinutes + 60);
      if (w.actualMinutes > allowedMaxMin) {
        hoursBoundOk = false;
        fail(
          `W${w.weekNumber}: actualMinutes (${w.actualMinutes}) exceeds allowed envelope (${Math.round(allowedMaxMin)}).`,
        );
      }
      if (!w.isRecoveryWeek && w.blockType !== "race_taper" && w.actualMinutes < w.targetMinutes * 0.7 && w.targetMinutes - w.actualMinutes >= 60) {
        const availDayCaps: number[] = [];
        for (let d = 0; d < 7; d++) {
          if (input.schedule.availableDays[d]) availDayCaps.push(getDayCap(maxSessionMinutesByDay, d));
        }
        availDayCaps.sort((a, b) => b - a);
        const capTotal = availDayCaps
          .slice(0, Math.min(availDayCaps.length, maxAllowedDays))
          .reduce((sum, c) => sum + c, 0);
        const msg = `W${w.weekNumber}: actualMinutes (${w.actualMinutes}) falls well short of targetMinutes (${w.targetMinutes}); day caps (${capTotal} min max across ${maxAllowedDays} day(s)) or available days cannot accommodate requested volume.`;
        if (capTotal < w.targetMinutes * 0.85) {
          hoursBoundOk = false;
          fail(msg);
        } else {
          warnings.push(msg);
        }
      }
    } else if (
      input.goal.mode === "tss" &&
      !w.isRecoveryWeek &&
      w.blockType !== "race_taper" &&
      w.actualTss < w.targetTss * 0.65 &&
      w.targetTss - w.actualTss >= 80
    ) {
      const availDayCaps: number[] = [];
      for (let d = 0; d < 7; d++) {
        if (input.schedule.availableDays[d]) availDayCaps.push(getDayCap(maxSessionMinutesByDay, d));
      }
      availDayCaps.sort((a, b) => b - a);
      const capTotal = availDayCaps
        .slice(0, Math.min(availDayCaps.length, maxAllowedDays))
        .reduce((sum, c) => sum + c, 0);
      const msg = `W${w.weekNumber}: actualTss (${w.actualTss}) falls well short of targetTss (${w.targetTss}); day caps (${capTotal} min max across ${maxAllowedDays} day(s)) or athlete maxDailyTss limit achievable load.`;
      if ((capTotal / 60) * 100 < w.targetTss * 0.85) {
        hoursBoundOk = false;
        fail(msg);
      } else {
        warnings.push(msg);
      }
    }

    if (wi > 0 && !weeks[wi - 1].isRecoveryWeek && !w.isRecoveryWeek) {
      if (w.projectedPmcEnd.ctlRampFromPrevWeek > 8.5) {
        rampOk = false;
        fail(
          `W${w.weekNumber}: projected CTL ramp +${w.projectedPmcEnd.ctlRampFromPrevWeek} exceeds +8.5 CTL/week guideline.`,
        );
      }
    } else if (w.projectedPmcEnd.ctlRampFromPrevWeek > 8.5 && (wi > 0 || input.athlete.currentCtl !== undefined)) {
      warnings.push(
        `W${w.weekNumber}: projected CTL ramp +${w.projectedPmcEnd.ctlRampFromPrevWeek} exceeds +8.5 CTL/week guideline (${wi === 0 ? "initial week from provided CTL" : "post-recovery rebound"}).`,
      );
    }
  }

  if (allDaysPresent) checksPassed.push("7-day complete weekly schedule");
  if (daysCountOk) checksPassed.push("availableDays & trainingDaysPerWeek honored");
  if (capRespected) checksPassed.push("maxSessionMinutesByDay hard caps respected");
  if (tssCapRespected) checksPassed.push("athlete-level maxDailyTss safety cap respected");
  if (recoveryOk) checksPassed.push("recovery week rest-day, duration & zero-HIT invariants");
  if (hitSpacingOk) checksPassed.push("cross-week >=48h hard HIT spacing (incl. Sun->Mon)");
  if (polarizedOk) checksPassed.push("mesocycle zone-purity rules respected");
  if (catalogMathOk) checksPassed.push("Coggan IF/TSS/duration exact catalog math");
  if (hoursBoundOk) checksPassed.push("weekly hours budget envelope respected");
  if (rampOk) checksPassed.push("Banister/Coggan PMC weekly CTL ramp within safe guideline");

  return { valid, checksPassed, warnings };
}

// ============================================================================
// MAIN PUBLIC ENTRYPOINT
// ============================================================================

export function generateTrainingPlan(input: TrainingPlanInput): TrainingPlanOutput {
  if (
    !input?.goal ||
    typeof input.goal.mesocycleType !== "string" ||
    !Object.hasOwn(BLOCK_RULES, input.goal.mesocycleType)
  ) {
    throw new RangeError(
      `Invalid mesocycleType '${String(input?.goal?.mesocycleType)}'. Expected one of: ${MESOCYCLE_TYPES.join(", ")}.`,
    );
  }
  const { athlete, goal, schedule } = input;
  const ftp = athlete.ftpWatts;
  const weight = athlete.weightKg;
  const wkg = round2(ftp / weight);
  const level = classifyAthleteLevel(wkg);
  const riderProfile: RiderProfile = athlete.riderProfile ?? "all_rounder";
  const readinessState: ReadinessState = athlete.readinessState ?? "normal";
  const preferredLongDay = schedule.preferredLongDay ?? "sunday";
  const maxSessionMinutesByDay: Array<number | null> =
    schedule.maxSessionMinutesByDay ?? [null, null, null, null, null, null, null];
  const availCount = schedule.availableDays.filter(Boolean).length;
  const desiredTrainingDays = schedule.trainingDaysPerWeek ?? availCount;

  const defaultsApplied: string[] = [];
  const adjustmentsApplied: string[] = [];
  const assumptionsUsed: string[] = [
    "Workout durations, Intensity Factor (IF), and TSS are derived directly from structured Coggan-normalized interval blocks (NP⁴ weighting).",
    "Daily Performance Management Chart (PMC) simulated via Banister exponential constants: CTL τ=42d, ATL τ=7d, TSB = CTL − ATL.",
  ];

  if (!athlete.riderProfile) defaultsApplied.push("riderProfile='all_rounder' (default)");
  if (!athlete.readinessState) defaultsApplied.push("readinessState='normal' (default)");
  if (!schedule.preferredLongDay) defaultsApplied.push("preferredLongDay='sunday' (default)");
  if (schedule.trainingDaysPerWeek === undefined) {
    defaultsApplied.push(`trainingDaysPerWeek=${availCount} (all availableDays)`);
  }
  if (athlete.cpWatts !== undefined && Number.isFinite(athlete.cpWatts) && athlete.cpWatts > 0) {
    const impliedCp = Math.round(ftp / 0.95);
    const cpDiffPct = Math.round((Math.abs(athlete.cpWatts - impliedCp) / Math.max(1, impliedCp)) * 100);
    assumptionsUsed.push(
      `athlete.cpWatts (${Math.round(athlete.cpWatts)} W) recorded for reference only; structured workout intervals, IF, and TSS are anchored to ftpWatts (${Math.round(ftp)} W)${cpDiffPct > 20 ? ` — note ${cpDiffPct}% divergence from estimated CP (${impliedCp} W = FTP/0.95)` : ""}.`,
    );
  }
  if (goal.mode === "hours" && goal.weeklyTss !== undefined) {
    assumptionsUsed.push(
      `goal.mode='hours': weeklyHours drives volume; goal.weeklyTss (${goal.weeklyTss}) was ignored.`,
    );
  } else if (goal.mode === "tss" && goal.weeklyHours !== undefined) {
    assumptionsUsed.push(
      `goal.mode='tss': weeklyTss drives load; goal.weeklyHours (${goal.weeklyHours}) was ignored.`,
    );
  }

  // Starting PMC baseline
  const tssPerHour = MESOCYCLE_TSS_PER_HOUR[goal.mesocycleType] ?? 56;
  const requestedWeeklyTss =
    goal.mode === "hours"
      ? Math.round((goal.weeklyHours ?? 6) * tssPerHour)
      : Math.round(goal.weeklyTss ?? 350);

  let startingCtl: number;
  if (athlete.currentCtl !== undefined && Number.isFinite(athlete.currentCtl)) {
    startingCtl = Math.max(0, athlete.currentCtl);
  } else {
    startingCtl = round1(requestedWeeklyTss / 7);
    defaultsApplied.push(
      `currentCtl not provided; estimated starting CTL=${startingCtl} from requested load.`,
    );
  }
  let startingAtl: number;
  if (athlete.currentAtl !== undefined && Number.isFinite(athlete.currentAtl)) {
    startingAtl = Math.max(0, athlete.currentAtl);
  } else {
    startingAtl = startingCtl;
    defaultsApplied.push(
      `currentAtl not provided; assumed balanced starting ATL=${startingAtl} (TSB=0).`,
    );
  }
  const startingTsb = round1(startingCtl - startingAtl);
  const acuteFatigueTriggered =
    athlete.currentCtl !== undefined &&
    athlete.currentAtl !== undefined &&
    startingTsb < -25;

  // CTL safe weekly TSS envelope (Friel 2009)
  let adjustedWeeklyTss = requestedWeeklyTss;
  if (athlete.currentCtl !== undefined) {
    if (athlete.currentCtl === 0) {
      const noviceCap = Math.min(requestedWeeklyTss, 210);
      if (noviceCap < requestedWeeklyTss) {
        adjustmentsApplied.push(
          `Brand-new athlete (CTL=0): weekly load capped from ${requestedWeeklyTss} to ${noviceCap} TSS to prevent acute overload.`,
        );
      }
      adjustedWeeklyTss = noviceCap;
    } else {
      const typicalWeekly = athlete.currentCtl * 7;
      const isShortRaceBlock =
        (goal.mesocycleType === "race_specific" || goal.mesocycleType === "peak_taper") &&
        goal.numWeeks <= 4;
      const mult = isShortRaceBlock ? 1.3 : 1.2;
      const safeCap = Math.round(typicalWeekly * mult);
      if (requestedWeeklyTss > safeCap) {
        adjustedWeeklyTss = Math.max(120, safeCap);
        adjustmentsApplied.push(
          `CTL safety cap (Friel 2009): weekly load capped from ${requestedWeeklyTss} to ${adjustedWeeklyTss} TSS (CTL=${athlete.currentCtl}, ×${mult} ceiling).`,
        );
      }
    }
  }

  // Also cap against athlete level × available training days feasibility
  const feasibleTssCap = Math.round(level.maxDailyTss * desiredTrainingDays);
  if (adjustedWeeklyTss > feasibleTssCap) {
    adjustmentsApplied.push(
      `Athlete level (${level.label}, max ${level.maxDailyTss} TSS/day) × ${desiredTrainingDays} days caps weekly load at ${feasibleTssCap} TSS.`,
    );
    adjustedWeeklyTss = feasibleTssCap;
  }

  const adjustedWeeklyHours =
    goal.mode === "hours" ? round1(adjustedWeeklyTss / tssPerHour) : null;
  if (
    goal.mode === "hours" &&
    goal.weeklyHours !== undefined &&
    adjustedWeeklyHours !== null &&
    adjustedWeeklyHours < goal.weeklyHours * 0.88
  ) {
    adjustmentsApplied.push(
      `Requested ${goal.weeklyHours} h/week scaled to ~${adjustedWeeklyHours} h/week to stay inside the CTL-safe TSS envelope.`,
    );
  }

  const blueprints = buildWeekBlueprints(
    goal.mesocycleType,
    goal.numWeeks,
    readinessState,
    acuteFatigueTriggered,
    adjustmentsApplied,
  );

  const avoidZones = PROFILE_AVOID_ZONES[riderProfile];
  let rollingCtl = startingCtl;
  let rollingAtl = startingAtl;
  let lastHardGlobalDay = -99;
  let maxPriorBuildSessionMin = 0;

  const weeks: PlannedWeek[] = [];

  for (let wi = 0; wi < blueprints.length; wi++) {
    const bp = blueprints[wi];
    const rule = BLOCK_RULES[bp.effectiveMesocycle];
    const weekTargetMinutes =
      goal.mode === "hours" && adjustedWeeklyHours !== null
        ? Math.round(adjustedWeeklyHours * 60 * bp.loadMultiplier)
        : null;
    const phaseTssPerHour = bp.isRecoveryWeek
      ? 43
      : bp.isEasyOnly
        ? 42
        : (MESOCYCLE_TSS_PER_HOUR[bp.effectiveMesocycle] ?? tssPerHour);
    const weekTargetTss =
      goal.mode === "hours" && weekTargetMinutes !== null
        ? Math.max(
            60,
            Math.min(
              Math.round(adjustedWeeklyTss * bp.loadMultiplier),
              Math.round((weekTargetMinutes / 60) * phaseTssPerHour),
            ),
          )
        : Math.max(60, Math.round(adjustedWeeklyTss * bp.loadMultiplier));

    const trainingDays = selectTrainingDaysForWeek({
      availableDays: schedule.availableDays,
      desiredCount: desiredTrainingDays,
      preferredLongDay,
      isRecoveryWeek: bp.isRecoveryWeek,
      isOffSeason: readinessState === "off_season_transition",
      maxSessionMinutesByDay,
    });

    const chosenByDay = new Map<number, { w: WorkoutCatalogEntry; rationale: string }>();
    const usedIds = new Set<string>();
    const restDayEntry = WORKOUT_BY_ID.get("rest_day")!;

    for (let d = 0; d < 7; d++) {
      if (!trainingDays.includes(d)) {
        chosenByDay.set(d, { w: restDayEntry, rationale: "Rest day." });
      }
    }

    const unassigned = new Set<number>(trainingDays);
    let assignedTss = 0;
    let assignedMin = 0;

    // Helper to assign a day
    const assign = (dayIdx: number, w: WorkoutCatalogEntry, rationale: string) => {
      chosenByDay.set(dayIdx, { w, rationale });
      unassigned.delete(dayIdx);
      if (w.id !== "rest_day") {
        usedIds.add(w.id);
        assignedTss += w.tss;
        assignedMin += w.durationMin;
      }
    };

    // Phase A: Race week openers if final taper week
    if (bp.isRaceTaperFinal) {
      const openerDay =
        goal.targetRaceDayIndex !== undefined
          ? (goal.targetRaceDayIndex + 6) % 7
          : preferredLongDay === "saturday"
            ? 4
            : 5;
      if (unassigned.has(openerDay)) {
        const opener = pickBestWorkout({
          zones: ["openers"],
          wkg,
          maxDailyTss: level.maxDailyTss,
          maxDurationMin: getDayCap(maxSessionMinutesByDay, openerDay),
          targetTss: 36,
          targetMinutes: 40,
          preferMode: goal.mode,
          usedIds,
          allowFallbackLowerZone: true,
        });
        assign(openerDay, opener, "Pre-race neuromuscular openers to preserve sharpness with minimal fatigue.");
      }
    }

    // Phase B: Long Ride (non-recovery, non-taper-final, when mesocycle wants one & athlete can handle)
    let longRideDay: number | null = null;
    if (!bp.isRecoveryWeek && !bp.isEasyOnly && !bp.isRaceTaperFinal && rule.wantsLongRide && unassigned.size > 0) {
      const prefIdx = preferredLongDay === "saturday" ? 5 : 6;
      const altIdx = preferredLongDay === "saturday" ? 6 : 5;
      const orderedLongCandidates = [
        prefIdx,
        altIdx,
        ...[...unassigned].sort(
          (a, b) => getDayCap(maxSessionMinutesByDay, b) - getDayCap(maxSessionMinutesByDay, a),
        ),
      ];
      const chosenLongDay = orderedLongCandidates.find((d) => unassigned.has(d));
      if (chosenLongDay !== undefined) {
        const dayCap = getDayCap(maxSessionMinutesByDay, chosenLongDay);
        const longTargetTss = Math.round(weekTargetTss * 0.34);
        const longTargetMin =
          weekTargetMinutes !== null ? Math.round(weekTargetMinutes * 0.38) : Math.round((longTargetTss / 48) * 60);

        const canUseTempoLong =
          (bp.effectiveMesocycle === "granfondo_prep" || bp.effectiveMesocycle === "race_specific") &&
          !rule.strictPolarized &&
          wkg >= 2.8 &&
          weekTargetTss >= 450;

        const longZones: WorkoutZone[] =
          dayCap >= 150 && level.maxDailyTss >= 110
            ? canUseTempoLong
              ? ["long_endurance", "endurance"]
              : ["long_endurance", "endurance"]
            : ["endurance"];

        const longCandidates = WORKOUT_CATALOG_INTERNAL.filter(
          (w) =>
            w.id !== "rest_day" &&
            longZones.includes(w.zone) &&
            (canUseTempoLong || w.intensity !== "hard") &&
            w.durationMin <= dayCap &&
            w.tss <= level.maxDailyTss &&
            wkg >= w.minWkg,
        );
        if (longCandidates.length > 0) {
          longCandidates.sort((a, b) => {
            if (goal.mode === "hours") {
              return Math.abs(a.durationMin - longTargetMin) - Math.abs(b.durationMin - longTargetMin);
            }
            return Math.abs(a.tss - longTargetTss) - Math.abs(b.tss - longTargetTss);
          });
          const bestLong = longCandidates[0];
          // Avoid picking a workout that blows up tiny weekly targets
          if (bestLong.tss <= weekTargetTss * 0.58) {
            assign(
              chosenLongDay,
              bestLong,
              `Key aerobic endurance ride (${bestLong.durationMin} min, ${bestLong.tss} TSS).`,
            );
            longRideDay = chosenLongDay;
            if (HARD_HIT_ZONES.has(bestLong.zone) || bestLong.intensity === "hard") {
              lastHardGlobalDay = wi * 7 + chosenLongDay;
            }
          }
        }
      }
    }

    // Phase C: Quality / HIT Sessions (enforcing cross-week >=48h spacing)
    if (!bp.isRecoveryWeek && !bp.isEasyOnly && !bp.isRaceTaperFinal && unassigned.size > 0) {
      let qualitySlots = rule.qualityCount;
      // Scientific caps by athlete level & training days
      if (bp.effectiveMesocycle === "polarized") {
        qualitySlots = trainingDays.length <= 3 ? 1 : 2;
      } else if (bp.effectiveMesocycle === "vo2max_block") {
        qualitySlots = wkg < 3.7 || trainingDays.length < 5 ? 2 : 3;
      }
      // Always reserve at least 1 easy/fill day when >=2 days remain
      qualitySlots = Math.min(qualitySlots, Math.max(1, trainingDays.length - (longRideDay !== null ? 2 : 1)));

      // For pyramidal, rotate quality focus across weeks
      let allowedQualityZones = rule.qualityZones.filter((z) => !avoidZones.has(z));
      if (allowedQualityZones.length === 0) allowedQualityZones = [...rule.qualityZones];
      if (bp.effectiveMesocycle === "pyramidal") {
        const rot: WorkoutZone[] = ["sweetspot", "threshold", "vo2max"];
        allowedQualityZones = [rot[wi % rot.length]];
      }
      // Avoid VO2max/anaerobic for Untrained beginners
      if (wkg < 2.0) {
        allowedQualityZones = ["tempo", "endurance"];
      } else if (wkg < 2.5 && allowedQualityZones.every((z) => z === "vo2max" || z === "anaerobic")) {
        allowedQualityZones = ["sweetspot", "tempo"];
        if (wi === 0) {
          adjustmentsApplied.push(
            `Athlete level ${level.label} (${wkg} W/kg): substituted safer sweet-spot/tempo quality sessions instead of maximal VO2max/anaerobic repeats.`,
          );
        }
      }

      const priorityOrder = [1, 3, 2, 0, 4, 5, 6]; // Tue, Thu, Wed, Mon, Fri, Sat, Sun
      let placedQuality = 0;
      const weekHardDays: number[] = [];

      // First pass: prefer days not adjacent to long ride
      const sortedCandidates = priorityOrder.filter((d) => unassigned.has(d));
      for (const pass of [0, 1]) {
        for (const dayIdx of sortedCandidates) {
          if (placedQuality >= qualitySlots) break;
          if (!unassigned.has(dayIdx)) continue;
          const globalDay = wi * 7 + dayIdx;
          if (globalDay - lastHardGlobalDay < 2) continue;
          if (weekHardDays.some((hd) => Math.abs(hd - dayIdx) < 2)) continue;
          if (pass === 0 && longRideDay !== null && Math.abs(dayIdx - longRideDay) === 1) continue;

          const dayCap = Math.min(
            getDayCap(maxSessionMinutesByDay, dayIdx),
            level.maxHardDurationMin + 15,
          );
          const remainingTssBudget = Math.max(40, weekTargetTss - assignedTss);
          const qTargetTss = Math.min(
            level.maxDailyTss,
            Math.round(Math.min(weekTargetTss * 0.24, remainingTssBudget * 0.7)),
          );
          const qTargetMin = Math.min(dayCap, 75);

          const selectedZone = allowedQualityZones[placedQuality % allowedQualityZones.length];
          const w = pickBestWorkout({
            zones: [selectedZone, ...allowedQualityZones.filter((z) => z !== selectedZone)],
            wkg,
            maxDailyTss: level.maxDailyTss,
            maxDurationMin: dayCap,
            targetTss: qTargetTss,
            targetMinutes: qTargetMin,
            preferMode: "tss",
            usedIds,
            allowFallbackLowerZone: !rule.strictPolarized,
          });
          if (w.id === "rest_day") continue;
          if (bp.effectiveMesocycle === "polarized" && (w.zone === "tempo" || w.zone === "sweetspot" || w.zone === "threshold")) {
            continue;
          }

          assign(
            dayIdx,
            w,
            `Quality ${w.zone.replace(/_/g, " ")} session (${w.durationMin} min, IF ${w.intensityFactor}, ${w.tss} TSS).`,
          );
          weekHardDays.push(dayIdx);
          if (HARD_HIT_ZONES.has(w.zone)) {
            lastHardGlobalDay = globalDay;
          }
          placedQuality++;
        }
      }
    }

    // Phase D: Fill remaining training days strictly within caps and budget
    const remainingSorted = [...unassigned].sort((a, b) => a - b);
    const fillZones: WorkoutZone[] = bp.isRecoveryWeek || bp.isEasyOnly
      ? ["recovery", "endurance"]
      : rule.fillZones.filter((z) => !avoidZones.has(z));
    if (fillZones.length === 0) fillZones.push("endurance");

    const recoverySessionCap =
      bp.isRecoveryWeek && maxPriorBuildSessionMin > 0
        ? Math.max(45, Math.min(120, Math.round(maxPriorBuildSessionMin * 0.72)))
        : bp.isRecoveryWeek
          ? 90
          : 420;

    for (let i = 0; i < remainingSorted.length; i++) {
      const dayIdx = remainingSorted[i];
      const daysLeft = remainingSorted.length - i;
      const dayCap = Math.min(getDayCap(maxSessionMinutesByDay, dayIdx), recoverySessionCap);
      const remTss = Math.max(0, weekTargetTss - assignedTss);
      const remMin =
        weekTargetMinutes !== null ? Math.max(0, weekTargetMinutes - assignedMin) : null;

      // Never blow past target envelope on the last fill days
      const tssBudgetForDay = Math.min(
        level.maxDailyTss,
        Math.max(15, daysLeft > 0 ? Math.round(remTss / daysLeft) : 45),
      );
      const minBudgetForDay =
        remMin !== null
          ? Math.min(dayCap, Math.max(30, Math.round(remMin / daysLeft)))
          : Math.min(dayCap, bp.isRecoveryWeek ? 60 : 90);

      // Strict upper ceiling so we never overshoot weekly hours/TSS envelope
      const maxWeeklyTssAllowed = Math.round(weekTargetTss * 1.12);
      const maxDayTssFromBudget = Math.max(
        18,
        Math.min(level.maxDailyTss, maxWeeklyTssAllowed - assignedTss),
      );
      const maxWeeklyMinAllowed =
        weekTargetMinutes !== null ? Math.round(weekTargetMinutes * 1.12) : 9999;
      if (weekTargetMinutes !== null && assignedMin + 30 > Math.round(weekTargetMinutes * 1.18)) {
        assign(
          dayIdx,
          restDayEntry,
          "Rest day to keep weekly volume inside the safe CTL-scaled hours budget.",
        );
        continue;
      }
      const maxDayMinFromBudget = Math.min(
        dayCap,
        weekTargetMinutes !== null ? Math.max(30, maxWeeklyMinAllowed - assignedMin) : dayCap,
      );

      // Allow shorter weekday endurance when capped
      const allowedFillZones: WorkoutZone[] =
        !bp.isRecoveryWeek && !rule.strictPolarized && fillZones.includes("endurance") && minBudgetForDay >= 150
          ? ["long_endurance", "endurance"]
          : fillZones;

      const w = pickBestWorkout({
        zones: allowedFillZones,
        wkg,
        maxDailyTss: maxDayTssFromBudget,
        maxDurationMin: maxDayMinFromBudget,
        targetTss: tssBudgetForDay,
        targetMinutes: minBudgetForDay,
        preferMode: goal.mode,
        usedIds,
        allowFallbackLowerZone: true,
      });

      assign(
        dayIdx,
        w,
        w.id === "rest_day"
          ? `Day cap (${getDayCap(maxSessionMinutesByDay, dayIdx)} min) below minimum session duration.`
          : bp.isRecoveryWeek
            ? `Recovery Z1/Z2 aerobic flush (${w.durationMin} min, ${w.tss} TSS).`
            : `Aerobic endurance Z2 volume (${w.durationMin} min, ${w.tss} TSS).`,
      );
    }

    // Build sorted sessions and check PMC ramp safety
    let sessions: PlannedSession[] = [];
    for (let d = 0; d < 7; d++) {
      const entry = chosenByDay.get(d)!;
      sessions.push(renderSession(d, entry.w, ftp, entry.rationale));
    }

    let pmc = simulateWeekPmc(rollingCtl, rollingAtl, sessions);
    let ctlRamp = round1(pmc.endCtl - rollingCtl);

    // Automatic fill step-down if simulated CTL ramp exceeds +8.0 on a non-recovery build week
    if (wi > 0 && !blueprints[wi - 1].isRecoveryWeek && !bp.isRecoveryWeek && ctlRamp > 8.0) {
      let guard = 0;
      while (ctlRamp > 8.0 && guard < 12) {
        guard++;
        // Step down the longest non-HIT endurance/long ride
        const idx = sessions
          .map((s, k) => ({ s, k }))
          .filter(({ s }) => s.zone === "endurance" || s.zone === "long_endurance" || s.zone === "recovery")
          .sort((a, b) => b.s.tss - a.s.tss)[0]?.k;
        if (idx === undefined) break;
        const curr = sessions[idx];
        const smaller = WORKOUT_CATALOG_INTERNAL.filter(
          (cand) =>
            (cand.zone === "endurance" || cand.zone === "recovery") &&
            cand.tss < curr.tss &&
            cand.tss > 0 &&
            cand.durationMin <= getDayCap(maxSessionMinutesByDay, curr.dayIndex),
        ).sort((a, b) => b.tss - a.tss)[0];
        if (!smaller) break;
        sessions[idx] = renderSession(
          curr.dayIndex,
          smaller,
          ftp,
          `Adjusted downward for safe weekly CTL ramp (${smaller.durationMin} min, ${smaller.tss} TSS).`,
        );
        pmc = simulateWeekPmc(rollingCtl, rollingAtl, sessions);
        ctlRamp = round1(pmc.endCtl - rollingCtl);
      }
      if (guard > 0) {
        adjustmentsApplied.push(
          `Week ${bp.weekNumber}: stepped down endurance volume so projected CTL ramp stays <= +8.0/week.`,
        );
      }
    }

    // Recompute totals & Seiler 3-zone time distribution
    let weekTss = 0;
    let weekMin = 0;
    let lowMin = 0;
    let modMin = 0;
    let highMin = 0;
    let activeCount = 0;

    for (const s of sessions) {
      if (s.workoutId === "rest_day") continue;
      activeCount++;
      weekTss += s.tss;
      weekMin += s.durationMin;
      const spec = WORKOUT_BY_ID.get(s.workoutId);
      if (spec) {
        lowMin += spec.zoneTimeMin.lowMin;
        modMin += spec.zoneTimeMin.moderateMin;
        highMin += spec.zoneTimeMin.highMin;
      }
    }

    if (!bp.isRecoveryWeek) {
      maxPriorBuildSessionMin = Math.max(
        maxPriorBuildSessionMin,
        ...sessions.map((s) => s.durationMin),
      );
    }

    const lowPct = weekMin > 0 ? Math.round((lowMin / weekMin) * 100) : 100;
    const modPct = weekMin > 0 ? Math.round((modMin / weekMin) * 100) : 0;
    const highPct = weekMin > 0 ? Math.max(0, 100 - lowPct - modPct) : 0;

    weeks.push({
      weekNumber: bp.weekNumber,
      phase: bp.phase,
      blockType: bp.blockType,
      isRecoveryWeek: bp.isRecoveryWeek,
      targetTss: weekTargetTss,
      actualTss: weekTss,
      targetMinutes: weekTargetMinutes,
      actualMinutes: Math.round(weekMin),
      trainingDaysCount: activeCount,
      restDaysCount: 7 - activeCount,
      zoneDistributionPct: {
        lowPct,
        moderatePct: modPct,
        highPct,
      },
      projectedPmcEnd: {
        ctl: pmc.endCtl,
        atl: pmc.endAtl,
        tsb: pmc.endTsb,
        ctlRampFromPrevWeek: ctlRamp,
      },
      sessions,
      notes: `${level.label} (${wkg.toFixed(2)} W/kg) | ${bp.phase} | ${weekTss}/${weekTargetTss} TSS | ${round1(weekMin / 60)} h | Z-dist ${lowPct}/${modPct}/${highPct}%`,
    });

    rollingCtl = pmc.endCtl;
    rollingAtl = pmc.endAtl;
  }

  const totalPlannedTss = weeks.reduce((acc, w) => acc + w.actualTss, 0);
  const totalPlannedHours = round1(weeks.reduce((acc, w) => acc + w.actualMinutes, 0) / 60);

  const validation = validateGeneratedPlan(
    weeks,
    input,
    level,
    goal.mesocycleType,
    maxSessionMinutesByDay,
  );

  return {
    summary: {
      athleteLevel: level.label,
      wkg,
      ftpWatts: ftp,
      effectiveMesocycle: readinessState === "off_season_transition" ? "transition" : goal.mesocycleType,
      numWeeks: goal.numWeeks,
      mode: goal.mode,
      requestedWeeklyHours: goal.mode === "hours" ? (goal.weeklyHours ?? null) : null,
      requestedWeeklyTss: goal.mode === "tss" ? (goal.weeklyTss ?? null) : null,
      adjustedWeeklyTss,
      adjustedWeeklyHours,
      totalPlannedTss,
      totalPlannedHours,
      startingCtl: round1(startingCtl),
      startingAtl: round1(startingAtl),
      startingTsb,
      endingCtl: rollingCtl,
      endingAtl: rollingAtl,
      endingTsb: round1(rollingCtl - rollingAtl),
      readinessState,
    },
    weeks,
    adjustmentsApplied,
    validation,
    assumptionsUsed,
    defaultsApplied,
    safetyDisclaimer: { ...SAFETY_DISCLAIMERS },
    sourceUrl: SOURCE_URLS.trainingPlan,
  };
}
