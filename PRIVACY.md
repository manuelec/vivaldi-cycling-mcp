# Privacy Policy

**Effective date:** December 26, 2026  
**Hosted endpoints:** `https://mcp.vivaldi-cycling.app/physics/mcp` (5 tools), `/training/mcp` (1 tool), `/mcp` (defaults to `physics`)  
**Website & Web Privacy Notice:** [https://vivaldi-cycling.app/en/mcp](https://vivaldi-cycling.app/en/mcp) ([Italiano](https://vivaldi-cycling.app/mcp)) · [https://vivaldi-cycling.app/privacy#mcp](https://vivaldi-cycling.app/privacy#mcp)  
**Contact:** `vivaldi.cycling@gmail.com`

## 1. Zero Account, Zero Storage

- No sign-up, login, API key, cookie, or OAuth token is required or issued.
- Tool inputs are processed strictly in memory and discarded when the response returns.
- No GPX tracks, coordinates, athlete metrics, fueling plans, training plans, or chat transcripts are stored.

## 2. Athletic Performance Parameters (Non-Medical Scope)

Inputs accepted by these tools (FTP, Critical Power, W′, body mass, heart-rate thresholds, age for Tanaka HRmax estimation, sweat rate, and hydration preferences) are user-supplied athletic performance parameters used only for deterministic cycling calculations.

- This service is not a medical device, health record system, or clinical nutrition service.
- Do not submit protected health information (PHI), medical diagnoses, prescriptions, credentials, payment data, government identifiers, or personal names/addresses inside GPX waypoints.

## 3. Minimal Operational Security

- Ephemeral rate limiting hashes the client IP with a daily-salted SHA-256 digest. Raw IP addresses are not written to application logs.
- No request telemetry is emitted in v1.0 (`[observability] enabled = false`). Optional exported helpers accept only non-identifying counts (tool name, HTTP status category, latency bucket, payload size bucket) if wired by self-hosters; request bodies, GPX XML, weights, power figures, and prompts are never logged.

## 4. Third Parties

- No external activity-platform accounts, APIs, routes, or activity exports are queried, stored, or returned.
- No data is sold, no ad trackers run, and client chat history or unrelated user files are never inspected.

## 5. Deterministic Calculations and Safety

All 5 tools (`optimize_climb_pacing`, `analyze_route_gpx`, `calculate_fueling_plan`, `calculate_cycling_physiology`, `generate_training_plan`) run deterministic physics and sports-science equations rather than generative AI or black-box ML inference.

Outputs are educational planning estimates only. Fluid targets apply conservative caps to reduce exercise-associated hyponatremia (EAH) risk. Consult a qualified healthcare professional or certified coach for medical, cardiac, or clinical nutrition advice.

## 6. Contact

Because no accounts or request payloads are retained, there is normally no personal record to export or delete. Send privacy questions to **`vivaldi.cycling@gmail.com`**.
