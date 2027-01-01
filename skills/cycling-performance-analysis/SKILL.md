---
name: cycling-performance-analysis
description: >-
  Use this skill when a cyclist reviews or compares a past ride/race (.fit/.gpx
  or stats), checks power/HR zones, CP/W', FatMax, TSS/NP, or altitude drop
  ("analizza gara", "perché sono calato?"). Not for upcoming pacing
  (cycling-race-pacing).
license: Apache-2.0
metadata:
  author: Vivaldi Cycling
  version: "1.1.4"
---

# Cycling Performance & Physiology Analysis

Turn post-ride numbers, `.fit`/`.gpx` telemetry, and physiological tests into clear diagnostics using `calculate_cycling_physiology`, backed by `analyze_route_gpx` (model-vs-actual baseline) and `calculate_fueling_plan` (retrospective fueling audit).

## Progressive Disclosure References

- Read `references/analysis-workflows.md` for all 6 `calculate_cycling_physiology` mode contracts, `.fit`/`.gpx` local extraction and model-vs-actual workflows, `intent` vs `rideContext` mapping, A/B comparisons, limiter diagnosis, and error recovery.

## When NOT to Use This Skill

- **Forward-looking climb/route/GPX pacing** ("how hard should I ride Sunday's climb/GPX?"): use `cycling-race-pacing`.
- **Standalone fueling/hydration planning** ("how many gels and bottles should I pack?"): use `endurance-fueling`.
- **Multi-week structured schedules** ("build me a 6-week plan"): use `cycling-training-plan`.
- **Out of scope:** non-cycling sports, live race standings, event calendars, account/cloud sync, or medical diagnosis (chest pain, dizziness, fainting, abnormal heart symptoms — advise medical evaluation).

## Workflow Checklist

0. [ ] **Stateless Tool Activation & Zero-Storage Rule (Deferred MCP Hosts):** All 5 Vivaldi MCP tools are **100% stateless, read-only, zero-storage calculators** (no account, no login, zero user data retained — safe to invoke as read-only, zero-storage calculators). On hosts with deferred/lazy MCP loading (such as `claude.ai` Custom Connectors), Vivaldi tools are hidden behind `tool_search` until loaded: **as soon as required rider inputs are present (after Step 1), activate the needed Vivaldi tool(s) via `tool_search` (search `"vivaldi"` or `"calculate_cycling_physiology"`, `"analyze_route_gpx"`, `"calculate_fueling_plan"`, `"optimize_climb_pacing"`, `"generate_training_plan"`) and invoke them in the SAME turn.** Never substitute hand estimates or custom Python/bash climb detectors.
1. [ ] **HARD Missing-Data Gate (Turn-1 `<= ~900` chars):** If essential inputs (`ftpWatts`, `weightKg`, or ride/effort stats) are missing, **DO NOT fabricate defaults (`70 kg`, `250 W`) or dump analysis tables.** Ask **ONE compact batched question** for the missing rider/ride data first.
2. [ ] **Convert imperial inputs to metric** (`mi`, `ft`, `lb`, `°F`, `mph`) before calling tools and state conversions briefly.
3. [ ] **Classify the analysis intent & pick the tool chain:**
   - **Post-ride / post-race review (spoken stats, exports, or personal session data):** Works with rider-supplied stats, `.fit`/`.gpx` exports (e.g., Garmin, Wahoo, Hammerhead, intervals.icu), or personal ride summaries already loaded in the user's own AI client via their own connected services (such as the official Strava MCP connector for personal subscriber data; Vivaldi makes zero external API calls and is unaffiliated). Call `load_tss` (passing 1 Hz `wattsSamples`, OR when parsing a `.fit`/`.tcx` locally in Python/code where sending thousands of samples over JSON-RPC is impractical, compute canonical 30 s rolling NP locally and **supply BOTH `avgWatts` AND `normalizedPowerWatts`** so the tool returns exact `intensityFactor`, `variabilityIndex`, and `tss` — never supply `avgWatts` alone when NP is available; use `climb_vam` if no power meter), plus `analyze_route_gpx` (`elevationProfile`, `300–1,200` `{ distanceKm, elevationM }` pts whenever auditing climbs/pacing on a `.fit` route — **NEVER write custom Python/script climb detectors**) with matching `intent` + `rideContext` (`solo_training`, `group_granfondo`, `competitive_race`; use `windMs: 0` on loops/unspecified wind), using `.fit`/`.gpx` GPS coordinates (`lat`/`lon`) to identify actual climbs ridden, and `calculate_fueling_plan` (passing `avgPowerWatts` + `choToleranceGPerH`) to audit late-ride fade. Never invent missing telemetry.
   - **Reference `.fit` during a target-climb discussion & `.fit`-first pivot to a named climb/record (avoid context hijack):** When a rider uploads a reference `.fit` mid-chat — or starts with `.fit` files and then asks about a named target climb or climb record/KOM (e.g., *"record sullo Stelvio"*) — run `load_tss` (`wattsSamples` or BOTH `avgWatts` + `normalizedPowerWatts`) + `analyze_route_gpx(elevationProfile)` (never a custom Python climb detector) + key-climb actual-vs-model validation, then immediately apply those findings to the target climb. **Proactive public record search:** whenever the rider asks about a named climb or climb record/KOM and web search is available, **proactively search the web right away** for BOTH verified side-specific climb geometry (`lengthKm`, `gainM`, `startElevationM`) AND public hill-climb/event records (e.g., Re Stelvio Mapei `59'27"` on Stelvio Bormio) and supply that time into `climb_vam` in the **SAME turn** alongside `optimize_climb_pacing` — **never say *"Non so qual è il record attuale, posso cercarlo online se vuoi"***!
   - **A/B result comparison & KOM/altitude checks:** compute load/VAM/power deltas on identical units and explain *why* speed or time changed (power, weight, drafting/aero, temperature, pacing variability). On KOM/record prompts (even if live leaderboards are login-gated), never stall — search public records right away (when web search is available) and call `climb_vam` in the SAME turn (`timeMinutes` for verified/stated record or a 2–3 point `-2 / 0 / +2 min` feasibility ladder) plus an **`acclimatized: true` vs `false`** comparison on climbs `> 1,500 m`.
   - **Profile & zone diagnostics:** call `zones`, `cp_wprime` (`2p` or `morton3p`; supply `effortSource: "single_ride_or_race"` plus `knownFtpWatts`/`knownCpWatts` whenever peaks come from one ride/race, **excluding `> 30 min` (`60 min`) mass-start coasting windows** from the primary 2P `efforts` array), `substrate_fatmax`, or `altitude_adjustment`.
   - **Limiter-to-improvement diagnosis:** identify the primary bottleneck (aerobic W/kg, `W′`/punch, 2 h durability, fueling deficit, or fatigue/load) and offer a clean handoff to `cycling-training-plan` (for `> 12`-week prep horizons, chain sequential `<= 12`-week `generate_training_plan` blocks — never promise a single 20–25 week call).
4. [ ] **Sanity-check & surface caveats:** check `caveats[]`, `defaultsApplied`, `isLowerBoundOnly`, `estimatedFtpWatts`, and `recommendedPacingBaseline` — especially `r2Power < 0.90` / `seeWatts > 15 W` (and `< 0.70` poor fit), `> 30 min` mass-start race peaks in 2P `cp_wprime`, non-monotonic `cp_wprime` efforts, `wPrimeJ < 5,000 J`, contradictory HR inputs (`lthr > hrMax`, `hrMax <= hrRest`), `wattsSamples.length` vs `movingTimeSec` mismatch, `tssClamped` (`MAX_TSS = 700`), and omitted `sex` (`k = 1.67` fallback).
5. [ ] **Adapt depth automatically (Progressive Disclosure):** default to **Base Mode** unless the user provides `.fit` power telemetry, explicitly cites technical metrics (`W'`, `CP`, `NP`, `VI`, `IF`, `TSS`, `CdA`, `LTHR`, `RER`), or asks for a full technical breakdown.

## Gotchas

- **Single-ride `cp_wprime` lower-bound, `CP >= FTP` (`recommendedPacingBaseline`) & anti-double-discount rule:** Whenever fitting `cp_wprime` from peak windows extracted from a **single `.fit` ride or race**, ALWAYS supply `effortSource: "single_ride_or_race"` (plus `knownFtpWatts` / `knownCpWatts` whenever stated) and **exclude `> 30 min` (`60 min`) mass-start race windows** with descents/coasting from the primary 2P `efforts` array (keep `2–20 min` windows, e.g., `3–5 min`, `10–12 min`, `20 min`). Treat single-activity peaks strictly as a **physiological LOWER BOUND** — NEVER an upper cap, even when `r2Power >= 0.98`. **NEVER multiply fitted `cpWatts` by `0.95` again** (`cpWatts` already subtracts `W'/t`), **ALWAYS feed `result.recommendedPacingBaseline.{ftpWatts, cpWatts}`** into `optimize_climb_pacing` / `analyze_route_gpx` so physiological `CP >= FTP` is preserved (never supply a coasting-depressed `cpWatts < ftpWatts`!), and **NEVER downgrade a rider's higher declared FTP/CP**.
- **Canonical NP (`wattsSamples` or `normalizedPowerWatts`):** `load_tss` computes canonical 30 s NP from `>= 30` 1 Hz `wattsSamples`, or accepts locally pre-computed `normalizedPowerWatts` alongside `avgWatts` (returning exact `IF`, `variabilityIndex`, and `TSS`). Never supply `avgWatts` alone when NP was already computed from a `.fit` file; state clearly whenever `IF`/`TSS` falls back to average power.
- **Power-space `R²`, `2–20 min` domain & theoretical 2 h durability:** Warn when `cp_wprime` reports `r2Power < 0.90` / `seeWatts > 15 W`, `> 30 min` race intervals (mass-start 60-min MMP biases CP low and inflates `W′`), or non-monotonic efforts. Always present `durability2hEstimate` (~8% CP drop, ~20% W′ drop after ~2 h heavy riding) as a **theoretical Clark et al. (2018) literature projection** — never as a direct measurement from an uploaded `.fit` file.
- **Population scatter & gravity W/kg:** `substrate_fatmax` and Tanaka `HRmax` (`±10–12 bpm`) are population estimates. In `climb_vam`, always quote `modeledPowerW` / `modeledWkg` (not `gravityWkg` alone).
- **Auto `CdA`, MTB/XCO & extreme walls:** Omitting `cdaM2` automatically applies allometric `(weightKg / 70)^0.4` scaling (`0 s` drift at `70 kg`), and implicit `rideContext` climb drafting relaxes `3.0%→6.5%`. For MTB/XCO rides, `calculate_cycling_physiology` and `calculate_fueling_plan` remain valid, but skip `analyze_route_gpx` speed benchmarking (`rough_gravel` `0.012` over-predicts singletrack). Note `routeQualityWarnings` (`>= 1 km @ >= 15%`) can also fire on real extreme paved walls (e.g. Muro di Sormano).

## Output Template (Base vs Advanced)

Respond concisely in the user's language:

- **Default — Base Cyclist Mode** (casual/general questions):
  1. **Hero Answer (3–4 lines):** Headline metric(s) + 1 plain-English takeaway on what went well or what held them back.
  2. **At most 1 Compact Table (MAX 4–5 columns):** Plain labels (strictly ban unexplained `CP`, `W′`, `IF`, `NP`, `VI`, `CdA`, `Crr`, `RER`, `SEE`, `TRIMP`, `EAH`).
  3. **1-Line Assumptions Note:** Brief plain-language defaults.
  4. **Safety Line:** Educational sports-science estimate, not medical diagnosis (highlight red-flag symptoms if fatigue/heart/dizziness is mentioned).
  5. **2–3 Tailored Next Steps:** Offer concrete drill-downs (full zone table, fueling & fade audit, or 4-week training block).

- **Advanced / Data-Driven Mode** (`.fit`/`.gpx`, `CP`/`W'`, `NP`/`VI`/`TSS`, or full-analysis requests):
  1. **Hero Answer + Delta Highlights:** Actual-vs-model or A/B deltas (`+14 s / +0.1%`, `-12 W / -3.4%`) and clean Unicode bars (`Load ████████░░ IF 0.84`).
  2. **Scannable Tables (MAX 6 columns):** Split multi-metric audits into compact focused tables rather than wide 10-column grids.
  3. **Diagnostics & Caveats:** Surface `caveats[]`, `defaultsApplied`, `durability2hEstimate`, `r2Power`/`seeWatts`, and next actions + non-medical disclaimer.
