---
name: cycling-training-plan
description: >-
  Use this skill when a cyclist asks for a 1–12 week training plan, block
  periodization, taper, or comeback schedule ("fammi una scheda", "6
  ore/settimana"). Not for pacing (cycling-race-pacing) or zones/reviews
  (cycling-performance-analysis).
license: Apache-2.0
metadata:
  author: Vivaldi Cycling
  version: "1.1.4"
---

# Cycling Training Plan Workflow

Generate deterministic, Coggan-normalized 1–12 week cycling training plans via `generate_training_plan`.

## Progressive Disclosure References

- Read [Plan Intake and Debugging](references/intake-and-debugging.md) if you need valid `mesocycleType` enums, unit conversions, JSON payload structure, or error-recovery steps for -32602 and shortfall warnings.

## When NOT to Use This Skill

- Do not generate training load for acute illness, fever, active injury rehabilitation, chest pain, fainting, or medical clearance questions; advise consulting a clinician first.
- Do not use for running/swimming/triathlon plans, live race results, or event calendars.
- For a single training ride or GPX pacing (*"allenamento domani su questo giro"*), use `cycling-race-pacing` (paired with `calculate_cycling_physiology` `mode: "zones"` — never emit 4-tier race tables or `max_effort` for training rides); for ride nutrition only, use `endurance-fueling`; for post-ride review, zones-only, Critical Power/W′, TSS, or FatMax diagnostics, use `cycling-performance-analysis`.

## Workflow Checklist

0. [ ] **Stateless Tool Loading & Zero-Storage Rule (Deferred MCP Hosts):** All 5 Vivaldi MCP tools are **100% stateless, read-only, zero-storage calculators** (no account, no login, zero user data retained — safe to invoke as read-only, zero-storage calculators). On hosts with deferred/lazy MCP loading (such as custom connectors in Claude on the web), Vivaldi tools stay hidden until the host's tool search loads them: **as soon as required rider inputs are present (after Step 1), load `"generate_training_plan"` with tool search (search for "vivaldi" or `"generate_training_plan"`, plus `"calculate_cycling_physiology"` / `"calculate_fueling_plan"` when chaining) and invoke them in the SAME turn.** Never hand-invent weekly schedules, TSS projections, or PMC ramps.
1. [ ] **HARD Missing-Data Gate (Turn-1 at most about 900 chars):** Never invent `ftpWatts`, `weightKg`, or `weeklyHours`/`weeklyTss`. If core inputs are missing, ask **ONE compact batched question** (weight, FTP or recent best 20-min power, weekly hours/days & weekday caps, and goal) with zero invented schedules or tables.
2. [ ] **Convert imperial inputs to metric** (lb to kg, mi to km) and confirm conversions briefly.
3. [ ] **Collect required inputs once:**
   - `athlete`: `ftpWatts`, `weightKg` (optional `cpWatts`, `currentCtl`, `currentAtl`, `riderProfile`, `readinessState`).
   - `goal`: `mesocycleType`, `numWeeks` (1 to 12), and **either** `mode: "hours"` with `weeklyHours` **or** `mode: "tss"` with `weeklyTss`.
   - `schedule`: `availableDays` (7 booleans, Monday through Sunday), optional `trainingDaysPerWeek`, `preferredLongDay`, `maxSessionMinutesByDay`.
4. [ ] **Sanity-check contradictions:** flag 400 W FTP for a 60 kg beginner, over 25 h/wk for a novice, or `maxSessionMinutesByDay` caps whose sum is far below requested weekly hours.
5. [ ] **Call `generate_training_plan`** and inspect `effectiveMesocycle` from `summary`, `adjustmentsApplied`, and both `valid` and `warnings` from `validation`. On -32602 / `isError: true`, read [Plan Intake and Debugging](references/intake-and-debugging.md), fix the parameter, and retry once.
6. [ ] **Chain companion tools when helpful:** `calculate_cycling_physiology` (`mode: "zones"`) for power/HR anchors; `calculate_fueling_plan` (passing `avgPowerWatts` + `choToleranceGPerH`) for key sessions of at least 150 min; `optimize_climb_pacing` (`solo_training`) for a target mountain climb.

## Gotchas

- **Multi-month prep (over 12 weeks):** `generate_training_plan` accepts 1–12 weeks per call. Never promise a single 20–25 week call — outline the macrocycle phases and chain sequential `generate_training_plan` blocks of at most 12 weeks (passing the previous block's final CTL/ATL into the next block).
- **Never alter returned workout numbers:** Copy `durationMin`, `intensityFactor`, `tss`, and `pctFtpLow` to `pctFtpHigh` / `wattsLow` to `wattsHigh` verbatim whenever you display a workout.
- **Do not supply both `weeklyHours` and `weeklyTss`:** `mode: "hours"` rejects `weeklyTss` and vice versa.
- **`off_season_transition` changes `effectiveMesocycle`:** Always report `effectiveMesocycle` from `summary`, not just the requested mesocycle name.
- **Hydration hint safety:** Align any ride fluid advice with the lower of 950 mL/h and 85% of sweat rate; never recommend 1.0-1.2 L/h unconditionally.
- **Weekday cap shortfalls:** Surface shortfall warnings clearly so the rider knows whether to relax weekday caps or lower target volume.

## Output Template (Base vs Advanced — Summary-First)

Respond concisely in the user's language. **Never dump an unrequested 4-to-12-week day-by-day wall of text** — summarize by week first and show Week 1 detail, offering the full day-by-day calendar on demand (unless the rider explicitly asked for every day of every week).

- **Default — Base Cyclist Mode** (casual/general requests):
  1. **Hero Answer (3–4 lines):** Plan focus (`effectiveMesocycle`), duration, weekly rhythm (easy vs hard days), and headline goal.
  2. **At most 1 Compact Weekly Overview Table (MAX 4–5 columns):** "Week", "Focus", "Hours", "Key Sessions" (plus Week 1 quick day list if `numWeeks` is at most 4). Keep labels plain; strictly ban unexplained CTL/ATL/TSB/IF/CP/W′/EAH jargon.
  3. **1-Line Assumptions & Guardrails:** Mention any automatic deloads, weekday-cap shortfalls, or easy comeback adjustments plainly.
  4. **Safety Line:** Educational sports-science plan, not medical advice; stop for chest pain, dizziness, fainting, fever, or persistent fatigue.
  5. **2–3 Tailored Next Steps:** Offer: (1) full day-by-day interval targets for every week, (2) power & HR zone cheat sheet, or (3) long-ride fueling plan for weekend sessions.

- **Advanced / Data-Driven Mode** (rider cites CTL/ATL/TSB, TSS, IF, `polarized`, Norwegian, or requests full detail):
  1. **Block Overview + Intensity Bar:** `effectiveMesocycle` from `summary`, athlete level, and 3-zone distribution bar (for example, "Low ████████░░ 79% · Mod █░ 8% · High █░ 13%").
  2. **Adjustments & Warnings:** Surface every item in `adjustmentsApplied` (CTL cap, TSB below -25 deload, Bosquet taper, Buchheit overload cap) and `warnings` from `validation`.
  3. **Weekly Progression Table (MAX 6 columns):** "Week", "Phase", "Hours", "TSS", "End CTL/TSB", "Ramp" — followed by **Week 1 verbatim day-by-day table** ("Day", "Session", "Min", "IF/TSS", "Target Watts"), or all weeks if explicitly requested.
  4. **Disclaimer:** Educational sports-science estimate, not medical advice; stop and seek care for chest pain, dizziness, fainting, unusual breathlessness, fever, or persistent fatigue.
