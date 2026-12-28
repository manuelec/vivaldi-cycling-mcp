# Pacing Presets, Unit Conversions, and Error Recovery

## Imperial to Metric Conversions

| Quantity | Formula |
| --- | --- |
| Distance | `mi * 1.60934 = km` |
| Elevation | `ft * 0.3048 = m` |
| Mass | `lb * 0.453592 = kg` |
| Temperature | `(°F - 32) * 5/9 = °C` |
| Wind / speed | `mph * 0.44704 = m/s` (`mph * 1.60934 = km/h`) |

## Physics Presets

| Category | Preset | Value |
| --- | --- | --- |
| `bikeProfile` | `tt_aero` | `CdA = 0.22 m²`, `8.2 kg` |
| `bikeProfile` | `pro_aero_road` | `CdA = 0.26 m²`, `6.8 kg` |
| `bikeProfile` | `race_road_drops` | `CdA = 0.30 m²`, `7.4 kg` |
| `bikeProfile` | `standard_road_hoods` (default) | `CdA = 0.32 m²`, `8.0 kg` |
| `bikeProfile` | `endurance_upright` | `CdA = 0.38 m²`, `8.8 kg` |
| `bikeProfile` | `gravel_upright` | `CdA = 0.42 m²`, `9.5 kg` |
| `roadSurface` | `velodrome_tt_slick` / `smooth_race_tarmac` | `Crr = 0.0025` / `0.0030` |
| `roadSurface` | `standard_road_tarmac` (default) / `rough_tarmac_chipseal` | `Crr = 0.0035` / `0.0048` |
| `roadSurface` | `training_tires` / `cobbles_pave` | `Crr = 0.0052` / `0.0070` |
| `roadSurface` | `fine_gravel` / `rough_gravel` | `Crr = 0.0080` / `0.0120` |
| `drivetrainEff` | Waxed / clean (default) / wet or gravel | `0.98` / `0.97` / `0.955` |
| `draftFactor` | Solo / granfondo pack / 2-rider / small group / peloton | `1.00` / `0.82` / `0.75` / `0.65` / `0.55` |

## Riding Context (`rideContext`) Defaults

Supported on both `analyze_route_gpx` and `optimize_climb_pacing`. An explicit `draftFactor` always takes precedence over the context default.

| `rideContext` | Default `draftFactor` | Steep Descent Speed Cap (`-4%` to `-7.5%`) | Coupled Fueling `scenario` | Best For |
| --- | :---: | :---: | --- | --- |
| `"training"` (default) | `1.00` (solo) | `52 → 43 km/h` (open road) | `comfort→endurance`, `tempo→tempo`, `race/max→race` | Solo rides, open-road training, backward-compatible pacing |
| `"granfondo"` | `0.82` (mixed pack) | `58 → 49 km/h` (sportive) | `comfort→endurance`, else `gran_fondo` | Mass-start sportives and amateur granfondos |
| `"race"` | `0.75` (front group) | `62 → 52.5 km/h` (closed road) | `comfort→gran_fondo`, else `race` | Competitive front-group road races with surges (higher VI) |

## Effective Drag Area (`CdA_eff`), Body-Size Scaling & Domain Guardrails

- **Do not stack `pro_aero_road` (`0.26 m²`) + aggressive `draftFactor` (`<= 0.65`) blindly on rolling terrain:** That implies `CdA_eff <= 0.169 m²`, which systematically predicts unrealistically fast speeds on real open/rolling courses with turns, crosswinds, and surges. Validated real-world competitive granfondo effective drag sits near **`CdA_eff ≈ 0.24–0.27 m²`** (e.g., `standard_road_hoods × 0.75–0.85` or `pro_aero_road × 0.90–1.00`).
- **Body-size `CdA` / bike-mass & group-training guidance:** Default `standard_road_hoods` (`CdA = 0.32 m²`, `8.0 kg`) represents a ~`70–75 kg` road rider. Lightweight/petite riders (`< 60 kg`) typically sit near `CdA = 0.28–0.30 m²` with lighter XS/S bikes (`~7.0–7.5 kg`), while taller/heavier riders (`> 85 kg`) sit closer to `0.35–0.38 m²`. Match `race_road_drops` or explicit `cdaM2`/`bikeMassKg` when known, and use `draftFactor = 0.80–0.85` (or `rideContext: "granfondo"`) for fast group training rides.
- **Off-road MTB / XCO boundary:** Technical singletrack MTB/XCO (`Crr ~0.018–0.030`, technical off-road descents) is outside road/gravel pacing presets (`gravel_upright` + `rough_gravel` `Crr = 0.012` is a hardpack/gravel proxy only and will still over-predict speed on technical singletrack). Point MTB riders to `calculate_cycling_physiology` (`load_tss`, `cp_wprime`, `zones`) and `calculate_fueling_plan`, which remain fully valid off-road.
- **GPX quality checks:** If `analyze_route_gpx` emits route quality warnings — such as a climb `>= 1.0 km` exceeding `15%` average gradient (typical router switchback shortcut) or raw-to-smoothed elevation gain `> 1.6×` (DEM micro-jitter) — call them out clearly and recommend cross-checking against a recorded barometric `.fit` track or official altimetry before locking race targets.

## Validation and Error-Recovery Loop

1. **Unknown-key error (`-32602` / `InvalidParamsError`):** Read the allowed keys returned by the tool, fix misspelled names (e.g., `tempC` not `temperatureC`, `ftpWatts` not `ftp`, `bikeProfile` not `bike`), and retry once.
2. **Both `gpxXml` and `elevationProfile` supplied:** Pass only one field (they are mutually exclusive).
3. **HTTP `413` or GPX `isError: true`:** Envelope limit is `3 MB`; GPX XML string limit is `2 MB` UTF-8. Simplify trackpoints or extract `300–1,200` `{ distanceKm, elevationM }` points into `elevationProfile`.
4. **GPX XML parse error (missing `<ele>`, entities, namespaced tags):** Explain that `<ele>` tags are required for climb detection and literal `&` inside `<name>`/`<desc>` must be escaped as `&amp;`. Namespaced tags (`<gpx:trkpt>`) are accepted; XML comments and CDATA are ignored.
5. **`max_effort: null`:** Remaining `W′` reserve dropped below the `2,000 J` safety floor or parameters were infeasible. Present `comfort`, `tempo`, and `race` tiers instead.
6. **Poor `cp_wprime` fit (`r2Power < 0.7`) or extreme `climb_vam` (`> 2,500 W`):** Warn the rider about noisy/inconsistent inputs before passing derived targets into pacing.
