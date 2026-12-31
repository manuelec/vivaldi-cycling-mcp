// Copyright 2026 Manuele Caddeo (Vivaldi Cycling)
// SPDX-License-Identifier: Apache-2.0

/**
 * Cloudflare Workers Web-standard entrypoint for Vivaldi Cycling Public Stateless MCP Server.
 *
 * Routes:
 * - POST /mcp                             -> dual-era MCP JSON-RPC handler (defaults to physics, or env.MCP_DEFAULT_SURFACE)
 * - POST /physics/mcp                     -> evergreen cycling physics & training surface (5 tools; primary endpoint)
 * - POST /training/mcp                    -> standalone periodized training plan surface (1 tool: generate_training_plan)
 * - OPTIONS /mcp, /physics/mcp, /training/mcp -> CORS preflight (allowlisted Origins only)
 * - GET/HEAD/DELETE on MCP endpoints      -> 405 Method Not Allowed (Allow: POST, OPTIONS)
 * - GET/HEAD /health                      -> health check (s-maxage=60, Link: </llms.txt>; rel="describedby")
 * - GET/HEAD /llms.txt                    -> llmstxt.org v2.1 machine-readable index (text/plain, max-age=3600, sandbox CSP)
 * - GET/HEAD /llms-full.txt               -> single-file technical reference of all 5 tools & install commands (text/plain)
 * - GET/HEAD /icons/icon.svg              -> same-origin Vivaldi Cycling SVG icon (s-maxage=86400, sandbox CSP)
 * - GET/HEAD /icons/icon-{48,96,512}.png  -> same-origin Vivaldi Cycling PNG icons (s-maxage=86400, sandbox CSP)
 * - GET/HEAD /favicon.{ico,svg}           -> Aero V favicons (max-age=3600, s-maxage=86400, sandbox CSP)
 * - GET/HEAD /apple-touch-icon.png        -> Aero V 512px PNG icon (max-age=3600, s-maxage=86400, sandbox CSP)
 * - GET /.well-known/openai-apps-challenge-> raw text/plain token from env.OPENAI_APPS_CHALLENGE
 * - GET /.well-known/mcp-registry-auth    -> raw text/plain proof from env.MCP_REGISTRY_AUTH_PROOF
 * - GET/HEAD /                            -> minimal discovery JSON (Link: </llms.txt>; rel="describedby")
 *
 * Zero secrets, zero external SDK imports, zero node:* imports.
 */

import {
  LEGACY_COMPAT_PROTOCOL_VERSIONS,
  MAX_REQUEST_BYTES,
  MCP_PROTOCOL_MODERN,
  SERVER_DISPLAY_NAME,
  SERVER_NAME,
  SERVER_VERSION,
  SOURCE_URLS,
  SUPPORTED_PROTOCOL_VERSIONS,
} from "./types.ts";
import { decodeMcpNameHeader, handleMcpJsonRpc } from "./mcpHandler.ts";
import type { McpSurface } from "./tools.ts";
import {
  buildAnalyticsDataPoint,
  buildSecurityHeaders,
  EphemeralRateLimiter,
  extractClientIp,
  hashClientIp,
  parseAllowedOrigins,
  readBodyWithByteLimit,
  validateOrigin,
  type AnalyticsEngineDatasetLike,
  type TelemetryEra,
  type TelemetryErrorCategory,
  type TelemetrySurface,
} from "./security.ts";

export interface RateLimitBinding {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export interface WorkerEnv {
  ALLOWED_ORIGINS?: string;
  OPENAI_APPS_CHALLENGE?: string;
  MCP_REGISTRY_AUTH_PROOF?: string;
  RATE_LIMIT_SALT?: string;
  MCP_DEFAULT_SURFACE?: McpSurface;
  RL_GENERAL?: RateLimitBinding;
  RL_GPX?: RateLimitBinding;
  MCP_METRICS?: AnalyticsEngineDatasetLike;
}

export interface ExecutionContextLike {
  waitUntil?(promise: Promise<unknown>): void;
}

// Same-origin static SVG icon synced byte-for-byte with assets/icon.svg (256x256, #070C17 / #D6FF00 -> #00F5FF)
export const ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" width="256" height="256" role="img" aria-label="Vivaldi Cycling">
  <title>Vivaldi Cycling</title>
  <defs>
    <linearGradient id="vc-left" x1="34" y1="58" x2="132" y2="196" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#D6FF00"/>
      <stop offset="32%" stop-color="#C8FF4A"/>
      <stop offset="68%" stop-color="#5BFFCB"/>
      <stop offset="100%" stop-color="#00F0FF"/>
    </linearGradient>
    <linearGradient id="vc-right" x1="138" y1="184" x2="218" y2="58" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#00E5FF"/>
      <stop offset="100%" stop-color="#00F5FF"/>
    </linearGradient>
  </defs>
  <rect width="256" height="256" fill="#070C17"/>
  <path fill="url(#vc-left)" d="M30 56 H60 C77 56 88 67 96 86 L129 166 C136 183 144 194 152 200 H122 C107 200 97 190 90 172 L58 92 C52 75 43 63 30 56 Z"/>
  <path fill="url(#vc-right)" d="M226 56 H196 C179 56 168 67 160 86 L135.0 146.6 L155.2 195.7 L198 92 C204 75 213 63 226 56 Z"/>
</svg>
`;

const ICON_CSP = "default-src 'none'; sandbox";
const LLMS_LINK_HEADER = '</llms.txt>; rel="describedby"';
const MCP_VARY = "Origin, MCP-Protocol-Version, Mcp-Method";
const HEAVY_PAYLOAD_BYTES = 200_000;
const HEAVY_WATTS_SAMPLES_THRESHOLD = 5_000;
const HEAVY_OPTIMIZE_CLIMBS_THRESHOLD = 5;
const TEXT_ENCODER = new TextEncoder();
const ICON_SVG_BYTE_LENGTH = TEXT_ENCODER.encode(ICON_SVG).byteLength;

export const LLMS_TXT = `# Vivaldi Cycling MCP

> Free, open-source AI cycling coach and route engine for Claude (web, Desktop, Cowork, Mobile, Code), ChatGPT (Plugins), Grok / Grok Build (formerly Cursor) / Grok Bot, VS Code & GitHub Copilot, Google Antigravity, and Gemini CLI: climb and GPX pacing, optional client-side Open-Meteo wind/weather workflows, periodized carbs & hydration, power/HR zones, ride analysis, and weekly training plans (Apache-2.0, authless Streamable HTTP, zero data storage).

Base URL: https://mcp.vivaldi-cycling.app/

Vivaldi Cycling MCP runs deterministically on Cloudflare Workers using pure erasable TypeScript with zero external API calls, zero accounts, and zero persistence. It speaks Streamable HTTP JSON-RPC (MCP \`2026-07-28\` and \`2025-11-25\`, with backward-compatible legacy handshake acceptance for \`2025-06-18\`, \`2025-03-26\`, and \`2024-11-05\`) and exposes 5 read-only, idempotent tools backed by peer-reviewed sports science and double-blind road-telemetry calibration.

## Endpoints

- [Primary Physics & Training MCP](https://mcp.vivaldi-cycling.app/physics/mcp): Streamable HTTP JSON-RPC endpoint exposing all 5 cycling tools (authless, \`POST\` only).
- [Training-Only MCP Surface](https://mcp.vivaldi-cycling.app/training/mcp): Streamable HTTP JSON-RPC endpoint exposing only \`generate_training_plan\`.
- [Default MCP Alias](https://mcp.vivaldi-cycling.app/mcp): Alias defaulting to the 5-tool \`physics\` surface.
- [Health Check](https://mcp.vivaldi-cycling.app/health): JSON status, active server version, and supported protocol versions.
- [Full Technical Reference](https://mcp.vivaldi-cycling.app/llms-full.txt): Single-file plain-text reference of all 5 tools, input parameters, presets, and client installation commands.

## Deterministic Tools (5)

- [optimize_climb_pacing](https://github.com/manuelec/vivaldi-cycling-mcp/blob/main/schemas/optimize_climb_pacing.input.schema.json): Computes climb power targets, summit times, mechanical work (kJ), and W'-balance trajectories for single or multi-climb pacing across effort intents and riding contexts.
- [analyze_route_gpx](https://github.com/manuelec/vivaldi-cycling-mcp/blob/main/schemas/analyze_route_gpx.input.schema.json): Parses inline UTF-8 GPX 1.1 or compact \`elevationProfile\` arrays statelessly in memory for climb detection, full-route pacing, route-quality warnings, and coupled fueling estimates.
- [calculate_fueling_plan](https://github.com/manuelec/vivaldi-cycling-mcp/blob/main/schemas/calculate_fueling_plan.input.schema.json): Calculates hourly carbohydrates (g/h and glucose:fructose ratio), sweat rate, hyponatremia-safe fluid targets (<=950 mL/h and <=85% sweat loss), sodium, optional EFSA-capped caffeine, GI distress risk, and 20-30 minute schedule blocks.
- [calculate_cycling_physiology](https://github.com/manuelec/vivaldi-cycling-mcp/blob/main/schemas/calculate_cycling_physiology.input.schema.json): Six-mode cycling physiology calculator covering power/HR zones, bidirectional climb VAM and feasibility, 2P/Morton 3P CP/W' curve fitting, FatMax/substrate oxidation, canonical NP/TSS/hrTSS, and altitude power adjustment.
- [generate_training_plan](https://github.com/manuelec/vivaldi-cycling-mcp/blob/main/schemas/generate_training_plan.input.schema.json): Builds 1-to-12-week periodized cycling plans with Coggan-normalized watt intervals, daily Banister/Coggan PMC simulation (CTL/ATL/TSB), fatigue/readiness deloads, weekday caps, and 10-invariant validation.

## Client Installation

- [Human Install Hub & 1-Click Links (English)](${SOURCE_URLS.home}): Verified one-click installers for Grok Build (formerly Cursor), VS Code & GitHub Copilot, Antigravity, Claude, ChatGPT, and Gemini CLI, plus 6 ready cycling prompts and telemetry benchmarks.
- [Pagina di installazione rapida (Italiano)](${SOURCE_URLS.homeIt}): Guida rapida in italiano con installazione in 1 clic, 6 esempi pronti e benchmark.
- [GitHub Setup Guide](https://github.com/manuelec/vivaldi-cycling-mcp#connect-your-ai-client): Full CLI, deeplink, and manual \`mcp.json\` reference.
- [Official MCP Registry Manifest](https://github.com/manuelec/vivaldi-cycling-mcp/blob/main/server.json): Registry identifier \`io.github.manuelec/vivaldi-cycling-mcp\`.

## Documentation & Benchmark

- [README](https://github.com/manuelec/vivaldi-cycling-mcp/blob/main/README.md): Overview, Passo dello Stelvio worked example, installation guides, and license details.
- [Methodology & Benchmark](https://github.com/manuelec/vivaldi-cycling-mcp/blob/main/docs/METHODOLOGY_AND_BENCHMARK.md): Anonymized double-blind calibration (\`0.82%\` race, \`2.58%\` \`solo_training\`, \`4.96%\` \`54 kg\`), multi-rider direct-telemetry .fit/.tcx cohort (\`203\` climbs / \`5\` riders, \`107\` routes \`>=30 km\`), recreational guardrails, and honest model boundaries.
- [Science & References](https://github.com/manuelec/vivaldi-cycling-mcp/blob/main/docs/SCIENCE_AND_REFERENCES.md): Peer-reviewed physiology, nutrition, hydration, and periodization literature.
- [Formulas & Frameworks](https://github.com/manuelec/vivaldi-cycling-mcp/blob/main/docs/FORMULAS_AND_FRAMEWORKS.md): Exact road-grade trigonometry, humid air density, W'-balance DP, and Banister PMC math.
- [OKF v0.3 Knowledge Bundle](https://github.com/manuelec/vivaldi-cycling-mcp/blob/main/knowledge/index.md): Machine-readable cycling physics concepts and attested computation contracts.

## Privacy & Safety

- [Privacy Policy (Web)](${SOURCE_URLS.privacy}): Zero storage, transient in-memory processing, and daily rotated hashed rate-limit keys.
- Zero-PII aggregate MCP counters via Cloudflare Workers Analytics Engine on MCP routes only, 90-day retention, allowlisted parameter key names without values with unknown keys collapsed to \`other_unknown_key\`, and Workers invocation logs disabled.
- [Terms of Service (Web)](${SOURCE_URLS.terms}): Free as-is educational sports-science terms, Apache-2.0 attribution, and trademark notice.
- [Privacy Policy (Repo)](https://github.com/manuelec/vivaldi-cycling-mcp/blob/main/PRIVACY.md): Repository privacy guarantees and educational sports-science safety disclaimers.
`;

export const LLMS_FULL_TXT = `# Vivaldi Cycling MCP — Full Reference

> Complete single-file reference for the Vivaldi Cycling Public Stateless MCP Server (v${SERVER_VERSION}, Apache-2.0, zero auth, zero storage) — including optional client-side Open-Meteo weather workflows and anonymized multi-rider benchmarks (\`203\` climbs / \`107\` routes).

Base URL: https://mcp.vivaldi-cycling.app/

## Server Summary

- Server Name: \`${SERVER_NAME}\` (\`${SERVER_DISPLAY_NAME}\`)
- Version: \`${SERVER_VERSION}\`
- Supported MCP Protocols: \`${SUPPORTED_PROTOCOL_VERSIONS.join("`, `")}\`
- Legacy Handshake Compatibility (under \`2025-11-25\` wire era): \`${LEGACY_COMPAT_PROTOCOL_VERSIONS.filter((v) => v !== "2025-11-25").join("`, `")}\` (backward-compatible Streamable HTTP \`initialize\` echo and subsequent JSON-RPC handling)
- Transport: Stateless Streamable HTTP JSON-RPC (\`POST\` only; \`GET\`/\`DELETE\` return \`405\`)
- Authentication: None required
- Primary Endpoint (5 tools): \`https://mcp.vivaldi-cycling.app/physics/mcp\`
- Training-Only Endpoint (1 tool): \`https://mcp.vivaldi-cycling.app/training/mcp\`
- Default Alias (5 tools): \`https://mcp.vivaldi-cycling.app/mcp\`
- Health Endpoint: \`https://mcp.vivaldi-cycling.app/health\`
- Discovery Index: \`https://mcp.vivaldi-cycling.app/llms.txt\`
- Brand Icons (SEP-973 \`serverInfo.icons\` on \`2025-11-25\` & \`2026-07-28\`): \`/icons/icon.svg\`, \`/icons/icon-{48,96,512}.png\`, \`/favicon.ico\`, \`/favicon.svg\`, and \`/apple-touch-icon.png\`

## Deterministic Tools (5)

### 1. \`optimize_climb_pacing\`
Computes deterministic climb power targets, summit finish times, mechanical work (kJ), post-climb W' reserve trajectories, 3-sector altitude-coupled \`climbs[].pacingSplits\` (\`lower\`/\`middle\`/\`upper\` tapering power with altitude, or single \`full\` sector \`< 1.5 km\`), and \`climbs[].tierGuidance\` (\`singleClimbTtOrPr\` \`max_effort\`, \`steadyAerobicThreshold\` \`100% effectiveCpW\`, \`multiClimbGranfondo\` \`race\`) for a single climb or ordered sequence of climbs using exact sin/cos road-grade trigonometry, humid-air density at altitude, allometric body-mass CdA scaling (\`(weightKg / 70)^0.4\` clamped to \`[0.85, 1.18]\` when \`cdaM2\` is omitted), and W'-balance dynamic programming. A single call already returns all 4 climb effort tiers (\`comfort\`, \`tempo\`, \`race\`, \`max_effort\`) in \`climbs[].efforts\` and \`climbs[].raceReserve\`.
- Required: \`athlete\` (\`{ ftpWatts, weightKg, cpWatts?, wPrimeJ? }\`) plus either \`climbs[]\` or flat single-climb fields (\`lengthKm\`, \`gainM\`, \`avgGradientPct?\`, \`startElevationM?\`). Omit \`avgGradientPct\` when \`lengthKm\` and \`gainM\` are exact (values within \`±0.15 pp\` snap automatically to \`gainM / (lengthKm * 10)\`). Solves forward summit times/tiers; inverse target-time-to-required-watts and PR/KOM feasibility live in \`calculate_cycling_physiology\` (\`mode: "climb_vam"\`).
- Key options:
  - \`intent\`: \`comfort\` (aerobic endurance ~65-75% CP in \`solo_training\`; steady sportive endurance ~75-80% CP in \`group_granfondo\`/\`competitive_race\`), \`tempo\` (structured ~76-87% CP in \`solo_training\`; ~80-95% CP in events), \`race\` (default, multi-climb sustainable), \`max_effort\` (all-out DP, single dry hill-climb TT/PR/KOM). Selects the headline \`recommendedTargetW\`/\`totalTimeSec\`, non-climb transit, and \`sensitivityHints\` while \`climbs[].efforts\` always includes all 4 tiers.
  - \`rideContext\`: \`solo_training\` (default, draft \`1.00\`), \`group_granfondo\` (draft \`0.82\`), \`competitive_race\` (draft \`0.75\`). Implicit drafting tapers linearly from \`3.0%\` to \`1.00\` solo at \`>= 6.5%\`; explicit \`draftFactor\` stays unrelaxed.
  - \`environment\`: \`tempC\` (ambient at altitude, default \`18\`), \`altitudeM\`, \`humidityPct\` (\`50\`), \`barometricPressureHpa\` (QFE), \`windMs\`, \`windYawDeg\`, \`acclimatized\` (\`false\` default \`~6.3%/1,000 m\` vs \`true\` altitude-camp adaptation \`~4.0%/1,000 m\` above \`300 m\`, floor \`0.65\`).
  - \`equipment\`: \`bikeProfile\` (\`tt_aero\` flat/rolling \`<=4-5%\` with steep-climb \`>= 6%\` road-bike guardrail note, \`pro_aero_road\`, \`race_road_drops\`, \`standard_road_hoods\`, \`endurance_upright\`, \`gravel_upright\`), \`roadSurface\` (\`velodrome_tt_slick\`, \`smooth_race_tarmac\`, \`standard_road_tarmac\`, \`rough_tarmac_chipseal\`, \`training_tires\`, \`cobbles_pave\`, \`fine_gravel\`, \`rough_gravel\`), \`cdaM2\`, \`crr\`, \`bikeMassKg\`, \`gearMassKg\` (\`1.5\`), \`waterMassKg\` (\`1.2\`), \`drivetrainEff\` (\`0.97\`).
  - \`totalDistanceKm\`: optional full-route distance for non-climb transit estimate.

### 2. \`analyze_route_gpx\`
Parses either an inline UTF-8 GPX 1.1 XML string (max \`2 MB\`, max \`50,000\` points, zero entity expansion, zero external fetches) or a compact \`elevationProfile\` array (\`[{ distanceKm, elevationM }]\`) statelessly in memory. Detects climbs (\`more_climbs\` default min 0.3 km, or \`major_climbs\` min 2.2 km), runs W'-aware climb pacing with terrain- and altitude-coupled 3-sector \`climbs[].pacingSplits\` and \`climbs[].tierGuidance\`, computes calibrated 200 m segment physics (grade-binned non-climb power curves, >2 h durability drift, technical descent cornering/speed caps, 4th-power terrain NP + quadrature surge VI), flags extreme steep walls or DEM jitter in \`routeQualityWarnings\`, and returns a route-coupled \`fuelingEstimate\`. A single call already returns all 4 climb effort tiers (\`comfort\`, \`tempo\`, \`race\`, \`max_effort\`) in \`climbs[].efforts\` and \`climbs[].raceReserve\` for every detected climb, while \`intent\` governs full-route \`routeSummary\` and \`fuelingEstimate\`.
- Required: \`athlete\` + exactly one of \`gpxXml\` or \`elevationProfile\`.
- Key options: \`intent\`, \`rideContext\`, \`climbPreset\`, \`environment\`, \`equipment\`, \`draftFactor\`, \`applyAltitudePhysiology\`, \`applyHeatPenalty\`, \`choToleranceGPerH\`.

### 3. \`calculate_fueling_plan\`
Calculates hourly exogenous carbohydrate targets (\`g/h\` and \`none\` / \`1:0\` / \`2:1\` / \`1:0.8\` glucose:fructose ratio), sweat rate (\`L/h\`), EAH-safe fluid ceilings (\`min(950 mL/h, floor(0.85 * sweatRateMlPerH))\`), sodium (\`mg/h\`), optional EFSA-capped caffeine dosing (\`<=400 mg/day\`, \`<=6 mg/kg\`, split above \`200 mg\`, strictly \`0 mg / null\` when \`avoid\`), monotonic GI distress risk index (\`0-100\`), and reconciled 20-30 min \`scheduleBlocks\`.
- Required: \`durationMinutes\` (\`15..1440\`), \`weightKg\` (\`35..160\`).
- Key options: \`scenario\` (\`recovery\`, \`endurance\`, \`tempo\`, \`gran_fondo\` default, \`race\`), \`intensityFactor\` (\`0.4..1.2\`), \`avgPowerWatts\` (\`40..1200\`, optional metabolic-heat sweat modeling at ~22.5% gross efficiency), \`choToleranceGPerH\` (\`30..120\`, default \`75\`), \`tempC\`, \`humidityPct\`, \`altitudeM\`, \`sweatRateLPerH\`, \`sweatSodiumMgPerL\` (\`900\`), \`includeCaffeine\`, \`caffeineSensitivity\` (\`low\`, \`moderate\`, \`high\`, \`avoid\`).

### 4. \`calculate_cycling_physiology\`
Pure physiological and mechanical calculator discriminated on \`mode\`:
- \`zones\`: Coggan 7-zone power, Tanaka HRmax, LTHR, and Karvonen HR reserve zones.
- \`climb_vam\`: Bidirectional climb solver (inverse required watts and altitude/heat CP/W' feasibility for a target \`timeMinutes\` such as PR/KOM checks, or time from \`powerWatts\`), VAM, allometric CdA scaling, and optional altitude-acclimatized feasibility (\`acclimatized\`).
- \`cp_wprime\`: Power-space 2-parameter hyperbolic (optimal validity \`2-20 min\` fresh maximal trials; flags \`R² < 0.90\`, \`SEE > 15 W\`, and \`> 30 min\` mass-start race intervals, returning \`canonical2To30MinFit\` when \`>30 min\` points are present alongside \`>=2\` points in \`2-30 min\`) or Morton 3-parameter Critical Power and W' curve fit. Supports \`effortSource\` (\`fresh_exhaustive_tests\` | \`single_ride_or_race\`) and optional \`knownFtpWatts\`/\`knownCpWatts\`, returning \`estimatedFtpWatts\` (anti-double-discount floor), \`isLowerBoundOnly\`, always-present \`recommendedPacingBaseline\` (preserving physiological \`CP >= FTP\`), and a theoretical Clark et al. (2018) 2-hour durability projection.
- \`substrate_fatmax\`: Jeukendrup & Wallis / Cheneviere SIN FatMax and carbohydrate/fat oxidation curve (\`fasted\` or \`fed\`).
- \`load_tss\`: Post-ride canonical 30 s rolling Normalized Power, \`variabilityIndex\`, Intensity Factor, TSS (capped at \`700\`), mechanical work (kJ), and Banister TRIMPexp \`hrTSS\` from 1 Hz \`wattsSamples\`, pre-computed \`normalizedPowerWatts\` + \`avgWatts\` (e.g. extracted from \`.fit\`/\`.tcx\` exports), or \`avgWatts\`.
- \`altitude_adjustment\`: Aerobic power decrement above 300 m (acclimatized vs unacclimatized).

### 5. \`generate_training_plan\`
Builds deterministic 1-to-12-week periodized cycling plans with Coggan-normalized structured interval blocks, exact watt targets, daily Banister/Coggan PMC simulation (\`CTL\`, \`ATL\`, \`TSB\`), automatic readiness/fatigue deloads (\`TSB < -25\`, \`returning_from_break\`, \`off_season_transition\`), hard weekday duration caps (\`maxSessionMinutesByDay\`), cross-week HIT spacing (\`>=48 h\`), EAH-safe fueling hints, and a 10-invariant validation audit.
- Required: \`athlete\` (\`ftpWatts\`, \`weightKg\`, optional \`cpWatts\`, \`currentCtl\`, \`currentAtl\`, \`riderProfile\`, \`readinessState\`), \`goal\` (\`mesocycleType\`, \`numWeeks\`, \`mode: "hours" | "tss"\`, XOR \`weeklyHours\` / \`weeklyTss\`, optional \`targetRaceDayIndex\`), \`schedule\` (\`availableDays[7]\`, optional \`trainingDaysPerWeek\`, \`preferredLongDay\`, \`maxSessionMinutesByDay[7]\`).

## Client Installation

- Human Install Hub & 1-Click Links (English): ${SOURCE_URLS.home}
- Pagina di installazione rapida (Italiano): ${SOURCE_URLS.homeIt}
- Streamable HTTP URL (any MCP client): \`https://mcp.vivaldi-cycling.app/physics/mcp\`
- Claude (\`claude.ai\`, Desktop, Cowork, Mobile, Code): Customize → Connectors → Add custom connector named **Vivaldi Cycling Coach** (\`None\` auth), optionally upload the 4 ready-to-use Coach Skills \`.zip\` bundles from https://github.com/manuelec/vivaldi-cycling-mcp/releases/latest, or run \`/plugin install vivaldi-cycling --marketplace manuelec/vivaldi-cycling-mcp\`
- ChatGPT: Plugins → \`+\` → Add custom MCP server (\`No authentication\`)
- Grok / Grok Build (formerly Cursor) / Grok Bot: \`grok mcp add --transport http vivaldi-cycling https://mcp.vivaldi-cycling.app/physics/mcp\` or https://grok.com/connectors
- Google Antigravity CLI: \`agy plugin install https://github.com/manuelec/vivaldi-cycling-mcp\`
- Google Gemini CLI: \`gemini extensions install https://github.com/manuelec/vivaldi-cycling-mcp\`
- GitHub Setup Guide (VS Code, GitHub Copilot, Grok Build HTTPS deeplink): https://github.com/manuelec/vivaldi-cycling-mcp#connect-your-ai-client

## Documentation & Benchmark

- README: https://github.com/manuelec/vivaldi-cycling-mcp/blob/main/README.md
- Methodology & Benchmark: https://github.com/manuelec/vivaldi-cycling-mcp/blob/main/docs/METHODOLOGY_AND_BENCHMARK.md
- Science & References: https://github.com/manuelec/vivaldi-cycling-mcp/blob/main/docs/SCIENCE_AND_REFERENCES.md
- Formulas & Frameworks: https://github.com/manuelec/vivaldi-cycling-mcp/blob/main/docs/FORMULAS_AND_FRAMEWORKS.md
- OKF v0.3 Knowledge Bundle: https://github.com/manuelec/vivaldi-cycling-mcp/blob/main/knowledge/index.md

## Privacy & Safety

- Zero storage: GPX files, power values, body mass, and training parameters are processed transiently in memory and discarded immediately after each response.
- Zero-PII aggregate MCP counters via Cloudflare Workers Analytics Engine on MCP routes only, 90-day retention, allowlisted parameter key names without values with unknown keys collapsed to \`other_unknown_key\`, and Workers invocation logs disabled.
- Educational sports-science estimates only, not medical advice. Hydration targets enforce a hard exercise-associated hyponatremia (EAH) safety ceiling (<=950 mL/h and <=85% sweat loss); drink to thirst.
- Privacy Policy: ${SOURCE_URLS.privacy}
- Terms: ${SOURCE_URLS.terms}
`;

const LLMS_TXT_BYTE_LENGTH = TEXT_ENCODER.encode(LLMS_TXT).byteLength;
const LLMS_FULL_TXT_BYTE_LENGTH = TEXT_ENCODER.encode(LLMS_FULL_TXT).byteLength;

const PNG_ICON_BASE64: Readonly<Record<string, string>> = {
  "/icons/icon-48.png": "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",
  "/icons/icon-96.png": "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",
  "/icons/icon-512.png": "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",
};
// Aero V multi-size favicon.ico synced byte-for-byte with assets/favicon.ico
export const FAVICON_ICO_BASE64 = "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";
const pngIconCache = new Map<string, Uint8Array<ArrayBuffer>>();
let faviconIcoCache: Uint8Array<ArrayBuffer> | null = null;

function decodeBase64Bytes(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function getPngIconBytes(path: string): Uint8Array<ArrayBuffer> | null {
  const b64 = PNG_ICON_BASE64[path];
  if (!b64) return null;
  const cached = pngIconCache.get(path);
  if (cached) return cached;
  const bytes = decodeBase64Bytes(b64);
  pngIconCache.set(path, bytes);
  return bytes;
}

function getFaviconIcoBytes(): Uint8Array<ArrayBuffer> {
  if (faviconIcoCache) return faviconIcoCache;
  faviconIcoCache = decodeBase64Bytes(FAVICON_ICO_BASE64);
  return faviconIcoCache;
}

const defaultLimiter = new EphemeralRateLimiter();

function isHeavyOrGpxPayload(parsed: unknown, byteLength: number): boolean {
  if (byteLength > HEAVY_PAYLOAD_BYTES) return true;
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return false;
  const rec = parsed as Record<string, unknown>;
  if (rec.method !== "tools/call") return false;
  const params = rec.params;
  if (typeof params !== "object" || params === null || Array.isArray(params)) return false;
  const paramRec = params as Record<string, unknown>;
  if (paramRec.name === "analyze_route_gpx") return true;
  if (
    paramRec.name === "calculate_cycling_physiology" &&
    typeof paramRec.arguments === "object" &&
    paramRec.arguments !== null &&
    !Array.isArray(paramRec.arguments)
  ) {
    const samples = (paramRec.arguments as Record<string, unknown>).wattsSamples;
    if (Array.isArray(samples) && samples.length > HEAVY_WATTS_SAMPLES_THRESHOLD) return true;
  }
  if (
    paramRec.name === "optimize_climb_pacing" &&
    typeof paramRec.arguments === "object" &&
    paramRec.arguments !== null &&
    !Array.isArray(paramRec.arguments)
  ) {
    const climbs = (paramRec.arguments as Record<string, unknown>).climbs;
    if (Array.isArray(climbs) && climbs.length >= HEAVY_OPTIMIZE_CLIMBS_THRESHOLD) return true;
  }
  return false;
}

function inferEraFromHeader(headerVersion: string): TelemetryEra {
  if (headerVersion === MCP_PROTOCOL_MODERN) return "2026-07-28";
  if (LEGACY_COMPAT_PROTOCOL_VERSIONS.includes(headerVersion)) return "2025-11-25";
  return "unknown";
}

function extractParsedToolName(parsed: unknown): string | null {
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
  const rec = parsed as Record<string, unknown>;
  if (rec.method !== "tools/call") return null;
  if (typeof rec.params !== "object" || rec.params === null || Array.isArray(rec.params)) return null;
  const name = (rec.params as Record<string, unknown>).name;
  return typeof name === "string" ? name : null;
}

function emitMcpMetric(
  dataset: AnalyticsEngineDatasetLike | undefined,
  input: {
    surface: TelemetrySurface;
    mcpEra: TelemetryEra;
    rpcMethod: string | null;
    tool: string | null;
    toolMode?: string | null;
    errorCategory: TelemetryErrorCategory;
    invalidParamKeys?: readonly string[] | null;
    byteLength: number;
    rawOrigin: string | null;
    allowedOrigins: ReadonlySet<string>;
    userAgent: string | null;
    httpStatus: number;
    rpcErrorCode: number;
    isError: boolean;
    durationMs: number;
  },
): void {
  if (!dataset) return;
  try {
    dataset.writeDataPoint(
      buildAnalyticsDataPoint({
        ...input,
        serverVersion: SERVER_VERSION,
      }),
    );
  } catch {
    // Telemetry must never break or alter MCP responses.
  }
}

function rateLimitedResponse(message: string, origin: string | null): Response {
  const headers = buildSecurityHeaders({
    origin,
    contentType: "application/json; charset=utf-8",
    cacheControl: "no-store",
    includeCors: true,
    vary: MCP_VARY,
  });
  headers.set("Retry-After", "60");
  return new Response(
    JSON.stringify({
      jsonrpc: "2.0",
      id: null,
      error: { code: -32000, message },
    }),
    { status: 429, headers },
  );
}

export async function handleRequest(
  request: Request,
  env: WorkerEnv = {},
  _ctx?: ExecutionContextLike,
  limiter: EphemeralRateLimiter = defaultLimiter,
): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method.toUpperCase();

  const allowedOrigins = parseAllowedOrigins(env.ALLOWED_ORIGINS);
  const originCheck = validateOrigin(request, allowedOrigins);

  // Verification routes (raw plain text only — never JSON!)
  if (path === "/.well-known/openai-apps-challenge" && method === "GET") {
    const token = env.OPENAI_APPS_CHALLENGE?.trim();
    if (!token) {
      return new Response("Not found", {
        status: 404,
        headers: buildSecurityHeaders({
          contentType: "text/plain; charset=utf-8",
          cacheControl: "no-store",
        }),
      });
    }
    return new Response(token, {
      status: 200,
      headers: buildSecurityHeaders({
        contentType: "text/plain; charset=utf-8",
        cacheControl: "public, s-maxage=300",
      }),
    });
  }

  if (path === "/.well-known/mcp-registry-auth" && method === "GET") {
    const proof = env.MCP_REGISTRY_AUTH_PROOF?.trim();
    if (!proof) {
      return new Response("Not found", {
        status: 404,
        headers: buildSecurityHeaders({
          contentType: "text/plain; charset=utf-8",
          cacheControl: "no-store",
        }),
      });
    }
    return new Response(proof, {
      status: 200,
      headers: buildSecurityHeaders({
        contentType: "text/plain; charset=utf-8",
        cacheControl: "public, s-maxage=300",
      }),
    });
  }

  if (path === "/icons/icon.svg" && (method === "GET" || method === "HEAD")) {
    const headers = buildSecurityHeaders({
      contentType: "image/svg+xml; charset=utf-8",
      cacheControl: "public, s-maxage=86400, stale-while-revalidate=604800",
      contentSecurityPolicy: ICON_CSP,
    });
    headers.set("Content-Length", String(ICON_SVG_BYTE_LENGTH));
    return new Response(method === "HEAD" ? null : ICON_SVG, {
      status: 200,
      headers,
    });
  }

  if (path === "/favicon.svg" && (method === "GET" || method === "HEAD")) {
    const headers = buildSecurityHeaders({
      contentType: "image/svg+xml; charset=utf-8",
      cacheControl: "public, max-age=3600, s-maxage=86400",
      contentSecurityPolicy: ICON_CSP,
    });
    headers.set("Content-Length", String(ICON_SVG_BYTE_LENGTH));
    return new Response(method === "HEAD" ? null : ICON_SVG, {
      status: 200,
      headers,
    });
  }

  if (path === "/favicon.ico" && (method === "GET" || method === "HEAD")) {
    const bytes = getFaviconIcoBytes();
    const headers = buildSecurityHeaders({
      contentType: "image/x-icon",
      cacheControl: "public, max-age=3600, s-maxage=86400",
      contentSecurityPolicy: ICON_CSP,
    });
    headers.set("Content-Length", String(bytes.byteLength));
    return new Response(method === "HEAD" ? null : bytes, {
      status: 200,
      headers,
    });
  }

  if (path === "/apple-touch-icon.png" && (method === "GET" || method === "HEAD")) {
    const bytes = getPngIconBytes("/icons/icon-512.png");
    if (bytes) {
      const headers = buildSecurityHeaders({
        contentType: "image/png",
        cacheControl: "public, max-age=3600, s-maxage=86400",
        contentSecurityPolicy: ICON_CSP,
      });
      headers.set("Content-Length", String(bytes.byteLength));
      return new Response(method === "HEAD" ? null : bytes, {
        status: 200,
        headers,
      });
    }
  }

  if ((method === "GET" || method === "HEAD") && Object.hasOwn(PNG_ICON_BASE64, path)) {
    const bytes = getPngIconBytes(path);
    if (bytes) {
      const headers = buildSecurityHeaders({
        contentType: "image/png",
        cacheControl: "public, s-maxage=86400, stale-while-revalidate=604800",
        contentSecurityPolicy: ICON_CSP,
      });
      headers.set("Content-Length", String(bytes.byteLength));
      return new Response(method === "HEAD" ? null : bytes, {
        status: 200,
        headers,
      });
    }
  }

  if (path === "/llms.txt" && (method === "GET" || method === "HEAD")) {
    const headers = buildSecurityHeaders({
      contentType: "text/plain; charset=utf-8",
      cacheControl: "public, max-age=3600",
      contentSecurityPolicy: ICON_CSP,
    });
    headers.set("Content-Length", String(LLMS_TXT_BYTE_LENGTH));
    return new Response(method === "HEAD" ? null : LLMS_TXT, {
      status: 200,
      headers,
    });
  }

  if (path === "/llms-full.txt" && (method === "GET" || method === "HEAD")) {
    const headers = buildSecurityHeaders({
      contentType: "text/plain; charset=utf-8",
      cacheControl: "public, max-age=3600",
      contentSecurityPolicy: ICON_CSP,
    });
    headers.set("Content-Length", String(LLMS_FULL_TXT_BYTE_LENGTH));
    return new Response(method === "HEAD" ? null : LLMS_FULL_TXT, {
      status: 200,
      headers,
    });
  }

  if (path === "/health" && (method === "GET" || method === "HEAD")) {
    const body = JSON.stringify({
      status: "ok",
      server: SERVER_NAME,
      version: SERVER_VERSION,
      protocols: SUPPORTED_PROTOCOL_VERSIONS,
      primaryLaunchEndpoint: "/physics/mcp",
      endpoints: {
        default: "/mcp",
        physics: "/physics/mcp",
        training: "/training/mcp",
      },
    });
    const headers = buildSecurityHeaders({
      contentType: "application/json; charset=utf-8",
      cacheControl: "public, s-maxage=60",
    });
    headers.set("Link", LLMS_LINK_HEADER);
    headers.set("Content-Length", String(TEXT_ENCODER.encode(body).byteLength));
    return new Response(method === "HEAD" ? null : body, {
      status: 200,
      headers,
    });
  }

  if (path === "/" && (method === "GET" || method === "HEAD")) {
    const body = JSON.stringify({
      name: SERVER_DISPLAY_NAME,
      server: SERVER_NAME,
      version: SERVER_VERSION,
      mcpEndpoint: "/mcp",
      primaryLaunchEndpoint: "/physics/mcp",
      endpoints: {
        default: "/mcp",
        physics: "/physics/mcp",
        training: "/training/mcp",
      },
      healthEndpoint: "/health",
      iconUrl: "/icons/icon.svg",
      icons: {
        svg: "/icons/icon.svg",
        png48: "/icons/icon-48.png",
        png96: "/icons/icon-96.png",
        png512: "/icons/icon-512.png",
        faviconIco: "/favicon.ico",
        faviconSvg: "/favicon.svg",
        appleTouchIcon: "/apple-touch-icon.png",
      },
      website: SOURCE_URLS.home,
      websiteIt: SOURCE_URLS.homeIt,
      privacy: SOURCE_URLS.privacy,
      terms: SOURCE_URLS.terms,
      protocols: SUPPORTED_PROTOCOL_VERSIONS,
      stateless: true,
      authRequired: false,
    });
    const headers = buildSecurityHeaders({
      contentType: "application/json; charset=utf-8",
      cacheControl: "public, s-maxage=3600",
    });
    headers.set("Link", LLMS_LINK_HEADER);
    headers.set("Content-Length", String(TEXT_ENCODER.encode(body).byteLength));
    return new Response(method === "HEAD" ? null : body, {
      status: 200,
      headers,
    });
  }

  // Decoupled MCP endpoints (/mcp defaults to physics, /physics/mcp, /training/mcp)
  const resolvedSurface: McpSurface | null =
    path === "/physics/mcp"
      ? "physics"
      : path === "/training/mcp"
        ? "training"
        : path === "/mcp"
          ? env.MCP_DEFAULT_SURFACE === "training"
            ? "training"
            : "physics"
          : null;

  if (resolvedSurface !== null) {
    const telemetrySurface: TelemetrySurface =
      path === "/physics/mcp" ? "physics" : path === "/training/mcp" ? "training" : "mcp_alias";
    const mcpStartMs = Date.now();
    const rawOrigin = request.headers.get("origin");
    const userAgent = request.headers.get("user-agent");
    const headerVersionRaw = request.headers.get("mcp-protocol-version")?.trim() ?? "";
    const headerEra = inferEraFromHeader(headerVersionRaw);
    const parsedContentLen = Number(request.headers.get("content-length") ?? "0");
    let observedBytes = Number.isFinite(parsedContentLen) && parsedContentLen > 0 ? parsedContentLen : 0;

    const recordMetric = (opts: {
      mcpEra?: TelemetryEra;
      rpcMethod?: string | null;
      tool?: string | null;
      toolMode?: string | null;
      errorCategory: TelemetryErrorCategory;
      invalidParamKeys?: readonly string[] | null;
      httpStatus: number;
      rpcErrorCode: number;
      isError: boolean;
    }) => {
      emitMcpMetric(env.MCP_METRICS, {
        surface: telemetrySurface,
        mcpEra: opts.mcpEra ?? headerEra,
        rpcMethod: opts.rpcMethod ?? "http_reject",
        tool: opts.tool ?? null,
        toolMode: opts.toolMode ?? null,
        errorCategory: opts.errorCategory,
        invalidParamKeys: opts.invalidParamKeys,
        byteLength: observedBytes,
        rawOrigin,
        allowedOrigins,
        userAgent,
        httpStatus: opts.httpStatus,
        rpcErrorCode: opts.rpcErrorCode,
        isError: opts.isError,
        durationMs: Date.now() - mcpStartMs,
      });
    };

    try {
      if (method === "OPTIONS") {
        if (!originCheck.allowed) {
          recordMetric({
            rpcMethod: "http_preflight",
            errorCategory: "origin_forbidden",
            httpStatus: 403,
            rpcErrorCode: 0,
            isError: true,
          });
          return new Response("Forbidden origin", {
            status: 403,
            headers: buildSecurityHeaders({
              contentType: "text/plain; charset=utf-8",
              cacheControl: "no-store",
              includeCors: true,
              vary: "Origin",
            }),
          });
        }
        recordMetric({
          rpcMethod: "http_preflight",
          errorCategory: "ok",
          httpStatus: 204,
          rpcErrorCode: 0,
          isError: false,
        });
        return new Response(null, {
          status: 204,
          headers: buildSecurityHeaders({
            origin: originCheck.origin,
            allowMethods: "POST, OPTIONS",
            includeCors: true,
            vary: "Origin",
          }),
        });
      }

      // Modern-only stateless HTTP: GET and DELETE MUST return 405
      if (method === "GET" || method === "DELETE") {
        recordMetric({
          rpcMethod: "http_reject",
          errorCategory: "method_not_allowed",
          httpStatus: 405,
          rpcErrorCode: -32600,
          isError: true,
        });
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: null,
            error: {
              code: -32600,
              message: `HTTP ${method} is not supported on this stateless MCP endpoint. Use POST ${path}.`,
            },
          }),
          {
            status: 405,
            headers: buildSecurityHeaders({
              origin: originCheck.origin,
              contentType: "application/json; charset=utf-8",
              cacheControl: "no-store",
              allowMethods: "POST, OPTIONS",
              includeCors: true,
              vary: "Origin",
            }),
          },
        );
      }

      if (method !== "POST") {
        recordMetric({
          rpcMethod: "http_reject",
          errorCategory: "method_not_allowed",
          httpStatus: 405,
          rpcErrorCode: 0,
          isError: true,
        });
        return new Response(method === "HEAD" ? null : "Method Not Allowed", {
          status: 405,
          headers: buildSecurityHeaders({
            contentType: "text/plain; charset=utf-8",
            cacheControl: "no-store",
            allowMethods: "POST, OPTIONS",
            includeCors: true,
          }),
        });
      }

      // Origin check (DNS rebinding / CSRF defense)
      if (!originCheck.allowed) {
        recordMetric({
          rpcMethod: "http_reject",
          errorCategory: "origin_forbidden",
          httpStatus: 403,
          rpcErrorCode: -32600,
          isError: true,
        });
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: null,
            error: { code: -32600, message: "Forbidden browser Origin header." },
          }),
          {
            status: 403,
            headers: buildSecurityHeaders({
              contentType: "application/json; charset=utf-8",
              cacheControl: "no-store",
              includeCors: true,
              vary: "Origin",
            }),
          },
        );
      }

      const rawContentType = request.headers.get("content-type") ?? "";
      const mediaType = rawContentType.split(";")[0]?.trim().toLowerCase() ?? "";
      if (mediaType !== "application/json") {
        recordMetric({
          rpcMethod: "http_reject",
          errorCategory: "unsupported_media_type",
          httpStatus: 415,
          rpcErrorCode: -32600,
          isError: true,
        });
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: null,
            error: { code: -32600, message: "Content-Type must be application/json." },
          }),
          {
            status: 415,
            headers: buildSecurityHeaders({
              origin: originCheck.origin,
              contentType: "application/json; charset=utf-8",
              cacheControl: "no-store",
              includeCors: true,
              vary: MCP_VARY,
            }),
          },
        );
      }

      // Pre-parse hashed-IP rate limiting (prevents flooded requests from forcing 3 MB buffering/JSON parsing)
      const ipHash = await hashClientIp(extractClientIp(request), Date.now(), env.RATE_LIMIT_SALT);
      const headerMethod = request.headers.get("mcp-method")?.trim() ?? "";
      const rawHeaderToolName = request.headers.get("mcp-name")?.trim() || null;
      const decodedToolName = decodeMcpNameHeader(rawHeaderToolName);
      const headerToolName = decodedToolName.ok ? (decodedToolName.value ?? "") : "";
      const preDetectedGpx =
        headerVersionRaw === MCP_PROTOCOL_MODERN &&
        headerMethod === "tools/call" &&
        headerToolName === "analyze_route_gpx";

      const initialBinding = preDetectedGpx ? env.RL_GPX : env.RL_GENERAL;
      if (initialBinding) {
        const cfRes = await initialBinding.limit({ key: ipHash });
        if (!cfRes.success) {
          recordMetric({
            rpcMethod: preDetectedGpx ? "tools/call" : headerMethod || "http_reject",
            tool: preDetectedGpx ? "analyze_route_gpx" : null,
            errorCategory: "rate_limited_edge",
            httpStatus: 429,
            rpcErrorCode: -32000,
            isError: true,
          });
          return rateLimitedResponse("Rate limit exceeded. Retry after 60 seconds.", originCheck.origin);
        }
      }

      const preRl = limiter.check(ipHash, preDetectedGpx);
      if (!preRl.allowed) {
        recordMetric({
          rpcMethod: preDetectedGpx ? "tools/call" : headerMethod || "http_reject",
          tool: preDetectedGpx ? "analyze_route_gpx" : null,
          errorCategory: "rate_limited_local",
          httpStatus: 429,
          rpcErrorCode: -32000,
          isError: true,
        });
        return rateLimitedResponse(`Rate limit exceeded (${preRl.reason}). Retry shortly.`, originCheck.origin);
      }

      const bodyRead = await readBodyWithByteLimit(request, MAX_REQUEST_BYTES);
      if (!bodyRead.ok) {
        observedBytes = Math.max(observedBytes, MAX_REQUEST_BYTES + 1);
        recordMetric({
          rpcMethod: "http_reject",
          errorCategory: "payload_too_large",
          httpStatus: bodyRead.status,
          rpcErrorCode: -32600,
          isError: true,
        });
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: null,
            error: { code: -32600, message: bodyRead.error },
          }),
          {
            status: bodyRead.status,
            headers: buildSecurityHeaders({
              origin: originCheck.origin,
              contentType: "application/json; charset=utf-8",
              cacheControl: "no-store",
              includeCors: true,
              vary: MCP_VARY,
            }),
          },
        );
      }
      observedBytes = bodyRead.byteLength;

      let parsed: unknown;
      try {
        parsed = JSON.parse(bodyRead.text);
      } catch {
        recordMetric({
          rpcMethod: "http_reject",
          errorCategory: "parse_error",
          httpStatus: 400,
          rpcErrorCode: -32700,
          isError: true,
        });
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: null,
            error: { code: -32700, message: "Parse error: invalid JSON body." },
          }),
          {
            status: 400,
            headers: buildSecurityHeaders({
              origin: originCheck.origin,
              contentType: "application/json; charset=utf-8",
              cacheControl: "no-store",
              includeCors: true,
              vary: MCP_VARY,
            }),
          },
        );
      }

      // Post-parse upgrade to stricter GPX/heavy bucket for unheadered (legacy) GPX or oversized payloads
      const isHeavyOrGpx = isHeavyOrGpxPayload(parsed, bodyRead.byteLength);
      if (!preDetectedGpx && isHeavyOrGpx) {
        const heavyTool = extractParsedToolName(parsed);
        if (env.RL_GPX) {
          const cfGpxRes = await env.RL_GPX.limit({ key: ipHash });
          if (!cfGpxRes.success) {
            recordMetric({
              rpcMethod: heavyTool ? "tools/call" : "http_reject",
              tool: heavyTool,
              errorCategory: "rate_limited_edge",
              httpStatus: 429,
              rpcErrorCode: -32000,
              isError: true,
            });
            return rateLimitedResponse("Rate limit exceeded. Retry after 60 seconds.", originCheck.origin);
          }
        }
        const gpxRl = limiter.check(ipHash, true, Date.now(), true);
        if (!gpxRl.allowed) {
          recordMetric({
            rpcMethod: heavyTool ? "tools/call" : "http_reject",
            tool: heavyTool,
            errorCategory: "rate_limited_local",
            httpStatus: 429,
            rpcErrorCode: -32000,
            isError: true,
          });
          return rateLimitedResponse(`Rate limit exceeded (${gpxRl.reason}). Retry shortly.`, originCheck.origin);
        }
      }

      const mcpRes = handleMcpJsonRpc({
        body: parsed,
        headers: request.headers,
        surface: resolvedSurface,
      });

      recordMetric({
        mcpEra: mcpRes.meta.era,
        rpcMethod: mcpRes.meta.method,
        tool: mcpRes.meta.tool,
        toolMode: mcpRes.meta.toolMode,
        errorCategory: mcpRes.meta.errorCategory,
        invalidParamKeys: mcpRes.meta.invalidParamKeys,
        httpStatus: mcpRes.status,
        rpcErrorCode: mcpRes.meta.rpcErrorCode,
        isError: mcpRes.meta.isError,
      });

      if (mcpRes.body === null) {
        return new Response(null, {
          status: mcpRes.status,
          headers: buildSecurityHeaders({
            origin: originCheck.origin,
            cacheControl: "no-store",
            includeCors: true,
            vary: MCP_VARY,
          }),
        });
      }

      return new Response(JSON.stringify(mcpRes.body), {
        status: mcpRes.status,
        headers: buildSecurityHeaders({
          origin: originCheck.origin,
          contentType: "application/json; charset=utf-8",
          cacheControl: "no-store",
          includeCors: true,
          vary: MCP_VARY,
        }),
      });
    } catch {
      recordMetric({
        rpcMethod: "http_reject",
        errorCategory: "internal_error",
        httpStatus: 500,
        rpcErrorCode: -32603,
        isError: true,
      });
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: null,
          error: { code: -32603, message: "Internal server error." },
        }),
        {
          status: 500,
          headers: buildSecurityHeaders({
            origin: originCheck.origin,
            contentType: "application/json; charset=utf-8",
            cacheControl: "no-store",
            includeCors: true,
            vary: MCP_VARY,
          }),
        },
      );
    }
  }

  return new Response(method === "HEAD" ? null : "Not Found", {
    status: 404,
    headers: buildSecurityHeaders({
      contentType: "text/plain; charset=utf-8",
      cacheControl: "no-store",
    }),
  });
}

export default {
  async fetch(
    request: Request,
    env: WorkerEnv,
    ctx: ExecutionContextLike,
  ): Promise<Response> {
    return handleRequest(request, env, ctx);
  },
};
