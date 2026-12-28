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
  version: "1.1.0"
---

# Cycling Training Plan Workflow

Generate deterministic, Coggan-normalized 1–12 week cycling training plans via `generate_training_plan`.

## Progressive Disclosure References

- Read `references/intake-and-debugging.md` if you need valid `mesocycleType` enums, unit conversions, JSON payload structure, or error-recovery steps for `-32602` and shortfall warnings.

## When NOT to Use This Skill

- Do not generate training load for acute illness, fever, active injury rehabilitation, chest pain, fainting, or medical clearance questions; advise consulting a clinician first.
- Do not use for running/swimming/triathlon plans, live race results, or event calendars.
- For single-ride/climb pacing, use `cycling-race-pacing`; for ride nutrition only, use `endurance-fueling`; for post-ride review, zones-only, CP/W′, TSS, or FatMax diagnostics, use `cycling-performance-analysis`.

## Workflow Checklist

1. [ ] **Convert imperial inputs to metric** (`lb -> kg`, `mi -> km`) and confirm conversions briefly.
2. [ ] **Collect required inputs once** (never invent FTP, weight, or hours):
   - `athlete`: `ftpWatts`, `weightKg` (optional `cpWatts`, `currentCtl`, `currentAtl`, `riderProfile`, `readinessState`).
   - `goal`: `mesocycleType`, `numWeeks` (`1..12`), and **either** `mode: "hours"` with `weeklyHours` **or** `mode: "tss"` with `weeklyTss`.
   - `schedule`: `availableDays` (7 booleans `[Mon..Sun]`), optional `trainingDaysPerWeek`, `preferredLongDay`, `maxSessionMinutesByDay`.
3. [ ] **Sanity-check contradictions:** flag `400 W` FTP for a `60 kg` beginner, `> 25 h/wk` for a novice, or `maxSessionMinutesByDay` caps whose sum is far below requested weekly hours.
4. [ ] **Call `generate_training_plan`** and inspect `summary.effectiveMesocycle`, `adjustmentsApplied`, `validation.valid`, and `validation.warnings`. On `-32602` / `isError: true`, read `references/intake-and-debugging.md`, fix the parameter, and retry once.
5. [ ] **Chain companion tools when helpful:** `calculate_cycling_physiology` (`mode: "zones"`) for power/HR anchors; `calculate_fueling_plan` for key sessions `>= 150 min`; `optimize_climb_pacing` for a target mountain climb.

## Gotchas

- **Never alter returned workout numbers:** Copy `durationMin`, `intensityFactor`, `tss`, and `pctFtpLow-pctFtpHigh` / `wattsLow-wattsHigh` verbatim whenever you display a workout.
- **Do not pass both `weeklyHours` and `weeklyTss`:** `mode: "hours"` rejects `weeklyTss` and vice versa.
- **`off_season_transition` changes `effectiveMesocycle`:** Always report `summary.effectiveMesocycle`, not just the requested mesocycle name.
- **Hydration hint safety:** Align any ride fluid advice with `min(950 mL/h, 85% sweat rate)`; never recommend `1.0-1.2 L/h` unconditionally.
- **Weekday cap shortfalls:** Surface shortfall warnings clearly so the rider knows whether to relax weekday caps or lower target volume.

## Output Template (Base vs Advanced — Summary-First)

Respond concisely in the user's language. **Never dump an unrequested 4-to-12-week day-by-day wall of text** — summarize by week first and show Week 1 detail, offering the full day-by-day calendar on demand (unless the rider explicitly asked for every day of every week).

- **Default — Base Cyclist Mode** (casual/general requests):
  1. **Hero Answer (3–4 lines):** Plan focus (`effectiveMesocycle`), duration, weekly rhythm (easy vs hard days), and headline goal.
  2. **1 Compact Weekly Overview Table (MAX 4–5 columns):** `Week | Focus | Hours | Key Sessions` (plus `Week 1` quick day list if `numWeeks <= 4`). Keep labels plain; avoid unexplained `CTL`/`ATL`/`TSB`/`IF` jargon.
  3. **1-Line Assumptions & Guardrails:** Mention any automatic deloads, weekday-cap shortfalls, or easy comeback adjustments plainly.
  4. **Safety Line:** Educational sports-science plan, not medical advice; stop for chest pain, dizziness, fainting, fever, or persistent fatigue.
  5. **2–3 Tailored Next Steps:** Offer: (1) full day-by-day interval targets for every week, (2) power & HR zone cheat sheet, or (3) long-ride fueling plan for weekend sessions.

- **Advanced / Data-Driven Mode** (rider cites `CTL`/`ATL`/`TSB`, `TSS`, `IF`, `polarized`, `Norwegian`, or requests full detail):
  1. **Block Overview + Intensity Bar:** `summary.effectiveMesocycle`, athlete level, and 3-zone distribution bar (e.g., `Low ████████░░ 79% · Mod █░ 8% · High █░ 13%`).
  2. **Adjustments & Warnings:** Surface every item in `adjustmentsApplied` (CTL cap, `TSB < -25` deload, Bosquet taper, Buchheit overload cap) and `validation.warnings`.
  3. **Weekly Progression Table (MAX 6 columns):** `Week | Phase | Hours | TSS | End CTL/TSB | Ramp` — followed by **Week 1 verbatim day-by-day table** (`Day | Session | Min | IF/TSS | Target Watts`), or all weeks if explicitly requested.
  4. **Disclaimer:** Educational sports-science estimate, not medical advice; stop and seek care for chest pain, dizziness, fainting, unusual breathlessness, fever, or persistent fatigue.
