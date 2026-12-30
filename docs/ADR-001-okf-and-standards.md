# ADR-001: Open Knowledge Format (OKF v0.3), Cycling Standards, and TypeScript Policy

- **Status:** Accepted
- **Date:** 2026-12-26
- **Scope:** `manuelec/vivaldi-cycling-mcp` v1.0 knowledge bundle, interoperability standards, and compiler policy

## Context

This ADR covers the standalone, deterministic 5-tool engine in `manuelec/vivaldi-cycling-mcp` (any race calendar is maintained separately). Ahead of open-source release, maintainers evaluated three decisions:

1. Whether **Open Knowledge Format (OKF v0.3)** fits this repository to expose provenance-backed sports-science concepts and sanctioned tool contracts alongside MCP.
2. Which cycling, schema, protocol, and Agent Skills standards belong in v1.0 versus Phase 2.
3. Whether to accept the automated TypeScript `5.9.3 -> 7.1.2` upgrade pull request ahead of launch.

## Decisions

### 1. Adopt Open Knowledge Format (OKF v0.3) Under `knowledge/`

**OKF v0.3** (`https://github.com/open-knowledge-format/open-knowledge-format`, annotated guide `https://okf.md/spec/`, released November 18-19, 2026) is a vendor-neutral format representing curated domain knowledge as plain UTF-8 Markdown files (CommonMark + GFM tables/footnotes) with YAML 1.2 frontmatter. The earlier `GoogleCloudPlatform/open-knowledge-format` repository is deprecated in favor of the standalone `open-knowledge-format` organization.

Because OKF requires zero SDK, zero schema registry, and zero runtime backend, it integrates cleanly with a zero-dependency Cloudflare Worker repository:

- **Coexistence (§3.2):** Non-reserved Markdown files without frontmatter or `type` (`README.md`, `CONTRIBUTING.md`, `docs/*.md`, `rules/vivaldi-cycling.md`, `SKILL.md`) are skipped gracefully by OKF consumers. Isolating the bundle at `knowledge/` keeps bundle-root path resolution (`/`-prefixed paths) clean. Note: plugin coaching guidelines live in conditional `rules/vivaldi-cycling.md` (`trigger: model_decision`) rather than always-on `rules/AGENTS.md` so non-cycling chats pay zero idle context overhead (root `AGENTS.md` remains absent).
- **Root and reserved files (§3.1, §8, §9):** Only `knowledge/index.md` carries bundle frontmatter (`okf_version: "0.3"`, `title`, `description`, `license: Apache-2.0`). Subdirectory `index.md` files and `knowledge/log.md` (`## YYYY-MM-DD`, newest first) carry no frontmatter.
- **v0.3 relative paths (§6, §13.1):** Paths without a leading `/` resolve relative to the file's own directory (matching GitHub Markdown); leading `/` resolves from `knowledge/`.
- **Honest trust and provenance (§5.1-§5.3, §7):** Peer-reviewed citations live in `sources[]` linked via `[^id]` footnotes (no body `# Citations` list). Only `verified[].at >= generated.at` counts toward the trust tier. Unreviewed agent-generated cards stay `status: draft` until human sign-off. Automated checks record `process:vivaldi-mcp-ci` (`machine-confirmed`); `human:` review events are never added until a human owner explicitly reviews and approves them.
- **Sanctioned computation contracts (`type: Attested Computation`, §10):** Five deterministic MCP tools (`optimize_climb_pacing`, `analyze_route_gpx`, `calculate_fueling_plan`, `calculate_cycling_physiology`, `generate_training_plan`) are documented under `knowledge/computations/` with `runtime: mcp-vivaldi-cycling`, exact parameters from `schemas/*.input.schema.json` (including all 45 `oneOf` fields on `calculate_cycling_physiology`), and `# Computation` invocation blocks. Because no bundle-local runtime receipt-checker script exists yet, `attester` is intentionally omitted (permitted by the upstream OKF v0.3 specification), and consumers MUST NOT label runtime outputs as cryptographically attested.
- **Upstream companion skills:** The canonical OKF repository publishes `okf-generate` and `okf-consume` companion skills (plus `scripts/validate.py`, requiring Python `PyYAML`, not executed in this Node-only environment). `scripts/validate-okf.mjs` validates OKF v0.3 structural invariants in pure Node inside `npm run validate`; running upstream `validate.py --strict` is optional.

### 2. Adopted Standards for v1.0

| Layer | Adopted Standard | Rationale |
| --- | --- | --- |
| Knowledge bundle | **OKF v0.3** (`knowledge/`) | Vendor-neutral Markdown/YAML provenance and `Attested Computation` contracts with zero runtime dependencies. |
| Route input | **GPX 1.1** (`topografix.com/GPX/1/1`) | Universal XML interchange supported across cycling head units and route planners. |
| Tool contracts | **JSON Schema Draft 2020-12** | Default schema dialect in MCP `2026-07-28`; aligned with OpenAPI 3.1/3.2. |
| Protocol | **MCP `2026-07-28` + `2025-11-25` (incl. SEP-973 `serverInfo.icons`)** | Dual-era stateless Streamable HTTP supporting modern `server/discover` and legacy `initialize` clients with standardized `serverInfo.icons` metadata. |
| Server discovery | **MCP Registry `2025-12-11` (`server.json`) + `llms.txt` v2.1** | Upstream schema for remote-only `streamable-http` metadata, paired with `/llms.txt`, `/llms-full.txt`, and `Link: </llms.txt>; rel="describedby"` on discovery endpoints. |
| Agent workflows | **Agent Skills (`agentskills.io`, AAIF)** | Stewarded by the Agentic AI Foundation (Linux Foundation) since October 22, 2026; portable `SKILL.md` format with progressive disclosure. |
| Licensing | **Apache License 2.0** | Permissive OSI license with Section 3 patent grant, Section 5 inbound=outbound contributions, and Section 6 trademark reservation. |

### 3. Phase 2 Interoperability Roadmap (Workout Exports)

To keep `src/` zero-dependency and lightweight inside Cloudflare Workers, Phase 2 workout exporters prioritize plain-text formats:

- **ZWO (Zwift Workout XML):** Plain UTF-8 XML (`<Warmup>`, `<Cooldown>`, `<SteadyState>`, `<IntervalsT>`, `<Ramp>`) targeting FTP fractions and cadence across Zwift, MyWhoosh, and Intervals.icu.
- **MRC / ERG:** Plain-text tabular trainer course files (`[COURSE HEADER]` / `[COURSE DATA]` in decimal minutes and percent FTP or watts).
- **Intervals.icu plain-text syntax:** Human- and LLM-readable structured interval notation (`- 10m 80% 90rpm`, `Ramp 60-80%`).
- **Antigravity MCP Apps (`v1.2` interactive UI roadmap):** Optional `io.modelcontextprotocol/ui` + `com.google.antigravity/ui` `aux_pane` Top-Tube Roadbook widget and dedicated `.gpx` viewer, while preserving full plain-text/Markdown fallback across every MCP client.
- **Stateless Rider Digital Twin & Activity-Data Pairing (`v1.2` roadmap):** Optional stateless tools `calibrate_rider_profile` (derive personal `CdA_eff`, climb efficiency, and durability drift from user-supplied ride summaries) and `assess_training_load` (stateless Banister CTL/ATL/TSB readiness snapshot + prediction confidence bands such as `2:45 ± 4 min`), paired strictly in the user's AI client with user-owned `.fit`/`.gpx` exports or personal activity connectors (zero external API calls, zero OAuth, zero storage). Per OKF honesty rules, `knowledge/computations/` stays strictly limited to implemented, executable tools until `v1.2` ships.
- **OKF receipt attester (optional Phase 2):** Bundle deterministic receipt-verification scripts under `knowledge/references/attesters/` returning `{ ok, reason }` so `Attested Computation` entries can graduate from contract-only to runtime-attested.

**Deferred formats & specs (outside v1.1.x):**

- **MCP Server Cards / `.well-known` discovery (`SEP-1649` → `SEP-2127` / `modelcontextprotocol/ext-server-card`):** Live audit on 2026-12-29 confirmed `SEP-1649` (`/.well-known/mcp/*`) was closed as Draft (`2026-01-26`), and its successor `SEP-2127` (`modelcontextprotocol/ext-server-card`) remains marked **Experimental / Beta pre-release** (and explicitly rejects `/.well-known/mcp/*` in favor of `GET <streamable-http-url>/server-card` + `/.well-known/ai-catalog.json`). Deferred until `ext-server-card` reaches stable status rather than shipping a speculative non-standard endpoint.

- **Garmin FIT (SDK `21.223.0` as of December 2026):** Binary format with CRCs and message definitions; unnecessary weight for a stateless text/JSON calculator server.
- **TCX (`TrainingCenterDatabase/v2`):** Legacy verbose XML format with inconsistent import quirks.
- **GeoJSON (IETF RFC 7946):** Deferred until map-UI demand exists. Any future export must note RFC 7946 Section 4's vertical datum caveat (WGS 84 ellipsoidal height differs from EGM96/SRTM orthometric height by up to roughly `100 m`).
- **OpenAPI `3.2.1` REST wrapper:** Deferred unless non-MCP HTTP demand justifies maintaining a second transport.

### 4. Hold TypeScript at `5.9.3` (Defer `7.1.2` to Q1 2027)

TypeScript `7.1.2` (Go-based native compiler) reached general availability on December 17, 2026. Although `tsconfig.json` (`noEmit: true`, `erasableSyntaxOnly: true`, `moduleResolution: "Bundler"`) aligns well with TS 7, upgrading immediately introduces ecosystem risk across editors, optional native binaries, and tools expecting TS 5/6 internals, while Wrangler bundles with `esbuild`.

**Decision:** Retain `"typescript": "^5.9.3"` for v1.0 and re-evaluate TypeScript `7.1.x`/`7.2` on a dedicated branch in Q1 2027.

## Consequences

- `knowledge/` provides a real, conformant OKF v0.3 bundle with honest `machine-confirmed` CI verification and zero fabricated human reviews or attesters.
- Tool contracts, Agent Skills, manifests, and provenance records align cleanly with late-2026 AAIF and OKF specifications.
- Maintainers have a clear Phase 2 path for plain-text workout exporters and optional OKF runtime receipt attesters.
