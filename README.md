# Vivaldi Cycling MCP

Stateless, deterministic cycling physics, climb pacing, GPX analysis, endurance fueling, physiology calculators, and periodized training plans over Streamable HTTP MCP. Built with zero runtime dependencies in pure erasable TypeScript for Cloudflare Workers, under Apache-2.0.

![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)
![MCP Spec: 2026-07-28 + 2025-11-25](https://img.shields.io/badge/MCP-2026--07--28%20%7C%202025--11--25-0f766e.svg)
![Node.js >= 22.18](https://img.shields.io/badge/node-%3E%3D22.18-339933.svg)
![Status: Pre-launch](https://img.shields.io/badge/status-pre--launch-d97706.svg)

> This repository covers only the deterministic cycling physics, GPX, fueling, physiology, and training-plan engine. Any race calendar is maintained separately. Pre-launch status: local execution and CI work today; hosted endpoints (`https://mcp.vivaldi-cycling.app/*`) go live after deployment.

## Architecture

```mermaid
flowchart LR
  Clients["AI Clients\nClaude · ChatGPT · Codex\nGemini CLI · Cursor · Antigravity"] --> Worker["Cloudflare Worker\nStreamable HTTP\nMCP 2026-07-28 + 2025-11-25"]
  Skills["Agent Skills\nskills/*/SKILL.md\nrules/AGENTS.md"] -.-> Clients
  Worker --> P["/physics/mcp (5 tools)\noptimize_climb_pacing\nanalyze_route_gpx\ncalculate_fueling_plan\ncalculate_cycling_physiology\ngenerate_training_plan"]
  Worker --> T["/training/mcp (1 tool)\ngenerate_training_plan"]
```

`/mcp` defaults to `physics` (configurable via `MCP_DEFAULT_SURFACE`). Every calculation runs in memory and discards inputs immediately after returning a response.

## Quickstart

### Run and Verify Locally

Requires **Node.js 22.18.0 or newer**.

```bash
git clone https://github.com/manuelec/vivaldi-cycling-mcp.git
cd vivaldi-cycling-mcp
npm ci
npm run validate      # typecheck + check:portable + validate:okf + tests
npm run check:bundle  # Wrangler dry-run bundle check (< 1 MB)
```

### Connect via Remote Streamable HTTP

Once deployed, connect without API keys or OAuth:

- **Primary engine (5 tools):** `https://mcp.vivaldi-cycling.app/physics/mcp`
- **Training-plan-only (1 tool):** `https://mcp.vivaldi-cycling.app/training/mcp`
- **Default alias (5 tools):** `https://mcp.vivaldi-cycling.app/mcp`

| Client | Configuration |
| --- | --- |
| **Claude Connectors** | Custom connector URL `https://mcp.vivaldi-cycling.app/physics/mcp`, Authentication **None**. |
| **Claude Code** | Register via `.claude-plugin/marketplace.json` or `.claude-plugin/plugin.json`. |
| **ChatGPT / OpenAI Codex** | Load `.codex-plugin/plugin.json`, `mcp.json`, and `skills/`. |
| **Cursor** | Uses `.cursor-plugin/plugin.json`, `plugin.json`, and `mcp.json`. |
| **Google Antigravity** | Uses `.antigravity-plugin/plugin.json` and `mcp_config.json`. |
| **Gemini CLI** | Uses `gemini-extension.json`. |

Generic MCP configuration (`mcp.json`):

```json
{
  "mcpServers": {
    "vivaldi-cycling": {
      "type": "streamable-http",
      "url": "https://mcp.vivaldi-cycling.app/physics/mcp"
    }
  }
}
```

*(For VS Code `.vscode/mcp.json`, use `"servers"` with `"type": "http"`.)*

MCP Registry metadata lives in `server.json` (`io.github.manuelec/vivaldi-cycling-mcp`, schema `2025-12-11`).

## Tool Contracts (5 Tools)

All 5 tools are deterministic, stateless, `<= 64` characters, and annotated with `readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, and `openWorldHint: false`. Closed objects declare `additionalProperties: false` (JSON Schema Draft 2020-12): malformed arguments or unknown keys return HTTP `400` JSON-RPC `-32602`, while domain/GPX runtime limits and safety rejections return HTTP `200` with `isError: true`.

| Tool | Endpoint(s) | Key Inputs | Key Outputs | Key Behavior & Limits |
| --- | --- | --- | --- | --- |
| `optimize_climb_pacing` | `/physics/mcp` | `athlete` (`ftpWatts`, `weightKg`, optional `cpWatts`, `wPrimeJ`), `climbs[]` or `lengthKm`/`gainM`, `intent`, optional `totalDistanceKm`, `environment` (ambient `tempC`, `humidityPct`, QFE `barometricPressureHpa`, `windMs`, `windYawDeg`), `equipment`, `draftFactor`, `applyAltitudePhysiology`, `applyHeatPenalty` | Per-climb `efforts` (`comfort`, `tempo`, `race`, `max_effort`), `raceReserve`, `totalTimeSec`, `totalClimbTimeSec`, optional `estimatedNonClimbDistanceKm` / `estimatedNonClimbTimeSec` / `estimatedTotalRouteTimeSec`, `sensitivityHints`, `defaultsApplied`, `assumptionsUsed` | `totalTimeSec` is climb-time sum. Pass `estimatedTotalRouteTimeSec / 60` (when present) into `calculate_fueling_plan`. DP `max_effort` keeps a `2,000 J` W′ reserve floor. |
| `analyze_route_gpx` | `/physics/mcp` | `athlete`, **either** `gpxXml` (`<= 2 MB` UTF-8) **or** `elevationProfile[]`, optional `climbPreset` (`more_climbs` / `major_climbs`), `intent`, `environment`, `equipment`, `draftFactor`, `applyAltitudePhysiology`, `applyHeatPenalty`, `choToleranceGPerH` | `routeSummary`, `climbs`, `fuelingEstimate` (coupled via distance-weighted mean elevation), merged `defaultsApplied`, `assumptionsUsed`, `sensitivityHints` | `3 MB` HTTP JSON-RPC envelope (`413`); `2 MB` GPX XML limit (`isError: true`). Blocks DTD/XXE/entities; ignores XML comments and CDATA. |
| `calculate_fueling_plan` | `/physics/mcp` | `durationMinutes` (`15-1440`), `weightKg` (`35-160`), optional `scenario` or `intensityFactor`, `choToleranceGPerH` (`30-120`), `tempC`, `humidityPct`, `altitudeM`, `sweatRateLPerH`, `sweatSodiumMgPerL`, `includeCaffeine`, `caffeineSensitivity` | `choGPerH`, `glucoseFructoseRatio` (`none`, `1:0`, `2:1`, `1:0.8`), `sweatRateLPerH`, `fluidMlPerH`, `eahSafetyCapMlPerH`, `sodiumMgPerH`, `caffeinePlan` (`null` if `"avoid"`), `giDistressRisk`, reconciled `scheduleBlocks[]` | Fluid capped at `min(950 mL/h, floor(0.85 × sweat rate))`. Sodium assumes `900 mg/L` default (`400-1,800 mg/L` range), capped for low-sweat riders. Split-dose caffeine note above `200 mg`. |
| `calculate_cycling_physiology` | `/physics/mcp` | `mode` (`zones`, `climb_vam`, `cp_wprime`, `substrate_fatmax`, `load_tss`, `altitude_adjustment`) plus mode-specific fields | Coggan/Tanaka/Karvonen zones, bidirectional climb time or watts + `heatFactor`, power-space `cpWatts`/`wPrimeJ`/`r2Power`/`seeWatts`, FatMax/crossover, NP/TSS/`hrTSS` (cap `700`), altitude factor, `caveats[]` | `climb_vam` decouples `waterMassKg` (`1.2 kg` default) from `gearMassKg` and applies heat penalty when enabled. Emits caveats for contradictory HR inputs, `r2Power < 0.7`, extreme watts/VO₂max, or sample mismatch. |
| `generate_training_plan` | `/physics/mcp`, `/training/mcp` | `athlete` (`ftpWatts`, `weightKg`, optional `cpWatts`, `currentCtl`, `currentAtl`, `riderProfile`, `readinessState`), `goal` (`mesocycleType`, `numWeeks` `1..12`, `mode`: `hours` or `tss`), `schedule` (`availableDays[7]`, optional caps) | Block-exact workouts (`pctFtpLow-pctFtpHigh`, watts, IF, TSS), weekly `zoneDistributionPct`, `projectedPmcEnd`, `summary.effectiveMesocycle`, `adjustmentsApplied`, 10-invariant `validation` | Enforces weekday caps (with shortfall warnings), `>= 48 h` cross-week HIT gap, zero HIT in recovery weeks, `TSB < -25` deload, and hydration hints capped at `min(950 mL/h, 85% sweat rate)`. |

## Worked Example (`optimize_climb_pacing`)

Passo dello Stelvio from Prato (`24.3 km`, `1,808 m` gain, `950 m` start, `280 W` FTP, `70 kg`, `16 °C` ambient at altitude, `55%` RH, `race_road_drops`, `race` intent):

```json
{
  "athlete": { "ftpWatts": 280, "weightKg": 70 },
  "climbs": [
    {
      "name": "Passo dello Stelvio (Prato)",
      "lengthKm": 24.3,
      "gainM": 1808,
      "startElevationM": 950
    }
  ],
  "intent": "race",
  "environment": { "tempC": 16, "humidityPct": 55 },
  "equipment": { "bikeProfile": "race_road_drops", "roadSurface": "standard_road_tarmac" }
}
```

Key output fields from `optimizeClimbPacing()` in `src/physics.ts`:

```json
{
  "athleteSummary": { "ftpWatts": 280, "cpWatts": 295, "wPrimeJ": 20000, "weightKg": 70, "totalMassKg": 80.1, "wkg": 4 },
  "intent": "race",
  "totalTimeSec": 6529,
  "totalTimeLabel": "1:48:49",
  "totalClimbTimeSec": 6529,
  "climbs": [
    {
      "index": 1,
      "name": "Passo dello Stelvio (Prato)",
      "avgGradientPct": 7.44,
      "category": "HC",
      "effectiveMidAltitudeM": 1854,
      "effectiveCpW": 266,
      "altitudeFactor": 0.902,
      "heatFactor": 1,
      "airDensityKgM3": 0.971,
      "recommendedTargetW": 242,
      "recommendedTimeSec": 6529,
      "recommendedTimeLabel": "1:48:49",
      "efforts": {
        "comfort": { "targetPowerW": 207, "percentFtp": 74, "timeSeconds": 7570, "timeLabel": "2:06:10" },
        "tempo": { "targetPowerW": 225, "percentFtp": 80, "timeSeconds": 6993, "timeLabel": "1:56:33" },
        "race": { "targetPowerW": 242, "percentFtp": 86, "timeSeconds": 6529, "timeLabel": "1:48:49" },
        "max_effort": { "targetPowerW": 269, "percentFtp": 96, "wPrimeUsageJ": 17962, "timeSeconds": 5913, "timeLabel": "1:38:33" }
      }
    }
  ],
  "sensitivityHints": [
    {
      "parameter": "draftFactor",
      "defaultUsed": "1.00 (solo)",
      "alternativeTested": "0.65 (small group)",
      "timeDeltaSec": -70,
      "timeDeltaPct": -1.07,
      "message": "Drafting in a small group saves 70s (1.07%) on aerodynamic drag."
    }
  ]
}
```

Example prompts:

- *"Pace a 14 km climb gaining 980 m starting at 1,100 m. 260 W FTP, 72 kg, endurance bike on rough chipseal, 24 °C, 3 m/s headwind."*
- *"Plan carbs, fluids, sodium, and caffeine for a 5-hour granfondo at 0.78 IF for a 68 kg rider in 28 °C heat, 70% humidity, 75 g/h gut tolerance."*
- *"Build a 4-week polarized cycling plan for 260 W FTP, 72 kg, 8 h/week across 5 days with 75-minute weekday caps."*

## Agent Skills and Knowledge Bundle

- `skills/cycling-race-pacing/SKILL.md`: metric conversions, altitude/wind/surface clarification, `references/presets-and-errors.md`, `evals/eval_queries.json`, and `estimatedTotalRouteTimeSec` fueling handoff.
- `skills/endurance-fueling/SKILL.md`: gut tolerance, `400-1,800 mg/L` sweat sodium range, `200 mg` caffeine split guidance, `references/ratios-and-safety.md`, `evals/eval_queries.json`, and EAH safety.
- `skills/cycling-training-plan/SKILL.md`: intake, exact block fidelity, `references/intake-and-debugging.md`, `evals/eval_queries.json`, shortfall warnings, and hydration cap alignment.
- `knowledge/index.md`: Open Knowledge Format (**OKF v0.3**) bundle with 4 concept cards, verified citations, and 5 `type: Attested Computation` contracts (`process:vivaldi-mcp-ci`, `machine-confirmed`; runtime receipt attesters deferred to Phase 2).
- `rules/AGENTS.md`: athlete-facing coaching voice, parameter transparency, unit conversions, and safety boundaries. Maintainer rules live in `CONTRIBUTING.md` instead of a root `AGENTS.md` so plugin installs never inject contributor instructions into athlete chats.

## Verification

```bash
npm run validate      # tsc --noEmit + scripts/check-clean.mjs + scripts/validate-okf.mjs + node --test
npm run check:bundle  # wrangler deploy --dry-run
```

CI (`.github/workflows/ci.yml`) enforces TypeScript checking, zero runtime dependency portability, 10 JSON Schema checks, secret/hygiene scanning, OKF v0.3 validation, synthetic route parity, a 500-case pacing grid check, multi-tool simulations, edge security tests, `< 1 MB` Worker bundle size, and `npm audit --audit-level=high`.

## Standards

Adopted in v1.0: Open Knowledge Format **OKF v0.3** (`knowledge/`), GPX 1.1, JSON Schema Draft 2020-12, MCP `2026-07-28` + `2025-11-25`, MCP Registry `2025-12-11`, Agent Skills (`agentskills.io`, stewarded by AAIF), and Apache-2.0. See [docs/ADR-001-okf-and-standards.md](docs/ADR-001-okf-and-standards.md) for rationale, Phase 2 workout export formats, and the TypeScript `5.9.3` hold policy.

## Limitations and Safety Disclaimer

- **Non-medical scope:** Inputs (mass, FTP, HR thresholds, age, sweat rate) are user-supplied athletic performance parameters, processed statelessly and discarded. Outputs are educational sports-science estimates, not medical advice, diagnosis, cardiac clearance, or clinical nutrition prescriptions.
- **Hydration safety:** Over-drinking plain water can cause exercise-associated hyponatremia (EAH). Fluid targets are capped at `min(950 mL/h, 85% sweat rate)`; drink to thirst and verify personal sweat rates in training.
- **Red flags:** Stop exercising and seek medical care for chest pain, dizziness, fainting, confusion, vomiting, fever, or unusual swelling.
- **Out of scope in v1.0:** Solar radiation, deep-wheel yaw polars, corner braking inertia, individual hypoxia/heat genetics, live weather APIs, user accounts, and external activity-platform integrations.

## Documentation

- [docs/README.md](docs/README.md): Full index
- [knowledge/index.md](knowledge/index.md): OKF v0.3 bundle and `Attested Computation` contracts
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): Endpoints, request lifecycle, module map, limits
- [docs/FORMULAS_AND_FRAMEWORKS.md](docs/FORMULAS_AND_FRAMEWORKS.md): Equations, power-share chart, presets
- [docs/SCIENCE_AND_REFERENCES.md](docs/SCIENCE_AND_REFERENCES.md): Sensitivity analysis, fueling spec, 40 verified references
- [docs/ADR-001-okf-and-standards.md](docs/ADR-001-okf-and-standards.md): OKF v0.3, Agent Skills, Phase 2 exports, TS policy

## Roadmap

- **Phase 2 workout exporters:** Pure-TS plain-text ZWO XML, MRC/ERG, and Intervals.icu workout syntax derived from `generate_training_plan` blocks.
- **Physiology extensions:** Optional `OmPD` omni-domain power curve, collapsed-W′ detection, and personalized bi-exponential τ_W′ recovery.
- **Compiler evaluation (Q1 2027):** Re-evaluate TypeScript `7.1.x`/`7.2` once ecosystem tooling stabilizes.

## Governance and License

- [CONTRIBUTING.md](CONTRIBUTING.md) (Apache-2.0 Section 5 inbound=outbound, optional DCO 1.1 sign-off) and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) (Contributor Covenant 2.1).
- [CHANGELOG.md](CHANGELOG.md), [SECURITY.md](SECURITY.md) (`vivaldi.cycling@gmail.com`), [PRIVACY.md](PRIVACY.md).
- Licensed under **Apache License 2.0** ([LICENSE](LICENSE)). Trademarks (`Vivaldi Cycling`) are reserved under Section 6; hosted service operations (`vivaldi-cycling.app`, `mcp.vivaldi-cycling.app`) remain separate ([NOTICE](NOTICE)).
