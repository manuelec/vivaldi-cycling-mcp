---
type: Attested Computation
title: "Analyze Route GPX"
description: "Sanctioned stateless GPX/elevation-profile parsing, climb detection, W'-balance pacing, and route-coupled fueling estimate via the analyze_route_gpx MCP tool."
tags: [mcp, cycling, gpx, pacing, fueling]
status: draft
runtime: mcp-vivaldi-cycling
parameters:
  - { name: gpxXml, type: string, required: false }
  - { name: elevationProfile, type: array, required: false }
  - { name: athlete, type: object, required: true }
  - { name: intent, type: string, required: false }
  - { name: rideContext, type: string, required: false }
  - { name: climbPreset, type: string, required: false }
  - { name: environment, type: object, required: false }
  - { name: equipment, type: object, required: false }
  - { name: draftFactor, type: number, required: false }
  - { name: applyAltitudePhysiology, type: boolean, required: false }
  - { name: applyHeatPenalty, type: boolean, required: false }
  - { name: choToleranceGPerH, type: number, required: false }
generated: { by: "vivaldi-docs-agent/1.0", at: "2026-12-29T23:10:00Z" }
verified:
  - { by: "process:vivaldi-mcp-ci", at: "2026-12-29T23:10:00Z" }
sources:
  - id: skiba-2012
    resource: https://doi.org/10.1249/MSS.0b013e3182517a80
    title: "Skiba et al. (2012) - Modeling the expenditure and reconstitution of work capacity above critical power"
  - id: jeukendrup-2014
    resource: https://doi.org/10.1007/s40279-014-0148-z
    title: "Jeukendrup (2014) - A step towards personalized sports nutrition: carbohydrate intake during exercise"
x-vivaldi-mcp-tool: analyze_route_gpx
x-vivaldi-surface: /physics/mcp
---

# Computation

```json
{
  "method": "tools/call",
  "params": {
    "name": "analyze_route_gpx",
    "arguments": {
      "elevationProfile": [
        { "distanceKm": 0, "elevationM": 200 },
        { "distanceKm": 10, "elevationM": 850 }
      ],
      "athlete": { "ftpWatts": 260, "weightKg": 72 }
    }
  }
}
```

Runtime receipt attestation is not yet bundled (`attester` omitted per OKF v0.3 Section 10.2). Consumers must not present individual run outputs as cryptographically attested; automated verification covers this computation contract only (`machine-confirmed`).

Provide **either** `gpxXml` (`<= 2 MB` UTF-8 inside a `3 MB` HTTP JSON-RPC envelope) **or** `elevationProfile` (`distanceKm`, `elevationM` items — including elevation/distance tracks extracted from `.fit`/`.tcx` files, typically `300-1,200` points, for automatic climb detection and full-route benchmarking), never both. Optional `environment.acclimatized` (`false` default non-acclimatized `~6.3%/1,000 m` above `300 m`; `true` models 2–3+ weeks altitude-camp adaptation at `~4.0%/1,000 m`, floor `0.65`) applies uniformly across detected climbs and non-climb high-altitude segments. Optional `rideContext` (`solo_training` default, `group_granfondo`, `competitive_race`) sets default drafting (`1.00`, `0.82`, `0.75` with gradient-relaxed climb drafting from `3.0%` to `6.5%`), context-aware `comfort`/`tempo` climb bands (`~65-75%` / `~76-87%` effective `CP` in `solo_training`; `~75-80%` / `~80-95%` in `group_granfondo`/`competitive_race`), continuous grade-binned non-climb power curves with gentle durability drift (`>2 h`), technical descent cornering/speed caps, and 4th-power terrain NP combined with surge VI in quadrature; an explicit `draftFactor` takes precedence and stays unrelaxed, and preset `CdA` scales allometrically by `(weightKg / 70)^0.4` (`[0.85, 1.18]`) when `equipment.cdaM2` is omitted. On routes `> 30 km`, positive headwind emits an explicit constant-headwind assumption note. A single call returns all four climb effort tiers (`comfort`, `tempo`, `race`, `max_effort`) in `climbs[].efforts` and `climbs[].raceReserve` for every detected climb, while `intent` governs full-route `routeSummary` pacing/speed/work and `fuelingEstimate`. Returns `routeSummary` (including `rideContext` and `estimatedAvgPowerW`), `climbs` (each including `endElevationM`, `workKj`, `startKm`, `endKm`, terrain- and elevation-coupled 3-sector `pacingSplits` across `lower`/`middle`/`upper` thirds sampled from the smoothed elevation track for climbs `>= 1.5 km` or `full` `< 1.5 km`, and `tierGuidance` distinguishing `singleClimbTtOrPr` `max_effort`, `steadyAerobicThreshold` `100% effectiveCpW`, and `multiClimbGranfondo` `race`), `routeQualityWarnings` (flagging `>=1.0 km` climbs at `>=15.0%` as genuine extreme paved walls or router switchback cuts, plus DEM elevation jitter), `fuelingEstimate` (automatically forwarding `estimatedAvgPowerW` into metabolic-heat sweat modeling and exposing `scenario`, `intensityFactor`, and `eahSafetyCapMlPerH` for exact cross-tool parity with `calculate_fueling_plan`), `assumptionsUsed`, `defaultsApplied`, `sensitivityHints`, `safetyDisclaimer`, `privacyNote`, and `sourceUrl`. Climb pacing uses Skiba W' kinetics[^skiba-2012] and coupled fueling draws on Jeukendrup (2014).[^jeukendrup-2014]

See [Road Power and Atmosphere](../concepts/road-power-and-atmosphere.md) and [Fueling and EAH Safety](../concepts/fueling-and-eah-safety.md).

[^skiba-2012]: Skiba et al. (2012), DOI 10.1249/MSS.0b013e3182517a80
[^jeukendrup-2014]: Jeukendrup (2014), DOI 10.1007/s40279-014-0148-z
