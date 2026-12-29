---
type: Attested Computation
title: "Generate Training Plan"
description: "Sanctioned deterministic periodized cycling training-plan generator with readiness adjustments and 10-invariant validation via the generate_training_plan MCP tool."
tags: [mcp, cycling, training-plan, periodization, tss]
status: draft
runtime: mcp-vivaldi-cycling
parameters:
  - { name: athlete, type: object, required: true }
  - { name: goal, type: object, required: true }
  - { name: schedule, type: object, required: true }
generated: { by: "vivaldi-docs-agent/1.0", at: "2026-12-29T07:35:00Z" }
verified:
  - { by: "process:vivaldi-mcp-ci", at: "2026-12-29T07:35:00Z" }
sources:
  - id: seiler-2010
    resource: https://doi.org/10.1123/ijspp.5.3.276
    title: "Seiler (2010) - Training intensity and duration distribution in endurance athletes"
  - id: bosquet-2007
    resource: https://doi.org/10.1249/mss.0b013e31806010e0
    title: "Bosquet et al. (2007) - Effects of tapering on performance: a meta-analysis"
  - id: buchheit-2013a
    resource: https://doi.org/10.1007/s40279-013-0029-x
    title: "Buchheit & Laursen (2013a) - HIIT, solutions to the programming puzzle, Part I"
  - id: meeusen-2013
    resource: https://doi.org/10.1249/MSS.0b013e318279a10a
    title: "Meeusen et al. (2013) - Prevention, diagnosis, and treatment of the overtraining syndrome"
  - id: vivaldi-training-plan-src
    resource: https://github.com/manuelec/vivaldi-cycling-mcp/blob/main/src/trainingPlan.ts
    title: "Vivaldi Cycling MCP - src/trainingPlan.ts"
x-vivaldi-mcp-tool: generate_training_plan
x-vivaldi-surface: /physics/mcp, /training/mcp
---

# Computation

```json
{
  "method": "tools/call",
  "params": {
    "name": "generate_training_plan",
    "arguments": {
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
  }
}
```

Runtime receipt attestation is not yet bundled (`attester` omitted per OKF v0.3 Section 10.2). Consumers must not present individual run outputs as cryptographically attested; automated verification covers this computation contract only (`machine-confirmed`).

Returns `summary` (including `effectiveMesocycle`), `weeks`, `adjustmentsApplied`, `validation` (10 invariants and shortfall warnings), `assumptionsUsed`, `defaultsApplied`, `safetyDisclaimer`, and `sourceUrl`. Periodization rules reference Seiler (2010),[^seiler-2010] Bosquet et al. (2007),[^bosquet-2007] Buchheit & Laursen (2013a),[^buchheit-2013a] and Meeusen et al. (2013),[^meeusen-2013] implemented canonically in `src/trainingPlan.ts`.[^vivaldi-training-plan-src]

See [Periodization and PMC](../concepts/periodization-and-pmc.md).

[^seiler-2010]: Seiler (2010), DOI 10.1123/ijspp.5.3.276
[^bosquet-2007]: Bosquet et al. (2007), DOI 10.1249/mss.0b013e31806010e0
[^buchheit-2013a]: Buchheit & Laursen (2013a), DOI 10.1007/s40279-013-0029-x
[^meeusen-2013]: Meeusen et al. (2013), DOI 10.1249/MSS.0b013e318279a10a
[^vivaldi-training-plan-src]: Vivaldi Cycling MCP src/trainingPlan.ts
