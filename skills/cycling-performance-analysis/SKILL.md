---
name: cycling-performance-analysis
description: >-
  Use this skill when a cyclist wants to review, analyze, benchmark, or compare
  their cycling performance or physiology — including post-ride or post-race
  debriefs (spoken numbers or uploaded .fit/.gpx telemetry compared against the
  physics model), "how did I do?" or "why did I fade?", A/B ride or race
  comparisons, power and heart-rate zones, Critical Power and W' curve fitting,
  Normalized Power and TSS/hrTSS load, FatMax and carb/fat crossover, altitude
  power loss, or diagnosing limiters before choosing what to train next. Calls
  calculate_cycling_physiology (all 6 modes), optionally pairing
  analyze_route_gpx for model-vs-actual checks and calculate_fueling_plan for
  retrospective fueling audits.
license: Apache-2.0
metadata:
  author: Vivaldi Cycling
  version: "1.1.0"
---

# Cycling Performance & Physiology Analysis

Turn post-ride numbers, `.fit`/`.gpx` telemetry, and physiological tests into clear diagnostics using `calculate_cycling_physiology`, backed by `analyze_route_gpx` (model-vs-actual baseline) and `calculate_fueling_plan` (retrospective fueling audit).

## Progressive Disclosure References

- Read `references/analysis-workflows.md` for all 6 `calculate_cycling_physiology` mode contracts, `.fit`/`.gpx` local extraction and model-vs-actual workflows, A/B comparison templates, limiter-to-training diagnosis, imperial conversions, and error-recovery loops.

## When NOT to Use This Skill

- **Forward-looking climb/route/GPX pacing** ("how hard should I ride Sunday's climb/GPX?"): use `cycling-race-pacing`.
- **Standalone fueling/hydration planning** ("how many gels and bottles should I pack?"): use `endurance-fueling`.
- **Multi-week structured schedules** ("build me a 6-week plan"): use `cycling-training-plan`.
- **Out of scope:** non-cycling sports, live race standings, event calendars, account/cloud sync, or medical diagnosis (chest pain, dizziness, fainting, abnormal heart symptoms — advise medical evaluation).

## Workflow Checklist

1. [ ] **Convert imperial inputs to metric** (`mi`, `ft`, `lb`, `°F`, `mph`) before calling tools and state conversions briefly.
2. [ ] **Classify the analysis intent & pick the tool chain:**
   - **Post-ride / post-race review (spoken stats):** call `calculate_cycling_physiology` (`mode: "load_tss"` for NP/IF/TSS/kJ/hrTSS; `mode: "climb_vam"` if a key climb is given without a power meter). If the rider faded late or bonked, also run `calculate_fueling_plan` to audit whether intake lagged demand.
   - **Post-ride / post-race review (uploaded `.fit` or `.gpx`):** extract summary stats (time, distance, gain, avg power, NP, VI, kJ, coasting %, avg temp, climb splits) and a 300–1,200 pt `{ distanceKm, elevationM }` profile locally; call `load_tss` plus `analyze_route_gpx` (with matching `rideContext`: `"training"`, `"granfondo"`, or `"race"`) for a clean **actual-vs-model** benchmark (matching climbs via `climbs[].startKm/endKm/endElevationM/workKj`), plus `calculate_fueling_plan` to audit fueling. Never invent telemetry fields that are missing from the file.
   - **A/B result comparison:** compute load/VAM/power deltas on identical units and explain *why* speed or time changed (power, weight, drafting/aero, temperature, pacing variability).
   - **Profile & zone diagnostics:** call `zones` (power + Sweet Spot + LTHR/Karvonen/Tanaka), `cp_wprime` (`2p` or `morton3p`), `substrate_fatmax` (FatMax + crossover), or `altitude_adjustment`.
   - **Limiter-to-improvement diagnosis:** identify the primary bottleneck (aerobic threshold `W/kg`, anaerobic `W′`/punch, late-ride durability, fueling deficit, or fatigue/high load) and offer a clean handoff to `cycling-training-plan` (`generate_training_plan`).
3. [ ] **Sanity-check & surface caveats:** check `caveats[]` and `defaultsApplied` — especially `r2Power < 0.7`, non-monotonic `cp_wprime` efforts, `wPrimeJ < 5,000 J`, contradictory HR inputs (`lthr > hrMax`, `hrMax <= hrRest`), `wattsSamples.length` vs `movingTimeSec` mismatch, `tssClamped` (`MAX_TSS = 700`), and omitted `sex` (`k = 1.67` fallback).
4. [ ] **Adapt depth automatically (Progressive Disclosure):** default to **Base Mode** unless the user provides telemetry/technical metrics (`W'`, `CP`, `NP`, `VI`, `IF`, `TSS`, `CdA`, `LTHR`, `RER`, `.fit`/`.gpx`) or asks for a full technical breakdown.

## Gotchas

- **Canonical NP needs `>= 30` 1 Hz samples:** `load_tss` skips the first 29 partial windows and falls back to `avgWatts` if no `wattsSamples` are passed — state clearly when `IF`/`TSS` uses average power instead of true NP.
- **Power-space `R²`, never inflated work-time `R²`:** If `cp_wprime` reports `r2Power < 0.7` or non-monotonic efforts, warn that the fitted `CP`/`W′` is unreliable before using it for zones or pacing.
- **2-hour durability drift:** Always keep in mind that `cp_wprime` returns `durability2hEstimate` (~8% CP drop, ~20% W′ drop after ~2 h of heavy riding) — often the real reason a rider fades on the final climb.
- **Population FatMax scatter & HRmax scatter:** `substrate_fatmax` curves and Tanaka `HRmax` (`±10–12 bpm`) are population estimates, not lab gas-exchange or clinical tests.
- **`climb_vam` gravity W/kg vs real pedal power:** `gravityWkg` ignores aero drag, rolling resistance, bike/gear/water mass, and drivetrain loss; always quote `modeledPowerW` / `modeledWkg` as the realistic power estimate.
- **Off-road MTB / XCO telemetry & body-size `CdA`:** `calculate_cycling_physiology` (`load_tss`, `cp_wprime`, `zones`) and `calculate_fueling_plan` are fully valid for MTB/XCO rides, but do not benchmark technical singletrack speed (`Crr ~0.018–0.030`) against `analyze_route_gpx` road/gravel presets (`rough_gravel` `0.012` is hardpack/gravel only). On road reviews, adjust `CdA`/bike mass for `< 60 kg` or `> 85 kg` riders and group-training drafting (see `references/analysis-workflows.md`).

## Output Template (Base vs Advanced)

Respond concisely in the user's language:

- **Default — Base Cyclist Mode** (casual/general questions):
  1. **Hero Answer (3–4 lines):** Headline metric(s) + 1 plain-English takeaway on what went well or what held them back.
  2. **1 Compact Table (MAX 4–5 columns):** Plain labels (no unexplained jargon like `VI`, `RER`, `SEE`, or `TRIMP`).
  3. **1-Line Assumptions Note:** Brief plain-language defaults (e.g., *"Assumed: 72 kg rider, 265 W FTP, standard road setup."*).
  4. **Safety Line:** Educational sports-science estimate, not medical diagnosis (highlight red-flag symptoms if fatigue/heart/dizziness is mentioned).
  5. **2–3 Tailored Next Steps:** Offer concrete drill-downs (e.g., *"Want: (1) full power/HR zone table, (2) fueling & fade audit, or (3) a 4-week training block targeting this limiter?"*).

- **Advanced / Data-Driven Mode** (`.fit`/`.gpx`, `CP`/`W'`, `NP`/`VI`/`TSS`, or full-analysis requests):
  1. **Hero Answer + Delta Highlights:** Exact actual-vs-model or A/B deltas (`+14 s / +0.1%`, `-12 W / -3.4%`) and clean Unicode zone/intensity/durability bars (e.g., `Load ████████░░ IF 0.84`).
  2. **Scannable Tables (MAX 6 columns):** Split multi-metric audits into compact focused tables (e.g., Performance Summary + Climb-by-Climb vs Model) rather than wide 10-column grids.
  3. **Diagnostics & Caveats:** Surface `caveats[]`, `defaultsApplied`, `durability2hEstimate`, `r2Power`/`seeWatts`, and concrete training or fueling next actions.
  4. **Disclaimer:** Educational sports-science estimate, not lab testing or medical advice.
