# Vivaldi Cycling MCP

Honest, repeatable cycling math instead of guessed watts and generic fueling advice. Connect it to Claude, ChatGPT, Codex, Cursor, or Antigravity to pace climbs, analyze GPX routes, plan hourly nutrition, calculate training zones, or build a periodized training plan.

**Apache-2.0** · **No login, no API key, no database, no tracking** · **MCP 2026-07-28 + 2025-11-25** · **Node.js >= 22.18**

Every request runs statelessly in memory on Cloudflare Workers with zero runtime dependencies. Your numbers are discarded the moment the response leaves the server.

> **Scope note:** This repository contains only the deterministic cycling physics, GPX, fueling, physiology, and training-plan engine. Any race calendar lives in a separate project.

## What You Can Ask Right Away

- *"Pace a 14 km climb gaining 980 m starting at 1,100 m. 260 W FTP, 72 kg, endurance bike on rough chipseal, 24 °C, 3 m/s headwind."*
- *"Plan carbs, fluids, sodium, and caffeine for a 5-hour granfondo at 0.78 IF for a 68 kg rider in 28 °C heat, 70% humidity, 75 g/h gut tolerance."*
- *"Build a 4-week polarized cycling plan for 260 W FTP, 72 kg, 8 h/week across 5 days with 75-minute weekday caps."*

## What It Includes

- **Climb pacing:** realistic comfort, tempo, race, and max-effort watts and finish times adjusted for altitude, heat, air pressure, wind, road surface, bike profile, and drafting.
- **GPX route analysis:** detects climbs from a GPX file (up to 2 MB) or compact elevation profile, estimates full-route pacing, and hands total duration straight into fueling.
- **Endurance fueling:** hourly carbs (`none`, `1:0`, `2:1`, `1:0.8`), sweat rate, sodium range, split-dose caffeine above `200 mg`, GI risk, and hyponatremia (EAH) fluid caps.
- **Physiology calculators:** Coggan/Tanaka/Karvonen zones, bidirectional climb VAM/watts, 2-parameter and 3-parameter CP/W′, FatMax/crossover, NP/TSS/`hrTSS`, and altitude power scaling.
- **Training plans:** 1–12 week structured plans respecting weekday caps, recovery weeks, `>= 48 h` spacing between hard days, and automatic fatigue deloads when `TSB < -25`.

## Safety and Scope Limits

- **Not medical advice:** Weight, FTP, heart rate, age, and sweat rate are user-supplied performance inputs, processed statelessly and discarded. Outputs are educational sports-science estimates, not medical diagnosis, cardiac clearance, or clinical prescriptions.
- **Hydration safety:** Drinking too much plain water can cause exercise-associated hyponatremia (EAH). Fluid targets are capped at `min(950 mL/h, 85% sweat rate)`; drink to thirst and test your sweat rate in training.
- **Stop and get medical help** for chest pain, dizziness, fainting, confusion, vomiting, fever, or unusual swelling.
- **Not modeled in v1.0:** Solar radiation, deep-wheel yaw polars, corner braking inertia, individual hypoxia/heat genetics, live weather APIs, accounts, or third-party activity platforms.

## Connect Your AI Client

Connect over Streamable HTTP with **No authentication**:

- **Full engine (5 tools):** `https://mcp.vivaldi-cycling.app/physics/mcp`
- **Training plans only (1 tool):** `https://mcp.vivaldi-cycling.app/training/mcp`
- **Default alias (5 tools):** `https://mcp.vivaldi-cycling.app/mcp`

In Claude Code, install directly from this repository's marketplace manifest:

```bash
/plugin install vivaldi-cycling --marketplace manuelec/vivaldi-cycling-mcp
```

| Client | Where config lives |
| --- | --- |
| **Claude Connectors** | Custom connector URL `https://mcp.vivaldi-cycling.app/physics/mcp`, Authentication **None**. |
| **Claude Code** | `.claude-plugin/marketplace.json` and `.claude-plugin/plugin.json` |
| **ChatGPT / OpenAI Codex** | `.codex-plugin/plugin.json`, `mcp.json`, and `skills/` |
| **Cursor** | `.cursor-plugin/plugin.json`, `plugin.json`, and `mcp.json` |
| **Google Antigravity** | `.antigravity-plugin/plugin.json` and `mcp_config.json` |
| **Gemini CLI** | `gemini-extension.json` |

---

## For Developers & Contributors

### Architecture

```mermaid
flowchart LR
  Clients["AI Clients\nClaude · ChatGPT · Codex\nGemini CLI · Cursor · Antigravity"] --> Worker["Cloudflare Worker\nStreamable HTTP\nMCP 2026-07-28 + 2025-11-25"]
  Skills["Agent Skills\nskills/*/SKILL.md\nrules/AGENTS.md"] -.-> Clients
  Worker --> P["/physics/mcp (5 tools)\noptimize_climb_pacing\nanalyze_route_gpx\ncalculate_fueling_plan\ncalculate_cycling_physiology\ngenerate_training_plan"]
  Worker --> T["/training/mcp (1 tool)\ngenerate_training_plan"]
```

`/mcp` defaults to `physics` (configurable via `MCP_DEFAULT_SURFACE`).

### Run and Test Locally

Requires **Node.js 22.18.0 or newer**.

```bash
git clone https://github.com/manuelec/vivaldi-cycling-mcp.git
cd vivaldi-cycling-mcp
npm ci
npm run validate      # typecheck + check:portable + validate:okf + tests
npm run check:bundle  # Wrangler dry-run bundle check (< 1 MB)
```

Generic `mcp.json` snippet:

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

*(For VS Code `.vscode/mcp.json`, use `"servers"` with `"type": "http"`. MCP Registry metadata is in `server.json` under `io.github.manuelec/vivaldi-cycling-mcp`.)*

### Tool Reference (5 Deterministic Tools)

Every tool is deterministic, read-only, idempotent, and stateless (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: false`). Closed objects declare `additionalProperties: false` (JSON Schema Draft 2020-12): bad arguments or unknown keys return HTTP `400` (`-32602`), while domain/GPX runtime limits return HTTP `200` with `isError: true`.

| Tool | Endpoint(s) | Main Inputs | Main Outputs | Notes |
| --- | --- | --- | --- | --- |
| `optimize_climb_pacing` | `/physics/mcp` | `athlete`, `climbs[]` (or `lengthKm`/`gainM`), `intent`, optional `totalDistanceKm`, `environment` (ambient `tempC`, `humidityPct`, QFE `barometricPressureHpa`, `windMs`, `windYawDeg`), `equipment`, `draftFactor`, altitude/heat toggles | Per-climb `efforts` (`comfort`, `tempo`, `race`, `max_effort`), `raceReserve`, `totalTimeSec`, `totalClimbTimeSec`, optional transit times (`estimatedTotalRouteTimeSec`), `sensitivityHints`, `defaultsApplied`, `assumptionsUsed` | Pass `estimatedTotalRouteTimeSec / 60` into `calculate_fueling_plan`. DP `max_effort` keeps a `2,000 J` W′ reserve floor. |
| `analyze_route_gpx` | `/physics/mcp` | `athlete`, **either** `gpxXml` (`<= 2 MB` UTF-8) **or** `elevationProfile[]`, optional `climbPreset`, `intent`, `environment`, `equipment`, `draftFactor`, toggles, `choToleranceGPerH` | `routeSummary`, `climbs`, coupled `fuelingEstimate`, merged defaults, assumptions, and sensitivity hints | `3 MB` HTTP envelope (`413`); `2 MB` GPX limit (`isError: true`). Blocks DTD/XXE/entities; ignores comments and CDATA. |
| `calculate_fueling_plan` | `/physics/mcp` | `durationMinutes` (`15-1440`), `weightKg` (`35-160`), `scenario` or `intensityFactor`, `choToleranceGPerH` (`30-120`), weather/altitude, sweat rate/sodium, caffeine options | `choGPerH`, `glucoseFructoseRatio` (`none`, `1:0`, `2:1`, `1:0.8`), `sweatRateLPerH`, `fluidMlPerH`, `eahSafetyCapMlPerH`, `sodiumMgPerH`, `caffeinePlan` (`null` if `"avoid"`), `giDistressRisk`, `scheduleBlocks[]` | Fluids capped at `min(950 mL/h, floor(0.85 × sweat rate))`. Default sweat sodium `900 mg/L` (`400-1,800 mg/L` range). Split-dose caffeine note above `200 mg`. |
| `calculate_cycling_physiology` | `/physics/mcp` | `mode` (`zones`, `climb_vam`, `cp_wprime`, `substrate_fatmax`, `load_tss`, `altitude_adjustment`) + mode fields | Coggan/Tanaka/Karvonen zones, bidirectional climb time/watts + `heatFactor`, CP/W′ with `r2Power`/`seeWatts`, FatMax/crossover, NP/TSS/`hrTSS` (cap `700`), altitude scaling, `caveats[]` | `climb_vam` matches `optimize_climb_pacing` (`0 s` drift). Flags contradictory HR inputs, `r2Power < 0.7`, and extreme values. |
| `generate_training_plan` | `/physics/mcp`, `/training/mcp` | `athlete` (`ftpWatts`, `weightKg`, optional `cpWatts`, CTL/ATL, profile, readiness), `goal` (`mesocycleType`, `numWeeks` `1..12`, `mode`), `schedule` (`availableDays[7]`, caps) | Block-exact workouts, weekly zone distribution, projected PMC, `summary.effectiveMesocycle`, `adjustmentsApplied`, 10-invariant `validation` | Honors weekday caps, `>= 48 h` HIT spacing, zero HIT in recovery weeks, `TSB < -25` deload, and EAH-safe hydration notes. |

### Worked Example (`optimize_climb_pacing`)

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

### Skills and Knowledge Bundle

- `skills/cycling-race-pacing/SKILL.md`: metric conversions, weather/altitude/surface clarification, error recovery, and fueling handoff.
- `skills/endurance-fueling/SKILL.md`: gut tolerance, `400-1,800 mg/L` sodium range, split-dose caffeine guidance, and EAH safety.
- `skills/cycling-training-plan/SKILL.md`: athlete intake, exact block fidelity, shortfall warnings, and hydration alignment.
- `knowledge/index.md`: Open Knowledge Format (**OKF v0.3**) bundle with 4 concept cards, verified citations, and 5 `type: Attested Computation` contracts (`process:vivaldi-mcp-ci`, `machine-confirmed`).
- `rules/AGENTS.md`: athlete-facing coaching voice and safety boundaries. Maintainer rules live in `CONTRIBUTING.md` instead of a root `AGENTS.md` so plugin installs never leak repo-dev instructions into athlete chats.

### How to Collaborate (Issues, Discussions & PRs)

If you spot a physics flaw, want to suggest a better equation, or run into an MCP client quirk, I would genuinely love to hear about it:

- **Questions, science chats, and feature ideas:** start a [Discussion](https://github.com/manuelec/vivaldi-cycling-mcp/discussions).
- **Bugs:** open an Issue with exact inputs, expected vs actual output, and your Node version.
- **Security issues:** use GitHub Private Vulnerability Reporting in the Security tab, or email `vivaldi.cycling@gmail.com` (never post security flaws in public issues).
- **Pull requests:** keep changes small and focused on one thing, include tests, and make sure `npm run validate` and `npm run check:bundle` pass. Read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a PR. Automated or untested bulk PRs will be closed without merge.

### How to Cite, Reuse & Trademark

This project is released under the **Apache License 2.0** ([LICENSE](LICENSE)) so anyone can inspect the formulas, run their own server, and contribute improvements for free.

- **Attribution is required (Apache-2.0 Section 4):** if you fork, redistribute, or build something with this code, please keep the copyright notice, `LICENSE`, and `NOTICE`. Click **"Cite this repository"** in GitHub's sidebar (powered by [CITATION.cff](CITATION.cff)) or use:
  > Caddeo, M. (2026). *Vivaldi Cycling MCP* (Version 1.0.0) [Software]. https://github.com/manuelec/vivaldi-cycling-mcp
- **Trademark (Apache-2.0 Section 6):** Apache-2.0 does not grant rights to use the **"Vivaldi Cycling"** name or logo to brand derivative products or imply official endorsement.
- **Hosted service:** `vivaldi-cycling.app` and `mcp.vivaldi-cycling.app` are operated separately from this repository license. Questions about official branding or partnerships: `vivaldi.cycling@gmail.com`.

### Docs & Standards

- [docs/README.md](docs/README.md): Full index
- [knowledge/index.md](knowledge/index.md): OKF v0.3 bundle & `Attested Computation` contracts
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): Endpoints, request lifecycle, module map, limits
- [docs/FORMULAS_AND_FRAMEWORKS.md](docs/FORMULAS_AND_FRAMEWORKS.md): Equations, power-share chart, presets
- [docs/SCIENCE_AND_REFERENCES.md](docs/SCIENCE_AND_REFERENCES.md): Sensitivity tables, fueling spec, 40 verified references
- [docs/ADR-001-okf-and-standards.md](docs/ADR-001-okf-and-standards.md): OKF v0.3, Agent Skills (`agentskills.io`), Phase 2 workout exports (ZWO, MRC/ERG, Intervals.icu text), and TypeScript `5.9.3` hold policy
- [CHANGELOG.md](CHANGELOG.md) · [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) · [SECURITY.md](SECURITY.md) · [PRIVACY.md](PRIVACY.md)
