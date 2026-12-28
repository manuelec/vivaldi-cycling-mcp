# Changelog

Notable changes to this project are documented here. Format follows [Keep a Changelog 1.1.0](https://keepachangelog.com/en/1.1.0/) and [Semantic Versioning 2.0.0](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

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
