---
type: Reference
title: "Physiology and Performance Analysis"
description: "Power and heart-rate zone anchors, power-space Critical Power and W' modeling, durability drift, FatMax substrate oxidation, canonical Normalized Power/TSS/hrTSS load scoring, and model-vs-actual ride review."
tags: [cycling, physiology, performance-analysis, zones, cp-wprime, fatmax, tss]
status: draft
generated: { by: "vivaldi-docs-agent/1.0", at: "2026-12-30T09:15:00Z" }
verified:
  - { by: "process:vivaldi-mcp-ci", at: "2026-12-30T09:15:00Z" }
sources:
  - id: allen-coggan-2019
    resource: urn:isbn:978-1-937715-93-9
    title: "Allen, Coggan & McGregor (2019) - Training and Racing with a Power Meter (3rd ed., VeloPress)"
  - id: tanaka-2001
    resource: https://doi.org/10.1016/s0735-1097(00)01054-8
    title: "Tanaka et al. (2001) - Age-predicted maximal heart rate revisited (JACC 37(1):153-156)"
  - id: karvonen-1957
    resource: https://pubmed.ncbi.nlm.nih.gov/13470504/
    title: "Karvonen et al. (1957) - The effects of training on heart rate; a longitudinal study (Ann. Med. Exp. Biol. Fenn. 35(3):307-315, PMID 13470504)"
  - id: morton-1996
    resource: https://doi.org/10.1080/00140139608964484
    title: "Morton (1996) - A 3-parameter critical power model (Ergonomics 39(4):611-619)"
  - id: jones-2010
    resource: https://doi.org/10.1249/MSS.0b013e3181d9cf7f
    title: "Jones et al. (2010) - Critical Power: Implications for Determination of VO2max and Exercise Tolerance (MSSE 42(10):1876-1890, PMID 20195180)"
  - id: clark-2018
    resource: https://doi.org/10.1249/MSS.0000000000001601
    title: "Clark et al. (2018) - Effects of Two Hours of Heavy-Intensity Exercise on the Power-Duration Relationship (MSSE 50(8):1658-1668, PMID 29521722)"
  - id: achten-2004
    resource: https://doi.org/10.1016/j.nut.2004.04.005
    title: "Achten & Jeukendrup (2004) - Optimizing fat oxidation through exercise and diet (Nutrition 20(7-8):716-727, PMID 15212756)"
  - id: jeukendrup-wallis-2005
    resource: https://doi.org/10.1055/s-2004-830512
    title: "Jeukendrup & Wallis (2005) - Measurement of substrate oxidation during exercise by means of gas exchange measurements (IJSM 26(Suppl 1):S28-S37)"
  - id: cheneviere-2009
    resource: https://doi.org/10.1249/MSS.0b013e31819e2f91
    title: "Chenevière et al. (2009) - A mathematical model to describe fat oxidation kinetics during graded exercise (MSSE 41(8):1615-1625)"
  - id: banister-1975
    resource: urn:citation:banister-1975-aust-j-sports-med-7-57
    title: "Banister et al. (1975) - A systems model of training for athletic performance (Aust. J. Sports Med. 7:57-61)"
---

Performance diagnostics combine power-duration modeling, training-zone anchors, metabolic substrate estimation, and ride-load scoring to explain how a ride was paced, why fatigue occurred, and which physiological limiter to target next.

## Zones and Load Scoring

Power zones anchor the 7-zone Coggan model to Functional Threshold Power (`FTP`), with Sweet Spot defined at `88-94% FTP`, while heart-rate zones use `LTHR`,[^allen-coggan-2019] age-predicted `HRmax` (`208 - 0.7 × age`, `~±10-12 bpm` individual scatter),[^tanaka-2001] or Karvonen heart-rate reserve (`HRR`).[^karvonen-1957]

Post-ride mechanical load computes canonical Normalized Power (`NP`) strictly from 30-sample rolling averages (`1 Hz` `wattsSamples`, skipping the first 29 partial windows), accepts optional pre-computed `normalizedPowerWatts` (`0..2500 W`, used when streaming full 1 Hz samples over JSON-RPC is impractical; `wattsSamples >= 30` takes precedence), or falls back to `avgWatts`, returning Variability Index (`variabilityIndex = NP / avgWatts`), Intensity Factor (`IF = NP / FTP`), and Training Stress Score (`TSS`),[^allen-coggan-2019] alongside exponential Banister `TRIMPexp`-derived `hrTSS` when heart rate is provided;[^banister-1975] both `TSS` and `hrTSS` clamp at `MAX_TSS = 700` to guard against corrupted telemetry.

## Critical Power, W′, and Durability

Critical Power (`CP`) marks the boundary between heavy and severe exercise intensity domains, and $W'$ quantifies the finite work capacity above `CP`.[^jones-2010] Vivaldi fits both the 2-parameter hyperbolic model ($t \ge 120\ \text{s}$, optimal over `2–20 min` fresh maximal trials) and the bounded Morton 3-parameter model (adding $P_{\max}$ via short sprint anchors)[^morton-1996] directly in **power space** ($W$) rather than work-time space so goodness-of-fit ($R^2$ and `SEE`) is not artificially inflated; fits with `r2Power < 0.90` / `seeWatts > 15 W` (`< 0.70` poor fit), `> 30 min` mass-start race intervals, non-monotonic efforts, or `wPrimeJ < 5,000 J` emit explicit caveats. Optional `effortSource` (`"fresh_exhaustive_tests"` vs `"single_ride_or_race"`), `knownFtpWatts`, and `knownCpWatts` protect against downgrading higher declared baselines from single-activity lower-bound peaks (`isLowerBoundOnly`), enforce an anti-double-discount `estimatedFtpWatts` floor (never multiplying fitted `CP` by `0.95` below `0.95 × P_20min`), expose a clean `2–30 min` `canonical2To30MinFit` subset when `> 30 min` points are included on `2p`, and always return `recommendedPacingBaseline` preserving physiological `CP >= FTP`.

Because prolonged heavy-intensity riding shifts the power-duration relationship downward (roughly `-8%` on `CP` and `-20%` on $W'$ after ~2 h of heavy work),[^clark-2018] `durability2hEstimate` is explicitly labeled as a theoretical Clark et al. (2018) literature projection rather than a direct ride measurement so post-race reviews separate fresh-profile fitness from late-ride durability fade and fueling deficits.

## FatMax and Substrate Oxidation

Whole-body fat and carbohydrate oxidation curves pair indirect-calorimetry stoichiometry (`E_F = 9.75`, `E_C = 4.07 kcal/g`)[^jeukendrup-wallis-2005] with the sinusoidal FatMax intensity curve (`SIN` model)[^cheneviere-2009] and diet/training-status shifts across fasted versus pre-ride fed states.[^achten-2004] Population-based FatMax and crossover outputs carry substantial inter-individual scatter and serve as educational planning anchors rather than laboratory gas-exchange measurements.

## Sanctioned Calculations and Companion Concepts

For deterministic outputs, invoke [Calculate Cycling Physiology](../computations/calculate-cycling-physiology.md). For recorded `.fit`/`.gpx` post-ride benchmarking against physics and fueling models, pair it with [Analyze Route GPX](../computations/analyze-route-gpx.md) and [Calculate Fueling Plan](../computations/calculate-fueling-plan.md). Related mechanics live in [W' Balance and Altitude](w-prime-and-altitude.md) and [Periodization and PMC](periodization-and-pmc.md).

[^allen-coggan-2019]: Allen, Coggan & McGregor (2019), ISBN 978-1-937715-93-9
[^tanaka-2001]: Tanaka et al. (2001), DOI 10.1016/s0735-1097(00)01054-8
[^karvonen-1957]: Karvonen et al. (1957), PMID 13470504
[^morton-1996]: Morton (1996), DOI 10.1080/00140139608964484
[^jones-2010]: Jones et al. (2010), DOI 10.1249/MSS.0b013e3181d9cf7f · PMID 20195180
[^clark-2018]: Clark et al. (2018), DOI 10.1249/MSS.0000000000001601 · PMID 29521722
[^achten-2004]: Achten & Jeukendrup (2004), DOI 10.1016/j.nut.2004.04.005 · PMID 15212756
[^jeukendrup-wallis-2005]: Jeukendrup & Wallis (2005), DOI 10.1055/s-2004-830512
[^cheneviere-2009]: Chenevière et al. (2009), DOI 10.1249/MSS.0b013e31819e2f91
[^banister-1975]: Banister et al. (1975), *Aust. J. Sports Med.* 7:57-61
