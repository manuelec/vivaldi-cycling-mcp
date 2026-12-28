---
name: cycling-race-pacing
description: >-
  Use this skill when a cyclist asks forward-looking pacing questions — how
  hard to push or how long it will take to ride an upcoming climb, mountain
  pass, sportive, granfondo, road race, or GPX route, or tests what-if bike,
  weight, wind, surface, drafting, or altitude scenarios ("a quanti watt salgo
  lo Stelvio?", "how do I pace this hill?", "analyze my route.gpx", "quanto
  tempo ci metto su questa salita?"). Calls optimize_climb_pacing,
  analyze_route_gpx, and chains calculate_fueling_plan for rides >= 75 min.
license: Apache-2.0
metadata:
  author: Vivaldi Cycling
  version: "1.1.0"
---

# Cycling Race and Climb Pacing

Produce deterministic, W′-aware pacing plans using `optimize_climb_pacing` and `analyze_route_gpx`.

## Progressive Disclosure References

- Read `references/presets-and-errors.md` for exact `CdA`/`Crr`/drivetrain/draft presets, effective drag-area (`CdA_eff`) guardrails, imperial-to-metric conversions, and error-recovery loops (`-32602`, `413`, `max_effort: null`, GPX parse errors).

## When NOT to Use This Skill

- Do not call pacing tools for non-cycling sports, live race results/timing, event calendars, or medical clearance questions (chest pain, dizziness, acute illness).
- For **post-ride/post-race analysis**, `.fit` telemetry review vs model, A/B result comparison, or zones/CP/W′/TSS/FatMax diagnostics, use `cycling-performance-analysis`.
- For standalone nutrition/hydration, use `endurance-fueling`; for multi-week training schedules, use `cycling-training-plan`.

## Workflow Checklist

1. [ ] **Convert units to metric** (`mi`, `ft`, `lb`, `°F`, `mph`) before calling tools and state conversions concisely.
2. [ ] **Sanity-check inputs:** flag implausible W/kg (`> 6.5 W/kg` for a beginner), `avgGradientPct` mismatching `gainM / (lengthKm * 1000) * 100`, or `startElevationM + gainM > 4,500 m`.
3. [ ] **Clarify high-impact unknowns (at most 1 short batch)** if the user wants a race-day plan: `ftpWatts`, `weightKg`, `rideContext` (`"training"` solo `1.00`, `"granfondo"` mixed pack `0.82`, or `"race"` front group `0.75`), altitude, **ambient `tempC` at ride altitude** (not sea level), wind, road surface, and bike profile. If they asked for a fast estimate, call immediately with sensible defaults.
4. [ ] **Select the right tool:**
   - No GPX: `optimize_climb_pacing` (pass `rideContext` and `totalDistanceKm` on multi-climb routes so transit time is estimated).
   - GPX XML (`<= 2 MB` UTF-8) in chat: `analyze_route_gpx` (pass `rideContext` to govern default drafting, grade-binned non-climb power, descent caps, and surge VI).
   - Large GPX (`> 30 KB`) with local file access: extract `300–1,200` `{ distanceKm, elevationM }` points into `elevationProfile`.
   - Target finish time → required watts ("can I go sub-55 min?"): pair `calculate_cycling_physiology` (`mode: "climb_vam"`) with `optimize_climb_pacing`.
5. [ ] **Validate output before answering:** inspect `defaultsApplied`, `routeSummary.rideContext`, top-level `routeQualityWarnings` (always surface switchback-cut or DEM-jitter warnings prominently!), `climbs[]` (`startKm`, `endKm`, `endElevationM`, `workKj`), `applyAltitudePhysiology`, `applyHeatPenalty`, `sensitivityHints` (prefixed `Climb-only delta:`), and W′ reserve (`raceReserve` %). On `-32602` / `isError: true`, fix the reported field and retry once.
6. [ ] **Chain fueling for rides `>= 75 min`:** pass `Math.round((estimatedTotalRouteTimeSec ?? totalTimeSec) / 60)` into `calculate_fueling_plan.durationMinutes` (never climb-only `totalTimeSec` on multi-climb routes), aligning with `analyze_route_gpx.fuelingEstimate` (`scenario`, `intensityFactor`, `eahSafetyCapMlPerH`).

## Gotchas

- **Pick the right `rideContext` for group events:** Default `"training"` assumes solo open-road drafting (`1.00`) and conservative descent speeds (`52→43 km/h`). Use `"granfondo"` (`0.82` pack, `58→49 km/h`) or `"race"` (`0.75` front group, `62→52.5 km/h`) for mass-start events, or `draftFactor = 0.80–0.85` for fast group training (explicit `draftFactor` always takes precedence). Avoid blindly stacking `pro_aero_road` (`0.26`) with `draftFactor <= 0.65` on rolling terrain, and adjust `CdA`/bike mass for lightweight (`< 60 kg`) or heavy (`> 85 kg`) riders (see `references/presets-and-errors.md`).
- **Off-road MTB / XCO boundary:** Technical singletrack MTB/XCO (`Crr ~0.018–0.030`, technical off-road descents) sits outside road/gravel pacing presets (`gravel_upright` + `rough_gravel` `0.012` is a hardpack/gravel proxy only and over-predicts speed on technical singletrack). `calculate_cycling_physiology` (`load_tss`, `cp_wprime`, `zones`) and `calculate_fueling_plan` remain fully valid for MTB riders.
- **GPX source-data quality gate:** Flag any detected climb `>= 1.0 km` at `>= 15%` avg gradient or raw-to-smoothed gain `> 1.6×` as possible router switchback cuts or DEM jitter; advise verifying against a recorded `.fit` or official altimetry.
- **`totalTimeSec` is climb-only on multi-climb inputs:** Always use `estimatedTotalRouteTimeSec` / `routeSummary.estimatedTotalTimeSec` when present for full ride time and fueling handoff.
- **`barometricPressureHpa` is QFE, not QNH:** QFE is actual station pressure at ride altitude; passing QNH at `2,000 m` inflates air density ~`+27%`. Omit if unsure.
- **`waterMassKg` (`1.2 kg`) is decoupled from `gearMassKg`:** Pass `waterMassKg: 0` only if water is already counted in `gearMassKg`.
- **Ambient `tempC` is at ride altitude:** Never subtract a sea-level lapse rate before calling tools. Never present VAM-only heuristics as W′-optimized pacing.

## Output Template (Base vs Advanced)

Respond concisely in the user's language:

- **Default — Base Cyclist Mode** (casual/general requests):
  1. **Hero Answer (3–4 lines):** Headline finish time, target climbing power (`W` and `W/kg`), and 1 practical pacing tip.
  2. **1 Compact Table (MAX 4–5 columns):** e.g., `Climb | Length & Grade | Target Power | Est. Time` (or `Effort | Target Power | Est. Time | Feel` for a single climb). Plain headers; no unexplained `CdA`/`Crr`/`W′`/`IF`.
  3. **1-Line Assumptions Note:** Plain language only (e.g., *"Assumed: road bike, solo, 18 °C, paved road."*), plus any GPX quality warning if triggered.
  4. **Fueling & Safety Line:** Brief hourly carb/fluid pointer if `>= 75 min` (respecting EAH safety cap) + educational non-medical disclaimer and red-flag stop symptoms.
  5. **2–3 Tailored Next Steps:** Offer: (1) full hour-by-hour bottles & gels, (2) solo vs group / bike what-if comparison, or (3) full technical breakdown with W′ reserve & all 4 effort tiers.

- **Advanced / Data-Driven Mode** (`.gpx`, `W′`, `CP`, `CdA`, `Crr`, `draftFactor`, or full-plan requests):
  1. **Hero Answer + Top-Tube Roadbook Card:** Compact stem-note card listing climbs (`km`, grade, target W, time, kJ) + W′ reserve bar + hourly fueling strip if `>= 75 min`:
     ```text
     ┌─ TOP-TUBE ROADBOOK · 98 km · 1,800 m D+ · Est 2:50 ─┐
     │ C1 km 14–21 · 7.0 km @ 5.0% → 285 W · 18:40 · 319 kJ│
     │ W′ reserve ████████░░ 80% · Fuel 80 g/h · 650 mL/h  │
     └─────────────────────────────────────────────────────┘
     ```
  2. **Scannable Tables (MAX 6 columns):** Keep climb splits and effort tiers (`comfort`/`tempo`/`race`/`max_effort`, noting `null` if infeasible) cleanly separated — never 8–11 column grids.
  3. **Assumptions, Quality Warnings & Sensitivity:** Key `defaultsApplied`, `routeQualityWarnings` (if any), `effectiveCpW` (altitude/heat adjusted), top 1–2 `sensitivityHints` (labeled climb-only deltas), and disclaimer.
