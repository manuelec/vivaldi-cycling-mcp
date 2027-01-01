# Fueling Ratios, Conversions, Bounds, and Error Recovery

## Imperial to Metric Conversions

| Quantity | Formula |
| --- | --- |
| Mass | `lb * 0.453592 = kg` |
| Temperature | `( deg F - 32) * 5/9 =  deg C` |
| Elevation | `ft * 0.3048 = m` |
| Fluid volume | `fl oz * 29.5735 = mL` (`qt * 0.946353 = L`) |

## Carbohydrate Ratio Cutoffs

| Target CHO (`g/h`) | `glucoseFructoseRatio` | Note |
| --- | --- | --- |
| `0` (below 45 min, IF below 0.70) | `"none"` | Water only; optional mouth rinse |
| `1 - 50` | `"1:0"` | Single-source glucose or maltodextrin |
| `51 - 80` | `"2:1"` | Dual-transporter onset margin below ~60 g/h SGLT1 saturation |
| `81 - 120` | `"1:0.8"` | High-oxidation blend; requires prior gut training |

## Parameter Bounds and Debugging Loop

1. **Unknown-key error (`-32602`):** Inspect the allowed keys returned by the tool (e.g., `tempC` not `temperatureC`, `sweatRateLPerH` not `sweatRate`, `choToleranceGPerH` not `carbTolerance`) and retry once.
2. **Range / `isError: true` errors:** Confirm `durationMinutes` (`15-1440`), `weightKg` (`35-160`), `choToleranceGPerH` (`30-120`), `intensityFactor` (`0.4-1.2`), `avgPowerWatts` (`40-1200`, optional), `tempC` (`-15` to `45`), `humidityPct` (`0-100`), `altitudeM` (`0-4500`), `sweatRateLPerH` (`0.25-3.0`), `sweatSodiumMgPerL` (`300-2000`).
3. **Metabolic-heat sweat coupling (`avgPowerWatts`):** When mechanical power is known (`routeSummary.estimatedAvgPowerW`, target watts, or `~0.65-0.75 * ftpWatts`), supply `avgPowerWatts` to `calculate_fueling_plan` so evaporative + respiratory water loss from metabolic heat (`~22.5%` gross efficiency) prevents artificially low `0.35 L/h` cold-weather fluid targets (`analyze_route_gpx` passes this automatically). Omit `avgPowerWatts` only when power is genuinely unknown.
4. **High `giDistressRisk` (at least 60):** Suggest lowering CHO intake by `10-15 g/h`, taking smaller frequent sips/bites, cooling strategies, and testing in training before race day.
5. **Cross-tool parity with `analyze_route_gpx`:** When chaining or auditing `analyze_route_gpx.fuelingEstimate`, check the returned `scenario`, `intensityFactor`, and `eahSafetyCapMlPerH` fields and supply matching duration (`estimatedTotalRouteTimeSec / 60`), mean elevation, `avgPowerWatts`, and `choToleranceGPerH`.
