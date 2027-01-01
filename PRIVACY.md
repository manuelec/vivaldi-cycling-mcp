# Privacy Policy

**Effective date:** December 26, 2026 *(updated January 1, 2027)*  
**Hosted endpoints:** `https://mcp.vivaldi-cycling.app/physics/mcp` (all 5 tools), `/training/mcp` (1-tool subset: `generate_training_plan`), `/mcp` (defaults to `physics`)  
**Website & Web Privacy Notice:** [https://vivaldi-cycling.app/en/mcp](https://vivaldi-cycling.app/en/mcp) ([Italiano](https://vivaldi-cycling.app/mcp)) · [https://vivaldi-cycling.app/en/privacy#mcp](https://vivaldi-cycling.app/en/privacy#mcp) ([Italiano](https://vivaldi-cycling.app/privacy#mcp))  
**Contact:** `vivaldi.cycling@gmail.com`

## 1. Zero Account, Zero Storage

- No sign-up, login, API key, cookie, or OAuth token is required or issued.
- Tool inputs are processed strictly in memory and discarded when the response returns.
- No GPX tracks, coordinates, athlete metrics, fueling plans, training plans, or chat transcripts are stored.

## 2. Athletic Performance Parameters (Non-Medical Scope)

Inputs accepted by these tools (FTP, Critical Power, W′, body mass, heart-rate thresholds, age for Tanaka HRmax estimation, sweat rate, and hydration preferences) are user-supplied athletic performance parameters used only for deterministic cycling calculations.

- This service is not a medical device, health record system, or clinical nutrition service.
- Do not submit protected health information (PHI), medical diagnoses, prescriptions, credentials, payment data, government identifiers, or personal names/addresses inside GPX waypoints.
- **Audience / age scope:** Intended for adult cyclists and coaches; not directed at children under 13 (or under 16/18 where local law requires).

## 3. Minimal Operational Security

- Ephemeral rate limiting hashes the client IP with a daily-salted SHA-256 digest. Raw IP addresses are not written to application logs.
- Cloudflare Worker invocation logs remain disabled (`[observability] enabled = false`).
- Strictly non-identifying, aggregate operational telemetry is written to **Cloudflare Workers Analytics Engine** (`90`-day retention) **only on MCP routes** (`/physics/mcp`, `/training/mcp`, `/mcp` — never on `/health`, `/llms*.txt`, `/icons/*`, `/favicon.ico`, `/favicon.svg`, `/apple-touch-icon.png`, `/`, or 404 paths):
  - **Recorded aggregate fields:** MCP surface, protocol era, JSON-RPC method, tool name, physiology mode, HTTP status code, JSON-RPC error code, closed error category, allowlisted invalid parameter **key names without values** (max 5 keys; unknown caller-supplied keys collapsed to `other_unknown_key` and array indices normalized to `[]`), coarse payload size bucket, allowlisted `Origin` hostname (or `none` / `disallowed_origin`), coarse client family (never raw `User-Agent`), server version, and wall-clock duration.
  - **Never logged or stored:** raw IP addresses, HTTP headers, request bodies, GPX XML, GPS coordinates, weights, FTP/CP/watts, fueling/training inputs, invalid parameter values, or prompts.
- Optional exported self-hoster telemetry helpers likewise accept only non-identifying operational counts.

## 4. Third Parties, Infrastructure & AI Clients

- **Hosting sub-processor:** Hosted endpoints run on **Cloudflare Workers** under [Cloudflare's Customer DPA](https://www.cloudflare.com/cloudflare-customer-dpa/).
- **AI host / model provider:** When you invoke Vivaldi Cycling MCP from an AI client (such as Anthropic Claude, OpenAI ChatGPT, Google Antigravity, Gemini CLI, or Grok), the parameters you submit and the deterministic results returned pass through that AI provider under your own account, agreement, and privacy policy with that provider. Vivaldi Cycling never retains tool inputs and never uses them to train AI or machine-learning models.
- **Optional client-side web lookups (performed by your AI client, never by Vivaldi servers):** When you provide a ride location/GPX and date and your AI client has web access, the optional pacing skill may ask your AI client to request an hourly forecast from Open-Meteo (`api.open-meteo.com`, sending latitude, longitude, and dates). When you ask about a named climb or public record, your AI client may search public cycling reference websites such as `climbfinder.com`, `cyclingcols.com`, and `salite.ch`. Vivaldi Cycling servers never make outbound requests to those services.
- No external activity-platform accounts, APIs, routes, or activity exports are queried, stored, or returned.
- No data is sold, no ad trackers run, and client chat history, memory, or unrelated user files are never inspected.

## 5. Deterministic Calculations and Safety

All 5 tools (`optimize_climb_pacing`, `analyze_route_gpx`, `calculate_fueling_plan`, `calculate_cycling_physiology`, `generate_training_plan`) run deterministic physics and sports-science equations rather than generative AI or black-box ML inference.

Outputs are educational planning estimates only. Fluid targets apply conservative caps to reduce exercise-associated hyponatremia (EAH) risk. Consult a qualified healthcare professional or certified coach for medical, cardiac, or clinical nutrition advice.

## 6. Contact

Because no accounts or request payloads are retained, there is normally no personal record to export or delete. Send privacy questions to **`vivaldi.cycling@gmail.com`**.
