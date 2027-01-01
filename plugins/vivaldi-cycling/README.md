# Vivaldi Cycling MCP

[![Add to Claude](https://img.shields.io/badge/Add_to-Claude-D97757?logo=claude&logoColor=white)](https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=Vivaldi%20Cycling%20Coach&connectorUrl=https%3A%2F%2Fmcp.vivaldi-cycling.app%2Fphysics%2Fmcp) [![Vivaldi Cycling MCP – Tool Definition Quality & Endpoint Health on Glama](https://glama.ai/mcp/connectors/io.github.manuelec/vivaldi-cycling-mcp/badges/score.svg)](https://glama.ai/mcp/connectors/io.github.manuelec/vivaldi-cycling-mcp) [![mcptry](https://mcptry.com/badge/io.github.manuelec/vivaldi-cycling-mcp)](https://mcptry.com/servers/io.github.manuelec/vivaldi-cycling-mcp)

Turn Claude (`claude.ai`, Desktop, Cowork, Mobile, Code), ChatGPT (`Plugins`), Grok / Grok Build (formerly Cursor) / Grok Bot, VS Code & GitHub Copilot, Google Antigravity, or Gemini CLI into a grounded **cycling coach and route planner** — stop getting guessed watts, invented climb times, and generic fueling tables. Pace climbs and GPX routes (with optional client-side Open-Meteo wind & weather lookup), debrief your rides, dial in periodized carbs and hydration, compute `FTP`/`CP` & HR zones, and build weekly training plans that respect your real schedule.

**Free & Open Source (Apache-2.0)** · **No login, no API key, no tracking** · **1-Click Web Guide:** [English (`vivaldi-cycling.app/en/mcp`)](https://vivaldi-cycling.app/en/mcp) · [Italiano (`vivaldi-cycling.app/mcp`)](https://vivaldi-cycling.app/mcp)

Your numbers are processed in memory and discarded immediately after every reply — no accounts, no database, and no stored ride history. *(Only zero-PII aggregate operational counters are recorded on MCP routes for uptime and rate-limit health; see [PRIVACY.md](PRIVACY.md).)*

## Privacy & Terms

- **Privacy Policy:** [https://vivaldi-cycling.app/en/privacy#mcp](https://vivaldi-cycling.app/en/privacy#mcp) ([Italiano](https://vivaldi-cycling.app/privacy#mcp)) · [PRIVACY.md](PRIVACY.md)
- **Terms of Service:** [https://vivaldi-cycling.app/en/terms#mcp](https://vivaldi-cycling.app/en/terms#mcp) ([Italiano](https://vivaldi-cycling.app/terms#mcp))
- **Security & Support:** [SECURITY.md](SECURITY.md) · `vivaldi.cycling@gmail.com` · [GitHub Issues](https://github.com/manuelec/vivaldi-cycling-mcp/issues)

## What You Can Ask Right Away

1. **Pace a climb or chase a PR:** *"How long will Passo dello Stelvio take at 260 W FTP and 72 kg, and what target power should I hold so I don't blow up?"*
2. **Plan a granfondo or GPX route:** *"Here is my Sunday granfondo GPX — give me climb splits, finish time in a pack, and a simple top-tube pacing and fueling card."*
3. **Review a ride or race:** *"I rode 95 km with 1,700 m of climbing in 3h10 at 235 W average and faded on the last climb — how did I do and what should I fix?"*
4. **Dial in carbs, fluids, and sodium:** *"What should I eat and drink on a hot 4.5-hour summer ride so I stay fueled without stomach trouble or over-drinking?"*
5. **Know your zones and physiology:** *"Give me my power and heart-rate zones at 265 W FTP (168 bpm threshold HR), and tell me how much power I lose at 2,200 m altitude."*
6. **Build a realistic weekly plan:** *"Build a 4-week plan for a hilly granfondo: 7 hours a week across 5 days, max 75 minutes on weekdays (260 W FTP, 72 kg)."*

## How It Adapts to You

- **Simple first, never overwhelming:** By default you get a crisp 3–4 line headline answer, one compact summary table, plain-language assumptions, and 2–3 follow-up choices so you pull extra detail only when you want it.
- **Pro depth on demand:** Drop in a `.fit` or `.gpx` file — or mention technical numbers like `W′`, `CP`, `NP`, `TSS`, or `g/h` — to get split-by-split diagnostics, deltas, and printable **Top-Tube Roadbook** cards automatically.
- **Works alongside your own ride data:** Works with your own ride numbers, `.fit`/`.gpx` exports (e.g., from Garmin, Wahoo, Hammerhead, or intervals.icu), or personal ride summaries already loaded in your own AI client through your own connected services (such as the official Strava MCP connector for your personal subscriber data). Vivaldi Cycling MCP is an independent, stateless cycling physics calculator — it makes zero external API calls, stores zero rider data, and is not affiliated with, endorsed by, or sponsored by Strava, Garmin, Wahoo, Hammerhead, or intervals.icu.
- **Built for road & gravel:** Pacing and speed presets cover road and gravel surfaces. Technical singletrack MTB/XCO sits outside road/gravel speed presets, though post-ride physiology (`load_tss`, `cp_wprime`, `zones`), fueling, and training plans still work great for MTB riders.

*Want to see how the physics holds up on real outdoor telemetry? Read our anonymized [Methodology & Double-Blind Validation Benchmark](https://github.com/manuelec/vivaldi-cycling-mcp/blob/main/docs/METHODOLOGY_AND_BENCHMARK.md) (`0.82%` blind holdout race MAE, `2.58%` `solo_training` MAE, `4.96%` cross-athlete `54 kg` road MAE, plus multi-rider `203` climbs / `107` routes cohort) or fetch the machine-readable guide at [`https://mcp.vivaldi-cycling.app/llms.txt`](https://mcp.vivaldi-cycling.app/llms.txt).*

## What It Includes

- **Climb & route pacing + optional weather/wind:** Realistic comfort, tempo, race, and max-effort watts adjusted for altitude, heat, QFE pressure, road surface, body-size-scaled bike aero, `FTP ↔ CP`, and `solo_training` / `group_granfondo` / `competitive_race` context — plus optional client-side Open-Meteo forecast & sector `windYawDeg` workflows (zero outbound calls from the MCP server).
- **GPX route analysis:** Detects climbs from a GPX file (up to 2 MB) or compact elevation profile, flags suspicious router switchback cuts or elevation jitter (note: raw web-router GPX tracks often carry DEM jitter or shortcut artifacts compared to clean barometric `.fit` profiles — verify extreme walls against official altimetry), and passes total ride duration straight into fueling.
- **Ride review & physiology:** Post-ride or `.fit` debriefs against the physics model, A/B ride comparisons, Coggan/Tanaka/Karvonen zones, Critical Power & `W′` curve fitting, FatMax/crossover, NP/TSS/`hrTSS`, and altitude power drop.
- **Endurance fueling & hydration:** Hourly carbs (`none`, `1:0`, `2:1`, `1:0.8`), sweat-rate estimates, sodium range, split-dose caffeine guidance above `200 mg`, GI risk score, and hyponatremia (EAH) fluid caps.
- **Realistic training plans:** 1–12 week structured cycling plans honoring weekday time caps, recovery weeks, `>= 48 h` recovery between hard days, and automatic deloads when fatigue runs high.

## Safety and Scope Limits

- **Not medical advice:** Weight, FTP, heart rate, age, and sweat rate are performance numbers used only to run that single calculation. Outputs are educational sports-science planning estimates — never medical diagnosis, cardiac clearance, or clinical prescriptions.
- **Hydration safety (avoid over-drinking):** Drinking too much plain water on long rides can cause exercise-associated hyponatremia (EAH). Fluid targets stay capped at `min(950 mL/h, 85% sweat rate)`; drink to thirst and practice your nutrition in training before race day.
- **Stop and get medical help** if you experience chest pain, dizziness, fainting, confusion, vomiting, fever, or unusual swelling.
- **Model boundaries:** Solar radiation, deep-wheel yaw polars, per-turn braking dynamics / transient acceleration inertia, technical MTB singletrack rolling resistance, individual hypoxia/heat genetics, live weather APIs, accounts, and third-party activity platforms are outside v1.1.

## Hosted Endpoint & Documentation

- **Remote MCP server (Streamable HTTP, No authentication):** `https://mcp.vivaldi-cycling.app/physics/mcp`
- **Included Coach Skills (4):** `cycling-race-pacing`, `cycling-performance-analysis`, `endurance-fueling`, `cycling-training-plan`
- **Human Setup Guide:** [English (`vivaldi-cycling.app/en/mcp`)](https://vivaldi-cycling.app/en/mcp) · [Italiano (`vivaldi-cycling.app/mcp`)](https://vivaldi-cycling.app/mcp)
- **Source Code & Self-Hosting Docs:** [github.com/manuelec/vivaldi-cycling-mcp](https://github.com/manuelec/vivaldi-cycling-mcp)
## About the Author

Built by **Manuele Caddeo** — a competitive amateur road cyclist and software engineer focused on open, repeatable, and transparent endurance sports science. Vivaldi Cycling MCP exists so everyday riders and coaches can run honest cycling physics, realistic nutrition math, and structured training plans directly inside their favorite AI tools without guesswork, subscriptions, or data lock-in.

---
