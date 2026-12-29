# Documentation Index

Technical, scientific, and governance documentation for the stateless, Apache-2.0 **Vivaldi Cycling MCP** server (`https://mcp.vivaldi-cycling.app/physics/mcp`), its 4 Agent Skills, 10 JSON Schemas, OKF v0.3 knowledge bundle, and multi-platform plugin manifests.

## Technical and Scientific Guides

| Document | Audience | Contents |
| --- | --- | --- |
| [ARCHITECTURE.md](ARCHITECTURE.md) | Engineers and contributors | Endpoints (`/physics/mcp`, `/training/mcp`, `/mcp`), request lifecycle, `src/` module map, runtime limits, and local validation. |
| [FORMULAS_AND_FRAMEWORKS.md](FORMULAS_AND_FRAMEWORKS.md) | Engineers, coaches, and cyclists | Equations, power-share chart generated from `src/physics.ts`, equipment/surface presets, GPX smoothing, fueling/EAH cap, physiology modes, and training-plan math. |
| [METHODOLOGY_AND_BENCHMARK.md](METHODOLOGY_AND_BENCHMARK.md) | Cyclists, coaches, and reviewers | Strictly anonymized double-blind calibration, cross-athlete blind validation (`54 kg` & `73 kg`), recreational safety guardrails, and explicit model boundaries. |
| [SCIENCE_AND_REFERENCES.md](SCIENCE_AND_REFERENCES.md) | Sports scientists and reviewers | Atmospheric, altitude, heat, W′, fueling, physiology, and periodization models, sensitivity tables, inquiry matrix, roadmap notes, and 43 verified references. |
| [ADR-001-okf-and-standards.md](ADR-001-okf-and-standards.md) | Maintainers and integrators | OKF v0.3 decision, Agent Skills alignment, Phase 2 workout export formats, and TypeScript `5.9.3` hold policy. |
| [../knowledge/index.md](../knowledge/index.md) | AI agents and reviewers | OKF v0.3 bundle (`okf_version: "0.3"`), 5 concept cards, verified citations, and 5 `Attested Computation` tool contracts. |

## Governance

| File | Purpose |
| --- | --- |
| [../README.md](../README.md) | Overview, architecture diagram, quickstart, 5-tool contract table, worked example, limits, and non-medical disclaimer. |
| [../CONTRIBUTING.md](../CONTRIBUTING.md) | Local setup, pure-TS rules, schema sync, Apache-2.0 Section 5 contributions, and optional DCO 1.1 sign-off. |
| [../CODE_OF_CONDUCT.md](../CODE_OF_CONDUCT.md) | Contributor Covenant 2.1 standards and contact. |
| [../CHANGELOG.md](../CHANGELOG.md) | Change history (Keep a Changelog 1.1.0, SemVer 2.0.0). |
| [../SECURITY.md](../SECURITY.md) | Private vulnerability reporting, byte caps, GPX defenses, rate limits, and OWASP MCP/LLM 2026 mitigations. |
| [../PRIVACY.md](../PRIVACY.md) | Stateless zero-storage handling and non-medical athletic performance parameters scope. |
| [../NOTICE](../NOTICE) | Apache-2.0 scope, Section 6 trademark reservation, hosted service separation, and third-party independence notes. |
| [../LICENSE](../LICENSE) | Full Apache License, Version 2.0 text. |
