---
name: cycling-race-pacing
description: >-
  Use this skill when a cyclist asks how hard to push or how long it will take
  to ride a climb, mountain pass, sportive, granfondo, road race, or GPX route,
  including casual Italian or English phrasing ("a quanti watt salgo lo
  Stelvio?", "how do I pace this hill?", "analyze my .gpx", "quanto tempo ci
  metto su questa salita?", "headwind/altitude time"). Calls optimize_climb_pacing,
  analyze_route_gpx, and chains calculate_fueling_plan for rides >= 75 min.
license: Apache-2.0
metadata:
  author: Vivaldi Cycling
  version: "1.0.0"
---

# Cycling Race and Climb Pacing

Produce deterministic, W′-aware pacing plans using `optimize_climb_pacing` and `analyze_route_gpx`.

## Progressive Disclosure References

- Read `references/presets-and-errors.md` if you need exact `CdA`/`Crr`/drivetrain/draft presets, imperial-to-metric conversion factors, or error-recovery steps for `-32602`, `413`, `max_effort: null`, or GPX parse failures.

## When NOT to Use This Skill

- Do not call pacing tools for non-cycling sports, live race results/timing, event calendars, or medical clearance questions (chest pain, dizziness, acute illness).
- If the user asks only *what to eat/drink*, switch to `endurance-fueling`. If they ask for a *multi-week training schedule*, switch to `cycling-training-plan`.

## Workflow Checklist

1. [ ] **Convert units to metric** (`mi`, `ft`, `lb`, `°F`, `mph`) before calling tools and state conversions explicitly. (Read `references/presets-and-errors.md` if converting.)
2. [ ] **Sanity-check inputs:** flag implausible W/kg (`> 6.5 W/kg` for a beginner), `avgGradientPct` mismatching `gainM / (lengthKm * 1000) * 100`, or `startElevationM + gainM > 4,500 m`.
3. [ ] **Clarify Tier 1/2 unknowns (at most 1 short batch)** if the user wants a race-day plan: `ftpWatts`, `weightKg`, altitude, **ambient `tempC` at ride altitude** (not sea level), wind, road surface, bike profile, and drafting. If they asked for a fast estimate, call immediately with defaults.
4. [ ] **Select the right tool:**
   - No GPX: `optimize_climb_pacing` (pass `totalDistanceKm` on multi-climb routes so transit time is estimated).
   - GPX XML (`<= 2 MB` UTF-8) in chat: `analyze_route_gpx`.
   - Large GPX (`> 30 KB`) with local file access: extract 300-1,500 `{ distanceKm, elevationM }` points into `elevationProfile`.
   - Missing `CP`/`W′` or bidirectional time/watts lookup: `calculate_cycling_physiology` first.
5. [ ] **Validate output before answering:** confirm `defaultsApplied`, `applyAltitudePhysiology`, `applyHeatPenalty`, `sensitivityHints`, and W′ reserve (`raceReserve` %). On `-32602` / `isError: true`, fix the reported field and retry once.
6. [ ] **Chain fueling for rides `>= 75 min`:** pass `Math.round((estimatedTotalRouteTimeSec ?? totalTimeSec) / 60)` into `calculate_fueling_plan.durationMinutes` (never climb-only `totalTimeSec` on multi-climb routes).

## Gotchas

- **`totalTimeSec` is climb-only on multi-climb inputs:** Always use `estimatedTotalRouteTimeSec` when present for total ride duration and fueling handoff.
- **`barometricPressureHpa` is QFE, not QNH:** QFE is actual station pressure at ride altitude. Passing sea-level-reduced QNH at `2,000 m` inflates air density by roughly `+27%`. Omit if unsure.
- **`waterMassKg` is decoupled from `gearMassKg`:** Passing `gearMassKg` without `waterMassKg` keeps the `1.2 kg` water default. Pass `waterMassKg: 0` only if combined.
- **VAM-only times are not W′-optimized pacing:** Label heuristic VAM estimates separately and never present them as `optimize_climb_pacing` output.
- **Temperature is at ride altitude:** Do not subtract a sea-level lapse rate before calling tools.

## Output Template

Present concisely in the user's language:
- **Summary:** Climb/route, intent, target watts (`W` and `W/kg`), estimated time, remaining `W′` reserve (`%`), and `effectiveCpW` (if altitude/heat adjusted).
- **Effort Tiers Table:** `comfort` / `tempo` / `race` / `max_effort` (note clearly if `max_effort` is `null`).
- **Assumptions & Defaults Used:** Key items from `defaultsApplied`, `applyAltitudePhysiology`, `applyHeatPenalty`, and top 1-2 `sensitivityHints`.
- **Fueling Handoff (if `>= 75 min`):** Total duration chained into `calculate_fueling_plan`, EAH-safe fluid cap, and carbs/h.
- **Disclaimer:** Educational sports-science estimate, not medical advice; stop and seek care for chest pain, dizziness, fainting, confusion, vomiting, or fever.
