/**
 * Shared types, unified physical constants, presets, bounds, and safety disclaimers
 * for the Vivaldi Cycling Public Stateless MCP Server.
 *
 * Canonical source of truth matching PROJECT.md §2.
 * Pure TypeScript (erasable syntax only — zero enum/namespace/parameter-properties).
 */

export const SERVER_NAME = "vivaldi-cycling-mcp";
export const SERVER_DISPLAY_NAME = "Vivaldi Cycling Physics";
export const SERVER_VERSION = "1.0.0";

export const MCP_PROTOCOL_MODERN = "2026-07-28";
export const MCP_PROTOCOL_LEGACY = "2025-11-25";
export const SUPPORTED_PROTOCOL_VERSIONS: readonly string[] = [
  MCP_PROTOCOL_MODERN,
  MCP_PROTOCOL_LEGACY,
];

export const CACHE_TTL_DISCOVER_MS = 3_600_000; // 1 hour
export const CACHE_TTL_TOOLS_LIST_MS = 3_600_000; // 1 hour

// ============================================================================
// CANONICAL URLS
// ============================================================================

export const SOURCE_URLS = {
  home: "https://vivaldi-cycling.app",
  granfondo2027: "https://vivaldi-cycling.app/granfondo-2027",
  climbPacing: "https://vivaldi-cycling.app/kyrie",
  gpxAnalyzer: "https://vivaldi-cycling.app/kyrie",
  fueling: "https://vivaldi-cycling.app/calcolatori",
  physiology: "https://vivaldi-cycling.app/calcolatori",
  trainingPlan: "https://vivaldi-cycling.app",
  privacy: "https://vivaldi-cycling.app/privacy#mcp",
  terms: "https://vivaldi-cycling.app/terms#mcp",
  icon: "https://mcp.vivaldi-cycling.app/icons/icon.svg",
} as const;

// ============================================================================
// UNIFIED PHYSICAL CONSTANTS & PRESETS (PROJECT.md §2)
// ============================================================================

export const GRAVITY = 9.81; // m/s²
export const DEFAULT_DRIVETRAIN_EFF = 0.97;
export const DEFAULT_TEMP_C = 18; // Ambient air temperature AT the ride altitude (°C)
export const DEFAULT_WIND_MS = 0; // + headwind, - tailwind
export const DEFAULT_HUMIDITY_PCT = 50; // 0–100%
export const DEFAULT_ALTITUDE_M = 0;
export const DEFAULT_GEAR_MASS_KG = 1.5; // helmet, shoes, kit, computer, spares
export const DEFAULT_WATER_MASS_KG = 1.2; // two ~600 ml bidons

export const FTP_TO_CP_FACTOR = 0.95;
export const W_PRIME_DEFAULT_J = 20_000;
export const W_PRIME_DEFAULTS = {
  amateur: 12_000, // W/kg < 3.5
  trained: 20_000, // 3.5 <= W/kg < 4.5
  eliteClimber: 22_000, // 4.5 <= W/kg < 5.2
  elite: 28_000, // W/kg >= 5.2
} as const;
export const ELITE_WPRIME_CAP_WKG = 5.2;

export const TAU_COEFFICIENTS = {
  base: 546,
  exponent: -0.01,
  offset: 316,
} as const;

export const DP_MIN_WPRIME_J = 2_000;
export const CLIMB_BLOCK_LENGTH_M = 200;
export const MAX_TSS = 700;

export const DRIVETRAIN_PRESETS = {
  waxed_race: 0.98,
  clean_road: 0.97,
  wet_worn_gravel: 0.955,
} as const;

export const BIKE_PROFILES = {
  tt_aero: { cdaM2: 0.22, bikeMassKg: 8.2, label: "TT / Triathlon Aero Bike" },
  pro_aero_road: { cdaM2: 0.26, bikeMassKg: 6.8, label: "Pro Aero Road (tucked/skinsuit)" },
  race_road_drops: { cdaM2: 0.30, bikeMassKg: 7.4, label: "Race Road (drops)" },
  standard_road_hoods: { cdaM2: 0.32, bikeMassKg: 8.0, label: "Standard Road (hoods)" },
  endurance_upright: { cdaM2: 0.38, bikeMassKg: 8.8, label: "Endurance Road (upright)" },
  gravel_upright: { cdaM2: 0.42, bikeMassKg: 9.5, label: "Gravel Bike (upright)" },
} as const;

export type BikeProfileKey = keyof typeof BIKE_PROFILES;

export const ROAD_SURFACE_CRR = {
  velodrome_tt_slick: 0.0025,
  smooth_race_tarmac: 0.0030,
  standard_road_tarmac: 0.0035,
  rough_tarmac_chipseal: 0.0048,
  training_tires: 0.0052,
  cobbles_pave: 0.0070,
  fine_gravel: 0.0080,
  rough_gravel: 0.0120,
} as const;

export type RoadSurfaceKey = keyof typeof ROAD_SURFACE_CRR;

export const DRAFT_FACTOR = {
  solo: 1.00,
  two_rider: 0.75,
  small_group: 0.65,
  peloton: 0.55,
} as const;

export type DraftPresetKey = keyof typeof DRAFT_FACTOR;

export const PHYSICS_BOUNDS = {
  cdaM2: { min: 0.18, max: 0.55 },
  crr: { min: 0.002, max: 0.02 },
  windMs: { min: -20, max: 20 },
  windYawDeg: { min: -180, max: 180 },
  tempC: { min: -15, max: 45 },
  altitudeM: { min: 0, max: 4500 },
  humidityPct: { min: 0, max: 100 },
  barometricPressureHpa: { min: 550, max: 1060 },
  bikeMassKg: { min: 6.0, max: 20.0 },
  gearMassKg: { min: 0.0, max: 10.0 },
  waterMassKg: { min: 0.0, max: 6.0 },
  drivetrainEff: { min: 0.90, max: 0.99 },
  draftFactor: { min: 0.40, max: 1.00 },
} as const;

// ============================================================================
// SECURITY & GPX LIMITS
// ============================================================================

export const MAX_REQUEST_BYTES = 2_000_000; // 2 MB hard cap (GPX & HTTP body)
export const MAX_GPX_BYTES = 2_000_000;
export const MAX_GPX_RAW_POINTS = 50_000;
export const MAX_GPX_ANALYZED_POINTS = 4_000;
export const GPX_MAX_CPU_MS = 5_000;

export const CLIMB_DETECTION_PRESETS = {
  more_climbs: { minDistanceM: 300, mergeGapM: 150 },
  major_climbs: { minDistanceM: 2200, mergeGapM: 150 },
} as const;

export type ClimbDetectionPreset = keyof typeof CLIMB_DETECTION_PRESETS;

// ============================================================================
// SAFETY DISCLAIMERS (ATHLETE VOICE, EN + IT, EXPLICIT EAH WARNING)
// ============================================================================

export const SAFETY_DISCLAIMERS = {
  en: "Educational cycling estimate — not medical or clinical advice. Fluid, sodium, and carbohydrate ranges are starting guidelines, not prescriptions: drinking beyond thirst can cause dangerously low blood sodium (hyponatremia / EAH), and heat/altitude needs vary widely between individuals. Test in training, listen to thirst, adjust with a sports physician or dietitian if you have medical conditions, and stop immediately if you feel dizzy, nauseous, or unwell.",
  it: "Stima sportiva a scopo informativo — non è un parere medico o clinico. Quantità di liquidi, sodio e carboidrati sono linee guida di partenza, non prescrizioni: bere oltre la sete può causare iponatriemia (calo pericoloso del sodio nel sangue), e le esigenze a caldo o in quota variano molto tra individui. Testa tutto in allenamento, segui la sete, consulta un medico sportivo o nutrizionista in caso di patologie e fermati subito in caso di nausea, vertigini o malessere.",
} as const;

export const PRIVACY_NOTE =
  "Processed transiently in memory and immediately discarded. Zero GPX data, coordinates, weights, power values, or personal identifiers are stored. Do not include names, emails, or home-address waypoints in submitted GPX files.";

// ============================================================================
// SHARED DOMAIN INTERFACES
// ============================================================================

export type PacingIntent = "comfort" | "tempo" | "race" | "max_effort";

export interface AthleteInput {
  ftpWatts: number;
  weightKg: number;
  cpWatts?: number;
  wPrimeJ?: number;
}

export interface EnvironmentInput {
  tempC?: number;
  altitudeM?: number;
  humidityPct?: number;
  barometricPressureHpa?: number;
  windMs?: number;
  windYawDeg?: number;
}

export interface EquipmentInput {
  bikeProfile?: BikeProfileKey;
  cdaM2?: number;
  roadSurface?: RoadSurfaceKey;
  crr?: number;
  bikeMassKg?: number;
  gearMassKg?: number;
  waterMassKg?: number;
  drivetrainEff?: number;
}

export interface ResolvedPhysics {
  tempC: number;
  altitudeM: number | null;
  humidityPct: number;
  barometricPressureHpa: number | null;
  windMs: number;
  effectiveHeadwindMs: number;
  windYawDeg: number;
  bikeProfile: BikeProfileKey;
  cdaM2: number;
  roadSurface: RoadSurfaceKey;
  crr: number;
  bikeMassKg: number;
  gearMassKg: number;
  waterMassKg: number;
  drivetrainEff: number;
  draftFactor: number;
  applyAltitudePhysiology: boolean;
  applyHeatPenalty: boolean;
  defaultsApplied: string[];
  assumptionsUsed: string[];
}

export interface ClimbInput {
  name?: string;
  lengthKm: number;
  gainM: number;
  avgGradientPct?: number;
  startElevationM?: number;
  startKm?: number;
  endKm?: number;
  category?: string;
}

export interface SensitivityHint {
  parameter: string;
  defaultUsed: string;
  alternativeTested: string;
  timeDeltaSec: number;
  timeDeltaPct: number;
  powerDeltaW: number;
  message: string;
}

export interface SafetyDisclaimerPair {
  en: string;
  it: string;
}

export interface GranfondoClimbSummary {
  index: number;
  name: string;
  lengthKm: number;
  gainM: number;
  avgGradientPct: number;
  startElevationM?: number;
  maxGradientPct?: number;
  category?: string;
}

export interface GranfondoCatalogEvent {
  id: string;
  title: string;
  url: string;
  date: string | null;
  country: string;
  region?: string;
  city?: string;
  circuit: string;
  isQualifier: boolean;
  championship: string | null;
  status: string;
  distancesKm?: number[];
  elevationGainM?: number;
  organiserUrl?: string;
  enduUrl?: string;
  sourceUrl?: string;
  guideUrl?: string;
  climbs?: GranfondoClimbSummary[];
  climbEditionNote?: string;
  attribution: string;
}

export interface GranfondoCatalogData {
  schemaVersion: string;
  season: number;
  generatedBy: string;
  counts: {
    it: number;
    intlNonExcluded: number;
    total: number;
    excludedThirdPartyCircuit: number;
    withBridgedClimbs: number;
    quarantinedGpxCount: number;
    totalRepoGpxScanned: number;
    excludedSnapshotRoutes: number;
    excludedSnapshotsWithQuarantinedGpx: number;
  };
  excludedNotice: string;
  sourceCatalogUrl: string;
  events: GranfondoCatalogEvent[];
}
