---
type: Attested Computation
title: "Calculate Cycling Physiology"
description: "Sanctioned six-mode physiology calculator (zones, climb_vam, cp_wprime, substrate_fatmax, load_tss, altitude_adjustment) via the calculate_cycling_physiology MCP tool."
tags: [mcp, cycling, physiology, zones, cp-wprime, tss]
status: draft
runtime: mcp-vivaldi-cycling
parameters:
  - { name: mode, type: string, required: true }
  - { name: ftpWatts, type: number, required: false }
  - { name: hrMax, type: number, required: false }
  - { name: hrRest, type: number, required: false }
  - { name: lthr, type: number, required: false }
  - { name: age, type: integer, required: false }
  - { name: lengthKm, type: number, required: false }
  - { name: gainM, type: number, required: false }
  - { name: timeMinutes, type: number, required: false }
  - { name: powerWatts, type: number, required: false }
  - { name: weightKg, type: number, required: false }
  - { name: bikeProfile, type: string, required: false }
  - { name: roadSurface, type: string, required: false }
  - { name: bikeMassKg, type: number, required: false }
  - { name: gearMassKg, type: number, required: false }
  - { name: waterMassKg, type: number, required: false }
  - { name: cdaM2, type: number, required: false }
  - { name: crr, type: number, required: false }
  - { name: tempC, type: number, required: false }
  - { name: altitudeM, type: number, required: false }
  - { name: startElevationM, type: number, required: false }
  - { name: humidityPct, type: number, required: false }
  - { name: windMs, type: number, required: false }
  - { name: draftFactor, type: number, required: false }
  - { name: drivetrainEff, type: number, required: false }
  - { name: applyAltitudePhysiology, type: boolean, required: false }
  - { name: applyHeatPenalty, type: boolean, required: false }
  - { name: cpWatts, type: number, required: false }
  - { name: wPrimeJ, type: number, required: false }
  - { name: efforts, type: array, required: false }
  - { name: model, type: string, required: false }
  - { name: effortSource, type: string, required: false }
  - { name: knownFtpWatts, type: number, required: false }
  - { name: knownCpWatts, type: number, required: false }
  - { name: vo2maxMlKgMin, type: number, required: false }
  - { name: profile, type: string, required: false }
  - { name: sex, type: string, required: false }
  - { name: fedState, type: string, required: false }
  - { name: movingTimeSec, type: number, required: false }
  - { name: avgWatts, type: number, required: false }
  - { name: normalizedPowerWatts, type: number, required: false }
  - { name: wattsSamples, type: array, required: false }
  - { name: avgHr, type: number, required: false }
  - { name: maxHr, type: number, required: false }
  - { name: acclimatized, type: boolean, required: false }
generated: { by: "vivaldi-docs-agent/1.0", at: "2026-12-31T19:15:00Z" }
verified:
  - { by: "process:vivaldi-mcp-ci", at: "2026-12-31T19:15:00Z" }
sources:
  - id: morton-1996
    resource: https://doi.org/10.1080/00140139608964484
    title: "Morton (1996) - A 3-parameter critical power model"
  - id: jeukendrup-wallis-2005
    resource: https://doi.org/10.1055/s-2004-830512
    title: "Jeukendrup & Wallis (2005) - Measurement of substrate oxidation during exercise"
  - id: cheneviere-2009
    resource: https://doi.org/10.1249/MSS.0b013e31819e2f91
    title: "Chenevière et al. (2009) - Mathematical model to describe fat oxidation kinetics"
  - id: achten-2003
    resource: https://doi.org/10.1080/02640410310001641403
    title: "Achten & Jeukendrup (2003) - Pre-exercise carbohydrate feedings and Fatmax"
  - id: tanaka-2001
    resource: https://doi.org/10.1016/s0735-1097(00)01054-8
    title: "Tanaka et al. (2001) - Age-predicted maximal heart rate revisited"
  - id: wehrlin-2006
    resource: https://doi.org/10.1007/s00421-005-0081-9
    title: "Wehrlin & Hallén (2006) - Linear decrease in VO2max and performance with increasing altitude"
x-vivaldi-mcp-tool: calculate_cycling_physiology
x-vivaldi-surface: /physics/mcp
---

# Computation

```json
{
  "method": "tools/call",
  "params": {
    "name": "calculate_cycling_physiology",
    "arguments": {
      "mode": "zones",
      "ftpWatts": 260
    }
  }
}
```

Runtime receipt attestation is not yet bundled (`attester` omitted per OKF v0.3 Section 10.2). Consumers must not present individual run outputs as cryptographically attested; automated verification covers this computation contract only (`machine-confirmed`).

The input schema combines root `required: ["mode"]` and all `45` described top-level `properties` (Draft 2020-12 envelope) conjunctively with a 6-branch strict `oneOf` (`additionalProperties: false`) discriminated on `mode`: `zones` (Tanaka HRmax[^tanaka-2001], Coggan 7-zone power, LTHR, Karvonen), `climb_vam` (bidirectional solver — inverse required watts and altitude/heat CP/W' feasibility for a target `timeMinutes`, or time from `powerWatts` — with allometric body-mass `CdA` scaling `(weightKg / 70)^0.4` when `cdaM2` is omitted, decoupled `waterMassKg`, and optional `applyHeatPenalty`, `applyAltitudePhysiology`, and `acclimatized` (`false` default `~6.3%/1,000 m` vs `true` altitude-camp adaptation `~4.0%/1,000 m` above `300 m`, floor `0.65`)), `cp_wprime` (power-space 2P hyperbolic optimal over `2–20 min` fresh maximal trials and bounded Morton 3P;[^morton-1996] accepts optional `effortSource` (`"fresh_exhaustive_tests"` default vs `"single_ride_or_race"`), `knownFtpWatts`, and `knownCpWatts`; enforces an anti-double-discount `estimatedFtpWatts` floor (`>= max(round(cp * 0.96), 0.95 * P_20m, P_60m)` with `doNotApplyAdditional095Discount: true`), sets `isLowerBoundOnly` and `lowerBoundGuidance` so single-ride/race peaks never downgrade a higher declared FTP/CP, returns `canonical2To30MinFit` on `2p` when `> 30 min` efforts accompany `>= 2` clean `2–30 min` points, always returns `recommendedPacingBaseline` enforcing physiological `cpWatts >= ftpWatts` for forward pacing even without prior declared baselines, emits caveats for `R² < 0.90` / `SEE > 15 W` and `> 30 min` mass-start race intervals, and labels `durability2hEstimate` as a theoretical Clark et al. 2018 literature projection rather than a ride measurement; omni-domain `OmPD` is roadmap-only and not implemented in v1.x), `substrate_fatmax` (Jeukendrup & Wallis stoichiometry,[^jeukendrup-wallis-2005] Chenevière SIN curve,[^cheneviere-2009] fed-state shift[^achten-2003]), `load_tss` (canonical 30-sample NP from 1 Hz `wattsSamples`, optional pre-computed `normalizedPowerWatts` (`0..2500 W`) when streaming full `wattsSamples` is impractical, or `avgWatts` fallback, returning `variabilityIndex` and `MAX_TSS = 700` clamping), and `altitude_adjustment`.[^wehrlin-2006]

See [Physiology and Performance Analysis](../concepts/physiology-and-performance-analysis.md), [W' Balance and Altitude](../concepts/w-prime-and-altitude.md), and [Periodization and PMC](../concepts/periodization-and-pmc.md).

[^morton-1996]: Morton (1996), DOI 10.1080/00140139608964484
[^jeukendrup-wallis-2005]: Jeukendrup & Wallis (2005), DOI 10.1055/s-2004-830512
[^cheneviere-2009]: Chenevière et al. (2009), DOI 10.1249/MSS.0b013e31819e2f91
[^achten-2003]: Achten & Jeukendrup (2003), DOI 10.1080/02640410310001641403
[^tanaka-2001]: Tanaka et al. (2001), DOI 10.1016/s0735-1097(00)01054-8
[^wehrlin-2006]: Wehrlin & Hallén (2006), DOI 10.1007/s00421-005-0081-9
