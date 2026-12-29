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
  version: "1.1.3"
---

# Cycling Race and Climb Pacing

Produce deterministic, W′-aware pacing plans using `optimize_climb_pacing` and `analyze_route_gpx`.

## Progressive Disclosure References

- Read `references/presets-and-errors.md` for `rideContext` defaults, allometric `CdA` scaling, `Crr`/bike/draft presets, `CdA_eff` & MTB/XCO guardrails, loop-wind rules, imperial conversions, and error-recovery loops (`-32602`, `413`, `max_effort: null`, GPX parse errors).

## When NOT to Use This Skill

- Do not call pacing tools for non-cycling sports, live race results, event calendars, or medical clearance (chest pain, dizziness, acute illness).
- Post-ride/race analysis, `.fit` review vs model, A/B comparisons, or zones/CP/W′/TSS/FatMax: use `cycling-performance-analysis`.
- Standalone nutrition/hydration: use `endurance-fueling`. Multi-week training schedules: use `cycling-training-plan`.

## Workflow Checklist

1. [ ] **HARD Missing-Data Gate (Smart Adaptive Intake, Turn-1 `<= ~900` chars):** If **body weight**, **FTP or CP**, or **goal × pack context** are missing, **DO NOT call pacing or fueling tools with invented defaults (`70 kg`, `250 W`) and DO NOT output tables, watt/time plans, or Top-Tube Roadbooks.** Give at most a **2-line route summary** (distance `km`, `D+`, main climb count — zero tables/guessed watts/times) plus **ONE compact 3–4 bullet question** covering only what's missing: (a) weight (`kg`) + `FTP` *or* `CP` (either suffices — if only `CP`, derive `ftpWatts = Math.round(cpWatts * 0.95)` and pass **both**); (b) goal × pack (training *solo/group*, Z2 vs climbing work; granfondo *competitive/steady/cicloturistica*; race *pack* vs *solo TT*); (c) bike type (aero race e.g. Cervélo S5/Tarmac, standard road, endurance, or gravel); (d) location + date (`<= 16 days` for Open-Meteo weather) or `°C` — plus usual carb tolerance **only on `> 2 h` / race rides** (never frame `75 g/h` as a training target). Accept partial replies immediately with 1-line defaults; never run a second interrogation turn.
2. [ ] **Verify climb geometry, convert units & sanity-check inputs:** When a rider names an iconic climb (e.g., Stelvio Bormio/Prato, Mortirolo, Alpe d'Huez, Galibier) without exact stats and web search/fetch is available, proactively look up verified side-specific `lengthKm`, `gainM`, and `startElevationM` on open public climb databases (`climbfinder.com`, `cyclingcols.com`, `salite.ch`) before calling pacing (and use `.fit`/`.gpx` GPS coordinates `lat`/`lon` when identifying a ride climb). Convert imperial units (`mi`, `ft`, `lb`, `°F`, `mph`) to metric concisely; flag implausible W/kg (`> 6.5 W/kg` for a beginner), gradient mismatching `gainM / lengthKm`, or `startElevationM + gainM > 4,500 m`.
3. [ ] **Map Training vs Race (`intent` + `rideContext` + `windMs`):**
   - **Training / *"allenamento / uscita / giro di fondo"*:** Use `rideContext: "solo_training"` (unless explicitly a fast group ride). Map **Z2 endurance long ride** → `intent: "comfort"` (`~65–75% CP` climb ceiling) and **climbing work (medio/sweet spot)** → `intent: "tempo"` (`~76–87% CP`). **MANDATORY:** Also call `calculate_cycling_physiology` (`mode: "zones"`, passing `ftpWatts` + HR if given) so you provide flat/valley Z2 watts from `zones` + climb watt ceiling + expected duration + fueling. **Show ONLY the matching tier** (or compare `comfort` vs `tempo` if undecided) — **NEVER emit a 4-tier race table or `max_effort` on a training ride unless the rider explicitly asks for an all-out KOM/TT test!**
   - **Race / Granfondo:** `rideContext: "group_granfondo"` (`0.82` pack) or `"competitive_race"` (`0.75` front group); `comfort` = `~75–80% CP` steady sportive endurance, `tempo`, `race` (default), `max_effort`. Example: steady sportive = `intent: "tempo"` + `rideContext: "group_granfondo"`; solo TT = `intent: "race"` + `rideContext: "solo_training"`.
   - **Bike-profile realism:** Use `race_road_drops` (`CdA 0.30`, `7.4 kg`) for amateurs on aero road frames riding hoods/drops; reserve `pro_aero_road` (`0.26`, `6.8 kg`) for aero-tucked race kit, and `tt_aero` for solo time trials.
   - **Optional client-side Open-Meteo weather & wind-bearing rule:** If location + date (`<= 16 days`) or GPX `lat/lon` + date are given and HTTP fetch is available, fetch hourly Open-Meteo forecast (`temperature_2m,relative_humidity_2m,surface_pressure,wind_speed_10m,wind_direction_10m`, `wind_speed_unit=ms`, attribute *"Weather data by Open-Meteo.com"*), check grid `elevation`, and compute `windYawDeg = normalize_180(wind_direction_10m - bearing)` only for specific climbs / one-way sectors. **For loop / out-and-back courses, unspecified direction, or *"poco vento" / "light wind" / "brezza"*, ALWAYS pass `windMs: 0`** (or `windYawDeg: 90`) on full-route `analyze_route_gpx` calls. Fall back cleanly if sandboxed or `> 16 days`.
4. [ ] **Select the right tool (single call per scenario):**
   - No GPX: make **ONE** `optimize_climb_pacing` call with primary `intent`, `rideContext`, and `totalDistanceKm`. A single call already returns all 4 climb effort tiers (`climbs[].efforts.{comfort, tempo, race, max_effort}`) and `climbs[].raceReserve` — **never emit multiple or parallel calls across `intent` values to build climb tier tables**.
   - GPX XML (`<= 2 MB` UTF-8) or reference `.fit`: make **ONE** `analyze_route_gpx` call (for large local GPX `> 30 KB` or a `.fit` file, extract `300–1,200` `{ distanceKm, elevationM }` points into `elevationProfile` — **NEVER write custom Python/script climb detectors**). If a reference `.fit` is shared mid-discussion about a target climb, pair `load_tss` (`wattsSamples`) + `analyze_route_gpx(elevationProfile)` + key-climb actual-vs-model validation, then apply findings straight back to the target climb (do not let the `.fit` hijack the chat). A single call likewise returns all 4 climb effort tiers in `climbs[].efforts` and `climbs[].raceReserve`, while `routeSummary.estimatedTotalTimeSec` and `fuelingEstimate` reflect the selected `intent`.
   - Target time / KOM / record feasibility ("sub-55 min?", "KOM Stelvio?"): when live leaderboards are login-gated, **never stall saying *"non so dirti / dammi il link"*** — verify segment length from public records if available AND proactively run a **2–3 point `climb_vam` feasibility ladder** (e.g., `-2 / 0 / +2 min`) plus an **`acclimatized: true` vs `false`** comparison on climbs `> 1,500 m` (`environment.acclimatized` on `optimize_climb_pacing` / `analyze_route_gpx`; top-level `acclimatized` on `climb_vam` / `altitude_adjustment`). If bridging a watt gap over `> 12` weeks, chain sequential `<= 12`-week `generate_training_plan` blocks (never promise a single 20–25 week call).
5. [ ] **Validate output & chain fueling (`>= 75 min`):** Check `defaultsApplied`, `routeSummary.rideContext`, `routeQualityWarnings` (note `>= 1 km @ >= 15%` can also be a genuine extreme paved wall like Muro di Sormano — verify against official profile), `climbs[]` (`startKm`, `endKm`, `endElevationM`, `workKj`), `sensitivityHints` (`Climb-only delta:`), and `raceReserve` %. Chain `Math.round((estimatedTotalRouteTimeSec ?? totalTimeSec) / 60)`, `choToleranceGPerH` (or state `75 g/h` default in 1 line), and `avgPowerWatts` (`routeSummary.estimatedAvgPowerW` or target watts, for realistic cool-weather metabolic-heat sweat/fluids) into `calculate_fueling_plan`.

## Gotchas

- **Auto `CdA` & climb draft taper:** Omitting `cdaM2` applies allometric `(weightKg / 70)^0.4` (`0 s` drift at `70 kg`). Implicit `rideContext` climb drafting relaxes `3.0% → 6.5%` to solo `1.00`; explicit `draftFactor` stays unrelaxed. Avoid stacking `pro_aero_road` with `draftFactor <= 0.65` on rolling terrain.
- **Short all-out hill-climb (`<= 75 min`) bottle trade-off:** `waterMassKg` (`1.2 kg` default) is decoupled from `gearMassKg`. On an all-out HC hill-climb `<= 75 min`, starting well-hydrated with **1 × 750 mL bottle** (`waterMassKg: 0.75`) is faster than carrying a 2nd `+0.8 kg` bottle for `~200 mL` extra fluid (carry a 2nd bottle only in extreme heat or when no refill exists for the return).
- **Off-road MTB / XCO boundary:** Technical singletrack MTB/XCO (`Crr ~0.018–0.030`) sits outside road/gravel pacing presets (`rough_gravel` `0.012` over-predicts trail speed). Physiology & fueling tools remain valid for MTB riders.
- **Physics boundaries:** `totalTimeSec` is climb-only on multi-climb inputs (use `estimatedTotalRouteTimeSec`); `barometricPressureHpa` is **QFE** (not QNH); ambient `tempC` is at ride altitude; never present VAM heuristics as W′-optimized pacing.

## Output Template (Base vs Advanced)

Respond concisely in the user's language:

- **Default — Base Cyclist Mode** (casual/general requests, including casual GPX route uploads without `.fit` power telemetry or technical jargon):
  1. **Hero Answer (3–4 lines):** Expected finish time, flat/valley zone target (for training) + climb watt target/ceiling, and 1 practical takeaway.
  2. **At most 1 Compact Table (MAX 4–5 columns):** Plain headers (e.g., `Salita | Distanza & Pend. | Watt Target | Tempo` or `Climb | Length & Grade | Target Power | Est. Time`). **NEVER auto-dump a Top-Tube Roadbook, multi-table breakdown, or `max_effort` on training rides.**
  3. **Strict Base Jargon Ban:** Never print unexplained `CP`, `W′`, `IF`, `NP`, `VI`, `CdA 0.327 m²`, `Crr 0.0035`, `QFE`, or `EAH`.
     - ❌ *Bad Base Mode:* `"Assunti: CdA 0.327 m², Crr 0.0035, IF 0.70, CP 379 W, W′ residuo 95%, limite EAH 480 mL/h."`
     - ✅ *Good Base Mode:* `"Stima su bici da strada in presa alta, asfalto normale, 6 °C, senza vento medio sul giro ad anello. Bevi a piccoli sorsi secondo la sete senza esagerare con sola acqua."`
  4. **1-Line Assumptions + Safety Line:** Plain-language defaults (explicitly noting skipped optional inputs like `75 g/h` carbs), brief hourly carb/fluid pointer if `>= 75 min`, educational non-medical disclaimer, and red-flag stop symptoms.
  5. **2–3 Short Numbered Follow-Ups:** Offer hour-by-hour bottles & gels, solo vs group / climbing-work (`tempo`) comparison, or full technical breakdown.

- **Advanced / Data-Driven Mode** (triggered ONLY when rider shares `.fit` power telemetry, explicitly cites `W′`, `CP`, `CdA`, `Crr`, `g/h`, `NP`/`IF`, or asks for a full technical breakdown):
  1. **Hero Answer + Top-Tube Roadbook Card:**
     ```text
     ┌─ TOP-TUBE ROADBOOK · 98 km · 1,800 m D+ · Est 2:50 ─┐
     │ C1 km 14–21 · 7.0 km @ 5.0% → 285 W · 18:40 · 319 kJ│
     │ W′ reserve ████████░░ 80% · Fuel 80 g/h · 650 mL/h  │
     └─────────────────────────────────────────────────────┘
     ```
  2. **Scannable Tables (MAX 6 columns):** Separate climb splits and effort tiers (`comfort`/`tempo`/`race`/`max_effort` for races; omit `max_effort` on training unless explicitly asked).
  3. **Assumptions, Quality Warnings & Sensitivity:** Key `defaultsApplied`, `routeQualityWarnings`, `effectiveCpW`, top 1–2 `sensitivityHints` (climb-only), and disclaimer.
