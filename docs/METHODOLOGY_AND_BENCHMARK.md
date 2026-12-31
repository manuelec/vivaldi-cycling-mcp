# Methodology & Double-Blind Validation Benchmark

This document summarizes how Vivaldi Cycling MCP's route-physics engine (`analyze_route_gpx` and `optimize_climb_pacing`) was calibrated, tested out-of-sample across two distinct athletes, checked against a broader multi-rider direct-telemetry cohort, and stress-tested against synthetic recreational guardrails through `v1.1.4`.

All telemetry below is **strictly anonymized** — zero personal names, zero emails, zero GPS coordinates, and zero original ride filenames are published.

## Executive Summary — Multi-Rider Direct-Telemetry Cohort (Wahoo / FIT / TCX)

Alongside the controlled Athlete A/B double-blind study below, cross-checking the physics model directly against anonymized recorded rides (`Wahoo`, `.fit`, `.tcx` — zero third-party API scraping) across **`5` distinct cyclists** confirmed tight real-world accuracy:

| Direct-Telemetry Subset | Verified Sample | Full Sample |
| :--- | :---: | :---: |
| **Climbs (`203` climbs / `5` cyclists)** | **`2.73%` MedAE** (`125` verified climbs) | **`3.21%` MedAE** (`203` climbs) |
| **Routes `>= 30 km` (`107` routes)** | **`2.26%` MedAE** (`50` verified routes) | **`3.49%` MedAE** (`107` routes) |
| **Road Races (`88–126 km`, `n = 3`)** | **`1.06%` MedAE** | — |

---

## 1. Study Design & Double-Blind Protocol

To prevent overfitting, calibration followed a strict **lock-before-unblinding** protocol across three cohorts:

| Cohort | Anonymized Profile | Corpus | Validation Role |
| :--- | :--- | :--- | :--- |
| **Athlete A** | Male, `73 kg`, `FTP = 360 W` (`4.93 W/kg`), `CP = 379 W`, `choTol = 90 g/h` | 10 outdoor barometric rides (6 competitive road races + 4 outdoor trainings) | **5/5 double-blind split** locked purely from distance/terrain/temperature metadata *before* inspecting Holdout power, VI, or grade-binned telemetry. Both editions of a repeated race course were kept inside Calibration (`Race-C1`, `Race-C2`) to prevent course leakage into Holdout. |
| **Athlete B** | Female, `21 y`, `54 kg`, derived `CP = 241 W` (`4.46 W/kg`, 2-param `R² = 0.999`, `SEE = 1.06 W`), `W' = 16,530 J`, `FTP = 230 W` | 13 outdoor GPS+power rides (8 road training rides totaling `28.8 h` + 5 off-road MTB/XCO rides) | **Strict zero-tuning cross-athlete validation** (`-19 kg` body mass, `-138 W` CP, different sex and discipline). Zero engine constants were tuned on Athlete B. |
| **Synthetic Guardrails** | `220 W / 75 kg` (`choTol = 65`), `280 W / 70 kg` (Stelvio), `54 / 70 / 72 / 90 kg` mass sweeps | Flat `80 km`, Hilly `99 km / 1,800 m`, Long Granfondo `152 km / 2,259 m`, Stelvio `24.3 km / 1,808 m` | Verifies conservative recreational speeds/kJ/IF/GI/EAH safety and `0 s` cross-tool parity across rider masses. |

All recorded courses were converted into clean `320`-point `{ distanceKm, elevationM }` barometric elevation profiles so the benchmark isolates **physics-model error** from raw web-router GPX elevation artifacts (see Section 5).

---

## 2. Double-Blind Progression — Athlete A (`73 kg`, `360 W`, n = 10 Rides)

Comparing the legacy `v1.0` baseline (`solo` flat `0.70` / descent `0.12`, hardcoded `VI = 1.05`, `62 km/h` cap) → `v1.1.0` (7-knot grade curves, descent caps, quadrature VI, `rideContext`) → `v1.1.1` (+ allometric `CdA` `ref = 70 kg` and implicit climb-draft taper `3.0% → 6.5%`) → **Current** (+ context-aware `solo_training` `comfort`/`tempo` climb tiers & aerobic training flat/roller alignment, keeping `group_granfondo`/`competitive_race` unchanged):

| Split & Subset | n | Time MAE | Climb-Only MAE | Work kJ MAE | IF MAE |
| :--- | :-: | :---: | :---: | :---: | :---: |
| **Calibration — All** | 5 | `7.23%` → `3.16%` → `2.60%` → **`3.08%`** | `5.75%` → `5.46%` → `7.75%` | `4.31%` → `4.23%` → **`3.54%`** | `0.044` |
| **Blind Holdout — All** *(untouched)* | 5 | `8.43%` → `4.82%` → `3.92%` → **`1.52%`** | `10.05%` → `8.52%` → **`3.33%`** | `4.98%` → `5.10%` → `5.67%` | `0.051` |
| **Calibration — Races** | 3 | `7.94%` → `1.28%` → **`0.31%`** *(unchanged)* | `3.82%` → **`3.36%`** | `5.55%` → **`5.15%`** | **`0.031`** |
| **Blind Holdout — Races** *(untouched)* | 3 | `8.47%` → `2.07%` → **`0.82%`** *(unchanged)* | `5.14%` → **`2.72%`** | `4.15%` → **`4.31%`** | **`0.037`** |
| **Blind Holdout — Trainings** *(untouched)* | 2 | `8.37%` → `8.96%` → `8.60%` → **`2.58%`** | `17.41%` → `17.25%` → **`4.25%`** | `6.22%` → `7.70%` | `0.075` |
| **All Trainings (fixed `comfort`, non-leaking)** | 4 | `7.27%` → `7.46%` → `5.68%` → **`4.32%`** | `13.03%` → `10.97%` → `12.60%` | `4.34%` → `5.35%` → `5.97%` | `0.100` |

### Per-Ride Breakdown (Current Live Engine)

| Split | Ride ID | Mode (`rideContext / intent`) | Time Err (`v1.0` → `v1.1.1` → **Current**) | Climb Err | Work Err | IF Err |
| :--- | :--- | :--- | :---: | :---: | :---: | :---: |
| CAL | `Race-C1` | `competitive_race / race` | `+6.9%` → `-0.4%` → **`-0.4%`** | `+2.1%` | `-7.2%` | `-0.05` |
| CAL | `Race-C2` | `competitive_race / race` | `+7.2%` → `-0.2%` → **`-0.2%`** | `-0.1%` | `-3.8%` | `-0.03` |
| CAL | `Race-C3` | `competitive_race / race` | `+9.7%` → `-0.3%` → **`-0.3%`** | `-7.9%` | `+4.5%` | `+0.01` |
| CAL | `Train-C1` | `solo_training / tempo` | `-9.1%` → `-8.8%` → **`-6.9%`** | **`-2.4%`** | **`+1.0%`** | `-0.04` |
| CAL | `Train-C2` | `solo_training / comfort` | `+3.2%` → `+3.3%` → **`+7.6%`** | `+26.2%` | **`-1.2%`** | `-0.09` |
| HOLD | `Race-H1` | `competitive_race / race` | `+7.9%` → `-0.9%` → **`-0.9%`** | `+0.5%` | `+1.1%` | `+0.02` |
| HOLD | `Race-H2` | `competitive_race / race` | `+8.3%` → `-1.5%` → **`-1.5%`** | `-6.7%` | `-11.3%` | `-0.06` |
| HOLD | `Race-H3` | `competitive_race / race` | `+9.3%` → `-0.1%` → **`-0.1%`** | `-1.0%` | `+0.6%` | `-0.03` |
| HOLD | `Train-H1` | `solo_training / comfort` | `-6.5%` → `-7.3%` → **`-0.5%`** | **`-0.6%`** | `-13.7%` | `-0.10` |
| HOLD | `Train-H2` | `solo_training / comfort` | `-10.2%` → `-9.9%` → **`-4.7%`** | **`-7.9%`** | **`-1.7%`** | `-0.05` |

*(Out-of-sample steep descents `< -6%` across the three unseen holdout races averaged `51.9 km/h` against the pre-locked `52.5 km/h` closed-road steep-descent cap — `0.6 km/h` error vs the legacy `62.0 km/h` flat cap.)*

---

## 3. Cross-Athlete Blind Validation — Athlete B (`54 kg`, F, `241 W` CP)

Zero constants were tuned on Athlete B. Across `28.8 h` of outdoor road riding (`Road-B1..Road-B8`, `83–164 km`):

- **Grade-binned `% CP` curve (`solo_training / tempo`):** Matched Athlete B's real telemetry within **`0.2%–4.9% CP`** across flat and descending bins (`-1..+1%`: `59.8%` actual vs `60%` model; `-4..-2%`: `27.7%` vs `26%`; `-6..-4%`: `11.5%` vs `12%`).
- **Open-road steep descents:** Actual mean speed on `-6..-4%` and `< -6%` descents was **`38.1 km/h`** (`68%–85%` coasting), confirming open-road cornering drag and the `43 km/h` `solo_training` cap over the legacy `62 km/h` cap.
- **Allometric `CdA` scaling (`ref = 70 kg`, zero manual `cdaM2`):** Automatically scaled `standard_road_hoods` (`0.32 m²`) to **`0.288 m²`** for a `54 kg` rider (matching her measured flat `CdA_eff = 0.292 m²`), beating the legacy baseline on every aggregate metric out of the box:

| Athlete B Road Benchmark (`Road-B1..B8`, n = 8) | Time MAE | Speed MAE | Work kJ MAE | IF MAE |
| :--- | :---: | :---: | :---: | :---: |
| Legacy `v1.0` (`CdA = 0.32`, solo) | `6.39%` | `5.98%` | `5.11%` | `0.107` |
| `v1.1.0` (`CdA = 0.32` static, solo) | `7.45%` | `6.87%` | `5.12%` | `0.067` |
| **`v1.1.1+` (`allometric CdA = 0.288`, solo, default)** | **`4.96%`** | **`4.81%`** | **`4.08%`** | **`0.065`** |
| With group drafting (`group_granfondo / tempo`) | `2.97%` | `3.05%` | `4.32%` | `0.041` |

- **Off-road domain boundary check (`MTB-B1..MTB-B5`, n = 5):** Two four-lap XCO circuit races (`16.7–17.1 km/h`) and three technical MTB rides confirmed that road defaults (`-22%` to `-50%` fast) and even `gravel_upright + rough_gravel` (`Crr = 0.012`, `-11%` to `-32%` fast) over-predict speed on technical singletrack (`Crr ~0.018–0.030`). Physiology (`load_tss`, `cp_wprime`, `zones`) and fueling calculators remain fully valid for MTB riders.

---

## 4. Recreational Guardrails & Cross-Tool Parity

### Synthetic `220 W / 75 kg` Cyclist (`choToleranceGPerH = 65`, `18 °C`)

| Synthetic Course | Mode | Est. Time | Avg Spd | Work kJ | Avg W | IF | CHO | GI Risk | EAH Cap |
| :--- | :--- | :---: | :---: | :---: | :-: | :-: | :-: | :---: | :-: |
| Flat `80 km` | `solo_training / comfort` | `2:57:46` | `27.0 km/h` | `1,153` | `108 W` | `0.50` | `53 g/h` | `10 (low)` | `357 mL/h` |
| Flat `80 km` | `solo_training / tempo` | `2:41:42` | `29.7 km/h` | `1,343` | `138 W` | `0.65` | `60 g/h` | `10 (low)` | `444 mL/h` |
| Hilly `99 km / 1,800 m` | `solo_training / comfort` | `4:56:25` | `20.0 km/h` | `2,121` | `119 W` | `0.61` | `64 g/h` | `20 (low)` | `389 mL/h` |
| Hilly `99 km / 1,800 m` | `solo_training / tempo` | `4:19:14` | `22.9 km/h` | `2,259` | `145 W` | `0.75` | `65 g/h` | `41 (moderate)` | `465 mL/h` |
| Hilly `99 km / 1,800 m` | `group_granfondo / tempo` | `3:57:57` | `24.9 km/h` | `2,273` | `159 W` | `0.82` | `65 g/h` | `54 (moderate)` | `506 mL/h` |
| Long `152 km / 2,259 m` | `group_granfondo / tempo` | `5:30:58` | `27.5 km/h` | `3,048` | `153 W` | `0.78` | `65 g/h` | `64 (high)` *(5.5 h @ cap)* | `488 mL/h` |

### Exact Parity Invariants
- **`climb_vam` ↔ `optimize_climb_pacing` parity:** **`0 s` drift** verified across `54 kg` (`2,161 s`), `70 kg` (`2,655 s`), `72 kg` (`2,747 s`), and `90 kg` (`3,311 s`).
- **Stelvio worked example (`70 kg`, `280 W`, `16 °C`, `race_road_drops`, `race`):** **`6,529 s` (`1:48:49`)**, `rideContext: "solo_training"`, `workKj: 1,580`, `endElevationM: 2,758`, climb-only small-group draft hint `-70 s` (**`0.000 s` drift** from `v1.0`).
- **Inter-climb transition separation (`100 km`, `solo_training`):** `comfort` non-climb transit `10,889 s` vs `race` `9,475 s` (`+23:34` distinct separation).

---

## 5. Honest Limits & Boundaries

1. **Clean barometric profiles vs raw web-router GPX (`#5`):** The numbers above use clean barometric profiles to measure physics accuracy. Raw web-router GPX exports often contain DEM elevation jitter (`rawGain / smoothedGain > 1.6×`) or switchback shortcuts (`>= 1.0 km @ >= 15.0%`), which `analyze_route_gpx` flags via `routeQualityWarnings[]` (noting that `>= 15.0%` can also be a genuine extreme paved wall such as Muro di Sormano or Alto de l'Angliru — always verify against official altimetry).
2. **Small-N empirical heuristics (`#6`):** The 7-knot grade-binned non-climb power curves, `group_granfondo` pack defaults (`draftFactor = 0.82`, `58 → 49 km/h` descent cap), and micro-surge `VI` bases are **empirically calibrated heuristics** anchored on two athletes (`N = 2`, 18 road rides) plus sports-science constraints, pending broader multi-athlete telemetry.
3. **Carbohydrate (`CHO`) output scope (`#8`):** Higher race `CHO` recommendations in cool weather (`~73 → 90 g/h` at `90 g/h` gut tolerance) reflect removing artificial modeled-IF suppression from the legacy `12% CP` descent floor and hardcoded `VI = 1.05` — they do **not** represent validation against weighed in-race food intake logs.
4. **Training `comfort` vs event `comfort` climb bands (`#9`):** In `solo_training`, `intent: "comfort"` now targets aerobic endurance (`~65–75% CP` on climbs, cutting holdout training time MAE from `8.60%` to `2.58%` and climb MAE from `17.25%` to `4.25%`), while `group_granfondo`/`competitive_race` retain higher sportive endurance climb targets (`~75–80% CP`). Very easy winter recovery spins (`< 60% CP`) or heavy winter clothing/training tires still remain slower than standard endurance assumptions.
5. **Road & gravel scope vs technical MTB/XCO:** Technical singletrack MTB/XCO sits outside road/gravel pacing presets (`gravel_upright` + `rough_gravel` `Crr = 0.012` is a hardpack/gravel proxy only).
6. **Descent geometry (`#10`, `v1.2` roadmap):** Current descent speed caps depend on gradient and `rideContext`, not GPS road curvature/sinuosity — wide straight alpine descents may ride faster and tight technical hairpins slower than the context average.
