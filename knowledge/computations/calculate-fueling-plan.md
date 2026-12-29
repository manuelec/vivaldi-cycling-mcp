---
type: Attested Computation
title: "Calculate Fueling Plan"
description: "Sanctioned deterministic carbohydrate, sweat, sodium, caffeine, GI risk, and EAH-capped hydration plan via the calculate_fueling_plan MCP tool."
tags: [mcp, cycling, fueling, hydration, nutrition, eah]
status: draft
runtime: mcp-vivaldi-cycling
parameters:
  - { name: durationMinutes, type: number, required: true }
  - { name: intensityFactor, type: number, required: false }
  - { name: avgPowerWatts, type: number, required: false }
  - { name: scenario, type: string, required: false }
  - { name: weightKg, type: number, required: true }
  - { name: choToleranceGPerH, type: number, required: false }
  - { name: tempC, type: number, required: false }
  - { name: humidityPct, type: number, required: false }
  - { name: altitudeM, type: number, required: false }
  - { name: sweatRateLPerH, type: number, required: false }
  - { name: sweatSodiumMgPerL, type: number, required: false }
  - { name: includeCaffeine, type: boolean, required: false }
  - { name: caffeineSensitivity, type: string, required: false }
generated: { by: "vivaldi-docs-agent/1.0", at: "2026-12-29T12:20:00Z" }
verified:
  - { by: "process:vivaldi-mcp-ci", at: "2026-12-29T12:20:00Z" }
sources:
  - id: jeukendrup-2014
    resource: https://doi.org/10.1007/s40279-014-0148-z
    title: "Jeukendrup (2014) - Carbohydrate intake during exercise"
  - id: podlogar-2022
    resource: https://doi.org/10.1007/s00421-022-05019-w
    title: "Podlogar et al. (2022) - Combined fructose-maltodextrin at 120 g/h vs 90 g/h"
  - id: rowlands-2015
    resource: https://doi.org/10.1007/s40279-015-0381-0
    title: "Rowlands et al. (2015) - Fructose-glucose composite carbohydrates critical review"
  - id: sawka-2007
    resource: https://doi.org/10.1249/mss.0b013e31802ca597
    title: "Sawka et al. (2007) - ACSM Position Stand: Exercise and fluid replacement"
  - id: hew-butler-2015
    resource: https://doi.org/10.1097/JSM.0000000000000221
    title: "Hew-Butler et al. (2015) - Third International EAH Consensus Statement"
  - id: baker-2017
    resource: https://doi.org/10.1007/s40279-017-0691-5
    title: "Baker (2017) - Sweating rate and sweat sodium concentration in athletes"
  - id: guest-2021
    resource: https://doi.org/10.1186/s12970-020-00383-4
    title: "Guest et al. (2021) - ISSN position stand: caffeine and exercise performance"
  - id: efsa-2015
    resource: https://doi.org/10.2903/j.efsa.2015.4102
    title: "EFSA NDA Panel (2015) - Scientific Opinion on the safety of caffeine"
x-vivaldi-mcp-tool: calculate_fueling_plan
x-vivaldi-surface: /physics/mcp
---

# Computation

```json
{
  "method": "tools/call",
  "params": {
    "name": "calculate_fueling_plan",
    "arguments": {
      "durationMinutes": 180,
      "weightKg": 72,
      "scenario": "gran_fondo",
      "tempC": 22,
      "humidityPct": 55
    }
  }
}
```

Runtime receipt attestation is not yet bundled (`attester` omitted per OKF v0.3 Section 10.2). Consumers must not present individual run outputs as cryptographically attested; automated verification covers this computation contract only (`machine-confirmed`).

Carbohydrate ratios draw on Jeukendrup (2014),[^jeukendrup-2014] Rowlands et al. (2015),[^rowlands-2015] and Podlogar et al. (2022),[^podlogar-2022] with monotonic GI distress risk scoring (moderated excess penalty when capped at declared gut tolerance). When optional `avgPowerWatts` (`40-1200 W`) is provided without an explicit `sweatRateLPerH`, sweat rate is estimated from metabolic heat production (`~22.5%` gross efficiency, `674 Wh/L` latent heat) adjusted for ambient temperature, humidity, and altitude; omitting `avgPowerWatts` retains the empirical mass/intensity/climate model. Fluid replacement and hard EAH ceiling (`min(950 mL/h, floor(0.85 * sweatRateMlPerH))`) follow Sawka et al. (2007)[^sawka-2007] and Hew-Butler et al. (2015).[^hew-butler-2015] Sweat sodium spread (`400-1,800 mg/L`) cites Baker (2017);[^baker-2017] caffeine guidance cites Guest et al. (2021)[^guest-2021] and EFSA (2015).[^efsa-2015] See [Fueling and EAH Safety](../concepts/fueling-and-eah-safety.md).

[^jeukendrup-2014]: Jeukendrup (2014), DOI 10.1007/s40279-014-0148-z
[^podlogar-2022]: Podlogar et al. (2022), DOI 10.1007/s00421-022-05019-w
[^rowlands-2015]: Rowlands et al. (2015), DOI 10.1007/s40279-015-0381-0
[^sawka-2007]: Sawka et al. (2007), DOI 10.1249/mss.0b013e31802ca597
[^hew-butler-2015]: Hew-Butler et al. (2015), DOI 10.1097/JSM.0000000000000221
[^baker-2017]: Baker (2017), DOI 10.1007/s40279-017-0691-5
[^guest-2021]: Guest et al. (2021), DOI 10.1186/s12970-020-00383-4
[^efsa-2015]: EFSA NDA Panel (2015), DOI 10.2903/j.efsa.2015.4102
