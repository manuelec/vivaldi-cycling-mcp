---
type: Reference
title: "Fueling and EAH Safety"
description: "Dual-transporter carbohydrate ratios, smooth sweat/hydration transitions, hard EAH fluid ceiling, sweat sodium variability, and caffeine limits."
tags: [cycling, fueling, hydration, sodium, caffeine, eah]
status: draft
generated: { by: "vivaldi-docs-agent/1.0", at: "2026-12-29T14:15:00Z" }
verified:
  - { by: "process:vivaldi-mcp-ci", at: "2026-12-29T14:15:00Z" }
sources:
  - id: jeukendrup-2014
    resource: https://doi.org/10.1007/s40279-014-0148-z
    title: "Jeukendrup (2014) - A step towards personalized sports nutrition: carbohydrate intake during exercise (Sports Med. 44(Suppl 1):S25-S33)"
  - id: obrien-2013
    resource: https://doi.org/10.1249/MSS.0b013e31828e12d4
    title: "O'Brien et al. (2013) - Fructose-maltodextrin ratio governs exogenous and other CHO oxidation (MSSE 45(9):1814-1824)"
  - id: rowlands-2015
    resource: https://doi.org/10.1007/s40279-015-0381-0
    title: "Rowlands et al. (2015) - Fructose-glucose composite carbohydrates critical review (Sports Med. 45(11):1561-1576)"
  - id: podlogar-2022
    resource: https://doi.org/10.1007/s00421-022-05019-w
    title: "Podlogar et al. (2022) - Combined fructose-maltodextrin at 120 g/h vs 90 g/h (EJAP 122(11):2393-2401)"
  - id: sawka-2007
    resource: https://doi.org/10.1249/mss.0b013e31802ca597
    title: "Sawka et al. (2007) - ACSM Position Stand: Exercise and fluid replacement (MSSE 39(2):377-390)"
  - id: hew-butler-2015
    resource: https://doi.org/10.1097/JSM.0000000000000221
    title: "Hew-Butler et al. (2015) - Statement of the Third International EAH Consensus (Clin. J. Sport Med. 25(4):303-320)"
  - id: baker-2017
    resource: https://doi.org/10.1007/s40279-017-0691-5
    title: "Baker (2017) - Sweating rate and sweat sodium concentration in athletes (Sports Med. 47(Suppl 1):111-128)"
  - id: guest-2021
    resource: https://doi.org/10.1186/s12970-020-00383-4
    title: "Guest et al. (2021) - ISSN position stand: caffeine and exercise performance (JISSN 18:1)"
  - id: efsa-2015
    resource: https://doi.org/10.2903/j.efsa.2015.4102
    title: "EFSA NDA Panel (2015) - Scientific Opinion on the safety of caffeine (EFSA Journal 13(5):4102)"
---

Carbohydrate guidance periodizes intake by session scenario, duration, intensity, and declared gut-tolerance ceiling (`choToleranceGPerH`, `30-120 g/h`, default ceiling `75 g/h`, never presented as a mandatory training target): everyday `recovery`/`endurance` training scales low (`0 g/h` `< 45 min` easy, `~30-45 g/h` for `1-3 h` base rides, rising toward `~45-55 g/h` on `3-5+ h` aerobic rides), while `tempo`, `gran_fondo`, and `race` scale toward `60-90+ g/h`. Ratios select `"none"` (`0 g/h`, `< 45 min` easy), `"1:0"` (`1-50 g/h`), `"2:1"` (`51-80 g/h`), or `"1:0.8"` (`81-120 g/h`, prior gut training required).[^jeukendrup-2014][^obrien-2013][^rowlands-2015][^podlogar-2022]

To reduce the risk of exercise-associated hyponatremia (EAH), programmed fluid intake never targets 100% sweat replacement and is capped at **`min(950 mL/h, floor(0.85 * sweatRateMlPerH))`**.[^sawka-2007][^hew-butler-2015] When optional `avgPowerWatts` is supplied (and measured `sweatRateLPerH` is omitted), sweat loss is modeled from metabolic heat production at `~22.5%` gross cycling efficiency ($H_{\text{prod}} = P \cdot (1 - 0.225) / 0.225$, latent heat `674 Wh/L`) modulated by ambient temperature, humidity, and altitude respiratory loss so high-wattage cool-weather rides do not collapse onto a low-intensity cold floor; when `avgPowerWatts` is omitted, the empirical mass/intensity/climate fallback applies. Sweat sodium defaults to `900 mg/L` within a wide population spread (`400-1,800 mg/L`)[^baker-2017] and is capped relative to sweat sodium loss for low-sweat athletes.

Optional caffeine stays inside `min(400 mg, 6 mg/kg)` daily ceilings; `"avoid"` returns `null` (`0 mg`), and totals exceeding `200 mg` emit split-dose guidance aligned with the `200 mg` single-dose reference.[^guest-2021][^efsa-2015]

For race plans, invoke [Calculate Fueling Plan](../computations/calculate-fueling-plan.md). On multi-climb routes, chain `estimatedTotalRouteTimeSec / 60` when present rather than climb-only `totalTimeSec`.

[^jeukendrup-2014]: Jeukendrup (2014), DOI 10.1007/s40279-014-0148-z
[^obrien-2013]: O'Brien et al. (2013), DOI 10.1249/MSS.0b013e31828e12d4
[^rowlands-2015]: Rowlands et al. (2015), DOI 10.1007/s40279-015-0381-0
[^podlogar-2022]: Podlogar et al. (2022), DOI 10.1007/s00421-022-05019-w
[^sawka-2007]: Sawka et al. (2007), DOI 10.1249/mss.0b013e31802ca597
[^hew-butler-2015]: Hew-Butler et al. (2015), DOI 10.1097/JSM.0000000000000221
[^baker-2017]: Baker (2017), DOI 10.1007/s40279-017-0691-5
[^guest-2021]: Guest et al. (2021), DOI 10.1186/s12970-020-00383-4
[^efsa-2015]: EFSA NDA Panel (2015), DOI 10.2903/j.efsa.2015.4102
