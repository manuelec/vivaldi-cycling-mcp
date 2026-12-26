# Formulas & Scientific Frameworks — Vivaldi Cycling MCP

A plain-language, equation-backed guide to every deterministic model inside `src/`. No black boxes, no generative guesswork: same inputs always produce the same numbers.

---

## 1. Road Power Balance & Environmental Drag (`src/physics.ts`)

**Road intuition.** On a flat road at 35 km/h, most of your watts push air aside. At 8% gradient, gravity dominates and bike weight starts costing real minutes. Temperature, altitude, humidity, road roughness, and drafting all feed into the same power equation instead of rough rules of thumb.

**Exact equations.**

$$
\theta = \arctan\!\left(\frac{g}{100}\right)
$$

$$
P_{\text{pedal}} = \frac{\left(m g_0 \sin\theta + m g_0 C_{rr} \cos\theta + \tfrac{1}{2}\,\rho\,C_d A\,d_{\text{draft}}\,v_{\text{air}}^2\right)\,v}{\eta_{\text{drive}}}
$$

where $m = m_{\text{rider}} + m_{\text{bike}} + m_{\text{gear}} + m_{\text{water}}$, $g_0 = 9.81\ \text{m/s}^2$, $v_{\text{air}} = v + v_{\text{headwind}}$, and $\eta_{\text{drive}} = 0.97$ by default.

**Humid barometric air density** (ambient temperature $T$ in °C measured at altitude $h$, avoiding double lapse-rate cooling):

$$
P_{\text{sat}} = 6.1094 \exp\!\left(\frac{17.625\,T}{T + 243.04}\right), \qquad \rho = \frac{p_d}{287.058\,(T + 273.15)} + \frac{p_v}{461.495\,(T + 273.15)}
$$

**Share of total watts at 250 W steady output** (72 kg rider, 8 kg bike, $C_dA = 0.32\ \text{m}^2$, $C_{rr} = 0.0035$, sea level, 18 °C):

```mermaid
xychart-beta
  title "Approximate Watt Share by Gradient (% of 250 W wheel power)"
  x-axis ["0%", "2%", "4%", "6%", "8%", "10%", "12%", "14%"]
  y-axis "Share (%)" 0 --> 100
  line "Gravity" [0, 38, 61, 74, 82, 87, 90, 92]
  line "Aero Drag" [82, 48, 28, 17, 11, 7, 5, 3]
  line "Rolling" [18, 14, 11, 9, 7, 6, 5, 5]
```

**Canonical physiological adjustments.**

- **FTP to Critical Power:** `CP = round(FTP / 0.95)` (inverse of `FTP ≈ 0.95 × CP`), used consistently when explicit `cpWatts` is not provided.
- **Altitude hypoxia:** aerobic power retention drops above ~1,000 m using unacclimatized/acclimatized power-loss curves (Garvican-Lewis 2015 / Wehrlin & Hallén 2006).
- **Heat penalty:** elevated temperature + humidity apply a smooth aerobic derating factor (Ely 2007 / Racinais 2015).

| Surface preset | $C_{rr}$ | Typical road |
| --- | --- | --- |
| `velodrome_tt_slick` | `0.0025` | Velodrome / race TT slick tires |
| `smooth_race_tarmac` | `0.0030` | Fresh Spanish/French race tarmac |
| `standard_road_tarmac` | `0.0035` | Typical European paved road |
| `rough_tarmac_chipseal` | `0.0048` | Worn Italian/alpine chipseal |
| `training_tires` | `0.0052` | Durable training clinchers |
| `cobbles_pave` | `0.0070` | Cobbles / pavé |
| `fine_gravel` | `0.0080` | Compact white gravel roads |
| `rough_gravel` | `0.0120` | Loose / rough gravel |

| Bike preset | $C_dA$ (m²) | Bike mass | Position |
| --- | --- | --- | --- |
| `tt_aero` | `0.22` | `8.2 kg` | TT / triathlon aerobars |
| `pro_aero_road` | `0.26` | `6.8 kg` | Pro aero road (tucked/skinsuit) |
| `race_road_drops` | `0.30` | `7.4 kg` | Race road (drops) |
| `standard_road_hoods` | `0.32` | `8.0 kg` | Standard road (hoods) |
| `endurance_upright` | `0.38` | `8.8 kg` | Endurance road (upright) |
| `gravel_upright` | `0.42` | `9.5 kg` | Gravel bike (upright) |

---

## 2. Skiba $W'_{\text{bal}}$, DP Pacing & Valley Recovery (`src/physics.ts`)

**Road intuition.** Think of $W'$ (in Joules) as a finite matchbook above Critical Power (`CP`). Push above CP on a steep kick and it burns down; drop below CP on a descent or valley road and it recharges exponentially—slower if you sit just under CP, faster when you soft-pedal behind a group.

**Depletion & recovery.**

- When $P > \text{CP}$: $\Delta W' = -(P - \text{CP})\,\Delta t$.
- When $P < \text{CP}$ (Skiba 2012/2015 exponential reconstitution):

$$
\tau_{W'} = 546\,\exp\!\bigl(-0.01\,(\text{CP} - P)\bigr) + 316, \qquad W'(t+\Delta t) = W'_0 - \bigl(W'_0 - W'(t)\bigr)\,\exp\!\left(-\frac{\Delta t}{\tau_{W'}}\right)
$$

**Inter-climb valley & descent physics (`computeInterClimbTransition`).** Instead of assuming a fixed 35 km/h between climbs, the solver calculates net grade from the previous summit to the next climb base:
- **Descending gap (`grade < -2%`):** free-coasting/low-pedal recovery at `0.25 × effectiveCp` (42–62 km/h).
- **Flat/rolling valley (`grade >= -2%`):** calls `solveVelocityFromPower` at `0.70 × effectiveCp` using the rider's actual wind, drafting, surface $C_{rr}$, bike $C_dA$, mass, temperature, and altitude (clamped 12–58 km/h).
- All three internal passes (heuristic, DP `max_effort`, and whole-race `raceReserve` simulation) execute identical transitions on `effectiveCp` so starting and ending $W'$ reconcile within `<= 2 J`.

**Four effort tiers.** Strict ordering is always preserved: `comfort < tempo < race < max_effort` (when feasible). The Dynamic Programming (DP) solver for `max_effort` keeps a hard safety floor of `2,000 J` (`DP_MIN_WPRIME_J`) so the athlete never explodes mid-climb.

```mermaid
flowchart LR
  C1["Climb 1\nDeplete W' above CP"] --> V1["Valley / Descent\ncomputeInterClimbTransition\nRecover W' (tau_W')"]
  V1 --> C2["Climb 2\nStart with W'_bal\nAdjusted effectiveCp"]
  C2 --> Floor["DP Safety Floor\nW'_bal >= 2,000 J"]
```

---

## 3. GPX Elevation Filtering & Climb Detection (`src/gpxParser.ts`)

**Road intuition.** Raw GPS elevation logs are noisy: every tiny barometric bump inflates total elevation gain (D+). We filter the signal first, detect real sustained climbs, and then feed the modeled rider work straight into the fueling plan.

**Pipeline.**

```mermaid
flowchart LR
  XML["Raw GPX XML\n<= 2 MB · <= 50k pts"] --> Sec["Zero-DOM Scanner\nBlocks DTD/XXE/entities"]
  Sec --> Hav["Haversine Distance\nCumulative meters"]
  Hav --> Smooth["Savitzky-Golay\n+ 2x Gaussian (sigma=8)"]
  Smooth --> Climbs["ADR-071 P5c\nClimb Detection & Snap"]
  Climbs --> Pace["optimizeClimbPacing\nW'-aware splits"]
  Pace --> Fuel["calculateFuelingPlan\nmodeled IF from work kJ/s"]
```

- **Short-track protection:** tracks under `400` points use an adaptive smoothing window so a crisp 100-point synthetic climb preserves real D+ instead of flattening the summit.
- **Compact `elevationProfile` parity:** input profiles with sparse spacing are uniformly resampled at `15 m` intervals before detection so short climbs are never skipped.
- **Route-coupled fueling:** `analyzeRouteGpx` derives `modeledIf = clamp((totalWorkKj * 1000 / totalTimeSec) * 1.05 / ftpWatts, 0.50, 1.05)` and passes it directly into `calculateFuelingPlan`.

---

## 4. Dual-Transporter Fueling & EAH-Safe Hydration (`src/fueling.ts`)

**Road intuition.** One intestinal transporter (SGLT1 for glucose) tops out around 60 g/h. Adding fructose unlocks a second transporter (GLUT5), allowing 90–120 g/h on hard days—if your gut is trained for it. On the drinking side, over-drinking plain water risks dangerous hyponatremia (EAH), so fluid targets are capped conservatively.

**Carbohydrate transporter ratios.**

| Target CHO rate (g/h) | `glucoseFructoseRatio` | Rationale |
| --- | --- | --- |
| `<= 0` (very short easy) | `"none"` | Endogenous glycogen suffices |
| `1 – 50` | `"1:0"` | Single glucose/maltodextrin pathway |
| `51 – 80` | `"2:1"` | Dual-transporter onset (Jeukendrup 2014) |
| `> 80` | `"1:0.8"` | High-oxidation blend (O'Brien / Rowlands / Podlogar 2022) |

**EAH fluid safety ceiling.**

$$
V_{\text{fluid,max}} = \min\!\bigl(950\ \text{mL/h},\ \lfloor 0.85 \times V_{\text{sweat}} \rfloor\bigr)
$$

Every response reports `giDistressRisk` (`0–100` score + human drivers), uncapped demand warnings when demand exceeds gut tolerance, `sodiumMgPerH`, and optional caffeine (`caffeineSensitivity: "avoid"` always returns `null` / 0 mg).

---

## 5. Physiology Lab (`src/physiology.ts`) & Training Plan v2 (`src/trainingPlan.ts`)

**Physiology modes (6).**
- `zones`: Coggan 7-zone power, sweet spot (88–94%), Tanaka `HRmax = 208 − 0.7 × age`, Karvonen HRR.
- `climb_vam`: bidirectional solver—pass `powerWatts` to get climb time, or `timeMinutes` to get required watts, plus optional CP/$W'$ feasibility check.
- `cp_wprime`: **power-space** nonlinear fit (2-parameter hyperbolic + bounded Morton 3-parameter), avoiding the artificial `R²` inflation caused by work-time linear regression.
- `substrate_fatmax`: Jeukendrup & Wallis stoichiometry + Cheneviere SIN oxidation curve across `low` → `very_trained` profiles.
- `load_tss`: canonical Coggan Normalized Power (30-sample rolling mean, fourth-power weighting), `TSS` clamped at `700`, and Banister `TRIMPexp` `hrTSS`.
- `altitude_adjustment`: acclimatized vs unacclimatized power retention at target elevation.

**Training Plan v2 equations.**

Each workout's duration, Intensity Factor (IF), and TSS are derived directly from its structured interval blocks—never hardcoded guesses:

$$
\text{IF} = \left(\frac{\sum_i d_i (p_i / 100)^4}{\sum_i d_i}\right)^{1/4}, \qquad \text{TSS} = \text{round}\!\left(\text{IF}^2 \cdot \frac{D_{\text{min}}}{60} \cdot 100\right)
$$

- **Rønnestad 30/15s exact micro-intervals (`vo2_ronnestad_65`):** 3 explicit sets of `13 × (30s @ 118–122% / 15s @ 48%)` with `4 min` Z1 set recoveries = `65.0 min` total, `19.5 min` hard work.
- **Daily Banister PMC simulation** ($\tau_{\text{CTL}} = 42\text{ d}$, $\tau_{\text{ATL}} = 7\text{ d}$):

$$
\text{CTL}_d = \text{CTL}_{d-1} + \frac{\text{TSS}_d - \text{CTL}_{d-1}}{42}, \qquad \text{ATL}_d = \text{ATL}_{d-1} + \frac{\text{TSS}_d - \text{ATL}_{d-1}}{7}, \qquad \text{TSB}_d = \text{CTL}_d - \text{ATL}_d
$$

- **Phase-accurate `hours` mode target TSS:** each week computes `weekTargetTss` from its own effective phase TSS/h (`base: 48`, `recovery: 43`, `easy: 42`, `threshold: 60`, `vo2max: 62`) rather than one flat macrocycle average.
- **Readiness & safety gates:** automatic deload week when `TSB < -25`, 2 recovery weeks for `returning_from_break`, easy-only weeks for `off_season_transition`, hard weekday minute caps, guaranteed rest days + zero HIT in recovery weeks, `>= 48 h` cross-week HIT gap (including Sunday → Monday), and a 10-invariant `validation` report returned in every JSON response.

---

## 6. Worked Benchmark (Stelvio Queen Stage, 70 kg Rider, FTP 280 W)

- **Course:** Passo dello Stelvio from Prato (`24.3 km`, `1,808 m` D+, start `950 m`, summit `2,758 m`, `24 °C`).
- **Physics effects:** alpine air density drops below `1.1 kg/m³` (lower aero drag), while hypoxia lowers `effectiveCpW` well below sea-level `295 W` (`280 / 0.95`).
- **Fueling coupling:** hot high-altitude race intake stays inside the EAH ceiling (`<= 950 mL/h`) and flags altitude hydration + gut tolerance risks transparently.

*(See [SCIENCE_AND_REFERENCES.md](SCIENCE_AND_REFERENCES.md) §7 for all 23 peer-reviewed citations and DOIs.)*
