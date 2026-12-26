# Architecture — Vivaldi Cycling MCP Server

A single stateless Cloudflare Worker exposes pure, zero-dependency cycling science engines over Streamable HTTP. No database, no OAuth, no user accounts, no Node.js built-ins inside `src/`.

## 1. Decoupled Surfaces

The evergreen scientific core ships separately from the seasonal race calendar so model updates never wait on event data.

```mermaid
flowchart LR
  Client["AI Client\n(Claude, ChatGPT, Antigravity, Cursor)"] --> Worker["Cloudflare Worker\nsrc/index.ts"]
  Worker --> Sec["security.ts\nCORS · Origin · 3 MB cap · 60 rpm"]
  Sec --> Rpc["mcpHandler.ts\n2026-07-28 & 2025-11-25 JSON-RPC"]
  Rpc --> P["/physics/mcp (V1 Default — 5 tools)\noptimize_climb_pacing\nanalyze_route_gpx\ncalculate_fueling_plan\ncalculate_cycling_physiology\ngenerate_training_plan"]
  Rpc --> T["/training/mcp (1 tool)\ngenerate_training_plan"]
  Rpc --> C["/calendar/mcp (2 tools — Phase 2)\nsearch · fetch\n+ optional 6h CALENDAR_FEED_URL cache"]
  Rpc --> D["/mcp (default)\ncontrolled by MCP_DEFAULT_SURFACE"]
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
  Edge->>Edge: Check method (POST/OPTIONS), Origin, size (<=3 MB), rate limit (60 rpm/hashed IP)
  Edge->>RPC: Forward parsed body + surface
  RPC->>RPC: Validate protocol era (2026-07-28 or 2025-11-25) & headers
  RPC->>Tools: executeToolCall(name, args)
  Tools->>Tools: Strict schema validation + surface allowlist
  Tools->>Engine: Pure deterministic calculation (in-memory only)
  Engine-->>Tools: Output + assumptionsUsed + defaultsApplied + safetyDisclaimer
  Tools-->>RPC: structuredContent + JSON text block
  RPC-->>Client: HTTP 200 JSON-RPC result (zero payload logging)
```

## 3. Source Module Map (`src/`)

| File | Responsibility | Key Exports | Hard Invariants |
| --- | --- | --- | --- |
| `src/index.ts` | Worker `fetch` router, discovery JSON (`/`), health, challenge route | `handleRequest`, default export | `GET /` returns `primaryLaunchEndpoint: "/physics/mcp"`; `GET/DELETE` on MCP paths return `405` |
| `src/security.ts` | Origin allowlist, CORS, body cap, ephemeral hashed-IP rate limiter, log clipping | `checkOrigin`, `checkRateLimit`, `clipDiagnosticSample` | Never logs request bodies, GPX XML, athlete metrics, or raw IPs |
| `src/mcpHandler.ts` | Dual-era stateless Streamable HTTP JSON-RPC 2.0 handler | `handleMcpRequest` | Supports `2026-07-28` (`server/discover`, `_meta`) and `2025-11-25` (`initialize`); never emits retired `-32002`/`-32042` |
| `src/tools.ts` | Canonical tool registry, JSON Schemas (Draft 2020-12), surface filtering, runtime validation | `TOOL_DEFINITIONS`, `executeToolCall`, `getToolsForSurface` | `readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: false`; zero `override(s)` in descriptions |
| `src/types.ts` | Shared constants, bike/surface presets, bounds, bilingual disclaimers | `BIKE_PROFILES`, `ROAD_SURFACE_CRR`, `SAFETY_DISCLAIMERS` | `DP_MIN_WPRIME_J = 2000`, `MAX_GPX_BYTES = 2_000_000`, `MAX_TSS = 700` |
| `src/physics.ts` | Force balance, humid air density, hypoxia/heat factors, Skiba W′ balance, DP optimizer, valley transitions | `optimizeClimbPacing`, `solveVelocityFromPower`, `calculateAirDensity`, `dpOptimizePartial` | Exact `sin(atan(g))`/`cos(atan(g))`; `ftpToCp(ftp) = Math.round(ftp / 0.95)`; Pass 1/2/3 share `effectiveCp` & `computeInterClimbTransition` |
| `src/gpxParser.ts` | Zero-DOM hardened XML parser, elevation smoothing, climb detection, route-coupled fueling | `parseGpxSafe`, `analyzeRouteGpx`, `GpxSecurityError`, `PayloadTooLargeError` | Rejects DTD/XXE/external entities/control chars; `<= 2 MB`, `<= 50k` raw pts, `<= 4k` output pts; `5 s` CPU budget |
| `src/fueling.ts` | Dual-transporter CHO oxidation, sweat rate, EAH-safe fluid cap, sodium, caffeine, GI risk | `calculateFuelingPlan` | Fluid target `<= min(950 mL/h, 85% sweat)`; `caffeineSensitivity: "avoid"` returns `null` |
| `src/physiology.ts` | 6 calculators: `zones`, `climb_vam`, `cp_wprime`, `substrate_fatmax`, `load_tss`, `altitude_adjustment` | `calculateCyclingPhysiology` | Power-space 2P/Morton-3P fits; bidirectional `climb_vam`; canonical NP (30-sample window) |
| `src/trainingPlan.ts` | Periodized 1–12 week plan generator (v2), 44 Coggan-exact workouts, Banister PMC, 10-invariant auditor | `generateTrainingPlan`, `getTrainingWorkoutCatalog`, `classifyAthleteLevel` | Hard day caps, `>= 48 h` cross-week HIT gap, zero HIT in recovery weeks, `CTL` ramp `<= +8.5/wk` |
| `src/catalog.ts` | Decoupled seasonal Granfondo directory (`search` / `fetch`), optional 6h feed refresh | `searchEvents`, `fetchEvent`, `refreshCalendarFeed` | Zero restricted-publisher events (EU 2019/790), zero raw GPX redistribution, non-empty canonical URLs |

## 4. Schema & Hygiene Workflow

1. **Edit tool contracts only in `src/tools.ts`** and keep all 14 files in `schemas/*.schema.json` synchronized (every input/output schema uses `additionalProperties: false` on closed objects).
2. **Never use Node built-ins or external SDK imports in `src/*.ts`.** The Worker must bundle with zero runtime dependencies.
3. **Never add legacy brand names or internal backend references.** `scripts/check-clean.mjs` enforces this automatically on every run.
4. **Never write `override` / `overrides` inside schema `description` strings** (prompt-injection scanners flag that term).
5. **Use erasable TypeScript syntax only** (`Node >= 22.18` native type-stripping): no `enum`, no `namespace`, no constructor parameter properties.

## 5. One-Command Validation Loop

```bash
cd apps/vivaldi-mcp
npm run validate
```

`validate` executes three sequential gates:
1. `npm run typecheck` — strict `tsc --noEmit` check.
2. `npm run check:portable` — runs `scripts/check-clean.mjs` (dead-brand ban, edge portability, open-shell cleanliness, 14 JSON schema validity, zero `override(s)` in descriptions).
3. `npm test` — runs `node --test tests/*.test.ts` (unit tests, real 72-GPX corpus & 51 Golden Capture parity, 500-case pacing grid, multi-tool simulations, and 160-trial PRNG fuzz suite).

For active editing, use `npm run test:watch`.

## 6. Hard Runtime Constraints

- **Zero storage:** no KV, D1, R2, or Durable Objects required. Only `catalog.ts` holds an optional ephemeral in-isolate snapshot cache when `CALENDAR_FEED_URL` is configured.
- **Zero auth on V1:** stateless calculator design keeps GDPR, EU AI Act, and marketplace review friction minimal.
- **Always explain defaults:** every engine returns `assumptionsUsed` and `defaultsApplied` so calling agents know when to ask the rider for altitude, temperature, wind, bike, or road surface.
