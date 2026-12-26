# Vivaldi Cycling Physics

Free, stateless cycling physics, climb pacing, GPX route analysis, endurance fueling, physiology calculators, and Coggan/Friel periodized training plans for AI assistants.

**No account needed. No API key. No personal data stored.**

- **Primary V1 endpoint (Physics-First, 5 tools):** `https://mcp.vivaldi-cycling.app/physics/mcp`
- **Standalone Training Plan endpoint (1 tool):** `https://mcp.vivaldi-cycling.app/training/mcp`
- **Phase 2 value-add (Granfondo calendar, 2 tools):** `https://mcp.vivaldi-cycling.app/calendar/mcp`
- **Website:** [https://vivaldi-cycling.app](https://vivaldi-cycling.app)
- **Privacy:** See [PRIVACY.md](PRIVACY.md)
- **License:** Apache-2.0 for this open plugin/schema/skill shell (see [LICENSE](LICENSE) and [NOTICE](NOTICE))

## What It Does

Vivaldi Cycling gives AI assistants deterministic, sports-science-grounded cycling tools instead of mental-math guesses:

- **Pace climbs and full GPX routes** using Critical Power / W′ balance, humid air density at altitude, heat, wind, bike aero profile (CdA), road surface rolling resistance (Crr), system mass, drivetrain efficiency, and drafting.
- **Plan carbs, fluids, sodium, and caffeine** with gut tolerance checks, GI distress scoring, and explicit hydration safety caps against over-drinking (hyponatremia / EAH).
- **Compute training physiology** including Coggan power/HR zones, bidirectional climb VAM/power, CP/W′ models, FatMax/substrate oxidation, normalized power/TSS, and altitude power adjustments.
- **Generate periodized training plans (1–12 weeks)** with Coggan-exact structured interval blocks, exact watt ranges from FTP, daily Banister/Coggan PMC simulation (CTL/ATL/TSB), hard weekday duration caps, cross-week HIT spacing (≥48 h), readiness/fatigue deloads, and a 10-invariant validation report.

## V1 Core Endpoints & Tools

### 1. Cycling Physics & Training (`/physics/mcp` — Primary V1 Launch)

| Tool | Purpose |
| --- | --- |
| `optimize_climb_pacing` | Compute W′-aware target power, split times, and remaining reserve across one climb or a sequence of climbs without a GPX file. |
| `analyze_route_gpx` | Analyze a GPX 1.1 route (up to 2 MB, processed in memory and discarded) or compact `elevationProfile` for detected climbs, W′-aware pacing, and fueling. |
| `calculate_fueling_plan` | Build an hourly carbohydrate (`none`, `1:0`, `2:1`, or `1:0.8`), fluid, sodium, and optional caffeine plan with sweat uncertainty and GI risk notes. |
| `calculate_cycling_physiology` | Run deterministic calculators for `zones`, bidirectional `climb_vam`, `cp_wprime`, `substrate_fatmax`, `load_tss`, and `altitude_adjustment`. |
| `generate_training_plan` | Build a 1–12 week periodized training plan with Coggan-normalized structured intervals, watt targets, PMC projection, hard weekday caps, readiness deloads, and self-audit. |

### 2. Standalone Training Plan (`/training/mcp`)
Exposes only `generate_training_plan` for assistants or workflows dedicated exclusively to structured training block creation.

### 3. Phase 2 Value-Add: Granfondo Calendar (`/calendar/mcp`)
Exposes `search` and `fetch` against a curated, opt-out-compliant road granfondo calendar (`season` filter + optional HTTPS feed refresh). Intentionally decoupled from the evergreen physics engine so seasonal dates never pollute the core science surface.

All tools are **read-only, idempotent, stateless, and free** with explicit parameter transparency (`assumptionsUsed`, `defaultsApplied`, `adjustmentsApplied`).

## Example Prompts

- *"Build a 4-week polarized cycling training plan for 260 W FTP, 72 kg, 8 hours/week, 5 days with 75-minute weekday caps."*
- *"Optimize pacing for a 14 km climb gaining 980 m starting at 1,100 m altitude. I have 260 W FTP, weigh 72 kg, ride an endurance bike on rough Alpine tarmac at 24 °C with a 3 m/s headwind."*
- *"Build a fueling and hydration plan for a 5-hour granfondo at 0.78 IF for a 68 kg rider in 28 °C heat, 70% humidity, with 75 g/h gut tolerance."*

## Bundled Skills & Rules

- `skills/cycling-training-plan/SKILL.md` — Intake, Coggan interval/watt fidelity, readiness/fatigue deloads, and PMC reporting.
- `skills/cycling-race-pacing/SKILL.md` — Clarifying altitude, ambient temperature at altitude, wind, road surface, bike profile, mass, drafting, compact `elevationProfile`, and chaining pacing with fueling.
- `skills/endurance-fueling/SKILL.md` — Gut tolerance, sweat/sodium uncertainty, carb ratios, caffeine ceiling (`avoid` = 0 mg), and drink-to-thirst / hyponatremia safety.
- `skills/granfondo-2027-guide/SKILL.md` — Grounded `search` → `fetch` workflow for the Phase 2 `/calendar/mcp` surface.
- `rules/AGENTS.md` — Concise athlete-voice, parameter-transparency, and safety rules.

## Client Setup

Connect directly to the public HTTPS Streamable HTTP endpoint `https://mcp.vivaldi-cycling.app/physics/mcp` (or `https://mcp.vivaldi-cycling.app/training/mcp` for training plans only). No auth required.

### Claude (Connectors / Claude Code)
- **Claude Connectors:** Add `https://mcp.vivaldi-cycling.app/physics/mcp` with authentication set to **None**.
- **Claude Code marketplace:** Register this repository using `.claude-plugin/marketplace.json` or `.claude-plugin/plugin.json`.

### ChatGPT / OpenAI Codex
- Import the plugin package containing `.codex-plugin/plugin.json`, `mcp.json`, and `skills/`.

### Google Antigravity
- Uses `.antigravity-plugin/plugin.json` and `mcp_config.json` (remote HTTPS works in App, CLI, IDE, Mobile, and Remote Agents with zero browser login).

### Cursor / Grok Build
- Recognizes `.cursor-plugin/plugin.json` and root `plugin.json` + `mcp.json` (Open Agent Plugins `1.1.0`).

### VS Code / Generic MCP Clients
```json
{
  "servers": {
    "vivaldi-cycling": {
      "type": "http",
      "url": "https://mcp.vivaldi-cycling.app/physics/mcp"
    }
  }
}
```

### Official MCP Registry
- Published metadata lives in `server.json` (`io.github.manuelec/vivaldi-cycling-mcp`, remote-only `streamable-http` pointing to `/physics/mcp`).

## Safety & Non-Medical Disclaimer

All outputs are **deterministic sports-science planning estimates for educational purposes only**—not medical advice, diagnosis, illness/injury clearance, or individualized clinical nutrition.

- **Hydration & Hyponatremia (EAH) Safety:** Over-drinking plain water during prolonged exercise can cause dangerous exercise-associated hyponatremia (EAH). Fluid recommendations are capped defensively; use thirst and personal sweat testing to calibrate intake.
- **Stop & Seek Care:** Stop exercising and seek medical attention if you experience chest pain, dizziness, fainting, confusion, vomiting, fever, or severe swelling during or after a ride.
- **Zero User Data:** Zero GPX data, weights, FTPs, or personal identifiers are stored.
