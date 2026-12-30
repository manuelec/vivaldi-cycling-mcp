# Formulas and Scientific Frameworks

Equations and presets implemented in `src/`. Identical inputs always produce identical outputs.

---

## 1. Road Power Balance and Environmental Drag (`src/physics.ts`)

At flat speeds around 37 km/h, aerodynamic drag accounts for nearly 90% of resistive power. On an 8% climb, gravity exceeds 90% and system mass dominates finish time. Temperature, altitude, humidity, road roughness, wind, and drafting all enter the same force-balance equation.

**Exact equations:**

```math
\theta = \arctan\left(\frac{g}{100}\right)
```

```math
P_{\text{pedal}} = \frac{\left(m g_0 \sin\theta + m g_0 C_{rr} \cos\theta + \frac{1}{2} \rho C_d A d_{\text{draft}} \text{sgn}(v_{\text{air}}) v_{\text{air}}^2\right) v}{\eta_{\text{drive}}}
```

where $`m = m_{\text{rider}} + m_{\text{bike}} + m_{\text{gear}} + m_{\text{water}}`$, $`g_0 = 9.81\ \text{m/s}^2`$, $`v_{\text{air}} = v + v_{\text{wind}}\cos(\psi)`$, and $`\eta_{\text{drive}} = 0.97`$ by default.

**Humid barometric air density** (ambient temperature $T$ in °C measured at ride altitude $h$, avoiding double lapse-rate cooling):

```math
P_{\text{sat,Pa}} = 610.94 \exp\left(\frac{17.625 T}{T + 243.04}\right), \qquad p_v = \min\left(0.5 P_{\text{Pa}}, \frac{\text{RH}}{100} P_{\text{sat,Pa}}\right), \qquad p_d = \max(100, P_{\text{Pa}} - p_v)
```

```math
\rho = \frac{p_d}{287.058 (T + 273.15)} + \frac{p_v}{461.495 (T + 273.15)}
```

When `barometricPressureHpa` is supplied, it represents **QFE** (actual station air pressure at ride altitude, `550-1060 hPa`), not sea-level-reduced QNH. Otherwise $P_{\text{Pa}}$ is computed from the ISA tropospheric hypsometric formula.

**Power share at 250 W wheel power** (computed directly from `solveVelocityFromPower`: 72 kg rider, 8 kg bike, $`C_dA = 0.32\ \text{m}^2`$, $`C_{rr} = 0.0035`$, sea level, `18 °C`, `50% RH`, $\rho = 1.2077\ \text{kg/m}^3$, $`\eta_{\text{drive}} = 1.00`$):

```mermaid
xychart-beta
  title "Watt Share by Gradient (% of 250 W Wheel Power)"
  x-axis ["0%", "2%", "4%", "6%", "8%", "10%", "12%", "14%"]
  y-axis "Share (%)" 0 --> 100
  line "Gravity" [0, 51, 76, 87, 92, 95, 96, 97]
  line "Aero Drag" [89, 41, 17, 8, 4, 2, 1, 1]
  line "Rolling" [11, 8, 7, 5, 4, 3, 3, 2]
```

Corresponding steady speeds: `37.7`, `29.0`, `21.8`, `16.7`, `13.2`, `10.9`, `9.2`, and `8.0 km/h`.

**Physiological scaling:**

- **Allometric body-size `CdA` scaling:** When `equipment.cdaM2` is omitted and rider mass is supplied, preset `CdA` scales via `baseCda * clamp((weightKg / 70)^0.4, 0.85, 1.18)` (reference `70 kg`, preserving `0 s` drift at `70 kg` and `0 s` parity between `climb_vam` and `optimize_climb_pacing`; explicit `cdaM2` bypasses scaling 100%).
- **Gradient-relaxed climb drafting:** Under implicit `rideContext` drafting (`solo_training = 1.00`, `group_granfondo = 0.82`, `competitive_race = 0.75`), climb drafting tapers linearly from `resolved.draftFactor` at `<= 3.0%` grade up to `1.00` (solo) at `>= 6.5%`, mirroring descent draft relaxation. Explicit `draftFactor` remains unrelaxed.
- **FTP to Critical Power:** `CP = round(FTP / 0.95)` when explicit `cpWatts` is omitted.
- **Altitude hypoxia:** aerobic power retention (`CP`/`FTP`) begins dropping above **`300 m`** (`6.3% / 1,000 m` unacclimatized, floor `0.55`; `4.0% / 1,000 m` acclimatized, floor `0.65`). $W'$ is held constant across altitude (Shearman et al. 2016).
- **Heat strain:** Steadman shade apparent-temperature proxy applies `0.5%` derating per `1 °C` above `24 °C` heat index, capped at `-15%` (floor `0.85`).

| Surface preset | $C_{rr}$ | Typical road |
| --- | --- | --- |
| `velodrome_tt_slick` | `0.0025` | Velodrome or TT race slick tires |
| `smooth_race_tarmac` | `0.0030` | Smooth race tarmac |
| `standard_road_tarmac` | `0.0035` | Typical paved road (default) |
| `rough_tarmac_chipseal` | `0.0048` | Worn rural or alpine chipseal |
| `training_tires` | `0.0052` | Durable training clinchers |
| `cobbles_pave` | `0.0070` | Cobbles / pavé |
| `fine_gravel` | `0.0080` | Compact fine gravel |
| `rough_gravel` | `0.0120` | Loose or rough gravel |

| Bike preset | $C_dA$ (m²) | Bike mass | Position |
| --- | --- | --- | --- |
| `tt_aero` | `0.22` | `8.2 kg` | TT / triathlon aerobars |
| `pro_aero_road` | `0.26` | `6.8 kg` | Aero road race bike (tucked) |
| `race_road_drops` | `0.30` | `7.4 kg` | Race road (drops) |
| `standard_road_hoods` | `0.32` | `8.0 kg` | Standard road (hoods, default) |
| `endurance_upright` | `0.38` | `8.8 kg` | Endurance road (upright) |
| `gravel_upright` | `0.42` | `9.5 kg` | Gravel bike (upright) |

---

## 2. Skiba W′bal, DP Pacing, and Inter-Climb Transitions (`src/physics.ts`)

$W'$ (Joules) represents finite work capacity above Critical Power (`CP`). Exceeding `CP` depletes $W'$; riding below `CP` reconstitutes it exponentially with a recovery time constant $\tau_{W'}$ that shortens at lower recovery power.

- When $P > \text{CP}$: $\Delta W' = -(P - \text{CP})\Delta t$.
- When $P < \text{CP}$ (Skiba et al. 2012/2015):

```math
\tau_{W'} = 546 \exp\bigl(-0.01 (\text{CP} - P)\bigr) + 316, \qquad W'(t + \Delta t) = W'_0 - \bigl(W'_0 - W'(t)\bigr) \exp\left(-\frac{\Delta t}{\tau_{W'}}\right)
```

`WPrimeBalance.update()` ignores non-finite or non-positive durations so bad samples never propagate `NaN`.

**Inter-climb transitions:** Between consecutive climbs, `optimize_climb_pacing` shares the same `rideContext`- and `intent`-aware grade-binned power curve (`interpolateGradePowerFactor`) and technical descent speed caps (`DESCENT_PHYSICS_BY_CONTEXT`) as `analyze_route_gpx` so `comfort`, `tempo`, `race`, and `max_effort` produce distinct, realistic non-climb transit speeds. All internal simulation passes share `effectiveCp` and transition logic.

**Four effort tiers, 3-sector `pacingSplits`, and `tierGuidance`:** Strict ordering holds when feasible (`comfort < tempo < race < max_effort`). The Dynamic Programming (DP) solver for `max_effort` enforces a hard `2,000 J` safety floor (`DP_MIN_WPRIME_J`). Every climb also returns:
- **`climbs[].pacingSplits`:** `3` equal-distance elevation/gradient-coupled sectors (`lower`, `middle`, `upper` for climbs `>= 1.5 km`, or `1` `full` sector `< 1.5 km`) scaling `targetPowerW` and `singleClimbMaxEffortW` proportionally to each sector's `localEffectiveCpW` so high-altitude climbs naturally taper target power downward as elevation rises (GPX/`.fit` climbs sample actual smoothed elevations at `0% / 33% / 66% / 100%`).
- **`climbs[].tierGuidance`:** Distinguishes `singleClimbTtOrPr` (`max_effort`, keeping `>= 2,000 J` summit W′ reserve for a single dry hill-climb TT/PR/KOM), `steadyAerobicThreshold` (`100%` altitude/heat-adjusted `effectiveCpW`), and `multiClimbGranfondo` (`race`, conserving W′ across multi-climb events).
- **Sensitivity & steep-climb bike check:** Sensitivity hints compare each climb against its own baseline target power; selecting `bikeProfile: "tt_aero"` (`8.2 kg`) on any climb `>= 6.0%` appends an explicit assumption note highlighting lighter road-bike setups (`race_road_drops` `7.4 kg` / `pro_aero_road` `6.8 kg`).

```mermaid
flowchart LR
  C1["Climb 1\nDeplete W' above CP"] --> V1["Valley / Descent\nRecover W' (tau_W')"]
  V1 --> C2["Climb 2\nStart with updated W'_bal\n& local effectiveCp"]
  C2 --> Floor["DP Safety Floor\nW'_bal >= 2,000 J"]
```

When `totalDistanceKm` exceeds the sum of climb lengths, `optimize_climb_pacing` preserves `totalTimeSec` as the sum of climb times (`totalClimbTimeSec`) and also reports optional `estimatedNonClimbDistanceKm`, `estimatedNonClimbTimeSec`, and `estimatedTotalRouteTimeSec`.

---

## 3. GPX Filtering and Climb Detection (`src/gpxParser.ts`)

Raw GPS tracks contain barometric and horizontal jitter that inflates total elevation gain. The parser strips comments and CDATA, validates XML safety, computes cumulative Haversine distances (`sqrt(max(0, 1 - a))`), backfills leading missing `<ele>` values from the first valid elevation, smooths the signal, detects sustained climbs, and couples route work into fueling.

```mermaid
flowchart LR
  XML["Raw GPX XML\n<= 2 MB · <= 50k pts"] --> Sec["Zero-DOM Scanner\nStrips comments/CDATA\nBlocks DTD/XXE/entities"]
  Sec --> Hav["Haversine Distance\nBackfills leading missing ele"]
  Hav --> Smooth["Uniform Moving Average\n+ 2x Gaussian (sigma=8)"]
  Smooth --> Climbs["Climb Detection\nmore_climbs / major_climbs"]
  Climbs --> Pace["optimizeClimbPacing\nW'-aware splits"]
  Pace --> Fuel["calculateFuelingPlan\nmodeled IF · mean elevation"]
```

- **Smoothing method:** `smoothElevationAdvanced` applies a prefix-sum `O(N)` **uniform moving average** (not a polynomial Savitzky-Golay filter), followed by two Gaussian passes (`sigma = 8`). Tracks shorter than the smoothing window keep raw points so short synthetic climbs retain true elevation gain.
- **Compact `elevationProfile`:** Sparse `{ distanceKm, elevationM }` arrays are uniformly resampled at `15 m` intervals before climb detection (`downsampled` stays `false` unless raw input exceeds `4,000` points).
- **Route quality warnings:** Top-level `routeQualityWarnings[]` flags detected climbs `>= 1.0 km` exceeding `15.0%` average gradient (which may reflect a router switchback shortcut OR a genuine extreme paved wall such as Muro di Sormano/Angliru — verify against official altimetry) and raw-to-smoothed positive gain ratios `> 1.6×` (when smoothed gain `>= 200 m`, indicating DEM jitter).
- **Context-aware segment physics & coupled fueling (empirical heuristics):** `rideContext` (`"solo_training"` default solo `1.00`, `"group_granfondo"` mixed pack `0.82`, `"competitive_race"` front group `0.75`) governs default drafting (explicit `draftFactor` takes precedence), continuous 7-knot grade-binned non-climb power curves (`-7%` to `+4.5%`) with gentle cumulative durability drift after `2 h` (`3%/h` down to `0.88`), descent draft relaxation (`-1%` to `-5%`), cornering/braking drag (`< -2%`), and tapered steep-descent speed caps (`solo_training` `52→43`, `group_granfondo` `58→49`, `competitive_race` `62→52.5 km/h`). Note that the `group_granfondo` preset (`0.82`, `58→49 km/h`) and 7-knot non-climb power curve are **empirically calibrated heuristics (small N, pending broader multi-athlete validation)**. Normalized Power combines 4th-power terrain variability (`viTerrain`) in quadrature with context-scaled surge VI (`viSurge`) to derive `modeledIf`, and `fuelingEstimate` exposes `scenario`, `intensityFactor`, and `eahSafetyCapMlPerH` using distance-weighted mean elevation (never summit `maxElevationM`).
- **v1.2 roadmap notes:** Planned future extensions include lat/lon descent sinuosity for distinguishing straight wide alpine descents from tight switchbacks, and optional MTB/XCO singletrack presets.

---

## 4. Dual-Transporter Fueling and EAH-Safe Hydration (`src/fueling.ts`)

SGLT1 glucose absorption saturates near `60 g/h`; adding fructose activates GLUT5 transport, enabling higher exogenous oxidation when the gut is trained. On fluids, over-drinking beyond sweat loss raises the risk of exercise-associated hyponatremia (EAH).

| Target CHO rate (g/h) | `glucoseFructoseRatio` | Transport pathway |
| --- | --- | --- |
| `0` (`< 45 min`, `IF < 0.70`) | `"none"` | Water only; optional mouth rinse |
| `1 - 50` | `"1:0"` | Single glucose / maltodextrin pathway |
| `51 - 80` | `"2:1"` | Dual-transporter onset (absorption margin below ~60 g/h) |
| `81 - 120` | `"1:0.8"` | High-oxidation blend (prior gut training recommended) |

**Periodized carbohydrate multipliers (`SCENARIO_CHO_MULT`):** `recovery: 0.55`, `endurance: 0.68`, `tempo: 1.00`, `gran_fondo: 1.08`, and `race: 1.12`. `choToleranceGPerH` (`30-120 g/h`, default `75 g/h`) acts strictly as an upper gut-tolerance ceiling, never a mandatory training target.

**Metabolic-heat sweat model:** When optional `avgPowerWatts` (`40-1200 W`) is provided without explicit `sweatRateLPerH` (and automatically inside `analyze_route_gpx`), sweat loss scales with metabolic heat production at `~22.5%` gross efficiency (`674 Wh/L` latent heat) modulated by temperature, humidity, and altitude respiratory loss; omitting `avgPowerWatts` keeps the empirical mass/intensity/climate model.

**EAH fluid safety ceiling:**

```math
V_{\text{fluid,max}} = \min\bigl(950\ \text{mL/h},\ \lfloor 0.85 \times V_{\text{sweat}} \rfloor\bigr)
```

Sweat-rate humidity and fluid-replacement transitions ramp smoothly across `18-22 °C` and `20-28 °C`, and sodium replacement ramps across `22-30 °C` (`55-68%` for `< 180 min`, `68%` for `>= 180 min`). Sodium uses a `400-1,800 mg/L` population sweat range (`900 mg/L` default) and never exceeds sweat sodium loss for low-sweat athletes. Optional caffeine guidance flags split dosing above the `200 mg` EFSA single-dose reference; `caffeineSensitivity: "avoid"` always returns `null`.

---

## 5. Physiology (`src/physiology.ts`) and Training Plan (`src/trainingPlan.ts`)

**Six physiology modes:**
- `zones`: Coggan 7-zone power, Sweet Spot (`88-94% FTP`), Tanaka `HRmax = 208 - 0.7 * age`, Coggan 5-zone LTHR, Karvonen HRR.
- `climb_vam`: Bidirectional solver (`powerWatts` to climb time, or `timeMinutes` to required watts), decoupled `waterMassKg`, optional `applyAltitudePhysiology`, `acclimatized` (`false` default `~6.3%/1,000 m` vs `true` `~4.0%/1,000 m` above `300 m`, floor `0.65`), and `applyHeatPenalty` flags, plus biological feasibility caveats.
- `cp_wprime`: Power-space nonlinear fitting (2-parameter hyperbolic optimal over `2–20 min` fresh maximal trials and bounded Morton 3-parameter Levenberg-Marquardt) with `R²` and `SEE` caveats (`r2Power < 0.90` / `seeWatts > 15 W`, `> 30 min` mass-start intervals), optional `effortSource` (`fresh_exhaustive_tests` | `single_ride_or_race`), `knownFtpWatts`/`knownCpWatts`, anti-double-discount `estimatedFtpWatts` floor, `isLowerBoundOnly`, `canonical2To30MinFit` (clean `2–30 min` subset when `> 30 min` efforts are present on `2p`), and always-present `recommendedPacingBaseline` enforcing physiological `CP >= FTP`.
- `substrate_fatmax`: Jeukendrup & Wallis (2005) stoichiometry (`E_F = 9.75`, `E_C = 4.07 kcal/g`) combined with Chenevière SIN oxidation curves and Achten & Jeukendrup (2003) fed-state shifts.
- `load_tss`: Canonical Coggan Normalized Power (strict 30-sample rolling window from `>= 30` 1 Hz `wattsSamples`, optional pre-computed `normalizedPowerWatts` `0..2500 W` when full streams are impractical, or `avgWatts` fallback), `variabilityIndex` (`NP / avgWatts`), and `TSS` / Banister `TRIMPexp` `hrTSS` both clamped at `MAX_TSS = 700`.
- `altitude_adjustment`: Unacclimatized vs acclimatized aerobic power retention curves above `300 m`.

**Training Plan equations:**

Every workout's duration, Intensity Factor (IF), and TSS are derived directly from its structured interval blocks:

```math
\text{IF} = \left(\frac{\sum_i d_i (p_i / 100)^4}{\sum_i d_i}\right)^{1/4}, \qquad \text{TSS} = \text{round}\left(\text{IF}^2 \cdot \frac{D_{\text{min}}}{60} \cdot 100\right)
```

Daily Banister/Coggan Performance Management Chart (PMC) projection ($`\tau_{\text{CTL}} = 42\text{ d}`$, $`\tau_{\text{ATL}} = 7\text{ d}`$):

```math
\text{CTL}_d = \text{CTL}_{d-1} + \frac{\text{TSS}_d - \text{CTL}_{d-1}}{42}, \qquad \text{ATL}_d = \text{ATL}_{d-1} + \frac{\text{TSS}_d - \text{ATL}_{d-1}}{7}, \qquad \text{TSB}_d = \text{CTL}_d - \text{ATL}_d
```

- **Phase-calibrated `hours` mode TSS/h:** `base: 48`, `recovery: 43`, `easy: 42`, `threshold: 60`, `vo2max: 62`.
- **Load & readiness guardrails:** Automatic deload week at `TSB < -25`, 2-week easy reintroduction for `returning_from_break`, easy-only weeks for `off_season_transition`, hard weekday duration caps (with shortfall warnings when caps prevent meeting targets), `>= 48 h` cross-week HIT spacing, zero HIT in recovery weeks, automatic endurance volume step-down targeting `CTL` ramp `<= +8.0/week` (validation warning above `+8.5/week`), and a 10-invariant `validation` object on every response.

*(Full scientific rationale and verified peer-reviewed citations: [SCIENCE_AND_REFERENCES.md](SCIENCE_AND_REFERENCES.md).)*
