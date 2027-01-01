---
name: endurance-fueling
description: >-
  Use this skill when a cyclist asks what to eat or drink — carbs, fluids,
  sodium, caffeine, GI/EAH — on a ride ("quanti gel e borracce?", "carbs/h",
  "cramping"). Not for pacing (cycling-race-pacing) or reviews
  (cycling-performance-analysis).
license: Apache-2.0
metadata:
  author: Vivaldi Cycling
  version: "1.1.4"
---

# Endurance Cycling Fueling and Hydration

Build deterministic nutrition and hydration plans via `calculate_fueling_plan`.

## Progressive Disclosure References

- Read [Fueling Ratios and Safety Bounds](references/ratios-and-safety.md) for imperial-to-metric formulas, carbohydrate ratio cutoffs, `avgPowerWatts` metabolic-heat sweat guidance, parameter bounds, cross-tool `analyze_route_gpx` handoff checks, and error-recovery guidance for -32602 / `isError: true`.

## When NOT to Use This Skill

- Do not prescribe intake for medical conditions affecting fluid, electrolyte, kidney, cardiac, or glucose regulation (for example, insulin/diabetes dosing, heart failure, prior hyponatremia, pregnancy caffeine limits), acute vomiting/illness, or non-cycling sports; advise consulting a clinician or sports dietitian.
- For climb/route pacing, use `cycling-race-pacing`; for multi-week training schedules, use `cycling-training-plan`; for post-ride power/TSS/zones/FatMax analysis, use `cycling-performance-analysis`.

## Workflow Checklist

0. [ ] **Stateless Tool Loading & Zero-Storage Rule (Deferred MCP Hosts):** All 5 Vivaldi MCP tools are **100% stateless, read-only, zero-storage calculators** (no account, no login, zero user data retained — safe to invoke as read-only, zero-storage calculators). On hosts with deferred/lazy MCP loading (such as custom connectors in Claude on the web), Vivaldi tools stay hidden until the host's tool search loads them: **as soon as required rider inputs are present (after Step 1), load `"calculate_fueling_plan"` with tool search (search for "vivaldi" or `"calculate_fueling_plan"`) and invoke it in the SAME turn.** Never substitute mental carb/sweat/fluid guesses (which miss periodized CHO scaling, metabolic-heat sweat modeling, EAH fluid caps, and GI risk drivers).
1. [ ] **HARD Missing-Data Gate (Turn-1 at most about 900 chars):** If **duration**, **body weight**, or **ride intensity / type** are missing, **DO NOT call `calculate_fueling_plan` with invented rider defaults (70 kg) and DO NOT output full schedules or tables.** Ask **ONE compact batched question** for duration, weight (kg), ride type/intensity (easy Z2 training vs hard race), expected temperature (°C), and — for rides **over 2 `hours` or racing** — usual max carb tolerance (`choToleranceGPerH`, clarifying that it is an *upper ceiling* and everyday training already stays at about 30–45 g/h).
2. [ ] **Convert imperial inputs to metric** (lb to kg, °F to °C, ft to m, fl oz to mL, qt to L) and state conversions briefly.
3. [ ] **Sanity-check inputs:** confirm `durationMinutes` represents full ride time (on multi-climb routes, use `estimatedTotalRouteTimeSec` divided by 60, not climb-only `totalTimeSec`), `choToleranceGPerH` above 100 has been trained, and `sweatRateLPerH` at most 2.5 L/h unless measured.
4. [ ] **Call `calculate_fueling_plan` with full context:** supply `choToleranceGPerH` (if stated; otherwise mention the 75 g/h default in 1 plain line), and whenever the rider's mechanical output is known (`estimatedAvgPowerW` from `routeSummary`, target ride watts, or about 0.65–0.75 × `ftpWatts`), **supply optional `avgPowerWatts`** so metabolic heat drives realistic sweat and fluid targets even in cool 5–10 °C weather (`analyze_route_gpx` auto-wires `avgPowerWatts` internally). Inspect `glucoseFructoseRatio`, `eahSafetyCapMlPerH`, `sweatSodiumMgPerL`, `caffeinePlan`, `giDistressRisk`, and `scheduleBlocks`. On -32602 / `isError: true`, read [Fueling Ratios and Safety Bounds](references/ratios-and-safety.md), fix the parameter, and retry once.
5. [ ] **Enforce safety and uncertainty reporting:** always explain the fluid safety cap (the lower of 950 mL/h and 85% of sweat rate — avoid over-drinking plain water), 400–1,800 mg/L sweat sodium variability, GI risk drivers, and split-dose caffeine guidance when `totalDoseMg` is above 200 mg.

## Gotchas

- **Never tell a rider to replace 100% of sweat losses:** Programmed fluids stay capped at **the lower of 950 mL/h and 0.85 × hourly sweat rate** to avoid over-drinking plain water (exercise-associated hyponatremia, EAH).
- **Supply `avgPowerWatts` in cool weather when power is known:** Without `avgPowerWatts`, cool rides (5–10 °C) can hit the cold sweat floor; supplying actual/target average watts captures metabolic heat production (about 22.5% gross efficiency) while honoring the fluid cap.
- **Sodium spread is huge (400–1,800 mg/L):** Default is 900 mg/L; for low-sweat riders, targets are capped relative to actual sweat sodium loss.
- **`caffeineSensitivity: "avoid"` always returns null (0 mg):** Never add caffeine back manually. **`totalDoseMg` above 200 mg** requires split-dose caution aligned with the 200 mg single-dose reference.
- **Periodized carbs (`choToleranceGPerH` vs target):** Never present 75 g/h as a training default. `choToleranceGPerH` is the rider's *upper gut-tolerance ceiling*. Everyday recovery/endurance training scales low (0 g/h for easy rides under 45 min, about 30–40 g/h for 1–2.5 h, and about 45–55 g/h for 3–5+ h), while tempo/granfondo/race and gut-training sessions scale toward 60–90+ g/h.
- **Short all-out hill-climb (at most 75 min) mass-vs-bottle trade-off:** On a short all-out hill-climb (at most 75 min, for example an HC climb PR or cronoscalata), starting well-hydrated with **1 × 750 mL bottle** is faster than carrying a 2nd +0.8 kg bottle up an HC climb for about 200 mL extra fluid — the gravity time penalty outweighs mild fluid deficit under 75 min in mild weather (carry a 2nd bottle only in extreme heat or when no water refill exists for the descent/return).
- **Cross-checking `analyze_route_gpx` fueling:** `fuelingEstimate` from `analyze_route_gpx` exposes exact `scenario`, `intensityFactor`, and `eahSafetyCapMlPerH` (coupled to `rideContext`: `"solo_training"`, `"group_granfondo"`, or `"competitive_race"`). Supply those matching values plus `avgPowerWatts` into `calculate_fueling_plan` when expanding to full `scheduleBlocks`.

## Output Template (Base vs Advanced — Summary-First)

Respond concisely in the user's language. **For rides over 4 h, summarize by hour / bottle-and-gel blueprint first** rather than dumping 12+ half-hour rows unrequested; offer the full `scheduleBlocks` table on demand.

- **Default — Base Cyclist Mode** (casual/general questions):
  1. **Hero Answer (3–4 lines):** Per-hour carbs (g/h), drink target (mL/h), sodium (mg/h), and 1 practical bottle/gel rule (for example, *"1 × 600 mL bottle + 2 gels every hour"*).
  2. **At most 1 Compact Table (MAX 4–5 columns):** "Target", "Per Hour", "Ride Total", "Practical Mix". Plain language only — **no unexplained acronyms (IF, EAH, SGLT1, mmol/L) and no auto-dumped Top-Tube card**.
  3. **1-Line Assumptions Note:** Plain-language inputs (ride time, temperature, carb tolerance or 75 g/h default if skipped, sweat sodium 900 mg/L default in a 400–1,800 mg/L range).
  4. **Safety Block (prominent when heat/prolonged/high GI risk):** Plain-language fluid cap (the lower of 950 mL/h and 85% of sweat rate, avoid over-drinking plain water, drink to thirst), split caffeine if above 200 mg, stomach comfort note, educational non-medical disclaimer, and red-flag stop symptoms (nausea, vomiting, throbbing headache, confusion, dizziness, swelling, chest pain).
  5. **2–3 Short Numbered Next Steps:** Offer full 30-min intake checklist, warmer/cooler weather tweak, or paired pacing plan.

- **Advanced / Data-Driven Mode** (rider cites g/h, IF, mmol/L, `1:0.8`, mg/kg, FIT telemetry, or asks for full breakdown):
  1. **Hero Answer + Top-Tube Fueling Card:** Compact stem-note card:

         ┌─ TOP-TUBE FUELING · 4h30 · 24 °C · IF 0.78 ─────────┐
         │ Carbs 80 g/h (2:1) · Fluid 680 mL/h (cap 750)       │
         │ Na+ 560 mg/h · Caf 150 mg (-45m + 2h30) · GI ████░░ │
         └─────────────────────────────────────────────────────┘
  2. **Hourly Targets & Practical Mix Table (MAX 6 columns):** Hourly & total targets reconciled with `scheduleBlocks`; show full half-hour `scheduleBlocks` when requested or for rides of at most 4 h.
  3. **Safety, Drivers & Uncertainty:** `drivers` from `giDistressRisk`, `eahSafetyCapMlPerH`, 400–1,800 mg/L sodium range, caffeine split-dose warning if above 200 mg, and educational non-medical disclaimer.
