/**
 * Cloudflare Workers Web-standard entrypoint for Vivaldi Cycling Public Stateless MCP Server.
 *
 * Routes:
 * - POST /mcp                             -> dual-era MCP JSON-RPC handler (default surface or env.MCP_DEFAULT_SURFACE)
 * - POST /physics/mcp                     -> evergreen cycling physics & training surface (5 tools; primary V1 launch)
 * - POST /training/mcp                    -> standalone periodized training plan surface (1 tool: generate_training_plan)
 * - POST /calendar/mcp                    -> dynamic Granfondo calendar surface (2 tools; Phase 2 value-add)
 * - OPTIONS /mcp, /physics/mcp, /training/mcp, /calendar/mcp -> CORS preflight (allowlisted Origins only)
 * - GET/DELETE on MCP endpoints           -> 405 Method Not Allowed (Allow: POST, OPTIONS)
 * - GET /health                           -> health & dataset count check (s-maxage=60)
 * - GET /icons/icon.svg                   -> same-origin Vivaldi Cycling SVG icon (s-maxage=86400)
 * - GET /.well-known/openai-apps-challenge-> raw text/plain token from env.OPENAI_APPS_CHALLENGE
 * - GET /.well-known/mcp-registry-auth    -> raw text/plain proof from env.MCP_REGISTRY_AUTH_PROOF
 * - GET /                                 -> minimal discovery JSON
 *
 * Zero secrets, zero external SDK imports, zero node:* imports.
 */

import {
  MAX_REQUEST_BYTES,
  SERVER_DISPLAY_NAME,
  SERVER_NAME,
  SERVER_VERSION,
  SOURCE_URLS,
  SUPPORTED_PROTOCOL_VERSIONS,
} from "./types.ts";
import {
  getCatalogCounts,
  getCatalogSeason,
  refreshCatalogFromFeedIfConfigured,
} from "./catalog.ts";
import { handleMcpJsonRpc } from "./mcpHandler.ts";
import type { McpSurface } from "./tools.ts";
import {
  buildSecurityHeaders,
  buildTelemetryRecord,
  EphemeralRateLimiter,
  extractClientIp,
  hashClientIp,
  parseAllowedOrigins,
  readBodyWithByteLimit,
  validateOrigin,
} from "./security.ts";

export interface RateLimitBinding {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export interface WorkerEnv {
  ALLOWED_ORIGINS?: string;
  OPENAI_APPS_CHALLENGE?: string;
  MCP_REGISTRY_AUTH_PROOF?: string;
  MCP_DEFAULT_SURFACE?: McpSurface;
  CALENDAR_FEED_URL?: string;
  RL_GENERAL?: RateLimitBinding;
  RL_GPX?: RateLimitBinding;
}

export interface ExecutionContextLike {
  waitUntil?(promise: Promise<unknown>): void;
}

// Same-origin static SVG icon synced byte-for-byte with assets/icon.svg (256x256, #0B0F19/#D1FF1A)
export const ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" width="256" height="256" role="img" aria-label="Vivaldi Cycling">
  <title>Vivaldi Cycling</title>
  <rect x="26" y="26" width="204" height="204" rx="44" fill="#0B0F19" stroke="#D1FF1A" stroke-width="6"/>
  <path d="M46 178 H210" stroke="#334155" stroke-width="4" stroke-linecap="round"/>
  <path d="M50 176 L92 128 L124 148 L164 84 L206 176" fill="none" stroke="#F8FAFC" stroke-width="10" stroke-linejoin="round" stroke-linecap="round"/>
  <path d="M74 110 L108 176 L146 92" fill="none" stroke="#D1FF1A" stroke-width="12" stroke-linejoin="round" stroke-linecap="round"/>
  <circle cx="164" cy="84" r="10" fill="#D1FF1A" stroke="#0B0F19" stroke-width="4"/>
  <circle cx="146" cy="92" r="6" fill="#0B0F19" stroke="#D1FF1A" stroke-width="4"/>
</svg>
`;

const defaultLimiter = new EphemeralRateLimiter();

function isGpxJsonPayload(parsed: unknown): boolean {
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return false;
  const rec = parsed as Record<string, unknown>;
  if (rec.method !== "tools/call") return false;
  const params = rec.params;
  if (typeof params !== "object" || params === null || Array.isArray(params)) return false;
  return (params as Record<string, unknown>).name === "analyze_route_gpx";
}

export async function handleRequest(
  request: Request,
  env: WorkerEnv = {},
  _ctx?: ExecutionContextLike,
  limiter: EphemeralRateLimiter = defaultLimiter,
): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method.toUpperCase();

  const allowedOrigins = parseAllowedOrigins(env.ALLOWED_ORIGINS);
  const originCheck = validateOrigin(request, allowedOrigins);

  // Verification routes (raw plain text only — never JSON!)
  if (path === "/.well-known/openai-apps-challenge" && method === "GET") {
    const token = env.OPENAI_APPS_CHALLENGE?.trim();
    if (!token) {
      return new Response("Not found", {
        status: 404,
        headers: buildSecurityHeaders({
          contentType: "text/plain; charset=utf-8",
          cacheControl: "no-store",
        }),
      });
    }
    return new Response(token, {
      status: 200,
      headers: buildSecurityHeaders({
        contentType: "text/plain; charset=utf-8",
        cacheControl: "public, s-maxage=300",
      }),
    });
  }

  if (path === "/.well-known/mcp-registry-auth" && method === "GET") {
    const proof = env.MCP_REGISTRY_AUTH_PROOF?.trim();
    if (!proof) {
      return new Response("Not found", {
        status: 404,
        headers: buildSecurityHeaders({
          contentType: "text/plain; charset=utf-8",
          cacheControl: "no-store",
        }),
      });
    }
    return new Response(proof, {
      status: 200,
      headers: buildSecurityHeaders({
        contentType: "text/plain; charset=utf-8",
        cacheControl: "public, s-maxage=300",
      }),
    });
  }

  if (path === "/icons/icon.svg" && method === "GET") {
    return new Response(ICON_SVG, {
      status: 200,
      headers: buildSecurityHeaders({
        contentType: "image/svg+xml; charset=utf-8",
        cacheControl: "public, s-maxage=86400, stale-while-revalidate=604800",
      }),
    });
  }

  if (path === "/health" && method === "GET") {
    const counts = getCatalogCounts();
    return new Response(
      JSON.stringify({
        status: "ok",
        server: SERVER_NAME,
        version: SERVER_VERSION,
        protocols: SUPPORTED_PROTOCOL_VERSIONS,
        primaryLaunchEndpoint: "/physics/mcp",
        endpoints: {
          default: "/mcp",
          physics: "/physics/mcp",
          training: "/training/mcp",
          calendar: "/calendar/mcp",
        },
        catalog: {
          season: getCatalogSeason(),
          events: counts.total,
          it: counts.it,
          intl: counts.intlNonExcluded,
          withBridgedClimbs: counts.withBridgedClimbs,
        },
      }),
      {
        status: 200,
        headers: buildSecurityHeaders({
          contentType: "application/json; charset=utf-8",
          cacheControl: "public, s-maxage=60",
        }),
      },
    );
  }

  if (path === "/" && method === "GET") {
    return new Response(
      JSON.stringify({
        name: SERVER_DISPLAY_NAME,
        server: SERVER_NAME,
        version: SERVER_VERSION,
        mcpEndpoint: "/mcp",
        primaryLaunchEndpoint: "/physics/mcp",
        endpoints: {
          default: "/mcp",
          physics: "/physics/mcp",
          training: "/training/mcp",
          calendar: "/calendar/mcp",
        },
        healthEndpoint: "/health",
        iconUrl: "/icons/icon.svg",
        website: SOURCE_URLS.home,
        privacy: SOURCE_URLS.privacy,
        terms: SOURCE_URLS.terms,
        protocols: SUPPORTED_PROTOCOL_VERSIONS,
        stateless: true,
        authRequired: false,
      }),
      {
        status: 200,
        headers: buildSecurityHeaders({
          contentType: "application/json; charset=utf-8",
          cacheControl: "public, s-maxage=3600",
        }),
      },
    );
  }

  // Decoupled MCP endpoints (/mcp, /physics/mcp, /training/mcp, /calendar/mcp)
  const resolvedSurface: McpSurface | null =
    path === "/physics/mcp"
      ? "physics"
      : path === "/training/mcp"
        ? "training"
        : path === "/calendar/mcp"
          ? "calendar"
          : path === "/mcp"
            ? env.MCP_DEFAULT_SURFACE === "physics" ||
              env.MCP_DEFAULT_SURFACE === "training" ||
              env.MCP_DEFAULT_SURFACE === "calendar"
              ? env.MCP_DEFAULT_SURFACE
              : "all"
            : null;

  if (resolvedSurface !== null) {
    if (method === "OPTIONS") {
      if (!originCheck.allowed) {
        return new Response("Forbidden origin", {
          status: 403,
          headers: buildSecurityHeaders({
            contentType: "text/plain; charset=utf-8",
            cacheControl: "no-store",
          }),
        });
      }
      return new Response(null, {
        status: 204,
        headers: buildSecurityHeaders({
          origin: originCheck.origin,
          allowMethods: "POST, OPTIONS",
        }),
      });
    }

    // Modern-only stateless HTTP: GET and DELETE MUST return 405
    if (method === "GET" || method === "DELETE") {
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: null,
          error: {
            code: -32600,
            message: `HTTP ${method} is not supported on this stateless MCP endpoint. Use POST ${path}.`,
          },
        }),
        {
          status: 405,
          headers: buildSecurityHeaders({
            origin: originCheck.origin,
            contentType: "application/json; charset=utf-8",
            cacheControl: "no-store",
            allowMethods: "POST, OPTIONS",
          }),
        },
      );
    }

    if (method !== "POST") {
      return new Response("Method Not Allowed", {
        status: 405,
        headers: buildSecurityHeaders({
          contentType: "text/plain; charset=utf-8",
          cacheControl: "no-store",
          allowMethods: "POST, OPTIONS",
        }),
      });
    }

    // Origin check (DNS rebinding / CSRF defense)
    if (!originCheck.allowed) {
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: null,
          error: { code: -32600, message: "Forbidden browser Origin header." },
        }),
        {
          status: 403,
          headers: buildSecurityHeaders({
            contentType: "application/json; charset=utf-8",
            cacheControl: "no-store",
          }),
        },
      );
    }

    const startMs = Date.now();
    const rawContentType = request.headers.get("content-type") ?? "";
    const mediaType = rawContentType.split(";")[0]?.trim().toLowerCase() ?? "";
    if (mediaType !== "application/json") {
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: null,
          error: { code: -32600, message: "Content-Type must be application/json." },
        }),
        {
          status: 415,
          headers: buildSecurityHeaders({
            origin: originCheck.origin,
            contentType: "application/json; charset=utf-8",
            cacheControl: "no-store",
          }),
        },
      );
    }

    const bodyRead = await readBodyWithByteLimit(request, MAX_REQUEST_BYTES);
    if (!bodyRead.ok) {
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: null,
          error: { code: -32600, message: bodyRead.error },
        }),
        {
          status: bodyRead.status,
          headers: buildSecurityHeaders({
            origin: originCheck.origin,
            contentType: "application/json; charset=utf-8",
            cacheControl: "no-store",
          }),
        },
      );
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(bodyRead.text);
    } catch {
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: null,
          error: { code: -32700, message: "Parse error: invalid JSON body." },
        }),
        {
          status: 400,
          headers: buildSecurityHeaders({
            origin: originCheck.origin,
            contentType: "application/json; charset=utf-8",
            cacheControl: "no-store",
          }),
        },
      );
    }

    // Hashed-IP ephemeral rate limiting + optional CF Workers Rate Limit binding
    const ipHash = await hashClientIp(extractClientIp(request));
    const isGpx = isGpxJsonPayload(parsed);

    const binding = isGpx ? env.RL_GPX : env.RL_GENERAL;
    if (binding) {
      const cfRes = await binding.limit({ key: ipHash });
      if (!cfRes.success) {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: null,
            error: { code: -32000, message: "Rate limit exceeded. Retry after 60 seconds." },
          }),
          {
            status: 429,
            headers: {
              ...buildSecurityHeaders({
                origin: originCheck.origin,
                contentType: "application/json; charset=utf-8",
                cacheControl: "no-store",
              }),
              "retry-after": "60",
            },
          },
        );
      }
    }

    const rl = limiter.check(ipHash, isGpx);
    if (!rl.allowed) {
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: null,
          error: { code: -32000, message: `Rate limit exceeded (${rl.reason}). Retry shortly.` },
        }),
        {
          status: 429,
          headers: {
            ...buildSecurityHeaders({
              origin: originCheck.origin,
              contentType: "application/json; charset=utf-8",
              cacheControl: "no-store",
            }),
            "retry-after": "60",
          },
        },
      );
    }

    // Only touch the dynamic calendar feed on calendar/combined surfaces (never on /physics/mcp)
    if (resolvedSurface === "calendar" || resolvedSurface === "all") {
      await refreshCatalogFromFeedIfConfigured(env.CALENDAR_FEED_URL);
    }

    const mcpRes = handleMcpJsonRpc({
      body: parsed,
      headers: request.headers,
      surface: resolvedSurface,
    });
    // Compute aggregate non-PII telemetry record (zero IP/GPX/athlete data)
    void buildTelemetryRecord({
      tool: mcpRes.meta.tool,
      status: mcpRes.status,
      durationMs: Date.now() - startMs,
      byteLength: bodyRead.byteLength,
    });

    if (mcpRes.body === null) {
      return new Response(null, {
        status: mcpRes.status,
        headers: buildSecurityHeaders({ origin: originCheck.origin }),
      });
    }

    return new Response(JSON.stringify(mcpRes.body), {
      status: mcpRes.status,
      headers: buildSecurityHeaders({
        origin: originCheck.origin,
        contentType: "application/json; charset=utf-8",
        cacheControl:
          mcpRes.status === 200 &&
          (mcpRes.meta.method === "tools/list" || mcpRes.meta.method === "server/discover")
            ? "public, s-maxage=3600"
            : "no-store",
      }),
    });
  }

  return new Response("Not Found", {
    status: 404,
    headers: buildSecurityHeaders({
      contentType: "text/plain; charset=utf-8",
      cacheControl: "no-store",
    }),
  });
}

export default {
  async fetch(
    request: Request,
    env: WorkerEnv,
    ctx: ExecutionContextLike,
  ): Promise<Response> {
    return handleRequest(request, env, ctx);
  },
};
