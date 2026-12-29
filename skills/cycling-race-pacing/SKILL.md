---
name: cycling-race-pacing
description: >-
  Use this skill when a cyclist asks how hard to ride or how long an upcoming
  climb, granfondo, or GPX route takes ("a quanti watt salgo?", "pace
  climb/GPX"). Not for ride reviews (cycling-performance-analysis) or food
  (endurance-fueling).
license: Apache-2.0
metadata:
  author: Vivaldi Cycling
  version: "1.1.2"
---

# Cycling Race and Climb Pacing

Produce deterministic, W′-aware pacing plans using `optimize_climb_pacing` and `analyze_route_gpx`.

## Progressive Disclosure References

- Read `references/presets-and-errors.md` for `rideContext` defaults, allometric `CdA` scaling, `Crr`/bike/draft presets, `CdA_eff` & MTB/XCO guardrails, imperial conversions, and error-recovery loops (`-32602`, `413`, `max_effort: null`, GPX parse errors).

## When NOT to Use This Skill

- Do not call pacing tools for non-cycling sports, live race results, event calendars, or medical clearance (chest pain, dizziness, acute illness).
- Post-ride/race analysis, `.fit` review vs model, A/B comparisons, or zones/CP/W′/TSS/FatMax: use `cycling-performance-analysis`.
- Standalone nutrition/hydration: use `endurance-fueling`. Multi-week training plans: use `cycling-training-plan`.

## Workflow Checklist

1. [ ] **Convert units to metric** (`mi`, `ft`, `lb`, `°F`, `mph`) before calling tools and state conversions concisely.
2. [ ] **Sanity-check inputs:** flag implausible W/kg (`> 6.5 W/kg` for a beginner), `avgGradientPct` mismatching `gainM / (lengthKm * 1000) * 100`, or `startElevationM + gainM > 4,500 m`.
3. [ ] **Disambiguate `intent` vs `rideContext`** (clarify high-impact unknowns in at most 1 short batch; for fast estimates, call immediately with defaults):
   - **`intent`** = effort intensity: `comfort` (steady endurance `~75–80% CP`, not easy winter Z2 recovery), `tempo`, `race` (hard sustainable), `max_effort` (all-out DP).
   - **`rideContext`** = pack/road context: `solo_training` (default, `1.00` draft), `group_granfondo` (`0.82` pack), `competitive_race` (`0.75` front group). Example: a tempo sportive uses `intent: "tempo"` + `rideContext: "group_granfondo"`; a solo TT uses `intent: "race"` + `rideContext: "solo_training"`.
4. [ ] **Select the right tool (single call per scenario):**
   - No GPX: make **ONE** `optimize_climb_pacing` call with the primary `intent` (default `"race"` when unspecified, or `"tempo"`/`"comfort"` if the rider specifies a steady/endurance goal), plus `rideContext` and `totalDistanceKm` on multi-climb routes. A single call already returns all 4 climb effort tiers (`climbs[].efforts.{comfort, tempo, race, max_effort}`) and `climbs[].raceReserve` for every climb — **never emit multiple or parallel calls across `intent` values to build climb tier tables**.
   - GPX XML (`<= 2 MB` UTF-8): make **ONE** `analyze_route_gpx` call (for large local GPX `> 30 KB`, extract `300–1,200` `{ distanceKm, elevationM }` points into `elevationProfile`). A single call likewise returns all 4 climb effort tiers in `climbs[].efforts` and `climbs[].raceReserve` for every detected climb, while `routeSummary.estimatedTotalTimeSec` and `fuelingEstimate` reflect the selected `intent`; only issue a second call if the rider explicitly asks to compare full-route non-climb transit / `fuelingEstimate` or `equipment`/`environment`/`rideContext` variations.
   - Target time → watts ("sub-55 min?"): pair `calculate_cycling_physiology` (`mode: "climb_vam"`) with one `optimize_climb_pacing` call.
5. [ ] **Validate output:** check `defaultsApplied`, `routeSummary.rideContext`, top-level `routeQualityWarnings` (always surface; note `>= 1 km @ >= 15%` can also be a real extreme paved wall like Muro di Sormano — verify against official profile), `climbs[]` (`startKm`, `endKm`, `endElevationM`, `workKj`), `climbs[].efforts` (`comfort`, `tempo`, `race`, `max_effort`), `sensitivityHints` (`Climb-only delta:`), and `raceReserve` %.
6. [ ] **Chain fueling for rides `>= 75 min`:** pass `Math.round((estimatedTotalRouteTimeSec ?? totalTimeSec) / 60)` into `calculate_fueling_plan.durationMinutes`, aligned with `analyze_route_gpx.fuelingEstimate` (`scenario`, `intensityFactor`, `eahSafetyCapMlPerH`).

## Gotchas

- **Auto `CdA` & climb draft taper:** Omitting `cdaM2` automatically applies allometric body-mass scaling `(weightKg / 70)^0.4` (`0 s` drift at `70 kg`). Implicit `rideContext` climb drafting relaxes linearly `3.0% → 6.5%` to solo `1.00`; explicit `draftFactor` is honored unrelaxed. Avoid blindly stacking `pro_aero_road` with `draftFactor <= 0.65` on rolling terrain.
- **Off-road MTB / XCO boundary:** Technical singletrack MTB/XCO (`Crr ~0.018–0.030`) sits outside road/gravel pacing presets (`rough_gravel` `0.012` is hardpack/gravel only and over-predicts trail speed). Physiology & fueling tools remain valid for MTB riders.
- **Physics boundaries:** `totalTimeSec` is climb-only on multi-climb inputs (use `estimatedTotalRouteTimeSec`); `barometricPressureHpa` is **QFE** (not QNH); `waterMassKg` (`1.2 kg`) is decoupled from `gearMassKg`; ambient `tempC` is at ride altitude; never present VAM heuristics as W′-optimized pacing.

## Output Template (Base vs Advanced)

Respond concisely in the user's language:

- **Default — Base Cyclist Mode** (casual/general requests):
  1. **Hero Answer (3–4 lines):** Finish time, target climbing power (`W` and `W/kg`), and 1 practical pacing tip.
  2. **1 Compact Table (MAX 4–5 columns):** e.g., `Climb | Length & Grade | Target Power | Est. Time`. Plain headers; no unexplained `CdA`/`Crr`/`W′`/`IF`.
  3. **1-Line Assumptions Note:** Plain language only, plus any GPX quality warning if triggered.
  4. **Fueling & Safety Line:** Brief hourly carb/fluid pointer if `>= 75 min` (EAH-safe cap) + educational non-medical disclaimer and red-flag stop symptoms.
  5. **2–3 Tailored Next Steps:** Offer hour-by-hour bottles & gels, solo vs group / bike what-if, or full W′ technical breakdown.

- **Advanced / Data-Driven Mode** (`.gpx`, `W′`, `CP`, `CdA`, `Crr`, `draftFactor`, or full-plan requests):
  1. **Hero Answer + Top-Tube Roadbook Card:**
     ```text
     ┌─ TOP-TUBE ROADBOOK · 98 km · 1,800 m D+ · Est 2:50 ─┐
     │ C1 km 14–21 · 7.0 km @ 5.0% → 285 W · 18:40 · 319 kJ│
     │ W′ reserve ████████░░ 80% · Fuel 80 g/h · 650 mL/h  │
     └─────────────────────────────────────────────────────┘
     ```
  2. **Scannable Tables (MAX 6 columns):** Separate climb splits and effort tiers (`comfort`/`tempo`/`race`/`max_effort`, noting `null` if infeasible).
  3. **Assumptions, Quality Warnings & Sensitivity:** Key `defaultsApplied`, `routeQualityWarnings`, `effectiveCpW`, top 1–2 `sensitivityHints` (climb-only), and disclaimer.
