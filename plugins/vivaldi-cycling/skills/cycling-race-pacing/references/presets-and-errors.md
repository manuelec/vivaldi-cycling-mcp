# Pacing Presets, Unit Conversions, and Error Recovery

## Imperial to Metric Conversions

| Quantity | Formula |
| --- | --- |
| Distance | mi × 1.60934 = km |
| Elevation | ft × 0.3048 = m |
| Mass | lb × 0.453592 = kg |
| Temperature | (°F - 32) × 5/9 = °C |
| Wind / speed | mph × 1.60934 = km/h (mph × 0.44704 = m/s) |

## Physics Presets

| Category | Preset | Value |
| --- | --- | --- |
| `bikeProfile` | `tt_aero` | CdA 0.22 m², 8.2 kg *(flat/rolling at most 4–5% TT only — NOT mountain hill-climb TTs unless explicitly specified)* |
| `bikeProfile` | `pro_aero_road` | CdA 0.26 m², 6.8 kg |
| `bikeProfile` | `race_road_drops` | CdA 0.30 m², 7.4 kg |
| `bikeProfile` | `standard_road_hoods` (default) | CdA 0.32 m², 8.0 kg |
| `bikeProfile` | `endurance_upright` | CdA 0.38 m², 8.8 kg |
| `bikeProfile` | `gravel_upright` | CdA 0.42 m², 9.5 kg |
| `roadSurface` | `velodrome_tt_slick` / `smooth_race_tarmac` | Crr 0.0025 / 0.0030 |
| `roadSurface` | `standard_road_tarmac` (default) / `rough_tarmac_chipseal` | Crr 0.0035 / 0.0048 |
| `roadSurface` | `training_tires` / `cobbles_pave` | Crr 0.0052 / 0.0070 |
| `roadSurface` | `fine_gravel` / `rough_gravel` | Crr 0.0080 / 0.0120 |
| `drivetrainEff` | Waxed / clean (default) / wet or gravel | 0.98 / 0.97 / 0.955 |
| `draftFactor` | Solo / granfondo pack / 2-rider / small group / peloton | 1.00 / 0.82 / 0.75 / 0.65 / 0.55 |

## `intent` vs `rideContext` Disambiguation

`intent` controls **how hard the rider pushes**:
- `comfort`: context-aware endurance — **about 65–75% Critical Power** aerobic Z2/low-Z3 endurance climbing in `solo_training` (paired with `calculate_cycling_physiology` `mode: "zones"` for flat/valley Z2 watts), or **about 75–80% Critical Power** steady sportive endurance in `group_granfondo`/`competitive_race`.
- `tempo`: structured tempo / sweet-spot climbing (**about 76–87% Critical Power** in `solo_training`).
- `race`: hard sustainable **multi-climb** racing (about 85–95% Critical Power, about 90% of `max_effort`, conserving W′ and glycogen for subsequent climbs — per-climb `multiClimbGranfondo` from `tierGuidance`). Do **NOT** recommend `race` as the primary target ceiling for a single dry hill-climb TT / PR / KOM record attempt.
- `max_effort`: all-out W′-depleting DP effort that **already retains a W′ safety reserve of at least 2,000 J at the summit** (per-climb `singleClimbTtOrPr` from `tierGuidance`) — **headline target for a single dry hill-climb TT / PR / KOM record attempt** (*"salita secca"*, *"record sullo Stelvio"*, *"cronoscalata"*), alongside `steadyAerobicThreshold` from `tierGuidance` (100% altitude/heat-adjusted `effectiveCpW`). **Never show `max_effort` on routine training rides unless explicitly asked for an all-out KOM/TT test.**

`rideContext` controls **pack drafting, descent speed caps, and non-climb curves** on both `analyze_route_gpx` and `optimize_climb_pacing`. An explicit `draftFactor` always takes precedence over the context default (and stays unrelaxed on climbs).

A single `optimize_climb_pacing` or `analyze_route_gpx` call already populates per-climb `efforts` for `comfort`, `tempo`, `race`, and `max_effort`, per-climb `raceReserve`, 3-sector **per-climb `pacingSplits`** (`lower` / `middle` / `upper` for climbs of at least 1.5 km, or `full` below 1.5 km), and **per-climb `tierGuidance`**; `intent` selects the headline tier, non-climb transit speed, `fuelingEstimate` (on GPX routes), and `sensitivityHints` baseline. Use one call with the primary `intent` rather than parallel calls across `intent` values.

- **High-altitude 3-sector `pacingSplits` (no sea-level negative-split hallucination):** per-climb `pacingSplits` scales `targetPowerW` and `singleClimbMaxEffortW` proportionally to each sector's `localEffectiveCpW`. On high mountain passes (above 1,500 m, for example Stelvio 1,225 → 2,758 m), target power naturally **tapers downward as elevation rises** (stronger watts in the oxygen-rich lower third, lower watts in the hypoxic upper third above 2,200 m). Always report per-climb `pacingSplits` directly — never invent sea-level "start 20 W lower and push harder above 2,300 m" advice.
- *Example combinations:* A solo Z2 endurance long ride (fondo lungo) = `intent: "comfort"` + `rideContext: "solo_training"` + `zones`. Specific solo climbing work (medio/sweet spot) = `intent: "tempo"` + `rideContext: "solo_training"` + `zones`. A steady sportive with a group = `intent: "tempo"` + `rideContext: "group_granfondo"`. A **single dry hill-climb TT / PR / KOM (*"salita stile crono / cronoscalata"*, at least 5–6% grade)** = `intent: "max_effort"` + `rideContext: "solo_training"` + `bikeProfile: "race_road_drops"` (7.4 kg default, or `pro_aero_road` 6.8 kg with skinsuit — **NEVER `tt_aero`** on a mountain climb unless a TT/triathlon bike is explicitly requested; present `singleClimbTtOrPr` from `tierGuidance` + `steadyAerobicThreshold` + `pacingSplits`). A solo flat/rolling time trial (at most 4–5% grade) = `intent: "race"` + `rideContext: "solo_training"` + `tt_aero`. An all-out front-group road race = `intent: "race"` + `rideContext: "competitive_race"`.

| `rideContext` | Default `draftFactor` | Steep Descent Cap (-4% to -7.5%) | Coupled Fueling `scenario` | Best For |
| --- | :---: | :---: | --- | --- |
| `"solo_training"` (default) | 1.00 (solo) | 52 → 43 km/h (open road) | `comfort` gives `endurance`, `tempo` gives `tempo`, `race` and `max_effort` give `race` | Solo rides, open-road training, solo TTs |
| `"group_granfondo"` | 0.82 (mixed pack) | 58 → 49 km/h (sportive) | `comfort` gives `endurance`, otherwise `gran_fondo` | Mass-start sportives, fast group training |
| `"competitive_race"` | 0.75 (front group) | 62 → 52.5 km/h (closed road) | `comfort` gives `gran_fondo`, otherwise `race` | Front-group road races with surges (higher Variability Index) |

## Effective Drag Area (CdA_eff), Allometric Scaling & Domain Guardrails

- **Automatic allometric CdA scaling (reference rider 70 kg):** When `cdaM2` inside `equipment` is omitted, the engine automatically scales the `bikeProfile` CdA by (`weightKg` / 70) to the power 0.4, limited to the range 0.85 to 1.18 (0 s drift at 70 kg; for example, 54 kg on `standard_road_hoods` scales from 0.32 → 0.288 m²; 90 kg scales to 0.353 m²). Explicit `cdaM2` bypasses scaling 100%; supply `bikeMassKg` too if a lightweight (below 60 kg) rider uses a lighter XS/S bike of about 7.0–7.5 kg.
- **Gradient-relaxed climb drafting:** When `draftFactor` comes implicitly from `rideContext`, climb drafting linearly tapers from the resolved `draftFactor` at grades of 3.0% or less up to 1.00 (solo) at 6.5% or more. Explicit `draftFactor` stays unrelaxed so manual input is honored verbatim.
- **Do not stack `pro_aero_road` (0.26 m²) + aggressive `draftFactor` (at most 0.65) blindly on rolling terrain:** That implies a CdA_eff of at most 0.169 m², which systematically predicts unrealistically fast speeds on real open/rolling courses with turns, crosswinds, and surges. Validated real-world competitive granfondo effective drag sits near **CdA_eff ≈ 0.24–0.27 m²**. For fast group training, use `rideContext: "group_granfondo"` or `draftFactor` 0.80–0.85.
- **Off-road MTB / XCO boundary:** Technical singletrack MTB/XCO (Crr about 0.018–0.030, technical off-road descents) sits outside road/gravel pacing presets (`gravel_upright` + `rough_gravel` Crr 0.012 is a hardpack/gravel proxy only and still over-predicts singletrack speed). `calculate_cycling_physiology` (`load_tss`, `cp_wprime`, `zones`) and `calculate_fueling_plan` remain fully valid off-road.
- **Optional client-side Open-Meteo weather lookup (at most 16 days, zero Worker calls):** When the rider gives a location + date (at most 16 days) or GPX lat/lon + date and the client has web access, look up the public Open-Meteo hourly forecast for that latitude, longitude, and date in the local time zone (temperature, relative humidity, surface pressure, wind speed at 10 m in m/s, and wind direction at 10 m). Attribute *"Weather data by Open-Meteo"* (CC-BY-4.0 non-commercial lookup), compare grid elevation against climb altitude, and compute `windYawDeg` as wind direction minus travel bearing, normalized to within ±180° (0° headwind, ±90° crosswind, ±180° tailwind), per climb or one-way sector (forecast surface pressure is exact **QFE**). Keep `windMs: 0` on full loop `analyze_route_gpx` totals. If web access is unavailable or the date is over 16 days out, fall back to web search or ask the user.
- **FTP and Critical Power in both directions:** If the rider only supplies `cpWatts`, derive `ftpWatts` as `cpWatts` × 0.95 (rounded), supply **both** `cpWatts` and `ftpWatts`, and state the estimate in 1 plain line. If only `ftpWatts` is given, omit `cpWatts` and let the engine compute Critical Power as FTP / 0.95, rounded.
- **Loop & qualitative "light wind" rule:** Because a `windMs` above 0 (with `windYawDeg: 0`) applies a constant 100% headwind across every kilometer of the route (and emits an `assumptionsUsed` note on routes above 30 km), ALWAYS supply **`windMs: 0`** (or `windYawDeg: 90`) on loop / out-and-back courses (start ≈ finish), unspecified wind direction, or qualitative phrases like *"poco vento" / "light wind" / "brezza"*. Supply non-zero headwind/tailwind only when wind direction is known on a one-way climb or point-to-point sector.
- **Autonomous iconic-climb lookup, public records & FIT GPS identification:** When a rider names an iconic climb without exact stats and web search is available, search open public climb databases (Climbfinder, CyclingCols, Salite) AND public hill-climb/event records when a record/KOM is asked (for example, Re Stelvio Mapei 59'27" on Stelvio Bormio, noting segment start/finish markers can vary) to verify exact side-specific `lengthKm`, `gainM`, and `startElevationM` before calling pacing; when identifying a climb inside a FIT or GPX file, use GPS coordinates (lat/lon) rather than guessing from gain alone.
- **Mandatory SAME-turn `climb_vam` on KOM / Record prompts & altitude acclimatization (above 1,500 m):** Even when live segment leaderboards are login-gated, never stall (*"non so dirti / dammi il link"*). ALWAYS call **`calculate_cycling_physiology` (`mode: "climb_vam"`, passing `timeMinutes` + `ftpWatts`/`cpWatts` + `startElevationM` for the verified/stated record time, OR a 2–3 point feasibility ladder (2 min faster, on target, 2 min slower) when no time is known)** in the **SAME turn** alongside `optimize_climb_pacing` (`intent: "max_effort"` + `rideContext: "solo_training"`), plus an **`acclimatized: true` vs `acclimatized: false`** comparison on climbs above 1,500 m (about 4.0%/1,000 m vs about 6.3%/1,000 m above 300 m; supply `acclimatized: true` inside `environment` on `optimize_climb_pacing` / `analyze_route_gpx`, or top-level `acclimatized: true` on `climb_vam` / `altitude_adjustment`).
- **Reference FIT during a target-climb chat & multi-month prep (over 12 weeks):** Supply `wattsSamples` (or **BOTH `avgWatts` AND locally computed 30 s `normalizedPowerWatts`** when full 1 Hz samples cannot fit in tool JSON) to `load_tss`, supply a 300–1,200-pt `elevationProfile` to `analyze_route_gpx` (**never** write custom climb detectors), run key-climb actual-vs-model validation, and if fitting `cp_wprime` from single-race peaks exclude over-30-min (60 min) coasting windows from primary 2P `efforts` (`effortSource: "single_ride_or_race"`) and always feed **`recommendedPacingBaseline` (both `ftpWatts` and `cpWatts`)** (Critical Power at or above FTP) forward into pacing. When bridging a long-horizon watt gap (over 12 weeks), chain sequential `generate_training_plan` blocks of at most 12 weeks — never promise a single 20–25 week call.
- **Fueling handoff (`avgPowerWatts`, `choToleranceGPerH`) & short HC bottle trade-off:** `analyze_route_gpx` automatically forwards estimated average power into its internal `fuelingEstimate`. When calling `calculate_fueling_plan` directly, supply `avgPowerWatts` (`estimatedAvgPowerW` from `routeSummary`, target watts, or about 0.65–0.75 × `ftpWatts`) and the rider's `choToleranceGPerH` (or state the 75 g/h default in 1 plain-language line if skipped) so cool-weather metabolic-heat sweat and fluid targets stay realistic. On short all-out hill-climbs (at most 75 min), starting well-hydrated with **1 × 750 mL bottle** (`waterMassKg: 0.75`) is faster than hauling a 2nd +0.8 kg bottle up an HC climb for about 200 mL extra fluid (carry a 2nd bottle only in extreme heat or with no refill on the return).
- **GPX quality checks:** If `analyze_route_gpx` emits `routeQualityWarnings` — climbs of at least 1.0 km exceeding 15.0% average gradient can reflect a router switchback shortcut OR a genuine extreme paved wall (for example, Muro di Sormano 1.7 km at 17%, Angliru-class), while raw-to-smoothed gain above 1.6× flags DEM micro-jitter. Recommend verifying against a recorded barometric FIT track or official altimetry before locking race targets.

## Validation and Error-Recovery Loop

1. **Unknown-key error (-32602 / InvalidParamsError):** Read the allowed keys returned by the tool, fix misspelled names (for example, `tempC` not `temperatureC`, `ftpWatts` not ftp, `rideContext` values `solo_training`/`group_granfondo`/`competitive_race`), and retry once.
2. **Both `gpxXml` and `elevationProfile` supplied:** Provide only one field (they are mutually exclusive).
3. **HTTP 413 or GPX `isError: true`:** Envelope limit is 3 MB; GPX XML string limit is 2 MB UTF-8. Simplify trackpoints or extract 300–1,200 points of `distanceKm` and `elevationM` into `elevationProfile`.
4. **GPX XML parse error (missing elevation, entities, namespaced tags):** Explain that every track point needs an elevation (ele) tag for climb detection, and that a literal ampersand inside a name or description tag must be escaped as an XML entity. Namespaced track-point tags are accepted; XML comments and CDATA are ignored.
5. **`max_effort: null`:** Remaining W′ reserve dropped below the 2,000 J safety floor or parameters were infeasible. Present `comfort`, `tempo`, and `race` tiers instead.
6. **Poor `cp_wprime` fit (`r2Power` below 0.7) or extreme `climb_vam` (above 2,500 W):** Warn the rider about noisy/inconsistent inputs before passing derived targets into pacing.
