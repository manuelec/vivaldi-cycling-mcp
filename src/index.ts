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
 * - GET /.well-known/openai-apps-challenge-> raw text/plain token from env.OPENAI_APPS_CHALLENGE
 * - GET /.well-known/mcp-registry-auth    -> raw text/plain proof from env.MCP_REGISTRY_AUTH_PROOF
 * - GET/HEAD /                            -> minimal discovery JSON (Link: </llms.txt>; rel="describedby")
 *
 * Zero secrets, zero external SDK imports, zero node:* imports.
 */

import {
  MAX_REQUEST_BYTES,
  MCP_PROTOCOL_LEGACY,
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

// Same-origin static SVG icon synced byte-for-byte with assets/icon.svg (256x256, #070C17 / #D6FF14 -> #00E5FF)
export const ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" width="256" height="256" role="img" aria-label="Vivaldi Cycling">
  <title>Vivaldi Cycling</title>
  <defs>
    <linearGradient id="vc" x1="38" y1="128" x2="218" y2="128" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#D6FF14"/>
      <stop offset="28%" stop-color="#9EFF33"/>
      <stop offset="52%" stop-color="#22FFA8"/>
      <stop offset="78%" stop-color="#00EEFF"/>
      <stop offset="100%" stop-color="#00E5FF"/>
    </linearGradient>
    <mask id="v-gap">
      <rect width="256" height="256" fill="#fff"/>
      <path d="M45.5 50 L122.5 200 H133.5 L210.5 50" fill="none" stroke="#000" stroke-width="24" stroke-linejoin="miter" stroke-miterlimit="4"/>
      <path d="M100 112 L128 167 L156 112" fill="none" stroke="#000" stroke-width="22" stroke-linejoin="miter" stroke-miterlimit="4"/>
    </mask>
    <mask id="inner-gap">
      <rect width="256" height="256" fill="#fff"/>
      <path d="M128 70 C103 70 88 90 83 118 L79 132" fill="none" stroke="#000" stroke-width="21"/>
      <path d="M128 70 C153 70 168 90 173 118 L177 132" fill="none" stroke="#000" stroke-width="21"/>
    </mask>
  </defs>
  <rect width="256" height="256" fill="#070C17"/>
  <path d="M38 50 H85 L103 85 L91 93 L76 63 H54 Z" fill="url(#vc)" mask="url(#inner-gap)"/>
  <path d="M218 50 H171 L153 85 L165 93 L180 63 H202 Z" fill="url(#vc)" mask="url(#inner-gap)"/>
  <g fill="url(#vc)" mask="url(#v-gap)">
    <rect x="121" y="42" width="14" height="35"/>
    <path d="M128 70 C102 70 87 91 82 119 L62.5 190 L70.5 206 L77 190.5 L95.5 123 C99.5 100 111.5 84 128 84 C144.5 84 156.5 100 160.5 123 L179 190.5 L185.5 206 L193.5 190 L174 119 C169 91 154 70 128 70 Z"/>
  </g>
  <path d="M38 50 H54 L128 194 L202 50 H218 L138 206 H118 Z" fill="url(#vc)"/>
  <path d="M106 112 L128 155 L150 112 L157 126 L128 183 L99 126 Z" fill="url(#vc)"/>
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

Vivaldi Cycling MCP runs deterministically on Cloudflare Workers using pure erasable TypeScript with zero external API calls, zero accounts, and zero persistence. It speaks Streamable HTTP JSON-RPC (MCP \`2026-07-28\` and \`2025-11-25\`) and exposes 5 read-only, idempotent tools backed by peer-reviewed sports science and double-blind road-telemetry calibration.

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
- Transport: Stateless Streamable HTTP JSON-RPC (\`POST\` only; \`GET\`/\`DELETE\` return \`405\`)
- Authentication: None required
- Primary Endpoint (5 tools): \`https://mcp.vivaldi-cycling.app/physics/mcp\`
- Training-Only Endpoint (1 tool): \`https://mcp.vivaldi-cycling.app/training/mcp\`
- Default Alias (5 tools): \`https://mcp.vivaldi-cycling.app/mcp\`
- Health Endpoint: \`https://mcp.vivaldi-cycling.app/health\`
- Discovery Index: \`https://mcp.vivaldi-cycling.app/llms.txt\`

## Deterministic Tools (5)

### 1. \`optimize_climb_pacing\`
Computes deterministic climb power targets, summit finish times, mechanical work (kJ), and post-climb W' reserve trajectories for a single climb or ordered sequence of climbs using exact sin/cos road-grade trigonometry, humid-air density at altitude, allometric body-mass CdA scaling (\`(weightKg / 70)^0.4\` clamped to \`[0.85, 1.18]\` when \`cdaM2\` is omitted), and W'-balance dynamic programming. A single call already returns all 4 climb effort tiers (\`comfort\`, \`tempo\`, \`race\`, \`max_effort\`) in \`climbs[].efforts\` and \`climbs[].raceReserve\`.
- Required: \`athlete\` (\`{ ftpWatts, weightKg, cpWatts?, wPrimeJ? }\`) plus either \`climbs[]\` or flat single-climb fields (\`lengthKm\`, \`gainM\`, \`avgGradientPct?\`, \`startElevationM?\`). Omit \`avgGradientPct\` when \`lengthKm\` and \`gainM\` are exact (values within \`±0.15 pp\` snap automatically to \`gainM / (lengthKm * 10)\`). Solves forward summit times/tiers; inverse target-time-to-required-watts and PR/KOM feasibility live in \`calculate_cycling_physiology\` (\`mode: "climb_vam"\`).
- Key options:
  - \`intent\`: \`comfort\` (aerobic endurance ~65-75% CP in \`solo_training\`; steady sportive endurance ~75-80% CP in \`group_granfondo\`/\`competitive_race\`), \`tempo\` (structured ~76-87% CP in \`solo_training\`; ~80-95% CP in events), \`race\` (default), \`max_effort\` (all-out DP). Selects the headline \`recommendedTargetW\`/\`totalTimeSec\`, non-climb transit, and \`sensitivityHints\` while \`climbs[].efforts\` always includes all 4 tiers.
  - \`rideContext\`: \`solo_training\` (default, draft \`1.00\`), \`group_granfondo\` (draft \`0.82\`), \`competitive_race\` (draft \`0.75\`). Implicit drafting tapers linearly from \`3.0%\` to \`1.00\` solo at \`>= 6.5%\`; explicit \`draftFactor\` stays unrelaxed.
  - \`environment\`: \`tempC\` (ambient at altitude, default \`18\`), \`altitudeM\`, \`humidityPct\` (\`50\`), \`barometricPressureHpa\` (QFE), \`windMs\`, \`windYawDeg\`, \`acclimatized\` (\`false\` default \`~6.3%/1,000 m\` vs \`true\` altitude-camp adaptation \`~4.0%/1,000 m\` above \`300 m\`, floor \`0.65\`).
  - \`equipment\`: \`bikeProfile\` (\`tt_aero\`, \`pro_aero_road\`, \`race_road_drops\`, \`standard_road_hoods\`, \`endurance_upright\`, \`gravel_upright\`), \`roadSurface\` (\`velodrome_tt_slick\`, \`smooth_race_tarmac\`, \`standard_road_tarmac\`, \`rough_tarmac_chipseal\`, \`training_tires\`, \`cobbles_pave\`, \`fine_gravel\`, \`rough_gravel\`), \`cdaM2\`, \`crr\`, \`bikeMassKg\`, \`gearMassKg\` (\`1.5\`), \`waterMassKg\` (\`1.2\`), \`drivetrainEff\` (\`0.97\`).
  - \`totalDistanceKm\`: optional full-route distance for non-climb transit estimate.

### 2. \`analyze_route_gpx\`
Parses either an inline UTF-8 GPX 1.1 XML string (max \`2 MB\`, max \`50,000\` points, zero entity expansion, zero external fetches) or a compact \`elevationProfile\` array (\`[{ distanceKm, elevationM }]\`) statelessly in memory. Detects climbs (\`more_climbs\` default min 0.3 km, or \`major_climbs\` min 2.2 km), runs W'-aware climb pacing, computes calibrated 200 m segment physics (grade-binned non-climb power curves, >2 h durability drift, technical descent cornering/speed caps, 4th-power terrain NP + quadrature surge VI), flags extreme steep walls or DEM jitter in \`routeQualityWarnings\`, and returns a route-coupled \`fuelingEstimate\`. A single call already returns all 4 climb effort tiers (\`comfort\`, \`tempo\`, \`race\`, \`max_effort\`) in \`climbs[].efforts\` and \`climbs[].raceReserve\` for every detected climb, while \`intent\` governs full-route \`routeSummary\` and \`fuelingEstimate\`.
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
- \`cp_wprime\`: Power-space 2-parameter hyperbolic (optimal validity \`2-20 min\` fresh maximal trials; flags \`R² < 0.90\`, \`SEE > 15 W\`, and \`> 30 min\` mass-start race intervals) or Morton 3-parameter Critical Power and W' curve fit, with theoretical Clark et al. (2018) 2-hour durability projection.
- \`substrate_fatmax\`: Jeukendrup & Wallis / Cheneviere SIN FatMax and carbohydrate/fat oxidation curve (\`fasted\` or \`fed\`).
- \`load_tss\`: Post-ride canonical 30 s rolling Normalized Power, Intensity Factor, TSS (capped at \`700\`), mechanical work (kJ), and Banister TRIMPexp \`hrTSS\` from 1 Hz \`wattsSamples\` (e.g. extracted from \`.fit\`/\`.tcx\` exports) or \`avgWatts\`.
- \`altitude_adjustment\`: Aerobic power decrement above 300 m (acclimatized vs unacclimatized).

### 5. \`generate_training_plan\`
Builds deterministic 1-to-12-week periodized cycling plans with Coggan-normalized structured interval blocks, exact watt targets, daily Banister/Coggan PMC simulation (\`CTL\`, \`ATL\`, \`TSB\`), automatic readiness/fatigue deloads (\`TSB < -25\`, \`returning_from_break\`, \`off_season_transition\`), hard weekday duration caps (\`maxSessionMinutesByDay\`), cross-week HIT spacing (\`>=48 h\`), EAH-safe fueling hints, and a 10-invariant validation audit.
- Required: \`athlete\` (\`ftpWatts\`, \`weightKg\`, optional \`cpWatts\`, \`currentCtl\`, \`currentAtl\`, \`riderProfile\`, \`readinessState\`), \`goal\` (\`mesocycleType\`, \`numWeeks\`, \`mode: "hours" | "tss"\`, XOR \`weeklyHours\` / \`weeklyTss\`, optional \`targetRaceDayIndex\`), \`schedule\` (\`availableDays[7]\`, optional \`trainingDaysPerWeek\`, \`preferredLongDay\`, \`maxSessionMinutesByDay[7]\`).

## Client Installation

- Human Install Hub & 1-Click Links (English): ${SOURCE_URLS.home}
- Pagina di installazione rapida (Italiano): ${SOURCE_URLS.homeIt}
- Streamable HTTP URL (any MCP client): \`https://mcp.vivaldi-cycling.app/physics/mcp\`
- Claude (\`claude.ai\`, Desktop, Cowork, Mobile, Code): Customize → Connectors → Add custom connector (\`None\`) or \`/plugin install vivaldi-cycling --marketplace manuelec/vivaldi-cycling-mcp\`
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
const pngIconCache = new Map<string, Uint8Array<ArrayBuffer>>();

function getPngIconBytes(path: string): Uint8Array<ArrayBuffer> | null {
  const b64 = PNG_ICON_BASE64[path];
  if (!b64) return null;
  const cached = pngIconCache.get(path);
  if (cached) return cached;
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  pngIconCache.set(path, bytes);
  return bytes;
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
  if (headerVersion === MCP_PROTOCOL_LEGACY) return "2025-11-25";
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
