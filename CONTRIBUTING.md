# Contributing

Vivaldi Cycling MCP is a standalone, stateless MCP server containing deterministic cycling science modules, JSON Schemas, Agent Skills, an OKF v0.3 knowledge bundle, and multi-platform plugin manifests.

Maintainer rules live here rather than in a root `AGENTS.md` so plugin installations never inject repository-development instructions into athlete coaching chats.

## Local Setup

Requires **Node.js 22.18.0 or newer** (native TypeScript type-stripping and `node:test`).

```bash
npm ci
npm run validate      # typecheck + check:portable + check:plugin-bundle + validate:okf + tests
npm run check:bundle  # Wrangler dry-run bundle check (< 1 MB)
```

Watch mode during development:

```bash
npm run test:watch
```

## Engineering Rules

1. **Pure erasable TypeScript only:** Avoid `enum`, `namespace`, and constructor parameter properties so files run directly under Node native type-stripping.
2. **Zero runtime dependencies in `src/`:** Do not import `node:*`, `@modelcontextprotocol/*`, cloud SDKs, or external runtime packages in `src/*.ts`. Avoid `console.log` and `console.debug` in `src/`.
3. **Keep schemas synchronized:** Tool definitions in `src/tools.ts` must match all 10 JSON Schema Draft 2020-12 files in `schemas/*.schema.json`. Closed objects declare `additionalProperties: false` and reject unknown keys at runtime.
4. **Factual tool descriptions:** Keep coaching workflows in `skills/*/SKILL.md` and `rules/vivaldi-cycling.md` (`trigger: model_decision`). Do not include `override` or `overrides` inside tool schema `description` fields.
5. **Agent Skills formatting:** Follow [agentskills.io/specification](https://agentskills.io/specification): lowercase hyphenated `name` (`<= 64` chars), concise imperative `description` starting with `"Use this skill when"` (`<= 250` chars enforced by `tests/okf_and_skills.test.ts` and `scripts/build-claude-skills-zip.mjs`), `license: Apache-2.0`, `metadata` (`author`, `version`), and `SKILL.md` under 500 lines.
6. **Test behavior changes:** Cover edge cases, clamping boundaries, and schema validation errors with `node:test`.
7. **OKF bundle integrity:** Run `npm run validate:okf` after editing `knowledge/`. Never add `human:` review entries without explicit human approval.
8. **Claude plugin bundle sync:** `plugins/vivaldi-cycling/` is generated, so never edit it by hand. After changing `skills/`, `schemas/`, `LICENSE`, `.claude-plugin/plugin.json`, or `assets/icon-512.png`, run `node scripts/sync-claude-plugin-bundle.mjs` and commit the result (`npm run check:plugin-bundle` fails on drift). The bundle README lives in that script, and skill text is rendered in plain language by `scripts/lib/claude-bundle-text.mjs`; if a canonical phrase it rewrites changes, the script names the phrase to update.

## Documentation

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): Endpoints, request lifecycle, module map, and limits.
- [docs/FORMULAS_AND_FRAMEWORKS.md](docs/FORMULAS_AND_FRAMEWORKS.md): Equations, charts, and presets.
- [docs/SCIENCE_AND_REFERENCES.md](docs/SCIENCE_AND_REFERENCES.md): Sensitivity tables, fueling spec, and 43 verified references.
- [docs/ADR-001-okf-and-standards.md](docs/ADR-001-okf-and-standards.md): OKF v0.3 decision, Agent Skills, Phase 2 exports, and TypeScript policy.
- [knowledge/index.md](knowledge/index.md): OKF v0.3 knowledge bundle and `Attested Computation` contracts.

## How We Work Together

- **Questions, ideas, and coaching discussions:** Open a [Discussion](https://github.com/manuelec/vivaldi-cycling-mcp/discussions) before writing code for larger changes.
- **Reproducible bugs:** Open an Issue using the bug template with exact inputs, expected output, actual output, and Node version.
- **Security reports:** Use GitHub Private Vulnerability Reporting (Security tab) or email `vivaldi.cycling@gmail.com`. Do not open public issues for security vulnerabilities.
- **Pull requests & comments:** Keep PRs focused on one change and explain *why*, not just *what*. Automated or unreviewed bulk PRs will be closed without merge. When reviewing or commenting, be direct, stick to verifiable facts/equations/tests, and treat everyone with respect.

## Licensing, Citation, and Sign-Off

Contributions are licensed under **Apache License 2.0** (Section 5, inbound equals outbound). See [LICENSE](LICENSE), [NOTICE](NOTICE) (including Section 4 attribution and Section 6 trademark reservation), and [CITATION.cff](CITATION.cff).

Optional [Developer Certificate of Origin (DCO) 1.1](https://developercertificate.org/) sign-off:

```bash
git commit -s -m "fix(physics): describe your change"
```

## Pull Request Checklist

- `npm run validate` passes with zero failures and zero skips.
- `npm run check:bundle` succeeds (`< 1 MB`).
- Schema changes update both `src/tools.ts` and `schemas/*.schema.json`.
- Never commit secrets (`CLOUDFLARE_API_TOKEN`, `RATE_LIMIT_SALT`, etc.) or personal files.
- Docs stay consistent with exported names, constants, and limits.
- Follow the [Code of Conduct](CODE_OF_CONDUCT.md) and [Security Policy](SECURITY.md).
