# Performance Analysis Workflows, Mode Contracts, and Error Recovery

## Imperial to Metric Conversions

| Quantity | Formula |
| --- | --- |
| Distance | mi × 1.60934 = km |
| Elevation | ft × 0.3048 = m |
| Mass | lb × 0.453592 = kg |
| Temperature | (°F - 32) × 5/9 = °C |
| Speed / wind | mph × 1.60934 = km/h (mph × 0.44704 = m/s) |

## The 6 `calculate_cycling_physiology` Modes

| Mode | Required Inputs | Key Optional Inputs | Primary Outputs & Caveat Checks |
| --- | --- | --- | --- |
| `zones` | `ftpWatts` | `hrMax`, `hrRest`, `lthr`, `age` | `powerZones` (7 Coggan zones), `sweetSpotWatts` (88–94% FTP), `hrMaxEstimated` (Tanaka/Fox), `cogganHrZones`, `karvonenHrrZones`. Watch `lthr` above `hrMax`, `hrMax` at most `hrRest`. |
| `climb_vam` | `lengthKm`, `gainM`, `weightKg`, plus **exactly one** of `timeMinutes` or `powerWatts` | `ftpWatts`, `cpWatts`, `wPrimeJ`, `startElevationM`/`altitudeM`, `acclimatized` (false default), `tempC`, `humidityPct`, `windMs`, `bikeProfile`, `roadSurface`, `draftFactor`, `waterMassKg` | `vamMPerH`, `gravityWkg`, `modeledPowerW`, `modeledWkg`, `timeLabel`, `altitudeFactor`, `heatFactor`, optional `feasibility`. Useful for no-power-meter climb audits, 2–3 point KOM/PR feasibility ladders (2 min faster, on target, 2 min slower) when live leaderboards are login-gated, and `acclimatized: true` vs `acclimatized: false` comparisons above 1,500 m. |
| `cp_wprime` | `efforts` (`durationSec`, `watts`) | `model` (`"2p"` default, `"morton3p"`), `weightKg`, `effortSource` (`"fresh_exhaustive_tests"` default, `"single_ride_or_race"`), `knownFtpWatts`, `knownCpWatts` | `cpWatts`, `wPrimeJ`, `cpWkg`, `estimatedFtpWatts` (anti-double-discount floor: the highest of `cpWatts` × 0.96 rounded, best 20-min power × 0.95, and best 60-min power), `effortSource`, `isLowerBoundOnly`, `doNotApplyAdditional095Discount`, `lowerBoundGuidance`, optional `canonical2To30MinFit` (clean 2–30 min subset when over-30-min points are passed), **always-present `recommendedPacingBaseline`** (`cpWatts` at or above `ftpWatts` for forward pacing), `r2Power`, `seeWatts`, `tteAt110PctCpSec` (`2p`) or `pMaxWatts`/`tauSec` (`morton3p`), `durability2hEstimate` (theoretical Clark et al. 2018 literature projection, not measured from a ride). ALWAYS supply `effortSource: "single_ride_or_race"` + `knownFtpWatts`/`knownCpWatts`, exclude over-30-min (60 min) coasting mass-start windows from primary 2P `efforts` (keep 2–20 min), always supply `recommendedPacingBaseline` (both `ftpWatts` and `cpWatts`) into pacing tools (never `cpWatts` below `ftpWatts`), and never multiply `cpWatts` by 0.95 again. Flag `r2Power` below 0.90 / `seeWatts` above 15 W, over-30-min race intervals, `wPrimeJ` below 5,000 J, or non-monotonic efforts. |
| `substrate_fatmax` | `weightKg` (+ either `ftpWatts` or `vo2maxMlKgMin`) | `profile` (`low`/`active`/`trained`/`very_trained`), `sex`, `fedState` (`fasted`/`fed`), `hrMax`, `hrRest` | `vo2maxMlKgMin`, `fatMax` (`powerW`, `hrBpm`, `fatGPerH`, `choGPerH`, `rer`), `fatMaxZone90PctMfo`, `crossoverPoint`. Population curves carry high individual variance. |
| `load_tss` | `movingTimeSec`, `ftpWatts` | `avgWatts`, `normalizedPowerWatts` (0 to 2500 W, pre-computed 30 s NP when full `wattsSamples` are impractical), `wattsSamples` (at most 50,000 1 Hz pts; takes precedence if at least 30 pts), `avgHr`, `maxHr`, `hrRest`, `lthr`, `sex` | `avgWatts`, `normalizedPowerW`, `variabilityIndex`, `intensityFactor`, `tss`, `tssClamped` (capped at 700), `kilojoules`, `hrTss`. Supply BOTH `avgWatts` and `normalizedPowerWatts` from local FIT or TCX parsing when streaming 1 Hz `wattsSamples` is impractical; never supply `avgWatts` alone when NP is available. |
| `altitude_adjustment` | `powerWatts`, `altitudeM` | `acclimatized` (false default) | `retentionFactor`, `adjustedPowerW`, `comparison` (acclimatized vs non-acclimatized above 300 m). |

## Post-Ride / Post-Race Telemetry Review (FIT, GPX, or Personal Ride Summaries)

Vivaldi Cycling MCP is an independent, stateless physics calculator: it makes zero external API calls, stores zero rider data, and is not affiliated with, endorsed by, or sponsored by Strava, Garmin, Wahoo, Hammerhead, or Intervals ICU. It works cleanly with user-owned FIT or GPX exports (for example, from Garmin, Wahoo, Hammerhead, or Intervals ICU) or personal ride summaries already loaded in the user's own AI client through their own connected services (such as the official Strava MCP connector for their personal subscriber data).

When the user provides a recorded FIT or GPX file or personal ride summary:

1. **Extract cleanly (never fabricate missing streams):** Compute distance, moving/elapsed time, avg/max speed, barometric/elevation gain, avg power, canonical 30 s NP, Variability Index (NP divided by average power), work (kJ), coasting % (0 W), avg HR, and avg temperature (`tempC`) if present. Extract GPS coordinates (lat/lon) of climb starts/summits to identify the actual climb and side ridden (never guess climb identity from gain alone; cross-check public climb DBs like Climbfinder, CyclingCols, Salite when needed).
2. **Build a clean 300–1,200 point profile of `distanceKm` and `elevationM`** from the recorded track and supply it directly to `analyze_route_gpx` with `elevationProfile` to avoid raw DEM noise and stay well below payload limits. **Explicitly NEVER write custom climb detectors or ad-hoc climb parsers** — `analyze_route_gpx` performs canonical smoothing and climb segmentation.
3. **Run the 3-part diagnostic chain:**
   - `calculate_cycling_physiology` (`mode: "load_tss"`, passing 1 Hz `wattsSamples`, OR when streaming thousands of samples over JSON-RPC is impractical, passing **BOTH `avgWatts` AND locally computed 30 s `normalizedPowerWatts`** — never `avgWatts` alone when NP is available) → deterministic IF, `variabilityIndex`, TSS, kJ, `hrTSS`.
   - `analyze_route_gpx` (using the extracted 300–1,200-pt `elevationProfile`, actual rider `ftpWatts`/`weightKg`, recorded avg `tempC`, `windMs: 0` on loop / out-and-back courses unless directional wind on a point-to-point route is known, and matching `intent` + `rideContext` (`"solo_training"`, `"group_granfondo"`, or `"competitive_race"`) — for example, a solo Z2 endurance ride uses `intent: "comfort"` about 65–75% Critical Power + `rideContext: "solo_training"`, a solo tempo ride uses `intent: "tempo"` about 76–87% Critical Power + `rideContext: "solo_training"`, while a front-group road race uses `intent: "race"` + `rideContext: "competitive_race"`) → physics baseline for total time, climb splits (per-climb `startKm`, `endKm`, `endElevationM`, `workKj`), `routeQualityWarnings`, and expected work.
   - `calculate_fueling_plan` (using actual duration, actual IF, actual `avgPowerWatts` for realistic metabolic-heat sweat/fluids, mean elevation, temp, and rider `choToleranceGPerH` — cross-checked against the `scenario`, `intensityFactor`, and `eahSafetyCapMlPerH` in the `fuelingEstimate` from `analyze_route_gpx`) → compare required carbs/fluids/sodium against what the rider actually consumed to spot bonking or dehydration drivers.
4. **Report Model-vs-Actual Deltas cleanly (max 6 columns):**
   - Show Actual vs Model for Total Time, Avg Speed, Key Climbs, Work (kJ), and Fueling.
   - Separate **physiology/pacing** deltas (for example, started Climb 1 at 108% Critical Power and burned W′ early) from **aerodynamic/group** deltas (drafting vs solo) and **fueling/heat** fade.
   - **Reference FIT / FIT-first pivot to target climb & single-ride `cp_wprime` lower-bound rule (no context hijack):** If the rider shared this FIT as a benchmark while planning an upcoming target climb — or pivots to a named climb/record like *"record sullo Stelvio"* — keep the ride debrief concise, **proactively web-search right away** (when web search is available) for BOTH verified climb geometry AND public hill-climb/event records (for example, Re Stelvio Mapei 59'27" on Stelvio Bormio), and call `climb_vam` + `optimize_climb_pacing` in the **SAME turn** (never say *"Non so qual è il record attuale, posso cercarlo online se vuoi"*). When fitting `cp_wprime` from peak windows extracted from a single FIT ride/race, ALWAYS supply `effortSource: "single_ride_or_race"` plus `knownFtpWatts`/`knownCpWatts` if stated, **exclude over-30-min (60 min) mass-start race windows** with descents/coasting from primary 2P `efforts` (keep 2–20 min, for example 3–5 min, 10–12 min, 20 min), treat the fit strictly as a **physiological LOWER BOUND** (even when `r2Power` is 0.98 or higher), **never multiply fitted `cpWatts` by 0.95 again**, and **always forward `recommendedPacingBaseline` (both `ftpWatts` and `cpWatts`)** (Critical Power at or above FTP, never a coasting-depressed `cpWatts` below `ftpWatts` or downgraded higher declared FTP/Critical Power). When handing off multi-month prep (over 12 weeks) to `cycling-training-plan`, chain sequential `generate_training_plan` blocks of at most 12 weeks (never promise a single 20–25 week call).
   - **Auto allometric CdA, climb draft taper & group-training check:** When `cdaM2` is omitted, the engine automatically scales `bikeProfile` CdA allometrically by (`weightKg` / 70) to the power 0.4, limited to the range 0.85 to 1.18 (0 s drift at 70 kg; explicit `cdaM2` bypasses scaling; supply `bikeMassKg` of about 7.0–7.5 kg for lightweight riders under 60 kg on XS/S frames). Implicit `rideContext` climb drafting linearly relaxes from 3.0% to 6.5% grade, reaching solo 1.00. Use `rideContext: "group_granfondo"` or `draftFactor` 0.80–0.85 for fast group training rides so group draft is not misread as pacing error.
   - **Off-road MTB / XCO & extreme-wall notes:** Technical singletrack MTB/XCO (Crr about 0.018–0.030, technical off-road descents) sits outside road/gravel pacing presets (`gravel_upright` + `rough_gravel` Crr 0.012 is a hardpack/gravel proxy only and over-predicts trail speed). For MTB/XCO files, run `calculate_cycling_physiology` (`load_tss`, `cp_wprime`, `zones`) and `calculate_fueling_plan`, which remain fully valid, and skip road/gravel speed benchmarking. Note that `routeQualityWarnings` (1 km or longer at 15% or steeper) can also fire on genuine extreme paved walls (for example, Muro di Sormano 1.7 km at 17%) — verify against official race altimetry.

## A/B Ride or Race Comparison Framework

When comparing Ride A vs Ride B (for example, two editions of the same course or two training blocks):

1. Normalize both rides to identical units (km, m, W, W/kg, kJ, IF, TSS, `tempC`).
2. Present a compact 4-to-5-column table ("Metric", "Ride A", "Ride B", "Delta") highlighting time/speed/power/HR efficiency (W/bpm or cardiac drift when HR is present).
3. Attribute the delta explicitly across the 4 physical levers:
   - **Engine:** change in average/normalized power or climb W/kg.
   - **Mass:** rider + bike + water change.
   - **Pacing & Drafting:** lower Variability Index (smoother pacing) or better pack positioning (CdA_eff).
   - **Conditions & Fueling:** temperature/humidity/wind shift or late-ride carb/fluid retention.

## Limiter-to-Improvement Routing Matrix

| Observed Pattern | Likely Primary Limiter | Diagnostic Check | Recommended Handoff |
| --- | --- | --- | --- |
| High HR / blowing up on climbs 15–45 min, low W/kg | Sustained aerobic threshold (FTP/CP) or power-to-weight | `zones` + `climb_vam` feasibility | `cycling-training-plan` (`threshold_development` or `pyramidal`) |
| Survives steady climbs, dropped on 1–5 min surges/crests | Anaerobic capacity (W′) or VO₂max repeatability | `cp_wprime` (`2p` or `morton3p`) | `cycling-training-plan` (`vo2max_block` or `race_specific`) |
| Strong first 2 h, sharp power drop after 2.5–4 h | Durability drift and/or under-fueling (below 60 g/h CHO) | `durability2hEstimate` from `cp_wprime` + `calculate_fueling_plan` audit | `endurance-fueling` + `cycling-training-plan` (`granfondo_prep` / `base_building`) |
| Legs heavy across multiple rides, high ATL / low HR response | Acute fatigue / overload (TSB below -25) | `load_tss` recent load check | `cycling-training-plan` (`readinessState: "fatigued"`) |
| High CHO burn at easy Z2 pace, poor long-ride economy | Aerobic base / fat oxidation ceiling | `substrate_fatmax` + `zones` | `cycling-training-plan` (`base_building` or `polarized`) |

## Error-Recovery Loop

1. **Unknown-key / schema error (-32602):** `calculate_cycling_physiology` accepts a strict set of keys for each `mode`. Remove keys belonging to a different mode (for example, do not supply `weightKg` to `zones`, or `ftpWatts` to `altitude_adjustment`) and retry once.
2. **`climb_vam` both `timeMinutes` and `powerWatts` supplied:** Supply **exactly one** of them.
3. **`cp_wprime` insufficient or inverted efforts:** `2p` needs at least 2 distinct durations of 120 s or longer; `morton3p` needs at least 4 efforts, including one of 15 s or shorter and one of 300 s or longer, with shorter durations producing higher power.
4. **`load_tss` above 50,000 samples (or large local FIT stream):** Compute canonical 30 s rolling NP locally and supply **BOTH `avgWatts` AND `normalizedPowerWatts`** + `movingTimeSec` (fall back to `avgWatts` alone only when NP is genuinely unavailable, and note clearly that true NP was omitted).
