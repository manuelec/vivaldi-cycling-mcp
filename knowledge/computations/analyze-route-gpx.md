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
  - { name: climbPreset, type: string, required: false }
  - { name: environment, type: object, required: false }
  - { name: equipment, type: object, required: false }
  - { name: draftFactor, type: number, required: false }
  - { name: applyAltitudePhysiology, type: boolean, required: false }
  - { name: applyHeatPenalty, type: boolean, required: false }
  - { name: choToleranceGPerH, type: number, required: false }
generated: { by: "vivaldi-docs-agent/1.0", at: "2026-12-26T10:15:00Z" }
verified:
  - { by: "process:vivaldi-mcp-ci", at: "2026-12-26T10:15:00Z" }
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

Provide **either** `gpxXml` (`<= 2 MB` UTF-8 inside a `3 MB` HTTP JSON-RPC envelope) **or** `elevationProfile` (`distanceKm`, `elevationM` items), never both. Returns `routeSummary`, `climbs`, `fuelingEstimate` (coupled via distance-weighted mean elevation and modeled IF), `assumptionsUsed`, `defaultsApplied`, `sensitivityHints`, `safetyDisclaimer`, `privacyNote`, and `sourceUrl`. Climb pacing uses Skiba W' kinetics[^skiba-2012] and coupled fueling draws on Jeukendrup (2014).[^jeukendrup-2014]

See [Road Power and Atmosphere](../concepts/road-power-and-atmosphere.md) and [Fueling and EAH Safety](../concepts/fueling-and-eah-safety.md).

[^skiba-2012]: Skiba et al. (2012), DOI 10.1249/MSS.0b013e3182517a80
[^jeukendrup-2014]: Jeukendrup (2014), DOI 10.1007/s40279-014-0148-z
