---
name: cycling-training-plan
description: >-
  Use this skill when a cyclist asks for a weekly or multi-week training plan,
  block periodization, taper, maintenance block, or comeback schedule after a
  break, including casual Italian or English requests ("fammi una scheda di
  allenamento", "how do I train for a granfondo in 8 weeks?", "ho solo 6 ore a
  settimana", "rientro dopo una pausa", "taper before my race"). Calls
  generate_training_plan.
license: Apache-2.0
metadata:
  author: Vivaldi Cycling
  version: "1.0.0"
---

# Cycling Training Plan Workflow

Generate deterministic, Coggan-normalized 1-12 week cycling training plans via `generate_training_plan`.

## Progressive Disclosure References

- Read `references/intake-and-debugging.md` if you need valid `mesocycleType` enums, unit conversions, JSON payload structure, or error-recovery steps for `-32602` and shortfall warnings.

## When NOT to Use This Skill

- Do not generate training load for acute illness, fever, active injury rehabilitation, chest pain, fainting, or medical clearance questions; advise consulting a clinician first.
- Do not use for running/swimming/triathlon plans, live race results, or event calendars.
- For single-ride pacing, use `cycling-race-pacing`; for ride nutrition only, use `endurance-fueling`.

## Workflow Checklist

1. [ ] **Convert imperial inputs to metric** (`lb -> kg`, `mi -> km`) and confirm conversions.
2. [ ] **Collect required inputs once** (never invent FTP, weight, or hours):
   - `athlete`: `ftpWatts`, `weightKg` (optional `cpWatts`, `currentCtl`, `currentAtl`, `riderProfile`, `readinessState`).
   - `goal`: `mesocycleType`, `numWeeks` (`1..12`), and **either** `mode: "hours"` with `weeklyHours` **or** `mode: "tss"` with `weeklyTss`.
   - `schedule`: `availableDays` (7 booleans `[Mon..Sun]`), optional `trainingDaysPerWeek`, `preferredLongDay`, `maxSessionMinutesByDay`.
3. [ ] **Sanity-check contradictions:** flag `400 W` FTP for a `60 kg` beginner, `> 25 h/wk` for a novice, or `maxSessionMinutesByDay` caps whose sum is far below requested weekly hours.
4. [ ] **Call `generate_training_plan`** and inspect `summary.effectiveMesocycle`, `adjustmentsApplied`, `validation.valid`, and `validation.warnings`. On `-32602` / `isError: true`, read `references/intake-and-debugging.md`, fix the parameter, and retry once.
5. [ ] **Chain companion tools when helpful:** `calculate_cycling_physiology` (`mode: "zones"`) for power/HR anchors; `calculate_fueling_plan` for key sessions `>= 150 min`; `optimize_climb_pacing` for a target mountain climb.

## Gotchas

- **Never alter returned workout numbers:** Copy `durationMin`, `intensityFactor`, `tss`, and `pctFtpLow-pctFtpHigh` / `wattsLow-wattsHigh` verbatim.
- **Do not pass both `weeklyHours` and `weeklyTss`:** `mode: "hours"` rejects `weeklyTss` and vice versa.
- **`off_season_transition` changes `effectiveMesocycle`:** Always report `summary.effectiveMesocycle`, not just the requested mesocycle name.
- **Hydration hint safety:** Align any ride fluid advice with `min(950 mL/h, 85% sweat rate)`; never recommend `1.0-1.2 L/h` unconditionally.
- **Weekday cap shortfalls:** Surface shortfall warnings clearly so the rider knows whether to relax weekday caps or lower target volume.

## Output Template

Present concisely in the user's language:
- **Block Overview:** `summary.effectiveMesocycle`, weeks, athlete level, `zoneDistributionPct` (`low / moderate / high`).
- **Adjustments & Warnings:** Every item in `adjustmentsApplied` (e.g., CTL cap, `TSB < -25` deload, Bosquet taper, Buchheit overload cap) and `validation.warnings`.
- **Weekly Table:** Day, workout title, duration, `IF`, `TSS`, exact interval watt ranges, and ending `projectedPmcEnd` (`ctl`, `atl`, `tsb`, `ctlRampFromPrevWeek`).
- **Disclaimer:** Educational sports-science estimate, not medical advice; stop and seek care for chest pain, dizziness, fainting, unusual breathlessness, fever, or persistent fatigue.
