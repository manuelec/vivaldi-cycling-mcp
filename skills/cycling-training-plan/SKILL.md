---
name: cycling-training-plan
description: Build deterministic, Coggan/Friel periodized cycling training plans (1-12 weeks) with structured interval blocks, watt targets, PMC projections, readiness deloads, and hard weekday time caps.
---

# Cycling Training Plan Workflow

Use this skill whenever an athlete asks for a weekly or multi-week cycling training plan, block periodization, taper, or comeback schedule.

## 1. Required Intake (Ask Once Before Calling)

Gather these facts (do **not** invent FTP, weight, or weekly hours):

1. **Athlete:** `ftpWatts` (W) and `weightKg` (kg). Optionally `cpWatts`, `currentCtl`, `currentAtl`, `riderProfile` (`all_rounder`, `climber`, `sprinter`, `time_trialist`, `puncheur`, `gravel`).
2. **Goal:** `mesocycleType` (`base_building`, `polarized`, `pyramidal`, `threshold_development`, `norwegian_subthreshold`, `vo2max_block`, `race_specific`, `peak_taper`, `sprint_power`, `maintenance`, `granfondo_prep`), `numWeeks` (`1..12`), and either `weeklyHours` (`mode: "hours"`) or `weeklyTss` (`mode: "tss"`).
3. **Schedule:** `availableDays` (7 booleans `[Mon..Sun]`), optional `trainingDaysPerWeek`, `preferredLongDay` (`saturday` or `sunday`), and any weekday duration caps `maxSessionMinutesByDay` (e.g., `[60, 75, 60, 75, 60, null, null]`).
4. **Readiness:** Ask whether they feel fresh (`normal`), deeply fatigued (`fatigued`), returning from illness/injury/break (`returning_from_break`), or in off-season (`off_season_transition`).

## 2. Presentation Fidelity (Hard Rules)

- **Never invent or edit** workout durations, TSS, Intensity Factor (IF), or watt ranges. Present the exact structured intervals (`pctFtpLow–pctFtpHigh`, `wattsLow–wattsHigh`), `durationMin`, `intensityFactor`, and `tss` returned by `generate_training_plan`.
- Always report **`adjustmentsApplied`** clearly (e.g., Friel CTL cap, acute fatigue deload at `TSB < -25`, Buchheit 3-week VO2max overload cap, Bosquet 2-week taper expansion, or beginner substitution).
- Show the weekly **`zoneDistributionPct`** (`lowPct / moderatePct / highPct`) and **`projectedPmcEnd`** (`ctl`, `atl`, `tsb`, `ctlRampFromPrevWeek`).
- Surface every item in **`validation.warnings`** plainly—never hide a warning.

## 3. Chaining With Other Vivaldi Cycling Tools

- Call `calculate_cycling_physiology` (`mode: "zones"`) if the athlete also wants Coggan 7-zone power or HR anchors for the week.
- Call `calculate_fueling_plan` for any key long endurance ride (`>= 150 min`) so the athlete can practice event-specific carbs, fluids, and sodium in training.
- Call `optimize_climb_pacing` when the plan targets a specific mountain granfondo or climb benchmark.

## 4. Safety & Non-Medical Guidance

- Treat every training plan as an **educational sports-science planning estimate**, never medical advice or clearance to train after injury/illness.
- Recommend stopping and seeking medical care for chest pain, fainting, dizziness, unusual shortness of breath, fever, or persistent fatigue.
