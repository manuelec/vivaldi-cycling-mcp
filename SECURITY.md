# Security Policy

## Reporting a Vulnerability

Please do **not** open public GitHub issues for security vulnerabilities.  
Report issues privately to **`vivaldi.cycling@gmail.com`** with:

- A concise description of the issue and affected endpoint/file.
- Minimal reproduction steps or payload.
- Expected vs. actual behavior.

We aim to acknowledge reports within **48 hours** and provide remediation guidance once verified.

## Supported Versions

| Version | Supported |
| --- | --- |
| `1.x` (`main`) | Yes |

## Threat Model & Built-in Defenses

Vivaldi Cycling MCP is a **stateless, zero-auth, zero-storage** HTTP service running on Cloudflare Workers:

- **Zero persistence & zero credentials:** no database, no cookies, no user accounts, no API keys, and no stored GPX files or athlete metrics.
- **Hardened zero-DOM GPX parser (`src/gpxParser.ts`):**
  - Hard **2,000,000-byte** UTF-8 cap (`413 Payload Too Large`).
  - Linear non-entity-expanding XML scanner blocking `<!DOCTYPE`, `<!ENTITY`, `SYSTEM`, `PUBLIC`, and `<?xml-stylesheet` (prevents XXE, Billion Laughs, and outbound network fetches).
  - Hard **50,000** raw point limit, coordinate bounds checks, and **5 s** CPU execution budget.
- **HTTP edge protections (`src/index.ts`, `src/security.ts`):**
  - Strict browser `Origin` allowlist (`403 Forbidden` on disallowed origins).
  - `405 Method Not Allowed` on `GET`/`DELETE` against MCP endpoints (immune to stateful in-memory session DoS).
  - `415 Unsupported Media Type` for non-`application/json` requests and **3 MB** request body ceiling.
  - Ephemeral **one-way hashed IP** rate limiting (`60 req/60 s` general, `10 req/60 s` GPX) with `Retry-After: 60`, paired with Cloudflare Workers `RL_GENERAL` / `RL_GPX` bindings.
  - Verbose invocation logging disabled (`[observability] enabled = false` in `wrangler.toml`).
- **Automated CI checks:** `.github/workflows/ci.yml` runs `typecheck`, `check-clean.mjs`, full unit/simulation tests, Wrangler bundle dry-run size gate, and `npm audit --audit-level=high` on every push and pull request.
