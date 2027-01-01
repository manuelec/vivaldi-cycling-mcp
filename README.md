# Vivaldi Cycling MCP

[![Add to Claude](https://img.shields.io/badge/Add_to-Claude-D97757?logo=claude&logoColor=white)](https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=Vivaldi%20Cycling%20Coach&connectorUrl=https%3A%2F%2Fmcp.vivaldi-cycling.app%2Fphysics%2Fmcp) [![Vivaldi Cycling MCP – Tool Definition Quality & Endpoint Health on Glama](https://glama.ai/mcp/connectors/io.github.manuelec/vivaldi-cycling-mcp/badges/score.svg)](https://glama.ai/mcp/connectors/io.github.manuelec/vivaldi-cycling-mcp) [![mcptry](https://mcptry.com/badge/io.github.manuelec/vivaldi-cycling-mcp)](https://mcptry.com/servers/io.github.manuelec/vivaldi-cycling-mcp)

Turn Claude (`claude.ai`, Desktop, Cowork, Mobile, Code), ChatGPT (`Plugins`), Grok / Grok Build (formerly Cursor) / Grok Bot, VS Code & GitHub Copilot, Google Antigravity, or Gemini CLI into a grounded **cycling coach and route planner** — stop getting guessed watts, invented climb times, and generic fueling tables. Pace climbs and GPX routes (with optional client-side Open-Meteo wind & weather lookup), debrief your rides, dial in periodized carbs and hydration, compute `FTP`/`CP` & HR zones, and build weekly training plans that respect your real schedule.

**Free & Open Source (Apache-2.0)** · **No login, no API key, no tracking** · **1-Click Web Guide:** [English (`vivaldi-cycling.app/en/mcp`)](https://vivaldi-cycling.app/en/mcp) · [Italiano (`vivaldi-cycling.app/mcp`)](https://vivaldi-cycling.app/mcp)

Your numbers are processed in memory and discarded immediately after every reply — no accounts, no database, and no stored ride history. *(Only zero-PII aggregate operational counters are recorded on MCP routes for uptime and rate-limit health; see [PRIVACY.md](PRIVACY.md).)*

## Privacy & Terms

- **What this plugin connects to:** Calculations are sent to `https://mcp.vivaldi-cycling.app/physics/mcp` with the rider, climb, or route parameters you provide; inputs are processed in memory and discarded immediately. If you provide a location or GPX plus a date and your AI client can make web requests, the pacing skill may ask your client to request an hourly weather forecast from `api.open-meteo.com` (sending latitude, longitude, and dates). If you name a climb or ask about a record, your AI client may search public cycling reference sites such as `climbfinder.com`, `cyclingcols.com`, and `salite.ch`. Those optional web lookups are made by your AI client, never by the Vivaldi server.
- **Privacy Policy:** [https://vivaldi-cycling.app/en/privacy#mcp](https://vivaldi-cycling.app/en/privacy#mcp) ([Italiano](https://vivaldi-cycling.app/privacy#mcp)) · [PRIVACY.md](PRIVACY.md)
- **Terms of Service:** [https://vivaldi-cycling.app/en/terms#mcp](https://vivaldi-cycling.app/en/terms#mcp) ([Italiano](https://vivaldi-cycling.app/terms#mcp))
- **Security & Support:** [SECURITY.md](SECURITY.md) · `vivaldi.cycling@gmail.com` · [GitHub Issues](https://github.com/manuelec/vivaldi-cycling-mcp/issues)

## What You Can Ask Right Away

1. **Pace a climb or chase a PR:** *"How long will Passo dello Stelvio take at 260 W FTP and 72 kg, and what target power should I hold so I don't blow up?"*
2. **Plan a granfondo or GPX route:** *"Here is my Sunday granfondo GPX — give me climb splits, finish time in a pack, and a simple top-tube pacing and fueling card."*
3. **Review a ride or race:** *"I rode 95 km with 1,700 m of climbing in 3h10 at 235 W average and faded on the last climb — how did I do and what should I fix?"*
4. **Dial in carbs, fluids, and sodium:** *"What should I eat and drink on a hot 4.5-hour summer ride so I stay fueled without stomach trouble or over-drinking?"*
5. **Know your zones and physiology:** *"Give me my power and heart-rate zones at 265 W FTP (168 bpm threshold HR), and tell me how much power I lose at 2,200 m altitude."*
6. **Build a realistic weekly plan:** *"Build a 4-week plan for a hilly granfondo: 7 hours a week across 5 days, max 75 minutes on weekdays (260 W FTP, 72 kg)."*

## How It Adapts to You

- **Simple first, never overwhelming:** By default you get a crisp 3–4 line headline answer, one compact summary table, plain-language assumptions, and 2–3 follow-up choices so you pull extra detail only when you want it.
- **Pro depth on demand:** Drop in a `.fit` or `.gpx` file — or mention technical numbers like `W′`, `CP`, `NP`, `TSS`, or `g/h` — to get split-by-split diagnostics, deltas, and printable **Top-Tube Roadbook** cards automatically.
- **Works alongside your own ride data:** Works with your own ride numbers, `.fit`/`.gpx` exports (e.g., from Garmin, Wahoo, Hammerhead, or intervals.icu), or personal ride summaries already loaded in your own AI client through your own connected services (such as the official Strava MCP connector for your personal subscriber data). Vivaldi Cycling MCP is an independent, stateless cycling physics calculator — it makes zero external API calls, stores zero rider data, and is not affiliated with, endorsed by, or sponsored by Strava, Garmin, Wahoo, Hammerhead, or intervals.icu.
- **Built for road & gravel:** Pacing and speed presets cover road and gravel surfaces. Technical singletrack MTB/XCO sits outside road/gravel speed presets, though post-ride physiology (`load_tss`, `cp_wprime`, `zones`), fueling, and training plans still work great for MTB riders.

*Want to see how the physics holds up on real outdoor telemetry? Read our anonymized [Methodology & Double-Blind Validation Benchmark](docs/METHODOLOGY_AND_BENCHMARK.md) (`0.82%` blind holdout race MAE, `2.58%` `solo_training` MAE, `4.96%` cross-athlete `54 kg` road MAE, plus multi-rider `203` climbs / `107` routes cohort) or fetch the machine-readable guide at [`https://mcp.vivaldi-cycling.app/llms.txt`](https://mcp.vivaldi-cycling.app/llms.txt).*

## What It Includes

- **Climb & route pacing + optional weather/wind:** Realistic comfort, tempo, race, and max-effort watts adjusted for altitude, heat, QFE pressure, road surface, body-size-scaled bike aero, `FTP ↔ CP`, and `solo_training` / `group_granfondo` / `competitive_race` context — plus optional client-side Open-Meteo forecast & sector `windYawDeg` workflows (zero outbound calls from the MCP server).
- **GPX route analysis:** Detects climbs from a GPX file (up to 2 MB) or compact elevation profile, flags suspicious router switchback cuts or elevation jitter (note: raw web-router GPX tracks often carry DEM jitter or shortcut artifacts compared to clean barometric `.fit` profiles — verify extreme walls against official altimetry), and passes total ride duration straight into fueling.
- **Ride review & physiology:** Post-ride or `.fit` debriefs against the physics model, A/B ride comparisons, Coggan/Tanaka/Karvonen zones, Critical Power & `W′` curve fitting, FatMax/crossover, NP/TSS/`hrTSS`, and altitude power drop.
- **Endurance fueling & hydration:** Hourly carbs (`none`, `1:0`, `2:1`, `1:0.8`), sweat-rate estimates, sodium range, split-dose caffeine guidance above `200 mg`, GI risk score, and hyponatremia (EAH) fluid caps.
- **Realistic training plans:** 1–12 week structured cycling plans honoring weekday time caps, recovery weeks, `>= 48 h` recovery between hard days, and automatic deloads when fatigue runs high.

## Safety and Scope Limits

- **Not medical advice:** Weight, FTP, heart rate, age, and sweat rate are performance numbers used only to run that single calculation. Outputs are educational sports-science planning estimates — never medical diagnosis, cardiac clearance, or clinical prescriptions.
- **Hydration safety (avoid over-drinking):** Drinking too much plain water on long rides can cause exercise-associated hyponatremia (EAH). Fluid targets stay capped at `min(950 mL/h, 85% sweat rate)`; drink to thirst and practice your nutrition in training before race day.
- **Stop and get medical help** if you experience chest pain, dizziness, fainting, confusion, vomiting, fever, or unusual swelling.
- **Model boundaries:** Solar radiation, deep-wheel yaw polars, per-turn braking dynamics / transient acceleration inertia, technical MTB singletrack rolling resistance, individual hypoxia/heat genetics, live weather APIs, accounts, and third-party activity platforms are outside v1.1.

## Connect Your AI Client

Connect over Streamable HTTP with **No login / No authentication**:

- **Full cycling engine (5 tools):** `https://mcp.vivaldi-cycling.app/physics/mcp`
- **Training plans only (1 tool):** `https://mcp.vivaldi-cycling.app/training/mcp`
- **Default alias (5 tools):** `https://mcp.vivaldi-cycling.app/mcp`
- **1-Click Web Guide (human landing):** [English (`vivaldi-cycling.app/en/mcp`)](https://vivaldi-cycling.app/en/mcp) · [Italiano (`vivaldi-cycling.app/mcp`)](https://vivaldi-cycling.app/mcp)
- **AI / LLM discovery guide (`llms.txt` v2.1):** [`https://mcp.vivaldi-cycling.app/llms.txt`](https://mcp.vivaldi-cycling.app/llms.txt) · [`/llms-full.txt`](https://mcp.vivaldi-cycling.app/llms-full.txt)

| Client | One-click install or command |
| --- | --- |
| **Grok Build (formerly Cursor) / Grok** | [Install in Grok Build](https://cursor.com/install-mcp?name=vivaldi-cycling&config=eyJ1cmwiOiJodHRwczovL21jcC52aXZhbGRpLWN5Y2xpbmcuYXBwL3BoeXNpY3MvbWNwIn0%3D) · CLI: `grok mcp add --transport http vivaldi-cycling https://mcp.vivaldi-cycling.app/physics/mcp` · Web/Bot: [grok.com/connectors](https://grok.com/connectors) |
| **VS Code & GitHub Copilot** | [Install in VS Code](https://vscode.dev/redirect?url=vscode%3Amcp%2Finstall%3F%257B%2522name%2522%253A%2522vivaldi-cycling%2522%252C%2522type%2522%253A%2522http%2522%252C%2522url%2522%253A%2522https%253A%252F%252Fmcp.vivaldi-cycling.app%252Fphysics%252Fmcp%2522%257D) · [VS Code Insiders](https://vscode.dev/redirect?url=vscode-insiders%3Amcp%2Finstall%3F%257B%2522name%2522%253A%2522vivaldi-cycling%2522%252C%2522type%2522%253A%2522http%2522%252C%2522url%2522%253A%2522https%253A%252F%252Fmcp.vivaldi-cycling.app%252Fphysics%252Fmcp%2522%257D) · [Registry Lookup](https://vscode.dev/redirect?url=vscode%3Amcp%2Fby-name%2Fio.github.manuelec%2Fvivaldi-cycling-mcp) |
| **Google Antigravity** | `agy plugin install https://github.com/manuelec/vivaldi-cycling-mcp` |
| **Claude Code** | `/plugin install vivaldi-cycling --marketplace manuelec/vivaldi-cycling-mcp` *(universal 2-step: `/plugin marketplace add manuelec/vivaldi-cycling-mcp` then `/plugin install vivaldi-cycling@vivaldi-cycling-marketplace`)* |
| **Claude (web, Desktop, Cowork, Mobile)** | **Step 1 — Add Connector:** [**Add to Claude (1-Click)**](https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=Vivaldi%20Cycling%20Coach&connectorUrl=https%3A%2F%2Fmcp.vivaldi-cycling.app%2Fphysics%2Fmcp) *(or manually: **Customize / Plugin → Connectors → `+` → Add custom connector** → Name: **`Vivaldi Cycling Coach`**, URL: `https://mcp.vivaldi-cycling.app/physics/mcp`, Auth: **None**)*.<br>**Step 2 — Optional Coach Skills** *(recommended on `claude.ai`, especially Free/Haiku tier, for Turn-1 tool activation & full coaching UX — zero Git/Node needed)*: download the 4 ready-to-upload `.zip` skills from [GitHub Releases (`latest`)](https://github.com/manuelec/vivaldi-cycling-mcp/releases/latest) — [`cycling-race-pacing.zip`](https://github.com/manuelec/vivaldi-cycling-mcp/releases/latest/download/cycling-race-pacing.zip), [`cycling-performance-analysis.zip`](https://github.com/manuelec/vivaldi-cycling-mcp/releases/latest/download/cycling-performance-analysis.zip), [`endurance-fueling.zip`](https://github.com/manuelec/vivaldi-cycling-mcp/releases/latest/download/endurance-fueling.zip), [`cycling-training-plan.zip`](https://github.com/manuelec/vivaldi-cycling-mcp/releases/latest/download/cycling-training-plan.zip) — and upload each `.zip` under **Customize → Skills → Upload** *(or **Plugin → Aggiungi / Skills → Upload skill**)*. |
| **ChatGPT & OpenAI Codex** | **Plugins → `+` → Add custom MCP server** → `https://mcp.vivaldi-cycling.app/physics/mcp` (**No authentication**); Codex bundle: `.codex-plugin/plugin.json`, `mcp.json`, and `skills/` |
| **Google Gemini CLI** | `gemini extensions install https://github.com/manuelec/vivaldi-cycling-mcp` *(run in terminal shell)* |

## About the Author

Built by **Manuele Caddeo** — a competitive amateur road cyclist and software engineer focused on open, repeatable, and transparent endurance sports science. Vivaldi Cycling MCP exists so everyday riders and coaches can run honest cycling physics, realistic nutrition math, and structured training plans directly inside their favorite AI tools without guesswork, subscriptions, or data lock-in.

---

## For Developers & Contributors

**Protocol:** MCP `2026-07-28` + `2025-11-25` (Stateless Streamable HTTP, SEP-973 `serverInfo.icons`) · **Runtime:** Cloudflare Workers (zero runtime dependencies, Aero V icons at `/icons/*`, `/favicon.{ico,svg}`, `/apple-touch-icon.png`) · **Local dev:** Node.js `>= 22.18.0`

### Architecture

```mermaid
flowchart LR
  Clients["AI Clients\nClaude · ChatGPT · Codex\nGemini CLI · Grok Build · Antigravity"] --> Worker["Cloudflare Worker\nStreamable HTTP\nMCP 2026-07-28 + 2025-11-25"]
  Skills["Agent Skills\nskills/*/SKILL.md\nrules/vivaldi-cycling.md"] -.-> Clients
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
npm run validate      # typecheck + check:portable + check:plugin-bundle + validate:okf + tests
npm run check:bundle  # Wrangler dry-run bundle check (< 1 MB)
```

Generic `mcp.json` snippet:

```json
{
  "mcpServers": {
    "physics": {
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
| `optimize_climb_pacing` | `/physics/mcp` | `athlete`, `climbs[]` (or `lengthKm`/`gainM`), `intent`, optional `rideContext` (`solo_training`, `group_granfondo`, `competitive_race`), `totalDistanceKm`, `environment` (ambient `tempC`, `humidityPct`, QFE `barometricPressureHpa`, `windMs`, `windYawDeg`, `acclimatized`), `equipment`, `draftFactor`, altitude/heat toggles | Top-level `rideContext`, per-climb `efforts` (`comfort`, `tempo`, `race`, `max_effort`), 3-sector altitude-tapered `pacingSplits` (`lower`/`middle`/`upper`), `tierGuidance` (`singleClimbTtOrPr` `max_effort`, `steadyAerobicThreshold`, `multiClimbGranfondo` `race`), `endElevationM`, `workKj`, optional `startKm`/`endKm`, `raceReserve`, `totalTimeSec`, `totalClimbTimeSec`, optional transit times (`estimatedTotalRouteTimeSec`), climb-only `sensitivityHints`, `defaultsApplied`, `assumptionsUsed` | Pass `estimatedTotalRouteTimeSec / 60` into `calculate_fueling_plan`. Use `max_effort` (`>= 2,000 J` W′ reserve) for single dry hill-climb TT/PR/KOM attempts; `race` reserves W′ for multi-climb events. |
| `analyze_route_gpx` | `/physics/mcp` | `athlete`, **either** `gpxXml` (`<= 2 MB` UTF-8) **or** `elevationProfile[]` (incl. `.fit`/`.tcx` tracks), optional `climbPreset`, `intent`, `rideContext` (`solo_training`, `group_granfondo`, `competitive_race`), `environment` (incl. `acclimatized`), `equipment`, `draftFactor`, toggles, `choToleranceGPerH` | `routeSummary` (with `rideContext` and `estimatedAvgPowerW`), `climbs` (`startKm`, `endKm`, `endElevationM`, `workKj`, terrain-coupled 3-sector `pacingSplits`, `tierGuidance`), `routeQualityWarnings`, coupled `fuelingEstimate` (`scenario`, `intensityFactor`, `eahSafetyCapMlPerH`), merged defaults, assumptions, and climb-only sensitivity hints | `3 MB` HTTP envelope (`413`); `2 MB` GPX limit (`isError: true`). Blocks DTD/XXE/entities; ignores comments and CDATA. |
| `calculate_fueling_plan` | `/physics/mcp` | `durationMinutes` (`15-1440`), `weightKg` (`35-160`), `scenario` or `intensityFactor`, `choToleranceGPerH` (`30-120`), optional `avgPowerWatts` (`40-1200` metabolic-heat sweat), weather/altitude, sweat rate/sodium, caffeine options | `choGPerH`, `glucoseFructoseRatio` (`none`, `1:0`, `2:1`, `1:0.8`), `sweatRateLPerH`, `fluidMlPerH`, `eahSafetyCapMlPerH`, `sodiumMgPerH`, `caffeinePlan` (`null` if `"avoid"`), `giDistressRisk`, `scheduleBlocks[]` | Fluids capped at `min(950 mL/h, floor(0.85 × sweat rate))`. Default sweat sodium `900 mg/L` (`400-1,800 mg/L` range). Split-dose caffeine note above `200 mg`. |
| `calculate_cycling_physiology` | `/physics/mcp` | `mode` (`zones`, `climb_vam`, `cp_wprime`, `substrate_fatmax`, `load_tss`, `altitude_adjustment`) + mode fields (incl. `climb_vam` `acclimatized`; `cp_wprime` `effortSource`, `knownFtpWatts`, `knownCpWatts`; `load_tss` `normalizedPowerWatts`) | Coggan/Tanaka/Karvonen zones, bidirectional climb time/watts + `heatFactor`, CP/W′ with `r2Power`/`seeWatts`, `estimatedFtpWatts` anti-double-discount floor, `isLowerBoundOnly`, `canonical2To30MinFit`, & always-present `recommendedPacingBaseline` (`CP >= FTP`), FatMax/crossover, NP/`variabilityIndex`/TSS/`hrTSS` (cap `700`), altitude scaling, `caveats[]` | `climb_vam` matches `optimize_climb_pacing` (`0 s` drift). `load_tss` accepts pre-computed `normalizedPowerWatts` alongside `avgWatts`; `cp_wprime` preserves `CP >= FTP` and higher declared baselines. |
| `generate_training_plan` | `/physics/mcp`, `/training/mcp` | `athlete` (`ftpWatts`, `weightKg`, optional `cpWatts`, CTL/ATL, profile, readiness), `goal` (`mesocycleType`, `numWeeks` `1..12`, `mode`), `schedule` (`availableDays[7]`, caps) | Block-exact workouts, weekly zone distribution, projected PMC, `summary.effectiveMesocycle`, `adjustmentsApplied`, 10-invariant `validation` | Honors weekday caps, `>= 48 h` HIT spacing, zero HIT in recovery weeks, `TSB < -25` deload, and EAH-safe hydration notes. |

*(Note: `intent` sets effort intensity — `comfort` = `~65–75% CP` aerobic endurance in `solo_training` or `~75–80% CP` steady sportive endurance in `group_granfondo`/`competitive_race`, `tempo`, `race`, `max_effort` — independently of `rideContext` pack/road dynamics `solo_training` / `group_granfondo` / `competitive_race`; e.g., a steady sportive uses `intent: "tempo"` + `rideContext: "group_granfondo"`.)*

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
  "rideContext": "solo_training",
  "totalTimeSec": 6529,
  "totalTimeLabel": "1:48:49",
  "totalClimbTimeSec": 6529,
  "climbs": [
    {
      "index": 1,
      "name": "Passo dello Stelvio (Prato)",
      "endElevationM": 2758,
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
      "workKj": 1580,
      "efforts": {
        "comfort": { "targetPowerW": 173, "percentFtp": 62, "timeSeconds": 8994, "timeLabel": "2:29:54" },
        "tempo": { "targetPowerW": 204, "percentFtp": 73, "timeSeconds": 7676, "timeLabel": "2:07:56" },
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
      "message": "Climb-only delta: drafting in a small group (0.65 vs 1.00 solo) saves 70s (1.07%) on climbs (flat/valley savings are larger)."
    }
  ]
}
```

### Skills and Knowledge Bundle (4 AAIF Agent Skills + OKF v0.3)

- `skills/cycling-race-pacing/SKILL.md`: forward-looking climb/route/GPX pacing, `rideContext`, metric conversions, `CdA_eff` & GPX quality checks, Top-Tube Roadbook, and fueling handoff.
- `skills/endurance-fueling/SKILL.md`: gut tolerance, `400-1,800 mg/L` sodium range, split-dose caffeine guidance, GI risk, and EAH fluid safety caps.
- `skills/cycling-training-plan/SKILL.md`: athlete intake, exact block fidelity, summary-first weekly schedules, shortfall warnings, and hydration alignment.
- `skills/cycling-performance-analysis/SKILL.md`: post-ride/post-race review (spoken stats or `.fit`/`.gpx` telemetry vs physics model), A/B ride comparison, Coggan/HR zones, CP/W′ & durability, FatMax, NP/TSS/`hrTSS`, and limiter-to-training routing.
- `knowledge/index.md`: Open Knowledge Format (**OKF v0.3**) bundle with 5 concept cards, verified citations, and 5 `type: Attested Computation` contracts (`process:vivaldi-mcp-ci`, `machine-confirmed`).
- `rules/vivaldi-cycling.md`: conditional (`trigger: model_decision`) 6-intent cyclist orchestrator, Base/Advanced Progressive Disclosure output contract, coaching voice, and safety boundaries — loads only in cycling conversations (zero idle token overhead elsewhere). Maintainer rules live in `CONTRIBUTING.md` instead of a root `AGENTS.md` so plugin installs never leak repo-dev instructions into athlete chats.
- **Optional Claude.ai Skills `.zip` upload:** Everyday riders can download the 4 prebuilt `.zip` skill bundles in 1 click from [GitHub Releases (`latest`)](https://github.com/manuelec/vivaldi-cycling-mcp/releases/latest) and upload them under **Customize → Skills → Upload** *(or **Plugin → Aggiungi / Skills → Upload skill**)* alongside the **`Vivaldi Cycling Coach`** custom connector (recommended on Free/Haiku tier for Turn-1 deferred MCP tool activation). Developers building from source can regenerate all 4 clean `.zip` archives (`SKILL.md` + `references/`, excluding `evals/`) locally into gitignored `dist/claude-skills/` with `node scripts/build-claude-skills-zip.mjs`.

### How to Collaborate (Issues, Discussions & PRs)

If you spot a physics flaw, want to suggest a better equation, or run into an MCP client quirk, I would genuinely love to hear about it:

- **Questions, science chats, and feature ideas:** start a [Discussion](https://github.com/manuelec/vivaldi-cycling-mcp/discussions).
- **Bugs:** open an Issue with exact inputs, expected vs actual output, and your Node version.
- **Security issues:** use GitHub Private Vulnerability Reporting in the Security tab, or email `vivaldi.cycling@gmail.com` (never post security flaws in public issues).
- **Pull requests:** keep changes small and focused on one thing, include tests, and make sure `npm run validate` and `npm run check:bundle` pass. Read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a PR. Automated or untested bulk PRs will be closed without merge.

### How to Cite, Reuse & Trademark

This project is released under the **Apache License 2.0** ([LICENSE](LICENSE)) so anyone can inspect the formulas, run their own server, and contribute improvements for free.

- **Attribution is required (Apache-2.0 Section 4):** if you fork, redistribute, or build something with this code, please keep the copyright notice, `LICENSE`, and `NOTICE`. Click **"Cite this repository"** in GitHub's sidebar (powered by [CITATION.cff](CITATION.cff)) or use:
  > Caddeo, M. (2026). *Vivaldi Cycling MCP* (Version 1.1.4) [Software]. https://github.com/manuelec/vivaldi-cycling-mcp
- **Trademark (Apache-2.0 Section 6):** Apache-2.0 does not grant rights to use the **"Vivaldi Cycling"** name or logo to brand derivative products or imply official endorsement.
- **Hosted service:** `vivaldi-cycling.app` and `mcp.vivaldi-cycling.app` are operated separately from this repository license. Questions about official branding or partnerships: `vivaldi.cycling@gmail.com`.

### Docs & Standards

- [docs/README.md](docs/README.md): Full index
- [knowledge/index.md](knowledge/index.md): OKF v0.3 bundle & `Attested Computation` contracts
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): Endpoints, request lifecycle, module map, limits
- [docs/FORMULAS_AND_FRAMEWORKS.md](docs/FORMULAS_AND_FRAMEWORKS.md): Equations, power-share chart, presets
- [docs/METHODOLOGY_AND_BENCHMARK.md](docs/METHODOLOGY_AND_BENCHMARK.md): Anonymized double-blind calibration, cross-athlete validation, recreational guardrails, and honest model limits
- [docs/SCIENCE_AND_REFERENCES.md](docs/SCIENCE_AND_REFERENCES.md): Sensitivity tables, fueling spec, 43 verified references
- [docs/ADR-001-okf-and-standards.md](docs/ADR-001-okf-and-standards.md): OKF v0.3, Agent Skills (`agentskills.io`), Phase 2 workout exports (ZWO, MRC/ERG, Intervals.icu text), and TypeScript `5.9.3` hold policy
- [CHANGELOG.md](CHANGELOG.md) · [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) · [SECURITY.md](SECURITY.md) · [PRIVACY.md](PRIVACY.md)
