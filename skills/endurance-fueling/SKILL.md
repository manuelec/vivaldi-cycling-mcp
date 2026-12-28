---
name: endurance-fueling
description: >-
  Use this skill when a cyclist asks what to eat, drink, or how much sodium or
  caffeine to take on a ride, race, or granfondo, including casual Italian or
  English phrasing ("quanti gel e borracce mi porto?", "how many carbs per
  hour?", "cramping/sweating in the heat", "caffeine timing", "stomach issues
  with 90 g/h"). Calls calculate_fueling_plan with gut-tolerance checks, GI risk,
  and hyponatremia (EAH) safety caps.
license: Apache-2.0
metadata:
  author: Vivaldi Cycling
  version: "1.1.0"
---

# Endurance Cycling Fueling and Hydration

Build deterministic nutrition and hydration plans via `calculate_fueling_plan`.

## Progressive Disclosure References

- Read `references/ratios-and-safety.md` for imperial-to-metric formulas, carbohydrate ratio cutoffs, parameter bounds, cross-tool `analyze_route_gpx` handoff checks, and error-recovery guidance for `-32602` / `isError: true`.

## When NOT to Use This Skill

- Do not prescribe intake for medical conditions affecting fluid, electrolyte, kidney, cardiac, or glucose regulation (e.g., insulin/diabetes dosing, heart failure, prior hyponatremia, pregnancy caffeine limits), acute vomiting/illness, or non-cycling sports; advise consulting a clinician or sports dietitian.
- For climb/route pacing, use `cycling-race-pacing`; for multi-week training schedules, use `cycling-training-plan`; for post-ride power/TSS/zones/FatMax analysis, use `cycling-performance-analysis`.

## Workflow Checklist

1. [ ] **Convert imperial inputs to metric** (`lb -> kg`, `°F -> °C`, `ft -> m`, `fl oz -> mL`, `qt -> L`) and state conversions briefly.
2. [ ] **Sanity-check inputs:** confirm `durationMinutes` represents full ride time (on multi-climb routes, use `estimatedTotalRouteTimeSec / 60`, not climb-only `totalTimeSec`), `choToleranceGPerH > 100` has been trained, and `sweatRateLPerH <= 2.5 L/h` unless measured.
3. [ ] **Clarify high-impact missing inputs (at most 1 short batch):** `durationMinutes`, `intensityFactor` or `scenario`, `weightKg`, `choToleranceGPerH`, ambient `tempC`/`humidityPct`, distance-weighted mean `altitudeM`, optional measured `sweatRateLPerH`/`sweatSodiumMgPerL`, and caffeine preference (`"avoid"` = `0 mg`).
4. [ ] **Call `calculate_fueling_plan`** and inspect `glucoseFructoseRatio`, `eahSafetyCapMlPerH`, `sweatSodiumMgPerL`, `caffeinePlan`, `giDistressRisk`, and `scheduleBlocks[]`. On `-32602` / `isError: true`, read `references/ratios-and-safety.md`, fix the parameter, and retry once.
5. [ ] **Enforce safety and uncertainty reporting:** always explain the EAH cap (`min(950 mL/h, 85% sweat rate)`), `400–1,800 mg/L` sweat sodium variability, GI risk drivers, and split-dose caffeine guidance when `totalDoseMg > 200 mg`.

## Gotchas

- **Never tell a rider to replace 100% of sweat losses:** Programmed fluids stay capped at **`min(950 mL/h, floor(0.85 * sweatRateMlPerH))`** to lower exercise-associated hyponatremia (EAH) risk.
- **Sodium spread is huge (`400–1,800 mg/L`):** Default is `900 mg/L`; for low-sweat riders, targets are capped relative to actual sweat sodium loss.
- **`caffeineSensitivity: "avoid"` always returns `null` (`0 mg`):** Never add caffeine back manually.
- **`totalDoseMg > 200 mg` requires split-dose caution:** Highlight the tool's split timing note aligned with the `200 mg` single-dose reference.
- **Never jump untrained riders to `90–120 g/h` on race day:** Recommend gut training and report `giDistressRisk.drivers`.
- **Cross-checking `analyze_route_gpx` fueling:** `analyze_route_gpx.fuelingEstimate` exposes exact `scenario`, `intensityFactor`, and `eahSafetyCapMlPerH` (coupled to `rideContext`: `"training"`, `"granfondo"`, or `"race"`). Pass those matching values into `calculate_fueling_plan` when expanding to full `scheduleBlocks[]` or auditing aggressive cool-weather race intake.

## Output Template (Base vs Advanced — Summary-First)

Respond concisely in the user's language. **For rides `> 4 h`, summarize by hour / bottle-and-gel blueprint first** rather than dumping 12+ half-hour rows unrequested; offer the full `scheduleBlocks[]` table on demand.

- **Default — Base Cyclist Mode** (casual/general questions):
  1. **Hero Answer (3–4 lines):** Per-hour carbs (`g/h`), drink target (`mL/h`), sodium (`mg/h`), and 1 practical bottle/gel rule (e.g., *"1 × 600 mL bottle + 2 gels every hour"*).
  2. **1 Compact Table (MAX 4–5 columns):** `Target | Per Hour | Ride Total | Practical Mix` (plain language; explain carb blend ratio simply if `> 50 g/h`).
  3. **1-Line Assumptions Note:** Brief plain-language inputs (ride time, temperature, gut comfort, sweat sodium default `900 mg/L` in a `400–1,800 mg/L` range).
  4. **Safety Block (always prominent when heat/prolonged/high GI risk):** EAH fluid cap (`min(950 mL/h, 85% sweat rate)`), drink to thirst, split caffeine if `> 200 mg`, GI risk (`score/100`), educational non-medical disclaimer, and red-flag stop symptoms (nausea, vomiting, throbbing headache, confusion, dizziness, swelling, chest pain).
  5. **2–3 Tailored Next Steps:** Offer: (1) full 30-min top-tube intake checklist (`scheduleBlocks[]`), (2) hot-day or cooler-weather adjustment, or (3) race pacing plan paired with this ride.

- **Advanced / Data-Driven Mode** (rider cites `g/h`, `IF`, `mmol/L`, `1:0.8`, `mg/kg`, `.gpx`/`.fit`, or asks for full breakdown):
  1. **Hero Answer + Top-Tube Fueling Card:** Compact stem-note card:
     ```text
     ┌─ TOP-TUBE FUELING · 4h30 · 24 °C · IF 0.78 ─────────┐
     │ Carbs 80 g/h (2:1) · Fluid 680 mL/h (cap 750)       │
     │ Na+ 560 mg/h · Caf 150 mg (-45m + 2h30) · GI ████░░ │
     └─────────────────────────────────────────────────────┘
     ```
  2. **Hourly Targets & Practical Mix Table (MAX 6 columns):** Hourly & total targets reconciled with `scheduleBlocks[]`; show full half-hour `scheduleBlocks[]` when requested or `<= 4 h`.
  3. **Safety, Drivers & Uncertainty:** `giDistressRisk.drivers`, `eahSafetyCapMlPerH`, `400–1,800 mg/L` sodium range, caffeine split-dose warning if `> 200 mg`, and educational non-medical disclaimer.
