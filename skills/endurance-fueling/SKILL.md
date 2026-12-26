---
name: endurance-fueling
description: >-
  Guides cyclists through carbohydrate, fluid, sodium, and caffeine planning
  using calculate_fueling_plan with gut tolerance checks, sweat-rate
  uncertainty, 1:0, 2:1, and 1:0.8 carb ratios, GI distress risk, and
  hyponatremia (EAH) safety. Use when a user asks what to eat or drink on a
  ride, race, or granfondo.
license: Apache-2.0
metadata:
  author: Vivaldi Cycling
  version: "1.0.0"
---

# Endurance Cycling Fueling & Hydration

Follow this workflow when building nutrition and hydration plans with `calculate_fueling_plan`.

## 1. Key Inputs to Clarify When Planning a Race

When the user wants a race-day fueling plan (not just a quick baseline), ask briefly for any missing high-impact inputs:
- **Duration & intensity:** Expected moving time (`durationMinutes`) and either `intensityFactor` or `scenario` (`recovery`, `endurance`, `tempo`, `gran_fondo`, `race`).
- **Body mass (`weightKg`)** and **gut tolerance (`choToleranceGPerH`)**: Have they trained high-carb fueling (`80–100+ g/h`) on long rides without stomach issues? Jumping straight to `90+ g/h` on race day raises GI distress risk dramatically.
- **Conditions:** Ambient `tempC`, `humidityPct`, and `altitudeM` (cool alpine descents vs humid summer valleys change sweat loss significantly).
- **Personal sweat data (if tested):** `sweatRateLPerH` and `sweatSodiumMgPerL`. If unknown, let the tool use its explicit default (`900 mg/L` sodium with stated population range) and **clearly report the uncertainty** because individual sweat sodium varies widely (roughly `300–1,800+ mg/L`).
- **Caffeine preference:** Whether to include caffeine (`includeCaffeine`) and `caffeineSensitivity` (`low`, `moderate`, `high`, or `"avoid"` — returns `0 mg` / no caffeine prescribed).

## 2. Explain Carb Ratios (`none`, `1:0`, `2:1`, `1:0.8`)

- **`0 g/h` (`"none"`):** Very short, easy spins (`< 45 min`, low intensity) — mouth rinse optional.
- **Up to `50 g/h` (`"1:0"`):** Single-source glucose/maltodextrin works well for most riders.
- **`51–80 g/h` (`"2:1"`):** A **`2:1`** glucose:fructose ratio improves absorption through separate intestinal transporters (leaving an early comfort margin below the ~60 g/h SGLT1 saturation threshold).
- **`> 80 g/h` (`"1:0.8"`):** Up to gut tolerance (`120 g/h` max), a **`1:0.8`** glucose:fructose ratio generally reduces gut bottlenecking—**only** recommend it if the athlete has practiced it in training.

Highlight **`giDistressRisk`** (`level`, numeric score `0–100`, and `drivers`). If risk is moderate or high, suggest stepping intake down by `10–15 g/h`, splitting into smaller frequent sips/bites, and testing in training before race day.

## 3. Hydration & Hyponatremia (EAH) Safety (Always Include)

- **Never tell an athlete to force-drink to replace 100% of sweat losses.** Over-drinking plain water or low-sodium fluid during prolonged exercise can dilute blood sodium and cause dangerous **exercise-associated hyponatremia (EAH)**.
- Respect the tool's capped `fluidMlPerH` recommendation: **`min(950 ml/h, 85% of sweat rate)`** (strictly enforced even for light sweaters so intake stays below 100% replacement), and explain why it sits below estimated `sweatRateLPerH`.
- Encourage **drinking to thirst**, pairing fluids with appropriate sodium on long or hot rides, and calibrating sweat rate via simple pre/post-ride weight checks (accounting for intake and bathroom stops) in training.
- Warn riders to **stop and seek medical attention** for nausea/vomiting, throbbing headache, confusion, dizziness, unusual hand/foot swelling, or chest pain.

## 4. Caffeine Safety Ceiling

- Keep caffeine within conservative, evidence-based cycling bounds. Setting `caffeineSensitivity: "avoid"` returns **`null` / `0 mg`** (no caffeine prescribed — appropriate for caffeine-sensitive riders, adolescents, pregnant riders, or anyone advised by a clinician to limit caffeine).
- Remind riders not to exceed the tool's recommended total mg or test new caffeine doses on race day without trying them in training first.

## 5. Present Actionable Race Blocks

Summarize `scheduleBlocks[]` in simple practical terms (e.g., bottle mix vs gel/bar timing per hour), plus a brief note that outputs are **educational sports-science planning estimates—not medical or clinical nutrition advice**.
