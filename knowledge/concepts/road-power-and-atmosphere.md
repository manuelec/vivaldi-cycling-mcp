---
type: Reference
title: "Road Power and Atmosphere"
description: "Exact-trigonometry cycling force balance, humid ideal-gas air density at ambient altitude temperature, QFE station pressure, drafting, and Steadman heat proxy."
tags: [cycling, physics, aerodynamics, atmosphere, heat]
status: draft
generated: { by: "vivaldi-docs-agent/1.0", at: "2026-12-26T10:15:00Z" }
verified:
  - { by: "process:vivaldi-mcp-ci", at: "2026-12-26T10:15:00Z" }
sources:
  - id: alduchov-1996
    resource: https://doi.org/10.1175/1520-0450(1996)035<0601:IMFAOS>2.0.CO;2
    title: "Alduchov & Eskridge (1996) - Improved Magnus's form approximation of saturation vapor pressure (J. Appl. Meteor. 35:601-609)"
  - id: steadman-1984
    resource: https://doi.org/10.1175/1520-0450(1984)023<1674:AUSOAT>2.0.CO;2
    title: "Steadman (1984) - A universal scale of apparent temperature (J. Climate Appl. Meteor. 23(12):1674-1687)"
  - id: racinais-2015b
    resource: https://doi.org/10.1249/MSS.0000000000000428
    title: "Racinais et al. (2015b) - Effect of heat and heat acclimatization on cycling time trial performance and pacing (MSSE 47(3):601-606)"
  - id: ely-2007
    resource: https://doi.org/10.1249/mss.0b013e31802d3aba
    title: "Ely et al. (2007) - Impact of weather on marathon-running performance (MSSE 39(3):487-493)"
---

Vivaldi solves cycling velocity from pedal power using exact slope trigonometry ($\sin(\arctan g)$ and $\cos(\arctan g)$), $g_0 = 9.81\ \text{m/s}^2$, default drivetrain efficiency $\eta = 0.97$, and drafting multipliers applied exclusively to aerodynamic drag.

Humid air density treats `tempC` strictly as ambient temperature **at ride altitude** (avoiding sea-level lapse double-cooling). Saturation vapor pressure uses the improved Magnus-Tetens equation[^alduchov-1996] converted to Pascals. Optional `barometricPressureHpa` expects **QFE** (actual station air pressure at ride altitude), not sea-level-reduced QNH; passing QNH at `2,000 m` inflates air density by roughly `27%`.

Thermal power retention uses a shade apparent-temperature proxy inspired by Steadman (1984),[^steadman-1984] derating aerobic power by `0.5% / °C` above `24 °C` apparent temperature (capped at `-15%`). Heat acclimatization substantially mitigates real-world heat penalties,[^racinais-2015b] and thermal slowing grows progressively above neutral conditions.[^ely-2007]

For calculations, invoke [Optimize Climb Pacing](../computations/optimize-climb-pacing.md) or [Analyze Route GPX](../computations/analyze-route-gpx.md).

[^alduchov-1996]: Alduchov & Eskridge (1996), DOI 10.1175/1520-0450(1996)035<0601:IMFAOS>2.0.CO;2
[^steadman-1984]: Steadman (1984), DOI 10.1175/1520-0450(1984)023<1674:AUSOAT>2.0.CO;2
[^racinais-2015b]: Racinais et al. (2015b), DOI 10.1249/MSS.0000000000000428
[^ely-2007]: Ely et al. (2007), DOI 10.1249/mss.0b013e31802d3aba
