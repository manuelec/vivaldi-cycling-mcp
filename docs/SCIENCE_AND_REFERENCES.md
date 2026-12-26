# Vivaldi Cycling MCP — Physics & Sports Science Reference

> **Document Status:** Public Scientific Reference (v1.0.0)
> **Scope:** Stateless HTTPS MCP engine — `optimize_climb_pacing`, `analyze_route_gpx`, `calculate_fueling_plan`, `calculate_cycling_physiology`, and `generate_training_plan`.
> **Reproducibility:** Every numerical result in Sections 1–6 was computed in Node `v22.23.5` directly against the exact Vivaldi and unified equations documented below (zero eyeballed or hand-estimated values). All peer-reviewed DOIs/PMIDs were verified via live literature lookup.

---

## Executive Summary (Key Takeaways for Product, Skills & Italian Advisory — M2 / M3 / M4)

1. **Vivaldi's core cycling physics engine is strong, but 3 concrete bugs and 2 mathematical shortcuts must be fixed before public MCP release:**
   - **Bug (a):** `api/_lib/dpOptimizePartial.ts:150-151` ignores any `physics.altitudeM` override (`lyricsClimbPacing.ts:704-716` never passes it). On a `25 km / 1%` false flat with `startElevationM = 0` and override `2000 m`, the DP solver disagrees with the W′ trace by **`+160.3 s`** and **`+2,084 J`** (at `260 W`).
   - **Bug (b):** `api/_lib/lyricsClimbPacing.ts:689-694` matches heuristic rows by `(gainM, lengthKm)` instead of climb index. Two identical `2.0 km / 160 m / 8.0%` climbs silently assign Climb 1's fresh target to Climb 2, over-prescribing **`+7 W`** and **`+3,360 J`**.
   - **Bug (c):** `api/_lib/lyricsClimbPacing.ts:751-763` computes `max_effort.wPrimeUsageJ` from rounded `timeAtFtp` (`0.1 min` precision) instead of `optimizedTimeSec`. On a `1.5 km / 9%` climb this overstates W′ expenditure by **`+2,021 J` (`+11.3%`)**, exceeding the `18,000 J` DP usable budget.
   - **Air density error-cancellation bug:** `pacingScience.ts:70-73` subtracts `0.0065 × altitudeM` from `tempC` (treating user input as *sea-level* temperature, not ambient-at-altitude). At `2000 m / 20°C`, this introduces a `+4.64%` error that is accidentally masked by a `-4.22%` error from the coarse `exp(-h / 7000)` scale height — yielding a deceptive `+1.04%` net error that breaks down under hot/humid conditions (`+2.81%` at `3000 m / 30°C / 80% RH`) or non-standard pressure (`+4.14%` at `980 hPa`).
   - **Small-angle grade error:** Using `grade` and `1` instead of `sin(atan(grade))` and `cos(atan(grade))` overestimates gravity and rolling resistance by `+0.72%` at `12%`, `+1.12%` at `15%`, and **`+1.98%` at `20%`** (`+66.6 s` over a 5 km wall at `CP = 247 W`).
2. **Two missing physiological effects dominate real-world climbing times far more than bike weight or air density:**
   - **Altitude hypoxia (`VO₂max` / `CP` decrement):** On a Stelvio-like climb (`21.5 km, 1550 m, 1200→2750 m`), thinner air *alone* saves only `17 s` (`-0.3%`) at `2750 m` vs baseline, whereas unacclimatized physiological decrement (`−6.3% / 1000 m` above `300 m`, Wehrlin & Hallén 2006) **adds `+959.8 s` (`+16.9%`, ~16 minutes!)**.
   - **Heat stress (ambient temperature + humidity):** At `32°C / 85% RH`, air density alone saves `9.5–10.9 s` (`-0.2%`), while unacclimatized thermal strain (conservative heuristic, clearly labeled) can **add `+580.8 s` (`+10.2%`)** on Stelvio under the M1 WBGT upper envelope (`> 18°C`, cap `-20%`); the canonical v1.0 server (`src/physics.ts`) uses the Steadman apparent-temperature / heat-index proxy starting `> 24°C`, capped at `-15%` (`f_heat = 0.9134` at `32°C / 85% RH`).
3. **Parameter priority flips sharply with gradient:**
   - **Steep climbs (≥ 6.9%):** Gravity is **90.8–96.6%** of total power demand. *Always ask* for athlete mass, FTP/CP, altitude, and heat; *ask conditionally* for gravel/rough roads (`Crr`), water/spares, or wet drivetrain. Aerodynamics (`CdA`) and drafting move time by only `0.0–2.6%`.
   - **Rolling/flat terrain (1.0%):** Aero drag is **55.9%** of total demand. Wind (`+5 m/s` → **`+33.7%`**, `+873.4 s`), drafting (`peloton 0.55` → **`-14.2%`**, `-367.1 s`), road surface (`rough_gravel` → **`+14.5%`**), and bike/position `CdA` (`tt_aero` → **`-9.2%`**; `gravel_upright` → **`+7.9%`**) dominate.
4. **Fueling (`calculate_fueling_plan`) must be rebuilt in pure TS:** The frozen legacy `nutritionCalculation.cjs` lacks sweat rate, sodium, temperature/humidity/altitude, body mass, `1:0.8` glucose:fructose ratio, `mg/kg` caffeine dosing, GI risk scoring, and **exercise-associated hyponatremia (EAH) over-hydration guardrails**.
5. **Physiology (`calculate_cycling_physiology`) unification & verification resolved:** Canonical NP (`api/_lib/compute/np.ts`, no partial leading windows), `MAX_TSS = 700`, power-space `R²/SEE` (avoiding `+0.20` work-time `R²` inflation!), and primary-literature confirmation that `client/lib/calculators/substrate.ts:38-39` (`E_F = 9.75`, `E_C = 4.07 kcal/g`) matches Jeukendrup & Wallis (2005) to within **0.04%**.

---

## 1. Audit of Existing Vivaldi Engine

### 1.1 Source Files Inspected & Frozen Boundaries

| Layer | File | Status | Role / Key Notes |
|---|---|---|---|
| Climb pacing / W′ | `api/_lib/pacingScience.ts` | Active (port source) | `calculateAirDensity`, `solveVelocityFromPower`, `WPrimeBalance`, `calculateClimbPowerTarget`, `calculateClimbEffortTargets`, `simulateRacePacing`, `computePerIntentClimbReserves`. Zero external imports. |
| Orchestration | `api/_lib/lyricsClimbPacing.ts` | Active (port source) | `resolveClimbPhysics`, `buildClimbProfile`, `computeWPrimeTrace`, `executeLyricsClimbPacing`. Exposes only `{ cda, windMs, tempC, altitudeM }`; hardcodes `BIKE_MASS_KG = 8`, `DEFAULT_CRR = 0.0035`, `DEFAULT_DRIVETRAIN_EFF = 0.97`, `PHYSICS_BOUNDS.altitudeM.max = 3000`. |
| DP Optimizer | `api/_lib/dpOptimizePartial.ts` | Active (port source) | Adaptive power grid + DP over W′ balance (`numWSteps = 400`, `minWPrimeJ = 3000` / `2000` from caller, `maxPowerJump = 15 W`). Supports `draftFactors?: number[]`, `crr`, `bikeMassKg`, `drivetrainEff` — not all exposed by caller. |
| Compute library | `api/_lib/compute/{constants,np,tss,hrTss}.ts` | Active (port source) | `ALGORITHM_VERSION = "vivaldi-compute@0.1.0"`, `MAX_TSS = 700`, `ANOMALY_IF_THRESHOLD = 2.5`. Canonical Coggan NP (returns `null` if `< 30` samples). |
| Calculators | `client/lib/calculators/{formulas,substrate,thresholds}.ts` | Active (port source) | `formulas.ts` duplicates `airDensityKgM3` and `speedMsFromPower`; `substrate.ts` implements J&W 2005 + Chenevière SIN; `thresholds.ts` implements Moritani work-time `cpFit`. |
| Power-duration | `shared/powerCurve/models.ts` | Active (port source) | 2P log-weighted hyperbolic, anchored Morton 3P, OmPD (`Puchowicz et al. 2020`), collapsed-W′ detector (`150 J/kg` or `12 kJ`). |
| Legacy MCP | `mcp/compiled-algorithms/analysisEngine.cjs`, `timeCalculation.cjs` | **FROZEN (Read-Only)** | **DO NOT MODIFY.** Audited only to document cross-engine constant drifts. |

### 1.2 Three Concrete Bugs (Exact Lines, Computed Impact & Fix Formulas)

Baseline test athlete for bug quantification: `72 kg` rider, `FTP = 260 W`, **fixed test input `CP = 247 W`** *(note: Vivaldi's canonical `ftpToCp(ftp)` in `api/_lib/pacingScience.ts:30,251-253` and `apps/vivaldi-mcp/src/physics.ts:454-456` computes `Math.round(FTP / 0.95)` → **`ftpToCp(260) = 274 W`**, because FTP ≈ 95% of CP; fixing `CP = 247 W` explicitly in the M1 benchmark tables below corresponds to `FTP ≈ 235 W` under `CP = round(FTP / 0.95)`, NOT `0.95 × 260`)*, `W′ = 20,000 J` (`minWPrimeJ = 2,000 J` → `18,000 J` usable DP budget), `bike = 8.0 kg`, `gear = 1.5 kg`, `water = 1.2 kg` (total `82.7 kg`), `CdA = 0.32 m²`, `Crr = 0.0035`, `η = 0.97`, `T = 18°C`, `wind = 0`. *(Legacy `pacingScience` density and small-angle formulas are used inside Bug (a) and Bug (c) reproductions to isolate the exact bug delta.)*

#### Bug (a) — `dpOptimizePartial.ts:150-151` Ignores `physics.altitudeM` Override

- **Exact code:**
  - `api/_lib/lyricsClimbPacing.ts:704-716` calls `dpOptimizePartial(profile, { cp, wprime, massKg, bikeMassKg, cda, crr, tempC, windMs, drivetrainEff, minWPrimeJ, currentWPrimeJ })` — **`physics.altitudeM` is never passed**, and `DPParams` (`dpOptimizePartial.ts:28-46`) has no `altitudeM` field.
  - `api/_lib/dpOptimizePartial.ts:150-151`:
    ```ts
    const segmentAltitude =
      segments[s + 1]?.elevation ?? segments[s]?.elevation ?? 0;
    ```
  - Meanwhile, `computeWPrimeTrace` (`lyricsClimbPacing.ts:552`) and `computeClimbTimeAtConstantPower` (`lyricsClimbPacing.ts:388`) both call `segmentAltitudeM(physics, points[i + 1].elevation)`, which returns `physics.altitudeM ?? segmentElevation`.
- **Consequence:** When `physics.altitudeM` is set (e.g., user overrides elevation for a climb missing `startElevationM` or tests a climb at altitude), the DP optimizer and the W′ verification trace solve **different air densities** — violating `wPrimeFloorParityOk` or producing infeasible/misaligned power profiles.
- **Computed Impact:**

| Scenario (legacy density + small-angle to isolate Bug a) | Trace (`physics.altitudeM`) | DP (`climb.startElevationM`) | Δtime (DP − trace) | ΔW′ above `CP = 247 W` |
|---|---:|---:|---:|---:|
| Benchmark C (`25 km, 1.0%`), `startElev = 0`, override `2000 m`, `P = 247 W` | `2,608.4 s` | `2,771.1 s` | **`+162.6 s` (`+6.2%`)** | `0 J` (at CP) |
| Benchmark C (`25 km, 1.0%`), `startElev = 0`, override `2000 m`, `P = 260 W` | `2,546.5 s` | `2,706.8 s` | **`+160.3 s` (`+6.3%`)** | **`+2,084 J`** |
| False flat (`10 km, 2.0%`), `startElev = 0`, override `2000 m`, `P = 265 W` | `1,173.6 s` | `1,236.7 s` | **`+63.1 s` (`+5.4%`)** | **`+1,136 J`** |
| Benchmark A (Stelvio, `startElev = 1200`), override `2750 m`, `P = 260 W` | `5,415.7 s` | `5,433.2 s` | **`+17.4 s` (`+0.3%`)** | **`+226 J`** |
| Benchmark A (Stelvio, `startElev = 0`), override `2000 m`, `P = 260 W` | `5,432.3 s` | `5,462.6 s` | **`+30.2 s` (`+0.6%`)** | **`+393 J`** |

- **Exact Fix:** Add optional `altitudeM?: number | null` to `DPParams` (in `apps/vivaldi-mcp/src/physics.ts`), pass `physics.altitudeM`, and resolve:
  ```ts
  const segmentAltitude =
    p.altitudeM ?? segments[s + 1]?.elevation ?? segments[s]?.elevation ?? 0;
  ```
  and call the single shared `solveVelocity()` function from both the DP lookup table and W′ trace.

#### Bug (b) — `lyricsClimbPacing.ts:689-694` Duplicate `(gainM, lengthKm)` Collision

- **Exact code:**
  ```ts
  const heuristicRow = simulation.find(
    (row) =>
      row.segment.type === "climb" &&
      row.segment.gainM === climb.gainM &&
      row.segment.lengthKm === climb.lengthKm,
  );
  ```
- **Consequence:** In any multi-lap circuit, out-and-back, or route containing two climbs with equal `(gainM, lengthKm)`, `Array.prototype.find()` returns the **first** matching climb for *both*. Because `calculateClimbPowerTarget` (`pacingScience.ts:463-497`) applies both a late-climb derate (`0.97×` when `climbNumber / totalClimbs > 0.7`) and a W′ reserve sustainability derate (`0.95×` when `wPrimeUsage > available * 0.6`), the second climb silently inherits the first climb's fresh `targetPowerW`, `wPrimeUsageJ`, `sustainable` flag, and `paceAdvice`.
- **Computed Impact:** Two identical `2.0 km / 160 m / 8.0%` climbs (`FTP = 260 W`, `CP = 247 W`, `weight = 72 kg` → `W/kg = 3.61` → `estimatedVAM = 1200 m/h`, `estimatedMinutes = 8.0 min = 480 s`):
  - **Climb 1 (`1/2`, fresh):** `targetPower = 264 W` (`1.06 × 1.01 × 247`), `wPrimeUsage = 8,160 J`, `sustainable = true`.
  - **Climb 2 (`2/2`, true):** `targetPower = 257 W` (`1.06 × 1.01 × 0.97 × 247`), `wPrimeUsage = 4,800 J`, `sustainable = true`.
  - **Error inflicted by `.find()` collision:** Climb 2 is over-prescribed by **`+7 W`** and **`+3,360 J` (`+70%`)** of W′ usage (and loses its `🔋` late-climb pacing warning). If `14,000 J` of W′ were already spent prior to the pair, Climb 2 drops to `247 W / 0 J` vs duplicated Climb 1's `251 W / 1,920 J`.
- **Exact Fix:** Index heuristic rows by 1-based climb order (`Map<number, SimulationRow>`) while iterating `simulation` (mirroring `climbStartWPrime` at `lyricsClimbPacing.ts:634-649`). Never match climbs by rounded geometry.

#### Bug (c) — `lyricsClimbPacing.ts:751-763` `max_effort.wPrimeUsageJ` Uses Rounded `timeAtFtp`

- **Exact code:**
  - `computeClimbTimeAtFtp` (`lyricsClimbPacing.ts:399, 419`) rounds duration to `0.1 min` (`6 s` quantization).
  - `lyricsClimbPacing.ts:751-763` passes `climbDurationSec = timeAtFtp.minutes * 60` into `calculateClimbEffortTargets`.
  - `pacingScience.ts:613-614` computes `wPrimeUsageJ = Math.round((targetPowerW - cp) * durationSec)`.
  - Later, `enrichEffortsWithPhysicsTimes` (`lyricsClimbPacing.ts:477-481`) overwrites `timeSeconds` with `optimizedTimeSec` (and `conservative`/`race` with their own solved times), **leaving `wPrimeUsageJ` and `wPrimeDepleteFraction` stale**!
- **Computed Impact** (self-consistent DP-like constant power using the `18,000 J` usable W′ budget):

| Climb | `t_FTP` (rounded `0.1 min`) | Actual `max_effort` (`t_opt @ P_opt`) | Bug `wPrimeUsageJ` | True `wPrimeUsageJ` | ΔW′ Error |
|---|---:|---:|---:|---:|---:|
| Benchmark A (Stelvio `21.5 km / 7.2%`) | `5,433.2 s` (`5,436 s`) | `5,631 s @ 250 W` | `16,308 J` | `16,893 J` | **`−585 J` (`−3.5%`)** |
| Benchmark B (Barbotto `5.5 km / 6.9%`) | `1,351.8 s` (`1,350 s`) | `1,350 s @ 260 W` | `17,550 J` | `17,550 J` | `0 J` (`0.0%`) |
| Benchmark C (Rolling `25 km / 1.0%`) | `2,536.3 s` (`2,538 s`) | `2,564 s @ 254 W` | `17,766 J` | `17,948 J` | **`−182 J` (`−1.0%`)** |
| Benchmark D (Steep wall `2.0 km / 13%`) | `866.5 s` (`864 s`) | `840 s @ 268 W` | **`18,144 J` (> budget!)** | `17,640 J` | **`+504 J` (`+2.9%`)** |
| Punchy climb (`1.5 km / 9.0%`) | `460.8 s` (`462 s`) | `415 s @ 290 W` | **`19,866 J` (99.3% tank!)** | `17,845 J` | **`+2,021 J` (`+11.3%`)** |

- **Exact Fix:** After `enrichEffortsWithPhysicsTimes` resolves each intent's authoritative duration `t_intent`, recompute:
  - For `max_effort`: prefer the DP continuous trace integral `wPrimeStartJ - wPrimeFinalJ` (exact across variable-power blocks); fallback to `Math.round(Math.max(0, avgPowerW - cp) * optimizedTimeSec)`.
  - For `race` and `conservative`: `wPrimeUsageJ = targetPowerW > cp ? Math.round((targetPowerW - cp) * timeSeconds) : 0`, and `wPrimeDepleteFraction = wPrimeStartJ > 0 ? Number((wPrimeUsageJ / wPrimeStartJ).toFixed(3)) : 0`.

### 1.3 Cross-Engine Constant & Formula Drifts

| Constant / Formula | `pacingScience.ts` / `formulas.ts` | Frozen `analysisEngine.cjs` | Frozen `timeCalculation.cjs` | Unified MCP (`apps/vivaldi-mcp`) |
|---|---|---|---|---|
| Gravity `g` | `9.81` (`pacingScience.ts:108`, `formulas.ts:36`) | `9.8` (`line 156`) | `9.8` (`line 98`) | **`9.81` m/s²** |
| Drivetrain `η` | `0.97` (`lyricsClimbPacing.ts:163`, `formulas.ts:38`) | `0.96` (`line 148`) | `0.95` (`line 96`) | **`0.97`** (presets `0.98 / 0.97 / 0.955`) |
| Air density `ρ` | `(1.293 - 0.00426·(T - 0.0065·h))·exp(-h/7000)` (`pacingScience.ts:70-73`) | Same lapse bug relative to `seg.alt_m` (`lines 153-154`) | No lapse (`line 97`) | **ISA hypsometric + Magnus-Tetens humid ideal gas** |
| Grade forces | Small-angle `m·g·grade`, `m·g·crr` (`pacingScience.ts:109-110`) | Small-angle (`lines 157-158`) | Small-angle (`line 100`) | **Exact `sin(atan(g))` / `cos(atan(g))`** |
| Newton-Raphson | `MAX_ITER = 50, TOL = 1e-3` (`pacingScience.ts:113-114`) | `20, 0.05` (`lines 124-125`) | `10, 0.05` (`lines 63-64`) | **`MAX_ITER = 60, TOL = 1e-5` (central/small `dv = 1e-4`)** |
| `normalizedPower` | `api/_lib/compute/np.ts`: skips first 29 partial samples; `null` if `< 30` | n/a | n/a | **Canonical `np.ts` (reject `formulas.ts:229-241` partial-window bias)** |
| `TSS` cap | `api/_lib/compute/tss.ts:29`: `MAX_TSS = 700` | n/a | n/a | **`MAX_TSS = 700` (`intensityAndTss` in `formulas.ts:212-224` omits cap)** |
| CP/W′ `R²` | `formulas.ts:364-375`: power-space `P(t)`, `t ≥ 120`, positivity guard | n/a | n/a | **Power-space `R²/SEE` + `t ≥ 120` guard** (`thresholds.ts:39-87` uses work-time `W(t)`!) |

**Quantified `g` & `η` drift vs unified baseline (`9.81, 0.97`, `CP = 247 W`):**
- **Benchmark A (Stelvio, baseline `5,684.3 s`):** `g = 9.80` alone: **`−5.2 s`**; `g = 9.80 + η = 0.96` (`analysisEngine.cjs`): **`+50.1 s` (`+0.88%`)**; `g = 9.80 + η = 0.95` (`timeCalculation.cjs`): **`+106.7 s` (`+1.88%`)**.
- **Benchmark C (Rolling 25 km, baseline `2,591.1 s`):** `g = 9.80` alone: **`−0.5 s`**; `g = 9.80 + η = 0.96`: **`+12.2 s` (`+0.47%`)**; `g = 9.80 + η = 0.95`: **`+25.1 s` (`+0.97%`)**.

### 1.4 Small-Angle Grade Approximation Error (`pacingScience.ts:109-110`)

Using `sin(θ) ≈ g` and `cos(θ) ≈ 1` (where `θ = atan(g)`) inflates both `F_gravity` and `F_rolling` by a factor of `√(1 + g²) − 1`:

| Grade `g` | Exact `sin(θ)` | `sin` Error | Exact `cos(θ)` | `cos` Error | 5 km @ `CP = 247 W` Exact | Small-Angle | Δtime (Small − Exact) |
|---:|---:|---:|---:|---:|---:|---:|---:|
| `5%` | `0.04994` | `+0.12%` | `0.99875` | `+0.12%` | `16:40` (`999.7 s`) | `16:41` (`1,000.6 s`) | `+0.9 s` (`+0.10%`) |
| `8%` | `0.07975` | `+0.32%` | `0.99682` | `+0.32%` | `24:14` (`1,454.1 s`) | `24:18` (`1,458.4 s`) | `+4.2 s` (`+0.29%`) |
| `12%` | `0.11915` | `+0.72%` | `0.99288` | `+0.72%` | `34:58` (`2,097.6 s`) | `35:12` (`2,112.2 s`) | **`+14.6 s` (`+0.70%`)** |
| `15%` | `0.14834` | `+1.12%` | `0.98894` | `+1.12%` | `43:04` (`2,584.3 s`) | `43:33` (`2,612.8 s`) | **`+28.4 s` (`+1.10%`)** |
| `20%` | `0.19612` | `+1.98%` | `0.98058` | `+1.98%` | `56:27` (`3,386.8 s`) | `57:33` (`3,453.4 s`) | **`+66.6 s` (`+1.97%`)** |

*Note on steep pitches:* On Zoncolan, Mortirolo, or Angliru ramps (`18–23%`), small-angle systematically underestimates rider speed by `~1.6–2.6%`. Exact `sin(atan(g))` / `cos(atan(g))` costs two nanoseconds per segment — there is zero reason to keep the approximation.

---

## 2. Unified Physics Equations & Ambient-at-Altitude Model

### 2.1 Equilibrium Cycling Power Equation (Steady State)

For total system mass $m = m_{\text{rider}} + m_{\text{bike}} + m_{\text{gear}} + m_{\text{water}}$ (kg), road gradient $g = \text{gradePct} / 100$, slope angle $\theta = \arctan(g)$, ground speed $v$ (m/s), headwind component $w = v_{\text{wind}} \cos(\psi)$ (m/s, positive = headwind), and relative air speed $v_a = v + w$:

$$P_{\text{mech}}(v) = \frac{v}{\eta} \left[ \underbrace{\frac{1}{2}\,\rho\,C_dA\,d_{\text{draft}}\,\operatorname{sgn}(v_a)\,v_a^2}_{F_{\text{aero}}} + \underbrace{m\,g_0\,C_{rr}\,\cos\theta}_{F_{\text{roll}}} + \underbrace{m\,g_0\,\sin\theta}_{F_{\text{grav}}} \right]$$

- $g_0 = 9.81\ \text{m/s}^2$, $\eta$ = drivetrain efficiency (default `0.97`; waxed/race `0.98`, wet/gravel `0.955`).
- **$d_{\text{draft}}$ (drafting factor)** multiplies **aerodynamic drag only**, never gravity or rolling resistance (`solo = 1.00`, `2-rider = 0.75`, `small group = 0.65`, `peloton = 0.55`).
- **Wind yaw angle ($\psi$):** When `windYawDeg` is provided ($0^\circ$ = pure headwind, $180^\circ$ = pure tailwind), project the scalar wind component onto the riding axis via $v_{\text{wind,eff}} = v_{\text{wind}} \cos(\psi)$. *Caveat:* Modern deep-section wheels exhibit slight negative drag ("sailing effect") at yaw angles $10^\circ\text{–}20^\circ$ (not modeled without a rider/wheel polar curve; document transparently as an aero-polar limitation).
- **Rotational inertia & transient acceleration caveat:** Quasi-steady equilibrium omits kinetic energy terms $\frac{1}{2}(m + I_{\text{wheels}}/r^2)\,\Delta v^2$ and corner braking/re-acceleration. On steady climbs this error is negligible ($< 0.2\%$); on technical criteriums or tight alpine switchbacks (hairpins), braking and re-accelerating add measurable energy cost not captured by steady-state segment integration.

### 2.2 Humid-Air Density Model (Ambient Temperature *at* Altitude)

`tempC` in the unified MCP API is strictly **ambient air temperature *at* the ride altitude** (`DEFAULT_TEMP_C = 18°C`), never sea-level temperature.

1. **Barometric Pressure $P(h)$** — either user-provided `barometricPressureHpa` (QNH-adjusted station pressure at altitude, bounded `[550, 1060] hPa`), or **ISA tropospheric hypsometric formula** (valid $0\text{–}11{,}000\ \text{m}$):
   $$P(h) = P_0 \left(1 - \frac{L \cdot h}{T_0}\right)^{\frac{g_{\text{ISA}}\,M}{R\,L}}$$
   with $P_0 = 1013.25\ \text{hPa}$, $L = 0.0065\ \text{K/m}$, $T_0 = 288.15\ \text{K}$, $g_{\text{ISA}} = 9.80665\ \text{m/s}^2$, $M = 0.0289644\ \text{kg/mol}$, $R = 8.3144598\ \text{J/(mol}\cdot\text{K)}$ (exponent $\approx 5.25588$).
2. **Saturation Vapor Pressure $e_s(T)$** — Alduchov & Eskridge (1996) improved Magnus-Tetens form (`DOI: 10.1175/1520-0450(1996)035<0601:IMFAOS>2.0.CO;2`, error $< 0.4\%$ vs reference):
   $$e_s(T) = 6.1094 \exp\!\left(\frac{17.625\,T}{T + 243.04}\right)\quad [\text{hPa}],\qquad p_v = \frac{\text{RH}}{100}\,e_s(T)\times 100\ [\text{Pa}]$$
3. **Moist Ideal Gas Density $\rho(T, h, \text{RH}, P)$:**
   $$\rho = \frac{P_{\text{Pa}} - p_v}{R_d\,(T + 273.15)} + \frac{p_v}{R_v\,(T + 273.15)}$$
   with $R_d = 287.058\ \text{J/(kg}\cdot\text{K)}$ and $R_v = 461.495\ \text{J/(kg}\cdot\text{K)}$.

#### Quantitative Comparison: Legacy `pacingScience.ts` vs Unified Humid-Air Model

| Condition | $P$ (hPa) | Legacy `ρ` (kg/m³) | Unified Humid `ρ` (kg/m³) | Legacy vs Humid | Root Cause / Error Cancellation |
|---|---:|---:|---:|---:|---|
| `0 m, 18°C, 50% RH` (default) | `1013.3` | `1.2163` | `1.2077` | **`+0.71%`** | Linear approx offset + omitted vapor pressure |
| `0 m, 5°C, 50% RH` (winter) | `1013.3` | `1.2717` | `1.2670` | `+0.37%` | Low vapor pressure at cold temp |
| `0 m, 32°C, 85% RH` (tropical) | `1013.3` | `1.1567` | `1.1393` | **`+1.52%`** | Omitted moisture (wet air is *lighter*!) |
| `2000 m, 20°C, 50% RH` (warm Alpine) | `795.0` | `0.9493` | `0.9394` | `+1.04%` | **Error cancellation:** lapse bug **`+4.64%`** (`T_eff=7°C`) masked by `exp(-h/7000)` **`−4.22%`** (`761.4` vs `795.0 hPa`) |
| `2758 m, 8°C, 50% RH` (Stelvio summit) | `722.9` | `0.9005` | `0.8933` | `+0.81%` | **Error cancellation:** lapse bug **`+6.81%`** (`T_eff=−9.9°C`) masked by scale-height **`−5.48%`** |
| `3000 m, 30°C, 80% RH` (extreme) | `701.1` | `0.8132` | `0.7909` | **`+2.81%`** | Lapse **`+6.87%`**, scale-height **`−5.85%`**, plus vapor pressure |
| `0 m, 18°C, 50% RH, 980 hPa` (storm) | `980.0` | `1.2163` | `1.1679` | **`+4.14%`** | Legacy ignores barometric pressure |
| `0 m, 18°C, 50% RH, 1035 hPa` (high) | `1035.0` | `1.2163` | `1.2337` | `−1.41%` | Legacy ignores barometric pressure |
| `2000 m, 20°C, 0% RH` vs `100% RH` | `795.0` | `0.9493` | `0.9447` / `0.9342` | `+0.48%` / `+1.61%` | Dry-to-saturated humidity shifts `ρ` by **`1.11%`** at `20°C / 2000 m` |

### 2.3 Altitude Physiological Decrement (`VO₂max` / `CP` / `FTP`)

Hypobaric hypoxia lowers arterial oxygen saturation ($\text{SpO}_2$) even at moderate altitude (`800 m`). Crucially, **Shearman et al. (2016)** (`PMID: 26460632`, *Med Sci Sports Exerc*) demonstrated in trained cyclists at $\text{FiO}_2 \approx 0.155$ (~2,450 m equivalent) an **`−18%` drop in $\dot{V}\text{O}_{2\text{peak}}$**, a **`−9%` drop in CP** ($P < 0.001$), and **no significant change in W′** (`13.4` vs `13.7 kJ`, $P = 0.69$). Using sea-level CP in $W'_{\text{BAL}}$ at altitude grossly overestimated remaining W′ (`7.8 kJ` vs actual `1.2 kJ`).

- **Evidence-based default curve (unacclimatized, acute exposure):** Anchored to **Wehrlin & Hallén (2006)** (`DOI: 10.1007/s00421-005-0081-9`, hypobaric chamber `300–2,800 m`), linear decrement of **`6.3%` per `1,000 m`** (inter-individual range **`4.6%–7.5%`** per `1,000 m`):
  $$f_{\text{alt,unacclim}}(h) = \begin{cases} 1.0, & h \le 300\ \text{m} \\ \max\!\left(0.50,\; 1 - 0.063 \cdot \frac{h - 300}{1000}\right), & h > 300\ \text{m} \end{cases}$$
- **Acclimatized option (partial recovery, marked heuristic):** Based on Bassett et al. (1999) (`DOI: 10.1097/00005768-199911000-00025`, two-state acclimatized vs unacclimatized modeling) showing partial recovery after 2+ weeks, the **canonical v1.0 server (`src/physics.ts`)** uses **`4.0% / 1,000 m`** above `300 m` with floor **`0.65`** (unacclimatized floor **`0.55`**, e.g., at `2,000 m`: `93.2%` acclimatized vs `89.3%` unacclimatized). The Section 3.2 sensitivity table also reports **`4.8% / 1,000 m`** (floor `0.50`) as the interpolated literature upper range — always report the uncertainty range explicitly! *(Empirical stage-racing note: Garvican-Lewis et al. 2015, `DOI: 10.1371/journal.pone.0143028`, measured ~12% lower mean race power above `2,000 m` in non-acclimatized cyclists.)*

| Altitude $h$ | $P_{\text{ISA}}$ (hPa) | `ρ` at ISA $T$ | Retention (from `0 m`, Wehrlin) | Inter-individual Range (`4.6–7.5%`) | Retention (from `300 m`, spec) | Effective `CP` (from `247 W`) |
|---:|---:|---:|---:|---:|---:|---:|
| `0 m` | `1013.3` | `1.2077` | `100.0%` | `100.0%` | `100.0%` | `247 W` |
| `1000 m` | `898.7` | `1.0968` | `93.7%` | `92.5–95.4%` | `95.6%` | `236 W` |
| `1500 m` | `845.6` | `1.0442` | `90.5%` | `88.8–93.1%` | `92.4%` | `228 W` |
| `2000 m` | `795.0` | `0.9936` | `87.4%` | `85.0–90.8%` | `89.3%` | `221 W` |
| `2500 m` | `746.8` | `0.9447` | `84.3%` | `81.3–88.5%` | `86.1%` | `213 W` |
| `3000 m` | `701.1` | `0.8977` | `81.1%` | `77.5–86.2%` | `83.0%` | `205 W` |
| `4000 m` | `616.4` | `0.8090` | `74.8%` | `70.0–81.6%` | `76.7%` | `189 W` |

*Application rule:* Apply `f_alt(h)` to **CP / FTP** (aerobic power ceiling), **NOT to W′** (per Shearman et al. 2016), and expose `applyAltitudePhysiology: boolean` (default `true`) so users who already measured CP/FTP *at* altitude can disable double-counting. Raise `PHYSICS_BOUNDS.altitudeM.max` from `3000` to **`4500` m** to support high-altitude Colorado/Andes events (e.g., Mt. Evans / Trail Ridge / Colombia).

### 2.4 Heat / Thermal Drift Penalty *(Heuristic — Explicitly Label Uncertainty!)*

**Scientific distinction (well-validated vs heuristic):**
- **Well-validated:** Heat strain degrades cycling time-trial power in unacclimatized athletes, and heat acclimatization over 1–2 weeks substantially mitigates the loss (**Racinais et al. 2015**, `DOI: 10.1249/MSS.0000000000000428`; BJSM consensus `DOI: 10.1136/bjsports-2015-094915`). Large-scale endurance analyses confirm progressive slowing above neutral thermal bands: **Ely et al. (2007)** (`DOI: 10.1249/mss.0b013e31802d3aba`) and **Mantzios et al. (2022)** (`DOI: 10.1249/MSS.0000000000002769`, `0.3–0.4%` per `1°C` WBGT above `15°C` WBGT across 1,258 running/walking races).
- **Canonical v1.0 server model (`src/physics.ts`) — Steadman apparent-temperature / heat-index proxy:** Unlike running, cycling generates higher convective airflow on flats (`30–40 km/h`), lowering heat strain there relative to slow steep climbs (`10–14 km/h`). Because no single universal cycling-climb heat slope exists in the literature (solar irradiance, wind, clothing, and acclimatization drive wide inter-individual spread of `±3–6%`), the **v1.0 server** uses a transparent shade apparent-temperature proxy (for $T_C \ge 20^\circ\text{C}$, else $T_C$):
  $$\text{HI}_{\text{app}} = \max\!\big(T_C,\; T_C + 0.33\,e_{\text{hPa}} - 4.0\big)$$
  $$f_{\text{heat,v1}} = \max\!\Big(0.85,\; 1 - \max(0,\;\text{HI}_{\text{app}} - 24) \times 0.005\Big)$$
  i.e., penalty starting **`> 24°C`**, capped at **`-15%`** (floor `0.85`, no duration multiplier; e.g., at `32°C / 85% RH` → $\text{HI}_{\text{app}} = 41.32^\circ\text{C}$, $f_{\text{heat,v1}} = 0.9134$).
- **Alternative conservative literature envelope (used in Section 3.2 sensitivity table):** A shade-WBGT proxy with duration scaling:
  $$\text{WBGT}_{\text{proxy}} \approx 0.567\,T_C + 0.393\,e_{\text{hPa}} + 3.94$$
  $$f_{\text{heat,env}} = 1 - \min\!\Big(0.20,\;\max(0,\;\text{WBGT}_{\text{proxy}} - 18) \times 0.005 \times k_{\text{dur}}\Big)$$
  where $k_{\text{dur}} = 0.6$ (`< 45 min`), `1.0` (`45–120 min`), `1.2` (`≥ 120 min`). **Always** surface `applyHeatPenalty` (default `true`), note heat acclimatization mitigates a large share of this penalty, and note solar load is omitted.

### 2.5 W′ Balance (`Skiba 2012/2015`) & Hardcoded Flat/Descent Speeds Critique

- **Current Vivaldi `WPrimeBalance` (`pacingScience.ts:156-210`):** Uses exact exponential integration for sub-CP recovery intervals with Skiba et al. (2012) (`DOI: 10.1249/MSS.0b013e3182517a80`) time constant $\tau = 546\,e^{-0.01\,\text{DCP}} + 316\ \text{s}$. Note **Skiba et al. (2015)** (`DOI: 10.1007/s00421-014-3050-3`) showed intramuscular carnosine content relates to W′ recovery half-time ($r^2 = 0.55$), explaining wide inter-individual variation; `KYRIE_SCIENCE_CANON.md` §2 notes `τ` is conservative for elite cyclists (Bartram 2018). **Subtle modeling note:** `WPrimeBalance.update` applies the piecewise ODE update (zero recovery while $P \ge \text{CP}$), which avoids the `W′bal-int` artifact of simultaneous recovery during severe exercise — appropriate for block-level climb simulation, while remaining conservative relative to `W′bal-int` on micro-intervals.
- **Hardcoded flat/descent speeds (`pacingScience.ts:877, 882, 1029, 1033`):** `simulateRacePacing` and `computePerIntentClimbReserves` hardcode **flats = `35 km/h` (`75% CP`)** and **descents = `40 km/h` (`30% CP`)**, ignoring rider power, `CdA`, mass, wind, altitude, and drafting.
  - *Impact on W′ recovery:* For our baseline `247 W CP` rider (`185 W` flat power) on Benchmark C (`25 km, 1.0%`), physics gives `34.7 km/h` at **`247 W`** (and much slower at `185 W` or headwind!). Hardcoding `35 km/h` on flats overestimates speed on false-flats/headwinds and *underestimates* flat recovery duration (too little W′ recovery), while underestimating true drafting/descent speeds (`50–65 km/h`, where recovery time is *shorter* than at `40 km/h`!).
  - *Upgrade path (M3+):* Replace hardcoded `35 / 40 km/h` with `solveVelocityExact()` using segment grade, `draftFactor`, and `physics` (clamping technical descents to a safe cap such as `65–70 km/h` so steep ramps don't extrapolate to unrealistic straight-line speeds).

---

## 3. Computed Quantitative Sensitivity Analysis (Real Node Math)

### 3.1 Benchmark Definitions & Baseline Results

**Rider & Equipment Baseline:** `72 kg` rider, `FTP = 260 W`, **fixed benchmark `CP = 247 W`** *(independent test input; canonical `ftpToCp(260) = Math.round(260 / 0.95) = 274 W` — see §1.2)*, `W′ = 20 kJ`, `bike = 8.0 kg`, `gear = 1.5 kg`, `water = 1.2 kg` (total **`82.7 kg`**), `CdA = 0.32 m²` (`standard_road_hoods`), `Crr = 0.0035` (`standard_road_tarmac`), `η = 0.97`, `T = 18°C` (ambient *at* altitude), `RH = 50%`, `wind = 0 m/s`, `draft = 1.00`. Integration: `200 m` blocks with exact `sin`/`cos` grade and humid-air density varying linearly from `startElevM` to `startElevM + gainM`.

| ID | Benchmark | Length | Gain | Avg Grade | Altitude Span | Baseline Time (@247 W) | Avg Speed | Gravity % | Rolling % | Aero % |
|---|---|---:|---:|---:|---|---:|---:|---:|---:|---:|
| **A** | Stelvio-like Alpine col | `21.5 km` | `1,550 m` | `7.21%` | `1,200 → 2,750 m` | `1:34:44` (`5,684.3 s`) | `13.62 km/h` | **92.1%** | `4.5%` | `3.4%` |
| **B** | Barbotto-like Granfondo | `5.5 km` | `380 m` | `6.91%` | `140 → 520 m` | `23:33` (`1,413.3 s`) | `14.01 km/h` | **90.8%** | `4.6%` | `4.6%` |
| **C** | High-alt rolling false flat | `25.0 km` | `250 m` | `1.00%` | `2,000 → 2,250 m` | `43:11` (`2,591.1 s`) | `34.73 km/h` | `32.7%` | `11.4%` | **55.9%** |
| **D** | Steep wall | `2.0 km` | `260 m` | `13.00%` | `500 → 760 m` | `15:04` (`903.9 s`) | `7.97 km/h` | **96.6%** | `2.6%` | `0.8%` |

### 3.2 Full Sensitivity Sweep Table (Δtime vs Benchmark Baseline)

| Parameter & Value | A — Stelvio (`5,684 s`) | B — Barbotto (`1,413 s`) | C — Rolling 25k (`2,591 s`) | D — Wall 13% (`904 s`) |
|---|---:|---:|---:|---:|
| **Altitude — air density ONLY (`T=18°C` ambient)** | | | | |
| `0 m` | `+48.6 s (+0.9%)` | `+2.4 s (+0.2%)` | `+185.9 s (+7.2%)` | `+0.6 s (+0.1%)` |
| `1,000 m` | `+22.9 s (+0.4%)` | `−4.6 s (−0.3%)` | `+97.4 s (+3.8%)` | `−0.3 s (−0.0%)` |
| `2,000 m` | `−0.8 s (−0.0%)` | `−11.1 s (−0.8%)` | `+10.7 s (+0.4%)` | `−1.1 s (−0.1%)` |
| `2,750 m` | `−17.3 s (−0.3%)` | `−15.6 s (−1.1%)` | `−53.1 s (−2.1%)` | `−1.7 s (−0.2%)` |
| **Altitude — `ρ` + unacclimatized Wehrlin (`−6.3%/1000 m >300 m`)** | | | | |
| `0 m` (`100.0% CP`) | `+48.6 s (+0.9%)` | `+2.4 s (+0.2%)` | `+185.9 s (+7.2%)` | `+0.6 s (+0.1%)` |
| `1,000 m` (`95.6% CP`) | **`+267.8 s (+4.7%)`** | `+55.3 s (+3.9%)` | `+154.7 s (+6.0%)` | `+40.7 s (+4.5%)` |
| `2,000 m` (`89.3% CP`) | **`+639.1 s (+11.2%)`** | **`+145.6 s (+10.3%)`** | `+155.3 s (+6.0%)` | **`+105.8 s (+11.7%)`** |
| `2,750 m` (`84.6% CP`) | **`+959.8 s (+16.9%)`** | **`+223.8 s (+15.8%)`** | `+162.2 s (+6.3%)` | **`+161.1 s (+17.8%)`** |
| **Altitude — `ρ` + acclimatized (`−4.8%/1000 m >300 m` envelope; v1.0 server: `−4.0%`, floor `0.65`)** | | | | |
| `1,000 m` (`96.6% CP`) | `+207.4 s (+3.6%)` | `+40.5 s (+2.9%)` | `+140.6 s (+5.4%)` | `+30.6 s (+3.4%)` |
| `2,000 m` (`91.8% CP`) | `+472.9 s (+8.3%)` | `+104.9 s (+7.4%)` | `+118.3 s (+4.6%)` | `+78.0 s (+8.6%)` |
| `2,750 m` (`88.2% CP`) | `+695.5 s (+12.2%)` | `+159.0 s (+11.3%)` | `+105.0 s (+4.1%)` | `+117.2 s (+13.0%)` |
| **Ambient Temperature — `ρ` ONLY (`RH=50%`)** | | | | |
| `5°C` | `+9.0 s (+0.2%)` | `+2.9 s (+0.2%)` | `+33.5 s (+1.3%)` | `+0.4 s (+0.0%)` |
| `32°C` | `−9.5 s (−0.2%)` | `−3.0 s (−0.2%)` | `−36.2 s (−1.4%)` | `−0.4 s (−0.0%)` |
| **Temperature + Heat Penalty (WBGT envelope `>18°C`, cap `−20%`; v1.0 server: Steadman HI `>24°C`, cap `−15%`)** | | | | |
| `5°C, 50% RH` (WBGT `8.5`, `P×1.000`) | `+9.0 s (+0.2%)` | `+2.9 s (+0.2%)` | `+33.5 s (+1.3%)` | `+0.4 s (+0.0%)` |
| `32°C, 20% RH` (WBGT `25.8`, `P×0.961`) | `+208.5 s (+3.7%)` | `+50.1 s (+3.5%)` | `+17.5 s (+0.7%)` | `+35.9 s (+4.0%)` |
| `32°C, 50% RH` (WBGT `31.4`, `P×0.933`) | **`+374.1 s (+6.6%)`** | `+90.4 s (+6.4%)` | `+50.1 s (+1.9%)` | `+63.6 s (+7.0%)` |
| `32°C, 85% RH` (WBGT `37.9`, `P×0.900`) | **`+580.8 s (+10.2%)`** | **`+140.8 s (+10.0%)`** | `+90.5 s (+3.5%)` | **`+98.2 s (+10.9%)`** |
| **Humidity ONLY (`ρ` only, no heat penalty)** | | | | |
| `18°C, 20% vs 85% RH` | `+0.5 s` / `−0.6 s (0.0%)` | `+0.1 s` / `−0.2 s (0.0%)` | `+2.0 s` / `−2.4 s (±0.1%)` | `0.0 s (0.0%)` |
| `32°C, 20% vs 85% RH` | `−8.3 s` / `−10.9 s (−0.2%)` | `−2.7 s` / `−3.4 s (−0.2%)` | `−31.6 s` / `−41.7 s (−1.6%)` | `−0.3 s` / `−0.4 s (0.0%)` |
| **Wind (`+` headwind, `−` tailwind)** | | | | |
| `−5 m/s` (`−18 km/h` tailwind) | `−210.9 s (−3.7%)` | `−68.1 s (−4.8%)` | **`−583.8 s (−22.5%)`** | `−18.6 s (−2.1%)` |
| `+5 m/s` (`+18 km/h` headwind) | **`+753.8 s (+13.3%)`** | **`+232.2 s (+16.4%)`** | **`+873.4 s (+33.7%)`** | `+67.2 s (+7.4%)` |
| **Road Surface / `Crr`** | | | | |
| `smooth_race_tarmac` (`0.0030`, top ES) | `−34.0 s (−0.6%)` | `−8.5 s (−0.6%)` | `−19.9 s (−0.8%)` | `−3.3 s (−0.4%)` |
| `rough_tarmac_chipseal` (`0.0048`, IT/US rural) | `+88.5 s (+1.6%)` | `+22.2 s (+1.6%)` | `+52.8 s (+2.0%)` | `+8.6 s (+1.0%)` |
| `training_tires` (`0.0052`) | `+115.7 s (+2.0%)` | `+29.0 s (+2.1%)` | `+69.4 s (+2.7%)` | `+11.2 s (+1.2%)` |
| `cobbles_pave` (`0.0070`) | `+238.7 s (+4.2%)` | `+59.9 s (+4.2%)` | `+145.9 s (+5.6%)` | `+23.1 s (+2.6%)` |
| `fine_gravel` (`0.0080`) | **`+307.3 s (+5.4%)`** | `+77.1 s (+5.5%)` | **`+189.9 s (+7.3%)`** | `+29.8 s (+3.3%)` |
| `rough_gravel` (`0.0120`) | **`+582.6 s (+10.2%)`** | **`+146.4 s (+10.4%)`** | **`+375.8 s (+14.5%)`** | `+56.3 s (+6.2%)` |
| **Bike Profile (`CdA` + `bikeMassKg`)** | | | | |
| `tt_aero` (`0.22 m², 8.2 kg`) | `−45.6 s (−0.8%)` | `−15.9 s (−1.1%)` | **`−238.1 s (−9.2%)`** | `−0.1 s (−0.0%)` |
| `pro_aero_road` (`0.26 m², 6.8 kg`, Colnago-class) | `−109.9 s (−1.9%)` | `−29.4 s (−2.1%)` | **`−144.8 s (−5.6%)`** | `−14.2 s (−1.6%)` |
| `race_road_drops` (`0.30 m², 7.4 kg`) | `−48.8 s (−0.9%)` | `−12.7 s (−0.9%)` | `−47.6 s (−1.8%)` | `−6.9 s (−0.8%)` |
| `endurance_upright` (`0.38 m², 8.8 kg`) | `+83.1 s (+1.5%)` | `+22.7 s (+1.6%)` | `+126.4 s (+4.9%)` | `+9.9 s (+1.1%)` |
| `gravel_upright` (`0.42 m², 9.5 kg`) | `+147.7 s (+2.6%)` | `+40.0 s (+2.8%)` | **`+204.9 s (+7.9%)`** | `+18.2 s (+2.0%)` |
| **System Mass** | | | | |
| Water/spares `−1.5 kg` / `+1.5 kg` | `−93.0 s` / `+93.3 s (±1.6%)` | `−22.4 s` / `+22.5 s (±1.6%)` | `−9.8 s` / `+9.8 s (±0.4%)` | `−16.0 s` / `+16.0 s (±1.8%)` |
| Bike `−2.0 kg` / `+2.0 kg` | `−123.9 s` / `+124.5 s (±2.2%)` | `−29.8 s` / `+30.0 s (±2.1%)` | `−13.0 s` / `+13.1 s (±0.5%)` | `−21.3 s` / `+21.3 s (±2.4%)` |
| Rider `−5.0 kg` / `+5.0 kg` | **`−308.8 s` / `+312.1 s (±5.5%)`** | **`−74.2 s` / `+75.2 s (±5.3%)`** | `−32.3 s` / `+32.9 s (±1.3%)` | **`−53.3 s` / `+53.4 s (±5.9%)`** |
| **Drivetrain Efficiency `η`** | | | | |
| `0.98` (waxed race) | `−54.3 s (−1.0%)` | `−13.2 s (−0.9%)` | `−12.5 s (−0.5%)` | `−9.1 s (−1.0%)` |
| `0.955` (wet / worn / gravel) | `+83.6 s (+1.5%)` | `+20.3 s (+1.4%)` | `+19.2 s (+0.7%)` | `+14.0 s (+1.5%)` |
| **Drafting / Peloton (`aero` only)** | | | | |
| `0.75` (2-rider pair) | `−46.4 s (−0.8%)` | `−15.1 s (−1.1%)` | **`−186.8 s (−7.2%)`** | `−1.8 s (−0.2%)` |
| `0.65` (small group) | `−65.4 s (−1.1%)` | `−21.3 s (−1.5%)` | **`−272.6 s (−10.5%)`** | `−2.5 s (−0.3%)` |
| `0.55` (peloton) | `−84.6 s (−1.5%)` | `−27.6 s (−2.0%)` | **`−367.1 s (−14.2%)`** | `−3.3 s (−0.4%)` |

### 3.3 Equivalent ΔWatts at Baseline Speed (Benchmark A vs Benchmark C)

| Change vs Baseline | A — Stelvio (`13.62 km/h`, mid `1,975 m`) | C — Rolling 25 km (`34.73 km/h`, mid `2,125 m`) |
|---|---:|---:|
| `Crr 0.0035 → 0.0048` (rough chipseal) | `+4.1 W` | `+10.5 W` |
| `Crr 0.0035 → 0.0080` (fine gravel) | `+14.2 W` | **`+36.3 W`** |
| `Crr 0.0035 → 0.0120` (rough gravel) | `+26.8 W` | **`+68.6 W`** |
| `pro_aero_road` (`0.26 m², 6.8 kg`) | `−5.1 W` | **`−27.5 W`** |
| `tt_aero` (`0.22 m², 8.2 kg`) | `−2.1 W` | **`−42.9 W`** |
| `endurance_upright` (`0.38 m², 8.8 kg`) | `+3.9 W` | **`+26.9 W`** |
| `wind +5 m/s` (headwind) | **`+37.2 W`** | **`+180.2 W`** |
| `draft peloton 0.55` | `−3.8 W` | **`−62.1 W`** |
| `mass +1.5 kg` (water/spares) | `+4.3 W` | `+2.0 W` |
| `mass +5.0 kg` (rider) | **`+14.4 W`** | `+6.6 W` |
| `η 0.97 → 0.955` | `+3.9 W` | `+3.9 W` |

---

## 4. "Ask User vs Use Explicit Default" Decision Matrix

This table directly drives `skills/*/SKILL.md` interrogation logic (M2) and `sensitivityHints` in tool outputs (M3), keeping MCP tool descriptions strictly factual.

| Tier | Parameter | Max Δtime Observed (A–D) | Action Rule for AI Client / Skills | Default if Unspecified |
|---|---|---|---|---|
| **Tier 1 — ALWAYS ask if unknown** | Athlete `ftpWatts` / `cpWatts` | Dominant | Required input — never invent silently. | None (required) |
| **Tier 1 — ALWAYS ask if unknown** | Rider `weightKg` | `±5.9%` (`±312 s` / `±14.4 W` per `±5 kg`) | Required input — drives climbing power & sweat/caffeine dosing. | None (required) |
| **Tier 1 — ALWAYS ask if unknown** | Climb `startElevationM` / `altitudeM` | **`+17.8%`** (`+161.1 s` on steep wall D; **`+16.9%` / `+959.8 s`** on Stelvio A w/ hypoxia; `+7.2%` `ρ` on flat C) | Always confirm if race goes above `1,000 m` (Dolomites, Alps, Andes, Colorado). Clarify *acclimatized?* | `0 m` (warn if summit unknown) |
| **Tier 1 — ALWAYS ask if unknown** | Ambient `tempC` (at ride altitude!) | **`+10.9%`** (at `32°C / 85% RH` w/ heat penalty) | Ask season/expected temp *at altitude*, especially for summer races (`> 24°C`) and fueling plans. | `18°C` (explicitly reported) |
| **Tier 2 — Ask when context triggers** | `windMs` (+ `windYawDeg`) | **`+33.7%`** (`+873 s` / `+180 W` on flat; `+13.3%` on Stelvio) | Trigger: exposed coastal/valley course, windy day, TT, or flat approach. | `0 m/s` (calm) |
| **Tier 2 — Ask when context triggers** | `roadSurface` / `crr` | **`+14.5%`** (`rough_gravel` on flat; `+10.4%` on climbs; `+2.0%` chipseal) | Trigger: gravel, Strade Bianche, cobbles, weathered IT/US mountain roads vs smooth ES tarmac. | `standard_road_tarmac` (`0.0035`) |
| **Tier 2 — Ask when context triggers** | `bikeProfile` / `cdaM2` (+ `bikeMassKg`) | **`−9.2%` to `+7.9%`** on flat; `−2.1%` to `+2.8%` on climbs | Trigger: TT/aero race bike (e.g., Colnago-class pro aero), upright endurance/gravel bike, or flat course (`< 4%`). | `standard_road_hoods` (`0.32 m², 8.0 kg`) |
| **Tier 2 — Ask when context triggers** | `draftFactor` | **`−14.2%`** (`−367 s` / `−62 W` on flat; `−2.0%` on climbs) | Trigger: Granfondo peloton start, flat transfer, or team/group ride vs solo TT/hillclimb. | `1.00` (solo) |
| **Tier 2 — Ask when context triggers** | `humidityPct` | Drives WBGT (`32°C`: `+3.7%` dry → `+10.2%` humid) & sweat rate | Trigger: hot conditions (`tempC ≥ 24°C`) or tropical/coastal events. (`ρ`-only effect is `< 0.2%` on climbs.) | `50%` |
| **Tier 2 — Ask when context triggers** | `wPrimeJ` / `choToleranceGPerH` / `sweatRateLPerH` | High on punchy climbs / fueling safety | Trigger: short steep climbs (`< 10 min`) for `W′`; endurance `> 2 h` for gut tolerance & measured sweat rate. | Tiered `W′`, `60 g/h` CHO tol, estimated sweat |
| **Tier 3 — Safe explicit default** | `drivetrainEff` | `−1.0%` to `+1.5%` (`±3.9 W`) | Only override if rider mentions waxed chain (`0.98`) or wet/muddy/gravel ride (`0.955`). | `0.97` |
| **Tier 3 — Safe explicit default** | `gearMassKg` & `waterMassKg` | `±1.6%` (`±4.3 W` for `±1.5 kg`) | Only override for bikepacking/self-supported ultra loads or single-bottle TT. | `1.5 kg` gear + `1.2 kg` water |
| **Tier 3 — Safe explicit default** | `barometricPressureHpa` | `−1.4%` to `+4.1%` (flat aero only) | Only override for aero lab/TT analysis with known QNH weather data. | ISA hypsometric `P(h)` |

---

## 5. Fueling & Hydration Science Spec (`calculate_fueling_plan`)

Legacy `mcp/compiled-algorithms/nutritionCalculation.cjs` cannot safely serve a public MCP tool: it omits sweat rate, sodium, temperature/humidity/altitude, body mass, `1:0.8` dual-transporter ratios, `mg/kg` caffeine dosing, GI distress risk, and **hyponatremia (EAH) safety caps**. Below is the pure-TS specification for `apps/vivaldi-mcp/src/fueling.ts`.

### 5.1 Exogenous Carbohydrate Oxidation & Transport Ratio

- **Target range:** `0–120 g/h`, personalized by `durationMinutes`, `intensityFactor` (or `scenario`), and capped by user `choToleranceGPerH` (default `60 g/h` untrained, warn if requested target exceeds tolerance):
  - `< 45 min`: `0 g/h` (mouth rinse optional).
  - `45–75 min`: `30 g/h` (`IF`-insensitive baseline).
  - `75–150 min`: `45 + 15 × IF` (typically `55–65 g/h`, single or dual source).
  - `≥ 150 min`: `60 + 40 × max(0, IF − 0.5)` (`≥ 85 g/h` if `duration ≥ 180 min && IF ≥ 0.75`), clamped to `[30, min(120, choToleranceGPerH)]` — aligned with **Jeukendrup (2014)** (`DOI: 10.1007/s40279-014-0148-z`) and **Podlogar et al. (2022)** (`DOI: 10.1007/s00421-022-05019-w`, higher exogenous oxidation at `120 g/h` `1:0.8` vs `90 g/h` `1:2` in highly trained cyclists; no extra endogenous glycogen sparing — flag gut-training requirement explicitly!).
- **Glucose:Fructose Ratio Selection (canonical v1.0 server `src/fueling.ts`):**
  - `0 g/h` (`< 45 min`, easy recovery): **`"none"`** (mouth rinse optional).
  - `≤ 50 g/h`: **`"1:0"`** (glucose/maltodextrin alone suffices).
  - `51–80 g/h`: **`"2:1"`** maltodextrin:fructose (classic multiple-transportable blend, Jeukendrup 2014 — switching at `51 g/h` adds an early absorption/comfort margin below the ~`60 g/h` SGLT1 saturation point).
  - `> 80 g/h` (`81–120 g/h`): **`"1:0.8"`** maltodextrin:fructose — optimal exogenous oxidation efficiency and GI comfort (**O'Brien et al. 2013**, `DOI: 10.1249/MSS.0b013e31828e12d4`; **Rowlands et al. 2015**, `DOI: 10.1007/s40279-015-0381-0`; **Podlogar et al. 2022**).

### 5.2 Sweat Rate, Fluid Replacement Cap & EAH Guardrails

- **Sweat rate (`L/h`)**: Use explicit user `sweatRateLPerH` if provided (strongly recommended — field inter-individual spread is huge!). Otherwise estimate from body mass, ambient `tempC`, `humidityPct` (evaporative inefficiency penalty when `T ≥ 20°C`), and `IF`:
  $$\text{SR}_{\text{est}} = \operatorname{clamp}_{[0.3, 2.5]}\!\left(\Big(0.60 + 0.032(T_C - 18) + \mathbf{1}_{T_C \ge 20}\cdot 0.28\max(0, \tfrac{\text{RH}-40}{100})\Big)\cdot(0.6 + 0.6\,\text{IF})\cdot\frac{m_{\text{rider}}}{70}\right)$$
- **Fluid replacement (`mL/h`) & EAH Safety Cap:**
  - Replace **`~65–80%`** of estimated sweat loss (within the ACSM **Sawka et al. 2007** guidance avoiding `> 2%` body-mass loss without chasing 100% replacement, `DOI: 10.1249/mss.0b013e31802ca597`).
  - **Canonical v1.0 HARD CEILING against Exercise-Associated Hyponatremia (EAH):** Cap programmed fluid intake at **`min(950 ml/h, 85% of sweat rate)`** (strictly enforced even for light sweaters so intake never reaches 100% of sweat loss). Clinically, this sits squarely inside the conservative **`800 mL/h (< 20°C)` / `1,000 mL/h (≥ 20°C)`** practical ceiling while guaranteeing fractional replacement (`≤ 85%`) regardless of ambient temperature. **Always emit an explicit `safetyDisclaimer`** citing drinking-to-thirst / avoiding weight gain during exercise (**Hew-Butler et al. 2015**, Third International EAH Consensus, `DOI: 10.1097/JSM.0000000000000221`).

### 5.3 Sodium, Caffeine & GI Distress Risk Index

- **Sodium (`mg/h`):** Default sweat `[Na⁺]` = **`900 mg/L`** (~`39 mmol/L`), replacing `65%` of sweat Na⁺ loss (capped at `1.8 L/h` sweat basis for formula stability). **Transparency requirement:** **Baker (2017)** (`DOI: 10.1007/s40279-017-0691-5`) documents huge inter-individual variability (`~20–80 mmol/L`, i.e., **`~460–1,840 mg/L`** — roughly `400–1,800 mg/L`). Always echo the assumed `sweatSodiumMgPerL` and note that salty sweaters (white crust on bibs) may need lab/patch testing.
- **Caffeine (`mg/kg`):** Optional (`includeCaffeine`), guided by **Guest et al. (2021)** ISSN Position Stand (`DOI: 10.1186/s12970-020-00383-4`) and **EFSA NDA Panel (2015)** (`DOI: 10.2903/j.efsa.2015.4102`, healthy adults: single doses ≤ `200 mg` / `~3 mg/kg`, total daily ≤ **`400 mg/day`** / `~5.7 mg/kg`):
  - Moderate/default: **`2–3 mg/kg`** (`2.5 mg/kg` in v1.0 server), capped at `min(400 mg, 6 mg/kg)` total daily; `high` sensitivity uses `1.5 mg/kg`; **`"avoid"`** returns **`null` / `0 mg`** (no caffeine prescribed).
  - Timing: `~60 min` pre-start for short intense races, or **final 60–90 min** (late race) for `> 3 h` granfondos to avoid early rebound/GI upset. Warn on sleep disruption (`100 mg` late day).
- **GI Distress Risk Index (`0–100`, `low / moderate / high`):**
  $$\text{GI} = \operatorname{clamp}_{[0,100]}\!\Big(\text{round}\big(2.2\,\max(0, \text{CHO} - \text{Tol}) + 2.0\,\max(0, T_C - 22) + \mathbf{1}_{T_C > 22}\cdot 0.4\,\max(0, \text{RH} - 65) + 60\,\max(0, \text{IF} - 0.70) + 0.35\,\max(0, \text{CHO} - 60)\big)\Big)$$
  Bands: `0–29 = low`, `30–59 = moderate`, `60–100 = high`. Always return the contributing `drivers[]` (e.g., `excess_cho_over_tolerance`, `heat_stress`, `high_intensity_splanchnic_reduction`).

### 5.4 Worked Fueling Examples (`72 kg` rider, `FTP = 260 W`, computed in Node)

*Note: Illustrative M1 literature-spec envelope (`70%` replacement, `25 mL/h` rounding, `800/1,000 mL/h` guideline). Live v1.0 `src/fueling.ts` uses `65%/72%/80%` replacement capped at `min(950 ml/h, 85% sweat rate)` and `none` / `1:0` / `2:1` / `1:0.8` ratio tiers.*

| Scenario | CHO (`g/h`) | Ratio | Est. Sweat (`L/h`) | Fluid (`mL/h`, EAH-capped) | Sodium (`mg/h`) | GI Risk |
|---|---:|---|---:|---:|---:|---:|
| `3 h` Granfondo (`18°C, 50% RH, IF=0.75, tol=90`) | `85` | `1:0.8` | `0.65` | `450` | `375` | `12/100` (low) |
| `3 h` Hot Race (`30°C, 75% RH, IF=0.80, tol=90`) | `85` | `1:0.8` | `1.20` | `850` | `700` | `35/100` (mod) |
| `6 h` Dolomiti (`14°C, 55% RH, IF=0.70, tol=100`) | `68` | `2:1` | `0.50` | `350` | `300` | `3/100` (low) |
| `6 h` Trained Pro (`26°C, 60% RH, IF=0.78, tol=120`) | `85` | `1:0.8` | `1.00` | `700` | `575` | `22/100` (low) |

---

## 6. Canonical Physiology Spec (`calculate_cycling_physiology`)

### 6.1 Unification Rules Across Vivaldi Modules

| Metric | Canonical Rule for `apps/vivaldi-mcp/src/physiology.ts` | Divergence Eliminated |
|---|---|---|
| **Normalized Power (NP)** | Port `api/_lib/compute/np.ts` (`rollingWindowSeconds = 30`, returns `null` if `< 30` samples). | Eliminates partial leading window averaging in `formulas.ts:229-241`. |
| **TSS / hrTSS** | Port `api/_lib/compute/tss.ts` + `hrTss.ts`, always clamping at **`MAX_TSS = 700`** (`constants.ts:19`). | Eliminates unclamped TSS in `formulas.ts:212-224`. |
| **Zones & HRmax** | Coggan 7-zone power, Sweet Spot (`88–94% FTP`), Tanaka HRmax (`208 − 0.7×age`, Fox shown only for comparison), Karvonen HRR. | Single source matching `formulas.ts`. |
| **Climb VAM / W/kg** | Reuse unified `solveVelocityExact` + `humidAirDensity` + `exact sin/cos` grade (Section 2). | Eliminates duplicate `airDensityKgM3` & `speedMsFromPower` in `formulas.ts:459-556`. |
| **CP / W′ Modeling** | Default 2P hyperbolic (`estimateCpLeastSquares`, `t ≥ 120 s`, `CP > 0 && W′ > 0`, **power-space `R²` & SEE**); optional **Morton 3P** (`Morton 1996`, `DOI: 10.1080/00140139608964484`) & **OmPD** (`Puchowicz et al. 2020`, `DOI: 10.1080/02640414.2020.1735609`) from `shared/powerCurve/models.ts`. | Eliminates `thresholds.ts:39-87` work-time `R²` inflation and missing positivity guards. |
| **Collapsed-W′ Guard** | Flag `isWPrimeCollapsed(wpJ, weightKg)` (`< 150 J/kg`, fallback `< 12 kJ`) from `shared/powerCurve/models.ts:77-88`. | Prevents inflated CP from non-maximal short efforts. |

### 6.2 Verification of `substrate.ts:38-39` (`E_F = 9.75`, `E_C = 4.07 kcal/g`)

`client/lib/calculators/substrate.ts:37` contained the inline comment `// confirm against primary` for `E_F = 9.75` and `E_C = 4.07 kcal/g`.

- **Verified against Jeukendrup & Wallis (2005)** (`Int J Sports Med 26(Suppl 1):S28–S37`, `PMID: 15702454`, `DOI: 10.1055/s-2004-830512`):
  - Multiple peer-reviewed papers applying J&W (2005) directly report `9.75 kcal/g` for fat and `4.07 kcal/g` for carbohydrate (reflecting muscle **glycogen** stoichiometry, rather than free glucose `~3.74 kcal/g`), and J&W (2005)'s published energy expenditure equation is $\text{EE} = 0.550\,\dot{V}\text{CO}_2 + 4.471\,\dot{V}\text{O}_2$ (kcal/min).
  - **Independent stoichiometric cross-check (computed in Node):** From `substrate.ts:22-35`, $\det = 2.097588$, $A_F = 2.0071\ \text{L O}_2/\text{g}$, $A_C = 0.8109\ \text{L O}_2/\text{g}$:
    - Pure fat ($\text{RQ} = 0.70$): `0.550 × 0.70 + 4.471 = 4.856 kcal/L O₂` vs `9.75 / 2.0071 = 4.858 kcal/L O₂` (**`0.04%` agreement!**)
    - Pure CHO ($\text{RQ} = 1.00$): `0.550 × 1.00 + 4.471 = 5.021 kcal/L O₂` vs `4.07 / 0.8109 = 5.019 kcal/L O₂` (**`0.04%` agreement!**)
- **Verdict:** **VERIFIED & RESOLVED.** The stale `substrate.ts:37` `// confirm against primary` TODO caveat is resolved by this verification (`0.04%` agreement with Jeukendrup & Wallis 2005) and is removed from the v1.0 MCP port (`src/physiology.ts`), keeping only the note that `4.07 kcal/g` reflects glycogen oxidation (50–75% $\dot{V}\text{O}_{2\max}$ moderate-to-high exercise equation).

### 6.3 Power-Space vs Work-Time `R²` Warning (CP/W′ Fitting)

Fitting linear work-time $W(t) = W' + \text{CP} \cdot t$ artificially inflates $R^2$ toward `1.0` because $t$ multiplies both axes. Always report **power-space** $R^2$ and **SEE (W)** on $P(t) = \text{CP} + W'/t$:

| Effort Set & Estimator | Fitted `CP` | Fitted `W′` | Work-Time `R²` (deceptive!) | Power-Space `R²` (honest!) | `SEE` |
|---|---:|---:|---:|---:|---:|
| Clean (`3m@365, 7m@295, 15m@274`) — **work-time OLS** *(eval in P-space)* | `251.9 W` | `19,463 J` | `0.99983` | `0.9922` | `6.0 W` |
| Clean (`3m@365, 7m@295, 15m@274`) — **M3 power-space OLS** (`src/physiology.ts`) | `249 W` | `20,778 J` | — | **`0.997`** | **`3.96 W`** |
| Noisy (`3m@345, 6m@325, 12m@278, 20m@266`) — **work-time OLS** *(eval in P-space)* | `248.4 W` | `21,852 J` | **`0.99857`** | **`0.7952`** | **`20.8 W`** |
| Noisy (`3m@345, 6m@325, 12m@278, 20m@266`) — **M3 power-space OLS** (`src/physiology.ts`) | `259 W` | `16,751 J` | — | **`0.883`** | **`15.74 W`** |

*(On noisy field data, work-time `R²` lies by **`+0.203`** vs the same work-time fit evaluated in power space — masking a `20.8 W` residual error! Fitting directly in power space as in M3 `src/physiology.ts` minimizes power residuals directly, yielding `SEE = 15.74 W` and `R² = 0.883`.)*

---

## 7. Verified Peer-Reviewed References

Every citation below was verified via live literature search during this audit (no unverified or fabricated DOIs):

1. **Alduchov, O. A., & Eskridge, R. E. (1996).** Improved Magnus's form approximation of saturation vapor pressure. *J. Appl. Meteor.*, 35, 601–609. `DOI: 10.1175/1520-0450(1996)035<0601:IMFAOS>2.0.CO;2`
2. **Baker, L. B. (2017).** Sweating rate and sweat sodium concentration in athletes: A review of methodology and intra/interindividual variability. *Sports Med.*, 47(Suppl 1), 111–128. `DOI: 10.1007/s40279-017-0691-5` · `PMID: 28332116`
3. **Bassett, D. R. Jr., Kyle, C. R., Passfield, L., Broker, J. P., & Burke, E. R. (1999).** Comparing cycling world hour records, 1967–1996: modeling with empirical data. *Med. Sci. Sports Exerc.*, 31(11), 1665–1676. `DOI: 10.1097/00005768-199911000-00025` · `PMID: 10589872`
4. **EFSA NDA Panel (2015).** Scientific Opinion on the safety of caffeine. *EFSA Journal*, 13(5), 4102. `DOI: 10.2903/j.efsa.2015.4102`
5. **Ely, M. R., Cheuvront, S. N., Roberts, W. O., & Montain, S. J. (2007).** Impact of weather on marathon-running performance. *Med. Sci. Sports Exerc.*, 39(3), 487–493. `DOI: 10.1249/mss.0b013e31802d3aba` · `PMID: 17473775`
6. **Garvican-Lewis, L. A., et al. (2015).** Impact of altitude on power output during cycling stage racing. *PLoS ONE*, e0143028. `DOI: 10.1371/journal.pone.0143028` · `PMCID: PMC4668098` · `PMID: 26629912`
7. **Guest, N. S., et al. (2021).** International society of sports nutrition position stand: caffeine and exercise performance. *J. Int. Soc. Sports Nutr.*, 18, 1. `DOI: 10.1186/s12970-020-00383-4` · `PMID: 33388079`
8. **Hew-Butler, T., et al. (2015).** Statement of the Third International Exercise-Associated Hyponatremia Consensus Development Conference, Carlsbad, California, 2015. *Clin. J. Sport Med.*, 25(4), 303–320. `DOI: 10.1097/JSM.0000000000000221` · `PMID: 26102445`
9. **Jeukendrup, A. E., & Wallis, G. A. (2005).** Measurement of substrate oxidation during exercise by means of gas exchange measurements. *Int. J. Sports Med.*, 26(Suppl 1), S28–S37. `DOI: 10.1055/s-2004-830512` · `PMID: 15702454`
10. **Jeukendrup, A. E. (2014).** A step towards personalized sports nutrition: carbohydrate intake during exercise. *Sports Med.*, 44(Suppl 1), S25–S33. `DOI: 10.1007/s40279-014-0148-z` · `PMID: 24791914`
11. **Mantzios, K., et al. (2022).** Effects of weather parameters on endurance running performance: Discipline-specific analysis of 1258 races. *Med. Sci. Sports Exerc.*, 54(1), 153–161. `DOI: 10.1249/MSS.0000000000002769` · `PMCID: PMC8677617`
12. **Morton, R. H. (1996).** A 3-parameter critical power model. *Ergonomics*, 39(4), 611–619. `DOI: 10.1080/00140139608964484` · `PMID: 8854981`
13. **O'Brien, W. J., Stannard, S. R., Clarke, J. A., & Rowlands, D. S. (2013).** Fructose-maltodextrin ratio governs exogenous and other CHO oxidation and performance. *Med. Sci. Sports Exerc.*, 45(9), 1814–1824. `DOI: 10.1249/MSS.0b013e31828e12d4` · `PMID: 23949097`
14. **Podlogar, T., Bokal, Š., Cirnski, S., & Wallis, G. A. (2022).** Increased exogenous but unaltered endogenous carbohydrate oxidation with combined fructose-maltodextrin ingested at 120 g·h⁻¹ versus 90 g·h⁻¹ at different ratios. *Eur. J. Appl. Physiol.*, 122(11), 2393–2401. `DOI: 10.1007/s00421-022-05019-w` · `PMCID: PMC9560939`
15. **Puchowicz, M. J., Baker, J., & Clarke, D. C. (2020).** Development and field validation of an omni-domain power-duration model. *J. Sports Sci.* `DOI: 10.1080/02640414.2020.1735609` · `PMID: 32131692`
16. **Racinais, S., Alonso, J. M., Coutts, A. J., et al. (2015).** Consensus recommendations on training and competing in the heat. *Br. J. Sports Med.*, 49(18), 1164–1173. `DOI: 10.1136/bjsports-2015-094915` · `PMCID: PMC4602249`
17. **Racinais, S., Périard, J. D., Karlsen, A., & Nybo, L. (2015).** Effect of heat and heat acclimatization on cycling time trial performance and pacing. *Med. Sci. Sports Exerc.*, 47(3), 601–606. `DOI: 10.1249/MSS.0000000000000428` · `PMID: 24977692`
18. **Rowlands, D. S., Houltham, S., et al. (2015).** Fructose-glucose composite carbohydrates and endurance performance: Critical review and future perspectives. *Sports Med.*, 45(11), 1561–1576. `DOI: 10.1007/s40279-015-0381-0` · `PMID: 26373645`
19. **Sawka, M. N., Burke, L. M., Eichner, E. R., Maughan, R. J., Montain, S. J., & Stachenfeld, N. S. (2007).** ACSM Position Stand: Exercise and fluid replacement. *Med. Sci. Sports Exerc.*, 39(2), 377–390. `DOI: 10.1249/mss.0b013e31802ca597` · `PMID: 17277604`
20. **Shearman, S., Dwyer, D., Skiba, P., & Townsend, N. (2016).** Modeling intermittent cycling performance in hypoxia using the critical power concept. *Med. Sci. Sports Exerc.* `PMID: 26460632`
21. **Skiba, P. F., Chidnok, W., Vanhatalo, A., & Jones, A. M. (2012).** Modeling the expenditure and reconstitution of work capacity above critical power. *Med. Sci. Sports Exerc.*, 44(8), 1526–1532. `DOI: 10.1249/MSS.0b013e3182517a80` · `PMID: 22382171`
22. **Skiba, P. F., Fulford, J., Clarke, D. C., Vanhatalo, A., & Jones, A. M. (2015).** Intramuscular determinants of the ability to recover work capacity above critical power. *Eur. J. Appl. Physiol.* `DOI: 10.1007/s00421-014-3050-3` · `PMID: 25425258`
23. **Wehrlin, J. P., & Hallén, J. (2006).** Linear decrease in VO₂max and performance with increasing altitude in endurance athletes. *Eur. J. Appl. Physiol.*, 96, 404–412. `DOI: 10.1007/s00421-005-0081-9` · `PMID: 16311764`

---

## 8. Refinement Pass Log (v2 Engine Verification — Dec 2026)

Four final mathematical and cross-tool refinements were implemented and locked with automated tests:

1. **Physics-solved inter-climb valley & descent recovery (`src/physics.ts`):** Replaced the fixed `35 km/h` inter-climb gap and Pass 1 sea-level `athlete.cp` recovery with `computeInterClimbTransition`, using `solveVelocityFromPower` (`0.70 × effectiveCp`, clamped `12–58 km/h`) on flat/rolling valleys and `0.25 × effectiveCp` (`42–62 km/h`) on net descents `< -2%`, consistently across Pass 1, Pass 2, and Pass 3.
2. **Route-coupled GPX fueling intensity (`src/gpxParser.ts`):** `analyzeRouteGpx` now derives `modeledIf = clamp((totalWorkKj * 1000 / totalTimeSec) * 1.05 / ftpWatts, 0.50, 1.05)` from actual route physics work instead of relying solely on a static scenario default.
3. **Explicit Rønnestad 30/15s micro-interval blocks (`src/trainingPlan.ts`):** `vo2_ronnestad_65` now models 3 standard sets of `13 × (30s @ 118–122% / 15s @ 48%)` with `4 min` Z1 inter-set recoveries (`65.0 min` total, `19.5 min` hard work), producing exact Coggan NP⁴, TSS, and zone-time splits.
4. **Phase-calibrated `hours`-mode weekly TSS (`src/trainingPlan.ts`):** Multi-phase plans (e.g., `8w granfondo_prep`) now calibrate `weekTargetTss` from each week's effective phase TSS/h (`base: 48`, `recovery: 43`, `easy: 42`, `threshold: 60`, `vo2max: 62`) rather than one flat macrocycle average.
5. **Phase D hours-envelope rest-day guard (`src/trainingPlan.ts`):** Caught by the 160-trial PRNG property test (`SIM-7`), low-CTL athletes requesting 7 training days/week could overshoot `1.25×` the CTL-scaled weekly minutes envelope (`390 min` vs `381 min`). Surplus fill days now convert to `rest_day` when `assignedMin + 30 > Math.round(weekTargetMinutes * 1.18)`.

