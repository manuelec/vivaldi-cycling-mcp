---
type: Reference
title: "Periodization and PMC"
description: "Block-exact Coggan load metrics, Banister exponential PMC simulation, readiness deloads, taper rules, and weekday-cap shortfall reporting."
tags: [cycling, training-plan, periodization, pmc, tss]
status: draft
generated: { by: "vivaldi-docs-agent/1.0", at: "2026-12-26T10:15:00Z" }
verified:
  - { by: "process:vivaldi-mcp-ci", at: "2026-12-26T10:15:00Z" }
sources:
  - id: seiler-2010
    resource: https://doi.org/10.1123/ijspp.5.3.276
    title: "Seiler (2010) - What is best practice for training intensity and duration distribution in endurance athletes? (IJSPP 5(3):276-291)"
  - id: bosquet-2007
    resource: https://doi.org/10.1249/mss.0b013e31806010e0
    title: "Bosquet et al. (2007) - Effects of tapering on performance: a meta-analysis (MSSE 39(8):1358-1365)"
  - id: buchheit-2013a
    resource: https://doi.org/10.1007/s40279-013-0029-x
    title: "Buchheit & Laursen (2013a) - HIIT, solutions to the programming puzzle, Part I (Sports Med. 43:313-338)"
  - id: buchheit-2013b
    resource: https://doi.org/10.1007/s40279-013-0066-5
    title: "Buchheit & Laursen (2013b) - HIIT, solutions to the programming puzzle, Part II (Sports Med. 43(10):927-954)"
  - id: meeusen-2013
    resource: https://doi.org/10.1249/MSS.0b013e318279a10a
    title: "Meeusen et al. (2013) - Prevention, diagnosis, and treatment of the overtraining syndrome (MSSE 45(1):186-205)"
---

Every workout derives duration, Intensity Factor (`IF`), Training Stress Score (`TSS`), and 3-zone intensity distribution[^seiler-2010] directly from its structured interval blocks. Daily Performance Management Chart (PMC) projections apply Banister exponential time constants ($\tau_{\text{CTL}} = 42\ \text{d}$, $\tau_{\text{ATL}} = 7\ \text{d}$, $\text{TSB} = \text{CTL} - \text{ATL}$), with automatic endurance step-down targeting `CTL` ramp `<= +8.0/week` and validation warnings above `+8.5/week`.

Guardrails apply progressive 1-2 week tapers,[^bosquet-2007] cap VO₂max high-intensity overload blocks to 2-3 weeks before recovery,[^buchheit-2013a][^buchheit-2013b] enforce easy reintroduction after breaks,[^meeusen-2013] deload automatically at `TSB < -25`, and align workout hydration hints with the EAH ceiling (`min(950 mL/h, 85% sweat rate)`).

For plans, invoke [Generate Training Plan](../computations/generate-training-plan.md). Pair with [Calculate Cycling Physiology](../computations/calculate-cycling-physiology.md) (`mode: "zones"`) for power and heart-rate anchors.

[^seiler-2010]: Seiler (2010), DOI 10.1123/ijspp.5.3.276
[^bosquet-2007]: Bosquet et al. (2007), DOI 10.1249/mss.0b013e31806010e0
[^buchheit-2013a]: Buchheit & Laursen (2013a), DOI 10.1007/s40279-013-0029-x
[^buchheit-2013b]: Buchheit & Laursen (2013b), DOI 10.1007/s40279-013-0066-5
[^meeusen-2013]: Meeusen et al. (2013), DOI 10.1249/MSS.0b013e318279a10a
