# Sports Science and Modeling Reference

- **Version:** `1.1.3`
- **Scope:** Deterministic cycling calculation modules under `src/` (`optimize_climb_pacing`, `analyze_route_gpx`, `calculate_fueling_plan`, `calculate_cycling_physiology`, `generate_training_plan`).
- **Reproducibility:** Benchmark comparisons use exact trigonometry, humid-air density, and the equations documented below. Citations include DOIs or PMIDs verified against primary literature databases; books and classic pre-DOI papers omit DOIs.

---

## 1. Core Physical Constants and Design Choices

| Constant / Choice | Canonical Value | Rationale |
| --- | --- | --- |
| Gravity ($g_0$) | `9.81 m/s²` | Standard terrestrial gravitational acceleration |
| Drivetrain efficiency ($\eta$) | `0.97` default (`0.98` waxed, `0.955` wet/gravel) | Typical clean road chain loss (~3%) |
| Grade trigonometry | Exact $\sin(\arctan g)$ and $\cos(\arctan g)$ | Eliminates small-angle error on steep ramps |
| Velocity solver | Safeguarded Newton-bisection | Handles steep descents and strong tailwinds reliably |
| FTP to Critical Power | `CP = round(FTP / 0.95)` | Inverse of `FTP ≈ 0.95 × CP` when explicit `cpWatts` is omitted |
| DP $W'$ safety floor | `2,000 J` (`DP_MIN_WPRIME_J`) | Preserves usable reserve during `max_effort` optimization |
| Normalized Power (NP) | Strict 30-sample rolling mean, fourth-power average | Skips partial leading windows (`null` if `< 30` samples) |
| Load caps | `MAX_TSS = 700` | Guards `TSS` and `hrTSS` against corrupted inputs |

### Small-Angle Grade Approximation Error

Replacing $\sin(\arctan g)$ with $g$ and $\cos(\arctan g)$ with $1$ inflates both gravity and rolling resistance by $\sqrt{1 + g^2} - 1$:

| Grade $g$ | Exact $\sin\theta$ | Small-Angle Error | Exact $\cos\theta$ | 5 km @ `CP = 247 W` Exact | Small-Angle | $\Delta t$ (Small − Exact) |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `5%` | `0.04994` | `+0.12%` | `0.99875` | `16:40` (`999.7 s`) | `16:41` (`1,000.6 s`) | `+0.9 s` (`+0.10%`) |
| `8%` | `0.07975` | `+0.32%` | `0.99682` | `24:14` (`1,454.1 s`) | `24:18` (`1,458.4 s`) | `+4.2 s` (`+0.29%`) |
| `12%` | `0.11915` | `+0.72%` | `0.99288` | `34:58` (`2,097.6 s`) | `35:12` (`2,112.2 s`) | `+14.6 s` (`+0.70%`) |
| `15%` | `0.14834` | `+1.12%` | `0.98894` | `43:04` (`2,584.3 s`) | `43:33` (`2,612.8 s`) | `+28.4 s` (`+1.10%`) |
| `20%` | `0.19612` | `+1.98%` | `0.98058` | `56:27` (`3,386.8 s`) | `57:33` (`3,453.4 s`) | `+66.6 s` (`+1.97%`) |

Exact trigonometry removes this systematic bias on steep climbs (e.g., Mortirolo, Zoncolan, Angliru ramps at `18-23%`).

---

## 2. Road Power, Atmospheric, Altitude, Heat, and W′ Models

### 2.1 Equilibrium Cycling Power Equation

For system mass $`m = m_{\text{rider}} + m_{\text{bike}} + m_{\text{gear}} + m_{\text{water}}`$ (kg), road gradient $g = \text{gradePct} / 100$, slope angle $\theta = \arctan(g)$, ground speed $v$ (m/s), effective headwind $`w = v_{\text{wind}} \cos(\psi)`$ (m/s, positive = headwind), and relative air speed $`v_a = v + w`$:

```math
P_{\text{mech}}(v) = \frac{v}{\eta}\left[\frac{1}{2} \rho C_d A d_{\text{draft}} \text{sgn}(v_a) v_a^2 + m g_0 C_{rr} \cos\theta + m g_0 \sin\theta\right]
```

- **Drafting ($d_{\text{draft}}$):** Multiplies aerodynamic drag only (`solo = 1.00`, `two_rider = 0.75`, `small_group = 0.65`, `peloton = 0.55`).
- **Yaw projection:** Scalar headwind component uses $\cos(\psi)$ (`0°` = pure headwind, `180°` = pure tailwind). Negative drag ("sailing effect") on deep-section wheels at `10-20°` yaw is not modeled without a wheel/rider polar curve.
- **Quasi-steady assumption:** Transient acceleration kinetic energy $\frac{1}{2}(m + I/r^2)\Delta v^2$ and corner braking are omitted. Error is minor on steady climbs (`< 0.2%`) and larger on technical criteriums or tight alpine switchbacks.

### 2.2 Humid-Air Density (Ambient Temperature at Ride Altitude)

`tempC` always represents **ambient air temperature measured at ride altitude** (`DEFAULT_TEMP_C = 18 °C`), never sea-level temperature. Subtracting a sea-level lapse rate from an altitude-measured temperature would double-cool the air mass.

1. **Barometric pressure $P(h)$:** User-supplied `barometricPressureHpa` represents **QFE** (actual station air pressure at ride altitude, bounded `[550, 1060] hPa`), not sea-level-reduced QNH. Passing QNH at `2,000 m` overstates air density by roughly `+27%`. When omitted, pressure is computed via the ISA tropospheric hypsometric formula ($`P_0 = 1013.25\ \text{hPa}`$, $L = 0.0065\ \text{K/m}$, $`T_0 = 288.15\ \text{K}`$, $`g_{\text{ISA}} = 9.80665\ \text{m/s}^2`$, $M = 0.0289644\ \text{kg/mol}$, $R = 8.3144598\ \text{J/(mol}\cdot\text{K)}$):

```math
P(h) = P_0 \left(1 - \frac{L \cdot h}{T_0}\right)^{\frac{g_{\text{ISA}} M}{R L}}
```

2. **Saturation vapor pressure $e_s(T)$:** Improved Magnus-Tetens equation (Alduchov & Eskridge 1996):

```math
P_{\text{sat,Pa}} = 610.94 \exp\left(\frac{17.625 T}{T + 243.04}\right), \qquad p_v = \min\left(0.5 P_{\text{Pa}}, \frac{\text{RH}}{100} P_{\text{sat,Pa}}\right)
```

3. **Moist ideal-gas density:** With $`R_d = 287.058\ \text{J/(kg}\cdot\text{K)}`$ and $`R_v = 461.495\ \text{J/(kg}\cdot\text{K)}`$:

```math
\rho = \frac{\max(100, P_{\text{Pa}} - p_v)}{R_d (T + 273.15)} + \frac{p_v}{R_v (T + 273.15)}
```

Selected reference values (ambient $T$ at altitude):

| Condition | $P$ (hPa) | Humid $\rho$ (kg/m³) | Note |
| --- | ---: | ---: | --- |
| `0 m, 18 °C, 50% RH` (default) | `1013.3` | `1.2077` | Sea-level reference |
| `0 m, 5 °C, 50% RH` | `1013.3` | `1.2670` | Cool winter air |
| `0 m, 32 °C, 85% RH` | `1013.3` | `1.1393` | Moist air is lighter than dry air |
| `2,000 m, 20 °C, 50% RH` | `795.0` | `0.9394` | Warm alpine pass (`100%` vs `0%` RH lowers $\rho$ by `1.11%`) |
| `2,758 m, 8 °C, 50% RH` | `722.9` | `0.8932` | High alpine summit |
| `0 m, 18 °C, 50% RH, 980 hPa` | `980.0` | `1.1679` | Low-pressure weather system |
| `0 m, 18 °C, 50% RH, 1,035 hPa` | `1035.0` | `1.2337` | High-pressure weather system |

### 2.3 Altitude Physiological Decrement

Hypobaric hypoxia reduces aerobic power (`CP`/`FTP`/VO₂max) above low-to-moderate altitude. Shearman et al. (2016) showed in trained cyclists at `~2,450 m` equivalent hypoxia an `-18%` drop in VO₂peak and `-9%` drop in `CP` ($P < 0.001$) with no significant change in $W'$ (`13.4` vs `13.7 kJ`, $P = 0.69$).

Accordingly, `src/physics.ts` applies altitude scaling to `CP`/`FTP` only and keeps $W'$ unchanged, anchored to Wehrlin & Hallén (2006) (`6.3% / 1,000 m`, inter-individual spread `4.6-7.5% / 1,000 m`), Péronnet et al. (1991), and Bassett et al. (1999):

- **Unacclimatized default (`> 300 m`):** `max(0.55, 1 - 0.063 * (h - 300) / 1000)`.
- **Acclimatized (`2-3+ weeks`, `> 300 m`):** `max(0.65, 1 - 0.040 * (h - 300) / 1000)`.
- **Toggle:** `applyAltitudePhysiology: boolean` (default `true`) lets athletes who tested `FTP`/`CP` at altitude disable double-counting. Bounds support up to `4,500 m`.

| Altitude $h$ | $P_{\text{ISA}}$ (hPa) | Unacclimatized Retention (from `300 m`) | Inter-individual Range (from `0 m`, `4.6-7.5%`) | Effective `CP` (from `247 W`) |
| ---: | ---: | ---: | ---: | ---: |
| `0 m` | `1013.3` | `100.0%` | `100.0%` | `247 W` |
| `1,000 m` | `898.7` | `95.6%` | `92.5-95.4%` | `236 W` |
| `1,500 m` | `845.6` | `92.4%` | `88.8-93.1%` | `228 W` |
| `2,000 m` | `795.0` | `89.3%` | `85.0-90.8%` | `221 W` |
| `2,500 m` | `746.8` | `86.1%` | `81.3-88.5%` | `213 W` |
| `3,000 m` | `701.1` | `83.0%` | `77.5-86.2%` | `205 W` |
| `4,000 m` | `616.4` | `76.7%` | `70.0-81.6%` | `189 W` |

Empirically, Garvican-Lewis et al. (2015) measured roughly `12%` lower mean race power above `2,000 m` in unacclimatized stage racers.

### 2.4 Heat and Thermal Drift Penalty (Heuristic)

Heat strain degrades cycling time-trial power in unacclimatized athletes, while 1-2 weeks of heat acclimatization mitigates much of that drop (Racinais et al. 2015a, 2015b). Large endurance-race analyses report progressive slowing above neutral temperatures (Ely et al. 2007; Mantzios et al. 2022).

Because cycling convective cooling differs sharply between flat speeds (`30-40 km/h`) and steep climbs (`10-14 km/h`), and solar load, clothing, and acclimatization vary widely, `src/physics.ts` applies a transparent shade apparent-temperature proxy (Steadman 1984) rather than claiming a universal slope:

```math
\text{HI}_{\text{app}} = \max(T_C, T_C + 0.33 e_{\text{hPa}} - 4.0) \quad (T_C \ge 20^\circ\text{C};\ \text{else } T_C)
```

```math
f_{\text{heat}} = \max\bigl(0.85, 1 - \max(0, \text{HI}_{\text{app}} - 24) \times 0.005\bigr)
```

For example, `32 °C / 85% RH` gives `HI_app = 41.32 °C` and `f_heat = 0.9134`.

`optimize_climb_pacing`, `analyze_route_gpx`, and `calculate_cycling_physiology` (`mode: "climb_vam"`) expose `applyHeatPenalty` (default `true`) and note that solar radiation is not modeled.

### 2.5 W′ Balance and Inter-Climb Transitions

`WPrimeBalance` uses the piecewise ODE form of Skiba et al. (2012): linear depletion above `CP` (zero simultaneous recovery while $P \ge \text{CP}$) and exponential reconstitution below `CP` with $\tau_{W'} = 546 \exp(-0.01(\text{CP} - P)) + 316\ \text{s}$.

Two known physiological caveats apply:
- Skiba et al. (2015) linked $W'$ recovery half-time to intramuscular carnosine content ($r^2 = 0.55$), producing substantial inter-individual variation.
- Bartram et al. (2018) found that the standard Skiba time constant underpredicts $W'$ recovery speed in elite cyclists (roughly `-112 s` bias on $\tau_{W'}$), making default recovery estimates conservative for high-performance riders.

Between consecutive climbs, `optimize_climb_pacing` and `analyze_route_gpx` share `rideContext`-calibrated (`solo_training` / `group_granfondo` / `competitive_race`) continuous grade-binned non-climb power curves, gentle `> 2 h` durability drift, descent draft relaxation (`-1%` to `-5%`), cornering drag approximations, tapered steep-descent speed caps, and (on GPX routes) 4th-power terrain NP combined in quadrature with surge VI. When `equipment.cdaM2` is omitted, preset `CdA` scales allometrically by `clamp((weightKg / 70)^0.4, 0.85, 1.18)` (`ref = 70 kg`), and implicit `rideContext` climb drafting relaxes linearly to `1.00` solo across `3.0%–6.5%` grade (explicit `draftFactor` stays unrelaxed). The `group_granfondo` preset and 7-knot grade curves are empirically calibrated heuristics (small N, pending broader multi-athlete validation).

---

## 3. Quantitative Parameter Sensitivity Analysis

### 3.1 Benchmark Definitions

Baseline inputs for comparison: `72 kg` rider, fixed test `CP = 247 W` (note: under canonical `ftpToCp(ftp) = Math.round(ftp / 0.95)`, `CP = 247 W` corresponds to `FTP ≈ 235 W`), $W' = 20\ \text{kJ}$, `bike = 8.0 kg`, `gear = 1.5 kg`, `water = 1.2 kg` (total `82.7 kg`), $`C_dA = 0.32\ \text{m}^2`$, $`C_{rr} = 0.0035`$, $\eta = 0.97$, ambient `T = 18 °C`, `RH = 50%`, `wind = 0 m/s`, `draft = 1.00`, `200 m` integration blocks.

| ID | Profile | Length | Gain | Avg Grade | Altitude Span | Time (@247 W) | Speed | Gravity | Rolling | Aero |
| --- | --- | ---: | ---: | ---: | --- | ---: | ---: | ---: | ---: | ---: |
| **A** | High alpine col | `21.5 km` | `1,550 m` | `7.21%` | `1,200-2,750 m` | `1:34:44` (`5,684.3 s`) | `13.62 km/h` | **92.1%** | `4.5%` | `3.4%` |
| **B** | Medium Granfondo climb | `5.5 km` | `380 m` | `6.91%` | `140-520 m` | `23:33` (`1,413.3 s`) | `14.01 km/h` | **90.8%** | `4.6%` | `4.6%` |
| **C** | High-altitude false flat | `25.0 km` | `250 m` | `1.00%` | `2,000-2,250 m` | `43:11` (`2,591.1 s`) | `34.73 km/h` | `32.7%` | `11.4%` | **55.9%** |
| **D** | Steep wall | `2.0 km` | `260 m` | `13.00%` | `500-760 m` | `15:04` (`903.9 s`) | `7.97 km/h` | **96.6%** | `2.6%` | `0.8%` |

### 3.2 Time Sensitivity Sweep (Δt vs Baseline)

| Parameter & Value | A: Alpine Col (`5,684 s`) | B: Medium Climb (`1,413 s`) | C: Rolling 25k (`2,591 s`) | D: Wall 13% (`904 s`) |
| --- | ---: | ---: | ---: | ---: |
| **Altitude (air density only, `18 °C`)** | | | | |
| `0 m` | `+48.6 s (+0.9%)` | `+2.4 s (+0.2%)` | `+185.9 s (+7.2%)` | `+0.6 s (+0.1%)` |
| `1,000 m` | `+22.9 s (+0.4%)` | `-4.6 s (-0.3%)` | `+97.4 s (+3.8%)` | `-0.3 s (0.0%)` |
| `2,000 m` | `-0.8 s (0.0%)` | `-11.1 s (-0.8%)` | `+10.7 s (+0.4%)` | `-1.1 s (-0.1%)` |
| `2,750 m` | `-17.3 s (-0.3%)` | `-15.6 s (-1.1%)` | `-53.1 s (-2.1%)` | `-1.7 s (-0.2%)` |
| **Altitude ($\rho$ + unacclimatized `6.3%/1,000 m > 300 m`)** | | | | |
| `1,000 m` (`95.6% CP`) | `+267.8 s (+4.7%)` | `+55.3 s (+3.9%)` | `+154.7 s (+6.0%)` | `+40.7 s (+4.5%)` |
| `2,000 m` (`89.3% CP`) | `+639.1 s (+11.2%)` | `+145.6 s (+10.3%)` | `+155.3 s (+6.0%)` | `+105.8 s (+11.7%)` |
| `2,750 m` (`84.6% CP`) | `+959.8 s (+16.9%)` | `+223.8 s (+15.8%)` | `+162.2 s (+6.3%)` | `+161.1 s (+17.8%)` |
| **Altitude ($\rho$ + acclimatized `4.8%/1,000 m` upper envelope)** | | | | |
| `2,000 m` (`91.8% CP`) | `+472.9 s (+8.3%)` | `+104.9 s (+7.4%)` | `+118.3 s (+4.6%)` | `+78.0 s (+8.6%)` |
| `2,750 m` (`88.2% CP`) | `+695.5 s (+12.2%)` | `+159.0 s (+11.3%)` | `+105.0 s (+4.1%)` | `+117.2 s (+13.0%)` |
| **Ambient temperature ($\rho$ only, `50% RH`)** | | | | |
| `5 °C` / `32 °C` | `+9.0 s` / `-9.5 s` | `+2.9 s` / `-3.0 s` | `+33.5 s` / `-36.2 s` | `+0.4 s` / `-0.4 s` |
| **Heat envelope (WBGT proxy `> 18 °C`, cap `-20%`)** | | | | |
| `32 °C, 20% RH` (`P×0.961`) | `+208.5 s (+3.7%)` | `+50.1 s (+3.5%)` | `+17.5 s (+0.7%)` | `+35.9 s (+4.0%)` |
| `32 °C, 50% RH` (`P×0.933`) | `+374.1 s (+6.6%)` | `+90.4 s (+6.4%)` | `+50.1 s (+1.9%)` | `+63.6 s (+7.0%)` |
| `32 °C, 85% RH` (`P×0.900`) | `+580.8 s (+10.2%)` | `+140.8 s (+10.0%)` | `+90.5 s (+3.5%)` | `+98.2 s (+10.9%)` |
| **Wind (`+` headwind, `-` tailwind)** | | | | |
| `-5 m/s` (`-18 km/h`) | `-210.9 s (-3.7%)` | `-68.1 s (-4.8%)` | `-583.8 s (-22.5%)` | `-18.6 s (-2.1%)` |
| `+5 m/s` (`+18 km/h`) | `+753.8 s (+13.3%)` | `+232.2 s (+16.4%)` | `+873.4 s (+33.7%)` | `+67.2 s (+7.4%)` |
| **Road surface ($C_{rr}$)** | | | | |
| `smooth_race_tarmac` (`0.0030`) | `-34.0 s (-0.6%)` | `-8.5 s (-0.6%)` | `-19.9 s (-0.8%)` | `-3.3 s (-0.4%)` |
| `rough_tarmac_chipseal` (`0.0048`) | `+88.5 s (+1.6%)` | `+22.2 s (+1.6%)` | `+52.8 s (+2.0%)` | `+8.6 s (+1.0%)` |
| `training_tires` (`0.0052`) | `+115.7 s (+2.0%)` | `+29.0 s (+2.1%)` | `+69.4 s (+2.7%)` | `+11.2 s (+1.2%)` |
| `cobbles_pave` (`0.0070`) | `+238.7 s (+4.2%)` | `+59.9 s (+4.2%)` | `+145.9 s (+5.6%)` | `+23.1 s (+2.6%)` |
| `fine_gravel` (`0.0080`) | `+307.3 s (+5.4%)` | `+77.1 s (+5.5%)` | `+189.9 s (+7.3%)` | `+29.8 s (+3.3%)` |
| `rough_gravel` (`0.0120`) | `+582.6 s (+10.2%)` | `+146.4 s (+10.4%)` | `+375.8 s (+14.5%)` | `+56.3 s (+6.2%)` |
| **Bike profile ($C_dA$ + mass)** | | | | |
| `tt_aero` (`0.22 m², 8.2 kg`) | `-45.6 s (-0.8%)` | `-15.9 s (-1.1%)` | `-238.1 s (-9.2%)` | `-0.1 s (0.0%)` |
| `pro_aero_road` (`0.26 m², 6.8 kg`) | `-109.9 s (-1.9%)` | `-29.4 s (-2.1%)` | `-144.8 s (-5.6%)` | `-14.2 s (-1.6%)` |
| `race_road_drops` (`0.30 m², 7.4 kg`) | `-48.8 s (-0.9%)` | `-12.7 s (-0.9%)` | `-47.6 s (-1.8%)` | `-6.9 s (-0.8%)` |
| `endurance_upright` (`0.38 m², 8.8 kg`) | `+83.1 s (+1.5%)` | `+22.7 s (+1.6%)` | `+126.4 s (+4.9%)` | `+9.9 s (+1.1%)` |
| `gravel_upright` (`0.42 m², 9.5 kg`) | `+147.7 s (+2.6%)` | `+40.0 s (+2.8%)` | `+204.9 s (+7.9%)` | `+18.2 s (+2.0%)` |
| **System mass** | | | | |
| Water/spares `-1.5` / `+1.5 kg` | `-93.0 s` / `+93.3 s` | `-22.4 s` / `+22.5 s` | `-9.8 s` / `+9.8 s` | `-16.0 s` / `+16.0 s` |
| Bike `-2.0` / `+2.0 kg` | `-123.9 s` / `+124.5 s` | `-29.8 s` / `+30.0 s` | `-13.0 s` / `+13.1 s` | `-21.3 s` / `+21.3 s` |
| Rider `-5.0` / `+5.0 kg` | `-308.8 s` / `+312.1 s` | `-74.2 s` / `+75.2 s` | `-32.3 s` / `+32.9 s` | `-53.3 s` / `+53.4 s` |
| **Drivetrain efficiency ($\eta$)** | | | | |
| `0.98` (waxed) / `0.955` (wet/gravel) | `-54.3 s` / `+83.6 s` | `-13.2 s` / `+20.3 s` | `-12.5 s` / `+19.2 s` | `-9.1 s` / `+14.0 s` |
| **Drafting (aero only)** | | | | |
| `0.75` / `0.65` / `0.55` | `-46.4` / `-65.4` / `-84.6 s` | `-15.1` / `-21.3` / `-27.6 s` | `-186.8` / `-272.6` / `-367.1 s` | `-1.8` / `-2.5` / `-3.3 s` |

*(Heat sensitivity rows above illustrate a conservative WBGT-style upper envelope; the runtime server uses the Steadman apparent-temperature proxy defined in Section 2.4, capped at `-15%`.)*

### 3.3 Parameter Inquiry Priority Matrix

| Tier | Parameter | Max `\|Δt\|` (A-D) | Guidance | Default |
| --- | --- | ---: | --- | --- |
| **Tier 1 (Ask)** | `ftpWatts` / `cpWatts` | Dominant | Required; never fabricate | None |
| **Tier 1 (Ask)** | `weightKg` | `±5.9%` | Required; governs climbing, sweat, and caffeine | None |
| **Tier 1 (Ask)** | `startElevationM` / `altitudeM` | `+17.8%` | Confirm above `1,000 m` and acclimatization status | `0 m` |
| **Tier 1 (Ask)** | `tempC` (at altitude) | `+10.9%` *(WBGT upper-envelope)* | Confirm for summer races (`>= 24 °C`) and fueling | `18 °C` |
| **Tier 2 (Contextual)** | `windMs` / `windYawDeg` | `+33.7%` | Ask on exposed valleys, coasts, TTs, flat routes | `0 m/s` |
| **Tier 2 (Contextual)** | `roadSurface` / `crr` | `+14.5%` | Ask for gravel, cobbles, or rough rural chipseal | `standard_road_tarmac` |
| **Tier 2 (Contextual)** | `bikeProfile` / `cdaM2` | `-9.2%` to `+7.9%` | Ask for TT, aero road, endurance, or gravel bikes | `standard_road_hoods` |
| **Tier 2 (Contextual)** | `draftFactor` | `-14.2%` | Ask for peloton/group rides vs solo efforts | `1.00` (solo) |
| **Tier 2 (Contextual)** | `humidityPct` | Drives heat & sweat | Ask when `tempC >= 24 °C` | `50%` |
| **Tier 2 (Contextual)** | `wPrimeJ`, `choToleranceGPerH`, `sweatRateLPerH` | High on punchy / long | Ask for short steep efforts or rides `>= 2 h` | Modeled / explicit |
| **Tier 3 (Default)** | `drivetrainEff`, `gearMassKg`, `waterMassKg`, `barometricPressureHpa` | `-1.4%` to `+4.1%` | Adjust only when rider specifies waxed/wet chain, pack load, or QFE pressure | `0.97`, `1.5 kg`, `1.2 kg`, ISA |

---

## 4. Fueling, Hydration, and EAH Safety Model (`src/fueling.ts`)

### 4.1 Exogenous Carbohydrate Targets and Transporter Ratios

Carbohydrate targets scale with `durationMinutes`, `intensityFactor`, `scenario` (`SCENARIO_CHO_MULT`: `recovery = 0.55`, `endurance = 0.68`, `tempo = 1.00`, `gran_fondo = 1.08`, `race = 1.12`), `altitudeM` (`+4% / 1,000 m` above `1,500 m`, capped `+10%`), and a mild body-mass heuristic `(weightKg / 70)^0.2` (note: Jeukendrup 2014 reports exogenous CHO oxidation is largely transporter-limited rather than mass-proportional). Targets are strictly clamped to declared `choToleranceGPerH` (`30-120 g/h`; default ceiling `75 g/h`, never a mandatory training target).

- `< 45 min` and `IF < 0.70`: `0 g/h` (`"none"`, water only / optional mouth rinse).
- `<= 60 min`: `30 g/h` (`40 g/h` when `IF >= 0.85`).
- `61-90 min`: `35 + max(0, IF - 0.60) * 60` (scaled by scenario).
- `91-180 min`: `55 + max(0, IF - 0.60) * 90`.
- `> 180 min`: `65 + max(0, IF - 0.60) * 115`.

*(Duration brackets at `60`/`90 min` for CHO and `180 min` for sodium are intentional physiological guideline steps rather than continuous ramps; temperature/humidity transitions and internal sweat-rate calculations are continuous.)*

Ratio selection (Jeukendrup 2014; O'Brien et al. 2013; Rowlands et al. 2015; Podlogar et al. 2022):
- `0 g/h`: `"none"`
- `1-50 g/h`: `"1:0"` (glucose/maltodextrin alone)
- `51-80 g/h`: `"2:1"` (dual-transporter onset margin below ~60 g/h SGLT1 saturation)
- `81-120 g/h`: `"1:0.8"` (high-oxidation blend; requires prior gut training)

### 4.2 Sweat Rate and Exercise-Associated Hyponatremia (EAH) Cap

Measured `sweatRateLPerH` should be preferred whenever available. When optional `avgPowerWatts` (`40-1200 W`) is provided without an explicit `sweatRateLPerH` (and automatically inside `analyze_route_gpx` via `routeSummary.estimatedAvgPowerW`), `estimateSweatRateLPerH` estimates sweat loss from **metabolic heat production** at `~22.5%` gross cycling efficiency ($H_{\text{prod}} = P \cdot (1 - 0.225)/0.225$, latent heat of vaporization `674 Wh/L`) modulated smoothly by ambient temperature (`evapFrac` ramping from `0.37` at `<= 5 °C` through `0.64` at `20 °C` up to `1.20` in extreme heat), relative humidity (`18-22 °C` smooth ramp), and respiratory/altitude loss (`0.05 + 0.0001 × H_prod + altitudeBonus`), clamped to `[0.35, 2.2] L/h`. This prevents high-wattage riders in cool weather (`5-8 °C`) from collapsing onto a low-intensity cold floor. When `avgPowerWatts` is omitted, `estimateSweatRateLPerH` retains the empirical mass, `intensityFactor`, `tempC`, `humidityPct`, and altitude model (`[0.35, 2.2] L/h`). Humidity and fluid-replacement factors transition smoothly across `18-22 °C` and `20-28 °C` to prevent artificial step jumps, and sweat rate stays unrounded internally until output serialization.

- **Hard fluid ceiling:** `min(950 mL/h, floor(0.85 × sweatRateLPerH × 1000))`.
- Aligned with Sawka et al. (2007) (partial replacement rather than 100% chasing) and Hew-Butler et al. (2015) Third International EAH Consensus (drink to thirst; avoid weight gain during endurance exercise).

### 4.3 Sodium, Caffeine, and GI Distress Risk

- **Sodium:** Default sweat `[Na+]` is **`900 mg/L`** (~`39 mmol/L`), replacing `55%` at `<= 22 °C` ramping smoothly to `68%` at `30 °C` for `< 180 min`, and `68%` for `>= 180 min`. Baker (2017) reports wide inter-individual variation (`~20-80 mmol/L`, roughly `400-1,800 mg/L`). For low-sweat athletes, sodium output is capped relative to sweat sodium loss so drink concentration stays physiologically sensible.
- **Caffeine:** Guided by Guest et al. (2021) and EFSA NDA Panel (2015) (healthy adults: single dose `<= 200 mg`, daily total `<= 400 mg`). Rates: `1.5 mg/kg` (`high` sensitivity), `2.5 mg/kg` (`moderate`), `3.5 mg/kg` (`low`), capped at `min(400 mg, 6 mg/kg)`. `"avoid"` always returns `null` (`0 mg`). When `totalDoseMg > 200 mg`, guidance splits intake across two spaced doses (anchoring pre-start if an in-ride split would land past the finish, or capping at `200 mg` under `60 min`).
- **GI Distress Risk (`0-100`):** Monotonically non-decreasing when declared `choToleranceGPerH` drops (uses uncapped carbohydrate demand, heat load, duration `>= 4 h`, and intensity `IF >= 0.78`), categorized as `low` (`0-34`), `moderate` (`35-59`), or `high` (`60-100`) with human-readable `drivers[]`.
- **Schedule blocks:** `scheduleBlocks` sum reconciles with top-level totals.

### 4.4 Illustrative Scenarios (`72 kg` Rider, Default `scenario = "gran_fondo"`, `avgPowerWatts` Omitted)

*Computed directly via `calculateFuelingPlan()` in `src/fueling.ts` with smooth `18-22 °C` and `20-28 °C` transitions and unrounded internal sweat rate (empirical fallback when `avgPowerWatts` is omitted). When `avgPowerWatts` is supplied—for example, a `74 kg` rider averaging `240 W` (`~827 W` metabolic heat) for `5 h` at `5.5 °C` (`50% RH`)—the metabolic-heat branch models `0.60 L/h` sweat loss (`431 mL/h` fluid target under the `509 mL/h` EAH cap) rather than hitting the `0.35 L/h` cold floor.*

| Scenario | CHO (`g/h`) | Ratio | Est. Sweat (`L/h`) | Fluid (`mL/h`, EAH-capped) | Sodium (`mg/h`) | GI Risk |
| --- | ---: | --- | ---: | ---: | ---: | --- |
| `3 h` Granfondo (`18 °C, 50% RH, IF=0.75, tol=90`) | `74` | `2:1` | `0.59` | `427` | `363` | `25/100` (low) |
| `3 h` Hot Race (`30 °C, 75% RH, IF=0.80, tol=90`) | `79` | `2:1` | `1.18` | `947` | `724` | `53/100` (moderate) |
| `6 h` Alpine (`14 °C, 55% RH, IF=0.70, tol=100`) | `83` | `1:0.8` | `0.44` | `320` | `272` | `35/100` (moderate) |
| `6 h` Trained (`26 °C, 60% RH, IF=0.78, tol=120`) | `93` | `1:0.8` | `0.94` | `731` | `573` | `66/100` (high) |

---

## 5. Physiology and Training Plan Models

### 5.1 Physiology Calculators (`src/physiology.ts`)

| Mode | Core Method | Key Caveats / Guards |
| --- | --- | --- |
| `zones` | Coggan 7-zone power, Sweet Spot (`88-94% FTP`), Tanaka (2001) `208 - 0.7 × age` (Fox et al. 1971 shown only if compared), Coggan 5-zone LTHR, Karvonen et al. (1957) HRR | Flags contradictory `hrMax <= hrRest` or `lthr > hrMax` |
| `climb_vam` | Bidirectional solver reusing `src/physics.ts` (`solveVelocityFromPower`, humid air, altitude with `acclimatized` toggle & heat factors) | Decoupled `waterMassKg` (`1.2 kg` default); caveats extreme outputs (`> 2,500 W`) |
| `cp_wprime` | Power-space 2-parameter hyperbolic (`2–20 min` fresh maximal domain) + bounded Morton (1996) 3-parameter Levenberg-Marquardt; optional `effortSource` (`fresh_exhaustive_tests` \| `single_ride_or_race`), `knownFtpWatts`/`knownCpWatts`, `canonical2To30MinFit`, `estimatedFtpWatts` anti-double-discount floor, and always-present `recommendedPacingBaseline` (`CP >= FTP`) | Reports power-space `R²` and `SEE`; caveats `R² < 0.90` / `SEE > 15 W` (`< 0.7` poor fit), `> 30 min` mass-start race peaks, single-ride lower bounds (`isLowerBoundOnly`), and labels `durability2hEstimate` as a theoretical Clark et al. (2018) projection |
| `substrate_fatmax` | Jeukendrup & Wallis (2005) stoichiometry + Chenevière et al. (2009, 2011) SIN curve + Achten & Jeukendrup (2003) fed shift | `E_F = 9.75`, `E_C = 4.07 kcal/g` verified within `0.04%` of J&W (2005); caveats extreme VO₂max |
| `load_tss` | Canonical Coggan NP (30-sample rolling window from `>= 30` 1 Hz `wattsSamples`, optional pre-computed `normalizedPowerWatts` `0..2500 W`, or `avgWatts` fallback), `variabilityIndex`, `TSS` and Banister `TRIMPexp` `hrTSS` both clamped at `MAX_TSS = 700` | Warns on `wattsSamples.length` vs `movingTimeSec` mismatch, `normalizedPowerWatts < 0.98 * avgWatts`, omitted `sex`, and `lthr > maxHr` |
| `altitude_adjustment` | Unacclimatized (`6.3% / 1,000 m`) vs acclimatized (`4.0% / 1,000 m`) above `300 m` | Notes wide inter-individual hypoxia spread |

**Why power-space `R²` matters for `CP` / `W′`:** Linear work-time regression $W(t) = W' + \text{CP} \cdot t$ inflates $R^2$ artificially because duration multiplies both axes:

| Effort Set & Estimator | Fitted `CP` | Fitted $W'$ | Work-Time $R^2$ (inflated) | Power-Space $R^2$ | `SEE` |
| --- | ---: | ---: | ---: | ---: | ---: |
| Clean (`3m@365, 7m@295, 15m@274`) work-time OLS | `251.9 W` | `19,463 J` | `0.99983` | `0.9922` | `6.0 W` |
| Clean (`3m@365, 7m@295, 15m@274`) power-space OLS | `249 W` | `20,778 J` | n/a | `0.997` | `3.96 W` |
| Noisy (`3m@345, 6m@325, 12m@278, 20m@266`) work-time OLS | `248.4 W` | `21,852 J` | `0.99857` | `0.7952` | `20.8 W` |
| Noisy (`3m@345, 6m@325, 12m@278, 20m@266`) power-space OLS | `259 W` | `16,751 J` | n/a | `0.883` | `15.74 W` |

**Stoichiometry check (Jeukendrup & Wallis 2005):** From the gas-exchange matrix ($\det = 2.097588$, $`A_F = 2.0071\ \text{L O}_2/\text{g}`$, $`A_C = 0.8109\ \text{L O}_2/\text{g}`$):
- Pure fat ($\text{RQ} = 0.70$): `0.550 × 0.70 + 4.471 = 4.856` vs `9.75 / 2.0071 = 4.858 kcal/L O₂` (`0.04%` agreement).
- Pure glycogen CHO ($\text{RQ} = 1.00$): `0.550 × 1.00 + 4.471 = 5.021` vs `4.07 / 0.8109 = 5.019 kcal/L O₂` (`0.04%` agreement).

### 5.2 Periodized Training Plans (`src/trainingPlan.ts`)

- **Block-exact Coggan math:** Duration, `IF`, `TSS`, and 3-zone Seiler (2010) distribution are computed from structured interval blocks (`Allen, Coggan & McGregor 2019`).
- **Evidence-based periodization rules:** Friel (2009) CTL-scaled weekly TSS ceiling, Bosquet et al. (2007) 1-2 week progressive taper, Buchheit & Laursen (2013a, 2013b) VO₂max overload cap (max 2-3 HIT weeks before recovery), Meeusen et al. (2013) return-from-break easy reintroduction, and acute fatigue deload when `TSB < -25`.
- **Daily Banister (1975) PMC projection:** $`\tau_{\text{CTL}} = 42\text{ d}`$, $`\tau_{\text{ATL}} = 7\text{ d}`$, with automatic endurance step-down targeting `CTL` ramp `<= +8.0/week` and validation warning above `+8.5/week`.
- **Key workout structure:** `vo2_ronnestad_65` models 3 sets of `13 × (30s @ 118-122% / 15s @ 48%)` with `4 min` Z1 inter-set recoveries; `ana_60` splits sprint work into 2 sets of `6 × 30s` with inter-set recovery.
- **Shortfall transparency:** Emits explicit warnings when `maxSessionMinutesByDay` caps prevent achieving target weekly hours or TSS.

### 5.3 Roadmap (Not Implemented in v1.1.3)

The following models are evaluated literature extensions and are **not** included in v1.1.3 `src/physiology.ts`:

- **Omni-domain power-duration model (`OmPD`):** Puchowicz et al. (2020) sprint-to-endurance extension.
- **Collapsed `W′` automated detector (`isWPrimeCollapsed`):** Flagging implausibly low fitted $W'$ (`< 150 J/kg` or `< 12 kJ`) from non-maximal short efforts.
- **Bi-exponential `W′` recovery and elite $`\tau_{W'}`$ calibration:** Personalizing $`\tau_{W'}`$ beyond Skiba et al. (2012) (see Bartram et al. 2018).

---

## 6. Limitations and Non-Medical Scope

- Outputs are deterministic educational estimates, not laboratory testing, medical advice, diagnosis, or individualized clinical nutrition.
- Solar radiation, wheel yaw polars, per-turn braking dynamics / transient acceleration inertia, and individual sweat/hypoxia/heat genetics are outside the current equations.
- Always test pacing, carbohydrates, sodium, and caffeine in training prior to competition. Stop exercising and seek medical care for chest pain, fainting, dizziness, confusion, vomiting, fever, or unusual swelling.

---

## 7. Verified References

1. **Achten, J., & Jeukendrup, A. E. (2003).** The effect of pre-exercise carbohydrate feedings on the intensity that elicits maximal fat oxidation. *J. Sports Sci.*, 21(12). `DOI: 10.1080/02640410310001641403` · `PMID: 14748459`
2. **Achten, J., & Jeukendrup, A. E. (2004).** Optimizing fat oxidation through exercise and diet. *Nutrition*, 20(7-8), 716-727. `DOI: 10.1016/j.nut.2004.04.005` · `PMID: 15212756`
3. **Alduchov, O. A., & Eskridge, R. E. (1996).** Improved Magnus's form approximation of saturation vapor pressure. *J. Appl. Meteor.*, 35, 601-609. `DOI: 10.1175/1520-0450(1996)035<0601:IMFAOS>2.0.CO;2`
4. **Allen, H., Coggan, A. R., & McGregor, S. (2019).** *Training and Racing with a Power Meter* (3rd ed.). VeloPress.
5. **Baker, L. B. (2017).** Sweating rate and sweat sodium concentration in athletes: A review of methodology and intra/interindividual variability. *Sports Med.*, 47(Suppl 1), 111-128. `DOI: 10.1007/s40279-017-0691-5` · `PMID: 28332116`
6. **Banister, E. W., Calvert, T. W., Savage, M. V., & Bach, T. (1975).** A systems model of training for athletic performance. *Aust. J. Sports Med.*, 7, 57-61.
7. **Bartram, J. C., Thewlis, D., Martin, D. T., & Norton, K. I. (2018).** Accuracy of W′ recovery kinetics in high performance cyclists: Modeling intermittent work capacity. *Int. J. Sports Physiol. Perform.*, 13(6), 724-728. `DOI: 10.1123/ijspp.2017-0034` · `PMID: 29035607`
8. **Bassett, D. R. Jr., Kyle, C. R., Passfield, L., Broker, J. P., & Burke, E. R. (1999).** Comparing cycling world hour records, 1967-1996: modeling with empirical data. *Med. Sci. Sports Exerc.*, 31(11), 1665-1676. `DOI: 10.1097/00005768-199911000-00025` · `PMID: 10589872`
9. **Bosquet, L., Montpetit, J., Arvisais, D., & Mujika, I. (2007).** Effects of tapering on performance: a meta-analysis. *Med. Sci. Sports Exerc.*, 39(8), 1358-1365. `DOI: 10.1249/mss.0b013e31806010e0` · `PMID: 17762369`
10. **Buchheit, M., & Laursen, P. B. (2013a).** High-intensity interval training, solutions to the programming puzzle. Part I: cardiopulmonary emphasis. *Sports Med.*, 43, 313-338. `DOI: 10.1007/s40279-013-0029-x` · `PMID: 23539308`
11. **Buchheit, M., & Laursen, P. B. (2013b).** High-intensity interval training, solutions to the programming puzzle. Part II: anaerobic energy, neuromuscular load and practical applications. *Sports Med.*, 43(10), 927-954. `DOI: 10.1007/s40279-013-0066-5` · `PMID: 23832851`
12. **Chenevière, X., Malatesta, D., Peters, E. M., & Borrani, F. (2009).** A mathematical model to describe fat oxidation kinetics during graded exercise. *Med. Sci. Sports Exerc.*, 41(8), 1615-1625. `DOI: 10.1249/MSS.0b013e31819e2f91` · `PMID: 19568198`
13. **Chenevière, X., Borrani, F., Sangsue, D., Gojanovic, B., & Malatesta, D. (2011).** Gender differences in whole-body fat oxidation kinetics during exercise. *Appl. Physiol. Nutr. Metab.*, 36(1), 88-95. `DOI: 10.1139/H10-086` · `PMID: 21326382`
14. **Clark, I. E., Vanhatalo, A., Bailey, S. J., Wylie, L. J., Kirby, B. S., Wilkins, B. W., & Jones, A. M. (2018).** Effects of two hours of heavy-intensity exercise on the power-duration relationship. *Med. Sci. Sports Exerc.*, 50(8), 1658-1668. `DOI: 10.1249/MSS.0000000000001601` · `PMID: 29521722`
15. **EFSA NDA Panel (2015).** Scientific Opinion on the safety of caffeine. *EFSA Journal*, 13(5), 4102. `DOI: 10.2903/j.efsa.2015.4102`
16. **Ely, M. R., Cheuvront, S. N., Roberts, W. O., & Montain, S. J. (2007).** Impact of weather on marathon-running performance. *Med. Sci. Sports Exerc.*, 39(3), 487-493. `DOI: 10.1249/mss.0b013e31802d3aba` · `PMID: 17473775`
17. **Fox, S. M. 3rd, Naughton, J. P., & Haskell, W. L. (1971).** Physical activity and the prevention of coronary heart disease. *Ann. Clin. Res.*, 3(6), 404-432. `PMID: 4945367`
18. **Friel, J. (2009).** *The Cyclist's Training Bible* (4th ed.). VeloPress.
19. **Garvican-Lewis, L. A., et al. (2015).** Impact of altitude on power output during cycling stage racing. *PLoS ONE*, e0143028. `DOI: 10.1371/journal.pone.0143028` · `PMCID: PMC4668098` · `PMID: 26629912`
20. **Guest, N. S., et al. (2021).** International society of sports nutrition position stand: caffeine and exercise performance. *J. Int. Soc. Sports Nutr.*, 18, 1. `DOI: 10.1186/s12970-020-00383-4` · `PMID: 33388079`
21. **Hew-Butler, T., et al. (2015).** Statement of the Third International Exercise-Associated Hyponatremia Consensus Development Conference, Carlsbad, California, 2015. *Clin. J. Sport Med.*, 25(4), 303-320. `DOI: 10.1097/JSM.0000000000000221` · `PMID: 26102445`
22. **Jeukendrup, A. E., & Wallis, G. A. (2005).** Measurement of substrate oxidation during exercise by means of gas exchange measurements. *Int. J. Sports Med.*, 26(Suppl 1), S28-S37. `DOI: 10.1055/s-2004-830512` · `PMID: 15702454`
23. **Jeukendrup, A. E. (2014).** A step towards personalized sports nutrition: carbohydrate intake during exercise. *Sports Med.*, 44(Suppl 1), S25-S33. `DOI: 10.1007/s40279-014-0148-z` · `PMID: 24791914`
24. **Jones, A. M., Vanhatalo, A., Burnley, M., Morton, R. H., & Poole, D. C. (2010).** Critical Power: Implications for determination of VO₂max and exercise tolerance. *Med. Sci. Sports Exerc.*, 42(10), 1876-1890. `DOI: 10.1249/MSS.0b013e3181d9cf7f` · `PMID: 20195180`
25. **Karvonen, M. J., Kentala, E., & Mustala, O. (1957).** The effects of training on heart rate; a longitudinal study. *Ann. Med. Exp. Biol. Fenn.*, 35(3), 307-315. `PMID: 13470504`
26. **Mantzios, K., et al. (2022).** Effects of weather parameters on endurance running performance: Discipline-specific analysis of 1258 races. *Med. Sci. Sports Exerc.*, 54(1), 153-161. `DOI: 10.1249/MSS.0000000000002769` · `PMCID: PMC8677617`
27. **Meeusen, R., et al. (2013).** Prevention, diagnosis, and treatment of the overtraining syndrome: joint consensus statement of the European College of Sport Science and the American College of Sports Medicine. *Med. Sci. Sports Exerc.*, 45(1), 186-205. `DOI: 10.1249/MSS.0b013e318279a10a` · `PMID: 23247672`
28. **Morton, R. H. (1996).** A 3-parameter critical power model. *Ergonomics*, 39(4), 611-619. `DOI: 10.1080/00140139608964484` · `PMID: 8854981`
29. **O'Brien, W. J., Stannard, S. R., Clarke, J. A., & Rowlands, D. S. (2013).** Fructose-maltodextrin ratio governs exogenous and other CHO oxidation and performance. *Med. Sci. Sports Exerc.*, 45(9), 1814-1824. `DOI: 10.1249/MSS.0b013e31828e12d4` · `PMID: 23949097`
30. **Péronnet, F., Thibault, G., & Cousineau, D. L. (1991).** A theoretical analysis of the effect of altitude on running performance. *J. Appl. Physiol.*, 70(1), 399-404. `DOI: 10.1152/jappl.1991.70.1.399` · `PMID: 2010398`
31. **Podlogar, T., Bokal, Š., Cirnski, S., & Wallis, G. A. (2022).** Increased exogenous but unaltered endogenous carbohydrate oxidation with combined fructose-maltodextrin ingested at 120 g·h⁻¹ versus 90 g·h⁻¹ at different ratios. *Eur. J. Appl. Physiol.*, 122(11), 2393-2401. `DOI: 10.1007/s00421-022-05019-w` · `PMCID: PMC9560939`
32. **Puchowicz, M. J., Baker, J., & Clarke, D. C. (2020).** Development and field validation of an omni-domain power-duration model. *J. Sports Sci.* `DOI: 10.1080/02640414.2020.1735609` · `PMID: 32131692` *(roadmap reference)*
33. **Racinais, S., Alonso, J. M., Coutts, A. J., et al. (2015a).** Consensus recommendations on training and competing in the heat. *Br. J. Sports Med.*, 49(18), 1164-1173. `DOI: 10.1136/bjsports-2015-094915` · `PMCID: PMC4602249`
34. **Racinais, S., Périard, J. D., Karlsen, A., & Nybo, L. (2015b).** Effect of heat and heat acclimatization on cycling time trial performance and pacing. *Med. Sci. Sports Exerc.*, 47(3), 601-606. `DOI: 10.1249/MSS.0000000000000428` · `PMID: 24977692`
35. **Rowlands, D. S., Houltham, S., et al. (2015).** Fructose-glucose composite carbohydrates and endurance performance: Critical review and future perspectives. *Sports Med.*, 45(11), 1561-1576. `DOI: 10.1007/s40279-015-0381-0` · `PMID: 26373645`
36. **Sawka, M. N., Burke, L. M., Eichner, E. R., Maughan, R. J., Montain, S. J., & Stachenfeld, N. S. (2007).** ACSM Position Stand: Exercise and fluid replacement. *Med. Sci. Sports Exerc.*, 39(2), 377-390. `DOI: 10.1249/mss.0b013e31802ca597` · `PMID: 17277604`
37. **Seiler, S. (2010).** What is best practice for training intensity and duration distribution in endurance athletes? *Int. J. Sports Physiol. Perform.*, 5(3), 276-291. `DOI: 10.1123/ijspp.5.3.276` · `PMID: 20861519`
38. **Shearman, S., Dwyer, D., Skiba, P., & Townsend, N. (2016).** Modeling intermittent cycling performance in hypoxia using the critical power concept. *Med. Sci. Sports Exerc.*, 48(3), 527-535. `DOI: 10.1249/MSS.0000000000000794` · `PMID: 26460632`
39. **Skiba, P. F., Chidnok, W., Vanhatalo, A., & Jones, A. M. (2012).** Modeling the expenditure and reconstitution of work capacity above critical power. *Med. Sci. Sports Exerc.*, 44(8), 1526-1532. `DOI: 10.1249/MSS.0b013e3182517a80` · `PMID: 22382171`
40. **Skiba, P. F., Fulford, J., Clarke, D. C., Vanhatalo, A., & Jones, A. M. (2015).** Intramuscular determinants of the ability to recover work capacity above critical power. *Eur. J. Appl. Physiol.* `DOI: 10.1007/s00421-014-3050-3` · `PMID: 25425258`
41. **Steadman, R. G. (1984).** A universal scale of apparent temperature. *J. Climate Appl. Meteor.*, 23(12), 1674-1687. `DOI: 10.1175/1520-0450(1984)023<1674:AUSOAT>2.0.CO;2`
42. **Tanaka, H., Monahan, K. D., & Seals, D. R. (2001).** Age-predicted maximal heart rate revisited. *J. Am. Coll. Cardiol.*, 37(1), 153-156. `DOI: 10.1016/s0735-1097(00)01054-8` · `PMID: 11153730`
43. **Wehrlin, J. P., & Hallén, J. (2006).** Linear decrease in VO₂max and performance with increasing altitude in endurance athletes. *Eur. J. Appl. Physiol.*, 96, 404-412. `DOI: 10.1007/s00421-005-0081-9` · `PMID: 16311764`
