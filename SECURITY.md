# Security Policy

## Reporting a Vulnerability

Do not open public GitHub issues for security vulnerabilities. Report privately via:

- **GitHub Private Vulnerability Reporting** on `manuelec/vivaldi-cycling-mcp` (preferred when enabled).
- **Email:** `vivaldi.cycling@gmail.com`

Include a concise description, affected endpoint or file, minimal reproduction steps, and expected vs actual behavior. Reports are acknowledged within **48 hours**.

## Supported Versions

| Version | Supported |
| --- | --- |
| `1.x` (`main`) | Yes |

## Threat Model and Defenses

Vivaldi Cycling MCP is a stateless, zero-auth, zero-storage Cloudflare Worker with zero runtime npm dependencies and explicit Node compatibility opt-out (`no_nodejs_compat`, `no_nodejs_compat_v2`).

### Size Caps and Error Semantics

| Limit | Value | Response |
| --- | --- | --- |
| HTTP JSON-RPC body envelope (`MAX_REQUEST_BYTES`) | `3,000,000` bytes (`3 MB`) | HTTP `413 Payload Too Large` before JSON parsing |
| GPX XML string payload (`MAX_GPX_BYTES`) | `2,000,000` UTF-8 bytes (`2 MB`) | HTTP `200` with tool `isError: true` |
| GPX raw points (`MAX_GPX_RAW_POINTS`) | `50,000` points | HTTP `200` with tool `isError: true` |
| GPX analyzed points (`MAX_GPX_ANALYZED_POINTS`) | `4,000` points | Min/max bucket downsampling |
| GPX parse CPU budget (`GPX_MAX_CPU_MS`) | `5,000` ms (Node/local guard) | HTTP `200` with tool `isError: true` (Cloudflare Workers freezes `Date.now()` during pure CPU loops and enforces `[limits] cpu_ms = 500` first) |

The `3 MB` envelope gives headroom for JSON string escaping so a full `2 MB` GPX document survives `tools/call` without hitting HTTP `413`. JSON Schema `maxLength` counts Unicode code points; the parser enforces `2,000,000` UTF-8 bytes.

### Zero-DOM GPX Parser (`src/gpxParser.ts`)

- Linear non-entity-expanding scanner (no DOM, no backtracking regexes prone to ReDoS); caps distinct point-tag namespace prefixes at `8` to prevent per-prefix close-tag rescans.
- Blocks `<!DOCTYPE`, `<!ENTITY`, `<?xml-stylesheet`, and `SYSTEM`/`PUBLIC` identifiers inside markup declarations or comments to prevent XXE (CWE-611), entity expansion, and external fetches while allowing benign quoted text inside route names.
- Strips XML comments (`<!-- ... -->`) and `<![CDATA[...]]>` before scanning so commented coordinates cannot inject phantom points.
- Validates latitude/longitude bounds, reads direct-child `<ele>` (ignoring nested `<extensions>`), rejects mismatched elevation closing tags, and rejects malformed coordinates.
- Treats `<name>`, `<desc>`, and `<cmt>` as untrusted data; `clipDiagnosticSample()` strips ASCII and C1 control characters (`U+0080-U+009F`) and Unicode bidi override characters.

### HTTP Edge Controls (`src/index.ts`, `src/security.ts`)

- **Origin allowlist:** Disallowed browser `Origin` headers receive `403 Forbidden`. Non-browser requests without `Origin` are allowed.
- **Stateless methods:** `GET` and `DELETE` on MCP paths return `405 Method Not Allowed` (`Allow: POST, OPTIONS`). Non-`application/json` `POST` bodies return `415 Unsupported Media Type`.
- **Rate limiting:** Pre-parse ephemeral buckets keyed on daily-salted SHA-256 IP hashes (`60 req/60 s` general, `10 req/60 s` GPX, heavy `load_tss` payloads `> 5,000` samples, and multi-climb `optimize_climb_pacing` payloads with `>= 5` climbs, `100 req/s` isolate burst cap) with expired-first LRU eviction (`10,000` max entries) and `Retry-After: 60`. Paired with Cloudflare Workers `RL_GENERAL` / `RL_GPX` bindings when deployed (per-PoP, eventually consistent), using Worker secret `RATE_LIMIT_SALT` so all isolates derive identical per-UTC-day bucket keys.
- **Cache safety & framing defense:** `POST` JSON-RPC responses emit `Cache-Control: no-store`; all HTTP responses emit `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, and `Strict-Transport-Security: max-age=31536000; includeSubDomains`.
- **Zero persistence & zero-PII operational telemetry:** No database, KV store, cookies, accounts, API keys, or request-body logs; `[observability] enabled = false` in `wrangler.toml` keeps Worker invocation logs disabled. Strictly non-identifying aggregate counters are written via Cloudflare Workers Analytics Engine (`MCP_METRICS` → `vivaldi_mcp_telemetry`, `90`-day retention) **only on MCP routes** (`/physics/mcp`, `/training/mcp`, `/mcp` — `0` writes on static or 404 routes), recording closed enums and allowlisted invalid parameter key names without values (unknown keys collapsed to `other_unknown_key`, array indices normalized to `[]`; see [PRIVACY.md](PRIVACY.md) §3).
- **Static route sandboxing:** `/icons/icon.svg`, `/icons/icon-{48,96,512}.png`, `/favicon.ico`, `/favicon.svg`, `/apple-touch-icon.png`, `/llms.txt`, and `/llms-full.txt` set `Content-Security-Policy: default-src 'none'; sandbox`.

### OWASP MCP and LLM 2026 Mitigations

- **Prompt Injection (`MCP06` / `LLM01:2026`):** Zero directive keywords (`override`/`overrides`) in tool descriptions; GPX strings are sanitized and treated as untrusted data.
- **Tool Poisoning & Schema Abuse (`MCP03`):** Runtime `additionalProperties: false` enforcement rejects unknown keys with HTTP `400` JSON-RPC `-32602`; tests verify `src/tools.ts` matches `schemas/*.schema.json`.
- **Unbounded Consumption (`LLM06:2026`):** Enforced byte limits, pre-parse rate limits, bounded array sizes, and Worker `[limits]` (`cpu_ms = 500`, `subrequests = 10`).
- **Supply Chain (`MCP04` / `LLM04:2026`):** Zero runtime dependencies in `src/`, lockfile integrity, SHA-pinned GitHub Actions, and `npm audit --audit-level=high` in `.github/workflows/ci.yml`.

## Automated CI Checks

`.github/workflows/ci.yml` runs TypeScript checking, `scripts/check-clean.mjs`, `scripts/validate-okf.mjs`, the test suite, a Wrangler bundle dry-run (`< 1 MB`), and `npm audit --audit-level=high` on every push and pull request.
