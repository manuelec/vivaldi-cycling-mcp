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
  version: "1.0.0"
---

# Endurance Cycling Fueling and Hydration

Build deterministic nutrition and hydration plans via `calculate_fueling_plan`.

## Progressive Disclosure References

- Read `references/ratios-and-safety.md` if you need imperial-to-metric formulas, carbohydrate ratio cutoffs, parameter bounds, or error-recovery guidance for `-32602` / `isError: true`.

## When NOT to Use This Skill

- Do not prescribe intake for medical conditions affecting fluid, electrolyte, kidney, cardiac, or glucose regulation (e.g., insulin/diabetes dosing, heart failure, prior hyponatremia, pregnancy caffeine limits), acute vomiting/illness, or non-cycling sports; advise consulting a clinician or sports dietitian.
- For climb wattage/pacing, use `cycling-race-pacing`; for multi-week training schedules, use `cycling-training-plan`.

## Workflow Checklist

1. [ ] **Convert imperial inputs to metric** (`lb -> kg`, `°F -> °C`, `ft -> m`, `fl oz -> mL`, `qt -> L`) and echo conversions.
2. [ ] **Sanity-check inputs:** confirm `durationMinutes` represents full ride time (on multi-climb routes, use `estimatedTotalRouteTimeSec / 60`, not climb-only `totalTimeSec`), `choToleranceGPerH > 100` has been trained, and `sweatRateLPerH <= 2.5 L/h` unless measured.
3. [ ] **Clarify high-impact missing inputs (at most 1 short batch):** `durationMinutes`, `intensityFactor` or `scenario`, `weightKg`, `choToleranceGPerH`, ambient `tempC`/`humidityPct`, distance-weighted mean `altitudeM`, optional measured `sweatRateLPerH`/`sweatSodiumMgPerL`, and caffeine preference (`"avoid"` = `0 mg`).
4. [ ] **Call `calculate_fueling_plan`** and inspect `glucoseFructoseRatio`, `eahSafetyCapMlPerH`, `sweatSodiumMgPerL`, `caffeinePlan`, `giDistressRisk`, and `scheduleBlocks[]`. On `-32602` / `isError: true`, read `references/ratios-and-safety.md`, fix the parameter, and retry once.
5. [ ] **Enforce safety and uncertainty reporting:** explain the EAH cap, `400-1,800 mg/L` sodium variability, GI risk drivers, and split-dose caffeine guidance when `totalDoseMg > 200 mg`.

## Gotchas

- **Never tell a rider to replace 100% of sweat losses:** Programmed fluids stay capped at **`min(950 mL/h, floor(0.85 * sweatRateMlPerH))`** to lower exercise-associated hyponatremia (EAH) risk.
- **Sodium spread is huge (`400-1,800 mg/L`):** Default is `900 mg/L`; for low-sweat riders, targets are capped relative to actual sweat sodium loss.
- **`caffeineSensitivity: "avoid"` always returns `null` (`0 mg`):** Never add caffeine back manually.
- **`totalDoseMg > 200 mg` requires split-dose caution:** Highlight the tool's split timing note aligned with the `200 mg` single-dose reference.
- **Never jump untrained riders to `90-120 g/h` on race day:** Recommend gut training and report `giDistressRisk.drivers`.

## Output Template

Present concisely in the user's language:
- **Hourly Targets Table:** `choGPerH`, `glucoseFructoseRatio` (`none` / `1:0` / `2:1` / `1:0.8`), `sweatRateLPerH`, `fluidMlPerH` (vs `eahSafetyCapMlPerH`), `sodiumMgPerH` (noting assumed `sweatSodiumMgPerL`), and `caffeinePlan` (if enabled).
- **Totals & Schedule Blocks:** Practical per-hour bottle/gel breakdown matching `scheduleBlocks[]`.
- **GI Risk & Safety:** `giDistressRisk.score/100` (`level`), key `drivers`, drink-to-thirst guidance, and EAH/red-flag stop symptoms (nausea, vomiting, throbbing headache, confusion, dizziness, swelling, chest pain).
- **Disclaimer:** Educational sports-science estimate, not medical or clinical nutrition advice.
