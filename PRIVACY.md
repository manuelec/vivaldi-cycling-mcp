# Privacy Summary — Vivaldi Cycling Stateless Tools

**Effective date:** December 25, 2026  
**Service endpoints:** `https://mcp.vivaldi-cycling.app/physics/mcp` (V1 default, 5 tools) · `/training/mcp` (standalone) · `/calendar/mcp` (Phase 2 Granfondo directory)  
**Contact:** `vivaldi.cycling@gmail.com`  
**Website:** [https://vivaldi-cycling.app](https://vivaldi-cycling.app)

This summary describes how the public Vivaldi Cycling plugin and remote service handle requests. It is designed to be stateless, zero-account, and privacy-preserving by default.

## 1. Zero Account, Zero Storage

- No sign-up, login, API key, cookie, or OAuth token is required or issued.
- Tool inputs—including cycling metrics (FTP, CP, W′, weight, heart rate), fueling inputs, environmental conditions, training schedule preferences, and uploaded GPX route XML—are processed strictly **in memory** to compute the response and discarded immediately after the response is returned.
- **No database persistence:** we do not store GPX tracks, athlete physiology, training plans, race plans, or chat transcripts.

## 2. Minimal Operational Security Logs

- To protect a free public endpoint from abuse, the edge runtime applies rate limiting using a **one-way hashed, ephemeral IP identifier** (not stored as raw IP addresses in application logs).
- Operational metrics are limited to **aggregate counts** (tool name, HTTP status category, latency bucket, and error class). We do not log request bodies, GPX XML, athlete weight/power values, or prompt text.

## 3. Data Sources & Third Parties

- No Strava data, activity exports, or links are queried, stored, or returned.
- Events whose publishers prohibit automated AI access (such as GFNY World Series) are excluded from catalog responses.
- We do not sell data, run ad trackers, or inspect client chat history, memory, or unrelated user files.

## 4. Deterministic Calculator Notice (EU AI Act)

- Every calculation performed by `optimize_climb_pacing`, `analyze_route_gpx`, `calculate_fueling_plan`, `calculate_cycling_physiology`, and `generate_training_plan` uses **deterministic physics and sports-science formulas**—not a generative AI model or black-box ML inference.
- Outputs are educational planning estimates and **not medical advice**. Endurance hydration estimates explicitly cap fluid intake to reduce the risk of exercise-associated hyponatremia (EAH). Always consult a qualified healthcare professional or certified coach for medical, cardiac, or clinical nutrition questions.

## 5. Requests & Contact

Because no personal accounts or request payloads are stored, there is typically no personal record to export or delete. For privacy questions, security disclosures, or removal requests for publicly listed event links, contact **`vivaldi.cycling@gmail.com`**.
