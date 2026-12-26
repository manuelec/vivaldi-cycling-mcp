# Documentation Index — Vivaldi Cycling MCP

Complete documentation for the stateless **Vivaldi Cycling MCP** server (`https://mcp.vivaldi-cycling.app/physics/mcp`) and multi-platform plugin suite.

## Core Guides

| Document | Audience | Contents |
| --- | --- | --- |
| [ARCHITECTURE.md](ARCHITECTURE.md) | Engineers & AI maintainers | Decoupled endpoints (`/physics/mcp`, `/training/mcp`, `/calendar/mcp`), Mermaid lifecycle diagrams, 11-module `src/` ownership map, schema rules, and `npm run validate` loop. |
| [FORMULAS_AND_FRAMEWORKS.md](FORMULAS_AND_FRAMEWORKS.md) | Engineers, coaches & cyclists | Plain-language road intuition, KaTeX equations, Mermaid charts, and worked benchmarks for power balance, $W'_{\text{bal}}$ valley recovery, GPX smoothing, fueling/EAH, physiology, and Training Plan v2. |
| [SCIENCE_AND_REFERENCES.md](SCIENCE_AND_REFERENCES.md) | Sports scientists & reviewers | Full physics audit benchmarks, parameter sensitivity matrix (Tier 1/2/3), fueling/EAH specification, power-space CP/$W'$ analysis, v2 refinement log, and 23 peer-reviewed citations with DOIs. |

## Repository & Governance Files

| File | Role |
| --- | --- |
| [../README.md](../README.md) | Marketplace overview, setup snippets for Claude / ChatGPT / Antigravity / Cursor / VS Code, and safety disclaimer. |
| [../PRIVACY.md](../PRIVACY.md) | Zero-account, zero-storage stateless privacy summary. |
| [../SECURITY.md](../SECURITY.md) | Vulnerability reporting, threat model, GPX scanner defenses, and rate limiting. |
| [../CONTRIBUTING.md](../CONTRIBUTING.md) | Local quickstart, TypeScript portability constraints, schema sync rules, and testing gates. |
| [../NOTICE](../NOTICE) | Dual-layer licensing notice (Apache-2.0 open shell + protected engine terms). |
| [../LICENSE](../LICENSE) | Apache License 2.0 text for the open plugin/schema/skill shell. |
