# Training Plan Intake, Enums, and Debugging

## Valid Enums

- `mesocycleType`: `base_building`, `polarized`, `pyramidal`, `threshold_development`, `norwegian_subthreshold`, `vo2max_block`, `race_specific`, `peak_taper`, `sprint_power`, `maintenance`, `granfondo_prep`
- `readinessState`: `normal`, `fatigued`, `returning_from_break`, `off_season_transition`
- `riderProfile`: `all_rounder`, `climber`, `sprinter`, `time_trialist`, `puncheur`, `gravel`
- `preferredLongDay`: `saturday`, `sunday`

## Unit Conversions

- Mass: lb × 0.453592 = kg
- Distance (for target race notes): mi × 1.60934 = km

## Minimal Valid Payload Example

    {
      "athlete": { "ftpWatts": 260, "weightKg": 72 },
      "goal": {
        "mesocycleType": "polarized",
        "numWeeks": 4,
        "mode": "hours",
        "weeklyHours": 8
      },
      "schedule": {
        "availableDays": [true, false, true, false, true, true, true],
        "maxSessionMinutesByDay": [75, null, 75, null, 60, null, null]
      }
    }

## Validation and Debugging Loop

1. **-32602 / unknown-key error:** Check allowed keys in the error text. Common fixes: `ftpWatts` (not ftp), `availableDays` (7 booleans, Monday through Sunday, not `daysPerWeek`), and supply only `weeklyHours` (for `mode: "hours"`) or `weeklyTss` (for `mode: "tss"`).
2. **Volume shortfall warning (`actualMinutes` below `targetMinutes`):** Explain how `maxSessionMinutesByDay` or limited `availableDays` constrained weekly load; offer either higher weekend/weekday caps or a lower target.
3. **CTL ramp warning (above +8.5/week):** Automatic endurance step-down targets at most +8.0/week; flag remaining spikes honestly (especially after recovery weeks or with low initial CTL).
4. **Unexpected workout substitution:** Check `adjustmentsApplied` for beginner caps, TSB below -25 deloads, `returning_from_break` easy reintroduction, or `off_season_transition`.
5. **Limiter handoff from `cycling-performance-analysis`:** Map diagnosed bottlenecks cleanly — sustained climb W/kg (`threshold_development` or `pyramidal`), punch/surges (`vo2max_block` or `race_specific`), 2 h+ durability/base (`granfondo_prep`, `base_building`, or `polarized`), or acute overload (`readinessState: "fatigued"`).
6. **Single-ride training handoff (*"allenamento domani"*):** If a rider asks how to pace ONE upcoming training route/GPX (rather than a 1–12 week plan), do not generate a multi-week schedule or a 4-tier race table — route to `cycling-race-pacing` with `rideContext: "solo_training"`, `intent: "comfort"` (Z2 endurance) or `"tempo"` (climbing work), paired with `calculate_cycling_physiology` (`mode: "zones"`), and omit `max_effort`.
