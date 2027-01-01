# Performance Analysis Workflows, Mode Contracts, and Error Recovery

## Imperial to Metric Conversions

| Quantity | Formula |
| --- | --- |
| Distance | `mi * 1.60934 = km` |
| Elevation | `ft * 0.3048 = m` |
| Mass | `lb * 0.453592 = kg` |
| Temperature | `( deg F - 32) * 5/9 =  deg C` |
| Speed / wind | `mph * 1.60934 = km/h` (`mph * 0.44704 = m/s`) |

## The 6 `calculate_cycling_physiology` Modes

| Mode | Required Inputs | Key Optional Inputs | Primary Outputs & Caveat Checks |
| --- | --- | --- | --- |
| `zones` | `ftpWatts` | `hrMax`, `hrRest`, `lthr`, `age` | `powerZones` (7 Coggan zones), `sweetSpotWatts` (88-94% FTP), `hrMaxEstimated` (Tanaka/Fox), `cogganHrZones`, `karvonenHrrZones`. Watch lthr above hrMax, hrMax at most hrRest. |
| `climb_vam` | `lengthKm`, `gainM`, `weightKg`, plus **exactly one** of `timeMinutes` or `powerWatts` | `ftpWatts`, `cpWatts`, `wPrimeJ`, `startElevationM`/`altitudeM`, `acclimatized` (`false` default), `tempC`, `humidityPct`, `windMs`, `bikeProfile`, `roadSurface`, `draftFactor`, `waterMassKg` | `vamMPerH`, `gravityWkg`, `modeledPowerW`, `modeledWkg`, `timeLabel`, `altitudeFactor`, `heatFactor`, optional `feasibility`. Useful for no-power-meter climb audits, 2-3 point KOM/PR feasibility ladders (`-2 / 0 / +2 min`) when live leaderboards are login-gated, and `acclimatized: true` vs `false` comparisons above 1,500 m. |
| `cp_wprime` | `efforts[]` (`durationSec`, `watts`) | `model` (`"2p"` default, `"morton3p"`), `weightKg`, `effortSource` (`"fresh_exhaustive_tests"` default, `"single_ride_or_race"`), `knownFtpWatts`, `knownCpWatts` | `cpWatts`, `wPrimeJ`, `cpWkg`, `estimatedFtpWatts` (anti-double-discount floor at least max(round(cpWatts * 0.96), 0.95*P_20m, P_60m)), `effortSource`, `isLowerBoundOnly`, `doNotApplyAdditional095Discount`, `lowerBoundGuidance`, optional `canonical2To30MinFit` (clean `2-30 min` subset when above 30 min points are passed), **always-present `recommendedPacingBaseline`** (cpWatts at least ftpWatts for forward pacing), `r2Power`, `seeWatts`, `tteAt110PctCpSec` (`2p`) or `pMaxWatts`/`tauSec` (`morton3p`), `durability2hEstimate` (theoretical Clark et al. 2018 literature projection, not measured from a ride). ALWAYS supply `effortSource: "single_ride_or_race"` + `knownFtpWatts`/`knownCpWatts`, exclude above 30 min (`60 min`) coasting mass-start windows from primary 2P `efforts` (keep `2-20 min`), always supply `recommendedPacingBaseline` (`ftpWatts` and `cpWatts`) into pacing tools (never cpWatts below ftpWatts), and never multiply `cpWatts` by `0.95` again. Flag r2Power below 0.90 / seeWatts above 15 W, above 30 min race intervals, wPrimeJ below 5,000 J, or non-monotonic efforts. |
| `substrate_fatmax` | `weightKg` (+ either `ftpWatts` or `vo2maxMlKgMin`) | `profile` (`low`/`active`/`trained`/`very_trained`), `sex`, `fedState` (`fasted`/`fed`), `hrMax`, `hrRest` | `vo2maxMlKgMin`, `fatMax` (`powerW`, `hrBpm`, `fatGPerH`, `choGPerH`, `rer`), `fatMaxZone90PctMfo`, `crossoverPoint`. Population curves carry high individual variance. |
| `load_tss` | `movingTimeSec`, `ftpWatts` | `avgWatts`, `normalizedPowerWatts` (`0..2500 W`, pre-computed 30 s NP when full `wattsSamples` are impractical), `wattsSamples[]` (at most 50,000 1 Hz pts; takes precedence if at least 30 pts), `avgHr`, `maxHr`, `hrRest`, `lthr`, `sex` | `avgWatts`, `normalizedPowerW`, `variabilityIndex`, `intensityFactor`, `tss`, `tssClamped` (MAX_TSS set to 700), `kilojoules`, `hrTss`. Supply BOTH `avgWatts` and `normalizedPowerWatts` from local FIT or TCX parsing when streaming 1 Hz `wattsSamples` is impractical; never supply `avgWatts` alone when NP is available. |
| `altitude_adjustment` | `powerWatts`, `altitudeM` | `acclimatized` (`false` default) | `retentionFactor`, `adjustedPowerW`, `comparison` (acclimatized vs non-acclimatized above `300 m`). |

## Post-Ride / Post-Race Telemetry Review (FIT, GPX, or Personal Ride Summaries)

Vivaldi Cycling MCP is an independent, stateless physics calculator: it makes zero external API calls, stores zero rider data, and is not affiliated with, endorsed by, or sponsored by Strava, Garmin, Wahoo, Hammerhead, or Intervals. It works cleanly with user-owned FIT or GPX exports (e.g., from Garmin, Wahoo, Hammerhead, or Intervals) or personal ride summaries already loaded in the user's own AI client through their own connected services (such as the official Strava MCP connector for their personal subscriber data).

When the user provides a recorded FIT or GPX file or personal ride summary:

1. **Extract cleanly (never fabricate missing streams):** Compute distance, moving/elapsed time, avg/max speed, barometric/elevation gain, avg power, canonical 30 s NP, Variability Index (`NP / avgPower`), work (`kJ`), coasting % (`0 W`), avg HR, and avg temperature (`tempC`) if present. Extract GPS coordinates (`lat`/`lon`) of climb starts/summits to identify the actual climb and side ridden (never guess climb identity from gain alone; cross-check public climb DBs like Climbfinder, CyclingCols, Salite when needed).
2. **Build a clean 300-1,200 pt `{ distanceKm, elevationM }` profile** from the recorded track and supply it directly to `analyze_route_gpx(elevationProfile)` to avoid raw DEM noise and stay well below payload limits. **Explicitly NEVER write ad-hoc climb detectors or ad-hoc climb parsers** - `analyze_route_gpx` performs canonical smoothing and climb segmentation.
3. **Run the 3-part diagnostic chain:**
   - `calculate_cycling_physiology` (`mode: "load_tss"`, passing 1 Hz `wattsSamples`, OR when streaming thousands of samples over JSON-RPC is impractical, passing **BOTH `avgWatts` AND locally computed 30 s `normalizedPowerWatts`** - never `avgWatts` alone when NP is available)  ->  deterministic `IF`, `variabilityIndex`, `TSS`, `kJ`, `hrTSS`.
   - `analyze_route_gpx` (using the extracted `300-1,200`-pt `elevationProfile`, actual rider `ftpWatts`/`weightKg`, recorded avg `tempC`, `windMs: 0` on loop / out-and-back courses unless directional wind on a point-to-point route is known, and matching `intent` + `rideContext: "solo_training" | "group_granfondo" | "competitive_race"` - e.g., a solo Z2 endurance ride uses `intent: "comfort"` `~65-75% Critical Power` + `rideContext: "solo_training"`, a solo tempo ride uses `intent: "tempo"` `~76-87% Critical Power` + `rideContext: "solo_training"`, while a front-group road race uses `intent: "race"` + `rideContext: "competitive_race"`)  ->  physics baseline for total time, climb splits (`climbs[].startKm`, `endKm`, `endElevationM`, `workKj`), `routeQualityWarnings`, and expected work.
   - `calculate_fueling_plan` (using actual duration, actual `IF`, actual `avgPowerWatts` for realistic metabolic-heat sweat/fluids, mean elevation, temp, and rider `choToleranceGPerH` - cross-checked against `analyze_route_gpx.fuelingEstimate.scenario`/`intensityFactor`/`eahSafetyCapMlPerH`)  ->  compare required carbs/fluids/sodium against what the rider actually consumed to spot bonking or dehydration drivers.
4. **Report Model-vs-Actual Deltas cleanly (max 6 columns):**
   - Show Actual vs Model for Total Time, Avg Speed, Key Climbs, Work (kJ), and Fueling.
   - Separate **physiology/pacing** deltas (e.g., started Climb 1 at `108% Critical Power` and burned W' early) from **aerodynamic/group** deltas (drafting vs solo) and **fueling/heat** fade.
   - **Reference FIT / FIT-first pivot to target climb & single-ride `cp_wprime` lower-bound rule (no context hijack):** If the rider shared this FIT as a benchmark while planning an upcoming target climb - or pivots to a named climb/record like *"record sullo Stelvio"* - keep the ride debrief concise, **proactively web-search right away** (when web search is available) for BOTH verified climb geometry AND public hill-climb/event records (e.g., Re Stelvio Mapei `59'27"` on Stelvio Bormio), and call `climb_vam` + `optimize_climb_pacing` in the **SAME turn** (never say *"Non so qual e il record attuale, posso cercarlo online se vuoi"*). When fitting `cp_wprime` from peak windows extracted from a single FIT ride/race, ALWAYS supply `effortSource: "single_ride_or_race"` plus `knownFtpWatts`/`knownCpWatts` if stated, **exclude above 30 min (`60 min`) mass-start race windows** with descents/coasting from primary 2P `efforts` (keep `2-20 min`, e.g., `3-5 min`, `10-12 min`, `20 min`), treat the fit strictly as a **physiological LOWER BOUND** (even at r2Power at least 0.98), **never multiply fitted `cpWatts` by `0.95` again**, and **always forward `recommendedPacingBaseline` (`ftpWatts` and `cpWatts`)** (Critical Power at least FTP, never a coasting-depressed cpWatts below ftpWatts or downgraded higher declared FTP/Critical Power). When handing off multi-month prep (above 12 weeks) to `cycling-training-plan`, chain sequential at most 12-week `generate_training_plan` blocks (never promise a single 20-25 week call).
   - **Auto allometric `CdA`, climb draft taper & group-training check:** When `cdaM2` is omitted, the engine automatically scales `bikeProfile` `CdA` allometrically by `clamp((weightKg / 70)^0.4, 0.85, 1.18)` (`0 s` drift at `70 kg`; explicit `cdaM2` bypasses scaling; supply `bikeMassKg ~7.0-7.5 kg` for lightweight below 60 kg riders on XS/S frames). Implicit `rideContext` climb drafting linearly relaxes `3.0%  ->  6.5%` to solo `1.00`. Use `rideContext: "group_granfondo"` or draftFactor set to 0.80-0.85 for fast group training rides so group draft is not misread as pacing error.
   - **Off-road MTB / XCO & extreme-wall notes:** Technical singletrack MTB/XCO (`Crr ~0.018-0.030`, technical off-road descents) sits outside road/gravel pacing presets (`gravel_upright` + `rough_gravel` Crr set to 0.012 is a hardpack/gravel proxy only and over-predicts trail speed). For MTB/XCO files, run `calculate_cycling_physiology` (`load_tss`, `cp_wprime`, `zones`) and `calculate_fueling_plan`, which remain fully valid, and skip road/gravel speed benchmarking. Note that `routeQualityWarnings` (>= 1 km @ at least 15%) can also fire on genuine extreme paved walls (e.g., Muro di Sormano `1.7 km @ 17%`) - verify against official race altimetry.

## A/B Ride or Race Comparison Framework

When comparing Ride A vs Ride B (e.g., two editions of the same course or two training blocks):

1. Normalize both rides to identical units (`km`, `m`, `W`, `W/kg`, `kJ`, `IF`, `TSS`, `tempC`).
2. Present a compact 4-to-5-column table (`Metric | Ride A | Ride B | Delta`) highlighting time/speed/power/HR efficiency (`W/bpm` or cardiac drift when HR is present).
3. Attribute the delta explicitly across the 4 physical levers:
   - **Engine:** change in average/normalized power or climb W/kg.
   - **Mass:** rider + bike + water change.
   - **Pacing & Drafting:** lower Variability Index (smoother pacing) or better pack positioning (`CdA_eff`).
   - **Conditions & Fueling:** temperature/humidity/wind shift or late-ride carb/fluid retention.

## Limiter-to-Improvement Routing Matrix

| Observed Pattern | Likely Primary Limiter | Diagnostic Check | Recommended Handoff |
| --- | --- | --- | --- |
| High HR / blowing up on climbs `15-45 min`, low `W/kg` | Sustained aerobic threshold (`FTP`/`Critical Power`) or power-to-weight | `zones` + `climb_vam` feasibility | `cycling-training-plan` (`threshold_development` or `pyramidal`) |
| Survives steady climbs, dropped on `1-5 min` surges/crests | Anaerobic capacity (`W'`) or VO2max repeatability | `cp_wprime` (`2p` or `morton3p`) | `cycling-training-plan` (`vo2max_block` or `race_specific`) |
| Strong first 2 h, sharp power drop after `2.5-4 h` | Durability drift and/or under-fueling (below 60 g/h CHO) | `cp_wprime.durability2hEstimate` + `calculate_fueling_plan` audit | `endurance-fueling` + `cycling-training-plan` (`granfondo_prep` / `base_building`) |
| Legs heavy across multiple rides, high `ATL` / low HR response | Acute fatigue / overload (TSB below -25) | `load_tss` recent load check | `cycling-training-plan` (`readinessState: "fatigued"`) |
| High CHO burn at easy Z2 pace, poor long-ride economy | Aerobic base / fat oxidation ceiling | `substrate_fatmax` + `zones` | `cycling-training-plan` (`base_building` or `polarized`) |

## Error-Recovery Loop

1. **Unknown-key / schema error (`-32602`):** `calculate_cycling_physiology` uses a strict `oneOf` discriminated on `mode`. Remove keys belonging to a different mode (e.g., do not supply `weightKg` to `zones`, or `ftpWatts` to `altitude_adjustment`) and retry once.
2. **`climb_vam` both `timeMinutes` and `powerWatts` supplied:** Supply **exactly one** of them.
3. **`cp_wprime` insufficient or inverted efforts:** `2p` needs at least 2 distinct durations at least 120 s; `morton3p` needs at least 4 efforts including at most 15 s and at least 300 s, with shorter durations producing higher power.
4. **`load_tssabove 50,000 samples (or large local FIT stream):** Compute canonical 30 s rolling NP locally and supply **BOTHavgWatts` AND `normalizedPowerWatts`** + `movingTimeSec` (fall back to `avgWatts` alone only when NP is genuinely unavailable, and note clearly that true NP was omitted).
