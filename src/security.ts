/**
 * Security, Origin validation, streaming byte-cap, daily-salted SHA-256 IP hashing,
 * ephemeral in-memory rate limiting, headers, and aggregate zero-PII telemetry.
 *
 * Strictly Web-standard APIs (crypto.subtle, Headers, TextEncoder) — zero node:* imports.
 */

import { MAX_REQUEST_BYTES } from "./types.ts";

export const DEFAULT_ALLOWED_ORIGINS: readonly string[] = [
  "https://claude.ai",
  "https://chatgpt.com",
  "https://chat.openai.com",
  "https://platform.openai.com",
  "https://vivaldi-cycling.app",
  "https://www.vivaldi-cycling.app",
];

export function parseAllowedOrigins(rawEnv?: string): Set<string> {
  if (!rawEnv || !rawEnv.trim()) return new Set(DEFAULT_ALLOWED_ORIGINS);
  const parts = rawEnv
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  return parts.length > 0 ? new Set(parts) : new Set(DEFAULT_ALLOWED_ORIGINS);
}

/**
 * Validate browser Origin header against allowlist (DNS rebinding / CSRF protection).
 * Absent Origin (server-to-server / CLI / Remote Agent MCP clients) is ALLOWED.
 */
export function validateOrigin(
  request: Request,
  allowedOrigins: ReadonlySet<string>,
): { allowed: boolean; origin: string | null } {
  const origin = request.headers.get("origin");
  if (!origin) return { allowed: true, origin: null };
  const normalized = origin.trim().toLowerCase();
  return { allowed: allowedOrigins.has(normalized), origin: allowedOrigins.has(normalized) ? origin : null };
}

export function buildSecurityHeaders(options?: {
  origin?: string | null;
  contentType?: string;
  cacheControl?: string;
  allowMethods?: string;
  includeCors?: boolean;
  contentSecurityPolicy?: string;
  vary?: string;
}): Headers {
  const h = new Headers();
  h.set("X-Content-Type-Options", "nosniff");
  h.set("X-Frame-Options", "DENY");
  h.set("Referrer-Policy", "no-referrer");
  h.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  if (options?.contentSecurityPolicy) {
    h.set("Content-Security-Policy", options.contentSecurityPolicy);
  }
  if (options?.contentType) h.set("Content-Type", options.contentType);
  if (options?.cacheControl) h.set("Cache-Control", options.cacheControl);
  if (options?.allowMethods) h.set("Allow", options.allowMethods);

  const varyParts = new Set<string>();
  if (options?.vary) {
    for (const part of options.vary.split(",")) {
      const trimmed = part.trim();
      if (trimmed) varyParts.add(trimmed);
    }
  }
  if (options?.origin) {
    h.set("Access-Control-Allow-Origin", options.origin);
    varyParts.add("Origin");
  }
  if (varyParts.size > 0) {
    h.set("Vary", Array.from(varyParts).join(", "));
  }
  if (options?.includeCors) {
    h.set("Access-Control-Allow-Methods", "POST, OPTIONS");
    h.set(
      "Access-Control-Allow-Headers",
      "Content-Type, Accept, MCP-Protocol-Version, Mcp-Method, Mcp-Name",
    );
    h.set("Access-Control-Max-Age", "86400");
  }
  return h;
}

/**
 * Read request body enforcing a hard byte cap (checks Content-Length AND streams chunks).
 */
export async function readBodyWithByteLimit(
  request: Request,
  maxBytes = MAX_REQUEST_BYTES,
): Promise<{ ok: true; text: string; byteLength: number } | { ok: false; status: 413; error: string }> {
  const contentLenHeader = request.headers.get("content-length");
  if (contentLenHeader) {
    const parsedLen = Number(contentLenHeader);
    if (Number.isFinite(parsedLen) && parsedLen > maxBytes) {
      return {
        ok: false,
        status: 413,
        error: `Request body (${parsedLen} bytes) exceeds maximum allowed limit of ${maxBytes} bytes.`,
      };
    }
  }

  if (!request.body) {
    return { ok: true, text: "", byteLength: 0 };
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      try {
        await reader.cancel();
      } catch {
        // ignore cancel error
      }
      return {
        ok: false,
        status: 413,
        error: `Request body exceeded maximum allowed limit of ${maxBytes} bytes.`,
      };
    }
    chunks.push(value);
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  const text = new TextDecoder().decode(merged);
  return { ok: true, text, byteLength: total };
}

// ============================================================================
// DAILY-ROTATING-SALT SHA-256 IP HASHING + EPHEMERAL RATE LIMITER
// ============================================================================

const ENCODER = new TextEncoder();
let cachedSaltDay = "";
let cachedSaltValue = "";

function getDailySalt(nowMs = Date.now()): string {
  const day = new Date(nowMs).toISOString().slice(0, 10);
  if (day !== cachedSaltDay || !cachedSaltValue) {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    cachedSaltDay = day;
    cachedSaltValue = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  }
  return cachedSaltValue;
}

/**
 * Computes an irreversible daily-salted SHA-256 hash of the client IP.
 * Pass `sharedSalt` (e.g., Worker secret `RATE_LIMIT_SALT`) in multi-isolate runtimes
 * so all isolates derive the same per-UTC-day bucket key; raw IPs are never stored or logged.
 */
export async function hashClientIp(
  ip: string,
  nowMs = Date.now(),
  sharedSalt?: string,
): Promise<string> {
  const day = new Date(nowMs).toISOString().slice(0, 10);
  const trimmedSecret = sharedSalt?.trim();
  const salt = trimmedSecret ? `${day}:${trimmedSecret}` : getDailySalt(nowMs);
  const digest = await crypto.subtle.digest("SHA-256", ENCODER.encode(`${salt}:${ip}`));
  const bytes = new Uint8Array(digest);
  // Truncate to 128 bits (32 hex chars) — ample for ephemeral rate-limit buckets
  return Array.from(bytes.slice(0, 16), (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Extracts client IP. Behind Cloudflare Workers, `cf-connecting-ip` is injected
 * by the edge and cannot be spoofed by clients. `x-forwarded-for` is ONLY a fallback
 * for non-Cloudflare local/test environments (it is client-spoofable outside Cloudflare).
 */
export function extractClientIp(request: Request): string {
  const cfIp = request.headers.get("cf-connecting-ip");
  if (cfIp && cfIp.trim()) return cfIp.trim();
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded && forwarded.trim()) return forwarded.split(",")[0].trim();
  return "anonymous";
}

interface CounterBucket {
  windowStartMs: number;
  count: number;
}

const MAX_RATE_LIMIT_BUCKETS = 10_000;

export class EphemeralRateLimiter {
  #generalBuckets = new Map<string, CounterBucket>();
  #gpxBuckets = new Map<string, CounterBucket>();
  #generalLastSweepMs = 0;
  #gpxLastSweepMs = 0;
  #globalBurst: CounterBucket = { windowStartMs: 0, count: 0 };

  readonly generalLimitPerMin: number;
  readonly gpxLimitPerMin: number;
  readonly globalBurstPerSec: number;

  constructor(options?: {
    generalLimitPerMin?: number;
    gpxLimitPerMin?: number;
    globalBurstPerSec?: number;
  }) {
    this.generalLimitPerMin = options?.generalLimitPerMin ?? 60;
    this.gpxLimitPerMin = options?.gpxLimitPerMin ?? 10;
    this.globalBurstPerSec = options?.globalBurstPerSec ?? 100;
  }

  #consume(
    map: Map<string, CounterBucket>,
    key: string,
    limit: number,
    windowMs: number,
    nowMs: number,
    isGpx: boolean,
  ): boolean {
    const existing = map.get(key);
    if (existing && nowMs - existing.windowStartMs < windowMs) {
      // Refresh recency so hot blocked keys remain at the newest end under churn (true LRU).
      map.delete(key);
      map.set(key, existing);
      if (existing.count >= limit) return false;
      existing.count += 1;
      return true;
    }

    // Evict expired entries at most once per second to keep unique-IP floods O(1) amortized;
    // otherwise evict least-recently-used (LRU) entry — never wipe active buckets.
    if (map.size >= MAX_RATE_LIMIT_BUCKETS && !existing) {
      const lastSweep = isGpx ? this.#gpxLastSweepMs : this.#generalLastSweepMs;
      if (lastSweep === 0 || nowMs - lastSweep >= 1_000 || nowMs < lastSweep) {
        if (isGpx) this.#gpxLastSweepMs = nowMs;
        else this.#generalLastSweepMs = nowMs;
        for (const [k, v] of map) {
          if (nowMs - v.windowStartMs >= windowMs) map.delete(k);
        }
      }
      while (map.size >= MAX_RATE_LIMIT_BUCKETS) {
        const oldestKey = map.keys().next().value;
        if (oldestKey === undefined) break;
        map.delete(oldestKey);
      }
    }

    if (existing) map.delete(key);
    map.set(key, { windowStartMs: nowMs, count: 1 });
    return true;
  }

  check(
    ipHash: string,
    isGpxTool: boolean,
    nowMs = Date.now(),
    skipGlobalBurst = false,
  ): { allowed: boolean; reason?: "global_burst" | "gpx_rate" | "general_rate" } {
    if (!skipGlobalBurst) {
      if (nowMs - this.#globalBurst.windowStartMs >= 1_000) {
        this.#globalBurst = { windowStartMs: nowMs, count: 1 };
      } else {
        if (this.#globalBurst.count >= this.globalBurstPerSec) {
          return { allowed: false, reason: "global_burst" };
        }
        this.#globalBurst.count += 1;
      }
    }

    if (isGpxTool) {
      if (!this.#consume(this.#gpxBuckets, ipHash, this.gpxLimitPerMin, 60_000, nowMs, true)) {
        return { allowed: false, reason: "gpx_rate" };
      }
      return { allowed: true };
    }

    if (!this.#consume(this.#generalBuckets, ipHash, this.generalLimitPerMin, 60_000, nowMs, false)) {
      return { allowed: false, reason: "general_rate" };
    }
    return { allowed: true };
  }
}

// ============================================================================
// AGGREGATE ZERO-PII TELEMETRY LOGGER
// ============================================================================

export function payloadSizeBucket(byteLength: number): string {
  if (byteLength <= 1_024) return "<=1KB";
  if (byteLength <= 10_240) return "1-10KB";
  if (byteLength <= 100_000) return "10-100KB";
  if (byteLength <= 500_000) return "100-500KB";
  return ">500KB";
}

export interface TelemetryEvent {
  tool: string;
  status: number;
  durationMs: number;
  payloadBucket: string;
}

/**
 * Emits ONLY aggregate non-PII metadata. Never logs IPs, GPX content, weights, or FTP.
 */
export function buildTelemetryRecord(input: {
  tool: string | null;
  status: number;
  durationMs: number;
  byteLength: number;
}): TelemetryEvent {
  return {
    tool: input.tool ?? "protocol",
    status: input.status,
    durationMs: Math.max(0, Math.round(input.durationMs)),
    payloadBucket: payloadSizeBucket(input.byteLength),
  };
}

// ============================================================================
// SAFE DIAGNOSTIC STRING CLIPPING
// ============================================================================

const CONTROL_CHARS_RE = /[\x00-\x1f\x7f-\x9f]/g;
const BIDI_CHARS_RE = /[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/**
 * Sanitizes and truncates untrusted text for safe inclusion in error messages.
 * Replaces ASCII and C1 control characters with spaces, strips Unicode bidi formatting characters,
 * replaces unpaired UTF-16 surrogates, trims surrounding whitespace, and slices by
 * Unicode code points (never splitting surrogate pairs).
 */
export function clipDiagnosticSample(raw: string, maxCodePoints = 48): string {
  const cleaned = raw.replace(BIDI_CHARS_RE, "").replace(CONTROL_CHARS_RE, " ").trim();
  let out = "";
  let count = 0;
  let truncated = false;
  for (const ch of cleaned) {
    if (count >= maxCodePoints) {
      truncated = true;
      break;
    }
    if (ch.length === 1) {
      const code = ch.charCodeAt(0);
      out += code >= 0xd800 && code <= 0xdfff ? "\uFFFD" : ch;
    } else {
      out += ch;
    }
    count++;
  }
  return truncated ? `${out}...` : out;
}

