# Changelog

Notable changes to this project are documented here. Format follows [Keep a Changelog 1.1.0](https://keepachangelog.com/en/1.1.0/) and [Semantic Versioning 2.0.0](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.1.4] - 2026-12-31

### Added
- **TDQS v1.3 100% schema description coverage & scannable tool descriptions (`src/tools.ts`, `schemas/*.schema.json`):** Achieved 100% top-level `inputSchema` and `outputSchema` description coverage across all 5 tools (`Overall Tier A 4.7 / 5.0`, `Server Coherence A 4.8 / 5.0`, `0` Shadowing Risk flags on `tdqs.dev`), added root `required: ["mode"]` plus all `45` described top-level `properties` evaluated conjunctively alongside the 6 strict `oneOf` (`additionalProperties: false`) mode branches on `calculate_cycling_physiology.inputSchema`, and structured every `tool.description` into 4 scannable blocks with explicit `Use when / not when:` sibling disambiguation.
- **Backward-compatible legacy MCP handshake negotiation (`src/types.ts`, `src/mcpHandler.ts`, `src/index.ts`):** Accepted pre-Nov-2025 Streamable HTTP protocol revisions (`2025-06-18`, `2025-03-26`, `2024-11-05`) by echoing the requested revision on `initialize` and serving subsequent requests (`notifications/initialized`, `ping`, `tools/list`, `tools/call`) under the `2025-11-25` wire era while continuing to reject `server/discover` (`400 / -32022`) and mixed `Mcp-Method`/`Mcp-Name` headers (`400 / -32020`).
- **Directory indexer telemetry classification (`src/security.ts`):** Classified directory probe user-agents and client names (`mcptry`, `pulsemcp`, `smithery`, `indexer`) under `bot_crawler` in `classifyClientFamily()` for clean WAE `MCP_METRICS` attribution.
- **Normative CI & hygiene gates (`tests/manifests_schemas.test.ts`, `tests/mcp_protocol.test.ts`, `.gitignore`, `package.json`):** Added permanent TDQS v1.3 structural lint, conjunctive `calculate_cycling_physiology` `oneOf`, and pre-Nov-2025 legacy handshake unit tests (`109/109` PASS); added `.mcp_publisher_*token` gitignore hygiene and `npm run build:skills-zip` script.

### Changed
- Bumped package, Worker, Registry `server.json`, `CITATION.cff`, `NOTICE`, 4 `SKILL.md`s, and all multi-platform plugin manifests to `1.1.4`.

### Security
- Pinned transitive devDependency `ws` to `^8.23.4` in `package.json` (`0` `npm audit --audit-level=high` advisories across `wrangler`/`miniflare`).

## [1.1.3] - 2026-12-30

### Added
- **3-sector altitude- & terrain-coupled pacing splits (`climbs[].pacingSplits`) & `climbs[].tierGuidance` (`src/physics.ts`, `src/gpxParser.ts`):** Every climb `>= 1.5 km` now returns 3 equal-distance sectors (`lower`, `middle`, `upper`; or 1 `full` sector `< 1.5 km`) sampling smoothed GPX/`.fit` elevations and scaling target watts proportionally to each sector's `localEffectiveCpW` (tapering power downward on high-altitude passes), paired with explicit `tierGuidance` (`singleClimbTtOrPr` `max_effort` keeping `>= 2,000 J` W′ reserve, `steadyAerobicThreshold` `100% effectiveCpW`, and `multiClimbGranfondo` `race`). Zero drift on all existing climb-level outputs (`6529 s` / `242 W` Stelvio Prato locked).
- **Altitude acclimatization flag (`acclimatized`):** Added optional `environment.acclimatized` (`false` default, byte-identical to omitted; `true` models `~4.0%/1,000 m` vs `~6.3%/1,000 m` above `300 m`, floor `0.65`) on `optimize_climb_pacing` and `analyze_route_gpx`, plus top-level `acclimatized` on `calculate_cycling_physiology` (`mode: "climb_vam"`), synced across `src/`, `schemas/*.input.schema.json`, and OKF v0.3 `knowledge/computations/`.
- **Single-ride `cp_wprime` lower-bound & `CP >= FTP` baseline protection (`src/physiology.ts`):** Added optional `effortSource` (`"fresh_exhaustive_tests"` default | `"single_ride_or_race"`), `knownFtpWatts`, and `knownCpWatts` to `cp_wprime`; returns an anti-double-discount `estimatedFtpWatts` floor, `isLowerBoundOnly`, `doNotApplyAdditional095Discount: true`, `lowerBoundGuidance`, `canonical2To30MinFit` (clean `2–30 min` subset when `> 30 min` mass-start race intervals are included), and an always-present `recommendedPacingBaseline` enforcing physiological `CP >= FTP` while never downgrading a higher declared baseline.
- **Pre-computed Normalized Power & Variability Index on `load_tss` (`src/physiology.ts`):** Added optional `normalizedPowerWatts` (`0..2500 W`, precedence `wattsSamples >= 30` > `normalizedPowerWatts` > `avgWatts` fallback, with low-NP caveat below `0.98 * avgWatts`) and `variabilityIndex` (`NP / avgWatts` or `null`) for `.fit`/`.tcx` workflows where streaming thousands of 1 Hz samples over JSON-RPC is impractical.
- **Zero-PII operational telemetry (`MCP_METRICS`):** Added Cloudflare Workers Analytics Engine dataset binding (`vivaldi_mcp_telemetry`, `90`-day retention) emitting aggregate operational counters **only on MCP routes** (`/physics/mcp`, `/training/mcp`, `/mcp`) while keeping `[observability] enabled = false` (tool name, physiology mode, protocol era, HTTP/JSON-RPC error codes, error category, allowlisted invalid parameter key names without values with unknown keys collapsed to `other_unknown_key` and array indices normalized to `[]`, coarse payload bucket, allowlisted origin host, coarse client family; zero IPs, headers, bodies, GPX XML, athlete metrics, or prompts; disclosed in `PRIVACY.md` §3).
- **Aero V brand mark, favicon routes & SEP-973 `serverInfo.icons` (`assets/`, `src/index.ts`, `src/mcpHandler.ts`):** Rolled out the simplified Aero V mark across `/icons/icon.svg`, `/icons/icon-{48,96,512}.png`, `/favicon.ico`, `/favicon.svg`, and `/apple-touch-icon.png` (`GET`/`HEAD`, sandboxed CSP, `0` WAE telemetry writes), and emitted `serverInfo.title` + SEP-973 `serverInfo.icons` across both `2025-11-25` (`initialize`) and `2026-07-28` (`server/discover`).
- **Claude.ai Skills `.zip` packager (`scripts/build-claude-skills-zip.mjs`):** Zero-dependency pure-Node script generating 4 Claude.ai-ready skill archives (`SKILL.md` + `references/`, excluding `evals/`) in gitignored `dist/claude-skills/`, paired with **`Vivaldi Cycling Coach`** custom-connector naming and 1-click GitHub Releases `.zip` installation guidance in `README.md`.
- Optional client-side **Open-Meteo** weather & wind-bearing workflow in `rules/vivaldi-cycling.md` and `skills/cycling-race-pacing/` (`<= 16 days`, hourly `temperature_2m`, `relative_humidity_2m`, `surface_pressure` QFE, `wind_speed_10m`, `wind_direction_10m`, CC-BY-4.0 attribution, grid `elevation` check, `windYawDeg = normalize_180(wind_direction_10m - travel_bearing)` for specific climbs/one-way sectors while keeping `windMs: 0` on loop totals). Zero outbound calls added to the Cloudflare Worker.
- Bidirectional `FTP ↔ CP` guidance (`cpWatts -> ftpWatts = Math.round(cpWatts * 0.95)`, passing both), **Goal × Pack** matrix (solo/group training, competitive/steady/cicloturistica granfondo, pack race vs solo TT), and bike-profile realism (`race_road_drops` vs `pro_aero_road`) in the compact Turn-1 Smart Adaptive Intake.
- Anonymized multi-rider direct-telemetry cohort (`Wahoo`/`.fit`/`.tcx`: `203` climbs / `5` riders, `107` routes `>= 30 km`, `3` races `88–126 km`) in `docs/METHODOLOGY_AND_BENCHMARK.md` and `/llms.txt` alongside the Athlete A/B double-blind benchmark.
- Optional `avgPowerWatts` (`40-1200 W`) metabolic-heat sweat modeling (`~22.5%` gross cycling efficiency, `674 Wh/L` latent heat) on `calculate_fueling_plan` (automatically wired from `analyze_route_gpx.routeSummary.estimatedAvgPowerW`).
- Constant-headwind assumption note in `assumptionsUsed` whenever `windMs > 0` (positive yaw headwind projection) is applied across routes/climb sequences exceeding `30 km`.

### Changed
- **Stateless connector-only MCP protocol & schema hardening (`src/mcpHandler.ts`, `src/tools.ts`, `schemas/`, `src/index.ts`):** Prefixed all 5 tool descriptions with factual `"Stateless read-only ... (zero user data stored, no account linkage)"` wording (zero coercive phrases, zero `override(s)`), expanded `initialize`/`server/discover` `instructions` (first ~480 chars self-contained for OpenAI/Claude connector-only clients), documented all 6 `bikeProfile` presets inline (`race_road_drops` for amateur aero/race frames & mountain hill-climb TTs vs `pro_aero_road` skinsuit-only and `tt_aero` flat/rolling `<= 4–5%` TT bikes, plus `tt_aero` `>= 6%` steep-climb assumption note in `src/physics.ts`), clarified `analyze_route_gpx` `elevationProfile` for `.fit`/`.tcx` climb detection, and aligned `LLMS_TXT`, `LLMS_FULL_TXT`, `GET /`, and OKF v0.3 computation cards (`45` `calculate_cycling_physiology` parameters).
- **AAIF skills & conditional rules upgrades (`rules/vivaldi-cycling.md`, `skills/*`):** Added Step 0 deferred MCP `tool_search` activation & zero-storage rules across all 4 `SKILL.md` files and `rules/vivaldi-cycling.md`; added autonomous iconic-climb lookup (`climbfinder.com`, `cyclingcols.com`, `salite.ch`) + proactive public record search (including `.fit`-first chats) paired in the same turn with `climb_vam` (`acclimatized: false` vs `true` on `> 1,500 m`); distinguished single dry hill-climb TT/PR/KOM (`max_effort` + road bike + downward-tapered 3-sector `pacingSplits`) from multi-climb granfondos (`race`); documented `.fit` `normalizedPowerWatts` + `elevationProfile` (banning custom Python climb detectors) + `recommendedPacingBaseline` (`CP >= FTP`), `<= 75 min` HC bottle-mass trade-off (`1 × 750 mL` vs 2nd `+0.8 kg` bottle), and sequential `<= 12`-week `generate_training_plan` chaining for `> 12`-week prep.
- **Physiology & fueling caveat clarity (`src/physiology.ts`, `src/fueling.ts`):** Added `cp_wprime` caveats for moderate/noisy fits (`R² < 0.90` or `SEE > 15 W`) and `> 30 min` durations in 2-parameter hyperbolic fits; explicitly labeled `durability2hEstimate` as a theoretical Clark et al. (2018) literature projection rather than a ride measurement; distinguished default (`75 g/h`) vs user-declared gut tolerance in `calculate_fueling_plan` GI risk drivers.
- **Hardened `Rule M` (`scripts/check-clean.mjs`):** Blocked unfenced `$...$` with multi-underscore or flanking `_` GFM `<em>` risk, unescaped `|` inside table math, `[A-Za-z0-9/-]` touching inline `$`, closing `)$)` GitHub GFM math failures, LaTeX inside Markdown headings, and standalone `Cursor` without `Grok Build` inside Mermaid blocks.
- **Periodized carbohydrate targets (`src/fueling.ts`):** Lowered `SCENARIO_CHO_MULT` for `recovery` (`0.85 → 0.55`) and `endurance` (`0.95 → 0.68`) so everyday training rides prescribe `~30–45 g/h` (rising toward `~45–55 g/h` on `3–5+ h` aerobic rides) instead of inflating toward the `choToleranceGPerH` gut ceiling; `tempo`/`gran_fondo`/`race` remain unchanged (`§4.4` bit-for-bit parity).
- Updated December 2026 AI platform naming across `README.md`, `LLMS_TXT`, and `LLMS_FULL_TXT`: Claude (`claude.ai`, Desktop, Cowork, Mobile, Code), ChatGPT (`Plugins`), **Grok / Grok Build (formerly Cursor) / Grok Bot** (`grok mcp add` + `grok.com/connectors` + HTTPS deeplink), VS Code & GitHub Copilot, Google Antigravity, and Google Gemini CLI.
- Calibrated `solo_training` climb tiers (`comfort` `~65–75%` effective `CP` aerobic endurance; `tempo` `~76–87%` effective `CP` structured tempo/sweet spot) and aerobic non-climb curves in `src/physics.ts`, cutting blind holdout training time MAE from `8.60%` to `2.58%` (climb MAE `17.25%` → `4.25%`) while keeping `group_granfondo`/`competitive_race` calibration (`0.82%` holdout race MAE) and Stelvio `race` parity (`6529 s` / `242 W`) unchanged.
- Aligned brand identity, Apache-2.0 SPDX headers, `NOTICE`, copywriting, and landing links across `src/`, `server.json`, all 8 plugin/package manifests, `CITATION.cff`, `README.md`, `PRIVACY.md`, `LLMS_TXT`, `LLMS_FULL_TXT`, and `mcpHandler.ts` with the bilingual public MCP hubs (`https://vivaldi-cycling.app/en/mcp` and `https://vivaldi-cycling.app/mcp`), and disclosed single-call 4-tier climb return (`climbs[].efforts` + `climbs[].raceReserve`).
- Bumped package, Worker, Registry `server.json`, `CITATION.cff`, 4 `SKILL.md`s, and all multi-platform plugin manifests to `1.1.3`.

### Fixed
- **GitHub GFM / KaTeX rendering defects (`docs/SCIENCE_AND_REFERENCES.md`, `docs/FORMULAS_AND_FRAMEWORKS.md`, `knowledge/concepts/road-power-and-atmosphere.md`):** Fixed all 7 remaining hidden GFM defects (§2.3 `VO₂max`/`VO₂peak`, §2.4 fenced `math` blocks, §3.3 `Max \|Δt\|` table header restoring the 5-column table, §5.1 `CP` / `W′`, §5.3 `Collapsed W′`, fenced multi-underscore inline math, and `road-power-and-atmosphere.md:25` `sin(arctan g)` / `cos(arctan g)`) and removed LaTeX from all Markdown headings (verified `0` defects across all `36` `.md` files via `gh api -X POST /markdown -f mode=gfm`).
- **`avgGradientPct` rounding drift (`src/physics.ts`):** Snapped explicit `avgGradientPct` values within `±0.15 pp` of `gainM / (lengthKm * 10)` (typical 1-decimal rounding such as `7.4%` vs `7.44%`) to the exact derived gradient, preserving energy conservation and `0 s` parity with `climb_vam` while keeping `> 20%` custom-grade overrides and caveats intact; added an explicit `assumptionsUsed` note distinguishing sea-level `CP` from altitude/heat-adjusted `effectiveCpW`.
- Replaced gated `/kyrie` (`noindex`) and login-root `/` runtime `sourceUrl` targets in `SOURCE_URLS` (`src/types.ts`) with crawlable, zero-login public pages (`/en/mcp`, `/mcp`, `/strumenti/kyrie`, `/en/calcolatori`, `/strumenti/lyrics`), and exposed `websiteIt` on `GET /` alongside `[Terms of Service (Web)]` in `/llms.txt`.

### Security
- Allowlisted WAE `invalidParamKeys` in `src/security.ts` (collapsing unknown caller-supplied keys to `other_unknown_key` and normalizing array indices to `[]`) so untrusted key names are never reflected into operational telemetry.
- Routed multi-climb `optimize_climb_pacing` payloads (`climbs.length >= 5`) into the stricter `RL_GPX` (`10 req/60 s`) rate-limit bucket alongside GPX and heavy `load_tss` requests.
- Added `X-Frame-Options: DENY` across HTTP responses in `buildSecurityHeaders()`.

## [1.1.2] - 2026-12-29

### Added
- `GET` and `HEAD` `/llms.txt` (`llmstxt.org` v2.1 format) and `/llms-full.txt` (`text/plain; charset=utf-8`, sandbox CSP, exact `Content-Length`) plus `Link: </llms.txt>; rel="describedby"` header on `/` and `/health`.
- Public strictly anonymized validation benchmark (`docs/METHODOLOGY_AND_BENCHMARK.md`) documenting Athlete A double-blind holdout progression (`0.82%` race time MAE), Athlete B cross-athlete `54 kg` validation (`4.96%` default MAE), synthetic `220 W / 75 kg` recreational guardrails, `0 s` cross-tool parity, and explicit scientific limits.
- Live-verified one-click install matrix in `README.md` (Cursor HTTPS wrapper, VS Code Stable/Insiders + Registry lookup, Antigravity CLI, Claude Code 1-step & 2-step, Claude Connectors, Gemini CLI) plus "About the Author" section and automated 9-term marketplace search probe tests across all manifests.

### Changed
- Expanded multilingual ASCII discovery `keywords` (EN/IT/ES/FR/DE) and user-language `description`s across `server.json` (99 chars), `.antigravity-plugin/plugin.json` (152 chars), `gemini-extension.json` (161 chars), `plugin.json`, `.claude-plugin/{plugin,marketplace}.json`, `.codex-plugin/plugin.json`, `.cursor-plugin/plugin.json`, and `package.json` so every manifest hits 9/9 search probes (`cycling`, `bike`, `ciclismo`, `FTP`, `power`, `granfondo`, `training plan`, `nutrition`, `coach`).
- Refined top-level tool `description`s across all 5 tools in `src/tools.ts`, `schemas/*.schema.json`, and `knowledge/computations/*.md` to factual, task-centric "when to use" guidance (zero `override(s)` phrasing, zero third-party platform names in `src/`).
- Trimmed all 4 `skills/*/SKILL.md` descriptions strictly to `<= 250` chars (`240–241` chars) and tightened the `tests/okf_and_skills.test.ts` context-budget ceiling to `<= 250` chars.
- Added plain-text, non-affiliated complementary activity-data positioning in `README.md`, `rules/vivaldi-cycling.md`, and `skills/cycling-performance-analysis/` (covering user-owned `.fit`/`.gpx` exports and user-connected personal services with explicit non-affiliation disclaimer).
- Documented `SEP-2127` / `ext-server-card` deferral (Experimental/Beta pre-release rejecting `/.well-known/mcp/*`) and `v1.2` Stateless Rider Digital Twin roadmap in `docs/ADR-001-okf-and-standards.md`.

## [1.1.1] - 2026-12-28

### Added
- Automatic allometric body-size `CdA` scaling (`baseCda * clamp((weightKg / 70)^0.4, 0.85, 1.18)`, `ref = 70 kg`, `0 s` drift at `70 kg`, bypassed when explicit `cdaM2` is provided) shared across `optimize_climb_pacing`, `analyze_route_gpx`, `climb_vam`, and `pro_aero_road` sensitivity hints.
- Gradient-relaxed climb drafting (`3.0% -> 6.5%` linear taper to `1.00` solo) under implicit `rideContext` drafting while honoring explicit `draftFactor` unrelaxed.
- Factual parameter `description`s across all 12 `calculate_fueling_plan` inputs and all remaining `calculate_cycling_physiology` modes (`cp_wprime`, `substrate_fatmax`, `load_tss`, `altitude_adjustment`), plus clear `intent` vs `rideContext` disambiguation (`comfort` documented as steady endurance ~75–80% CP, not easy winter Z2 recovery).
- OKF v0.3 §10.2 `executor`/`attester` object mapping checks, single-mapping `verified` support, `# Computation` checks, and Karpathy-style index/inbound-link orphan lint in `scripts/validate-okf.mjs`.

### Changed
- Renamed `rideContext` enum to collision-free `"solo_training" | "group_granfondo" | "competitive_race"` (default `"solo_training"`) to avoid overlapping `intent: "race"`, and explicitly documented `group_granfondo` and 7-knot grade curves as small-N empirical heuristics.
- Migrated always-on `rules/AGENTS.md` to conditional `rules/vivaldi-cycling.md` (`trigger: model_decision`), trimmed all 4 `skills/*/SKILL.md` descriptions to `<= 280` chars (enforced `<= 320` chars in tests) for Antigravity context budgets, and trimmed `.antigravity-plugin/plugin.json` description to `150` chars.
- Aligned MCP server key to `"physics"` across `mcp.json`, `mcp_config.json`, `.claude-plugin/plugin.json`, and `gemini-extension.json` (keeping full plugin tool names `<= 56` chars, well below the 64-char limit).
- Clarified `routeQualityWarnings` (`>= 1.0 km @ >= 15.0%`) to note both genuine extreme paved walls (e.g., Sormano/Angliru-class) and GPX router switchback shortcuts, and linked `concepts/physiology-and-performance-analysis.md` from `computations/calculate-cycling-physiology.md`.

### Fixed
- Harmonized `optimize_climb_pacing` inter-climb transitions (`computeInterClimbTransition`) with `analyze_route_gpx` grade-binned power curves and descent speed caps so `comfort` and `race` produce distinct non-climb speeds.
- Removed double-penalty distortion in `calculate_fueling_plan` `giDistressRisk` for tolerance-capped riders (`min(8, round(excess * 0.3))`), preserving monotonicity and exact §4.4 scenarios; noted that route-coupled CHO changes stem from removing artificial cool-weather modeled-IF suppression rather than real-intake validation.
- MCP `2026-07-28` compliance: omitted `structuredContent` on `isError: true` responses (`outputSchema` compliance), decoded `=?base64?...?=` `Mcp-Name` sentinels, and rejected `id: null` or non-integer numeric `id` with `-32600`.

## [1.1.0] - 2026-12-28

### Added
- Apache-2.0 open-source governance: `CODE_OF_CONDUCT.md` (Contributor Covenant 2.1), `CHANGELOG.md`, issue and PR templates, `.gitattributes`, and updated `NOTICE` reserving trademarks under Section 6.
- `docs/ADR-001-okf-and-standards.md` covering OKF v0.3 adoption, AAIF Agent Skills alignment, Phase 2 workout export formats (ZWO, MRC/ERG, Intervals.icu text), and the TypeScript `5.9.3` hold policy.
- OKF v0.3 bundle under `knowledge/` (`index.md`, `log.md`, 5 concept cards including `physiology-and-performance-analysis.md`, 5 `type: Attested Computation` contracts) with verified citations and `process:vivaldi-mcp-ci` verification (`machine-confirmed`, `human-actors=0`), validated by `scripts/validate-okf.mjs`.
- Optional `rideContext` (`"training"` | `"granfondo"` | `"race"`, default `"training"`) on `analyze_route_gpx` and `optimize_climb_pacing` governing default drafting (`1.00` / `0.82` / `0.75`), continuous grade-binned non-climb power curves with gentle `> 2 h` durability drift, descent draft relaxation, cornering drag, tapered steep-descent speed caps, and 4th-power terrain NP combined in quadrature with surge VI.
- Top-level `routeQualityWarnings[]` on `analyze_route_gpx` (switchback-cut and DEM elevation-jitter warnings), enriched `climbs[]` (`endElevationM`, `workKj`, optional `startKm`/`endKm`), and transparent `fuelingEstimate` (`scenario`, `intensityFactor`, `eahSafetyCapMlPerH`).
- Runtime `additionalProperties: false` unknown-key rejection across all 5 tools and `oneOf` branches, plus mutually exclusive input checks (`gpxXml` vs `elevationProfile`; `weeklyHours` vs `weeklyTss`).
- Optional `applyAltitudePhysiology` and `applyHeatPenalty` flags on `calculate_cycling_physiology` (`mode: "climb_vam"`) and `analyze_route_gpx`.
- Non-climb transit fields (`totalClimbTimeSec`, `estimatedNonClimbDistanceKm`, `estimatedNonClimbTimeSec`, `estimatedTotalRouteTimeSec`) on `optimize_climb_pacing` when `totalDistanceKm` exceeds climb lengths.
- Consistency caveats across `climb_vam`, `zones`, `cp_wprime`, `substrate_fatmax`, and `load_tss`.
- 4th AAIF Agent Skill (`skills/cycling-performance-analysis/`) alongside upgraded `cycling-race-pacing`, `endurance-fueling`, `cycling-training-plan`, and `rules/AGENTS.md`: 6-intent cyclist orchestrator, Progressive Base (`<= 5` cols) vs Advanced (`<= 6` cols, Top-Tube Roadbook/Fueling cards, summary-first schedules) output UX, 90 unique IT/EN trigger evals (`evals/eval_queries.json`), lightweight (`< 60 kg`) / heavy (`> 85 kg`) `CdA` and group-training guidance, off-road MTB/XCO singletrack domain boundary guardrails, unit conversions, sanity checks, and error recovery.
- PNG icon fallbacks, `Content-Security-Policy: default-src 'none'; sandbox`, and HTTP `HEAD` support (identical headers + `Content-Length`, empty body) on `/icons/icon.svg`, `/icons/icon-{48,96,512}.png`, `/health`, and `/`.
- Human-first `README.md` top overview (6 everyday cyclist prompts, adaptive Base/Advanced explanation, road/gravel scope clarity) and approachable, jargon-free descriptions and `suggestedPrompts` across all multi-platform plugin manifests (bumped cleanly to `v1.1.0`).

### Changed
- Raised `MAX_REQUEST_BYTES` to `3,000,000` bytes (`3 MB`) while keeping `MAX_GPX_BYTES` at `2,000,000` bytes (`2 MB`) so full `2 MB` GPX payloads survive JSON escaping.
- Moved rate-limit checks ahead of body reading and JSON parsing, switched to expired-first true LRU bucket eviction, stopped double-charging the isolate burst counter on legacy GPX upgrades, and routed heavy `load_tss` payloads into the `10 req/60 s` bucket.
- Set `Cache-Control: no-store` on `POST` JSON-RPC responses.
- Aligned `generate_training_plan` hydration hints with `min(950 mL/h, 85% sweat rate)`, split `ana_60` into two sets of 6 with inter-set rest, added hours/TSS shortfall warnings using the top `trainingDaysPerWeek` day caps, and fixed `effectiveMesocycle` reporting for `off_season_transition`.
- Smoothed `calculate_fueling_plan` temperature/humidity transitions (`18-22 °C`, `20-28 °C`, `22-30 °C` sodium ramp), kept sweat rate unrounded internally, capped sodium floor relative to sweat sodium loss (with clamp caveat for out-of-range direct input), and adapted split-dose caffeine guidance above `200 mg` so the second dose stays inside the ride window.
- Set `package.json` license to `"Apache-2.0"` and added `compatibility_flags` and `[limits]` to `wrangler.toml`.
- Updated `README.md`, `SECURITY.md`, `PRIVACY.md`, `docs/ARCHITECTURE.md`, `docs/FORMULAS_AND_FRAMEWORKS.md`, and `docs/SCIENCE_AND_REFERENCES.md` to match live code and verified citations.

### Fixed
- `computeSensitivityHints()` now evaluates each climb against its own baseline power and formats signed deltas without duplicate signs (`+-`).
- `climb_vam` decouples `waterMassKg` from explicit `gearMassKg`, removes clobbering `default` values on `bikeMassKg`/`cdaM2`/`crr`, and applies `calculateHeatPowerFactor()` when heat penalties are enabled.
- `optimizeClimbPacing()` keeps unrounded climb geometry internally for `0 s` parity with `climb_vam`, rejects inverted `endKm < startKm`, fixes micro-gap transition times, and enforces strict XOR between `climbs[]` and flat single-climb fields.
- Removed `60 W`/`50 W` power floors that could lift `effectiveCpW` above sea-level `cpWatts` under extreme altitude/heat, guarded `substrate_fatmax` against `vo2maxMlKgMin <= 3.5`, and added missing caveats (`load_tss` `lthr <= hrRest` / `avgHr > maxHr`, `cp_wprime` `2p` duplicate durations, `substrate_fatmax` `sex` default).
- `gpxParser.ts` caps distinct point-tag namespace prefixes at `8` (eliminating O(N²) prefix floods), scopes `SYSTEM`/`PUBLIC` checks to markup declarations/comments, tokenizes attributes safely, prefers direct-child `<ele>`, rejects mismatched elevation closing tags, strips comments/CDATA, backfills leading missing `<ele>`, guards Haversine `sqrt(max(0, 1 - a))`, and uses distance-weighted mean elevation for coupled fueling.
- Descent transition speeds are continuous across `-2%` and solve mixed descent/flat gaps segment-by-segment.
- `WPrimeBalance.update()` ignores non-finite or non-positive durations instead of propagating `NaN`.
- Removed contradictory inter-climb route time from `analyze_route_gpx.assumptionsUsed`, fixed `downsampled` on sparse `elevationProfile` inputs (`input.length > 4,000`), and prefixed `sensitivityHints` messages with `Climb-only delta:` plus solo (`1.00`) draft comparisons when active `draftFactor < 0.99`.

### Security
- Pinned GitHub Actions workflows to commit SHAs and dropped unused write permissions from scheduled health checks.
- Expanded `scripts/check-clean.mjs` hygiene, portability, and secret checks.
- Enforced `Mcp-Method` matching on modern `ping`/`initialize` requests and rejected stray `Mcp-Name` headers on non-named methods.
- Stripped C1 control characters (`U+0080-U+009F`) and Unicode bidirectional override characters in `clipDiagnosticSample()`.

## [1.0.0] - 2026-12-25

### Added
- Standalone, stateless, zero-dependency Cloudflare Workers MCP server supporting dual-era Streamable HTTP (`2026-07-28` and `2025-11-25`).
- Five read-only, idempotent deterministic tools across `/physics/mcp` (5 tools), `/training/mcp` (1 tool), and `/mcp` (defaults to `physics`).
- Three Agent Skills (`cycling-race-pacing`, `endurance-fueling`, `cycling-training-plan`) and athlete-facing `rules/AGENTS.md`.
- Ten JSON Schema Draft 2020-12 input/output files and multi-platform plugin manifests (MCP Registry, Claude, Codex, Antigravity, Cursor, Gemini CLI).
