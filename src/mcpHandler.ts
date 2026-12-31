// Copyright 2026 Manuele Caddeo (Vivaldi Cycling)
// SPDX-License-Identifier: Apache-2.0

/**
 * Pure-TS Dual-Era Stateless Streamable HTTP MCP JSON-RPC 2.0 handler.
 *
 * Supports BOTH:
 * - Modern era: MCP `2026-07-28` (`server/discover`, required `_meta` envelope,
 *   `MCP-Protocol-Version`, `Mcp-Method`, `Mcp-Name`, error codes `-32020`,
 *   `-32021`, `-32022`, `ttlMs`, `cacheScope`, `resultType: "complete"`,
 *   notifications -> HTTP 202 empty).
 * - Legacy era: MCP `2025-11-25` (`initialize`, `notifications/initialized`,
 *   `tools/list`, `tools/call` — strictly omits `resultType`, `ttlMs`, `cacheScope`).
 *
 * Never emits retired error codes `-32002` or `-32042`.
 */

import {
  CACHE_TTL_DISCOVER_MS,
  CACHE_TTL_TOOLS_LIST_MS,
  LEGACY_COMPAT_PROTOCOL_VERSIONS,
  MCP_PROTOCOL_LEGACY,
  MCP_PROTOCOL_MODERN,
  SERVER_VERSION,
  SUPPORTED_PROTOCOL_VERSIONS,
} from "./types.ts";
import {
  executeToolCall,
  getToolsForSurface,
  InvalidParamsError,
  isToolAllowedOnSurface,
  type McpSurface,
} from "./tools.ts";
import { clipDiagnosticSample, type TelemetryErrorCategory } from "./security.ts";

const PHYS_MODES = new Set<string>([
  "zones",
  "climb_vam",
  "cp_wprime",
  "substrate_fatmax",
  "load_tss",
  "altitude_adjustment",
]);

function extractSafeToolMode(toolName: string | null, rawArgs: unknown): string | null {
  if (toolName !== "calculate_cycling_physiology" || !isRecord(rawArgs)) return null;
  return typeof rawArgs.mode === "string" && PHYS_MODES.has(rawArgs.mode) ? rawArgs.mode : null;
}

function makeMeta(opts: {
  tool?: string | null;
  toolMode?: string | null;
  era: "2026-07-28" | "2025-11-25" | "unknown";
  method?: string | null;
  isError: boolean;
  rpcErrorCode?: number;
  errorCategory: TelemetryErrorCategory;
  invalidParamKeys?: readonly string[];
}): McpHandleOutput["meta"] {
  return {
    tool: opts.tool ?? null,
    toolMode: opts.toolMode ?? null,
    era: opts.era,
    method: opts.method ?? null,
    isError: opts.isError,
    rpcErrorCode: opts.rpcErrorCode ?? 0,
    errorCategory: opts.errorCategory,
    invalidParamKeys: opts.invalidParamKeys ? [...opts.invalidParamKeys] : [],
  };
}

const META_PROTOCOL_VERSION = "io.modelcontextprotocol/protocolVersion";
const META_CLIENT_CAPABILITIES = "io.modelcontextprotocol/clientCapabilities";
const META_SERVER_INFO = "io.modelcontextprotocol/serverInfo";
const SERVER_ICONS = [
  { src: "https://mcp.vivaldi-cycling.app/icons/icon.svg", mimeType: "image/svg+xml", sizes: ["any"] },
  { src: "https://mcp.vivaldi-cycling.app/icons/icon-48.png", mimeType: "image/png", sizes: ["48x48"] },
  { src: "https://mcp.vivaldi-cycling.app/icons/icon-96.png", mimeType: "image/png", sizes: ["96x96"] },
  { src: "https://mcp.vivaldi-cycling.app/icons/icon-512.png", mimeType: "image/png", sizes: ["512x512"] },
] as const;
const BASE64_SENTINEL_RE = /^=\?base64\?(.*)\?=$/;
const UTF8_DECODER = new TextDecoder("utf-8", { fatal: true });

/**
 * Decodes an MCP 2026-07-28 `=?base64?...?=` encoded header value (e.g. `Mcp-Name`)
 * before comparing it against the JSON-RPC body. Returns `{ ok: false }` on malformed base64/UTF-8.
 */
export function decodeMcpNameHeader(
  raw: string | null,
): { ok: true; value: string | null } | { ok: false } {
  if (raw === null) return { ok: true, value: null };
  const match = BASE64_SENTINEL_RE.exec(raw);
  if (!match) return { ok: true, value: raw };
  const b64 = match[1];
  if (!b64 || !/^[A-Za-z0-9+/]*={0,2}$/.test(b64) || b64.length % 4 !== 0) {
    return { ok: false };
  }
  try {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return { ok: true, value: UTF8_DECODER.decode(bytes) };
  } catch {
    return { ok: false };
  }
}

function getSurfaceMetadata(surface: McpSurface): { name: string; title: string; instructions: string } {
  const physicsInstructions =
    "Stateless deterministic cycling physics, nutrition, physiology, and training-plan server (zero user data stored). " +
    "Ask concisely for missing rider weight (kg), FTP/CP (W), and ride goal/context before running tools instead of substituting placeholder rider numbers (e.g. 70 kg / 250 W). " +
    "Use server tools rather than hand-estimating watts, climb times, TSS, or feasibility or writing custom climb-detection scripts; state key defaultsApplied plainly; educational non-medical scope. " +
    "Tool guide: optimize_climb_pacing and analyze_route_gpx return all 4 climb tiers (comfort, tempo, race, max_effort) in a single call plus 3-sector elevation/terrain-coupled climbs[].pacingSplits (tapering power with altitude) and climbs[].tierGuidance (use max_effort for a single dry hill-climb TT/PR/KOM attempt vs race for multi-climb events; use rideContext='solo_training' + intent='comfort'/'tempo' paired with calculate_cycling_physiology mode='zones' for training rides, and group_granfondo/competitive_race for events); " +
    "for .fit/.tcx files parsed locally, pass compact {distanceKm, elevationM} (300-1200 pts) to analyze_route_gpx(elevationProfile) for automatic climb detection and benchmarking instead of writing custom climb-detection scripts, and 1 Hz wattsSamples (or pre-computed normalizedPowerWatts + avgWatts) to calculate_cycling_physiology(mode='load_tss'); " +
    "calculate_cycling_physiology also covers inverse target-time-to-required-watts and PR/KOM feasibility (mode='climb_vam' — for KOM/record checks when live leaderboards are unavailable, run a 2-3 point target-time feasibility ladder with climb_vam), Coggan power/HR zones (mode='zones'), altitude scaling (mode='altitude_adjustment'), FatMax (mode='substrate_fatmax'), and CP/W' fitting (mode='cp_wprime', valid for 2-20 min fresh maximal trials; pass effortSource='single_ride_or_race' plus knownFtpWatts/knownCpWatts for single-ride peaks, which are a lower bound — never multiply cpWatts by 0.95 or downgrade a higher baseline, use recommendedPacingBaseline.{ftpWatts,cpWatts} forward to preserve CP >= FTP, and durability2hEstimate is a Clark et al. 2018 literature projection rather than a ride measurement); " +
    "acclimatized: true (environment.acclimatized on pacing/GPX, flat on climb_vam/altitude_adjustment) models altitude-camp adaptation (~4%/1000 m vs ~6.3%/1000 m above 300 m); " +
    "calculate_fueling_plan models periodized carbs (choToleranceGPerH is an upper gut ceiling, not a target for easy rides), metabolic sweat via avgPowerWatts, sodium, caffeine, and EAH-safe fluid caps (<=950 mL/h, <=85% sweat); " +
    "generate_training_plan accepts 1-12 weeks per call (chain sequential blocks for longer prep) with weekday caps and TSB<-25 deloads. " +
    "Climb targets use altitude- and heat-adjusted effectiveCpW (not sea-level CP); recompute climb pacing/climb_vam if rider FTP/CP/W' changes.";
  if (surface === "physics") {
    return {
      name: "vivaldi-cycling-physics",
      title: "Vivaldi Cycling — Climb Pacing, GPX, Power, Fueling & Training Coach",
      instructions: physicsInstructions,
    };
  }
  if (surface === "training") {
    return {
      name: "vivaldi-cycling-training-plan",
      title: "Vivaldi Cycling — Periodized Training Plan Engine",
      instructions:
        "Standalone stateless deterministic cycling training plan engine: structured Coggan-normalized interval blocks, 1-12 week periodization per call (chain sequential blocks for longer prep), readiness/fatigue deloads (TSB < -25), hard weekday duration caps, cross-week HIT spacing, and Banister/Coggan PMC simulation. Ask for missing rider FTP/CP, weight, weekly volume, and available days instead of inventing placeholders. Report computed targets faithfully; educational non-medical scope; zero user data stored.",
    };
  }
  return {
    name: "vivaldi-cycling-physics",
    title: "Vivaldi Cycling — Climb Pacing, GPX, Power, Fueling & Training Coach",
    instructions: physicsInstructions,
  };
}

export interface McpHandleInput {
  body: unknown;
  headers: Headers;
  surface?: McpSurface;
}

export interface McpHandleOutput {
  status: number;
  body: Record<string, unknown> | null;
  meta: {
    tool: string | null;
    toolMode: string | null;
    era: "2026-07-28" | "2025-11-25" | "unknown";
    method: string | null;
    isError: boolean;
    rpcErrorCode: number;
    errorCategory: TelemetryErrorCategory;
    invalidParamKeys: string[];
  };
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function rpcError(
  id: string | number | null,
  code: number,
  message: string,
  data?: Record<string, unknown>,
): Record<string, unknown> {
  return {
    jsonrpc: "2.0",
    id,
    error: data ? { code, message, data } : { code, message },
  };
}

function rpcResult(
  id: string | number | null,
  result: Record<string, unknown>,
): Record<string, unknown> {
  return {
    jsonrpc: "2.0",
    id,
    result,
  };
}

/**
 * Helper for spec-compliant `-32021` (MissingRequiredClientCapability) responses.
 * Exported so callers/extensions can emit the exact reserved 2026-07-28 code.
 */
export function buildMissingCapabilityError(
  id: string | number | null,
  requiredCapabilities: string[],
): Record<string, unknown> {
  return rpcError(
    id,
    -32021,
    `Missing required client capabilities: ${requiredCapabilities.join(", ")}.`,
    { requiredCapabilities },
  );
}

function isLegacyCompatVersion(v: string): boolean {
  return LEGACY_COMPAT_PROTOCOL_VERSIONS.includes(v);
}

function isAcceptedProtocolVersion(v: string): boolean {
  return v === MCP_PROTOCOL_MODERN || isLegacyCompatVersion(v);
}

function isLegacyHandshakeMethod(method: string): boolean {
  return (
    method === "initialize" ||
    method === "notifications/initialized" ||
    method === "ping"
  );
}

export function handleMcpJsonRpc(input: McpHandleInput): McpHandleOutput {
  const { body, headers, surface = "physics" } = input;
  const surfaceMeta = getSurfaceMetadata(surface);

  if (!isRecord(body) || body.jsonrpc !== "2.0" || typeof body.method !== "string") {
    return {
      status: 400,
      body: rpcError(null, -32600, "Invalid Request: expected JSON-RPC 2.0 object with string 'method'."),
      meta: makeMeta({ era: "unknown", isError: true, rpcErrorCode: -32600, errorCategory: "invalid_request" }),
    };
  }

  const method = body.method;
  const hasId = Object.prototype.hasOwnProperty.call(body, "id") && body.id !== undefined;
  if (
    hasId &&
    typeof body.id !== "string" &&
    (typeof body.id !== "number" || !Number.isSafeInteger(body.id))
  ) {
    return {
      status: 400,
      body: rpcError(
        null,
        -32600,
        "Invalid Request: JSON-RPC 'id' must be a string or integer (null and non-integer numbers are not allowed).",
      ),
      meta: makeMeta({ era: "unknown", method, isError: true, rpcErrorCode: -32600, errorCategory: "invalid_request" }),
    };
  }
  const id: string | number | null = hasId ? (body.id as string | number) : null;
  const isNotification = !hasId;
  const headerVersion = headers.get("mcp-protocol-version")?.trim() || null;
  const headerMethod = headers.get("mcp-method")?.trim() || null;
  const headerName = headers.get("mcp-name")?.trim() || null;
  const decodedHeaderName = decodeMcpNameHeader(headerName);

  // Reject clearly unsupported protocol version headers with -32022
  if (headerVersion && !isAcceptedProtocolVersion(headerVersion)) {
    return {
      status: 400,
      body: rpcError(
        id,
        -32022,
        `Unsupported MCP protocol version '${clipDiagnosticSample(headerVersion)}'.`,
        { supported: [...SUPPORTED_PROTOCOL_VERSIONS] },
      ),
      meta: makeMeta({ era: "unknown", method, isError: true, rpcErrorCode: -32022, errorCategory: "unsupported_protocol" }),
    };
  }

  const hasParams = Object.prototype.hasOwnProperty.call(body, "params") && body.params !== undefined;
  if (hasParams && !isRecord(body.params)) {
    return {
      status: 400,
      body: rpcError(id, -32602, "Invalid params: expected a JSON object or omitted 'params'."),
      meta: makeMeta({
        era: "unknown",
        method,
        isError: true,
        rpcErrorCode: -32602,
        errorCategory: "invalid_params_type_or_missing",
        invalidParamKeys: ["params"],
      }),
    };
  }
  const params = hasParams ? (body.params as Record<string, unknown>) : {};
  const metaEnvelope = isRecord(params._meta) ? params._meta : null;
  const metaVersion =
    metaEnvelope && typeof metaEnvelope[META_PROTOCOL_VERSION] === "string"
      ? String(metaEnvelope[META_PROTOCOL_VERSION]).trim()
      : null;

  // Notifications without id -> 202 Accepted (empty body), after checking Mcp-Method/Mcp-Name if supplied
  if (isNotification) {
    const era: "2026-07-28" | "2025-11-25" =
      headerVersion === MCP_PROTOCOL_MODERN || metaVersion === MCP_PROTOCOL_MODERN
        ? "2026-07-28"
        : "2025-11-25";
    if (headerMethod && headerMethod !== method) {
      return {
        status: 400,
        body: rpcError(
          null,
          -32020,
          `HeaderMismatch: 'Mcp-Method' header ('${clipDiagnosticSample(headerMethod)}') must match JSON-RPC method ('${clipDiagnosticSample(method)}').`,
        ),
        meta: makeMeta({ era, method, isError: true, rpcErrorCode: -32020, errorCategory: "header_mismatch" }),
      };
    }
    if (headerName) {
      if (!decodedHeaderName.ok) {
        return {
          status: 400,
          body: rpcError(null, -32020, "HeaderMismatch: malformed base64-encoded 'Mcp-Name' header."),
          meta: makeMeta({ era, method, isError: true, rpcErrorCode: -32020, errorCategory: "header_mismatch" }),
        };
      }
      const notifName = typeof params.name === "string" ? params.name : null;
      if (notifName !== decodedHeaderName.value) {
        return {
          status: 400,
          body: rpcError(
            null,
            -32020,
            `HeaderMismatch: 'Mcp-Name' header ('${clipDiagnosticSample(decodedHeaderName.value ?? "")}') must match notification name ('${clipDiagnosticSample(notifName ?? "")}').`,
          ),
          meta: makeMeta({ era, method, isError: true, rpcErrorCode: -32020, errorCategory: "header_mismatch" }),
        };
      }
    }
    return {
      status: 202,
      body: null,
      meta: makeMeta({ era, method, isError: false, errorCategory: "ok" }),
    };
  }

  const headerIsLegacyCompat = headerVersion !== null && isLegacyCompatVersion(headerVersion);
  const metaIsLegacyCompat = metaVersion !== null && isLegacyCompatVersion(metaVersion);

  // Reject server/discover on legacy protocol versions (2025-11-25 and pre-Nov-2025 compat versions)
  if (method === "server/discover" && (headerIsLegacyCompat || metaIsLegacyCompat)) {
    const legacyVer = headerIsLegacyCompat ? headerVersion! : metaVersion!;
    return {
      status: 400,
      body: rpcError(
        id,
        -32022,
        `Method 'server/discover' is not supported under protocol version '${clipDiagnosticSample(legacyVer)}'. Use 'initialize' or '${MCP_PROTOCOL_MODERN}'.`,
        { supported: [...SUPPORTED_PROTOCOL_VERSIONS] },
      ),
      meta: makeMeta({ era: "2025-11-25", method, isError: true, rpcErrorCode: -32022, errorCategory: "unsupported_protocol" }),
    };
  }

  // Reject mixed-era headers/meta when caller explicitly selects a legacy compat protocol version
  if (headerIsLegacyCompat) {
    if (metaVersion && !isAcceptedProtocolVersion(metaVersion)) {
      return {
        status: 400,
        body: rpcError(
          id,
          -32022,
          `Unsupported protocol version '${clipDiagnosticSample(metaVersion)}' in params._meta.`,
          { supported: [...SUPPORTED_PROTOCOL_VERSIONS] },
        ),
        meta: makeMeta({ era: "2025-11-25", method, isError: true, rpcErrorCode: -32022, errorCategory: "unsupported_protocol" }),
      };
    }
    if (metaVersion && metaVersion !== headerVersion) {
      return {
        status: 400,
        body: rpcError(
          id,
          -32020,
          `HeaderMismatch: MCP-Protocol-Version '${headerVersion}' does not match _meta protocolVersion '${clipDiagnosticSample(metaVersion)}'.`,
        ),
        meta: makeMeta({ era: "2025-11-25", method, isError: true, rpcErrorCode: -32020, errorCategory: "header_mismatch" }),
      };
    }
    if (headerMethod || headerName) {
      return {
        status: 400,
        body: rpcError(
          id,
          -32020,
          `HeaderMismatch: 'Mcp-Method' and 'Mcp-Name' headers cannot be combined with legacy protocol version '${headerVersion}'.`,
        ),
        meta: makeMeta({ era: "2025-11-25", method, isError: true, rpcErrorCode: -32020, errorCategory: "header_mismatch" }),
      };
    }
  }

  // Determine protocol era
  const isModernRequest =
    headerVersion === MCP_PROTOCOL_MODERN ||
    (!headerIsLegacyCompat &&
      (metaVersion === MCP_PROTOCOL_MODERN ||
        method === "server/discover" ||
        Boolean(headerMethod)));

  // Enforce MCP-Protocol-Version, _meta consistency, Mcp-Method matching, and reject stray Mcp-Name on modern ping/initialize/notifications-like handshake calls
  if (isModernRequest && isLegacyHandshakeMethod(method)) {
    if (!headerVersion) {
      return {
        status: 400,
        body: rpcError(
          id,
          -32020,
          `Missing required 'MCP-Protocol-Version' header (expected '${MCP_PROTOCOL_MODERN}').`,
        ),
        meta: makeMeta({ era: "2026-07-28", method, isError: true, rpcErrorCode: -32020, errorCategory: "header_mismatch" }),
      };
    }
    if (metaVersion && !isAcceptedProtocolVersion(metaVersion)) {
      return {
        status: 400,
        body: rpcError(
          id,
          -32022,
          `Unsupported protocol version '${clipDiagnosticSample(metaVersion)}' in params._meta.`,
          { supported: [...SUPPORTED_PROTOCOL_VERSIONS] },
        ),
        meta: makeMeta({ era: "2026-07-28", method, isError: true, rpcErrorCode: -32022, errorCategory: "unsupported_protocol" }),
      };
    }
    if (metaVersion && metaVersion !== headerVersion) {
      return {
        status: 400,
        body: rpcError(
          id,
          -32020,
          `HeaderMismatch: MCP-Protocol-Version '${clipDiagnosticSample(headerVersion)}' does not match _meta protocolVersion '${clipDiagnosticSample(metaVersion)}'.`,
        ),
        meta: makeMeta({ era: "2026-07-28", method, isError: true, rpcErrorCode: -32020, errorCategory: "header_mismatch" }),
      };
    }
    if (!headerMethod || headerMethod !== method) {
      return {
        status: 400,
        body: rpcError(
          id,
          -32020,
          `HeaderMismatch: 'Mcp-Method' header ('${clipDiagnosticSample(headerMethod ?? "")}') must match JSON-RPC method ('${clipDiagnosticSample(method)}').`,
        ),
        meta: makeMeta({ era: "2026-07-28", method, isError: true, rpcErrorCode: -32020, errorCategory: "header_mismatch" }),
      };
    }
    if (headerName) {
      return {
        status: 400,
        body: rpcError(
          id,
          -32020,
          `HeaderMismatch: unexpected 'Mcp-Name' header on non-named method '${clipDiagnosticSample(method)}'.`,
        ),
        meta: makeMeta({ era: "2026-07-28", method, isError: true, rpcErrorCode: -32020, errorCategory: "header_mismatch" }),
      };
    }
  }

  // ========================================================================
  // MODERN ERA: 2026-07-28
  // ========================================================================
  if (isModernRequest && !isLegacyHandshakeMethod(method)) {
    // 1. Check MCP-Protocol-Version header (SEP-2243 -> -32020)
    if (!headerVersion) {
      return {
        status: 400,
        body: rpcError(
          id,
          -32020,
          `Missing required 'MCP-Protocol-Version' header (expected '${MCP_PROTOCOL_MODERN}').`,
        ),
        meta: makeMeta({ era: "2026-07-28", method, isError: true, rpcErrorCode: -32020, errorCategory: "header_mismatch" }),
      };
    }

    // 2. Check _meta version compatibility (-32022)
    if (metaVersion && !isAcceptedProtocolVersion(metaVersion)) {
      return {
        status: 400,
        body: rpcError(
          id,
          -32022,
          `Unsupported protocol version '${clipDiagnosticSample(metaVersion)}' in params._meta.`,
          { supported: [...SUPPORTED_PROTOCOL_VERSIONS] },
        ),
        meta: makeMeta({ era: "2026-07-28", method, isError: true, rpcErrorCode: -32022, errorCategory: "unsupported_protocol" }),
      };
    }
    if (metaVersion && metaVersion !== headerVersion) {
      return {
        status: 400,
        body: rpcError(
          id,
          -32020,
          `HeaderMismatch: MCP-Protocol-Version '${clipDiagnosticSample(headerVersion)}' does not match _meta protocolVersion '${clipDiagnosticSample(metaVersion)}'.`,
        ),
        meta: makeMeta({ era: "2026-07-28", method, isError: true, rpcErrorCode: -32020, errorCategory: "header_mismatch" }),
      };
    }

    // 3. Check Mcp-Method header matches body.method (-32020)
    if (!headerMethod || headerMethod !== method) {
      return {
        status: 400,
        body: rpcError(
          id,
          -32020,
          `HeaderMismatch: 'Mcp-Method' header ('${clipDiagnosticSample(headerMethod ?? "")}') must match JSON-RPC method ('${clipDiagnosticSample(method)}').`,
        ),
        meta: makeMeta({ era: "2026-07-28", method, isError: true, rpcErrorCode: -32020, errorCategory: "header_mismatch" }),
      };
    }

    // Reject stray Mcp-Name on non-named methods (everything except tools/call)
    if (method !== "tools/call" && headerName) {
      return {
        status: 400,
        body: rpcError(
          id,
          -32020,
          `HeaderMismatch: unexpected 'Mcp-Name' header on non-named method '${clipDiagnosticSample(method)}'.`,
        ),
        meta: makeMeta({ era: "2026-07-28", method, isError: true, rpcErrorCode: -32020, errorCategory: "header_mismatch" }),
      };
    }

    // 4. Check required per-request _meta fields (-32602 per 2026-07-28 spec)
    if (!metaEnvelope) {
      return {
        status: 400,
        body: rpcError(
          id,
          -32602,
          `Missing required 'params._meta' containing '${META_PROTOCOL_VERSION}' and '${META_CLIENT_CAPABILITIES}'.`,
        ),
        meta: makeMeta({
          era: "2026-07-28",
          method,
          isError: true,
          rpcErrorCode: -32602,
          errorCategory: "invalid_params_type_or_missing",
          invalidParamKeys: ["_meta"],
        }),
      };
    }
    if (!metaVersion) {
      return {
        status: 400,
        body: rpcError(id, -32602, `Missing required '_meta["${META_PROTOCOL_VERSION}"]'.`),
        meta: makeMeta({
          era: "2026-07-28",
          method,
          isError: true,
          rpcErrorCode: -32602,
          errorCategory: "invalid_params_type_or_missing",
          invalidParamKeys: ["_meta"],
        }),
      };
    }
    if (!isRecord(metaEnvelope[META_CLIENT_CAPABILITIES])) {
      return {
        status: 400,
        body: rpcError(
          id,
          -32602,
          `Missing required object '_meta["${META_CLIENT_CAPABILITIES}"]' (use {} if none).`,
        ),
        meta: makeMeta({
          era: "2026-07-28",
          method,
          isError: true,
          rpcErrorCode: -32602,
          errorCategory: "invalid_params_type_or_missing",
          invalidParamKeys: ["_meta"],
        }),
      };
    }

    const serverMeta = {
      [META_SERVER_INFO]: {
        name: surfaceMeta.name,
        title: surfaceMeta.title,
        version: SERVER_VERSION,
      },
    };
    const discoverServerMeta = {
      [META_SERVER_INFO]: {
        name: surfaceMeta.name,
        title: surfaceMeta.title,
        version: SERVER_VERSION,
        icons: SERVER_ICONS.map((icon) => ({ ...icon, sizes: [...icon.sizes] })),
      },
    };

    if (method === "server/discover") {
      return {
        status: 200,
        body: rpcResult(id, {
          resultType: "complete",
          supportedVersions: [...SUPPORTED_PROTOCOL_VERSIONS],
          capabilities: { tools: { listChanged: false } },
          instructions: surfaceMeta.instructions,
          ttlMs: CACHE_TTL_DISCOVER_MS,
          cacheScope: "public",
          _meta: discoverServerMeta,
        }),
        meta: makeMeta({ era: "2026-07-28", method, isError: false, errorCategory: "ok" }),
      };
    }

    if (method === "tools/list") {
      return {
        status: 200,
        body: rpcResult(id, {
          resultType: "complete",
          tools: getToolsForSurface(surface),
          ttlMs: CACHE_TTL_TOOLS_LIST_MS,
          cacheScope: "public",
          _meta: serverMeta,
        }),
        meta: makeMeta({ era: "2026-07-28", method, isError: false, errorCategory: "ok" }),
      };
    }

    if (method === "tools/call") {
      const toolName = typeof params.name === "string" ? params.name : null;
      const toolMode = extractSafeToolMode(toolName, params.arguments);
      if (!toolName) {
        return {
          status: 400,
          body: rpcError(id, -32602, "tools/call requires string 'params.name'."),
          meta: makeMeta({
            era: "2026-07-28",
            method,
            isError: true,
            rpcErrorCode: -32602,
            errorCategory: "invalid_params_type_or_missing",
            invalidParamKeys: ["name"],
          }),
        };
      }
      if (!decodedHeaderName.ok) {
        return {
          status: 400,
          body: rpcError(id, -32020, "HeaderMismatch: malformed base64-encoded 'Mcp-Name' header."),
          meta: makeMeta({
            tool: toolName,
            toolMode,
            era: "2026-07-28",
            method,
            isError: true,
            rpcErrorCode: -32020,
            errorCategory: "header_mismatch",
          }),
        };
      }
      if (!decodedHeaderName.value || decodedHeaderName.value !== toolName) {
        return {
          status: 400,
          body: rpcError(
            id,
            -32020,
            `HeaderMismatch: 'Mcp-Name' header ('${clipDiagnosticSample(decodedHeaderName.value ?? "")}') must match tool name ('${clipDiagnosticSample(toolName)}').`,
          ),
          meta: makeMeta({
            tool: toolName,
            toolMode,
            era: "2026-07-28",
            method,
            isError: true,
            rpcErrorCode: -32020,
            errorCategory: "header_mismatch",
          }),
        };
      }
      if (!isToolAllowedOnSurface(toolName, surface)) {
        return {
          status: 400,
          body: rpcError(
            id,
            -32602,
            `Tool '${clipDiagnosticSample(toolName)}' is not exposed on MCP surface '${surface}'.`,
          ),
          meta: makeMeta({
            tool: toolName,
            toolMode,
            era: "2026-07-28",
            method,
            isError: true,
            rpcErrorCode: -32602,
            errorCategory: "invalid_params_type_or_missing",
            invalidParamKeys: ["name"],
          }),
        };
      }

      try {
        const res = executeToolCall(toolName, params.arguments);
        return {
          status: 200,
          body: rpcResult(id, {
            resultType: "complete",
            ...(res.structuredContent !== undefined
              ? { structuredContent: res.structuredContent }
              : {}),
            content: res.content,
            isError: res.isError,
            _meta: serverMeta,
          }),
          meta: makeMeta({
            tool: toolName,
            toolMode,
            era: "2026-07-28",
            method,
            isError: res.isError,
            errorCategory: res.isError ? (res.errorCategory ?? "tool_is_error_domain") : "ok",
          }),
        };
      } catch (err) {
        if (err instanceof InvalidParamsError) {
          return {
            status: 400,
            body: rpcError(id, -32602, err.message),
            meta: makeMeta({
              tool: toolName,
              toolMode,
              era: "2026-07-28",
              method,
              isError: true,
              rpcErrorCode: -32602,
              errorCategory: err.category,
              invalidParamKeys: err.paramKeys,
            }),
          };
        }
        return {
          status: 500,
          body: rpcError(id, -32603, "Internal server error while executing tool."),
          meta: makeMeta({
            tool: toolName,
            toolMode,
            era: "2026-07-28",
            method,
            isError: true,
            rpcErrorCode: -32603,
            errorCategory: "internal_error",
          }),
        };
      }
    }

    return {
      status: 404,
      body: rpcError(id, -32601, `Method '${clipDiagnosticSample(method)}' is not supported.`),
      meta: makeMeta({ era: "2026-07-28", method, isError: true, rpcErrorCode: -32601, errorCategory: "method_not_found" }),
    };
  }

  // ========================================================================
  // LEGACY ERA: 2025-11-25 (strictly omits resultType, ttlMs, cacheScope!)
  // ========================================================================
  if (!isModernRequest && (headerMethod || headerName)) {
    return {
      status: 400,
      body: rpcError(
        id,
        -32020,
        `HeaderMismatch: 'Mcp-Method' and 'Mcp-Name' headers require 'MCP-Protocol-Version: ${MCP_PROTOCOL_MODERN}'.`,
      ),
      meta: makeMeta({ era: "2025-11-25", method, isError: true, rpcErrorCode: -32020, errorCategory: "header_mismatch" }),
    };
  }

  if (method === "initialize") {
    // Dual-era MCP 2026-07-28 rule: legacy handshake MUST negotiate a legacy compat version (default 2025-11-25), never 2026-07-28.
    const requestedVersion =
      typeof params.protocolVersion === "string" ? params.protocolVersion.trim() : null;
    const negotiatedVersion =
      requestedVersion && isLegacyCompatVersion(requestedVersion)
        ? requestedVersion
        : headerIsLegacyCompat
          ? headerVersion!
          : MCP_PROTOCOL_LEGACY;
    return {
      status: 200,
      body: rpcResult(id, {
        protocolVersion: negotiatedVersion,
        capabilities: {
          tools: { listChanged: false },
        },
        serverInfo: {
          name: surfaceMeta.name,
          title: surfaceMeta.title,
          version: SERVER_VERSION,
          icons: SERVER_ICONS.map((icon) => ({ ...icon, sizes: [...icon.sizes] })),
        },
        instructions: surfaceMeta.instructions,
      }),
      meta: makeMeta({ era: "2025-11-25", method, isError: false, errorCategory: "ok" }),
    };
  }

  if (method === "ping") {
    return {
      status: 200,
      body: rpcResult(id, {}),
      meta: makeMeta({ era: "2025-11-25", method, isError: false, errorCategory: "ok" }),
    };
  }

  if (method === "tools/list") {
    return {
      status: 200,
      body: rpcResult(id, {
        tools: getToolsForSurface(surface),
      }),
      meta: makeMeta({ era: "2025-11-25", method, isError: false, errorCategory: "ok" }),
    };
  }

  if (method === "tools/call") {
    const toolName = typeof params.name === "string" ? params.name : null;
    const toolMode = extractSafeToolMode(toolName, params.arguments);
    if (!toolName) {
      return {
        status: 400,
        body: rpcError(id, -32602, "tools/call requires string 'params.name'."),
        meta: makeMeta({
          era: "2025-11-25",
          method,
          isError: true,
          rpcErrorCode: -32602,
          errorCategory: "invalid_params_type_or_missing",
          invalidParamKeys: ["name"],
        }),
      };
    }
    if (!isToolAllowedOnSurface(toolName, surface)) {
      return {
        status: 400,
        body: rpcError(
          id,
          -32602,
          `Tool '${clipDiagnosticSample(toolName)}' is not exposed on MCP surface '${surface}'.`,
        ),
        meta: makeMeta({
          tool: toolName,
          toolMode,
          era: "2025-11-25",
          method,
          isError: true,
          rpcErrorCode: -32602,
          errorCategory: "invalid_params_type_or_missing",
          invalidParamKeys: ["name"],
        }),
      };
    }
    try {
      const res = executeToolCall(toolName, params.arguments);
      return {
        status: 200,
        body: rpcResult(id, {
          ...(res.structuredContent !== undefined
            ? { structuredContent: res.structuredContent }
            : {}),
          content: res.content,
          isError: res.isError,
        }),
        meta: makeMeta({
          tool: toolName,
          toolMode,
          era: "2025-11-25",
          method,
          isError: res.isError,
          errorCategory: res.isError ? (res.errorCategory ?? "tool_is_error_domain") : "ok",
        }),
      };
    } catch (err) {
      if (err instanceof InvalidParamsError) {
        return {
          status: 400,
          body: rpcError(id, -32602, err.message),
          meta: makeMeta({
            tool: toolName,
            toolMode,
            era: "2025-11-25",
            method,
            isError: true,
            rpcErrorCode: -32602,
            errorCategory: err.category,
            invalidParamKeys: err.paramKeys,
          }),
        };
      }
      return {
        status: 500,
        body: rpcError(id, -32603, "Internal server error while executing tool."),
        meta: makeMeta({
          tool: toolName,
          toolMode,
          era: "2025-11-25",
          method,
          isError: true,
          rpcErrorCode: -32603,
          errorCategory: "internal_error",
        }),
      };
    }
  }

  return {
    status: 404,
    body: rpcError(id, -32601, `Method '${clipDiagnosticSample(method)}' is not supported.`),
    meta: makeMeta({ era: "2025-11-25", method, isError: true, rpcErrorCode: -32601, errorCategory: "method_not_found" }),
  };
}
