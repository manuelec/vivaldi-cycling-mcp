---
type: Reference
title: "W' Balance and Altitude"
description: "Exponential W' balance depletion/reconstitution model with Skiba recovery time constant, elite recovery caveats, and hypoxia-adjusted Critical Power."
tags: [cycling, physics, pacing, w-prime, altitude]
status: draft
generated: { by: "vivaldi-docs-agent/1.0", at: "2026-12-29T12:20:00Z" }
verified:
  - { by: "process:vivaldi-mcp-ci", at: "2026-12-29T12:20:00Z" }
sources:
  - id: skiba-2012
    resource: https://doi.org/10.1249/MSS.0b013e3182517a80
    title: "Skiba et al. (2012) - Modeling the expenditure and reconstitution of work capacity above critical power (MSSE 44(8):1526-1532)"
  - id: skiba-2015
    resource: https://doi.org/10.1007/s00421-014-3050-3
    title: "Skiba et al. (2015) - Intramuscular determinants of the ability to recover work capacity above critical power (EJAP)"
  - id: bartram-2018
    resource: https://doi.org/10.1123/ijspp.2017-0034
    title: "Bartram et al. (2018) - Accuracy of W' recovery kinetics in high performance cyclists (IJSPP 13(6):724-728)"
  - id: shearman-2016
    resource: https://doi.org/10.1249/MSS.0000000000000794
    title: "Shearman et al. (2016) - Modeling intermittent cycling performance in hypoxia using the critical power concept (MSSE 48(3):527-535, PMID 26460632)"
  - id: wehrlin-2006
    resource: https://doi.org/10.1007/s00421-005-0081-9
    title: "Wehrlin & Hallén (2006) - Linear decrease in VO2max and performance with increasing altitude (EJAP 96:404-412)"
  - id: bassett-1999
    resource: https://doi.org/10.1097/00005768-199911000-00025
    title: "Bassett et al. (1999) - Comparing cycling world hour records, 1967-1996 (MSSE 31(11):1665-1676)"
---

Above Critical Power (`CP`), finite work capacity $W'$ (Joules) depletes linearly as $(P - \text{CP})\Delta t$. Below `CP`, `WPrimeBalance` applies exponential reconstitution using the Skiba recovery time constant $\tau = 546\,e^{-0.01\,(\text{CP} - P)} + 316\ \text{s}$.[^skiba-2012] Non-finite or non-positive durations are ignored to prevent `NaN` propagation.

Recovery speed varies substantially across athletes due to intramuscular factors such as carnosine content.[^skiba-2015] Standard Skiba kinetics can also underpredict recovery rate in elite cyclists, making default predictions conservative for high-performance riders.[^bartram-2018]

Above `300 m`, hypobaric hypoxia reduces aerobic `CP` (`6.3% / 1,000 m` unacclimatized, floor `0.55`; `4.0% / 1,000 m` acclimatized, floor `0.65`)[^wehrlin-2006][^bassett-1999] while leaving $W'$ unchanged.[^shearman-2016] Dynamic programming (`max_effort`) enforces a hard `2,000 J` reserve floor. Sub-threshold climb tiers scale with `rideContext`: `solo_training` maps `comfort` to aerobic endurance (`~65–75%` effective `CP`) and `tempo` to structured tempo/sweet spot (`~76–87%` effective `CP`), while `group_granfondo` and `competitive_race` retain higher sportive/race climb bands (`~75–82%` and `~80–95%` effective `CP`) with strict ordering `comfort < tempo < race < max_effort`.

For pacing outputs, invoke [Optimize Climb Pacing](../computations/optimize-climb-pacing.md) rather than computing estimates manually.

[^skiba-2012]: Skiba et al. (2012), DOI 10.1249/MSS.0b013e3182517a80
[^skiba-2015]: Skiba et al. (2015), DOI 10.1007/s00421-014-3050-3
[^bartram-2018]: Bartram et al. (2018), DOI 10.1123/ijspp.2017-0034
[^shearman-2016]: Shearman et al. (2016), DOI 10.1249/MSS.0000000000000794 · PMID 26460632
[^wehrlin-2006]: Wehrlin & Hallén (2006), DOI 10.1007/s00421-005-0081-9
[^bassett-1999]: Bassett et al. (1999), DOI 10.1097/00005768-199911000-00025
