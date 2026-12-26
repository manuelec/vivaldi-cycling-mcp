---
name: cycling-race-pacing
description: >-
  Guides cyclists through physics-based climb and GPX route pacing using
  optimize_climb_pacing and analyze_route_gpx. Use when a user asks how to pace
  a climb, mountain pass, granfondo, sportive, road race, or GPX route, or asks
  about target watts, W-prime reserve, aero equipment, altitude, wind, or road
  surface trade-offs.
license: Apache-2.0
metadata:
  author: Vivaldi Cycling
  version: "1.0.0"
---

# Cycling Race & Climb Pacing

Follow this workflow to produce realistic, transparent pacing plans with `optimize_climb_pacing`, `analyze_route_gpx`, and optional chaining into `calculate_fueling_plan`.

## 1. Decide When to Ask vs Use Explicit Defaults

Standard defaults are reasonable for a quick sanity check, but they can shift climb times by several minutes on long or high-altitude rides. **Ask at most 1 short batch of clarifying questions** when the user wants a race-day plan (not just a quick estimate) and the missing factor materially changes the result:

| Factor | Default Used | Ask the User When... | Practical Presets to Offer |
| --- | --- | --- | --- |
| **Altitude & ambient temperature at altitude** | `0 m` (if unspecified), `18 °C` | Mountain pass (`≥ 1,000 m`), hot summer race (`≥ 26 °C`), or cold winter ride (`≤ 8 °C`). Always clarify temperature **at ride altitude**, not valley/sea level! | High alpine summer (`2,000 m`, `10–15 °C`), sea-level winter (`0 m`, `5 °C`), hot lowland (`200 m`, `32 °C`) |
| **Wind speed & direction** | `0 m/s` | Open valley, coastal, or exposed pass rides where headwind/tailwind changes speed noticeably. | Calm (`0`), light (`2–3 m/s`), strong (`6+ m/s`, positive = headwind) |
| **Road surface & region** | `standard_road_tarmac` (`0.0035`) | Long endurance events (`120–200+ km`), chipped rural roads, cobbles, or gravel. Smooth Spanish highways roll faster than weathered Italian/Alpine or US chipseal roads. | `smooth_race_tarmac` (`0.0030`), `standard_road_tarmac` (`0.0035`), `rough_tarmac_chipseal` (`0.0048`), `cobbles_pave` (`0.0070`), `fine_gravel` (`0.0080`), `rough_gravel` (`0.0120`) |
| **Bike type & riding position (`CdA` / bike mass)** | `standard_road_hoods` (`0.32 m²`, `8.0 kg`) | Fast/rolling courses, TT bikes, aero race setups (e.g., pro aero frame + skinsuit), or upright endurance/gravel bikes. | `tt_aero` (`0.22`), `pro_aero_road` (`0.26`, `6.8 kg`), `race_road_drops` (`0.30`, `7.4 kg`), `standard_road_hoods` (`0.32`, `8.0 kg`), `endurance_upright` (`0.38`, `8.8 kg`), `gravel_upright` (`0.42`, `9.5 kg`) |
| **Water, kit & drivetrain** | `1.5 kg` gear, `1.2 kg` water, `0.97` drivetrain | Heavy saddlebag/winter kit, 2 large bottles + hydration pack, or wet/gravel drivetrain (`0.955`) vs waxed race chain (`0.98`). | Waxed (`0.98`), clean road (`0.97`), wet/gravel (`0.955`) |
| **Drafting / peloton** | `1.00` (solo) | Rolling/flat segments in a granfondo or group ride. Drafting reduces **aerodynamic drag only**, not gravity or rolling resistance. | Solo (`1.00`), 2-rider (`0.75`), small group (`0.65`), peloton (`0.55`) |
| **Rider physiology (`CP` / `W′`)** | Derived from `ftpWatts` | Athlete knows tested Critical Power (`cpWatts`) and anaerobic work capacity (`wPrimeJ`) or wants an all-out climb effort. | Ask or compute first via `calculate_cycling_physiology` (`mode: "cp_wprime"`) |

If the user already said "just estimate" or wants a fast answer, **run the tool immediately with defaults** and then highlight the top 1–2 assumptions from `defaultsApplied` and `sensitivityHints` that would move their time the most.

## 2. Choose the Right Tool

- **No GPX file** (single climb or sequence of climbs with distance, gain, and start elevation): call **`optimize_climb_pacing`**.
- **GPX XML provided in chat** (up to 2 MB UTF-8): call **`analyze_route_gpx`**. Note that GPX data is analyzed in memory and never stored. Use `climbPreset: "more_climbs"` (default, min 0.3 km, matching full granfondo profiles) or `"major_climbs"` (min 2.2 km) for key mountain passes only.
- **Large GPX file (`> 30 KB`) when you have a local code/file tool**: extract 300–1,500 `{ distanceKm, elevationM }` points from the file and pass `elevationProfile` to **`analyze_route_gpx`** instead of pasting raw XML into tool arguments. This avoids LLM output-token limits while running the exact same smoothing, climb detection, W′ pacing, and segment-physics duration model.
- **Need zones, bidirectional climb time ↔ watts (`climb_vam`), CP/W′ fit, or altitude adjustment first**: call **`calculate_cycling_physiology`** before pacing.
- **Planning a known 2027 granfondo**: start with the `granfondo-2027-guide` workflow (`search` → `fetch`) to retrieve verified distances and available climb profiles first.

## 3. Interpret Results Honestly

1. Lead with **target watts, estimated time, and W′ reserve (`raceReserve` %)** after each climb—not just raw average speed.
2. Note whether **altitude physiology** (`applyAltitudePhysiology`) and **heat penalty** (`applyHeatPenalty`) were applied.
3. Explicitly list key defaults from `defaultsApplied` and offer a quick re-run if the rider shares real race conditions (bike, road surface, temperature at altitude, wind, or drafting).
4. Never present VAM-only `estimated_times` as W′-optimized pacing.

## 4. Chain to Fueling for Rides ≥ 75 Minutes

Once total riding time is known (`totalTimeSec` ≥ 4,500 s), offer or run **`calculate_fueling_plan`** using:
- `durationMinutes` = `Math.round(totalTimeSec / 60)`
- `weightKg` = rider weight
- `tempC`, `humidityPct`, and `altitudeM` matching the pacing scenario
- `scenario` aligned to pacing `intent` (`comfort` → `endurance`, `tempo` → `tempo`, `race` → `gran_fondo` or `race`)

Include a concise non-medical reminder that pacing targets are planning estimates—listen to body cues on race day, especially in heat or at altitude.
