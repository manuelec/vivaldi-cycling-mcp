# Architecture

Vivaldi Cycling MCP is a stateless Cloudflare Worker exposing 5 deterministic cycling physics, GPX, fueling, physiology, and training-plan tools over Streamable HTTP. It has no database, no OAuth flow, no user accounts, and zero runtime npm dependencies in `src/`.

## 1. Endpoints

| Endpoint | Surface | Tools |
| --- | --- | --- |
| `/physics/mcp` | `physics` (primary) | `optimize_climb_pacing`, `analyze_route_gpx`, `calculate_fueling_plan`, `calculate_cycling_physiology`, `generate_training_plan` |
| `/training/mcp` | `training` | `generate_training_plan` |
| `/mcp` | `env.MCP_DEFAULT_SURFACE` (default `physics`) | Matches configured surface |

```mermaid
flowchart LR
  Client["AI Client\n(Claude, ChatGPT, Codex,\nAntigravity, Grok Build, Gemini CLI)"] --> Worker["Cloudflare Worker\nsrc/index.ts"]
  Worker --> Sec["src/security.ts\nOrigin · Pre-parse Rate Limit\n3 MB HTTP Cap · no-store"]
  Sec --> Rpc["src/mcpHandler.ts\n2026-07-28 & 2025-11-25 JSON-RPC"]
  Rpc --> P["/physics/mcp (5 tools)\noptimize_climb_pacing\nanalyze_route_gpx\ncalculate_fueling_plan\ncalculate_cycling_physiology\ngenerate_training_plan"]
  Rpc --> T["/training/mcp (1 tool)\ngenerate_training_plan"]
  Rpc --> D["/mcp (default)\nMCP_DEFAULT_SURFACE=physics"]
```

## 2. Request Lifecycle

```mermaid
sequenceDiagram
  participant Client as MCP Client
  participant Edge as index.ts + security.ts
  participant RPC as mcpHandler.ts
  participant Tools as tools.ts
  participant Engine as Pure TS Engine

  Client->>Edge: POST /physics/mcp (JSON-RPC)
  Edge->>Edge: Check method (POST/OPTIONS), Origin, Content-Type, pre-parse rate limit
  Edge->>Edge: Stream body with 3 MB envelope cap (HTTP 413 if exceeded)
  Edge->>Edge: Check heavy/GPX rate bucket (10 req/60 s per hashed IP) if applicable
  Edge->>RPC: Forward parsed object + surface
  RPC->>RPC: Validate protocol era (2026-07-28 or 2025-11-25) & headers
  RPC->>Tools: executeToolCall(name, args)
  Tools->>Tools: Surface allowlist + recursive rejectUnknownKeys() + bounds checks
  Tools->>Engine: Pure deterministic calculation (in-memory only)
  Engine-->>Tools: Result + assumptionsUsed + defaultsApplied + safetyDisclaimer
  Tools-->>RPC: structuredContent + serialized TextContent JSON mirror
  RPC-->>Client: HTTP 200 JSON-RPC result (Cache-Control: no-store)
```

## 3. Source Module Map (`src/`)

All 10 modules use pure erasable TypeScript and Web-standard APIs only.

| File | Responsibility | Key Exports | Core Invariants |
| --- | --- | --- | --- |
| `src/index.ts` | Worker `fetch` router, discovery JSON (`/`), `/health`, `/llms.txt` & `/llms-full.txt`, SVG/PNG/ICO icons (`/icons/*`, `/favicon.{ico,svg}`, `/apple-touch-icon.png`), verification routes | `handleRequest`, `ICON_SVG`, default export | `GET`/`HEAD`/`DELETE` on MCP paths return `405`; `GET`/`HEAD` on `/llms.txt` and `/llms-full.txt` serve `text/plain; charset=utf-8` with sandbox CSP and exact `Content-Length`; `/` and `/health` emit `Link: </llms.txt>; rel="describedby"`; `HEAD` on `/`, `/health`, `/llms*.txt`, `/icons/*`, `/favicon.{ico,svg}`, and `/apple-touch-icon.png` returns `200` with identical headers + `Content-Length`, empty body, and `0` WAE telemetry writes; `/.well-known/*` return `text/plain` |
| `src/security.ts` | Origin allowlist, CORS, streaming byte cap, daily-salted SHA-256 IP hashing, ephemeral rate limiter, diagnostic clipping | `validateOrigin`, `buildSecurityHeaders`, `readBodyWithByteLimit`, `hashClientIp`, `extractClientIp`, `EphemeralRateLimiter`, `clipDiagnosticSample` | Never logs raw IPs, bodies, GPX XML, or athlete metrics; expired-first LRU eviction (`10,000` max buckets); strips ASCII/C1 controls and bidi chars |
| `src/mcpHandler.ts` | Dual-era stateless Streamable HTTP JSON-RPC 2.0 handler | `handleMcpJsonRpc`, `buildMissingCapabilityError` | Serves `2026-07-28` (`server/discover`, `_meta`, `ttlMs`, `cacheScope`, `resultType`) and `2025-11-25` (`initialize`), accepting pre-Nov-2025 legacy handshake versions (`2025-06-18`, `2025-03-26`, `2024-11-05`) under the `2025-11-25` wire era and emitting SEP-973 `serverInfo.icons` on both eras; validates `Mcp-Method` on modern `ping`/`initialize`, decodes `=?base64?...?=` `Mcp-Name` sentinels, rejects stray `Mcp-Name`, rejects `id: null` / non-integer `id` (`-32600`) and non-object `params` (`-32602`), omits `structuredContent` when `isError: true`, never emits retired `-32002` or `-32042` |
| `src/tools.ts` | Tool definitions (JSON Schema Draft 2020-12), surface filtering, runtime validation, dispatch | `TOOL_DEFINITIONS`, `TOOL_NAMES`, `getToolsForSurface`, `isToolAllowedOnSurface`, `executeToolCall`, `InvalidParamsError` | 5 tools with 100% top-level `inputSchema` & `outputSchema` description coverage (TDQS v1.3), root `required: ["mode"]` + 45 top-level `properties` alongside 6 strict `oneOf` (`additionalProperties: false`) branches on `calculate_cycling_physiology`, all names `<= 64` chars (`physics` server key keeps full plugin tool names `<= 56` chars), `readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: false`; recursive unknown-key rejection; sparse-array safe; omits `structuredContent` on `isError: true`; zero `override(s)` in descriptions |
| `src/types.ts` | Shared constants, bike/surface presets, physical bounds, disclaimers | `MAX_REQUEST_BYTES`, `MAX_GPX_BYTES`, `BIKE_PROFILES`, `ROAD_SURFACE_CRR`, `DRAFT_FACTOR`, `PHYSICS_BOUNDS`, `SAFETY_DISCLAIMERS` | `MAX_REQUEST_BYTES = 3_000_000`, `MAX_GPX_BYTES = 2_000_000`, `DP_MIN_WPRIME_J = 2000`, `MAX_TSS = 700` |
| `src/physics.ts` | Force balance, humid air density, altitude/heat factors (`acclimatized`), Skiba W′ balance, DP optimizer, 3-sector `pacingSplits`, `tierGuidance`, valley transitions | `optimizeClimbPacing`, `solveVelocityFromPower`, `calculatePowerFromSpeed`, `calculateAirDensity`, `calculateAltitudePowerFactor`, `calculateHeatPowerFactor`, `WPrimeBalance`, `dpOptimizePartial`, `resolvePhysics` | Exact `sin(atan(g))`/`cos(atan(g))`; `ftpToCp(ftp) = Math.round(ftp / 0.95)`; keeps `totalTimeSec` as climb sum while exposing `climbs[].pacingSplits` (altitude-tapered 3-sector splits), `climbs[].tierGuidance` (`singleClimbTtOrPr` `max_effort` vs `multiClimbGranfondo` `race`), and optional `estimatedTotalRouteTimeSec` when `totalDistanceKm` exceeds climbs |
| `src/gpxParser.ts` | Zero-DOM XML scanner, elevation smoothing, climb detection, 3-sector elevation sampling, route-coupled fueling | `parseGpxSafe`, `analyzeRouteGpx`, `smoothElevationAdvanced`, `detectClimbsFromPoints`, `computeRouteElevationGain`, `GpxSecurityError`, `PayloadTooLargeError` | Strips comments/CDATA, blocks DTD/XXE/entities, caps distinct point-tag prefixes (`<= 8`), reads direct-child `<ele>`, backfills leading missing `<ele>`, accepts `.fit`/`.tcx` `elevationProfile`, feeds smoothed 3-sector elevations into `climbs[].pacingSplits`, `<= 2 MB`, `<= 50k` raw pts, `<= 4k` analyzed pts, `5 s` Node/local guard (Workers enforces `cpu_ms = 500`) |
| `src/fueling.ts` | Dual-transporter CHO oxidation, sweat rate, EAH-safe fluid ceiling, sodium, caffeine, GI distress score | `calculateFuelingPlan`, `estimateSweatRateLPerH` | Fluid `<= min(950 mL/h, floor(0.85 × sweat rate))`; `"avoid"` caffeine returns `null`; smooth `18-22 °C`, `20-28 °C`, and `22-30 °C` ramps; split-dose caffeine note above `200 mg` |
| `src/physiology.ts` | 6 calculators: `zones`, `climb_vam`, `cp_wprime`, `substrate_fatmax`, `load_tss`, `altitude_adjustment` | `calculateCyclingPhysiology` | Power-space 2P/Morton-3P fits with single-ride lower-bound & anti-double-discount safety (`effortSource`, `knownFtpWatts`/`knownCpWatts`, `estimatedFtpWatts`, `isLowerBoundOnly`, `canonical2To30MinFit`, and always-present `recommendedPacingBaseline` enforcing `CP >= FTP`); bidirectional `climb_vam` with `acclimatized`, decoupled `waterMassKg`, and heat/altitude flags; canonical 30-sample NP (`wattsSamples`, optional pre-computed `normalizedPowerWatts`, `variabilityIndex`); consistency `caveats[]` |
| `src/trainingPlan.ts` | Periodized 1-12 week plan generator, 44 Coggan-normalized workouts, Banister PMC, 10-invariant validator | `generateTrainingPlan`, `getTrainingWorkoutCatalog`, `classifyAthleteLevel`, `RIDER_PROFILES`, `READINESS_STATES`, `MESOCYCLE_TYPES`, `ATHLETE_LEVELS` | Weekday caps (with shortfall warnings across top `trainingDaysPerWeek` days), `>= 48 h` cross-week HIT gap, zero HIT in recovery weeks, CTL step-down targeting `<= +8.0/wk` (warning above `+8.5/wk`) |

## 4. Limits and Protocol Details

- **HTTP envelope vs GPX payload:** `MAX_REQUEST_BYTES` is `3,000,000` bytes (`3 MB`, returns HTTP `413` before parsing). `MAX_GPX_BYTES` is `2,000,000` UTF-8 bytes (`2 MB`, returns HTTP `200` with tool `isError: true`). The 1 MB headroom covers JSON escaping inside JSON-RPC payloads.
- **Dual-era & legacy handshake compatibility:** `2026-07-28` clients send `MCP-Protocol-Version`, `Mcp-Method`, and `Mcp-Name` headers (mismatches return `-32020`), discover capabilities via `server/discover`, and receive `resultType: "complete"`, `ttlMs`, and `cacheScope`. Legacy `2025-11-25` clients use `initialize` and omit modern fields. Pre-Nov-2025 Streamable HTTP clients and directory probes requesting `2025-06-18`, `2025-03-26`, or `2024-11-05` are accepted under the `2025-11-25` wire era (echoing the requested compatible `protocolVersion` in `initialize`, omitting modern fields, rejecting `server/discover` with `-32022` and `Mcp-Method`/`Mcp-Name` with `-32020`, and recording `mcpEra = "2025-11-25"` in WAE telemetry).
- **Caching & Discovery:** `POST` JSON-RPC responses emit `Cache-Control: no-store`. Static `GET`/`HEAD` routes (`/health`, `/`, `/llms.txt`, `/llms-full.txt`, `/icons/icon.svg`, `/icons/icon-{48,96,512}.png`, `/favicon.ico`, `/favicon.svg`, `/apple-touch-icon.png`) use public edge caching (`HEAD` returns matching headers and `Content-Length` with an empty body; `0` WAE telemetry writes). `/` and `/health` emit `Link: </llms.txt>; rel="describedby"` per `llmstxt.org` v2.1, and `serverInfo.icons` advertises the Aero V mark per MCP SEP-973 across both protocol eras.
- **Rate limiting:** Ephemeral in-isolate buckets run before reading the body, with expired-first LRU eviction above `10,000` entries. Cloudflare `RL_GENERAL` / `RL_GPX` bindings enforce approximate per-PoP limits when deployed.

## 5. Schema and Portability Rules

1. **Single source of truth:** Define schemas in `src/tools.ts` and keep all 10 files in `schemas/*.schema.json` synchronized (JSON Schema Draft 2020-12, `additionalProperties: false` on closed objects, 100% top-level `inputSchema`/`outputSchema` description coverage, and conjunctive root `required: ["mode"]` + 45 top-level `properties` alongside 6 strict `oneOf` branches on `calculate_cycling_physiology`).
2. **Zero Node.js or SDK dependencies in `src/`:** `wrangler.toml` sets `compatibility_flags = ["no_nodejs_compat", "no_nodejs_compat_v2"]` and `[limits]` (`cpu_ms = 500`, `subrequests = 10`).
3. **Pure erasable TypeScript:** Runs under `Node >= 22.18` native type-stripping (no `enum`, `namespace`, or constructor parameter properties).
4. **Factual schema descriptions & 4 Agent Skills:** Keep coaching workflows, 6-intent orchestration, and Base/Advanced Progressive Disclosure formatting in conditional `rules/vivaldi-cycling.md` (`trigger: model_decision`) and the 4 AAIF Agent Skills (`skills/cycling-race-pacing/`, `skills/endurance-fueling/`, `skills/cycling-training-plan/`, `skills/cycling-performance-analysis/`); keep all plugin MCP server keys at `"physics"` (`mcp.json`, `mcp_config.json`, `.claude-plugin/plugin.json`, `gemini-extension.json`) for 64-char tool-name headroom, and exclude `override`/`overrides` from schema `description` fields.
5. **Automated gates:** `scripts/check-clean.mjs` checks portability, 10 schemas, 4 skills, 5 tools, forbidden tokens, and secrets; `scripts/validate-okf.mjs` checks the OKF v0.3 `knowledge/` bundle (5 concept cards + 5 `Attested Computation` contracts, `human-actors=0`).

## 6. Local Validation

```bash
npm ci
npm run validate
npm run check:bundle
```

`npm run validate` runs 5 sequential gates:
1. `npm run typecheck` (`tsc -p tsconfig.json --noEmit`).
2. `npm run check:portable` (`scripts/check-clean.mjs`).
3. `npm run check:plugin-bundle` (`scripts/sync-claude-plugin-bundle.mjs --check`): fails when generated `plugins/vivaldi-cycling/` drifts from its root sources.
4. `npm run validate:okf` (`scripts/validate-okf.mjs`).
5. `npm test` (`node --test tests/*.test.ts`): unit tests, synthetic route parity, a 500-case pacing grid check, multi-tool simulations, security/edge tests, and randomized property tests.
