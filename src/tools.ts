// Copyright 2026 Manuele Caddeo (Vivaldi Cycling)
// SPDX-License-Identifier: Apache-2.0

/**
 * Exact 5 MCP tool definitions in deterministic order (OpenAI Deep Research +
 * Claude Connectors + Antigravity + MCP 2026-07-28 / 2025-11-25 compliant).
 *
 * - Single source of truth for BOTH runtime `tools/list` AND `schemas/*.schema.json`
 *   (deep structural equality enforced by `tests/manifests_schemas.test.ts`).
 * - Cloudflare Workers portable: zero `node:*` imports.
 * - Every tool has: name, title, strictly factual non-injection description,
 *   JSON Schema 2020-12 inputSchema & outputSchema (root ALWAYS type: "object"),
 *   and ALL 4 explicit annotations + title.
 * - Coaching interrogation workflows live ONLY in skills/*\/SKILL.md, never here.
 * - Dual runtime return: structuredContent + serialized JSON content[0].text.
 */

import {
  BIKE_PROFILES,
  DRAFT_FACTOR,
  MAX_GPX_BYTES,
  PHYSICS_BOUNDS,
  RIDE_CONTEXTS,
  ROAD_SURFACE_CRR,
  type BikeProfileKey,
  type ClimbDetectionPreset,
  type ClimbInput,
  type EnvironmentInput,
  type EquipmentInput,
  type PacingIntent,
  type RideContext,
  type RoadSurfaceKey,
} from "./types.ts";
import { optimizeClimbPacing } from "./physics.ts";
import {
  analyzeRouteGpx,
  GpxSecurityError,
  PayloadTooLargeError,
  type ElevationProfilePointInput,
} from "./gpxParser.ts";
import {
  calculateFuelingPlan,
  type CaffeineSensitivity,
  type FuelingScenario,
} from "./fueling.ts";
import { calculateCyclingPhysiology, type PhysiologyInput } from "./physiology.ts";
import {
  generateTrainingPlan,
  MESOCYCLE_TYPES,
  READINESS_STATES,
  RIDER_PROFILES,
  type MesocycleType,
  type ReadinessState,
  type RiderProfile,
  type TrainingPlanInput,
  type TrainingPlanMode,
} from "./trainingPlan.ts";
import { clipDiagnosticSample } from "./security.ts";

export type InvalidParamsCategory =
  | "invalid_params_unknown_key"
  | "invalid_params_range"
  | "invalid_params_type_or_missing"
  | "invalid_params_xor";

export type ToolDomainErrorCategory =
  | "tool_is_error_gpx_security"
  | "tool_is_error_gpx_size"
  | "tool_is_error_domain";

export class InvalidParamsError extends Error {
  readonly code = -32602;
  readonly category: InvalidParamsCategory;
  readonly paramKeys: readonly string[];
  constructor(
    message: string,
    options?: {
      category?: InvalidParamsCategory;
      paramKeys?: readonly string[];
    },
  ) {
    super(message);
    this.name = "InvalidParamsError";
    this.category = options?.category ?? "invalid_params_type_or_missing";
    this.paramKeys = options?.paramKeys ? [...options.paramKeys] : [];
  }
}

export interface ToolAnnotations {
  title: string;
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
}

export interface McpToolDefinition {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown>;
  annotations: ToolAnnotations;
}

export interface ToolExecutionResult {
  structuredContent?: Record<string, unknown>;
  content: Array<{ type: "text"; text: string }>;
  isError: boolean;
  /** Internal telemetry category (never serialized to MCP wire JSON). */
  errorCategory?: ToolDomainErrorCategory;
}

const READ_ONLY_ANNOTATIONS = (title: string): ToolAnnotations => ({
  title,
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
});

const SCHEMA_DRAFT = "https://json-schema.org/draft/2020-12/schema";

const ENVIRONMENT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  description:
    "Optional ambient weather and altitude conditions ({ tempC, altitudeM, humidityPct, barometricPressureHpa, windMs, windYawDeg, acclimatized }) governing QFE humid-air density, aerodynamic drag, and hypoxic/thermal CP scaling.",
  properties: {
    tempC: {
      type: "number",
      minimum: PHYSICS_BOUNDS.tempC.min,
      maximum: PHYSICS_BOUNDS.tempC.max,
      default: 18,
      description: "Ambient air temperature AT the ride altitude in Celsius (default 18).",
    },
    altitudeM: {
      type: "number",
      minimum: PHYSICS_BOUNDS.altitudeM.min,
      maximum: PHYSICS_BOUNDS.altitudeM.max,
      description: "Optional ride altitude in meters (replaces climb midpoint elevation for air density, DP optimizer, and physiology).",
    },
    humidityPct: {
      type: "number",
      minimum: PHYSICS_BOUNDS.humidityPct.min,
      maximum: PHYSICS_BOUNDS.humidityPct.max,
      default: 50,
      description: "Relative humidity in percent (default 50).",
    },
    barometricPressureHpa: {
      type: "number",
      minimum: PHYSICS_BOUNDS.barometricPressureHpa.min,
      maximum: PHYSICS_BOUNDS.barometricPressureHpa.max,
      description: "Optional explicit station/ambient barometric pressure AT the ride altitude (QFE, not sea-level reduced QNH) in hPa. Omit to compute standard pressure at altitude automatically.",
    },
    windMs: {
      type: "number",
      minimum: PHYSICS_BOUNDS.windMs.min,
      maximum: PHYSICS_BOUNDS.windMs.max,
      default: 0,
      description: "Wind speed in m/s (positive = headwind, negative = tailwind, default 0).",
    },
    windYawDeg: {
      type: "number",
      minimum: PHYSICS_BOUNDS.windYawDeg.min,
      maximum: PHYSICS_BOUNDS.windYawDeg.max,
      default: 0,
      description: "Optional wind angle in degrees relative to travel direction (0 = direct headwind, default 0).",
    },
    acclimatized: {
      type: "boolean",
      default: false,
      description:
        "Whether the rider is altitude-acclimatized (2-3+ weeks at altitude: ~4.0%/1,000 m power loss above 300 m with 0.65 floor vs ~6.3%/1,000 m non-acclimatized, default false).",
    },
  },
} as const;

const BIKE_PROFILE_DESCRIPTION =
  'Bike aerodynamic and weight preset (default standard_road_hoods; preset CdA scales allometrically by (weightKg/70)^0.4 clamped to [0.85, 1.18] when cdaM2 is omitted). Presets: standard_road_hoods (0.32 m² / 8.0 kg, default everyday road riding on hoods), race_road_drops (0.30 m² / 7.4 kg, amateur aero or race road frames such as Cervelo S5 or Tarmac on hoods/drops, including mountain climbs), pro_aero_road (0.26 m² / 6.8 kg, pro-level aero-tucked/skinsuit position only), tt_aero (0.22 m² / 8.2 kg, triathlon/TT bike on aero bars for flat or rolling courses <=4-5% grade; on mountain climbs or hill-climb TTs >=5-6% grade / "cronoscalata", cyclists normally use road setups such as race_road_drops 7.4 kg or pro_aero_road 6.8 kg unless an aero-bar TT bike is explicitly specified), endurance_upright (0.38 m² / 8.8 kg, upright endurance geometry), gravel_upright (0.42 m² / 9.5 kg, upright gravel bike).';

const EQUIPMENT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  description:
    "Optional bike, tire, mass, and drivetrain configuration ({ bikeProfile, cdaM2, roadSurface, crr, bikeMassKg, gearMassKg, waterMassKg, drivetrainEff }); explicit cdaM2, crr, or bikeMassKg take precedence over presets.",
  properties: {
    bikeProfile: {
      type: "string",
      enum: Object.keys(BIKE_PROFILES),
      default: "standard_road_hoods",
      description: BIKE_PROFILE_DESCRIPTION,
    },
    cdaM2: {
      type: "number",
      minimum: PHYSICS_BOUNDS.cdaM2.min,
      maximum: PHYSICS_BOUNDS.cdaM2.max,
      description: "Optional custom drag area CdA in m² (replaces bikeProfile CdA preset and bypasses body-mass CdA scaling).",
    },
    roadSurface: {
      type: "string",
      enum: Object.keys(ROAD_SURFACE_CRR),
      default: "standard_road_tarmac",
      description: "Road surface preset for rolling resistance Crr (default standard_road_tarmac).",
    },
    crr: {
      type: "number",
      minimum: PHYSICS_BOUNDS.crr.min,
      maximum: PHYSICS_BOUNDS.crr.max,
      description: "Optional custom rolling resistance coefficient (replaces roadSurface preset).",
    },
    bikeMassKg: {
      type: "number",
      minimum: PHYSICS_BOUNDS.bikeMassKg.min,
      maximum: PHYSICS_BOUNDS.bikeMassKg.max,
      description: "Optional custom bike mass in kg (replaces bikeProfile mass).",
    },
    gearMassKg: {
      type: "number",
      minimum: PHYSICS_BOUNDS.gearMassKg.min,
      maximum: PHYSICS_BOUNDS.gearMassKg.max,
      default: 1.5,
      description: "Helmet, shoes, kit, computer, and spares mass in kg (default 1.5).",
    },
    waterMassKg: {
      type: "number",
      minimum: PHYSICS_BOUNDS.waterMassKg.min,
      maximum: PHYSICS_BOUNDS.waterMassKg.max,
      default: 1.2,
      description: "Hydration/bidon mass in kg (default 1.2).",
    },
    drivetrainEff: {
      type: "number",
      minimum: PHYSICS_BOUNDS.drivetrainEff.min,
      maximum: PHYSICS_BOUNDS.drivetrainEff.max,
      default: 0.97,
      description: "Mechanical drivetrain efficiency fraction (default 0.97).",
    },
  },
} as const;

const ATHLETE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["ftpWatts", "weightKg"],
  description:
    "Rider physiological baseline ({ ftpWatts, weightKg, optional cpWatts and wPrimeJ }); cpWatts defaults to round(ftpWatts / 0.95) and wPrimeJ defaults to the rider's W/kg tier when omitted.",
  properties: {
    ftpWatts: {
      type: "number",
      minimum: 50,
      maximum: 700,
      description: "Functional Threshold Power in watts.",
    },
    weightKg: {
      type: "number",
      minimum: 35,
      maximum: 160,
      description: "Rider body mass in kilograms.",
    },
    cpWatts: {
      type: "number",
      minimum: 50,
      maximum: 750,
      description: "Optional Critical Power in watts (defaults to round(ftpWatts / 0.95)).",
    },
    wPrimeJ: {
      type: "number",
      minimum: 5000,
      maximum: 45000,
      description: "Optional W' anaerobic work capacity in Joules (estimated from W/kg tier if omitted).",
    },
  },
} as const;

const SAFETY_DISCLAIMER_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["en", "it"],
  description: "Bilingual (English and Italian) educational sports-science and safety disclaimer.",
  properties: {
    en: { type: "string", minLength: 1 },
    it: { type: "string", minLength: 1 },
  },
} as const;

const SENSITIVITY_HINT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [
    "parameter",
    "defaultUsed",
    "alternativeTested",
    "timeDeltaSec",
    "timeDeltaPct",
    "powerDeltaW",
    "message",
  ],
  properties: {
    parameter: { type: "string" },
    defaultUsed: { type: "string" },
    alternativeTested: { type: "string" },
    timeDeltaSec: { type: "number" },
    timeDeltaPct: { type: "number" },
    powerDeltaW: { type: "number" },
    message: { type: "string" },
  },
} as const;

const EFFORT_TARGET_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [
    "targetPowerW",
    "targetWkg",
    "percentFtp",
    "percentCp",
    "wPrimeUsageJ",
    "wPrimeDepleteFraction",
    "timeSeconds",
    "timeLabel",
  ],
  properties: {
    targetPowerW: { type: "number", minimum: 0 },
    targetWkg: { type: "number", minimum: 0 },
    percentFtp: { type: "number", minimum: 0 },
    percentCp: { type: "number", minimum: 0 },
    wPrimeUsageJ: { type: "number", minimum: 0 },
    wPrimeDepleteFraction: { type: "number", minimum: 0, maximum: 1 },
    timeSeconds: { type: "integer", minimum: 1 },
    timeLabel: { type: "string" },
  },
} as const;

const RESERVE_POINT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["wPrimeStartJ", "wPrimeAfterJ", "wPrimePctAfter"],
  properties: {
    wPrimeStartJ: { type: "number", minimum: 0 },
    wPrimeAfterJ: { type: "number", minimum: 0 },
    wPrimePctAfter: { type: "number", minimum: 0, maximum: 100 },
  },
} as const;

const PACING_SPLIT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [
    "sector",
    "startKm",
    "endKm",
    "lengthKm",
    "startElevationM",
    "endElevationM",
    "midAltitudeM",
    "avgGradientPct",
    "airDensityKgM3",
    "localEffectiveCpW",
    "targetPowerW",
    "singleClimbMaxEffortW",
    "estimatedTimeSec",
    "estimatedTimeLabel",
  ],
  properties: {
    sector: { type: "string", enum: ["lower", "middle", "upper", "full"] },
    startKm: { type: "number", minimum: 0 },
    endKm: { type: "number", minimum: 0 },
    lengthKm: { type: "number", minimum: 0 },
    startElevationM: { type: "integer" },
    endElevationM: { type: "integer" },
    midAltitudeM: { type: "integer" },
    avgGradientPct: { type: "number" },
    airDensityKgM3: { type: "number", minimum: 0 },
    localEffectiveCpW: { type: "number", minimum: 0 },
    targetPowerW: { type: "number", minimum: 0 },
    singleClimbMaxEffortW: { anyOf: [{ type: "number", minimum: 0 }, { type: "null" }] },
    estimatedTimeSec: { type: "integer", minimum: 1 },
    estimatedTimeLabel: { type: "string" },
  },
} as const;

const TIER_GUIDANCE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["singleClimbTtOrPr", "steadyAerobicThreshold", "multiClimbGranfondo"],
  properties: {
    singleClimbTtOrPr: {
      type: "object",
      additionalProperties: false,
      required: ["tier", "targetPowerW", "timeSeconds", "timeLabel", "wPrimeAfterJ", "rationale"],
      properties: {
        tier: { type: "string", enum: ["max_effort", "race"] },
        targetPowerW: { type: "number", minimum: 0 },
        timeSeconds: { type: "integer", minimum: 1 },
        timeLabel: { type: "string" },
        wPrimeAfterJ: { type: "number", minimum: 0 },
        rationale: { type: "string" },
      },
    },
    steadyAerobicThreshold: {
      type: "object",
      additionalProperties: false,
      required: ["targetPowerW", "timeSeconds", "timeLabel", "rationale"],
      properties: {
        targetPowerW: { type: "number", minimum: 0 },
        timeSeconds: { type: "integer", minimum: 1 },
        timeLabel: { type: "string" },
        rationale: { type: "string" },
      },
    },
    multiClimbGranfondo: {
      type: "object",
      additionalProperties: false,
      required: ["tier", "targetPowerW", "timeSeconds", "timeLabel", "wPrimeAfterJ", "rationale"],
      properties: {
        tier: { type: "string", enum: ["race"] },
        targetPowerW: { type: "number", minimum: 0 },
        timeSeconds: { type: "integer", minimum: 1 },
        timeLabel: { type: "string" },
        wPrimeAfterJ: { type: "number", minimum: 0 },
        rationale: { type: "string" },
      },
    },
  },
} as const;

const CLIMB_PACING_ITEM_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [
    "index",
    "name",
    "lengthKm",
    "gainM",
    "avgGradientPct",
    "category",
    "startElevationM",
    "endElevationM",
    "effectiveMidAltitudeM",
    "effectiveCpW",
    "altitudeFactor",
    "heatFactor",
    "airDensityKgM3",
    "heuristicTargetW",
    "recommendedIntent",
    "recommendedTargetW",
    "recommendedTimeSec",
    "recommendedTimeLabel",
    "workKj",
    "efforts",
    "raceReserve",
    "pacingSplits",
    "tierGuidance",
  ],
  properties: {
    index: { type: "integer", minimum: 1 },
    name: { type: "string" },
    lengthKm: { type: "number", minimum: 0 },
    gainM: { type: "number", minimum: 0 },
    avgGradientPct: { type: "number" },
    category: { type: "string" },
    startElevationM: { type: "number" },
    endElevationM: { type: "integer" },
    effectiveMidAltitudeM: { type: "number" },
    startKm: { type: "number", minimum: 0 },
    endKm: { type: "number", minimum: 0 },
    effectiveCpW: { type: "number", minimum: 0 },
    altitudeFactor: { type: "number", minimum: 0, maximum: 1 },
    heatFactor: { type: "number", minimum: 0, maximum: 1 },
    airDensityKgM3: { type: "number", minimum: 0 },
    heuristicTargetW: { type: "number", minimum: 0 },
    recommendedIntent: { type: "string", enum: ["comfort", "tempo", "race", "max_effort"] },
    recommendedTargetW: { type: "number", minimum: 0 },
    recommendedTimeSec: { type: "integer", minimum: 1 },
    recommendedTimeLabel: { type: "string" },
    workKj: { type: "integer", minimum: 0 },
    efforts: {
      type: "object",
      additionalProperties: false,
      required: ["comfort", "tempo", "race", "max_effort"],
      properties: {
        comfort: EFFORT_TARGET_SCHEMA,
        tempo: EFFORT_TARGET_SCHEMA,
        race: EFFORT_TARGET_SCHEMA,
        max_effort: {
          anyOf: [EFFORT_TARGET_SCHEMA, { type: "null" }],
        },
      },
    },
    raceReserve: {
      type: "object",
      additionalProperties: false,
      required: ["comfort", "tempo", "race", "max_effort"],
      properties: {
        comfort: RESERVE_POINT_SCHEMA,
        tempo: RESERVE_POINT_SCHEMA,
        race: RESERVE_POINT_SCHEMA,
        max_effort: {
          anyOf: [RESERVE_POINT_SCHEMA, { type: "null" }],
        },
      },
    },
    pacingSplits: {
      type: "array",
      minItems: 1,
      maxItems: 3,
      items: PACING_SPLIT_SCHEMA,
    },
    tierGuidance: TIER_GUIDANCE_SCHEMA,
  },
} as const;

const GI_DISTRESS_RISK_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["score", "level", "drivers"],
  description: "Composite gastrointestinal distress risk index (0-100), risk level (low, moderate, high), and key physiological drivers.",
  properties: {
    score: { type: "number", minimum: 0, maximum: 100 },
    level: { type: "string", enum: ["low", "moderate", "high"] },
    drivers: { type: "array", items: { type: "string" } },
  },
} as const;

const GLUCOSE_FRUCTOSE_RATIO_ENUM = ["none", "1:0", "2:1", "1:0.8"] as const;
const PACING_INTENT_ENUM = ["comfort", "tempo", "race", "max_effort"] as const;
const FUELING_SCENARIO_ENUM = ["recovery", "endurance", "tempo", "gran_fondo", "race"] as const;
const CAFFEINE_SENSITIVITY_ENUM = ["low", "moderate", "high", "avoid"] as const;
const PROFILE_ENUM = ["low", "active", "trained", "very_trained"] as const;
const SEX_ENUM = ["male", "female", "other"] as const;

/**
 * Deterministic ordered list of all 5 MCP tools.
 */
export const TOOL_DEFINITIONS: readonly McpToolDefinition[] = [
  {
    name: "optimize_climb_pacing",
    title: "Optimize Climb Pacing (W' Balance)",
    description:
      "Stateless read-only climb pacing calculator (zero user data stored, no account linkage) that computes forward climb power targets (W, W/kg), summit finish times, mechanical work (kJ), W'-balance reserve trajectories, 3-sector altitude-coupled climbs[].pacingSplits, and single- vs multi-climb climbs[].tierGuidance using humid-air QFE density, hypoxic CP(z) decay, exact road-grade trigonometry, and allometric CdA scaling.\n- Inputs & semantics: Pass athlete ({ ftpWatts, weightKg, optional cpWatts, wPrimeJ }) plus either climbs[] (1-20 climbs) or flat single-climb lengthKm and gainM (omit avgGradientPct when both are exact). A single call returns all four climb effort tiers (comfort, tempo, race, max_effort) in climbs[].efforts and climbs[].raceReserve; intent only selects the headline tier independently of rideContext drafting (explicit draftFactor takes precedence unrelaxed).\n- Behavior & limits: Zero external fetches; rate-limited to 60 req/min per IP (10 req/min for >=5 climbs); rejects invalid or conflicting parameters with JSON-RPC -32602.\n- Use when / not when: Use when climb lengthKm and gainM are known and forward pacing targets or splits are needed. Do not use for raw GPX or .fit/.tcx elevation tracks (use analyze_route_gpx), inverse target-time-to-required-watts or KOM feasibility (use calculate_cycling_physiology mode 'climb_vam'), standalone ride nutrition (use calculate_fueling_plan), or multi-week schedules (use generate_training_plan).",
    inputSchema: {
      $schema: SCHEMA_DRAFT,
      type: "object",
      additionalProperties: false,
      required: ["athlete"],
      properties: {
        climbs: {
          type: "array",
          minItems: 1,
          maxItems: 20,
          description:
            "Ordered list of climbs. Alternatively pass flat single-climb fields (lengthKm, gainM, avgGradientPct, startElevationM). Modeled climb time is sensitive to exact side-specific lengthKm, gainM, and startElevationM; verifying named climbs against public altimetry when not supplied by the rider avoids ~2-4 min memory-recall error.",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["lengthKm", "gainM"],
            properties: {
              name: { type: "string", maxLength: 100, description: "Optional display name for the climb." },
              lengthKm: { type: "number", minimum: 0.1, maximum: 100, description: "Climb length in kilometers (0.1 to 100)." },
              gainM: {
                type: "number",
                minimum: 10,
                maximum: 4500,
                description:
                  "Climb elevation gain in meters; exact side-specific gainM (verified against public altimetry when not supplied by the rider) prevents ~2-4 min timing error.",
              },
              avgGradientPct: {
                type: "number",
                minimum: 0.5,
                maximum: 30,
                description: "Optional climb average gradient (%). Omit when lengthKm and gainM are exact so gradient is derived directly as gainM / (lengthKm * 10).",
              },
              startElevationM: { type: "number", minimum: 0, maximum: 4500, description: "Optional starting elevation at the base of the climb in meters above sea level (0 to 4500)." },
              startKm: { type: "number", minimum: 0, maximum: 500, description: "Optional cumulative route distance in km where the climb begins (used for inter-climb W' recovery modeling)." },
              endKm: { type: "number", minimum: 0, maximum: 500, description: "Optional cumulative route distance in km where the climb finishes." },
            },
          },
        },
        name: { type: "string", maxLength: 100, description: "Single-climb name when climbs array is omitted." },
        lengthKm: { type: "number", minimum: 0.1, maximum: 100, description: "Single-climb length in km." },
        gainM: {
          type: "number",
          minimum: 10,
          maximum: 4500,
          description:
            "Single-climb elevation gain in meters; exact side-specific gainM (verified against public altimetry when not supplied by the rider) prevents ~2-4 min timing error.",
        },
        avgGradientPct: {
          type: "number",
          minimum: 0.5,
          maximum: 30,
          description: "Optional single-climb average gradient (%). Omit when lengthKm and gainM are exact so gradient is derived directly as gainM / (lengthKm * 10).",
        },
        startElevationM: { type: "number", minimum: 0, maximum: 4500, description: "Optional single-climb starting elevation in meters." },
        athlete: ATHLETE_SCHEMA,
        intent: {
          type: "string",
          enum: [...PACING_INTENT_ENUM],
          default: "race",
          description:
            "Headline effort intensity tier on climbs and non-climb transit: comfort (aerobic endurance ~65-75% CP in solo_training; steady sportive endurance ~75-80% CP in group_granfondo/competitive_race), tempo (structured ~76-87% CP in solo_training; ~80-95% CP in events), race (~90% of max_effort, conserving W' and glycogen across multi-climb granfondos or road races), or max_effort (headline tier for a single dry hill-climb TT, PR, or KOM attempt using W'-balance DP while retaining >=2,000 J W' summit reserve). Every call already returns all four climb effort tiers in climbs[].efforts (comfort, tempo, race, max_effort) and climbs[].raceReserve, plus climbs[].pacingSplits and climbs[].tierGuidance, so intent only selects which tier drives recommendedTargetW, totalTimeSec, optional totalDistanceKm transit estimates, and sensitivityHints. Independent of rideContext (default race).",
        },
        rideContext: {
          type: "string",
          enum: [...RIDE_CONTEXTS],
          default: "solo_training",
          description:
            "Riding context setting default aerodynamic drafting (with gradient-relaxed climb drafting from 3.0% to 6.5%) when draftFactor is omitted: solo_training (default, solo 1.00), group_granfondo (mixed pack 0.82), or competitive_race (front group 0.75). Independent of intent; an explicit draftFactor takes precedence and is applied unrelaxed.",
        },
        environment: ENVIRONMENT_SCHEMA,
        equipment: EQUIPMENT_SCHEMA,
        draftFactor: {
          type: "number",
          minimum: PHYSICS_BOUNDS.draftFactor.min,
          maximum: PHYSICS_BOUNDS.draftFactor.max,
          description: `Optional explicit aerodynamic drafting multiplier (solo=${DRAFT_FACTOR.solo}, group_granfondo=0.82, competitive_race/two_rider=${DRAFT_FACTOR.two_rider}, small_group=${DRAFT_FACTOR.small_group}, peloton=${DRAFT_FACTOR.peloton}). Omit to use the rideContext default.`,
        },
        applyAltitudePhysiology: {
          type: "boolean",
          default: true,
          description: "Apply altitude aerobic power decrement above 300 m (default true).",
        },
        applyHeatPenalty: {
          type: "boolean",
          default: true,
          description: "Apply heat/humidity sustainable power penalty above 24°C heat index (default true).",
        },
        totalDistanceKm: {
          type: "number",
          minimum: 0.1,
          maximum: 600,
          description: "Optional full route distance in km. When greater than summed climb length, used to compute estimatedNonClimbDistanceKm, estimatedNonClimbTimeSec, and estimatedTotalRouteTimeSec (totalTimeSec remains the sum of climb times).",
        },
      },
    },
    outputSchema: {
      $schema: SCHEMA_DRAFT,
      type: "object",
      additionalProperties: false,
      required: [
        "athleteSummary",
        "intent",
        "rideContext",
        "totalTimeSec",
        "totalTimeLabel",
        "climbs",
        "assumptionsUsed",
        "defaultsApplied",
        "sensitivityHints",
        "safetyDisclaimer",
        "sourceUrl",
      ],
      properties: {
        athleteSummary: {
          type: "object",
          additionalProperties: false,
          required: ["ftpWatts", "cpWatts", "wPrimeJ", "weightKg", "totalMassKg", "wkg"],
          description: "Resolved rider physiological baseline, total system mass (rider + bike + gear + water), and W/kg summary.",
          properties: {
            ftpWatts: { type: "number", minimum: 0 },
            cpWatts: { type: "number", minimum: 0 },
            wPrimeJ: { type: "number", minimum: 0 },
            weightKg: { type: "number", minimum: 0 },
            totalMassKg: { type: "number", minimum: 0 },
            wkg: { type: "number", minimum: 0 },
          },
        },
        intent: {
          type: "string",
          enum: [...PACING_INTENT_ENUM],
          description: "Selected headline effort tier driving recommendedTargetW, totalTimeSec, non-climb transit, and sensitivityHints.",
        },
        rideContext: {
          type: "string",
          enum: [...RIDE_CONTEXTS],
          description: "Active riding context governing default aerodynamic drafting and climb effort floors.",
        },
        totalTimeSec: {
          type: "integer",
          minimum: 0,
          description: "Sum of climb durations only in seconds. Use estimatedTotalRouteTimeSec (when returned) or analyze_route_gpx.routeSummary.estimatedTotalTimeSec for full-route duration.",
        },
        totalTimeLabel: {
          type: "string",
          description: "Formatted total climb duration label (MM:SS or H:MM:SS) matching totalTimeSec.",
        },
        totalClimbTimeSec: {
          type: "integer",
          minimum: 0,
          description: "Sum of climb durations in seconds (equals totalTimeSec).",
        },
        estimatedNonClimbDistanceKm: {
          type: "number",
          minimum: 0,
          description: "Optional remaining non-climb distance when totalDistanceKm exceeds summed climb lengths.",
        },
        estimatedNonClimbTimeSec: {
          type: "integer",
          minimum: 0,
          description: "Optional estimated transit time for non-climb segments in seconds.",
        },
        estimatedTotalRouteTimeSec: {
          type: "integer",
          minimum: 0,
          description: "Optional estimated full-route time (climbs plus non-climb transit) in seconds.",
        },
        estimatedTotalRouteTimeLabel: {
          type: "string",
          description: "Optional formatted full-route duration label matching estimatedTotalRouteTimeSec.",
        },
        climbs: {
          type: "array",
          items: CLIMB_PACING_ITEM_SCHEMA,
          description: "Per-climb pacing results including all four effort tiers (efforts), W'-balance trajectories (raceReserve), 3-sector altitude splits (pacingSplits), and tierGuidance.",
        },
        assumptionsUsed: {
          type: "array",
          items: { type: "string" },
          description: "Explicit physical, atmospheric, aerodynamic, and physiological modeling assumptions applied in this run.",
        },
        defaultsApplied: {
          type: "array",
          items: { type: "string" },
          description: "Default parameter values substituted for omitted optional inputs.",
        },
        sensitivityHints: {
          type: "array",
          items: SENSITIVITY_HINT_SCHEMA,
          description: "Quantitative what-if time and power deltas for key defaulted parameters (bike profile, road surface, mass, temperature, wind).",
        },
        safetyDisclaimer: SAFETY_DISCLAIMER_SCHEMA,
        sourceUrl: {
          type: "string",
          format: "uri",
          minLength: 1,
          description: "Canonical Vivaldi Cycling web reference URL for the climb pacing calculator.",
        },
      },
    },
    annotations: READ_ONLY_ANNOTATIONS("Optimize Climb Pacing (W' Balance)"),
  },
  {
    name: "analyze_route_gpx",
    title: "Analyze GPX Cycling Route",
    description:
      "Stateless read-only GPX and elevation-profile route analyzer (zero user data stored, no account linkage) performing automatic climb detection, technical descent speed-cap physics, humid-air QFE density and hypoxic CP(z) modeling, terrain-coupled 3-sector climbs[].pacingSplits, climbs[].tierGuidance, route-quality checks, and route-coupled fueling.\n- Inputs & semantics: Pass athlete plus exactly one of inline UTF-8 gpxXml (<=2 MB, <=50,000 points) or compact elevationProfile ({ distanceKm, elevationM }, 2-10,000 points, including tracks extracted locally from .fit or .tcx ride files). A single call returns all four climb effort tiers (comfort, tempo, race, max_effort) in climbs[].efforts and climbs[].raceReserve for every detected climb, while intent governs full-route routeSummary and fuelingEstimate independently of rideContext drafting and climbPreset (more_climbs >=0.3 km vs major_climbs >=2.2 km).\n- Behavior & limits: Zero external URL fetches and zero XML entity expansion; rate-limited to 10 req/min per IP; returns JSON-RPC -32602 on schema/XOR violations and isError: true on malformed, oversized, or zero-track GPX payloads.\n- Use when / not when: Use when analyzing a GPX XML string or { distanceKm, elevationM } track from a route, .fit, or .tcx file. Do not use when summary climb lengthKm and gainM are already known without a track (use optimize_climb_pacing), for standalone fueling without a route track (use calculate_fueling_plan), for post-ride NP/TSS or CP/W' fitting (use calculate_cycling_physiology), or for multi-week workouts (use generate_training_plan).",
    inputSchema: {
      $schema: SCHEMA_DRAFT,
      type: "object",
      additionalProperties: false,
      required: ["athlete"],
      properties: {
        gpxXml: {
          type: "string",
          minLength: 1,
          maxLength: MAX_GPX_BYTES,
          description: "Raw UTF-8 GPX 1.1 XML payload (maximum 2,000,000 UTF-8 bytes; HTTP JSON-RPC body envelope cap is 3,000,000 bytes to fit JSON escaping; omit personal names or home-address waypoints). Provide exactly one of gpxXml or elevationProfile.",
        },
        elevationProfile: {
          type: "array",
          minItems: 2,
          maxItems: 10000,
          description:
            "Compact alternative to gpxXml for large routes and elevation/distance tracks extracted from .fit/.tcx files (typically 300-1,200 points): ordered distance/elevation samples ({ distanceKm, elevationM }) for automatic climb detection and full-route benchmarking. Provide exactly one of elevationProfile or gpxXml.",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["distanceKm", "elevationM"],
            properties: {
              distanceKm: { type: "number", minimum: 0, maximum: 1000, description: "Cumulative distance from route start in kilometers (0 to 1000)." },
              elevationM: { type: "number", minimum: -500, maximum: 9000, description: "Elevation in meters above sea level (-500 to 9000)." },
            },
          },
        },
        athlete: ATHLETE_SCHEMA,
        intent: {
          type: "string",
          enum: [...PACING_INTENT_ENUM],
          default: "race",
          description:
            "Headline effort intensity level governing full-route routeSummary pacing/speed/work and fuelingEstimate: comfort (aerobic endurance ~65-75% CP on climbs in solo_training; steady sportive endurance ~75-80% CP in group_granfondo/competitive_race), tempo (structured ~76-87% CP in solo_training; ~80-95% CP in events), race (hard sustainable effort), or max_effort (all-out DP using W'). Every call already returns all four climb effort tiers in climbs[].efforts (comfort, tempo, race, max_effort) and climbs[].raceReserve for every detected climb. Independent of rideContext (default race).",
        },
        rideContext: {
          type: "string",
          enum: [...RIDE_CONTEXTS],
          default: "solo_training",
          description:
            "Riding context governing default drafting (with gradient-relaxed climb drafting from 3.0% to 6.5%), grade-binned non-climb power curve, technical descent cornering/speed caps, and surge variability index: solo_training (default, solo open-road 1.00 draft), group_granfondo (sportive mixed-pack 0.82 draft), or competitive_race (closed-road front-group 0.75 draft). Independent of intent; an explicit draftFactor takes precedence and is applied unrelaxed.",
        },
        climbPreset: {
          type: "string",
          enum: ["major_climbs", "more_climbs"],
          default: "more_climbs",
          description: "Climb detection preset: more_climbs (default, min 0.3 km, matches full granfondo profiles) or major_climbs (min 2.2 km).",
        },
        environment: ENVIRONMENT_SCHEMA,
        equipment: EQUIPMENT_SCHEMA,
        draftFactor: {
          type: "number",
          minimum: PHYSICS_BOUNDS.draftFactor.min,
          maximum: PHYSICS_BOUNDS.draftFactor.max,
          description: "Optional explicit aerodynamic drafting multiplier (1.00 solo, 0.82 group_granfondo, 0.75 competitive_race/two-rider, 0.65 small group, 0.55 peloton). Omit to use the rideContext default.",
        },
        applyAltitudePhysiology: {
          type: "boolean",
          default: true,
          description: "Apply altitude aerobic power decrement above 300 m (default true).",
        },
        applyHeatPenalty: {
          type: "boolean",
          default: true,
          description: "Apply heat/humidity sustainable power penalty above 24°C heat index (default true).",
        },
        choToleranceGPerH: {
          type: "number",
          minimum: 30,
          maximum: 120,
          description: "Optional carbohydrate gut tolerance ceiling in g/h.",
        },
      },
    },
    outputSchema: {
      $schema: SCHEMA_DRAFT,
      type: "object",
      additionalProperties: false,
      required: [
        "routeSummary",
        "climbs",
        "routeQualityWarnings",
        "fuelingEstimate",
        "assumptionsUsed",
        "defaultsApplied",
        "sensitivityHints",
        "safetyDisclaimer",
        "privacyNote",
        "sourceUrl",
      ],
      properties: {
        routeSummary: {
          type: "object",
          additionalProperties: false,
          description: "Full-route distance, smoothed elevation gain/loss, point counts, detected climb count, and estimated total duration, speed, power, and mechanical work.",
          required: [
            "distanceKm",
            "elevationGainM",
            "elevationLossM",
            "minElevationM",
            "maxElevationM",
            "rawPoints",
            "analyzedPoints",
            "downsampled",
            "climbPreset",
            "rideContext",
            "climbsDetected",
            "estimatedTotalTimeSec",
            "estimatedTotalTimeLabel",
            "estimatedAvgSpeedKmh",
            "estimatedAvgPowerW",
            "estimatedWorkKj",
          ],
          properties: {
            distanceKm: { type: "number", minimum: 0 },
            elevationGainM: { type: "number", minimum: 0 },
            elevationLossM: { type: "number", minimum: 0 },
            minElevationM: { type: "number" },
            maxElevationM: { type: "number" },
            rawPoints: { type: "integer", minimum: 0 },
            analyzedPoints: { type: "integer", minimum: 0 },
            downsampled: { type: "boolean" },
            climbPreset: { type: "string", enum: ["major_climbs", "more_climbs"] },
            rideContext: { type: "string", enum: [...RIDE_CONTEXTS] },
            climbsDetected: { type: "integer", minimum: 0 },
            estimatedTotalTimeSec: { type: "integer", minimum: 1 },
            estimatedTotalTimeLabel: { type: "string" },
            estimatedAvgSpeedKmh: { type: "number", minimum: 0 },
            estimatedAvgPowerW: { type: "integer", minimum: 0 },
            estimatedWorkKj: { type: "integer", minimum: 0 },
          },
        },
        climbs: {
          type: "array",
          items: CLIMB_PACING_ITEM_SCHEMA,
          description: "Ordered detected climbs with all four effort tiers (efforts), W'-balance trajectories (raceReserve), terrain-coupled 3-sector pacingSplits, and tierGuidance.",
        },
        routeQualityWarnings: {
          type: "array",
          items: { type: "string" },
          description: "Data-quality warnings for implausibly steep climbs (possible router switchback shortcuts) or excessive raw-vs-smoothed elevation jitter.",
        },
        fuelingEstimate: {
          type: "object",
          additionalProperties: false,
          description: "Route-coupled carbohydrate, hyponatremia-safe hydration, sodium, and GI distress estimate derived from the full-route duration and intensity.",
          required: [
            "durationMinutes",
            "scenario",
            "intensityFactor",
            "choGPerH",
            "totalChoG",
            "glucoseFructoseRatio",
            "fluidMlPerH",
            "totalFluidL",
            "eahSafetyCapMlPerH",
            "sodiumMgPerH",
            "giDistressRisk",
          ],
          properties: {
            durationMinutes: { type: "number", minimum: 0 },
            scenario: { type: "string", enum: [...FUELING_SCENARIO_ENUM] },
            intensityFactor: { type: "number", minimum: 0 },
            choGPerH: { type: "number", minimum: 0 },
            totalChoG: { type: "number", minimum: 0 },
            glucoseFructoseRatio: { type: "string", enum: [...GLUCOSE_FRUCTOSE_RATIO_ENUM] },
            fluidMlPerH: { type: "number", minimum: 0 },
            totalFluidL: { type: "number", minimum: 0 },
            eahSafetyCapMlPerH: { type: "number", minimum: 0 },
            sodiumMgPerH: { type: "number", minimum: 0 },
            giDistressRisk: GI_DISTRESS_RISK_SCHEMA,
          },
        },
        assumptionsUsed: {
          type: "array",
          items: { type: "string" },
          description: "Explicit route parsing, descent physics, atmospheric, and physiological assumptions applied in this analysis.",
        },
        defaultsApplied: {
          type: "array",
          items: { type: "string" },
          description: "Default parameter values substituted for omitted optional inputs.",
        },
        sensitivityHints: {
          type: "array",
          items: SENSITIVITY_HINT_SCHEMA,
          description: "Quantitative what-if time and power deltas for key defaulted parameters.",
        },
        safetyDisclaimer: SAFETY_DISCLAIMER_SCHEMA,
        privacyNote: {
          type: "string",
          description: "Zero-storage privacy disclosure confirming transient in-memory processing of submitted route geometry.",
        },
        sourceUrl: {
          type: "string",
          format: "uri",
          minLength: 1,
          description: "Canonical Vivaldi Cycling web reference URL for the GPX route analyzer.",
        },
      },
    },
    annotations: READ_ONLY_ANNOTATIONS("Analyze GPX Cycling Route"),
  },
  {
    name: "calculate_fueling_plan",
    title: "Calculate Cycling Fueling & Hydration Plan",
    description:
      "Stateless read-only endurance cycling nutrition and hydration calculator (zero user data stored, no account linkage) computing periodized hourly carbohydrates (g/h and none/1:0/2:1/1:0.8 glucose:fructose ratio), sweat rate (L/h), hyponatremia-safe fluid ceilings (<=950 mL/h and <=85% sweat loss), sodium (mg/h), optional EFSA-capped caffeine dosing, GI distress risk (0-100), and reconciled 20-30 minute intake blocks.\n- Inputs & semantics: Pass durationMinutes and weightKg plus optional scenario, intensityFactor, avgPowerWatts, weather, sweat metrics, choToleranceGPerH, and caffeine options. Explicit intensityFactor takes precedence over scenario defaults; choToleranceGPerH is an upper gut ceiling rather than a floor (shifting glucoseFructoseRatio to 1:0.8 above 90 g/h); sweatRateLPerH takes precedence over avgPowerWatts metabolic-heat sweat modeling, which takes precedence over climate-only estimation; caffeineSensitivity='avoid' forces 0 mg (caffeinePlan: null) even when includeCaffeine=true.\n- Behavior & limits: Zero external fetches; rate-limited to 60 req/min per IP; scheduleBlocks sums strictly reconcile with totalChoG, totalFluidL, and totalSodiumMg; rejects out-of-range inputs with JSON-RPC -32602.\n- Use when / not when: Use for standalone ride carbohydrate, fluid, sodium, and caffeine planning from duration, body mass, intensity, and climate. Do not use when analyzing a GPX or elevation track that needs route-coupled climb pacing plus fueling together (use analyze_route_gpx), for FatMax or substrate oxidation curves (use calculate_cycling_physiology mode 'substrate_fatmax'), or for multi-week training schedules (use generate_training_plan).",
    inputSchema: {
      $schema: SCHEMA_DRAFT,
      type: "object",
      additionalProperties: false,
      required: ["durationMinutes", "weightKg"],
      properties: {
        durationMinutes: {
          type: "number",
          minimum: 15,
          maximum: 1440,
          description: "Planned or actual ride duration in minutes (15 to 1440).",
        },
        intensityFactor: {
          type: "number",
          minimum: 0.4,
          maximum: 1.2,
          description: "Optional ride Intensity Factor (NP/FTP, 0.40 to 1.20); derived from scenario when omitted.",
        },
        avgPowerWatts: {
          type: "number",
          minimum: 40,
          maximum: 1200,
          description: "Optional expected or actual average mechanical power in watts (40 to 1200). When supplied without an explicit sweatRateLPerH, sweat rate is modeled from metabolic heat production (~22.5% gross efficiency) adjusted for ambient temperature, humidity, and altitude.",
        },
        scenario: {
          type: "string",
          enum: [...FUELING_SCENARIO_ENUM],
          default: "gran_fondo",
          description: "Riding intensity scenario setting default Intensity Factor and carbohydrate multiplier (default gran_fondo).",
        },
        weightKg: {
          type: "number",
          minimum: 35,
          maximum: 160,
          description: "Rider body mass in kilograms (35 to 160).",
        },
        choToleranceGPerH: {
          type: "number",
          minimum: 30,
          maximum: 120,
          description: "Optional declared gut carbohydrate tolerance ceiling in g/h (30 to 120, default 75).",
        },
        tempC: {
          type: "number",
          minimum: -15,
          maximum: 45,
          default: 18,
          description: "Ambient air temperature in Celsius (-15 to 45, default 18).",
        },
        humidityPct: {
          type: "number",
          minimum: 0,
          maximum: 100,
          default: 50,
          description: "Relative air humidity in percent (0 to 100, default 50).",
        },
        altitudeM: {
          type: "number",
          minimum: 0,
          maximum: 4500,
          default: 0,
          description: "Representative ride altitude in meters above sea level (0 to 4500, default 0).",
        },
        sweatRateLPerH: {
          type: "number",
          minimum: 0.25,
          maximum: 3.0,
          description: "Optional measured sweat rate in L/h (0.25 to 3.0; modeled from mass, intensity, and weather when omitted).",
        },
        sweatSodiumMgPerL: {
          type: "number",
          minimum: 300,
          maximum: 2000,
          default: 900,
          description: "Optional measured sweat sodium concentration in mg/L (300 to 2000, default 900; typical spread 400-1800 mg/L).",
        },
        includeCaffeine: {
          type: "boolean",
          default: false,
          description: "Include optional ergogenic caffeine timing and dosing plan within EFSA safety ceilings (default false).",
        },
        caffeineSensitivity: {
          type: "string",
          enum: [...CAFFEINE_SENSITIVITY_ENUM],
          default: "moderate",
          description: "Individual caffeine tolerance tier (low, moderate, high, or avoid for strictly 0 mg / null; default moderate).",
        },
      },
    },
    outputSchema: {
      $schema: SCHEMA_DRAFT,
      type: "object",
      additionalProperties: false,
      required: [
        "durationMinutes",
        "intensityFactor",
        "scenario",
        "choGPerH",
        "totalChoG",
        "glucoseFructoseRatio",
        "sweatRateLPerH",
        "sweatRateSource",
        "fluidMlPerH",
        "totalFluidL",
        "eahSafetyCapMlPerH",
        "sodiumMgPerH",
        "totalSodiumMg",
        "sweatSodiumMgPerL",
        "caffeinePlan",
        "giDistressRisk",
        "scheduleBlocks",
        "assumptionsUsed",
        "defaultsApplied",
        "safetyDisclaimer",
        "sourceUrl",
      ],
      properties: {
        durationMinutes: { type: "number", minimum: 0, description: "Total planned or actual ride duration in minutes." },
        intensityFactor: { type: "number", minimum: 0, description: "Effective ride Intensity Factor (NP/FTP) used for fueling calculations." },
        scenario: { type: "string", enum: [...FUELING_SCENARIO_ENUM], description: "Active riding intensity scenario." },
        choGPerH: { type: "number", minimum: 0, description: "Target hourly exogenous carbohydrate intake in grams per hour." },
        totalChoG: { type: "number", minimum: 0, description: "Total ride carbohydrate intake in grams reconciled across scheduleBlocks." },
        glucoseFructoseRatio: { type: "string", enum: [...GLUCOSE_FRUCTOSE_RATIO_ENUM], description: "Recommended carbohydrate transporter blend ratio (none, 1:0, 2:1, or 1:0.8)." },
        sweatRateLPerH: { type: "number", minimum: 0, description: "Effective hourly sweat loss rate in liters per hour." },
        sweatRateSource: {
          type: "string",
          enum: ["user_override", "modeled"],
          description: "Whether sweatRateLPerH was caller-supplied or modeled from metabolic heat and climate.",
        },
        fluidMlPerH: { type: "number", minimum: 0, description: "Target hourly fluid intake in milliliters per hour, bounded by eahSafetyCapMlPerH." },
        totalFluidL: { type: "number", minimum: 0, description: "Total ride fluid volume in liters reconciled across scheduleBlocks." },
        eahSafetyCapMlPerH: { type: "number", minimum: 0, description: "Hard exercise-associated hyponatremia (EAH) fluid intake ceiling in mL/h (<=950 mL/h and <=85% sweat loss)." },
        sodiumMgPerH: { type: "number", minimum: 0, description: "Target hourly sodium replacement in milligrams per hour." },
        totalSodiumMg: { type: "number", minimum: 0, description: "Total ride sodium replacement in milligrams reconciled across scheduleBlocks." },
        sweatSodiumMgPerL: { type: "number", minimum: 0, description: "Sweat sodium concentration in milligrams per liter used for electrolyte sizing." },
        caffeinePlan: {
          description: "Optional EFSA-capped ergogenic caffeine dosing and timing plan, or null when disabled or caffeineSensitivity is 'avoid'.",
          anyOf: [
            {
              type: "object",
              additionalProperties: false,
              required: ["doseMgKg", "totalDoseMg", "timingMinute", "timingNote", "safetyCeilingMg"],
              properties: {
                doseMgKg: { type: "number", minimum: 0 },
                totalDoseMg: { type: "number", minimum: 0 },
                timingMinute: { type: "number", minimum: 0 },
                timingNote: { type: "string" },
                safetyCeilingMg: { type: "number", minimum: 0 },
              },
            },
            { type: "null" },
          ],
        },
        giDistressRisk: GI_DISTRESS_RISK_SCHEMA,
        scheduleBlocks: {
          type: "array",
          description: "Time-bucketed 20-30 minute intake schedule blocks whose sums reconcile with totalChoG, totalFluidL, and totalSodiumMg.",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["startMin", "endMin", "choG", "fluidMl", "sodiumMg", "note"],
            properties: {
              startMin: { type: "number", minimum: 0 },
              endMin: { type: "number", minimum: 0 },
              choG: { type: "number", minimum: 0 },
              fluidMl: { type: "number", minimum: 0 },
              sodiumMg: { type: "number", minimum: 0 },
              note: { type: "string" },
            },
          },
        },
        assumptionsUsed: {
          type: "array",
          items: { type: "string" },
          description: "Explicit physiological, metabolic-heat, and EAH-safety modeling assumptions applied.",
        },
        defaultsApplied: {
          type: "array",
          items: { type: "string" },
          description: "Default parameter values substituted for omitted optional inputs.",
        },
        safetyDisclaimer: SAFETY_DISCLAIMER_SCHEMA,
        sourceUrl: {
          type: "string",
          format: "uri",
          minLength: 1,
          description: "Canonical Vivaldi Cycling web reference URL for the fueling calculator.",
        },
      },
    },
    annotations: READ_ONLY_ANNOTATIONS("Calculate Cycling Fueling & Hydration Plan"),
  },
  {
    name: "calculate_cycling_physiology",
    title: "Calculate Cycling Physiology & Power Metrics",
    description:
      "Stateless read-only six-mode cycling physiology and mechanical power calculator (zero user data stored, no account linkage) covering Coggan 7-zone power and HR/LTHR/Karvonen zones ('zones'), bidirectional climb required-watts/duration and altitude/heat CP/W' feasibility ('climb_vam'), 2-parameter hyperbolic and bounded Morton 3-parameter CP/W' curve fitting ('cp_wprime'), Jeukendrup/Cheneviere SIN FatMax oxidation ('substrate_fatmax'), post-ride 30 s rolling NP/IF/TSS/kJ and Banister hrTSS ('load_tss'), and elevation aerobic power scaling ('altitude_adjustment').\n- Inputs & semantics: Select mode and pass only that mode's parameters (strict per-mode schema branches): 'climb_vam' requires exactly one of timeMinutes (inverse target-time-to-required-watts, e.g. PR/KOM feasibility) or powerWatts; 'cp_wprime' treats effortSource='single_ride_or_race' as a lower bound, preserving knownFtpWatts/knownCpWatts in recommendedPacingBaseline (CP >= FTP) with anti-double-discount estimatedFtpWatts; 'load_tss' prioritizes >=30-sample 1 Hz wattsSamples (e.g. from .fit/.tcx streams) over pre-computed normalizedPowerWatts, then avgWatts.\n- Behavior & limits: Zero external fetches; rate-limited to 60 req/min per IP (10 req/min for >5,000 wattsSamples); returns JSON-RPC -32602 on cross-mode keys or XOR violations and isError: true on non-physiological/non-monotonic CP trial pairs.\n- Use when / not when: Use for standalone physiological or inverse-power formulas in one of its six modes without a full route track. Do not use for forward 4-tier W'-balance climb pacing and 3-sector splits from known lengthKm/gainM (use optimize_climb_pacing), raw GPX or elevation-profile climb detection (use analyze_route_gpx), ride nutrition intake schedules (use calculate_fueling_plan), or multi-week workout plans (use generate_training_plan).",
    inputSchema: {
      $schema: SCHEMA_DRAFT,
      type: "object",
      required: ["mode"],
      properties: {
        mode: {
          type: "string",
          enum: ["zones", "climb_vam", "cp_wprime", "substrate_fatmax", "load_tss", "altitude_adjustment"],
          description: "Calculator mode discriminator selecting the active physiology formula and its strict oneOf parameter branch.",
        },
        ftpWatts: {
          type: "number",
          minimum: 50,
          maximum: 700,
          description: "Functional Threshold Power in watts (50 to 700; used in zones, climb_vam feasibility, substrate_fatmax VO2max estimate, and load_tss).",
        },
        hrMax: {
          type: "number",
          minimum: 100,
          maximum: 230,
          description: "Optional maximum heart rate in bpm (100 to 230; used in zones and substrate_fatmax).",
        },
        hrRest: {
          type: "number",
          minimum: 25,
          maximum: 120,
          description: "Optional resting heart rate in bpm (25 to 120; used in zones, substrate_fatmax, and load_tss).",
        },
        lthr: {
          type: "number",
          minimum: 80,
          maximum: 220,
          description: "Optional lactate threshold heart rate in bpm (80 to 220; used in zones and load_tss).",
        },
        age: {
          type: "integer",
          minimum: 10,
          maximum: 100,
          description: "Optional age in years for Tanaka HRmax estimation (10 to 100; mode 'zones').",
        },
        lengthKm: {
          type: "number",
          minimum: 0.1,
          maximum: 100,
          description: "Climb length in kilometers (0.1 to 100; mode 'climb_vam').",
        },
        gainM: {
          type: "number",
          minimum: 10,
          maximum: 4500,
          description: "Climb elevation gain in meters (10 to 4500; mode 'climb_vam').",
        },
        timeMinutes: {
          type: "number",
          minimum: 1,
          maximum: 600,
          description: "Target climb duration in minutes to solve inverse required pedal watts and CP/W' feasibility (1 to 600; mode 'climb_vam', XOR with powerWatts).",
        },
        powerWatts: {
          type: "number",
          minimum: 1,
          maximum: 2500,
          description: "Constant pedal power in watts for mode 'climb_vam' (20 to 2500, XOR with timeMinutes) or sea-level aerobic power (FTP or CP) for mode 'altitude_adjustment' (1 to 1000).",
        },
        weightKg: {
          type: "number",
          minimum: 35,
          maximum: 160,
          description: "Rider body mass in kilograms (35 to 160; used in climb_vam, cp_wprime, and substrate_fatmax).",
        },
        bikeProfile: {
          type: "string",
          enum: Object.keys(BIKE_PROFILES),
          default: "standard_road_hoods",
          description: BIKE_PROFILE_DESCRIPTION,
        },
        roadSurface: {
          type: "string",
          enum: Object.keys(ROAD_SURFACE_CRR),
          default: "standard_road_tarmac",
          description: "Optional road surface rolling-resistance preset (mode 'climb_vam').",
        },
        bikeMassKg: {
          type: "number",
          minimum: PHYSICS_BOUNDS.bikeMassKg.min,
          maximum: PHYSICS_BOUNDS.bikeMassKg.max,
          description: "Optional custom bike mass in kilograms (mode 'climb_vam'; takes precedence over bikeProfile mass preset).",
        },
        gearMassKg: {
          type: "number",
          minimum: PHYSICS_BOUNDS.gearMassKg.min,
          maximum: PHYSICS_BOUNDS.gearMassKg.max,
          default: 1.5,
          description: "Kit, helmet, shoes, and spares mass in kilograms (default 1.5, independent of waterMassKg; mode 'climb_vam').",
        },
        waterMassKg: {
          type: "number",
          minimum: PHYSICS_BOUNDS.waterMassKg.min,
          maximum: PHYSICS_BOUNDS.waterMassKg.max,
          default: 1.2,
          description: "Hydration/bidon mass in kilograms (default 1.2, independent of gearMassKg; mode 'climb_vam').",
        },
        cdaM2: {
          type: "number",
          minimum: PHYSICS_BOUNDS.cdaM2.min,
          maximum: PHYSICS_BOUNDS.cdaM2.max,
          description: "Optional custom drag area CdA in m² (mode 'climb_vam'; takes precedence over bikeProfile CdA preset).",
        },
        crr: {
          type: "number",
          minimum: PHYSICS_BOUNDS.crr.min,
          maximum: PHYSICS_BOUNDS.crr.max,
          description: "Optional custom rolling resistance coefficient (mode 'climb_vam'; takes precedence over roadSurface preset).",
        },
        tempC: {
          type: "number",
          minimum: PHYSICS_BOUNDS.tempC.min,
          maximum: PHYSICS_BOUNDS.tempC.max,
          default: 18,
          description: "Ambient air temperature at ride altitude in Celsius (default 18; mode 'climb_vam').",
        },
        altitudeM: {
          type: "number",
          minimum: PHYSICS_BOUNDS.altitudeM.min,
          maximum: PHYSICS_BOUNDS.altitudeM.max,
          description: "Representative or target ride altitude in meters above sea level (0 to 4500; modes 'climb_vam' and 'altitude_adjustment').",
        },
        startElevationM: {
          type: "number",
          minimum: 0,
          maximum: 4500,
          description: "Optional climb starting elevation in meters above sea level (0 to 4500; mode 'climb_vam').",
        },
        humidityPct: {
          type: "number",
          minimum: PHYSICS_BOUNDS.humidityPct.min,
          maximum: PHYSICS_BOUNDS.humidityPct.max,
          default: 50,
          description: "Relative humidity percentage (0 to 100, default 50; mode 'climb_vam').",
        },
        windMs: {
          type: "number",
          minimum: PHYSICS_BOUNDS.windMs.min,
          maximum: PHYSICS_BOUNDS.windMs.max,
          default: 0,
          description: "Headwind (+) or tailwind (-) in m/s (default 0; mode 'climb_vam').",
        },
        draftFactor: {
          type: "number",
          minimum: PHYSICS_BOUNDS.draftFactor.min,
          maximum: PHYSICS_BOUNDS.draftFactor.max,
          default: DRAFT_FACTOR.solo,
          description: "Aerodynamic drafting multiplier (0.40 to 1.00, default 1.00 solo; mode 'climb_vam').",
        },
        drivetrainEff: {
          type: "number",
          minimum: PHYSICS_BOUNDS.drivetrainEff.min,
          maximum: PHYSICS_BOUNDS.drivetrainEff.max,
          default: 0.97,
          description: "Drivetrain mechanical efficiency fraction (0.90 to 0.99, default 0.97; mode 'climb_vam').",
        },
        applyAltitudePhysiology: {
          type: "boolean",
          default: true,
          description: "Apply altitude aerobic power decrement above 300 m in climb_vam feasibility checks (default true).",
        },
        acclimatized: {
          type: "boolean",
          default: false,
          description: "Whether the rider is altitude-acclimatized (~4.0%/1,000 m loss vs ~6.3%/1,000 m above 300 m, floor 0.65; default false; modes 'climb_vam' and 'altitude_adjustment').",
        },
        applyHeatPenalty: {
          type: "boolean",
          default: true,
          description: "Apply heat/humidity sustainable power penalty above 24°C heat index in climb_vam feasibility checks (default true).",
        },
        cpWatts: {
          type: "number",
          minimum: 50,
          maximum: 750,
          description: "Optional rider Critical Power in watts for climb_vam feasibility assessment (50 to 750).",
        },
        wPrimeJ: {
          type: "number",
          minimum: 5000,
          maximum: 45000,
          description: "Optional rider W' anaerobic capacity in Joules for climb_vam feasibility assessment (5000 to 45000).",
        },
        efforts: {
          type: "array",
          minItems: 2,
          maxItems: 12,
          description: "2 to 12 maximal effort observations ({ durationSec, watts }) for Critical Power and W' curve fitting (mode 'cp_wprime').",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["durationSec", "watts"],
            properties: {
              durationSec: { type: "number", minimum: 1, maximum: 14400, description: "Effort duration in seconds (1 to 14400)." },
              watts: { type: "number", minimum: 1, maximum: 2500, description: "Mean maximal power for the effort in watts (1 to 2500)." },
            },
          },
        },
        model: {
          type: "string",
          enum: ["2p", "morton3p"],
          default: "2p",
          description: "Critical Power model: 2p (2-parameter hyperbolic, default) or morton3p (Morton 3-parameter with sprint anchor; mode 'cp_wprime').",
        },
        effortSource: {
          type: "string",
          enum: ["fresh_exhaustive_tests", "single_ride_or_race"],
          default: "fresh_exhaustive_tests",
          description: "Provenance of cp_wprime effort peaks: fresh_exhaustive_tests (default) or single_ride_or_race (treated strictly as a physiological lower bound).",
        },
        knownFtpWatts: {
          type: "number",
          minimum: 50,
          maximum: 700,
          description: "Optional declared fresh FTP in watts preserved in cp_wprime recommendedPacingBaseline without downgrading from single-ride lower-bound peaks.",
        },
        knownCpWatts: {
          type: "number",
          minimum: 50,
          maximum: 750,
          description: "Optional declared fresh Critical Power in watts preserved in cp_wprime recommendedPacingBaseline without downgrading from single-ride lower-bound peaks.",
        },
        vo2maxMlKgMin: {
          type: "number",
          minimum: 20,
          maximum: 100,
          description: "Optional laboratory or estimated VO2max in mL/kg/min (20 to 100; mode 'substrate_fatmax').",
        },
        profile: {
          type: "string",
          enum: [...PROFILE_ENUM],
          default: "trained",
          description: "Endurance training status tier governing peak fat oxidation scaling (low, active, trained default, very_trained; mode 'substrate_fatmax').",
        },
        sex: {
          type: "string",
          enum: [...SEX_ENUM],
          description: "Optional biological sex parameter for substrate_fatmax stoichiometry or load_tss Banister TRIMPexp hrTSS (male, female, other).",
        },
        fedState: {
          type: "string",
          enum: ["fasted", "fed"],
          default: "fasted",
          description: "Pre-ride nutritional state (fasted default or fed; mode 'substrate_fatmax').",
        },
        movingTimeSec: {
          type: "number",
          minimum: 1,
          maximum: 86400,
          description: "Total moving ride duration in seconds (1 to 86400; mode 'load_tss').",
        },
        avgWatts: {
          type: "number",
          minimum: 0,
          maximum: 2000,
          description: "Optional average mechanical power in watts (0 to 2000; mode 'load_tss', used for kJ, variabilityIndex, and NP fallback).",
        },
        normalizedPowerWatts: {
          type: "number",
          minimum: 0,
          maximum: 2500,
          description: "Optional pre-computed 30 s rolling Normalized Power in watts (0 to 2500; mode 'load_tss', used when full wattsSamples is omitted).",
        },
        wattsSamples: {
          type: "array",
          maxItems: 50000,
          description: "Optional 1 Hz power stream in watts (up to 50,000 samples; mode 'load_tss', takes precedence over normalizedPowerWatts when >=30 samples).",
          items: { type: "number", minimum: 0, maximum: 3000 },
        },
        avgHr: {
          type: "number",
          minimum: 30,
          maximum: 230,
          description: "Optional average ride heart rate in bpm for Banister TRIMPexp hrTSS (30 to 230; mode 'load_tss').",
        },
        maxHr: {
          type: "number",
          minimum: 100,
          maximum: 230,
          description: "Optional maximum heart rate in bpm for load_tss hrTSS reserve calculation (100 to 230).",
        },
      },
      oneOf: [
        {
          additionalProperties: false,
          required: ["mode", "ftpWatts"],
          properties: {
            mode: { const: "zones" },
            ftpWatts: { type: "number", minimum: 50, maximum: 700, description: "Functional Threshold Power in watts." },
            hrMax: { type: "number", minimum: 100, maximum: 230, description: "Optional maximum heart rate in bpm." },
            hrRest: { type: "number", minimum: 25, maximum: 120, description: "Optional resting heart rate in bpm." },
            lthr: { type: "number", minimum: 80, maximum: 220, description: "Optional lactate threshold heart rate in bpm." },
            age: { type: "integer", minimum: 10, maximum: 100, description: "Optional age in years for Tanaka HRmax estimate." },
          },
        },
        {
          additionalProperties: false,
          required: ["mode", "lengthKm", "gainM", "weightKg"],
          properties: {
            mode: { const: "climb_vam" },
            lengthKm: { type: "number", minimum: 0.1, maximum: 100, description: "Climb length in kilometers." },
            gainM: { type: "number", minimum: 10, maximum: 4500, description: "Elevation gain in meters." },
            timeMinutes: { type: "number", minimum: 1, maximum: 600, description: "Target climb duration in minutes to solve exact required pedal power (W) and altitude/heat CP/W' feasibility (provide exactly one of timeMinutes or powerWatts)." },
            powerWatts: { type: "number", minimum: 20, maximum: 2500, description: "Constant pedal power in watts to solve climb duration (provide exactly one of timeMinutes or powerWatts)." },
            weightKg: { type: "number", minimum: 35, maximum: 160, description: "Rider body mass in kilograms." },
            bikeProfile: { type: "string", enum: Object.keys(BIKE_PROFILES), default: "standard_road_hoods", description: BIKE_PROFILE_DESCRIPTION },
            roadSurface: { type: "string", enum: Object.keys(ROAD_SURFACE_CRR), default: "standard_road_tarmac", description: "Optional road surface rolling-resistance preset." },
            bikeMassKg: { type: "number", minimum: PHYSICS_BOUNDS.bikeMassKg.min, maximum: PHYSICS_BOUNDS.bikeMassKg.max, description: "Optional bike mass in kilograms (replaces bikeProfile mass preset when supplied)." },
            gearMassKg: { type: "number", minimum: PHYSICS_BOUNDS.gearMassKg.min, maximum: PHYSICS_BOUNDS.gearMassKg.max, default: 1.5, description: "Kit, helmet, shoes, and spares mass in kilograms (default 1.5; independent of waterMassKg)." },
            waterMassKg: { type: "number", minimum: PHYSICS_BOUNDS.waterMassKg.min, maximum: PHYSICS_BOUNDS.waterMassKg.max, default: 1.2, description: "Hydration/bidon mass in kilograms (default 1.2 kg independently of gearMassKg; pass 0 if already included in gearMassKg)." },
            cdaM2: { type: "number", minimum: PHYSICS_BOUNDS.cdaM2.min, maximum: PHYSICS_BOUNDS.cdaM2.max, description: "Optional aerodynamic drag area (CdA) in m² (replaces bikeProfile CdA preset when supplied)." },
            crr: { type: "number", minimum: PHYSICS_BOUNDS.crr.min, maximum: PHYSICS_BOUNDS.crr.max, description: "Optional rolling resistance coefficient (replaces roadSurface preset when supplied)." },
            tempC: { type: "number", minimum: PHYSICS_BOUNDS.tempC.min, maximum: PHYSICS_BOUNDS.tempC.max, default: 18, description: "Ambient air temperature at ride altitude in Celsius." },
            altitudeM: { type: "number", minimum: PHYSICS_BOUNDS.altitudeM.min, maximum: PHYSICS_BOUNDS.altitudeM.max, description: "Optional explicit representative altitude in meters." },
            startElevationM: { type: "number", minimum: 0, maximum: 4500, description: "Optional climb starting elevation in meters." },
            humidityPct: { type: "number", minimum: PHYSICS_BOUNDS.humidityPct.min, maximum: PHYSICS_BOUNDS.humidityPct.max, default: 50, description: "Relative humidity percentage." },
            windMs: { type: "number", minimum: PHYSICS_BOUNDS.windMs.min, maximum: PHYSICS_BOUNDS.windMs.max, default: 0, description: "Headwind (+) or tailwind (-) in m/s." },
            draftFactor: { type: "number", minimum: PHYSICS_BOUNDS.draftFactor.min, maximum: PHYSICS_BOUNDS.draftFactor.max, default: DRAFT_FACTOR.solo, description: "Aerodynamic drafting multiplier." },
            drivetrainEff: { type: "number", minimum: PHYSICS_BOUNDS.drivetrainEff.min, maximum: PHYSICS_BOUNDS.drivetrainEff.max, default: 0.97, description: "Drivetrain mechanical efficiency." },
            applyAltitudePhysiology: { type: "boolean", default: true, description: "Apply altitude aerobic power decrement above 300 m in feasibility checks (default true)." },
            acclimatized: {
              type: "boolean",
              default: false,
              description:
                "Whether the rider is altitude-acclimatized (2-3+ weeks at altitude: ~4.0%/1,000 m power loss above 300 m with 0.65 floor vs ~6.3%/1,000 m non-acclimatized, default false).",
            },
            applyHeatPenalty: { type: "boolean", default: true, description: "Apply heat/humidity sustainable power penalty above 24°C heat index in feasibility checks (default true)." },
            ftpWatts: { type: "number", minimum: 50, maximum: 700, description: "Optional rider FTP in watts to include CP/W' feasibility assessment." },
            cpWatts: { type: "number", minimum: 50, maximum: 750, description: "Optional rider Critical Power in watts for feasibility assessment." },
            wPrimeJ: { type: "number", minimum: 5000, maximum: 45000, description: "Optional rider W' capacity in Joules for feasibility assessment." },
          },
        },
        {
          additionalProperties: false,
          required: ["mode", "efforts"],
          properties: {
            mode: { const: "cp_wprime" },
            efforts: {
              type: "array",
              minItems: 2,
              maxItems: 12,
              description: "2 to 12 fresh maximal exhaustive time-trial efforts ({ durationSec, watts }); 2p hyperbolic validity is typically 2-20 min (including 60-min mass-start race intervals biases CP downward and inflates W').",
              items: {
                type: "object",
                additionalProperties: false,
                required: ["durationSec", "watts"],
                properties: {
                  durationSec: { type: "number", minimum: 1, maximum: 14400, description: "Effort duration in seconds (1 to 14400)." },
                  watts: { type: "number", minimum: 1, maximum: 2500, description: "Mean maximal power for the effort in watts (1 to 2500)." },
                },
              },
            },
            model: {
              type: "string",
              enum: ["2p", "morton3p"],
              default: "2p",
              description: "Critical Power curve model: 2p (2-parameter hyperbolic for efforts >= 120 s, default) or morton3p (Morton 3-parameter including short sprints).",
            },
            weightKg: {
              type: "number",
              minimum: 35,
              maximum: 160,
              description: "Optional rider body mass in kilograms to compute W/kg metrics.",
            },
            effortSource: {
              type: "string",
              enum: ["fresh_exhaustive_tests", "single_ride_or_race"],
              default: "fresh_exhaustive_tests",
              description:
                "Provenance of submitted effort peaks: fresh_exhaustive_tests (default, dedicated maximal time-trial tests) or single_ride_or_race (peak windows extracted from a single ride or mass-start race, treated strictly as a physiological lower bound).",
            },
            knownFtpWatts: {
              type: "number",
              minimum: 50,
              maximum: 700,
              description:
                "Optional rider declared or multi-test fresh FTP in watts; used to build recommendedPacingBaseline without downgrading a higher baseline from single-ride lower-bound peaks.",
            },
            knownCpWatts: {
              type: "number",
              minimum: 50,
              maximum: 750,
              description:
                "Optional rider declared or multi-test fresh Critical Power in watts; used to build recommendedPacingBaseline without downgrading a higher baseline from single-ride lower-bound peaks.",
            },
          },
        },
        {
          additionalProperties: false,
          required: ["mode", "weightKg"],
          properties: {
            mode: { const: "substrate_fatmax" },
            weightKg: { type: "number", minimum: 35, maximum: 160, description: "Rider body mass in kilograms (35 to 160)." },
            ftpWatts: { type: "number", minimum: 50, maximum: 700, description: "Optional Functional Threshold Power in watts used to estimate VO2max when vo2maxMlKgMin is omitted." },
            vo2maxMlKgMin: { type: "number", minimum: 20, maximum: 100, description: "Optional laboratory or estimated VO2max in mL/kg/min (20 to 100)." },
            hrMax: { type: "number", minimum: 100, maximum: 230, description: "Optional maximum heart rate in bpm (100 to 230)." },
            hrRest: { type: "number", minimum: 25, maximum: 120, description: "Optional resting heart rate in bpm (25 to 120)." },
            profile: { type: "string", enum: [...PROFILE_ENUM], default: "trained", description: "Endurance training status tier governing peak fat oxidation scaling (low, active, trained default, very_trained)." },
            sex: { type: "string", enum: [...SEX_ENUM], description: "Optional biological sex adjustment for stoichiometric fat oxidation scaling (male, female, other)." },
            fedState: { type: "string", enum: ["fasted", "fed"], default: "fasted", description: "Pre-ride nutritional state (fasted default, or fed which shifts peak fat oxidation downward)." },
          },
        },
        {
          additionalProperties: false,
          required: ["mode", "movingTimeSec", "ftpWatts"],
          properties: {
            mode: { const: "load_tss" },
            movingTimeSec: { type: "number", minimum: 1, maximum: 86400, description: "Total moving ride duration in seconds (1 to 86400)." },
            ftpWatts: { type: "number", minimum: 50, maximum: 700, description: "Functional Threshold Power in watts (50 to 700)." },
            avgWatts: {
              type: "number",
              minimum: 0,
              maximum: 2000,
              description: "Optional average mechanical power in watts (used for kJ, variabilityIndex, and as NP fallback when neither wattsSamples nor normalizedPowerWatts is provided).",
            },
            normalizedPowerWatts: {
              type: "number",
              minimum: 0,
              maximum: 2500,
              description:
                "Optional pre-computed 30 s rolling Normalized Power in watts (0 to 2500, e.g. computed locally from a .fit/.tcx 1 Hz power stream or activity summary when passing full wattsSamples is impractical; wattsSamples takes precedence when >=30 samples are supplied).",
            },
            wattsSamples: {
              type: "array",
              maxItems: 50000,
              description: "Optional 1 Hz power stream in watts (up to 50,000 samples) for canonical 30 s rolling Normalized Power and TSS.",
              items: { type: "number", minimum: 0, maximum: 3000 },
            },
            avgHr: { type: "number", minimum: 30, maximum: 230, description: "Optional average ride heart rate in bpm for Banister TRIMPexp hrTSS calculation." },
            maxHr: { type: "number", minimum: 100, maximum: 230, description: "Optional maximum heart rate in bpm for hrTSS reserve calculation." },
            hrRest: { type: "number", minimum: 25, maximum: 120, description: "Optional resting heart rate in bpm for hrTSS reserve calculation." },
            lthr: { type: "number", minimum: 80, maximum: 220, description: "Optional lactate threshold heart rate in bpm for hrTSS calibration." },
            sex: { type: "string", enum: [...SEX_ENUM], description: "Optional biological sex parameter for Banister TRIMPexp exponential weighting (male, female, other)." },
          },
        },
        {
          additionalProperties: false,
          required: ["mode", "powerWatts", "altitudeM"],
          properties: {
            mode: { const: "altitude_adjustment" },
            powerWatts: { type: "number", minimum: 1, maximum: 1000, description: "Sea-level aerobic power (FTP or CP) in watts (1 to 1000)." },
            altitudeM: { type: "number", minimum: 0, maximum: 4500, description: "Target ride altitude in meters above sea level (0 to 4500)." },
            acclimatized: { type: "boolean", default: false, description: "Whether the rider has completed 2-3+ weeks of altitude acclimatization (default false)." },
          },
        },
      ],
    },
    outputSchema: {
      $schema: SCHEMA_DRAFT,
      type: "object",
      additionalProperties: false,
      required: ["mode", "result", "assumptionsUsed", "defaultsApplied", "caveats", "safetyDisclaimer", "sourceUrl"],
      properties: {
        mode: {
          type: "string",
          enum: ["zones", "climb_vam", "cp_wprime", "substrate_fatmax", "load_tss", "altitude_adjustment"],
          description: "Executed physiology calculator mode.",
        },
        result: {
          type: "object",
          description:
            "Mode-specific calculator output. For mode 'climb_vam', includes altitudeFactor and heatFactor (0..1) alongside airDensityKgM3, modeledPowerW, vamMPerH, and optional feasibility. For mode 'cp_wprime', includes effortSource, isLowerBoundOnly, estimatedFtpWatts, doNotApplyAdditional095Discount, lowerBoundGuidance, optional canonical2To30MinFit (when >30 min efforts are present alongside >=2 efforts in 2-30 min), and recommendedPacingBaseline (always present, preserving physiological CP >= FTP). For mode 'load_tss', includes normalizedPowerW, variabilityIndex, intensityFactor, tss, kilojoules, and optional hrTss.",
        },
        assumptionsUsed: {
          type: "array",
          items: { type: "string" },
          description: "Explicit physiological and mechanical modeling assumptions applied in this mode.",
        },
        defaultsApplied: {
          type: "array",
          items: { type: "string" },
          description: "Default parameter values substituted for omitted optional inputs.",
        },
        caveats: {
          type: "array",
          items: { type: "string" },
          description: "Domain-specific validity warnings, model boundary notes, and interpretation caveats.",
        },
        safetyDisclaimer: SAFETY_DISCLAIMER_SCHEMA,
        sourceUrl: {
          type: "string",
          format: "uri",
          minLength: 1,
          description: "Canonical Vivaldi Cycling web reference URL for cycling physiology calculators.",
        },
      },
    },
    annotations: READ_ONLY_ANNOTATIONS("Calculate Cycling Physiology & Power Metrics"),
  },
  {
    name: "generate_training_plan",
    title: "Generate Periodized Cycling Training Plan",
    description:
      "Stateless read-only periodized cycling training-plan generator (zero user data stored, no account linkage) building deterministic 1-to-12-week schedules with Coggan-normalized watt intervals, daily Banister/Coggan PMC simulation (CTL, ATL, TSB), readiness and acute-fatigue adaptations, weekday session caps, >=48 h cross-week HIT spacing, EAH-safe fueling hints, and a 10-invariant validation audit.\n- Inputs & semantics: Pass athlete ({ ftpWatts, weightKg, optional cpWatts, currentCtl, currentAtl, riderProfile, readinessState }), goal ({ mesocycleType, numWeeks 1-12, mode 'hours' | 'tss', XOR weeklyHours or weeklyTss, optional targetRaceDayIndex }), and schedule ({ availableDays[7] with >=2 true, optional trainingDaysPerWeek, preferredLongDay, maxSessionMinutesByDay[7] }). Supply weeklyHours only when goal.mode='hours' and weeklyTss only when goal.mode='tss'; trainingDaysPerWeek must not exceed available true days; starting TSB (currentCtl - currentAtl) < -25 or non-normal readinessState triggers automatic deload or transition blocks. Chain sequential calls for macrocycles longer than 12 weeks.\n- Behavior & limits: Zero external fetches; rate-limited to 60 req/min per IP; every week returns 7 daily entries (workouts plus explicit rest days) bounded by maxSessionMinutesByDay; rejects invalid or conflicting parameters with JSON-RPC -32602.\n- Use when / not when: Use when generating a structured multi-day or 1-to-12-week cycling workout schedule. Do not use for single-ride climb pacing (use optimize_climb_pacing), GPX or elevation-track route analysis (use analyze_route_gpx), standalone ride nutrition and hydration timelines (use calculate_fueling_plan), or standalone FTP zone tables and post-ride TSS calculations (use calculate_cycling_physiology).",
    inputSchema: {
      $schema: SCHEMA_DRAFT,
      type: "object",
      additionalProperties: false,
      required: ["athlete", "goal", "schedule"],
      properties: {
        athlete: {
          type: "object",
          additionalProperties: false,
          required: ["ftpWatts", "weightKg"],
          description:
            "Rider baseline and current load state ({ ftpWatts, weightKg, optional cpWatts, currentCtl, currentAtl, riderProfile, readinessState }); TSB (currentCtl - currentAtl) < -25 or non-normal readinessState triggers automatic deload or transition adaptation.",
          properties: {
            ftpWatts: { type: "number", minimum: 50, maximum: 700, description: "Functional Threshold Power in watts." },
            weightKg: { type: "number", minimum: 35, maximum: 160, description: "Rider body mass in kilograms." },
            cpWatts: { type: "number", minimum: 50, maximum: 750, description: "Optional Critical Power in watts." },
            currentCtl: { type: "number", minimum: 0, maximum: 220, description: "Optional current Chronic Training Load (42-day daily TSS average)." },
            currentAtl: { type: "number", minimum: 0, maximum: 300, description: "Optional current Acute Training Load (7-day daily TSS average)." },
            riderProfile: {
              type: "string",
              enum: [...RIDER_PROFILES],
              default: "all_rounder",
              description: "Rider phenotype influencing zone emphasis.",
            },
            readinessState: {
              type: "string",
              enum: [...READINESS_STATES],
              default: "normal",
              description: "Current training readiness state (triggers automatic deload or transition blocks when not normal).",
            },
          },
        },
        goal: {
          type: "object",
          additionalProperties: false,
          required: ["mesocycleType", "numWeeks", "mode"],
          description:
            "Mesocycle target ({ mesocycleType, numWeeks 1..12, mode 'hours' | 'tss', XOR weeklyHours or weeklyTss, optional targetRaceDayIndex 0=Mon..6=Sun }); supply weeklyHours only when mode='hours' and weeklyTss only when mode='tss'.",
          properties: {
            mesocycleType: {
              type: "string",
              enum: [...MESOCYCLE_TYPES],
              description: "Target training block or multi-phase macrocycle type.",
            },
            numWeeks: {
              type: "integer",
              minimum: 1,
              maximum: 12,
              description: "Number of plan weeks (1 to 12).",
            },
            mode: {
              type: "string",
              enum: ["hours", "tss"],
              description: "Whether weekly volume is targeted by hours or TSS.",
            },
            weeklyHours: {
              type: "number",
              minimum: 2,
              maximum: 35,
              description: "Target weekly training hours (required and only allowed when mode is 'hours').",
            },
            weeklyTss: {
              type: "number",
              minimum: 80,
              maximum: 1800,
              description: "Target weekly TSS (required and only allowed when mode is 'tss').",
            },
            targetRaceDayIndex: {
              type: "integer",
              minimum: 0,
              maximum: 6,
              description: "Optional event day index (0=Monday..6=Sunday) used to place pre-race openers in a final taper week.",
            },
          },
        },
        schedule: {
          type: "object",
          additionalProperties: false,
          required: ["availableDays"],
          description:
            "Weekly availability and session-cap constraints ({ availableDays[7] Mon..Sun with >=2 true, optional trainingDaysPerWeek <= available true count, preferredLongDay, maxSessionMinutesByDay[7] }); weekday caps strictly bound generated workout durations.",
          properties: {
            availableDays: {
              type: "array",
              minItems: 7,
              maxItems: 7,
              items: { type: "boolean" },
              description: "7 booleans [Mon..Sun] indicating days the rider can train (at least 2 true).",
            },
            trainingDaysPerWeek: {
              type: "integer",
              minimum: 2,
              maximum: 7,
              description: "Optional maximum number of active training days per week (must be <= count of availableDays).",
            },
            preferredLongDay: {
              type: "string",
              enum: ["saturday", "sunday"],
              default: "sunday",
              description: "Preferred weekend day for the key long endurance ride.",
            },
            maxSessionMinutesByDay: {
              type: "array",
              minItems: 7,
              maxItems: 7,
              items: {
                anyOf: [
                  { type: "number", minimum: 30, maximum: 420 },
                  { type: "null" },
                ],
              },
              description: "Optional 7-entry array [Mon..Sun] of maximum session duration in minutes (null means uncapped).",
            },
          },
        },
      },
    },
    outputSchema: {
      $schema: SCHEMA_DRAFT,
      type: "object",
      additionalProperties: false,
      required: [
        "summary",
        "weeks",
        "adjustmentsApplied",
        "validation",
        "assumptionsUsed",
        "defaultsApplied",
        "safetyDisclaimer",
        "sourceUrl",
      ],
      properties: {
        summary: {
          type: "object",
          additionalProperties: false,
          description: "High-level mesocycle summary covering athlete tier, requested vs adjusted weekly volume/TSS, total planned load, and starting-to-ending Banister PMC metrics (CTL, ATL, TSB).",
          required: [
            "athleteLevel",
            "wkg",
            "ftpWatts",
            "effectiveMesocycle",
            "numWeeks",
            "mode",
            "requestedWeeklyHours",
            "requestedWeeklyTss",
            "adjustedWeeklyTss",
            "adjustedWeeklyHours",
            "totalPlannedTss",
            "totalPlannedHours",
            "startingCtl",
            "startingAtl",
            "startingTsb",
            "endingCtl",
            "endingAtl",
            "endingTsb",
            "readinessState",
          ],
          properties: {
            athleteLevel: { type: "string" },
            wkg: { type: "number" },
            ftpWatts: { type: "number" },
            effectiveMesocycle: { type: "string", enum: [...MESOCYCLE_TYPES, "transition"] },
            numWeeks: { type: "integer", minimum: 1, maximum: 12 },
            mode: { type: "string", enum: ["hours", "tss"] },
            requestedWeeklyHours: { anyOf: [{ type: "number" }, { type: "null" }] },
            requestedWeeklyTss: { anyOf: [{ type: "number" }, { type: "null" }] },
            adjustedWeeklyTss: { type: "number", minimum: 0 },
            adjustedWeeklyHours: { anyOf: [{ type: "number" }, { type: "null" }] },
            totalPlannedTss: { type: "number", minimum: 0 },
            totalPlannedHours: { type: "number", minimum: 0 },
            startingCtl: { type: "number" },
            startingAtl: { type: "number" },
            startingTsb: { type: "number" },
            endingCtl: { type: "number" },
            endingAtl: { type: "number" },
            endingTsb: { type: "number" },
            readinessState: { type: "string", enum: [...READINESS_STATES] },
          },
        },
        weeks: {
          type: "array",
          description: "Ordered weekly schedule blocks (1 to 12 weeks), each containing 7 daily sessions (workouts plus rest days), zone distribution, and end-of-week PMC projection.",
          items: {
            type: "object",
            additionalProperties: false,
            required: [
              "weekNumber",
              "phase",
              "blockType",
              "isRecoveryWeek",
              "targetTss",
              "actualTss",
              "targetMinutes",
              "actualMinutes",
              "trainingDaysCount",
              "restDaysCount",
              "zoneDistributionPct",
              "projectedPmcEnd",
              "sessions",
              "notes",
            ],
            properties: {
              weekNumber: { type: "integer", minimum: 1 },
              phase: { type: "string" },
              blockType: { type: "string" },
              isRecoveryWeek: { type: "boolean" },
              targetTss: { type: "number", minimum: 0 },
              actualTss: { type: "number", minimum: 0 },
              targetMinutes: { anyOf: [{ type: "number" }, { type: "null" }] },
              actualMinutes: { type: "number", minimum: 0 },
              trainingDaysCount: { type: "integer", minimum: 0, maximum: 7 },
              restDaysCount: { type: "integer", minimum: 0, maximum: 7 },
              zoneDistributionPct: {
                type: "object",
                additionalProperties: false,
                required: ["lowPct", "moderatePct", "highPct"],
                properties: {
                  lowPct: { type: "number", minimum: 0, maximum: 100 },
                  moderatePct: { type: "number", minimum: 0, maximum: 100 },
                  highPct: { type: "number", minimum: 0, maximum: 100 },
                },
              },
              projectedPmcEnd: {
                type: "object",
                additionalProperties: false,
                required: ["ctl", "atl", "tsb", "ctlRampFromPrevWeek"],
                properties: {
                  ctl: { type: "number" },
                  atl: { type: "number" },
                  tsb: { type: "number" },
                  ctlRampFromPrevWeek: { type: "number" },
                },
              },
              sessions: {
                type: "array",
                minItems: 7,
                maxItems: 7,
                items: {
                  type: "object",
                  additionalProperties: false,
                  required: [
                    "dayIndex",
                    "dayName",
                    "workoutId",
                    "name",
                    "zone",
                    "intensity",
                    "durationMin",
                    "intensityFactor",
                    "tss",
                    "intervals",
                    "fuelingHint",
                    "rationale",
                  ],
                  properties: {
                    dayIndex: { type: "integer", minimum: 0, maximum: 6 },
                    dayName: { type: "string" },
                    workoutId: { type: "string" },
                    name: { type: "string" },
                    zone: { type: "string" },
                    intensity: { type: "string", enum: ["rest", "easy", "moderate", "hard", "very_hard"] },
                    durationMin: { type: "number", minimum: 0 },
                    intensityFactor: { type: "number", minimum: 0 },
                    tss: { type: "number", minimum: 0 },
                    intervals: {
                      type: "array",
                      items: {
                        type: "object",
                        additionalProperties: false,
                        required: [
                          "phase",
                          "durationMin",
                          "pctFtpLow",
                          "pctFtpHigh",
                          "wattsLow",
                          "wattsHigh",
                          "description",
                        ],
                        properties: {
                          phase: { type: "string", enum: ["warmup", "work", "recovery", "cooldown"] },
                          durationMin: { type: "number", minimum: 0 },
                          pctFtpLow: { type: "number", minimum: 0 },
                          pctFtpHigh: { type: "number", minimum: 0 },
                          wattsLow: { type: "number", minimum: 0 },
                          wattsHigh: { type: "number", minimum: 0 },
                          repeats: { type: "integer", minimum: 1 },
                          recoveryMin: { type: "number", minimum: 0 },
                          recoveryPctFtp: { type: "number", minimum: 0 },
                          cadenceRpm: { type: "string" },
                          description: { type: "string" },
                        },
                      },
                    },
                    fuelingHint: { type: "string" },
                    rationale: { type: "string" },
                  },
                },
              },
              notes: { type: "string" },
            },
          },
        },
        adjustmentsApplied: {
          type: "array",
          items: { type: "string" },
          description: "Transparent safety, readiness, fatigue-deload, or weekday-cap adaptations applied while generating the plan.",
        },
        validation: {
          type: "object",
          additionalProperties: false,
          required: ["valid", "checksPassed", "warnings"],
          description: "10-invariant structural and physiological plan validation audit (pass flag, checks passed, and non-blocking warnings).",
          properties: {
            valid: { type: "boolean" },
            checksPassed: { type: "array", items: { type: "string" } },
            warnings: { type: "array", items: { type: "string" } },
          },
        },
        assumptionsUsed: {
          type: "array",
          items: { type: "string" },
          description: "Explicit periodization, Coggan TSS, and Banister PMC modeling assumptions applied.",
        },
        defaultsApplied: {
          type: "array",
          items: { type: "string" },
          description: "Default parameter values substituted for omitted optional inputs.",
        },
        safetyDisclaimer: SAFETY_DISCLAIMER_SCHEMA,
        sourceUrl: {
          type: "string",
          format: "uri",
          minLength: 1,
          description: "Canonical Vivaldi Cycling web reference URL for the training plan engine.",
        },
      },
    },
    annotations: READ_ONLY_ANNOTATIONS("Generate Periodized Cycling Training Plan"),
  },
];

export const TOOL_NAMES = new Set(TOOL_DEFINITIONS.map((t) => t.name));

export type McpSurface = "physics" | "training";

const PHYSICS_TOOL_NAMES = new Set([
  "optimize_climb_pacing",
  "analyze_route_gpx",
  "calculate_fueling_plan",
  "calculate_cycling_physiology",
  "generate_training_plan",
]);
const TRAINING_TOOL_NAMES = new Set(["generate_training_plan"]);

export function getToolsForSurface(surface: McpSurface = "physics"): readonly McpToolDefinition[] {
  if (surface === "training") {
    return TOOL_DEFINITIONS.filter((t) => TRAINING_TOOL_NAMES.has(t.name));
  }
  return TOOL_DEFINITIONS.filter((t) => PHYSICS_TOOL_NAMES.has(t.name));
}

export function isToolAllowedOnSurface(name: string, surface: McpSurface = "physics"): boolean {
  if (surface === "training") return TRAINING_TOOL_NAMES.has(name);
  return PHYSICS_TOOL_NAMES.has(name);
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function asFiniteNumber(v: unknown, field: string, min: number, max: number): number {
  if (typeof v !== "number" || !Number.isFinite(v)) {
    throw new InvalidParamsError(`Field '${field}' must be a finite number.`, {
      category: "invalid_params_type_or_missing",
      paramKeys: [field],
    });
  }
  if (v < min || v > max) {
    throw new InvalidParamsError(`Field '${field}' (${v}) must be between ${min} and ${max}.`, {
      category: "invalid_params_range",
      paramKeys: [field],
    });
  }
  return v;
}

function asOptionalNumber(v: unknown, field: string, min: number, max: number): number | undefined {
  if (v === undefined) return undefined;
  return asFiniteNumber(v, field, min, max);
}

function asOptionalInteger(v: unknown, field: string, min: number, max: number): number | undefined {
  if (v === undefined) return undefined;
  const num = asFiniteNumber(v, field, min, max);
  if (!Number.isInteger(num)) {
    throw new InvalidParamsError(`Field '${field}' (${num}) must be an integer between ${min} and ${max}.`, {
      category: "invalid_params_type_or_missing",
      paramKeys: [field],
    });
  }
  return num;
}

function asOptionalEnum<T extends string>(
  v: unknown,
  field: string,
  allowed: readonly T[],
): T | undefined {
  if (v === undefined) return undefined;
  if (typeof v !== "string" || !allowed.includes(v as T)) {
    throw new InvalidParamsError(
      `Invalid ${field} '${clipDiagnosticSample(String(v))}'. Expected one of: ${allowed.join(", ")}.`,
      { category: "invalid_params_type_or_missing", paramKeys: [field] },
    );
  }
  return v as T;
}

function rejectUnknownKeys(
  obj: Record<string, unknown>,
  allowedKeys: ReadonlySet<string>,
  context: string,
): void {
  const unknown = Object.keys(obj).filter((k) => !allowedKeys.has(k));
  if (unknown.length > 0) {
    const shown = unknown.slice(0, 5).map((k) => `'${clipDiagnosticSample(k)}'`).join(", ");
    const allowedList = Array.from(allowedKeys).join(", ");
    const isNestedFieldContext = /^[a-z][A-Za-z0-9]*(?:\[\d+\])?$/.test(context);
    const paramKeys = unknown.slice(0, 5).map((k) => (isNestedFieldContext ? `${context}.${k}` : k));
    throw new InvalidParamsError(
      `Unknown propert${unknown.length === 1 ? "y" : "ies"} ${shown} in ${context}. Allowed keys: ${allowedList}.`,
      { category: "invalid_params_unknown_key", paramKeys },
    );
  }
}

const ALLOWED_ATHLETE_KEYS = new Set(["ftpWatts", "weightKg", "cpWatts", "wPrimeJ"]);
const ALLOWED_ENV_KEYS = new Set(["tempC", "altitudeM", "humidityPct", "barometricPressureHpa", "windMs", "windYawDeg", "acclimatized"]);
const ALLOWED_EQUIP_KEYS = new Set(["bikeProfile", "cdaM2", "roadSurface", "crr", "bikeMassKg", "gearMassKg", "waterMassKg", "drivetrainEff"]);
const ALLOWED_OPTIMIZE_KEYS = new Set([
  "climbs",
  "name",
  "lengthKm",
  "gainM",
  "avgGradientPct",
  "startElevationM",
  "athlete",
  "intent",
  "rideContext",
  "environment",
  "equipment",
  "draftFactor",
  "applyAltitudePhysiology",
  "applyHeatPenalty",
  "totalDistanceKm",
]);
const ALLOWED_CLIMB_ITEM_KEYS = new Set(["name", "lengthKm", "gainM", "avgGradientPct", "startElevationM", "startKm", "endKm"]);
const ALLOWED_GPX_KEYS = new Set([
  "gpxXml",
  "elevationProfile",
  "athlete",
  "intent",
  "rideContext",
  "climbPreset",
  "environment",
  "equipment",
  "draftFactor",
  "applyAltitudePhysiology",
  "applyHeatPenalty",
  "choToleranceGPerH",
]);
const ALLOWED_ELEV_POINT_KEYS = new Set(["distanceKm", "elevationM"]);
const ALLOWED_FUELING_KEYS = new Set([
  "durationMinutes",
  "intensityFactor",
  "avgPowerWatts",
  "scenario",
  "weightKg",
  "choToleranceGPerH",
  "tempC",
  "humidityPct",
  "altitudeM",
  "sweatRateLPerH",
  "sweatSodiumMgPerL",
  "includeCaffeine",
  "caffeineSensitivity",
]);
const ALLOWED_PHYS_ZONES_KEYS = new Set(["mode", "ftpWatts", "hrMax", "hrRest", "lthr", "age"]);
const ALLOWED_PHYS_CLIMB_VAM_KEYS = new Set([
  "mode",
  "lengthKm",
  "gainM",
  "timeMinutes",
  "powerWatts",
  "weightKg",
  "bikeProfile",
  "roadSurface",
  "bikeMassKg",
  "gearMassKg",
  "waterMassKg",
  "cdaM2",
  "crr",
  "tempC",
  "altitudeM",
  "startElevationM",
  "humidityPct",
  "windMs",
  "draftFactor",
  "drivetrainEff",
  "applyAltitudePhysiology",
  "acclimatized",
  "applyHeatPenalty",
  "ftpWatts",
  "cpWatts",
  "wPrimeJ",
]);
const ALLOWED_PHYS_CP_KEYS = new Set(["mode", "efforts", "model", "weightKg", "effortSource", "knownFtpWatts", "knownCpWatts"]);
const ALLOWED_PHYS_EFFORT_KEYS = new Set(["durationSec", "watts"]);
const ALLOWED_PHYS_SUBSTRATE_KEYS = new Set([
  "mode",
  "weightKg",
  "ftpWatts",
  "vo2maxMlKgMin",
  "hrMax",
  "hrRest",
  "profile",
  "sex",
  "fedState",
]);
const ALLOWED_PHYS_LOAD_KEYS = new Set([
  "mode",
  "movingTimeSec",
  "ftpWatts",
  "avgWatts",
  "normalizedPowerWatts",
  "wattsSamples",
  "avgHr",
  "maxHr",
  "hrRest",
  "lthr",
  "sex",
]);
const ALLOWED_PHYS_ALT_KEYS = new Set(["mode", "powerWatts", "altitudeM", "acclimatized"]);
const ALLOWED_PLAN_TOP_KEYS = new Set(["athlete", "goal", "schedule"]);
const ALLOWED_PLAN_ATHLETE_KEYS = new Set(["ftpWatts", "weightKg", "cpWatts", "currentCtl", "currentAtl", "riderProfile", "readinessState"]);
const ALLOWED_PLAN_GOAL_KEYS = new Set(["mesocycleType", "numWeeks", "mode", "weeklyHours", "weeklyTss", "targetRaceDayIndex"]);
const ALLOWED_PLAN_SCHEDULE_KEYS = new Set(["availableDays", "trainingDaysPerWeek", "preferredLongDay", "maxSessionMinutesByDay"]);

function parseAthlete(raw: unknown): { ftpWatts: number; weightKg: number; cpWatts?: number; wPrimeJ?: number } {
  if (!isRecord(raw)) {
    throw new InvalidParamsError("Field 'athlete' must be an object with ftpWatts and weightKg.", {
      category: "invalid_params_type_or_missing",
      paramKeys: ["athlete"],
    });
  }
  rejectUnknownKeys(raw, ALLOWED_ATHLETE_KEYS, "athlete");
  return {
    ftpWatts: asFiniteNumber(raw.ftpWatts, "athlete.ftpWatts", 50, 700),
    weightKg: asFiniteNumber(raw.weightKg, "athlete.weightKg", 35, 160),
    cpWatts: asOptionalNumber(raw.cpWatts, "athlete.cpWatts", 50, 750),
    wPrimeJ: asOptionalNumber(raw.wPrimeJ, "athlete.wPrimeJ", 5000, 45000),
  };
}

function parseEnvironment(raw: unknown): EnvironmentInput | undefined {
  if (raw === undefined) return undefined;
  if (!isRecord(raw)) {
    throw new InvalidParamsError("Field 'environment' must be an object.", {
      category: "invalid_params_type_or_missing",
      paramKeys: ["environment"],
    });
  }
  rejectUnknownKeys(raw, ALLOWED_ENV_KEYS, "environment");
  return {
    tempC: asOptionalNumber(raw.tempC, "environment.tempC", PHYSICS_BOUNDS.tempC.min, PHYSICS_BOUNDS.tempC.max),
    altitudeM: asOptionalNumber(raw.altitudeM, "environment.altitudeM", PHYSICS_BOUNDS.altitudeM.min, PHYSICS_BOUNDS.altitudeM.max),
    humidityPct: asOptionalNumber(raw.humidityPct, "environment.humidityPct", PHYSICS_BOUNDS.humidityPct.min, PHYSICS_BOUNDS.humidityPct.max),
    barometricPressureHpa: asOptionalNumber(raw.barometricPressureHpa, "environment.barometricPressureHpa", PHYSICS_BOUNDS.barometricPressureHpa.min, PHYSICS_BOUNDS.barometricPressureHpa.max),
    windMs: asOptionalNumber(raw.windMs, "environment.windMs", PHYSICS_BOUNDS.windMs.min, PHYSICS_BOUNDS.windMs.max),
    windYawDeg: asOptionalNumber(raw.windYawDeg, "environment.windYawDeg", PHYSICS_BOUNDS.windYawDeg.min, PHYSICS_BOUNDS.windYawDeg.max),
    acclimatized: asOptionalBoolean(raw.acclimatized, "environment.acclimatized"),
  };
}

function parseEquipment(raw: unknown): EquipmentInput | undefined {
  if (raw === undefined) return undefined;
  if (!isRecord(raw)) {
    throw new InvalidParamsError("Field 'equipment' must be an object.", {
      category: "invalid_params_type_or_missing",
      paramKeys: ["equipment"],
    });
  }
  rejectUnknownKeys(raw, ALLOWED_EQUIP_KEYS, "equipment");
  if (
    raw.bikeProfile !== undefined &&
    (typeof raw.bikeProfile !== "string" || !Object.hasOwn(BIKE_PROFILES, raw.bikeProfile))
  ) {
    throw new InvalidParamsError(
      `Invalid equipment.bikeProfile '${clipDiagnosticSample(String(raw.bikeProfile))}'.`,
      { category: "invalid_params_type_or_missing", paramKeys: ["equipment.bikeProfile"] },
    );
  }
  if (
    raw.roadSurface !== undefined &&
    (typeof raw.roadSurface !== "string" || !Object.hasOwn(ROAD_SURFACE_CRR, raw.roadSurface))
  ) {
    throw new InvalidParamsError(
      `Invalid equipment.roadSurface '${clipDiagnosticSample(String(raw.roadSurface))}'.`,
      { category: "invalid_params_type_or_missing", paramKeys: ["equipment.roadSurface"] },
    );
  }
  return {
    bikeProfile: raw.bikeProfile as BikeProfileKey | undefined,
    cdaM2: asOptionalNumber(raw.cdaM2, "equipment.cdaM2", PHYSICS_BOUNDS.cdaM2.min, PHYSICS_BOUNDS.cdaM2.max),
    roadSurface: raw.roadSurface as RoadSurfaceKey | undefined,
    crr: asOptionalNumber(raw.crr, "equipment.crr", PHYSICS_BOUNDS.crr.min, PHYSICS_BOUNDS.crr.max),
    bikeMassKg: asOptionalNumber(raw.bikeMassKg, "equipment.bikeMassKg", PHYSICS_BOUNDS.bikeMassKg.min, PHYSICS_BOUNDS.bikeMassKg.max),
    gearMassKg: asOptionalNumber(raw.gearMassKg, "equipment.gearMassKg", PHYSICS_BOUNDS.gearMassKg.min, PHYSICS_BOUNDS.gearMassKg.max),
    waterMassKg: asOptionalNumber(raw.waterMassKg, "equipment.waterMassKg", PHYSICS_BOUNDS.waterMassKg.min, PHYSICS_BOUNDS.waterMassKg.max),
    drivetrainEff: asOptionalNumber(raw.drivetrainEff, "equipment.drivetrainEff", PHYSICS_BOUNDS.drivetrainEff.min, PHYSICS_BOUNDS.drivetrainEff.max),
  };
}

function asOptionalBoolean(v: unknown, field: string): boolean | undefined {
  if (v === undefined) return undefined;
  if (typeof v !== "boolean") {
    throw new InvalidParamsError(`Field '${field}' must be a boolean.`, {
      category: "invalid_params_type_or_missing",
      paramKeys: [field],
    });
  }
  return v;
}

function parsePhysiologyInput(args: Record<string, unknown>): PhysiologyInput {
  const mode = args.mode;
  switch (mode) {
    case "zones":
      rejectUnknownKeys(args, ALLOWED_PHYS_ZONES_KEYS, "calculate_cycling_physiology(mode='zones')");
      return {
        mode: "zones",
        ftpWatts: asFiniteNumber(args.ftpWatts, "ftpWatts", 50, 700),
        hrMax: asOptionalNumber(args.hrMax, "hrMax", 100, 230),
        hrRest: asOptionalNumber(args.hrRest, "hrRest", 25, 120),
        lthr: asOptionalNumber(args.lthr, "lthr", 80, 220),
        age: asOptionalInteger(args.age, "age", 10, 100),
      };

    case "climb_vam": {
      rejectUnknownKeys(args, ALLOWED_PHYS_CLIMB_VAM_KEYS, "calculate_cycling_physiology(mode='climb_vam')");
      const timeMinutes = asOptionalNumber(args.timeMinutes, "timeMinutes", 1, 600);
      const powerWatts = asOptionalNumber(args.powerWatts, "powerWatts", 20, 2500);
      if ((timeMinutes !== undefined) === (powerWatts !== undefined)) {
        throw new InvalidParamsError(
          "For mode 'climb_vam', provide exactly one of 'timeMinutes' (to solve required power) or 'powerWatts' (to solve climb duration).",
          { category: "invalid_params_xor", paramKeys: ["timeMinutes", "powerWatts"] },
        );
      }
      if (
        args.bikeProfile !== undefined &&
        (typeof args.bikeProfile !== "string" || !Object.hasOwn(BIKE_PROFILES, args.bikeProfile))
      ) {
        throw new InvalidParamsError(
          `Invalid bikeProfile '${clipDiagnosticSample(String(args.bikeProfile))}'.`,
          { category: "invalid_params_type_or_missing", paramKeys: ["bikeProfile"] },
        );
      }
      if (
        args.roadSurface !== undefined &&
        (typeof args.roadSurface !== "string" || !Object.hasOwn(ROAD_SURFACE_CRR, args.roadSurface))
      ) {
        throw new InvalidParamsError(
          `Invalid roadSurface '${clipDiagnosticSample(String(args.roadSurface))}'.`,
          { category: "invalid_params_type_or_missing", paramKeys: ["roadSurface"] },
        );
      }
      return {
        mode: "climb_vam",
        lengthKm: asFiniteNumber(args.lengthKm, "lengthKm", 0.1, 100),
        gainM: asFiniteNumber(args.gainM, "gainM", 10, 4500),
        weightKg: asFiniteNumber(args.weightKg, "weightKg", 35, 160),
        timeMinutes,
        powerWatts,
        bikeProfile: args.bikeProfile as BikeProfileKey | undefined,
        roadSurface: args.roadSurface as RoadSurfaceKey | undefined,
        bikeMassKg: asOptionalNumber(args.bikeMassKg, "bikeMassKg", PHYSICS_BOUNDS.bikeMassKg.min, PHYSICS_BOUNDS.bikeMassKg.max),
        gearMassKg: asOptionalNumber(args.gearMassKg, "gearMassKg", PHYSICS_BOUNDS.gearMassKg.min, PHYSICS_BOUNDS.gearMassKg.max),
        waterMassKg: asOptionalNumber(args.waterMassKg, "waterMassKg", PHYSICS_BOUNDS.waterMassKg.min, PHYSICS_BOUNDS.waterMassKg.max),
        cdaM2: asOptionalNumber(args.cdaM2, "cdaM2", PHYSICS_BOUNDS.cdaM2.min, PHYSICS_BOUNDS.cdaM2.max),
        crr: asOptionalNumber(args.crr, "crr", PHYSICS_BOUNDS.crr.min, PHYSICS_BOUNDS.crr.max),
        tempC: asOptionalNumber(args.tempC, "tempC", PHYSICS_BOUNDS.tempC.min, PHYSICS_BOUNDS.tempC.max),
        altitudeM: asOptionalNumber(args.altitudeM, "altitudeM", PHYSICS_BOUNDS.altitudeM.min, PHYSICS_BOUNDS.altitudeM.max),
        startElevationM: asOptionalNumber(args.startElevationM, "startElevationM", 0, 4500),
        humidityPct: asOptionalNumber(args.humidityPct, "humidityPct", PHYSICS_BOUNDS.humidityPct.min, PHYSICS_BOUNDS.humidityPct.max),
        windMs: asOptionalNumber(args.windMs, "windMs", PHYSICS_BOUNDS.windMs.min, PHYSICS_BOUNDS.windMs.max),
        draftFactor: asOptionalNumber(args.draftFactor, "draftFactor", PHYSICS_BOUNDS.draftFactor.min, PHYSICS_BOUNDS.draftFactor.max),
        drivetrainEff: asOptionalNumber(args.drivetrainEff, "drivetrainEff", PHYSICS_BOUNDS.drivetrainEff.min, PHYSICS_BOUNDS.drivetrainEff.max),
        applyAltitudePhysiology: asOptionalBoolean(args.applyAltitudePhysiology, "applyAltitudePhysiology"),
        acclimatized: asOptionalBoolean(args.acclimatized, "acclimatized"),
        applyHeatPenalty: asOptionalBoolean(args.applyHeatPenalty, "applyHeatPenalty"),
        ftpWatts: asOptionalNumber(args.ftpWatts, "ftpWatts", 50, 700),
        cpWatts: asOptionalNumber(args.cpWatts, "cpWatts", 50, 750),
        wPrimeJ: asOptionalNumber(args.wPrimeJ, "wPrimeJ", 5000, 45000),
      };
    }

    case "cp_wprime": {
      rejectUnknownKeys(args, ALLOWED_PHYS_CP_KEYS, "calculate_cycling_physiology(mode='cp_wprime')");
      if (!Array.isArray(args.efforts) || args.efforts.length < 2 || args.efforts.length > 12) {
        throw new InvalidParamsError("Field 'efforts' must be an array with 2 to 12 items.", {
          category: Array.isArray(args.efforts) ? "invalid_params_range" : "invalid_params_type_or_missing",
          paramKeys: ["efforts"],
        });
      }
      const efforts: Array<{ durationSec: number; watts: number }> = [];
      for (let i = 0; i < args.efforts.length; i++) {
        if (!Object.hasOwn(args.efforts, i) || !isRecord(args.efforts[i])) {
          throw new InvalidParamsError(`efforts[${i}] must be an object.`, {
            category: "invalid_params_type_or_missing",
            paramKeys: [`efforts[${i}]`],
          });
        }
        const e = args.efforts[i] as Record<string, unknown>;
        rejectUnknownKeys(e, ALLOWED_PHYS_EFFORT_KEYS, `efforts[${i}]`);
        efforts.push({
          durationSec: asFiniteNumber(e.durationSec, `efforts[${i}].durationSec`, 1, 14400),
          watts: asFiniteNumber(e.watts, `efforts[${i}].watts`, 1, 2500),
        });
      }
      return {
        mode: "cp_wprime",
        efforts,
        model: asOptionalEnum(args.model, "model", ["2p", "morton3p"]),
        weightKg: asOptionalNumber(args.weightKg, "weightKg", 35, 160),
        effortSource: asOptionalEnum(args.effortSource, "effortSource", [
          "fresh_exhaustive_tests",
          "single_ride_or_race",
        ]),
        knownFtpWatts: asOptionalNumber(args.knownFtpWatts, "knownFtpWatts", 50, 700),
        knownCpWatts: asOptionalNumber(args.knownCpWatts, "knownCpWatts", 50, 750),
      };
    }

    case "substrate_fatmax":
      rejectUnknownKeys(args, ALLOWED_PHYS_SUBSTRATE_KEYS, "calculate_cycling_physiology(mode='substrate_fatmax')");
      return {
        mode: "substrate_fatmax",
        weightKg: asFiniteNumber(args.weightKg, "weightKg", 35, 160),
        ftpWatts: asOptionalNumber(args.ftpWatts, "ftpWatts", 50, 700),
        vo2maxMlKgMin: asOptionalNumber(args.vo2maxMlKgMin, "vo2maxMlKgMin", 20, 100),
        hrMax: asOptionalNumber(args.hrMax, "hrMax", 100, 230),
        hrRest: asOptionalNumber(args.hrRest, "hrRest", 25, 120),
        profile: asOptionalEnum(args.profile, "profile", PROFILE_ENUM),
        sex: asOptionalEnum(args.sex, "sex", SEX_ENUM),
        fedState: asOptionalEnum(args.fedState, "fedState", ["fasted", "fed"]),
      };

    case "load_tss": {
      rejectUnknownKeys(args, ALLOWED_PHYS_LOAD_KEYS, "calculate_cycling_physiology(mode='load_tss')");
      let wattsSamples: number[] | undefined;
      if (args.wattsSamples !== undefined) {
        if (!Array.isArray(args.wattsSamples)) {
          throw new InvalidParamsError("Field 'wattsSamples' must be an array of numbers.", {
            category: "invalid_params_type_or_missing",
            paramKeys: ["wattsSamples"],
          });
        }
        if (args.wattsSamples.length > 50_000) {
          throw new InvalidParamsError("Field 'wattsSamples' supports at most 50,000 samples.", {
            category: "invalid_params_range",
            paramKeys: ["wattsSamples"],
          });
        }
        wattsSamples = [];
        for (let i = 0; i < args.wattsSamples.length; i++) {
          if (!Object.hasOwn(args.wattsSamples, i)) {
            throw new InvalidParamsError(`wattsSamples[${i}] must be a finite non-negative number.`, {
              category: "invalid_params_type_or_missing",
              paramKeys: ["wattsSamples"],
            });
          }
          wattsSamples.push(asFiniteNumber(args.wattsSamples[i], `wattsSamples[${i}]`, 0, 3000));
        }
      }
      return {
        mode: "load_tss",
        movingTimeSec: asFiniteNumber(args.movingTimeSec, "movingTimeSec", 1, 86400),
        ftpWatts: asFiniteNumber(args.ftpWatts, "ftpWatts", 50, 700),
        avgWatts: asOptionalNumber(args.avgWatts, "avgWatts", 0, 2000),
        normalizedPowerWatts: asOptionalNumber(args.normalizedPowerWatts, "normalizedPowerWatts", 0, 2500),
        wattsSamples,
        avgHr: asOptionalNumber(args.avgHr, "avgHr", 30, 230),
        maxHr: asOptionalNumber(args.maxHr, "maxHr", 100, 230),
        hrRest: asOptionalNumber(args.hrRest, "hrRest", 25, 120),
        lthr: asOptionalNumber(args.lthr, "lthr", 80, 220),
        sex: asOptionalEnum(args.sex, "sex", SEX_ENUM),
      };
    }

    case "altitude_adjustment":
      rejectUnknownKeys(args, ALLOWED_PHYS_ALT_KEYS, "calculate_cycling_physiology(mode='altitude_adjustment')");
      return {
        mode: "altitude_adjustment",
        powerWatts: asFiniteNumber(args.powerWatts, "powerWatts", 1, 1000),
        altitudeM: asFiniteNumber(args.altitudeM, "altitudeM", 0, 4500),
        acclimatized: asOptionalBoolean(args.acclimatized, "acclimatized"),
      };

    default:
      throw new InvalidParamsError(
        "Tool 'calculate_cycling_physiology' requires 'mode' in [zones, climb_vam, cp_wprime, substrate_fatmax, load_tss, altitude_adjustment].",
        { category: "invalid_params_type_or_missing", paramKeys: ["mode"] },
      );
  }
}

function okResult(payload: Record<string, unknown>): ToolExecutionResult {
  return {
    structuredContent: payload,
    content: [{ type: "text", text: JSON.stringify(payload) }],
    isError: false,
  };
}

function errorResult(
  message: string,
  errorCategory: ToolDomainErrorCategory = "tool_is_error_domain",
): ToolExecutionResult {
  return {
    content: [{ type: "text", text: JSON.stringify({ error: message }) }],
    isError: true,
    errorCategory,
  };
}

function parseTrainingPlanInput(args: Record<string, unknown>): TrainingPlanInput {
  rejectUnknownKeys(args, ALLOWED_PLAN_TOP_KEYS, "generate_training_plan");
  if (!isRecord(args.athlete)) {
    throw new InvalidParamsError("Field 'athlete' must be an object with ftpWatts and weightKg.", {
      category: "invalid_params_type_or_missing",
      paramKeys: ["athlete"],
    });
  }
  if (!isRecord(args.goal)) {
    throw new InvalidParamsError("Field 'goal' must be an object with mesocycleType, numWeeks, and mode.", {
      category: "invalid_params_type_or_missing",
      paramKeys: ["goal"],
    });
  }
  if (!isRecord(args.schedule)) {
    throw new InvalidParamsError("Field 'schedule' must be an object with availableDays.", {
      category: "invalid_params_type_or_missing",
      paramKeys: ["schedule"],
    });
  }

  const a = args.athlete;
  const g = args.goal;
  const s = args.schedule;
  rejectUnknownKeys(a, ALLOWED_PLAN_ATHLETE_KEYS, "athlete");
  rejectUnknownKeys(g, ALLOWED_PLAN_GOAL_KEYS, "goal");
  rejectUnknownKeys(s, ALLOWED_PLAN_SCHEDULE_KEYS, "schedule");

  const ftpWatts = asFiniteNumber(a.ftpWatts, "athlete.ftpWatts", 50, 700);
  const weightKg = asFiniteNumber(a.weightKg, "athlete.weightKg", 35, 160);
  const cpWatts = asOptionalNumber(a.cpWatts, "athlete.cpWatts", 50, 750);
  const currentCtl = asOptionalNumber(a.currentCtl, "athlete.currentCtl", 0, 220);
  const currentAtl = asOptionalNumber(a.currentAtl, "athlete.currentAtl", 0, 300);
  const riderProfile = asOptionalEnum(a.riderProfile, "athlete.riderProfile", RIDER_PROFILES) as RiderProfile | undefined;
  const readinessState = asOptionalEnum(a.readinessState, "athlete.readinessState", READINESS_STATES) as ReadinessState | undefined;

  if (typeof g.mesocycleType !== "string" || !MESOCYCLE_TYPES.includes(g.mesocycleType as MesocycleType)) {
    throw new InvalidParamsError(
      `Invalid goal.mesocycleType '${clipDiagnosticSample(String(g.mesocycleType))}'. Expected one of: ${MESOCYCLE_TYPES.join(", ")}.`,
      { category: "invalid_params_type_or_missing", paramKeys: ["goal.mesocycleType"] },
    );
  }
  const mesocycleType = g.mesocycleType as MesocycleType;
  const numWeeks = asFiniteNumber(g.numWeeks, "goal.numWeeks", 1, 12);
  if (!Number.isInteger(numWeeks)) {
    throw new InvalidParamsError("Field 'goal.numWeeks' must be an integer between 1 and 12.", {
      category: "invalid_params_type_or_missing",
      paramKeys: ["goal.numWeeks"],
    });
  }
  if (g.mode !== "hours" && g.mode !== "tss") {
    throw new InvalidParamsError("Field 'goal.mode' must be 'hours' or 'tss'.", {
      category: "invalid_params_type_or_missing",
      paramKeys: ["goal.mode"],
    });
  }
  const mode = g.mode as TrainingPlanMode;

  let weeklyHours: number | undefined;
  let weeklyTss: number | undefined;
  if (mode === "hours") {
    if (g.weeklyTss !== undefined) {
      throw new InvalidParamsError(
        "Field 'goal.weeklyTss' is only allowed when goal.mode is 'tss'. Remove 'goal.weeklyTss' or set goal.mode to 'tss'.",
        { category: "invalid_params_xor", paramKeys: ["goal.weeklyHours", "goal.weeklyTss"] },
      );
    }
    weeklyHours = asFiniteNumber(g.weeklyHours, "goal.weeklyHours", 2, 35);
  } else {
    if (g.weeklyHours !== undefined) {
      throw new InvalidParamsError(
        "Field 'goal.weeklyHours' is only allowed when goal.mode is 'hours'. Remove 'goal.weeklyHours' or set goal.mode to 'hours'.",
        { category: "invalid_params_xor", paramKeys: ["goal.weeklyHours", "goal.weeklyTss"] },
      );
    }
    weeklyTss = asFiniteNumber(g.weeklyTss, "goal.weeklyTss", 80, 1800);
  }

  const targetRaceDayIndex = asOptionalInteger(g.targetRaceDayIndex, "goal.targetRaceDayIndex", 0, 6);

  if (!Array.isArray(s.availableDays) || s.availableDays.length !== 7) {
    throw new InvalidParamsError("Field 'schedule.availableDays' must be an array of exactly 7 booleans [Mon..Sun].", {
      category: Array.isArray(s.availableDays) ? "invalid_params_range" : "invalid_params_type_or_missing",
      paramKeys: ["schedule.availableDays"],
    });
  }
  const availableDays: boolean[] = [];
  for (let i = 0; i < s.availableDays.length; i++) {
    if (!Object.hasOwn(s.availableDays, i) || typeof s.availableDays[i] !== "boolean") {
      throw new InvalidParamsError(`schedule.availableDays[${i}] must be a boolean.`, {
        category: "invalid_params_type_or_missing",
        paramKeys: ["schedule.availableDays"],
      });
    }
    availableDays.push(s.availableDays[i] as boolean);
  }
  const trueCount = availableDays.filter(Boolean).length;
  if (trueCount < 2) {
    throw new InvalidParamsError("Field 'schedule.availableDays' must have at least 2 available training days.", {
      category: "invalid_params_range",
      paramKeys: ["schedule.availableDays"],
    });
  }

  const trainingDaysPerWeek = asOptionalInteger(s.trainingDaysPerWeek, "schedule.trainingDaysPerWeek", 2, 7);
  if (trainingDaysPerWeek !== undefined && trainingDaysPerWeek > trueCount) {
    throw new InvalidParamsError(
      `schedule.trainingDaysPerWeek (${trainingDaysPerWeek}) cannot exceed availableDays count (${trueCount}).`,
      { category: "invalid_params_range", paramKeys: ["schedule.trainingDaysPerWeek"] },
    );
  }

  const preferredLongDay = asOptionalEnum(s.preferredLongDay, "schedule.preferredLongDay", ["saturday", "sunday"] as const);

  let maxSessionMinutesByDay: Array<number | null> | undefined;
  if (s.maxSessionMinutesByDay !== undefined) {
    if (!Array.isArray(s.maxSessionMinutesByDay) || s.maxSessionMinutesByDay.length !== 7) {
      throw new InvalidParamsError(
        "Field 'schedule.maxSessionMinutesByDay' must be an array of exactly 7 entries (number 30..420 or null).",
        {
          category: Array.isArray(s.maxSessionMinutesByDay) ? "invalid_params_range" : "invalid_params_type_or_missing",
          paramKeys: ["schedule.maxSessionMinutesByDay"],
        },
      );
    }
    maxSessionMinutesByDay = [];
    for (let i = 0; i < s.maxSessionMinutesByDay.length; i++) {
      if (!Object.hasOwn(s.maxSessionMinutesByDay, i)) {
        throw new InvalidParamsError(`schedule.maxSessionMinutesByDay[${i}] must be a number (30..420) or null.`, {
          category: "invalid_params_type_or_missing",
          paramKeys: ["schedule.maxSessionMinutesByDay"],
        });
      }
      const v = s.maxSessionMinutesByDay[i];
      if (v === null) maxSessionMinutesByDay.push(null);
      else maxSessionMinutesByDay.push(asFiniteNumber(v, `schedule.maxSessionMinutesByDay[${i}]`, 30, 420));
    }
  }

  return {
    athlete: {
      ftpWatts,
      weightKg,
      cpWatts,
      currentCtl,
      currentAtl,
      riderProfile,
      readinessState,
    },
    goal: {
      mesocycleType,
      numWeeks,
      mode,
      weeklyHours,
      weeklyTss,
      targetRaceDayIndex,
    },
    schedule: {
      availableDays,
      trainingDaysPerWeek,
      preferredLongDay,
      maxSessionMinutesByDay,
    },
  };
}

export function executeToolCall(name: string, rawArgs: unknown): ToolExecutionResult {
  if (!TOOL_NAMES.has(name)) {
    throw new InvalidParamsError(
      `Unknown tool '${clipDiagnosticSample(name)}'. Available tools: ${Array.from(TOOL_NAMES).join(", ")}.`,
      { category: "invalid_params_type_or_missing", paramKeys: ["name"] },
    );
  }
  const args = rawArgs === undefined ? {} : rawArgs;
  if (!isRecord(args)) {
    throw new InvalidParamsError("Tool arguments must be a JSON object.", {
      category: "invalid_params_type_or_missing",
      paramKeys: ["arguments"],
    });
  }

  try {
    switch (name) {
      case "optimize_climb_pacing": {
        rejectUnknownKeys(args, ALLOWED_OPTIMIZE_KEYS, "optimize_climb_pacing");
        const athlete = parseAthlete(args.athlete);
        const hasClimbs = args.climbs !== undefined;
        const hasFlatFields =
          args.name !== undefined ||
          args.lengthKm !== undefined ||
          args.gainM !== undefined ||
          args.avgGradientPct !== undefined ||
          args.startElevationM !== undefined;
        if (hasClimbs && hasFlatFields) {
          throw new InvalidParamsError(
            "Provide either 'climbs' array or flat single-climb fields (name, lengthKm, gainM, avgGradientPct, startElevationM), not both.",
            { category: "invalid_params_xor", paramKeys: ["climbs", "lengthKm", "gainM"] },
          );
        }
        let climbs: ClimbInput[];
        if (hasClimbs) {
          if (!Array.isArray(args.climbs) || args.climbs.length === 0) {
            throw new InvalidParamsError("Field 'climbs' must be a non-empty array with 1 to 20 climbs.", {
              category: Array.isArray(args.climbs) ? "invalid_params_range" : "invalid_params_type_or_missing",
              paramKeys: ["climbs"],
            });
          }
          if (args.climbs.length > 20) {
            throw new InvalidParamsError("Field 'climbs' supports at most 20 climbs per request.", {
              category: "invalid_params_range",
              paramKeys: ["climbs"],
            });
          }
          climbs = [];
          for (let i = 0; i < args.climbs.length; i++) {
            if (!Object.hasOwn(args.climbs, i) || !isRecord(args.climbs[i])) {
              throw new InvalidParamsError(`climbs[${i}] must be an object.`, {
                category: "invalid_params_type_or_missing",
                paramKeys: [`climbs[${i}]`],
              });
            }
            const item = args.climbs[i] as Record<string, unknown>;
            rejectUnknownKeys(item, ALLOWED_CLIMB_ITEM_KEYS, `climbs[${i}]`);
            if (item.name !== undefined && (typeof item.name !== "string" || item.name.length > 100)) {
              throw new InvalidParamsError(`climbs[${i}].name must be a string up to 100 characters.`, {
                category: typeof item.name === "string" ? "invalid_params_range" : "invalid_params_type_or_missing",
                paramKeys: [`climbs[${i}].name`],
              });
            }
            const startKm = asOptionalNumber(item.startKm, `climbs[${i}].startKm`, 0, 500);
            const endKm = asOptionalNumber(item.endKm, `climbs[${i}].endKm`, 0, 500);
            if (startKm !== undefined && endKm !== undefined && endKm < startKm) {
              throw new InvalidParamsError(`climbs[${i}].endKm (${endKm}) must be >= climbs[${i}].startKm (${startKm}).`, {
                category: "invalid_params_range",
                paramKeys: [`climbs[${i}].endKm`],
              });
            }
            climbs.push({
              name: item.name as string | undefined,
              lengthKm: asFiniteNumber(item.lengthKm, `climbs[${i}].lengthKm`, 0.1, 100),
              gainM: asFiniteNumber(item.gainM, `climbs[${i}].gainM`, 10, 4500),
              avgGradientPct: asOptionalNumber(item.avgGradientPct, `climbs[${i}].avgGradientPct`, 0.5, 30),
              startElevationM: asOptionalNumber(item.startElevationM, `climbs[${i}].startElevationM`, 0, 4500),
              startKm,
              endKm,
            });
          }
        } else if (args.lengthKm !== undefined && args.gainM !== undefined) {
          if (args.name !== undefined && (typeof args.name !== "string" || args.name.length > 100)) {
            throw new InvalidParamsError("Field 'name' must be a string up to 100 characters.", {
              category: typeof args.name === "string" ? "invalid_params_range" : "invalid_params_type_or_missing",
              paramKeys: ["name"],
            });
          }
          climbs = [
            {
              name: args.name as string | undefined,
              lengthKm: asFiniteNumber(args.lengthKm, "lengthKm", 0.1, 100),
              gainM: asFiniteNumber(args.gainM, "gainM", 10, 4500),
              avgGradientPct: asOptionalNumber(args.avgGradientPct, "avgGradientPct", 0.5, 30),
              startElevationM: asOptionalNumber(args.startElevationM, "startElevationM", 0, 4500),
            },
          ];
        } else {
          throw new InvalidParamsError(
            "Provide either non-empty 'climbs' array or flat single-climb fields 'lengthKm' and 'gainM'.",
            { category: "invalid_params_xor", paramKeys: ["climbs", "lengthKm", "gainM"] },
          );
        }

        const out = optimizeClimbPacing({
          climbs,
          athlete,
          intent: asOptionalEnum(args.intent, "intent", PACING_INTENT_ENUM) as PacingIntent | undefined,
          rideContext: asOptionalEnum(args.rideContext, "rideContext", RIDE_CONTEXTS) as RideContext | undefined,
          environment: parseEnvironment(args.environment),
          equipment: parseEquipment(args.equipment),
          draftFactor: asOptionalNumber(args.draftFactor, "draftFactor", PHYSICS_BOUNDS.draftFactor.min, PHYSICS_BOUNDS.draftFactor.max),
          applyAltitudePhysiology: asOptionalBoolean(args.applyAltitudePhysiology, "applyAltitudePhysiology"),
          applyHeatPenalty: asOptionalBoolean(args.applyHeatPenalty, "applyHeatPenalty"),
          totalDistanceKm: asOptionalNumber(args.totalDistanceKm, "totalDistanceKm", 0.1, 600),
        });
        return okResult(out as unknown as Record<string, unknown>);
      }

      case "analyze_route_gpx": {
        rejectUnknownKeys(args, ALLOWED_GPX_KEYS, "analyze_route_gpx");
        const hasGpx = args.gpxXml !== undefined;
        const hasProfile = args.elevationProfile !== undefined;
        if (hasGpx && hasProfile) {
          throw new InvalidParamsError(
            "Provide exactly one of 'gpxXml' or 'elevationProfile', not both.",
            { category: "invalid_params_xor", paramKeys: ["gpxXml", "elevationProfile"] },
          );
        }
        if (!hasGpx && !hasProfile) {
          throw new InvalidParamsError(
            "Provide either 'gpxXml' (raw GPX 1.1 XML) or 'elevationProfile' (array of { distanceKm, elevationM } points).",
            { category: "invalid_params_xor", paramKeys: ["gpxXml", "elevationProfile"] },
          );
        }
        let gpxXml: string | undefined;
        if (hasGpx) {
          if (typeof args.gpxXml !== "string" || args.gpxXml.length === 0) {
            throw new InvalidParamsError("Field 'gpxXml' must be a non-empty string.", {
              category: "invalid_params_type_or_missing",
              paramKeys: ["gpxXml"],
            });
          }
          gpxXml = args.gpxXml;
        }
        let elevationProfile: ElevationProfilePointInput[] | undefined;
        if (hasProfile) {
          if (!Array.isArray(args.elevationProfile) || args.elevationProfile.length < 2 || args.elevationProfile.length > 10000) {
            throw new InvalidParamsError("Field 'elevationProfile' must be an array with 2 to 10,000 points.", {
              category: Array.isArray(args.elevationProfile) ? "invalid_params_range" : "invalid_params_type_or_missing",
              paramKeys: ["elevationProfile"],
            });
          }
          elevationProfile = [];
          for (let i = 0; i < args.elevationProfile.length; i++) {
            if (!Object.hasOwn(args.elevationProfile, i) || !isRecord(args.elevationProfile[i])) {
              throw new InvalidParamsError(`elevationProfile[${i}] must be an object.`, {
                category: "invalid_params_type_or_missing",
                paramKeys: [`elevationProfile[${i}]`],
              });
            }
            const pt = args.elevationProfile[i] as Record<string, unknown>;
            rejectUnknownKeys(pt, ALLOWED_ELEV_POINT_KEYS, `elevationProfile[${i}]`);
            elevationProfile.push({
              distanceKm: asFiniteNumber(pt.distanceKm, `elevationProfile[${i}].distanceKm`, 0, 1000),
              elevationM: asFiniteNumber(pt.elevationM, `elevationProfile[${i}].elevationM`, -500, 9000),
            });
          }
        }
        const athlete = parseAthlete(args.athlete);
        const out = analyzeRouteGpx({
          gpxXml,
          elevationProfile,
          athlete,
          intent: asOptionalEnum(args.intent, "intent", PACING_INTENT_ENUM) as PacingIntent | undefined,
          rideContext: asOptionalEnum(args.rideContext, "rideContext", RIDE_CONTEXTS) as RideContext | undefined,
          climbPreset: asOptionalEnum(args.climbPreset, "climbPreset", ["major_climbs", "more_climbs"]) as ClimbDetectionPreset | undefined,
          environment: parseEnvironment(args.environment),
          equipment: parseEquipment(args.equipment),
          draftFactor: asOptionalNumber(args.draftFactor, "draftFactor", PHYSICS_BOUNDS.draftFactor.min, PHYSICS_BOUNDS.draftFactor.max),
          applyAltitudePhysiology: asOptionalBoolean(args.applyAltitudePhysiology, "applyAltitudePhysiology"),
          applyHeatPenalty: asOptionalBoolean(args.applyHeatPenalty, "applyHeatPenalty"),
          choToleranceGPerH: asOptionalNumber(args.choToleranceGPerH, "choToleranceGPerH", 30, 120),
        });
        return okResult(out as unknown as Record<string, unknown>);
      }

      case "calculate_fueling_plan": {
        rejectUnknownKeys(args, ALLOWED_FUELING_KEYS, "calculate_fueling_plan");
        const out = calculateFuelingPlan({
          durationMinutes: asFiniteNumber(args.durationMinutes, "durationMinutes", 15, 1440),
          intensityFactor: asOptionalNumber(args.intensityFactor, "intensityFactor", 0.4, 1.2),
          avgPowerWatts: asOptionalNumber(args.avgPowerWatts, "avgPowerWatts", 40, 1200),
          scenario: asOptionalEnum(args.scenario, "scenario", FUELING_SCENARIO_ENUM) as FuelingScenario | undefined,
          weightKg: asFiniteNumber(args.weightKg, "weightKg", 35, 160),
          choToleranceGPerH: asOptionalNumber(args.choToleranceGPerH, "choToleranceGPerH", 30, 120),
          tempC: asOptionalNumber(args.tempC, "tempC", -15, 45),
          humidityPct: asOptionalNumber(args.humidityPct, "humidityPct", 0, 100),
          altitudeM: asOptionalNumber(args.altitudeM, "altitudeM", 0, 4500),
          sweatRateLPerH: asOptionalNumber(args.sweatRateLPerH, "sweatRateLPerH", 0.25, 3.0),
          sweatSodiumMgPerL: asOptionalNumber(args.sweatSodiumMgPerL, "sweatSodiumMgPerL", 300, 2000),
          includeCaffeine: asOptionalBoolean(args.includeCaffeine, "includeCaffeine"),
          caffeineSensitivity: asOptionalEnum(args.caffeineSensitivity, "caffeineSensitivity", CAFFEINE_SENSITIVITY_ENUM) as CaffeineSensitivity | undefined,
        });
        return okResult(out as unknown as Record<string, unknown>);
      }

      case "calculate_cycling_physiology": {
        const parsed = parsePhysiologyInput(args);
        const out = calculateCyclingPhysiology(parsed);
        return okResult(out as unknown as Record<string, unknown>);
      }

      case "generate_training_plan": {
        const parsed = parseTrainingPlanInput(args);
        const out = generateTrainingPlan(parsed);
        return okResult(out as unknown as Record<string, unknown>);
      }

      default:
        throw new InvalidParamsError(`Unknown tool '${clipDiagnosticSample(name)}'.`, {
          category: "invalid_params_type_or_missing",
          paramKeys: ["name"],
        });
    }
  } catch (err) {
    if (err instanceof InvalidParamsError) throw err;
    if (err instanceof RangeError) {
      throw new InvalidParamsError(err.message, { category: "invalid_params_range" });
    }
    if (err instanceof PayloadTooLargeError) {
      return errorResult(err.message, "tool_is_error_gpx_size");
    }
    if (err instanceof GpxSecurityError) {
      return errorResult(err.message, "tool_is_error_gpx_security");
    }
    const msg = err instanceof Error ? err.message : "Tool execution failed.";
    return errorResult(msg, "tool_is_error_domain");
  }
}
