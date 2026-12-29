---
type: Attested Computation
title: "Optimize Climb Pacing"
description: "Sanctioned deterministic physics and W'-balance pacing computation for one or more climbs via the optimize_climb_pacing MCP tool."
tags: [mcp, cycling, pacing, climbs, physics]
status: draft
runtime: mcp-vivaldi-cycling
parameters:
  - { name: climbs, type: array, required: false }
  - { name: name, type: string, required: false }
  - { name: lengthKm, type: number, required: false }
  - { name: gainM, type: number, required: false }
  - { name: avgGradientPct, type: number, required: false }
  - { name: startElevationM, type: number, required: false }
  - { name: athlete, type: object, required: true }
  - { name: intent, type: string, required: false }
  - { name: rideContext, type: string, required: false }
  - { name: environment, type: object, required: false }
  - { name: equipment, type: object, required: false }
  - { name: draftFactor, type: number, required: false }
  - { name: applyAltitudePhysiology, type: boolean, required: false }
  - { name: applyHeatPenalty, type: boolean, required: false }
  - { name: totalDistanceKm, type: number, required: false }
generated: { by: "vivaldi-docs-agent/1.0", at: "2026-12-29T23:10:00Z" }
verified:
  - { by: "process:vivaldi-mcp-ci", at: "2026-12-29T23:10:00Z" }
sources:
  - id: alduchov-1996
    resource: https://doi.org/10.1175/1520-0450(1996)035<0601:IMFAOS>2.0.CO;2
    title: "Alduchov & Eskridge (1996) - Improved Magnus's form approximation of saturation vapor pressure"
  - id: wehrlin-2006
    resource: https://doi.org/10.1007/s00421-005-0081-9
    title: "Wehrlin & Hallén (2006) - Linear decrease in VO2max and performance with increasing altitude"
  - id: bassett-1999
    resource: https://doi.org/10.1097/00005768-199911000-00025
    title: "Bassett et al. (1999) - Comparing cycling world hour records, 1967-1996"
  - id: skiba-2012
    resource: https://doi.org/10.1249/MSS.0b013e3182517a80
    title: "Skiba et al. (2012) - Modeling the expenditure and reconstitution of work capacity above critical power"
  - id: racinais-2015b
    resource: https://doi.org/10.1249/MSS.0000000000000428
    title: "Racinais et al. (2015b) - Effect of heat and heat acclimatization on cycling time trial performance and pacing"
x-vivaldi-mcp-tool: optimize_climb_pacing
x-vivaldi-surface: /physics/mcp
---

# Computation

```json
{
  "method": "tools/call",
  "params": {
    "name": "optimize_climb_pacing",
    "arguments": {
      "athlete": { "ftpWatts": 260, "weightKg": 72 },
      "lengthKm": 5.5,
      "gainM": 380,
      "startElevationM": 140
    }
  }
}
```

Runtime receipt attestation is not yet bundled (`attester` omitted per OKF v0.3 Section 10.2). Consumers must not present individual run outputs as cryptographically attested; automated verification covers this computation contract only (`machine-confirmed`).

Pass `environment.tempC` as ambient temperature at ride altitude, `environment.barometricPressureHpa` as QFE station pressure (omit if unsure), and optional `environment.acclimatized` (`false` default non-acclimatized `~6.3%/1,000 m` above `300 m`; `true` models 2–3+ weeks altitude-camp adaptation at `~4.0%/1,000 m` above `300 m`, floor `0.65`). Omit `avgGradientPct` when `lengthKm` and `gainM` are exact (`avgGradientPct` values within `±0.15 pp` snap automatically to `gainM / (lengthKm * 10)` for exact energy conservation and `0 s` parity with `climb_vam`). Sea-level `CP` is scaled to altitude/heat-adjusted `effectiveCpW` per climb (`assumptionsUsed` notes this explicitly so callers recompute when athlete `FTP`/`CP`/`W'` changes). Optional `rideContext` (`solo_training` default `1.00`, `group_granfondo` `0.82`, `competitive_race` `0.75`) sets default aerodynamic drafting with gradient-relaxed climb drafting (`3.0% -> 6.5%` taper to `1.00` solo) when `draftFactor` is omitted (an explicit `draftFactor` takes precedence and stays unrelaxed), and calibrates `comfort` (`~65-75%` effective `CP` aerobic endurance in `solo_training`; `~75-80%` steady sportive endurance in `group_granfondo`/`competitive_race`) and `tempo` (`~76-87%` effective `CP` in `solo_training`; `~80-95%` in events). On routes spanning `> 30 km`, positive headwind (`windMs > 0` with positive yaw projection) emits an explicit constant-headwind assumption note for loop courses. When `equipment.cdaM2` is omitted, preset `CdA` scales allometrically with rider mass by `(weightKg / 70)^0.4` (clamped `[0.85, 1.18]`, exact `1.000` at `70 kg`). A single call already returns all four climb effort tiers (`comfort`, `tempo`, `race`, `max_effort`) inside `climbs[].efforts` and `climbs[].raceReserve`; `intent` selects which tier drives headline `recommendedTargetW`, `totalTimeSec` (equal to `totalClimbTimeSec`), optional non-climb transit, and `sensitivityHints`. Each climb item also includes `climbs[].pacingSplits` (3 equal-distance elevation/gradient-coupled sectors `lower`/`middle`/`upper` for climbs `>= 1.5 km`, or `full` `< 1.5 km`, scaling `targetPowerW` and `singleClimbMaxEffortW` proportionally to each sector's `localEffectiveCpW` so high-altitude climbs naturally taper power downward as elevation rises), `climbs[].tierGuidance` (`singleClimbTtOrPr` using `max_effort` with `>= 2,000 J` summit W′ reserve, `steadyAerobicThreshold` at `100%` altitude/heat-adjusted `effectiveCpW`, and `multiClimbGranfondo` using `race` to conserve W′ across multi-climb events), `endElevationM`, `workKj`, and optional `startKm`/`endKm` when supplied; supply `totalDistanceKm` on multi-climb routes to also receive `estimatedNonClimbDistanceKm`, `estimatedNonClimbTimeSec`, and `estimatedTotalRouteTimeSec` (harmonized with `rideContext` and `intent`). See [Road Power and Atmosphere](../concepts/road-power-and-atmosphere.md) and [W' Balance and Altitude](../concepts/w-prime-and-altitude.md).

Humid air density draws on Alduchov & Eskridge (1996),[^alduchov-1996] altitude CP decrement draws on Wehrlin & Hallén (2006)[^wehrlin-2006] and Bassett et al. (1999),[^bassett-1999] W' recovery follows Skiba et al. (2012),[^skiba-2012] and heat context cites Racinais et al. (2015b).[^racinais-2015b]

[^alduchov-1996]: Alduchov & Eskridge (1996), DOI 10.1175/1520-0450(1996)035<0601:IMFAOS>2.0.CO;2
[^wehrlin-2006]: Wehrlin & Hallén (2006), DOI 10.1007/s00421-005-0081-9
[^bassett-1999]: Bassett et al. (1999), DOI 10.1097/00005768-199911000-00025
[^skiba-2012]: Skiba et al. (2012), DOI 10.1249/MSS.0b013e3182517a80
[^racinais-2015b]: Racinais et al. (2015b), DOI 10.1249/MSS.0000000000000428
