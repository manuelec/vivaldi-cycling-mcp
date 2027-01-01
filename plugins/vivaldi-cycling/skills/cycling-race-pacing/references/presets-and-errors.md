# Pacing Presets, Unit Conversions, and Error Recovery

## Imperial to Metric Conversions

| Quantity | Formula |
| --- | --- |
| Distance | `mi * 1.60934 = km` |
| Elevation | `ft * 0.3048 = m` |
| Mass | `lb * 0.453592 = kg` |
| Temperature | `( deg F - 32) * 5/9 =  deg C` |
| Wind / speed | `mph * 1.60934 = km/h` (`mph * 0.44704 = m/s`) |

## Physics Presets

| Category | Preset | Value |
| --- | --- | --- |
| `bikeProfile` | `tt_aero` | CdA set to 0.22 m^2, `8.2 kg` *(flat/rolling at most 4-5% TT only - NOT mountain hill-climb TTs unless explicitly specified)* |
| `bikeProfile` | `pro_aero_road` | CdA set to 0.26 m^2, `6.8 kg` |
| `bikeProfile` | `race_road_drops` | CdA set to 0.30 m^2, `7.4 kg` |
| `bikeProfile` | `standard_road_hoods` (default) | CdA set to 0.32 m^2, `8.0 kg` |
| `bikeProfile` | `endurance_upright` | CdA set to 0.38 m^2, `8.8 kg` |
| `bikeProfile` | `gravel_upright` | CdA set to 0.42 m^2, `9.5 kg` |
| `roadSurface` | `velodrome_tt_slick` / `smooth_race_tarmac` | Crr set to 0.0025 / `0.0030` |
| `roadSurface` | `standard_road_tarmac` (default) / `rough_tarmac_chipseal` | Crr set to 0.0035 / `0.0048` |
| `roadSurface` | `training_tires` / `cobbles_pave` | Crr set to 0.0052 / `0.0070` |
| `roadSurface` | `fine_gravel` / `rough_gravel` | Crr set to 0.0080 / `0.0120` |
| `drivetrainEff` | Waxed / clean (default) / wet or gravel | `0.98` / `0.97` / `0.955` |
| `draftFactor` | Solo / granfondo pack / 2-rider / small group / peloton | `1.00` / `0.82` / `0.75` / `0.65` / `0.55` |

## `intent` vs `rideContext` Disambiguation

`intent` controls **how hard the rider pushes**:
- `comfort`: context-aware endurance - **`~65-75% Critical Power`** aerobic Z2/low-Z3 endurance climbing in `solo_training` (paired with `calculate_cycling_physiology` `mode: "zones"` for flat/valley Z2 watts), or **`~75-80% Critical Power`** steady sportive endurance in `group_granfondo`/`competitive_race`.
- `tempo`: structured tempo / sweet-spot climbing (**`~76-87% Critical Power`** in `solo_training`).
- `race`: hard sustainable **multi-climb** racing (`~85-95% Critical Power`, `~90%` of `max_effort`, conserving `W'` and glycogen for subsequent climbs - `climbs[].tierGuidance.multiClimbGranfondo`). Do **NOT** recommend `race` as the primary target ceiling for a single dry hill-climb TT / PR / KOM record attempt.
- `max_effort`: all-out W'-depleting DP effort that **already retains a at least 2,000 J W' safety reserve at the summit** (`climbs[].tierGuidance.singleClimbTtOrPr`) - **headline target for a single dry hill-climb TT / PR / KOM record attempt** (*"salita secca"*, *"record sullo Stelvio"*, *"cronoscalata"*), alongside `tierGuidance.steadyAerobicThreshold` (`100%` altitude/heat-adjusted `effectiveCpW`). **Never show `max_effort` on routine training rides unless explicitly asked for an all-out KOM/TT test.**

`rideContext` controls **pack drafting, descent speed caps, and non-climb curves** on both `analyze_route_gpx` and `optimize_climb_pacing`. An explicit `draftFactor` always takes precedence over the context default (and stays unrelaxed on climbs).

A single `optimize_climb_pacing` or `analyze_route_gpx` call already populates `climbs[].efforts` (`comfort`, `tempo`, `race`, `max_effort`), `climbs[].raceReserve`, 3-sector **`climbs[].pacingSplits`** (`lower` / `middle` / `upper` for climbs at least 1.5 km, or `full` below 1.5 km), and **`climbs[].tierGuidance`**; `intent` selects the headline tier, non-climb transit speed, `fuelingEstimate` (on GPX routes), and `sensitivityHints` baseline. Use one call with the primary `intent` rather than parallel calls across `intent` values.

- **High-altitude 3-sector `pacingSplits` (no sea-level negative-split hallucination):** `climbs[].pacingSplits` scales `targetPowerW` and `singleClimbMaxEffortW` proportionally to each sector's `localEffectiveCpW`. On high mountain passes (above 1,500 m, e.g., Stelvio `1,225  ->  2,758 m`), target power naturally **tapers downward as elevation rises** (stronger watts in the oxygen-rich lower third, lower watts in the hypoxic upper third above `2,200 m`). Always report `climbs[].pacingSplits` directly - never invent sea-level "start 20 W lower and push harder above 2,300 m" advice.
- *Example combinations:* A solo Z2 endurance long ride (`fondo lungo`) = `intent: "comfort"` + `rideContext: "solo_training"` + `zones`. Specific solo climbing work (`medio/sweet spot`) = `intent: "tempo"` + `rideContext: "solo_training"` + `zones`. A steady sportive with a group = `intent: "tempo"` + `rideContext: "group_granfondo"`. A **single dry hill-climb TT / PR / KOM (*"salita stile crono / cronoscalata"*, at least 5-6% grade)** = `intent: "max_effort"` + `rideContext: "solo_training"` + `bikeProfile: "race_road_drops"` (`7.4 kg` default, or `pro_aero_road` `6.8 kg` with skinsuit - **NEVER `tt_aero`** on a mountain climb unless a TT/triathlon bike is explicitly requested; present `tierGuidance.singleClimbTtOrPr` + `steadyAerobicThreshold` + `pacingSplits`). A solo flat/rolling time trial (at most 4-5% grade) = `intent: "race"` + `rideContext: "solo_training"` + `tt_aero`. An all-out front-group road race = `intent: "race"` + `rideContext: "competitive_race"`.

| `rideContext` | Default `draftFactor` | Steep Descent Cap (`-4%` to `-7.5%`) | Coupled Fueling `scenario` | Best For |
| --- | :---: | :---: | --- | --- |
| `"solo_training"` (default) | `1.00` (solo) | `52  ->  43 km/h` (open road) | `comfort -> endurance`, `tempo -> tempo`, `race/max -> race` | Solo rides, open-road training, solo TTs |
| `"group_granfondo"` | `0.82` (mixed pack) | `58  ->  49 km/h` (sportive) | `comfort -> endurance`, else `gran_fondo` | Mass-start sportives, fast group training |
| `"competitive_race"` | `0.75` (front group) | `62  ->  52.5 km/h` (closed road) | `comfort -> gran_fondo`, else `race` | Front-group road races with surges (higher Variability Index) |

## Effective Drag Area (`CdA_eff`), Allometric Scaling & Domain Guardrails

- **Automatic allometric `CdA` scaling (ref set to 70 kg):** When `equipment.cdaM2` is omitted, `resolvePhysics` automatically scales the `bikeProfile` `CdA` by `clamp((weightKg / 70)^0.4, 0.85, 1.18)` (`0 s` drift at `70 kg`; e.g., `54 kg` on `standard_road_hoods` scales from `0.32`  ->  `0.288 m^2`; `90 kg` scales to `0.353 m^2`). Explicit `cdaM2` bypasses scaling 100%; supply `bikeMassKg` too if a lightweight (below 60 kg) rider uses a lighter `~7.0-7.5 kg` XS/S bike.
- **Gradient-relaxed climb drafting:** When `draftFactor` comes implicitly from `rideContext`, climb drafting linearly tapers from `resolved.draftFactor` at at most 3.0% grade up to `1.00` (solo) at at least 6.5%. Explicit `draftFactor` stays unrelaxed so manual input is honored verbatim.
- **Do not stack `pro_aero_road` (`0.26 m^2`) + aggressive `draftFactor` (at most 0.65) blindly on rolling terrain:** That implies CdA_eff at most 0.169 m^2, which systematically predicts unrealistically fast speeds on real open/rolling courses with turns, crosswinds, and surges. Validated real-world competitive granfondo effective drag sits near **`CdA_eff ~ 0.24-0.27 m^2`**. For fast group training, use `rideContext: "group_granfondo"` or draftFactor set to 0.80-0.85.
- **Off-road MTB / XCO boundary:** Technical singletrack MTB/XCO (`Crr ~0.018-0.030`, technical off-road descents) sits outside road/gravel pacing presets (`gravel_upright` + `rough_gravel` Crr set to 0.012 is a hardpack/gravel proxy only and still over-predicts singletrack speed). `calculate_cycling_physiology` (`load_tss`, `cp_wprime`, `zones`) and `calculate_fueling_plan` remain fully valid off-road.
- **Optional client-side Open-Meteo weather lookup (at most 16 days, zero Worker calls):** When the rider gives a location + date (at most 16 days) or GPX `lat/lon` + date and the client permits outbound HTTP, query the public Open-Meteo hourly forecast endpoint (latitude, longitude, hourly temperature, humidity, surface pressure, 10 m wind speed in m/s, and wind direction). Attribute *"Weather data by Open-Meteo"* (CC-BY-4.0 non-commercial lookup), compare grid `elevation` against climb altitude, and compute windYawDeg set to normalize_180(wind_direction_10m - travel_bearing) (`0 deg ` headwind, `+/-90 deg ` crosswind, `+/-180 deg ` tailwind) per climb or one-way sector (`surface_pressure` = exact **QFE**). Keep `windMs: 0` on full loop `analyze_route_gpx` totals. If outbound HTTP is unavailable or date above 16 days, fall back to web search or ask the user.
- **Bidirectional `FTP  to  Critical Power`:** If the rider only supplies `cpWatts`, derive ftpWatts set to round(cpWatts * 0.95), supply **both** `cpWatts` and `ftpWatts`, and state the estimate in 1 plain line. If only `ftpWatts` is given, omit `cpWatts` and let the engine compute `Critical Power = round(ftp / 0.95)`.
- **Loop & qualitative "light wind" rule:** Because windMs above 0 (`windYawDeg: 0`) applies a constant 100% headwind across every kilometer of the route (and emits an `assumptionsUsed` note on routes above 30 km), ALWAYS supply **`windMs: 0`** (or `windYawDeg: 90`) on loop / out-and-back courses (start ~ finish), unspecified wind direction, or qualitative phrases like *"poco vento" / "light wind" / "brezza"*. Supply non-zero headwind/tailwind only when wind direction is known on a one-way climb or point-to-point sector.
- **Autonomous iconic-climb lookup, public records & FIT GPS identification:** When a rider names an iconic climb without exact stats and web search is available, search open public climb databases (Climbfinder, CyclingCols, Salite) AND public hill-climb/event records when a record/KOM is asked (e.g., Re Stelvio Mapei `59'27"` on Stelvio Bormio, noting segment start/finish markers can vary) to verify exact side-specific `lengthKm`, `gainM`, and `startElevationM` before calling pacing; when identifying a climb inside a FIT or GPX file, use GPS coordinates (`lat`/`lon`) rather than guessing from gain alone.
- **Mandatory SAME-turn `climb_vam` on KOM / Record prompts & altitude acclimatization (above 1,500 m):** Even when live segment leaderboards are login-gated, never stall (*"non so dirti / dammi il link"*). ALWAYS call **`calculate_cycling_physiology` (`mode: "climb_vam"`, passing `timeMinutes` + `ftpWatts`/`cpWatts` + `startElevationM` for the verified/stated record time, OR a 2-3 point `-2 / 0 / +2 min` feasibility ladder when no time is known)** in the **SAME turn** alongside `optimize_climb_pacing` (`intent: "max_effort"` + `rideContext: "solo_training"`), plus an **`acclimatized: true` vs `false`** comparison on climbs above 1,500 m (`~4.0%/1,000 m` vs `~6.3%/1,000 m` above `300 m`; supply `environment: { acclimatized: true }` on `optimize_climb_pacing` / `analyze_route_gpx`, or top-level `acclimatized: true` on `climb_vam` / `altitude_adjustment`).
- **Reference FIT during a target-climb chat & multi-month prep (above 12 weeks):** Supply `wattsSamples` (or **BOTH `avgWatts` AND locally computed 30 s `normalizedPowerWatts`** when full 1 Hz samples cannot fit in tool JSON) to `load_tss`, supply a `300-1,200`-pt `elevationProfile` to `analyze_route_gpx` (**never** write ad-hoc climb detectors), run key-climb actual-vs-model validation, and if fitting `cp_wprime` from single-race peaks exclude above 30 min (`60 min`) coasting windows from primary 2P `efforts` (`effortSource: "single_ride_or_race"`) and always feed **`recommendedPacingBaseline` (`ftpWatts` and `cpWatts`)** (Critical Power at least FTP) forward into pacing. When bridging a long-horizon watt gap (above 12 weeks), chain sequential at most 12-week `generate_training_plan` blocks - never promise a single 20-25 week call.
- **Fueling handoff (`avgPowerWatts`, `choToleranceGPerH`) & short HC bottle trade-off:** `analyze_route_gpx` automatically forwards estimated average power into its internal `fuelingEstimate`. When calling `calculate_fueling_plan` directly, supply `avgPowerWatts` (`routeSummary.estimatedAvgPowerW`, target watts, or `~0.65-0.75 * ftpWatts`) and the rider's `choToleranceGPerH` (or state the `75 g/h` default in 1 plain-language line if skipped) so cool-weather metabolic-heat sweat and fluid targets stay realistic. On short all-out hill-climbs (at most 75 min), starting well-hydrated with **1 x 750 mL bottle** (`waterMassKg: 0.75`) is faster than hauling a 2nd `+0.8 kg` bottle up an HC climb for `~200 mL` extra fluid (carry a 2nd bottle only in extreme heat or with no refill on the return).
- **GPX quality checks:** If `analyze_route_gpx` emits `routeQualityWarnings` - climbs at least 1.0 km exceeding `15.0%` average gradient can reflect a router switchback shortcut OR a genuine extreme paved wall (e.g., Muro di Sormano `1.7 km @ 17%`, Angliru-class), while raw-to-smoothed gain above 1.6x flags DEM micro-jitter. Recommend verifying against a recorded barometric FIT track or official altimetry before locking race targets.

## Validation and Error-Recovery Loop

1. **Unknown-key error (`-32602` / `InvalidParamsError`):** Read the allowed keys returned by the tool, fix misspelled names (e.g., `tempC` not `temperatureC`, `ftpWatts` not `ftp`, `rideContext` values `solo_training`/`group_granfondo`/`competitive_race`), and retry once.
2. **Both `gpxXml` and `elevationProfile` supplied:** Provide only one field (they are mutually exclusive).
3. **HTTP `413` or GPX `isError: true`:** Envelope limit is `3 MB`; GPX XML string limit is `2 MB` UTF-8. Simplify trackpoints or extract `300-1,200` `{ distanceKm, elevationM }` points into `elevationProfile`.
4. **GPX XML parse error (missing <eleabove, entities, namespaced tags):** Explain that <eleabove tags are required for climb detection and literal `&` inside <nameabove/<descabove must be escaped as an XML ampersand entity. Namespaced tags (<gpx:trkptabove) are accepted; XML comments and CDATA are ignored.
5. **`max_effort: null`:** Remaining `W'` reserve dropped below the `2,000 J` safety floor or parameters were infeasible. Present `comfort`, `tempo`, and `race` tiers instead.
6. **Poor `cp_wprime` fit (r2Power below 0.7) or extreme `climb_vam` (above 2,500 W):** Warn the rider about noisy/inconsistent inputs before passing derived targets into pacing.
