# Contributing — Vivaldi Cycling MCP

Welcome. This repository hosts the standalone, stateless **Vivaldi Cycling MCP** server and multi-platform plugin manifests.

*(This guidance lives in `CONTRIBUTING.md` instead of a root `AGENTS.md` so plugin installations never inject repository-maintainer instructions into athlete coaching chats.)*

## Local Quickstart

Requirements: **Node.js ≥ 22.18.0** (uses native TypeScript type-stripping and `node:test`).

```bash
npm ci
npm run validate      # typecheck + check:portable + full unit & simulation suite
npm run check:bundle  # verifies Cloudflare Workers bundle builds cleanly via Wrangler
```

For active editing:

```bash
npm run test:watch
```

## Architecture & Scientific Guides

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — decoupled endpoints (`/physics/mcp`, `/training/mcp`, `/calendar/mcp`), request lifecycle, and `src/` ownership map.
- [docs/FORMULAS_AND_FRAMEWORKS.md](docs/FORMULAS_AND_FRAMEWORKS.md) — equations, visual diagrams, and worked benchmarks.
- [docs/SCIENCE_AND_REFERENCES.md](docs/SCIENCE_AND_REFERENCES.md) — parameter sensitivity matrix, fueling/EAH spec, and 23 peer-reviewed citations.

## Coding & Hygiene Rules

1. **Pure erasable TypeScript only:** no `enum`, no `namespace`, no constructor parameter properties.
2. **Zero runtime dependencies in `src/*.ts`:** no `node:*`, `@modelcontextprotocol`, or external SDK imports, and no `console.log`/`console.debug`.
3. **Keep schemas in sync:** tool contracts live in `src/tools.ts` and must match all 14 files under `schemas/*.schema.json` deeply (verified automatically by `tests/manifests_schemas.test.ts` and `scripts/check-clean.mjs`).
4. **Factual descriptions only:** keep coaching instructions inside `skills/*/SKILL.md` and `rules/AGENTS.md`; never put directive wording such as `override(s)` inside schema `description` fields.
5. **Licensing:** read [LICENSE](LICENSE) and [NOTICE](NOTICE) before submitting changes.
6. **Before opening a PR:** both `npm run validate` and `npm run check:bundle` must pass with zero failures and zero skipped tests.
