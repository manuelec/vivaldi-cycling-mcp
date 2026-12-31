import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { handleRequest, ICON_SVG } from "../src/index.ts";
import {
  ALLOWED_TELEMETRY_PARAM_KEYS,
  buildAnalyticsDataPoint,
  buildTelemetryRecord,
  classifyClientFamily,
  EphemeralRateLimiter,
  hashClientIp,
  parseAllowedOrigins,
  sanitizeOriginHost,
  sanitizeParamKeys,
  type AnalyticsEngineDataPoint,
  type AnalyticsEngineDatasetLike,
} from "../src/security.ts";
import { MAX_REQUEST_BYTES, MCP_PROTOCOL_LEGACY, MCP_PROTOCOL_MODERN, SERVER_VERSION } from "../src/types.ts";

const MODERN_META = {
  "io.modelcontextprotocol/protocolVersion": MCP_PROTOCOL_MODERN,
  "io.modelcontextprotocol/clientCapabilities": {},
};

function makePost(body: unknown, headers: Record<string, string> = {}): Request {
  return new Request("https://mcp.vivaldi-cycling.app/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

test("MCP 2026-07-28 server/discover, deterministic tools/list, dual tools/call, and notifications", async () => {
  const discoverRes = await handleRequest(
    makePost(
      { jsonrpc: "2.0", id: 1, method: "server/discover", params: { _meta: MODERN_META } },
      {
        "MCP-Protocol-Version": MCP_PROTOCOL_MODERN,
        "Mcp-Method": "server/discover",
      },
    ),
  );
  assert.equal(discoverRes.status, 200);
  assert.equal(discoverRes.headers.get("cache-control"), "no-store");
  const discoverVary = (discoverRes.headers.get("vary") ?? "").toLowerCase();
  assert.ok(discoverVary.includes("mcp-protocol-version"), `Expected MCP-Protocol-Version in Vary, got: ${discoverVary}`);
  assert.ok(discoverVary.includes("mcp-method"), `Expected Mcp-Method in Vary, got: ${discoverVary}`);
  const discover = (await discoverRes.json()) as {
    result: {
      resultType: string;
      cacheScope: string;
      ttlMs: number;
      supportedVersions: string[];
      _meta: { "io.modelcontextprotocol/serverInfo": { version: string } };
    };
  };
  assert.equal(discover.result.resultType, "complete");
  assert.equal(discover.result.cacheScope, "public");
  assert.equal(typeof discover.result.ttlMs, "number");
  assert.equal(discover.result._meta["io.modelcontextprotocol/serverInfo"].version, "1.1.4");
  assert.equal(discover.result._meta["io.modelcontextprotocol/serverInfo"].version, SERVER_VERSION);
  assert.deepEqual(discover.result.supportedVersions, [MCP_PROTOCOL_MODERN, MCP_PROTOCOL_LEGACY]);

  const listRes = await handleRequest(
    makePost(
      { jsonrpc: "2.0", id: 2, method: "tools/list", params: { _meta: MODERN_META } },
      {
        "MCP-Protocol-Version": MCP_PROTOCOL_MODERN,
        "Mcp-Method": "tools/list",
      },
    ),
  );
  assert.equal(listRes.status, 200);
  const list = (await listRes.json()) as {
    result: {
      resultType: string;
      ttlMs: number;
      cacheScope: string;
      tools: Array<{
        name: string;
        title: string;
        outputSchema: { type: string };
        annotations: Record<string, unknown>;
      }>;
    };
  };
  assert.equal(list.result.resultType, "complete");
  assert.deepEqual(
    list.result.tools.map((t) => t.name),
    [
      "optimize_climb_pacing",
      "analyze_route_gpx",
      "calculate_fueling_plan",
      "calculate_cycling_physiology",
      "generate_training_plan",
    ],
  );
  for (const tool of list.result.tools) {
    assert.ok(tool.title);
    assert.equal(tool.outputSchema.type, "object");
    assert.equal(tool.annotations.readOnlyHint, true);
    assert.equal(tool.annotations.destructiveHint, false);
    assert.equal(tool.annotations.idempotentHint, true);
    assert.equal(tool.annotations.openWorldHint, false);
  }

  const callRes = await handleRequest(
    makePost(
      {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "calculate_fueling_plan",
          arguments: { durationMinutes: 120, weightKg: 70 },
          _meta: MODERN_META,
        },
      },
      {
        "MCP-Protocol-Version": MCP_PROTOCOL_MODERN,
        "Mcp-Method": "tools/call",
        "Mcp-Name": "calculate_fueling_plan",
      },
    ),
  );
  assert.equal(callRes.status, 200);
  const call = (await callRes.json()) as {
    result: {
      resultType: string;
      structuredContent: { choGPerH: number };
      content: Array<{ type: string; text: string }>;
      isError: boolean;
    };
  };
  assert.equal(call.result.resultType, "complete");
  assert.equal(call.result.isError, false);
  assert.ok(call.result.structuredContent.choGPerH > 0);
  assert.deepEqual(JSON.parse(call.result.content[0].text), call.result.structuredContent);

  const notifRes = await handleRequest(
    makePost(
      { jsonrpc: "2.0", method: "notifications/cancelled", params: { _meta: MODERN_META } },
      { "MCP-Protocol-Version": MCP_PROTOCOL_MODERN },
    ),
  );
  assert.equal(notifRes.status, 202);
});

test("MCP 2026-07-28 error codes (-32020, -32022, -32600, -32602), legacy discover rejection, and notification header checks", async () => {
  // Missing MCP-Protocol-Version -> -32020 & Cache-Control: no-store
  const missingVer = await handleRequest(
    makePost(
      { jsonrpc: "2.0", id: 10, method: "server/discover", params: { _meta: MODERN_META } },
      { "Mcp-Method": "server/discover" },
    ),
  );
  assert.equal(missingVer.status, 400);
  assert.equal(missingVer.headers.get("cache-control"), "no-store");
  assert.equal(((await missingVer.json()) as { error: { code: number } }).error.code, -32020);

  // L5: Missing Mcp-Method on tools/list MUST return 400 with Cache-Control: no-store
  const missingMethod = await handleRequest(
    makePost(
      { jsonrpc: "2.0", id: 101, method: "tools/list", params: { _meta: MODERN_META } },
      { "MCP-Protocol-Version": MCP_PROTOCOL_MODERN },
    ),
  );
  assert.equal(missingMethod.status, 400);
  assert.equal(missingMethod.headers.get("cache-control"), "no-store");

  // Mcp-Name mismatch -> -32020
  const badName = await handleRequest(
    makePost(
      {
        jsonrpc: "2.0",
        id: 11,
        method: "tools/call",
        params: {
          name: "calculate_fueling_plan",
          arguments: { durationMinutes: 120, weightKg: 70 },
          _meta: MODERN_META,
        },
      },
      {
        "MCP-Protocol-Version": MCP_PROTOCOL_MODERN,
        "Mcp-Method": "tools/call",
        "Mcp-Name": "optimize_climb_pacing",
      },
    ),
  );
  assert.equal(badName.status, 400);
  assert.equal(((await badName.json()) as { error: { code: number } }).error.code, -32020);

  // Unsupported protocol version -> -32022
  const unsupp = await handleRequest(
    makePost(
      { jsonrpc: "2.0", id: 12, method: "tools/list", params: { _meta: MODERN_META } },
      { "MCP-Protocol-Version": "2099-01-01" },
    ),
  );
  assert.equal(unsupp.status, 400);
  assert.equal(((await unsupp.json()) as { error: { code: number } }).error.code, -32022);

  // L8: server/discover under legacy 2025-11-25 -> 400 / -32022
  const legacyDiscover = await handleRequest(
    makePost(
      { jsonrpc: "2.0", id: 120, method: "server/discover" },
      { "MCP-Protocol-Version": MCP_PROTOCOL_LEGACY },
    ),
  );
  assert.equal(legacyDiscover.status, 400);
  assert.equal(((await legacyDiscover.json()) as { error: { code: number } }).error.code, -32022);

  // L8: notification with mismatched Mcp-Method -> 400 / -32020
  const badNotif = await handleRequest(
    makePost(
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { "MCP-Protocol-Version": MCP_PROTOCOL_MODERN, "Mcp-Method": "WRONG" },
    ),
  );
  assert.equal(badNotif.status, 400);
  assert.equal(((await badNotif.json()) as { error: { code: number } }).error.code, -32020);

  // L7 + v1.1.1: invalid JSON-RPC id types (null, non-integer float, boolean, object, array) -> 400 / -32600
  for (const badId of [null, 1.5, -0.25, true, false, {}, []]) {
    const res = await handleRequest(
      makePost({ jsonrpc: "2.0", id: badId, method: "tools/list" }),
    );
    assert.equal(res.status, 400, `id=${JSON.stringify(badId)} must return 400`);
    assert.equal(((await res.json()) as { error: { code: number } }).error.code, -32600);
  }

  // Missing _meta -> -32602
  const noMeta = await handleRequest(
    makePost(
      { jsonrpc: "2.0", id: 13, method: "tools/list", params: {} },
      { "MCP-Protocol-Version": MCP_PROTOCOL_MODERN, "Mcp-Method": "tools/list" },
    ),
  );
  assert.equal(noMeta.status, 400);
  assert.equal(((await noMeta.json()) as { error: { code: number } }).error.code, -32602);

  // Unknown tool -> -32602 (never retired -32002 or -32042)
  const unknownTool = await handleRequest(
    makePost(
      {
        jsonrpc: "2.0",
        id: 14,
        method: "tools/call",
        params: { name: "does_not_exist", arguments: {}, _meta: MODERN_META },
      },
      {
        "MCP-Protocol-Version": MCP_PROTOCOL_MODERN,
        "Mcp-Method": "tools/call",
        "Mcp-Name": "does_not_exist",
      },
    ),
  );
  assert.equal(unknownTool.status, 400);
  const unkJson = (await unknownTool.json()) as { error: { code: number } };
  assert.equal(unkJson.error.code, -32602);
  assert.notEqual(unkJson.error.code, -32002);
  assert.notEqual(unkJson.error.code, -32042);

  // Runtime schema validation rejections -> -32602
  const invalidCalls: Array<[string, Record<string, unknown>]> = [
    ["analyze_route_gpx", { gpxXml: "<gpx/>", athlete: { ftpWatts: 250, weightKg: 70 }, intent: "bogus" }],
    ["calculate_fueling_plan", { durationMinutes: 120, weightKg: 70, scenario: "bogus" }],
    ["calculate_fueling_plan", { durationMinutes: 120, weightKg: 70, includeCaffeine: true, caffeineSensitivity: "bogus" }],
    ["optimize_climb_pacing", { lengthKm: 10, gainM: 700, athlete: { ftpWatts: 250, weightKg: 70 }, applyAltitudePhysiology: "false" }],
    ["optimize_climb_pacing", { lengthKm: 10, gainM: 700, athlete: { ftpWatts: 250, weightKg: 70 }, applyHeatPenalty: "false" }],
    ["optimize_climb_pacing", { lengthKm: 10, gainM: 700, athlete: { ftpWatts: 250, weightKg: 70 }, applyAltitudePhysiology: 1 }],
    ["optimize_climb_pacing", { lengthKm: 10, gainM: 700, athlete: { ftpWatts: 250, weightKg: 70 }, applyHeatPenalty: {} }],
    ["generate_training_plan", { athlete: { ftpWatts: 250, weightKg: 70 }, goal: { mesocycleType: "polarized", numWeeks: 4, mode: "hours" }, schedule: { availableDays: [true, true, false, true, false, true, false] } }],
    ["generate_training_plan", { athlete: { ftpWatts: 250, weightKg: 70 }, goal: { mesocycleType: "bogus", numWeeks: 4, mode: "tss", weeklyTss: 400 }, schedule: { availableDays: [true, true, false, true, false, true, false] } }],
    ["generate_training_plan", { athlete: { ftpWatts: 250, weightKg: 70 }, goal: { mesocycleType: "polarized", numWeeks: 4, mode: "tss", weeklyTss: 400 }, schedule: { availableDays: [true, false, false, false, false, false, false] } }],
  ];
  for (const [toolName, args] of invalidCalls) {
    const res = await handleRequest(
      makePost({
        jsonrpc: "2.0",
        id: 99,
        method: "tools/call",
        params: { name: toolName, arguments: args },
      }),
    );
    assert.equal(res.status, 400, `${toolName} ${JSON.stringify(args)} should return 400`);
    assert.equal(((await res.json()) as { error: { code: number } }).error.code, -32602);
  }

  const { buildMissingCapabilityError } = await import("../src/mcpHandler.ts");
  const capErr = buildMissingCapabilityError(15, ["sampling"]) as { error: { code: number } };
  assert.equal(capErr.error.code, -32021);
});

test("MCP 2025-11-25 legacy era omits resultType, ttlMs, and cacheScope", async () => {
  const initRes = await handleRequest(
    makePost({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: MCP_PROTOCOL_LEGACY, capabilities: {} },
    }),
  );
  assert.equal(initRes.status, 200);
  const init = (await initRes.json()) as {
    result: { protocolVersion: string; serverInfo: { version: string } };
  };
  assert.equal(init.result.protocolVersion, MCP_PROTOCOL_LEGACY);
  assert.equal(init.result.serverInfo.version, "1.1.4");
  assert.equal("resultType" in init.result, false);

  const notifRes = await handleRequest(
    makePost({ jsonrpc: "2.0", method: "notifications/initialized" }),
  );
  assert.equal(notifRes.status, 202);

  const listRes = await handleRequest(
    makePost({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
  );
  const list = (await listRes.json()) as { result: Record<string, unknown> };
  assert.equal("resultType" in list.result, false);
  assert.equal("ttlMs" in list.result, false);
  assert.equal("cacheScope" in list.result, false);

  const callRes = await handleRequest(
    makePost({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "calculate_fueling_plan", arguments: { durationMinutes: 120, weightKg: 70 } },
    }),
  );
  const call = (await callRes.json()) as { result: Record<string, unknown> };
  assert.equal("resultType" in call.result, false);
});

test("HTTP edge security: 405 GET/DELETE, 403 foreign Origin, 415 spoofed Content-Type, 413 >3MB, well-known routes, rate limit, zero-PII", async () => {
  const getRes = await handleRequest(new Request("https://mcp.vivaldi-cycling.app/mcp", { method: "GET" }));
  assert.equal(getRes.status, 405);
  assert.equal(getRes.headers.get("cache-control"), "no-store");

  const delRes = await handleRequest(new Request("https://mcp.vivaldi-cycling.app/mcp", { method: "DELETE" }));
  assert.equal(delRes.status, 405);
  assert.equal(delRes.headers.get("cache-control"), "no-store");

  const badOrigin = await handleRequest(
    makePost({ jsonrpc: "2.0", id: 1, method: "tools/list" }, { Origin: "https://evil.example" }),
  );
  assert.equal(badOrigin.status, 403);
  assert.equal(badOrigin.headers.get("cache-control"), "no-store");

  // L4: Spoofed Content-Type must be rejected with 415 + no-store
  const spoofedCt = await handleRequest(
    new Request("https://mcp.vivaldi-cycling.app/mcp", {
      method: "POST",
      headers: { "content-type": "text/plain; x=application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    }),
  );
  assert.equal(spoofedCt.status, 415);
  assert.equal(spoofedCt.headers.get("cache-control"), "no-store");

  assert.equal(
    (
      await handleRequest(
        makePost({ jsonrpc: "2.0", id: 1, method: "tools/list" }, { Origin: "https://claude.ai" }),
      )
    ).status,
    200,
  );

  // 413 on oversized HTTP body
  const bigRes = await handleRequest(
    new Request("https://mcp.vivaldi-cycling.app/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "a".repeat(MAX_REQUEST_BYTES + 100),
    }),
  );
  assert.equal(bigRes.status, 413);
  assert.equal(bigRes.headers.get("cache-control"), "no-store");

  // Health & SVG icon & well-known verification routes
  const health = await handleRequest(new Request("https://mcp.vivaldi-cycling.app/health"));
  assert.equal(health.status, 200);
  const icon = await handleRequest(new Request("https://mcp.vivaldi-cycling.app/icons/icon.svg"));
  assert.equal(icon.status, 200);
  assert.match(icon.headers.get("content-type") ?? "", /image\/svg\+xml/);

  assert.equal(
    (await handleRequest(new Request("https://mcp.vivaldi-cycling.app/.well-known/openai-apps-challenge"))).status,
    404,
  );
  const challenge = await handleRequest(
    new Request("https://mcp.vivaldi-cycling.app/.well-known/openai-apps-challenge"),
    { OPENAI_APPS_CHALLENGE: "verify-token-xyz" },
  );
  assert.equal(challenge.status, 200);
  assert.equal(challenge.headers.get("content-type"), "text/plain; charset=utf-8");
  assert.equal(await challenge.text(), "verify-token-xyz");

  const regAuth = await handleRequest(
    new Request("https://mcp.vivaldi-cycling.app/.well-known/mcp-registry-auth"),
    { MCP_REGISTRY_AUTH_PROOF: "v=MCPv1-proof" },
  );
  assert.equal(regAuth.status, 200);
  assert.equal(await regAuth.text(), "v=MCPv1-proof");

  // Hashed IP rate limiter & zero-PII telemetry
  const ipHash = await hashClientIp("203.0.113.42");
  assert.ok(!ipHash.includes("203.0.113.42"));
  assert.equal(ipHash.length, 32);

  const limiter = new EphemeralRateLimiter({ generalLimitPerMin: 2, gpxLimitPerMin: 1, globalBurstPerSec: 10 });
  assert.equal(limiter.check(ipHash, true, 1000).allowed, true);
  assert.equal(limiter.check(ipHash, true, 2000).allowed, false);
  assert.equal(limiter.check(ipHash, false, 3000).allowed, true);
  assert.equal(limiter.check(ipHash, false, 4000).allowed, true);
  assert.equal(limiter.check(ipHash, false, 5000).allowed, false);

  const tel = buildTelemetryRecord({ tool: "calculate_fueling_plan", status: 200, durationMs: 12, byteLength: 512 });
  assert.deepEqual(Object.keys(tel).sort(), ["durationMs", "payloadBucket", "status", "tool"]);
});

test("F3 FIXED: explicit MCP-Protocol-Version 2025-11-25 with Mcp-Method or Mcp-Name rejects mixed-era headers without leaking 2026-07-28 fields", async () => {
  const cases = [
    {
      label: "legacy + Mcp-Method + legacy _meta",
      body: {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/list",
        params: { _meta: { "io.modelcontextprotocol/protocolVersion": MCP_PROTOCOL_LEGACY } },
      },
      headers: { "MCP-Protocol-Version": MCP_PROTOCOL_LEGACY, "Mcp-Method": "tools/list" },
    },
    {
      label: "legacy + Mcp-Method (no _meta)",
      body: { jsonrpc: "2.0", id: 2, method: "tools/list" },
      headers: { "MCP-Protocol-Version": MCP_PROTOCOL_LEGACY, "Mcp-Method": "tools/list" },
    },
    {
      label: "legacy + Mcp-Name",
      body: {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "calculate_fueling_plan", arguments: { durationMinutes: 120, weightKg: 70 } },
      },
      headers: { "MCP-Protocol-Version": MCP_PROTOCOL_LEGACY, "Mcp-Name": "calculate_fueling_plan" },
    },
    {
      label: "legacy + modern _meta",
      body: {
        jsonrpc: "2.0",
        id: 4,
        method: "tools/list",
        params: { _meta: MODERN_META },
      },
      headers: { "MCP-Protocol-Version": MCP_PROTOCOL_LEGACY },
    },
  ];

  for (const c of cases) {
    const res = await handleRequest(makePost(c.body, c.headers));
    assert.equal(res.status, 400, `${c.label} must return 400`);
    const text = await res.text();
    const json = JSON.parse(text) as { error?: { code: number }; result?: Record<string, unknown> };
    assert.equal(json.error?.code, -32020, `${c.label} must return -32020`);
    assert.equal(text.includes("resultType"), false, `${c.label} must not leak resultType`);
    assert.equal(text.includes("ttlMs"), false, `${c.label} must not leak ttlMs`);
    assert.equal(text.includes("cacheScope"), false, `${c.label} must not leak cacheScope`);
  }
});

test("R3-1/R3-2 FIXED: 1.95 MB reflected payloads over POST /mcp are strictly clipped (< 500 B)", async () => {
  const huge = "A".repeat(1_950_000);

  // R3-1: 1.95 MB custom XML entity over live HTTP POST /mcp (2026-07-28)
  const entXml = `<gpx><trkpt lat="45" lon="10"><name>&${huge};</name><ele>100</ele></trkpt><trkpt lat="45.01" lon="10.01"><ele>100</ele></trkpt></gpx>`;
  const entRes = await handleRequest(
    makePost(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "analyze_route_gpx",
          arguments: { gpxXml: entXml, athlete: { ftpWatts: 250, weightKg: 70 } },
          _meta: MODERN_META,
        },
      },
      {
        "MCP-Protocol-Version": MCP_PROTOCOL_MODERN,
        "Mcp-Method": "tools/call",
        "Mcp-Name": "analyze_route_gpx",
      },
    ),
  );
  assert.equal(entRes.status, 200);
  const entText = await entRes.text();
  assert.ok(Buffer.byteLength(entText, "utf8") < 500, `entity HTTP response too large: ${entText.length}`);
  assert.equal((JSON.parse(entText) as { result: { isError: boolean } }).result.isError, true);

  // R3-2: 1.95 MB unknown tool (legacy 2025-11-25), bikeProfile, roadSurface, intent, missing Mcp-Name
  const reflectionCases: Array<{
    label: string;
    body: unknown;
    headers: Record<string, string>;
    expectedCode: number;
  }> = [
    {
      label: "unknown tool (legacy)",
      body: { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: huge, arguments: {} } },
      headers: { "MCP-Protocol-Version": MCP_PROTOCOL_LEGACY },
      expectedCode: -32602,
    },
    {
      label: "equipment.bikeProfile",
      body: {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "optimize_climb_pacing",
          arguments: { lengthKm: 5, gainM: 400, athlete: { ftpWatts: 250, weightKg: 70 }, equipment: { bikeProfile: huge } },
        },
      },
      headers: { "MCP-Protocol-Version": MCP_PROTOCOL_LEGACY },
      expectedCode: -32602,
    },
    {
      label: "equipment.roadSurface",
      body: {
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: {
          name: "optimize_climb_pacing",
          arguments: { lengthKm: 5, gainM: 400, athlete: { ftpWatts: 250, weightKg: 70 }, equipment: { roadSurface: huge } },
        },
      },
      headers: { "MCP-Protocol-Version": MCP_PROTOCOL_LEGACY },
      expectedCode: -32602,
    },
    {
      label: "intent enum",
      body: {
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: {
          name: "optimize_climb_pacing",
          arguments: { lengthKm: 5, gainM: 400, athlete: { ftpWatts: 250, weightKg: 70 }, intent: huge },
        },
      },
      headers: { "MCP-Protocol-Version": MCP_PROTOCOL_LEGACY },
      expectedCode: -32602,
    },
    {
      label: "missing Mcp-Name mismatch (2026-07-28)",
      body: {
        jsonrpc: "2.0",
        id: 6,
        method: "tools/call",
        params: { name: huge, arguments: {}, _meta: MODERN_META },
      },
      headers: { "MCP-Protocol-Version": MCP_PROTOCOL_MODERN, "Mcp-Method": "tools/call" },
      expectedCode: -32020,
    },
  ];

  for (const rc of reflectionCases) {
    const res = await handleRequest(makePost(rc.body, rc.headers));
    assert.equal(res.status, 400, `${rc.label} must return 400`);
    const text = await res.text();
    assert.ok(Buffer.byteLength(text, "utf8") < 500, `${rc.label} response too large: ${text.length}`);
    assert.equal((JSON.parse(text) as { error: { code: number } }).error.code, rc.expectedCode);
  }
});

test("HTTP HEAD returns 200 with identical headers and Content-Length on /icons/*, /health, and /; keeps 405 on MCP endpoints and 404 on removed calendar route", async () => {
  const headOkPaths = [
    "/icons/icon.svg",
    "/icons/icon-48.png",
    "/icons/icon-96.png",
    "/icons/icon-512.png",
    "/llms.txt",
    "/llms-full.txt",
    "/health",
    "/",
  ];

  for (const routePath of headOkPaths) {
    const url = `https://mcp.vivaldi-cycling.app${routePath}`;
    const getRes = await handleRequest(new Request(url, { method: "GET" }));
    const headRes = await handleRequest(new Request(url, { method: "HEAD" }));
    assert.equal(getRes.status, 200, `GET ${routePath} expected 200`);
    assert.equal(headRes.status, 200, `HEAD ${routePath} expected 200`);

    const getBytes = new Uint8Array(await getRes.arrayBuffer());
    const headBytes = new Uint8Array(await headRes.arrayBuffer());
    assert.equal(headBytes.byteLength, 0, `HEAD ${routePath} must return empty body`);
    assert.ok(getBytes.byteLength > 0, `GET ${routePath} expected non-empty body`);

    assert.equal(headRes.headers.get("content-type"), getRes.headers.get("content-type"));
    assert.equal(headRes.headers.get("cache-control"), getRes.headers.get("cache-control"));
    assert.equal(
      headRes.headers.get("content-security-policy"),
      getRes.headers.get("content-security-policy"),
    );
    assert.equal(headRes.headers.get("content-length"), String(getBytes.byteLength));
    assert.equal(getRes.headers.get("content-length"), String(getBytes.byteLength));
  }

  for (const mcpPath of ["/physics/mcp", "/training/mcp", "/mcp"]) {
    const headMcp = await handleRequest(
      new Request(`https://mcp.vivaldi-cycling.app${mcpPath}`, { method: "HEAD" }),
    );
    assert.equal(headMcp.status, 405, `HEAD ${mcpPath} must return 405`);
    assert.equal((await headMcp.arrayBuffer()).byteLength, 0);
  }

  const calHead = await handleRequest(
    new Request(`https://mcp.vivaldi-cycling.app${"/calendar" + "/mcp"}`, { method: "HEAD" }),
  );
  assert.equal(calHead.status, 404, "HEAD on removed calendar route must return 404");
  assert.equal((await calHead.arrayBuffer()).byteLength, 0);
});

test("v1.1.1 MCP 2026-07-28 compliance: isError omits structuredContent, Mcp-Name base64 sentinel decoding, and RL_GPX pre-parse", async () => {
  const badGpxArgs = { gpxXml: "<gpx><trk></trk></gpx>", athlete: { ftpWatts: 260, weightKg: 70 } };

  // 1. isError: true omits structuredContent in both 2026-07-28 and 2025-11-25
  const errModern = await handleRequest(
    makePost(
      {
        jsonrpc: "2.0",
        id: 201,
        method: "tools/call",
        params: { name: "analyze_route_gpx", arguments: badGpxArgs, _meta: MODERN_META },
      },
      {
        "MCP-Protocol-Version": MCP_PROTOCOL_MODERN,
        "Mcp-Method": "tools/call",
        "Mcp-Name": "analyze_route_gpx",
      },
    ),
  );
  assert.equal(errModern.status, 200);
  const errModernJson = (await errModern.json()) as { result: Record<string, unknown> };
  assert.equal(errModernJson.result.isError, true);
  assert.equal("structuredContent" in errModernJson.result, false);

  const errLegacy = await handleRequest(
    makePost({
      jsonrpc: "2.0",
      id: 202,
      method: "tools/call",
      params: { name: "analyze_route_gpx", arguments: badGpxArgs },
    }),
  );
  assert.equal(errLegacy.status, 200);
  const errLegacyJson = (await errLegacy.json()) as { result: Record<string, unknown> };
  assert.equal(errLegacyJson.result.isError, true);
  assert.equal("structuredContent" in errLegacyJson.result, false);

  // 2. Valid =?base64?...?= sentinel on Mcp-Name succeeds for calculate_fueling_plan
  const b64Fuel = `=?base64?${Buffer.from("calculate_fueling_plan", "utf8").toString("base64")}?=`;
  const b64Ok = await handleRequest(
    makePost(
      {
        jsonrpc: "2.0",
        id: 203,
        method: "tools/call",
        params: {
          name: "calculate_fueling_plan",
          arguments: { durationMinutes: 120, weightKg: 70 },
          _meta: MODERN_META,
        },
      },
      {
        "MCP-Protocol-Version": MCP_PROTOCOL_MODERN,
        "Mcp-Method": "tools/call",
        "Mcp-Name": b64Fuel,
      },
    ),
  );
  assert.equal(b64Ok.status, 200);
  assert.equal(((await b64Ok.json()) as { result: { isError: boolean } }).result.isError, false);

  // 3. Valid base64 Mcp-Name for analyze_route_gpx still hits RL_GPX pre-parse
  const b64Gpx = `=?base64?${Buffer.from("analyze_route_gpx", "utf8").toString("base64")}?=`;
  let gpxBucketHit = false;
  const b64Rl = await handleRequest(
    makePost(
      {
        jsonrpc: "2.0",
        id: 204,
        method: "tools/call",
        params: { name: "analyze_route_gpx", arguments: badGpxArgs, _meta: MODERN_META },
      },
      {
        "MCP-Protocol-Version": MCP_PROTOCOL_MODERN,
        "Mcp-Method": "tools/call",
        "Mcp-Name": b64Gpx,
        "cf-connecting-ip": "198.51.100.88",
      },
    ),
    {
      RL_GPX: {
        async limit() {
          gpxBucketHit = true;
          return { success: false };
        },
      },
    },
  );
  assert.equal(gpxBucketHit, true, "Base64-encoded Mcp-Name for analyze_route_gpx must hit RL_GPX pre-parse");
  assert.equal(b64Rl.status, 429);

  // 4. Malformed base64 / invalid UTF-8 / mismatched base64 Mcp-Name -> 400 / -32020
  for (const badHeader of [
    "=?base64?!!!invalid!!!?=",
    "=?base64?/w==?=",
    `=?base64?${Buffer.from("optimize_climb_pacing", "utf8").toString("base64")}?=`,
  ]) {
    const res = await handleRequest(
      makePost(
        {
          jsonrpc: "2.0",
          id: 205,
          method: "tools/call",
          params: {
            name: "calculate_fueling_plan",
            arguments: { durationMinutes: 120, weightKg: 70 },
            _meta: MODERN_META,
          },
        },
        {
          "MCP-Protocol-Version": MCP_PROTOCOL_MODERN,
          "Mcp-Method": "tools/call",
          "Mcp-Name": badHeader,
        },
      ),
    );
    assert.equal(res.status, 400, `Expected 400 for Mcp-Name=${badHeader}`);
    assert.equal(((await res.json()) as { error: { code: number } }).error.code, -32020);
  }
});

test("v1.1.2 discovery: GET/HEAD /llms.txt & /llms-full.txt (llmstxt.org v2.1) and Link rel=describedby on / & /health", async () => {
  const toolNames = [
    "optimize_climb_pacing",
    "analyze_route_gpx",
    "calculate_fueling_plan",
    "calculate_cycling_physiology",
    "generate_training_plan",
  ];
  const forbiddenPlatformRe = new RegExp(`\\b(?:str` + `ava|garmin|wahoo|zwift)\\b`, "i");
  const removedCalPath = "/calendar" + "/mcp";

  for (const routePath of ["/llms.txt", "/llms-full.txt"]) {
    const url = `https://mcp.vivaldi-cycling.app${routePath}`;
    const getRes = await handleRequest(new Request(url, { method: "GET" }));
    const headRes = await handleRequest(new Request(url, { method: "HEAD" }));
    assert.equal(getRes.status, 200);
    assert.equal(headRes.status, 200);
    assert.equal(getRes.headers.get("content-type"), "text/plain; charset=utf-8");
    assert.equal(headRes.headers.get("content-type"), "text/plain; charset=utf-8");
    assert.equal(getRes.headers.get("cache-control"), "public, max-age=3600");
    assert.equal(headRes.headers.get("cache-control"), "public, max-age=3600");
    assert.equal(getRes.headers.get("content-security-policy"), "default-src 'none'; sandbox");
    assert.equal(headRes.headers.get("content-security-policy"), "default-src 'none'; sandbox");

    const text = await getRes.text();
    const byteLen = Buffer.byteLength(text, "utf8");
    assert.equal(getRes.headers.get("content-length"), String(byteLen));
    assert.equal(headRes.headers.get("content-length"), String(byteLen));
    assert.equal((await headRes.arrayBuffer()).byteLength, 0);

    // llmstxt.org v2.1 structural markers
    assert.match(text, /^# Vivaldi Cycling MCP/);
    assert.match(text, /\n> .+/);
    assert.ok(text.includes("\nBase URL: https://mcp.vivaldi-cycling.app/\n"));
    for (const toolName of toolNames) {
      assert.ok(text.includes(toolName), `${routePath} must mention tool ${toolName}`);
    }
    assert.equal(forbiddenPlatformRe.test(text), false, `${routePath} must not mention third-party platforms`);
    assert.equal(text.includes(removedCalPath), false, `${routePath} must not mention removed calendar route`);
  }

  const llmsText = await (await handleRequest(new Request("https://mcp.vivaldi-cycling.app/llms.txt"))).text();
  for (const heading of [
    "## Endpoints",
    "## Deterministic Tools (5)",
    "## Client Installation",
    "## Documentation & Benchmark",
    "## Privacy & Safety",
  ]) {
    assert.ok(llmsText.includes(heading), `/llms.txt missing section ${heading}`);
  }
  const extractHttpsUrls = (text: string): Set<string> =>
    new Set(
      [...text.matchAll(/https:\/\/[^\s)>\]"'`]+/g)].map((m) =>
        m[0].replace(/[.,;:]+$/, ""),
      ),
    );
  const llmsUrls = extractHttpsUrls(llmsText);
  assert.ok(llmsText.includes("docs/METHODOLOGY_AND_BENCHMARK.md"));
  assert.ok(llmsUrls.has("https://vivaldi-cycling.app/en/mcp"));
  assert.ok(llmsUrls.has("https://vivaldi-cycling.app/mcp"));
  assert.ok(llmsText.includes("Grok Build"));
  assert.ok(llmsText.includes("ChatGPT"));
  assert.ok(llmsText.includes("Open-Meteo"));
  assert.ok(llmsText.includes("203"));
  assert.ok(llmsUrls.has("https://vivaldi-cycling.app/terms#mcp"));

  const llmsFullText = await (await handleRequest(new Request("https://mcp.vivaldi-cycling.app/llms-full.txt"))).text();
  const llmsFullUrls = extractHttpsUrls(llmsFullText);
  assert.ok(llmsFullText.includes(`Version: \`${SERVER_VERSION}\``));
  assert.ok(llmsFullText.includes("(`Vivaldi Cycling MCP`)"));
  assert.ok(llmsFullUrls.has("https://vivaldi-cycling.app/en/mcp"));
  assert.ok(llmsFullUrls.has("https://vivaldi-cycling.app/mcp"));
  assert.ok(llmsFullText.includes("Open-Meteo"));
  assert.ok(llmsFullText.includes("203"));
  assert.ok(llmsFullText.includes("107"));
  assert.ok(llmsFullText.includes("2-20 min"));

  // Connector-only initialize & server/discover instructions carry high-priority guidance within first 512 chars
  const initRes = await handleRequest(
    makePost({ jsonrpc: "2.0", id: 299, method: "initialize", params: { protocolVersion: MCP_PROTOCOL_LEGACY, capabilities: {} } }),
  );
  const initJson = (await initRes.json()) as {
    result: {
      serverInfo: { name: string; title: string; version: string };
      instructions: string;
    };
  };
  assert.equal(
    initJson.result.serverInfo.title,
    "Vivaldi Cycling — Climb Pacing, GPX, Power, Fueling & Training Coach",
  );
  const instr = initJson.result.instructions;
  assert.ok(instr.slice(0, 512).includes("placeholder"), "First 512 chars of instructions must anchor missing-data rule");
  assert.ok(
    instr.slice(0, 512).includes("custom climb-detection scripts"),
    "First 512 chars of instructions must anchor server-tool preference",
  );
  assert.ok(
    instr.includes("climb_vam") &&
      instr.includes("load_tss") &&
      instr.includes("effectiveCpW") &&
      instr.includes("durability2hEstimate") &&
      instr.includes(".fit/.tcx") &&
      instr.includes("analyze_route_gpx(elevationProfile)") &&
      instr.includes("wattsSamples") &&
      instr.includes("feasibility ladder") &&
      instr.includes("acclimatized: true") &&
      instr.includes("1-12 weeks per call") &&
      instr.includes("chain sequential blocks"),
  );
  assert.equal(/\boverrides?\b/i.test(instr), false, "Server instructions must avoid forbidden 'override(s)' phrasing");

  // Verify serverInfo.title on modern 2026-07-28 _meta and training surface
  const physDiscover = (await (
    await handleRequest(
      makePost(
        { jsonrpc: "2.0", id: 300, method: "server/discover", params: { _meta: MODERN_META } },
        { "MCP-Protocol-Version": MCP_PROTOCOL_MODERN, "Mcp-Method": "server/discover" },
      ),
    )
  ).json()) as {
    result: { _meta: { "io.modelcontextprotocol/serverInfo": { name: string; title: string; version: string } } };
  };
  assert.equal(
    physDiscover.result._meta["io.modelcontextprotocol/serverInfo"].title,
    "Vivaldi Cycling — Climb Pacing, GPX, Power, Fueling & Training Coach",
  );

  const trainInit = (await (
    await handleRequest(
      new Request("https://mcp.vivaldi-cycling.app/training/mcp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 301,
          method: "initialize",
          params: { protocolVersion: MCP_PROTOCOL_LEGACY, capabilities: {} },
        }),
      }),
    )
  ).json()) as {
    result: { serverInfo: { name: string; title: string; version: string }; instructions: string };
  };
  assert.equal(trainInit.result.serverInfo.title, "Vivaldi Cycling — Periodized Training Plan Engine");
  assert.ok(trainInit.result.instructions.includes("chain sequential blocks"));
  assert.equal(/\boverrides?\b/i.test(trainInit.result.instructions), false);

  const trainDiscover = (await (
    await handleRequest(
      new Request("https://mcp.vivaldi-cycling.app/training/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "MCP-Protocol-Version": MCP_PROTOCOL_MODERN,
          "Mcp-Method": "server/discover",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 302,
          method: "server/discover",
          params: { _meta: MODERN_META },
        }),
      }),
    )
  ).json()) as {
    result: { _meta: { "io.modelcontextprotocol/serverInfo": { name: string; title: string; version: string } } };
  };
  assert.equal(
    trainDiscover.result._meta["io.modelcontextprotocol/serverInfo"].title,
    "Vivaldi Cycling — Periodized Training Plan Engine",
  );

  // Verify bikeProfile inline preset docs and analyze_route_gpx .fit/.tcx description via tools/list
  const listJson = (await (
    await handleRequest(makePost({ jsonrpc: "2.0", id: 303, method: "tools/list" }))
  ).json()) as {
    result: {
      tools: Array<{
        name: string;
        description: string;
        inputSchema: {
          properties?: Record<string, { properties?: Record<string, { description?: string }>; description?: string }>;
          oneOf?: Array<{ properties?: Record<string, { const?: string; description?: string }> }>;
        };
      }>;
    };
  };
  const optTool = listJson.result.tools.find((t) => t.name === "optimize_climb_pacing")!;
  const gpxTool = listJson.result.tools.find((t) => t.name === "analyze_route_gpx")!;
  const physTool = listJson.result.tools.find((t) => t.name === "calculate_cycling_physiology")!;
  const climbVamBranch = physTool.inputSchema.oneOf?.find((b) => b.properties?.mode?.const === "climb_vam");
  const bikeDescs = [
    optTool.inputSchema.properties?.equipment?.properties?.bikeProfile?.description ?? "",
    gpxTool.inputSchema.properties?.equipment?.properties?.bikeProfile?.description ?? "",
    climbVamBranch?.properties?.bikeProfile?.description ?? "",
  ];
  for (const desc of bikeDescs) {
    for (const token of [
      "standard_road_hoods",
      "0.32 m²",
      "race_road_drops",
      "0.30 m²",
      "Cervelo S5",
      "pro_aero_road",
      "0.26 m²",
      "skinsuit",
      "tt_aero",
      "0.22 m²",
      "endurance_upright",
      "0.38 m²",
      "gravel_upright",
      "0.42 m²",
    ]) {
      assert.ok(desc.includes(token), `bikeProfile description missing '${token}': ${desc}`);
    }
  }
  assert.ok(
    gpxTool.description.includes(".fit") &&
      gpxTool.description.includes(".tcx") &&
      gpxTool.description.includes("automatic climb detection"),
    `analyze_route_gpx description must document .fit/.tcx elevationProfile support: ${gpxTool.description}`,
  );

  const rootJson = (await (await handleRequest(new Request("https://mcp.vivaldi-cycling.app/"))).json()) as {
    name: string;
    website: string;
    websiteIt: string;
  };
  assert.equal(rootJson.name, "Vivaldi Cycling MCP");
  assert.equal(rootJson.website, "https://vivaldi-cycling.app/en/mcp");
  assert.equal(rootJson.websiteIt, "https://vivaldi-cycling.app/mcp");

  // Link: </llms.txt>; rel="describedby" and X-Frame-Options: DENY on GET & HEAD / and /health
  for (const routePath of ["/", "/health"]) {
    for (const method of ["GET", "HEAD"]) {
      const res = await handleRequest(new Request(`https://mcp.vivaldi-cycling.app${routePath}`, { method }));
      assert.equal(res.status, 200);
      assert.equal(
        res.headers.get("link"),
        '</llms.txt>; rel="describedby"',
        `${method} ${routePath} must emit Link: </llms.txt>; rel="describedby"`,
      );
      assert.equal(
        res.headers.get("x-frame-options"),
        "DENY",
        `${method} ${routePath} must emit X-Frame-Options: DENY`,
      );
    }
  }
});

test("security hardening: multi-climb optimize_climb_pacing (>=5 climbs) routes to RL_GPX while <=4 stays in RL_GENERAL; X-Frame-Options: DENY emitted on POST", async () => {
  const mkClimbs = (count: number) =>
    Array.from({ length: count }, (_, idx) => ({
      name: `Climb ${idx + 1}`,
      lengthKm: 4,
      gainM: 280,
      startElevationM: 400,
    }));

  // 4 climbs stays in RL_GENERAL (does not invoke RL_GPX)
  let gpxHitOn4 = false;
  const res4 = await handleRequest(
    makePost(
      {
        jsonrpc: "2.0",
        id: 301,
        method: "tools/call",
        params: {
          name: "optimize_climb_pacing",
          arguments: { climbs: mkClimbs(4), athlete: { ftpWatts: 250, weightKg: 70 } },
        },
      },
      { "cf-connecting-ip": "198.51.100.44" },
    ),
    {
      RL_GENERAL: { async limit() { return { success: true }; } },
      RL_GPX: { async limit() { gpxHitOn4 = true; return { success: false }; } },
    },
  );
  assert.equal(gpxHitOn4, false, "4-climb optimize_climb_pacing must stay in RL_GENERAL");
  assert.equal(res4.status, 200);
  assert.equal(res4.headers.get("x-frame-options"), "DENY");

  // 5 climbs upgrades to RL_GPX (returns 429 when RL_GPX rejects)
  let gpxHitOn5 = false;
  const res5 = await handleRequest(
    makePost(
      {
        jsonrpc: "2.0",
        id: 302,
        method: "tools/call",
        params: {
          name: "optimize_climb_pacing",
          arguments: { climbs: mkClimbs(5), athlete: { ftpWatts: 250, weightKg: 70 } },
        },
      },
      { "cf-connecting-ip": "198.51.100.45" },
    ),
    {
      RL_GENERAL: { async limit() { return { success: true }; } },
      RL_GPX: { async limit() { gpxHitOn5 = true; return { success: false }; } },
    },
  );
  assert.equal(gpxHitOn5, true, "5-climb optimize_climb_pacing must invoke RL_GPX");
  assert.equal(res5.status, 429);
  assert.equal(res5.headers.get("x-frame-options"), "DENY");
});

test("WAE MCP_METRICS helpers: client family, origin host, param key sanitization, and data-point schema", () => {
  // Coarse client family buckets (never echoes raw UA)
  assert.equal(classifyClientFamily("Claude-User"), "claude_web");
  assert.equal(classifyClientFamily("claude-code/2.1.358 (sdk-cli)"), "claude_code");
  assert.equal(classifyClientFamily("antigravity-client/2.43.1"), "antigravity");
  assert.equal(classifyClientFamily("ChatGPT-User/1.0"), "chatgpt");
  assert.equal(classifyClientFamily("GrokBot/1.0"), "grok");
  assert.equal(classifyClientFamily("VSCode-Copilot/1.99"), "vscode");
  assert.equal(classifyClientFamily("Glama/1.0"), "glama");
  assert.equal(classifyClientFamily("SentinelOracle/0.1"), "bot_crawler");
  assert.equal(classifyClientFamily("alalanet-prober/1.0"), "bot_crawler");
  assert.equal(classifyClientFamily("mcpbeat/0.1"), "bot_crawler");
  assert.equal(classifyClientFamily("curl/8.7.1"), "node_cli");
  assert.equal(classifyClientFamily("Mozilla/5.0 CustomBrowser/9.9"), "other");
  assert.equal(classifyClientFamily(null), "other");

  // Origin host sanitization (allowlisted hostname only, never private/attacker hostnames)
  const allowed = parseAllowedOrigins();
  assert.equal(sanitizeOriginHost("https://claude.ai", allowed), "claude.ai");
  assert.equal(sanitizeOriginHost("https://private.attacker.example", allowed), "disallowed_origin");
  assert.equal(sanitizeOriginHost(null, allowed), "none");

  // Param key sanitization (strict schema allowlist, normalized array indices, max 5, deduped, collapses unknown keys)
  assert.equal(
    sanitizeParamKeys([
      "goal.weeks",
      "goal.weeks",
      "climbs[0].lengthKm",
      "weightKg",
      "mario_rossi_ftp",
      "bad email@secret.com",
      "key=SECRET_VALUE",
      "numWeeks",
      "ftpWatts",
      "cpWatts",
      "wPrimeJ",
    ]),
    "goal.other_unknown_key,climbs[].lengthKm,weightKg,other_unknown_key,numWeeks",
  );

  // Drift guard: every input schema property key is covered by ALLOWED_TELEMETRY_PARAM_KEYS
  for (const file of fs.readdirSync(path.join(process.cwd(), "schemas")).filter((f) => f.endsWith(".input.schema.json"))) {
    const schema = JSON.parse(fs.readFileSync(path.join(process.cwd(), "schemas", file), "utf8")) as unknown;
    const walk = (node: unknown) => {
      if (!node || typeof node !== "object") return;
      const obj = node as Record<string, unknown>;
      if (obj.properties && typeof obj.properties === "object") {
        for (const [k, v] of Object.entries(obj.properties as Record<string, unknown>)) {
          assert.ok(
            ALLOWED_TELEMETRY_PARAM_KEYS.has(k),
            `Schema key '${k}' from ${file} missing in ALLOWED_TELEMETRY_PARAM_KEYS`,
          );
          walk(v);
        }
      }
      if (obj.items) walk(obj.items);
      if (Array.isArray(obj.oneOf)) obj.oneOf.forEach(walk);
      if (Array.isArray(obj.anyOf)) obj.anyOf.forEach(walk);
    };
    walk(schema);
  }

  // buildAnalyticsDataPoint enforces closed enums & 11 blobs / 5 doubles / 1 index
  const dp = buildAnalyticsDataPoint({
    surface: "physics",
    mcpEra: "2026-07-28",
    rpcMethod: "untrusted_attacker_method_xyz",
    tool: "untrusted_attacker_tool_xyz",
    toolMode: "untrusted_mode_xyz",
    errorCategory: "invalid_params_unknown_key",
    invalidParamKeys: ["goal.weeks", "weightKg", "secret=value"],
    byteLength: 2048,
    rawOrigin: "https://evil.corp.internal",
    allowedOrigins: allowed,
    userAgent: "SecretAgent/999 (user=alice)",
    serverVersion: SERVER_VERSION,
    httpStatus: 400,
    rpcErrorCode: -32602,
    isError: true,
    durationMs: 12.6,
  });
  assert.deepEqual(dp.indexes, ["unknown_tool"]);
  assert.equal(dp.blobs?.length, 11);
  assert.equal(dp.doubles?.length, 5);
  assert.deepEqual(dp.blobs, [
    "physics",
    "2026-07-28",
    "other_method",
    "unknown_tool",
    "",
    "invalid_params_unknown_key",
    "goal.other_unknown_key,weightKg",
    "1-10KB",
    "disallowed_origin",
    "other",
    SERVER_VERSION,
  ]);
  assert.deepEqual(dp.doubles, [400, -32602, 1, 13, 1]);
});

test("WAE MCP_METRICS integration: emits across MCP outcomes, excludes non-MCP/404 paths, leaks zero PII, and is fail-safe", async () => {
  const events: AnalyticsEngineDataPoint[] = [];
  const mockMetrics: AnalyticsEngineDatasetLike = {
    writeDataPoint(ev) {
      if (ev) events.push(ev);
    },
  };
  const limiter = new EphemeralRateLimiter({ generalLimitPerMin: 50, gpxLimitPerMin: 50, globalBurstPerSec: 100 });

  // 1. Non-MCP and 404 scanner paths MUST emit 0 data points
  for (const nonMcpPath of [
    "/",
    "/health",
    "/llms.txt",
    "/llms-full.txt",
    "/icons/icon.svg",
    "/.well-known/openai-apps-challenge",
    "/.env",
    "/wp-config.php",
    `${"/calendar"}/mcp`,
  ]) {
    await handleRequest(
      new Request(`https://mcp.vivaldi-cycling.app${nonMcpPath}`, {
        method: "GET",
        headers: { "cf-connecting-ip": "198.51.100.242", "user-agent": "Claude-User" },
      }),
      { MCP_METRICS: mockMetrics },
      undefined,
      limiter,
    );
  }
  assert.equal(events.length, 0, "Non-MCP and 404 scanner routes must emit 0 WAE data points");

  // 2. MCP success (200) on /physics/mcp with physiology climb_vam + wire JSON excludes internal errorCategory
  const okRes = await handleRequest(
    new Request("https://mcp.vivaldi-cycling.app/physics/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "origin": "https://claude.ai",
        "user-agent": "Claude-User",
        "cf-connecting-ip": "198.51.100.242",
        "MCP-Protocol-Version": MCP_PROTOCOL_MODERN,
        "Mcp-Method": "tools/call",
        "Mcp-Name": "calculate_cycling_physiology",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "calculate_cycling_physiology",
          arguments: {
            mode: "climb_vam",
            lengthKm: 10,
            gainM: 800,
            timeMinutes: 40,
            weightKg: 73.45,
            ftpWatts: 361,
            acclimatized: true,
          },
          _meta: MODERN_META,
        },
      }),
    }),
    { MCP_METRICS: mockMetrics },
    undefined,
    limiter,
  );
  assert.equal(okRes.status, 200);
  const okBody = (await okRes.json()) as { result: Record<string, unknown> };
  assert.equal("errorCategory" in okBody.result, false, "Wire JSON must never include internal errorCategory");
  assert.equal(events.length, 1);
  assert.deepEqual(events[0].indexes, ["calculate_cycling_physiology"]);
  assert.equal(events[0].blobs?.[0], "physics");
  assert.equal(events[0].blobs?.[1], "2026-07-28");
  assert.equal(events[0].blobs?.[2], "tools/call");
  assert.equal(events[0].blobs?.[3], "calculate_cycling_physiology");
  assert.equal(events[0].blobs?.[4], "climb_vam");
  assert.equal(events[0].blobs?.[5], "ok");
  assert.equal(events[0].blobs?.[8], "claude.ai");
  assert.equal(events[0].blobs?.[9], "claude_web");
  assert.equal(events[0].doubles?.[0], 200);
  assert.equal(events[0].doubles?.[1], 0);
  assert.equal(events[0].doubles?.[2], 0);
  assert.equal(events[0].doubles?.[4], 1);

  // 3. Tool domain isError: true (HTTP 200, doubles[2]=1, wire JSON excludes errorCategory)
  const gpxSecRes = await handleRequest(
    new Request("https://mcp.vivaldi-cycling.app/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "cf-connecting-ip": "198.51.100.242",
        "user-agent": "claude-code/2.1.358 (sdk-cli)",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "analyze_route_gpx",
          arguments: {
            gpxXml: "<gpx><name>HomeAddressSecret123</name><trk></trk></gpx>",
            athlete: { ftpWatts: 361, weightKg: 73.45 },
          },
        },
      }),
    }),
    { MCP_METRICS: mockMetrics },
    undefined,
    limiter,
  );
  assert.equal(gpxSecRes.status, 200);
  const gpxSecBody = (await gpxSecRes.json()) as { result: Record<string, unknown> };
  assert.equal(gpxSecBody.result.isError, true);
  assert.equal("errorCategory" in gpxSecBody.result, false, "isError wire JSON must never include internal errorCategory");
  const gpxEv = events[events.length - 1];
  assert.equal(gpxEv.blobs?.[0], "mcp_alias");
  assert.equal(gpxEv.blobs?.[3], "analyze_route_gpx");
  assert.equal(gpxEv.blobs?.[5], "tool_is_error_gpx_security");
  assert.equal(gpxEv.blobs?.[9], "claude_code");
  assert.equal(gpxEv.doubles?.[0], 200);
  assert.equal(gpxEv.doubles?.[1], 0);
  assert.equal(gpxEv.doubles?.[2], 1);

  // 4. Unknown parameter key records ONLY sanitized key name, NEVER value
  const unkKeyRes = await handleRequest(
    new Request("https://mcp.vivaldi-cycling.app/training/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "cf-connecting-ip": "198.51.100.242",
        "user-agent": "antigravity-client/2.43.1",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "generate_training_plan",
          arguments: {
            athlete: { ftpWatts: 361, weightKg: 73.45 },
            goal: { mesocycleType: "polarized", numWeeks: 4, mode: "hours", weeklyHours: 8, badKey: "SECRET_USER_PROMPT_VALUE_999" },
            schedule: { availableDays: [true, true, false, true, false, true, true] },
          },
        },
      }),
    }),
    { MCP_METRICS: mockMetrics },
    undefined,
    limiter,
  );
  assert.equal(unkKeyRes.status, 400);
  const unkEv = events[events.length - 1];
  assert.equal(unkEv.blobs?.[0], "training");
  assert.equal(unkEv.blobs?.[5], "invalid_params_unknown_key");
  assert.equal(unkEv.blobs?.[6], "goal.other_unknown_key");
  assert.equal(unkEv.doubles?.[0], 400);
  assert.equal(unkEv.doubles?.[1], -32602);
  assert.equal(unkEv.doubles?.[2], 1);

  // 5. All other HTTP/JSON-RPC error & control outcomes: 202, 204, 403, 405, 415, 413, parse 400, -32020, 429 edge & local, 500
  const outcomes: Array<{ req: Request; env?: Record<string, unknown>; customLimiter?: EphemeralRateLimiter; status: number; cat: string; rpc: number }> = [
    {
      req: makePost({ jsonrpc: "2.0", method: "notifications/initialized" }),
      status: 202,
      cat: "ok",
      rpc: 0,
    },
    {
      req: new Request("https://mcp.vivaldi-cycling.app/physics/mcp", { method: "OPTIONS", headers: { origin: "https://claude.ai" } }),
      status: 204,
      cat: "ok",
      rpc: 0,
    },
    {
      req: makePost({ jsonrpc: "2.0", id: 4, method: "tools/list" }, { origin: "https://private-corp-secret.example", "cf-connecting-ip": "198.51.100.242" }),
      status: 403,
      cat: "origin_forbidden",
      rpc: -32600,
    },
    {
      req: new Request("https://mcp.vivaldi-cycling.app/physics/mcp", { method: "GET" }),
      status: 405,
      cat: "method_not_allowed",
      rpc: -32600,
    },
    {
      req: new Request("https://mcp.vivaldi-cycling.app/physics/mcp", { method: "POST", headers: { "content-type": "text/plain" }, body: "{}" }),
      status: 415,
      cat: "unsupported_media_type",
      rpc: -32600,
    },
    {
      req: new Request("https://mcp.vivaldi-cycling.app/physics/mcp", { method: "POST", headers: { "content-type": "application/json" }, body: "x".repeat(MAX_REQUEST_BYTES + 10) }),
      status: 413,
      cat: "payload_too_large",
      rpc: -32600,
    },
    {
      req: new Request("https://mcp.vivaldi-cycling.app/physics/mcp", { method: "POST", headers: { "content-type": "application/json" }, body: "{broken" }),
      status: 400,
      cat: "parse_error",
      rpc: -32700,
    },
    {
      req: makePost({ jsonrpc: "2.0", id: 5, method: "tools/list", params: { _meta: MODERN_META } }, { "MCP-Protocol-Version": MCP_PROTOCOL_MODERN, "Mcp-Method": "wrong" }),
      status: 400,
      cat: "header_mismatch",
      rpc: -32020,
    },
    {
      req: makePost({ jsonrpc: "2.0", id: 6, method: "tools/list" }, { "cf-connecting-ip": "198.51.100.242" }),
      env: { RL_GENERAL: { async limit() { return { success: false }; } } },
      status: 429,
      cat: "rate_limited_edge",
      rpc: -32000,
    },
    {
      req: makePost({ jsonrpc: "2.0", id: 7, method: "tools/list" }, { "cf-connecting-ip": "198.51.100.242" }),
      customLimiter: (() => {
        const l = new EphemeralRateLimiter({ generalLimitPerMin: 1, gpxLimitPerMin: 1, globalBurstPerSec: 1 });
        l.check("prewarm", false);
        return l;
      })(),
      status: 429,
      cat: "rate_limited_local",
      rpc: -32000,
    },
    {
      req: makePost({
        jsonrpc: "2.0",
        id: 71,
        method: "tools/call",
        params: {
          name: "calculate_fueling_plan",
          arguments: { durationMinutes: 5, weightKg: 70 },
        },
      }),
      status: 400,
      cat: "invalid_params_range",
      rpc: -32602,
    },
    {
      req: makePost({
        jsonrpc: "2.0",
        id: 72,
        method: "tools/call",
        params: {
          name: "calculate_cycling_physiology",
          arguments: { mode: "climb_vam", lengthKm: 10, gainM: 700, weightKg: 70, timeMinutes: 40, powerWatts: 250 },
        },
      }),
      status: 400,
      cat: "invalid_params_xor",
      rpc: -32602,
    },
    {
      req: makePost({
        jsonrpc: "2.0",
        id: 73,
        method: "tools/call",
        params: {
          name: "calculate_cycling_physiology",
          arguments: {
            mode: "cp_wprime",
            efforts: [
              { durationSec: 180, watts: 200 },
              { durationSec: 600, watts: 350 },
            ],
          },
        },
      }),
      status: 200,
      cat: "tool_is_error_domain",
      rpc: 0,
    },
    {
      req: makePost({
        jsonrpc: "2.0",
        id: 74,
        method: "tools/call",
        params: {
          name: "analyze_route_gpx",
          arguments: { gpxXml: `<gpx>${" ".repeat(2_000_010)}</gpx>`, athlete: { ftpWatts: 260, weightKg: 70 } },
        },
      }),
      status: 200,
      cat: "tool_is_error_gpx_size",
      rpc: 0,
    },
    {
      req: makePost({ jsonrpc: "2.0", id: 8, method: "tools/list" }, { "cf-connecting-ip": "198.51.100.242" }),
      env: { RL_GENERAL: { async limit() { throw new Error("Simulated edge outage"); } } },
      status: 500,
      cat: "internal_error",
      rpc: -32603,
    },
  ];

  for (const tc of outcomes) {
    const before = events.length;
    const res = await handleRequest(
      tc.req,
      { MCP_METRICS: mockMetrics, ...(tc.env ?? {}) },
      undefined,
      tc.customLimiter ?? limiter,
    );
    assert.equal(res.status, tc.status, `Expected HTTP ${tc.status} for ${tc.cat}`);
    assert.equal(events.length, before + 1, `Expected 1 WAE event for ${tc.cat}`);
    const ev = events[events.length - 1];
    assert.equal(ev.blobs?.[5], tc.cat, `Expected errorCategory=${tc.cat}, got ${ev.blobs?.[5]}`);
    assert.equal(ev.doubles?.[0], tc.status);
    assert.equal(ev.doubles?.[1], tc.rpc);
  }

  // 6. Strict Zero-PII canary audit across EVERY emitted data point
  const serializedAll = JSON.stringify(events);
  for (const canary of [
    "198.51.100.242",
    "HomeAddressSecret123",
    "73.45",
    "361",
    "SECRET_USER_PROMPT_VALUE_999",
    "private-corp-secret.example",
    "Simulated edge outage",
  ]) {
    assert.equal(
      serializedAll.includes(canary),
      false,
      `ZERO-PII violation: canary '${canary}' leaked into WAE telemetry!`,
    );
  }

  // 7. Fail-safe: missing or throwing MCP_METRICS NEVER breaks MCP responses
  const throwingMetrics: AnalyticsEngineDatasetLike = {
    writeDataPoint() {
      throw new Error("WAE binding failed");
    },
  };
  for (const metricsEnv of [{}, { MCP_METRICS: throwingMetrics }]) {
    const res = await handleRequest(
      makePost({
        jsonrpc: "2.0",
        id: 99,
        method: "tools/call",
        params: { name: "calculate_fueling_plan", arguments: { durationMinutes: 120, weightKg: 70 } },
      }),
      metricsEnv,
      undefined,
      limiter,
    );
    assert.equal(res.status, 200);
    const json = (await res.json()) as { result: { isError: boolean } };
    assert.equal(json.result.isError, false);
  }
});

test("Sprint 4: Aero V favicon routes (/favicon.ico, /favicon.svg, /apple-touch-icon.png) & SEP-973 serverInfo.icons across both MCP eras", async () => {
  const events: AnalyticsEngineDataPoint[] = [];
  const mockMetrics: AnalyticsEngineDatasetLike = {
    writeDataPoint(point) {
      events.push(point);
    },
  };

  // 1. /favicon.ico matches assets/favicon.ico byte-for-byte on GET & HEAD with 0 WAE writes
  const diskIco = new Uint8Array(fs.readFileSync(path.resolve("assets/favicon.ico")));
  const icoGet = await handleRequest(new Request("https://mcp.vivaldi-cycling.app/favicon.ico"), {
    MCP_METRICS: mockMetrics,
  });
  assert.equal(icoGet.status, 200);
  assert.equal(icoGet.headers.get("content-type"), "image/x-icon");
  assert.equal(icoGet.headers.get("cache-control"), "public, max-age=3600, s-maxage=86400");
  assert.equal(icoGet.headers.get("content-security-policy"), "default-src 'none'; sandbox");
  assert.equal(icoGet.headers.get("x-frame-options"), "DENY");
  assert.equal(icoGet.headers.get("content-length"), String(diskIco.byteLength));
  const icoBody = new Uint8Array(await icoGet.arrayBuffer());
  assert.deepEqual(icoBody, diskIco);

  const icoHead = await handleRequest(
    new Request("https://mcp.vivaldi-cycling.app/favicon.ico", { method: "HEAD" }),
    { MCP_METRICS: mockMetrics },
  );
  assert.equal(icoHead.status, 200);
  assert.equal(icoHead.headers.get("content-type"), "image/x-icon");
  assert.equal(icoHead.headers.get("content-length"), String(diskIco.byteLength));
  assert.equal((await icoHead.arrayBuffer()).byteLength, 0);

  // 2. /favicon.svg matches ICON_SVG on GET & HEAD
  const svgGet = await handleRequest(new Request("https://mcp.vivaldi-cycling.app/favicon.svg"), {
    MCP_METRICS: mockMetrics,
  });
  assert.equal(svgGet.status, 200);
  assert.equal(svgGet.headers.get("content-type"), "image/svg+xml; charset=utf-8");
  assert.equal(svgGet.headers.get("cache-control"), "public, max-age=3600, s-maxage=86400");
  assert.equal(await svgGet.text(), ICON_SVG);

  const svgHead = await handleRequest(
    new Request("https://mcp.vivaldi-cycling.app/favicon.svg", { method: "HEAD" }),
    { MCP_METRICS: mockMetrics },
  );
  assert.equal(svgHead.status, 200);
  assert.equal(svgHead.headers.get("content-length"), svgGet.headers.get("content-length"));
  assert.equal((await svgHead.text()).length, 0);

  // 3. /apple-touch-icon.png serves /icons/icon-512.png bytes on GET & HEAD
  const png512 = new Uint8Array(
    await (await handleRequest(new Request("https://mcp.vivaldi-cycling.app/icons/icon-512.png"))).arrayBuffer(),
  );
  const appleGet = await handleRequest(new Request("https://mcp.vivaldi-cycling.app/apple-touch-icon.png"), {
    MCP_METRICS: mockMetrics,
  });
  assert.equal(appleGet.status, 200);
  assert.equal(appleGet.headers.get("content-type"), "image/png");
  assert.equal(appleGet.headers.get("cache-control"), "public, max-age=3600, s-maxage=86400");
  assert.equal(appleGet.headers.get("content-length"), String(png512.byteLength));
  assert.deepEqual(new Uint8Array(await appleGet.arrayBuffer()), png512);

  const appleHead = await handleRequest(
    new Request("https://mcp.vivaldi-cycling.app/apple-touch-icon.png", { method: "HEAD" }),
    { MCP_METRICS: mockMetrics },
  );
  assert.equal(appleHead.status, 200);
  assert.equal(appleHead.headers.get("content-length"), String(png512.byteLength));
  assert.equal((await appleHead.arrayBuffer()).byteLength, 0);

  // Zero WAE telemetry emitted for static favicon/icon routes
  assert.equal(events.length, 0, "Static favicon routes must emit 0 WAE telemetry writes");

  // 4. SEP-973 serverInfo.icons on BOTH 2025-11-25 initialize & 2026-07-28 server/discover (physics + training)
  const expectedIcons = [
    { src: "https://mcp.vivaldi-cycling.app/icons/icon.svg", mimeType: "image/svg+xml", sizes: ["any"] },
    { src: "https://mcp.vivaldi-cycling.app/icons/icon-48.png", mimeType: "image/png", sizes: ["48x48"] },
    { src: "https://mcp.vivaldi-cycling.app/icons/icon-96.png", mimeType: "image/png", sizes: ["96x96"] },
    { src: "https://mcp.vivaldi-cycling.app/icons/icon-512.png", mimeType: "image/png", sizes: ["512x512"] },
  ];

  for (const endpoint of ["/physics/mcp", "/training/mcp"]) {
    const legacyInit = (await (
      await handleRequest(
        new Request(`https://mcp.vivaldi-cycling.app${endpoint}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 401, method: "initialize" }),
        }),
      )
    ).json()) as { result: { serverInfo: { icons: unknown } } };
    assert.deepEqual(legacyInit.result.serverInfo.icons, expectedIcons, `Legacy ${endpoint} missing SEP-973 icons`);

    const modernDiscover = (await (
      await handleRequest(
        new Request(`https://mcp.vivaldi-cycling.app${endpoint}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "MCP-Protocol-Version": MCP_PROTOCOL_MODERN,
            "Mcp-Method": "server/discover",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 402,
            method: "server/discover",
            params: { _meta: MODERN_META },
          }),
        }),
      )
    ).json()) as { result: { _meta: { "io.modelcontextprotocol/serverInfo": { icons: unknown } } } };
    assert.deepEqual(
      modernDiscover.result._meta["io.modelcontextprotocol/serverInfo"].icons,
      expectedIcons,
      `Modern ${endpoint} missing SEP-973 icons`,
    );
  }

  // 5. GET / discovery JSON exposes Aero V favicon/apple-touch icons and /llms*.txt stays aligned & brand-clean
  const rootJson = (await (await handleRequest(new Request("https://mcp.vivaldi-cycling.app/"))).json()) as {
    icons: Record<string, string>;
  };
  assert.equal(rootJson.icons.faviconIco, "/favicon.ico");
  assert.equal(rootJson.icons.faviconSvg, "/favicon.svg");
  assert.equal(rootJson.icons.appleTouchIcon, "/apple-touch-icon.png");

  const llmsTxt = await (await handleRequest(new Request("https://mcp.vivaldi-cycling.app/llms.txt"))).text();
  const llmsFull = await (await handleRequest(new Request("https://mcp.vivaldi-cycling.app/llms-full.txt"))).text();
  for (const [label, body] of [
    ["/llms.txt", llmsTxt],
    ["/llms-full.txt", llmsFull],
  ] as const) {
    assert.ok(body.includes("other_unknown_key"), `${label} must disclose WAE allowlist collapsing`);
    assert.equal(/\b(?:strava|garmin|wahoo|zwift)\b/i.test(body), false, `${label} must have zero third-party brand tokens`);
    assert.equal(/\boverrides?\b/i.test(body), false, `${label} must have zero override(s) wording`);
  }
  for (const token of [
    "pacingSplits",
    "tierGuidance",
    "Vivaldi Cycling Coach",
    "releases/latest",
    "normalizedPowerWatts",
    "variabilityIndex",
    "recommendedPacingBaseline",
    "canonical2To30MinFit",
    "serverInfo.icons",
  ]) {
    assert.ok(llmsFull.includes(token), `/llms-full.txt missing '${token}'`);
  }
});

test("Wave 1: pre-Nov-2025 legacy MCP handshake compatibility (2025-06-18, 2025-03-26, 2024-11-05) and directory indexer classification", async () => {
  const legacyCompatVersions = ["2025-06-18", "2025-03-26", "2024-11-05"] as const;
  const limiter = new EphemeralRateLimiter({ generalLimitPerMin: 200, gpxLimitPerMin: 50, globalBurstPerSec: 200 });

  // 1. initialize echoes each compatible legacy protocolVersion; modern/unknown negotiates 2025-11-25
  for (const ver of legacyCompatVersions) {
    const res = await handleRequest(
      makePost({
        jsonrpc: "2.0",
        id: 501,
        method: "initialize",
        params: { protocolVersion: ver, capabilities: {} },
      }),
      undefined,
      undefined,
      limiter,
    );
    assert.equal(res.status, 200, `initialize(${ver}) must return 200`);
    const json = (await res.json()) as { result: Record<string, unknown> };
    assert.equal(json.result.protocolVersion, ver, `initialize must echo legacy compat version ${ver}`);
    assert.equal("resultType" in json.result, false);
    assert.equal("ttlMs" in json.result, false);
    assert.equal("cacheScope" in json.result, false);
  }

  for (const nonLegacyVer of [MCP_PROTOCOL_MODERN, "2099-01-01"]) {
    const res = await handleRequest(
      makePost({
        jsonrpc: "2.0",
        id: 502,
        method: "initialize",
        params: { protocolVersion: nonLegacyVer, capabilities: {} },
      }),
      undefined,
      undefined,
      limiter,
    );
    assert.equal(res.status, 200, `initialize(${nonLegacyVer}) without modern header must return 200`);
    const json = (await res.json()) as { result: { protocolVersion: string } };
    assert.equal(
      json.result.protocolVersion,
      MCP_PROTOCOL_LEGACY,
      `initialize(${nonLegacyVer}) without legacy compat header must negotiate ${MCP_PROTOCOL_LEGACY}`,
    );
  }

  // 2. Subsequent requests with MCP-Protocol-Version in [2025-06-18, 2025-03-26, 2024-11-05] succeed and record WAE mcpEra = 2025-11-25
  for (const ver of legacyCompatVersions) {
    const events: AnalyticsEngineDataPoint[] = [];
    const mockMetrics: AnalyticsEngineDatasetLike = {
      writeDataPoint(point) {
        events.push(point);
      },
    };
    const headers = { "MCP-Protocol-Version": ver };

    const notifRes = await handleRequest(
      makePost({ jsonrpc: "2.0", method: "notifications/initialized" }, headers),
      { MCP_METRICS: mockMetrics },
      undefined,
      limiter,
    );
    assert.equal(notifRes.status, 202, `notifications/initialized(${ver}) expected 202`);

    const pingRes = await handleRequest(
      makePost({ jsonrpc: "2.0", id: 510, method: "ping" }, headers),
      { MCP_METRICS: mockMetrics },
      undefined,
      limiter,
    );
    assert.equal(pingRes.status, 200, `ping(${ver}) expected 200`);

    const listRes = await handleRequest(
      makePost({ jsonrpc: "2.0", id: 511, method: "tools/list" }, headers),
      { MCP_METRICS: mockMetrics },
      undefined,
      limiter,
    );
    assert.equal(listRes.status, 200, `tools/list(${ver}) expected 200`);
    const listJson = (await listRes.json()) as { result: Record<string, unknown> };
    assert.equal("resultType" in listJson.result, false, `tools/list(${ver}) must omit resultType`);
    assert.equal("ttlMs" in listJson.result, false, `tools/list(${ver}) must omit ttlMs`);
    assert.equal("cacheScope" in listJson.result, false, `tools/list(${ver}) must omit cacheScope`);

    const callRes = await handleRequest(
      makePost(
        {
          jsonrpc: "2.0",
          id: 512,
          method: "tools/call",
          params: { name: "calculate_fueling_plan", arguments: { durationMinutes: 120, weightKg: 70 } },
        },
        headers,
      ),
      { MCP_METRICS: mockMetrics },
      undefined,
      limiter,
    );
    assert.equal(callRes.status, 200, `tools/call(${ver}) expected 200`);
    const callJson = (await callRes.json()) as { result: Record<string, unknown> };
    assert.equal(callJson.result.isError, false);
    assert.equal("resultType" in callJson.result, false, `tools/call(${ver}) must omit resultType`);

    assert.equal(events.length, 4, `Expected 4 WAE events for legacy version ${ver}`);
    for (const ev of events) {
      assert.equal(ev.blobs?.[1], MCP_PROTOCOL_LEGACY, `WAE mcpEra must map ${ver} -> ${MCP_PROTOCOL_LEGACY}`);
    }
  }

  // 3. Strict protocol guards remain enforced on legacy compat versions & unknown versions
  const discoverLegacy = await handleRequest(
    makePost({ jsonrpc: "2.0", id: 520, method: "server/discover" }, { "MCP-Protocol-Version": "2025-06-18" }),
    undefined,
    undefined,
    limiter,
  );
  assert.equal(discoverLegacy.status, 400);
  assert.equal(((await discoverLegacy.json()) as { error: { code: number } }).error.code, -32022);

  const mixedMethod = await handleRequest(
    makePost(
      { jsonrpc: "2.0", id: 521, method: "tools/list" },
      { "MCP-Protocol-Version": "2025-06-18", "Mcp-Method": "tools/list" },
    ),
    undefined,
    undefined,
    limiter,
  );
  assert.equal(mixedMethod.status, 400);
  assert.equal(((await mixedMethod.json()) as { error: { code: number } }).error.code, -32020);

  const mixedName = await handleRequest(
    makePost(
      {
        jsonrpc: "2.0",
        id: 522,
        method: "tools/call",
        params: { name: "calculate_fueling_plan", arguments: { durationMinutes: 120, weightKg: 70 } },
      },
      { "MCP-Protocol-Version": "2025-06-18", "Mcp-Name": "calculate_fueling_plan" },
    ),
    undefined,
    undefined,
    limiter,
  );
  assert.equal(mixedName.status, 400);
  assert.equal(((await mixedName.json()) as { error: { code: number } }).error.code, -32020);

  const unknownFuture = await handleRequest(
    makePost({ jsonrpc: "2.0", id: 523, method: "tools/list" }, { "MCP-Protocol-Version": "2099-01-01" }),
    undefined,
    undefined,
    limiter,
  );
  assert.equal(unknownFuture.status, 400);
  assert.equal(((await unknownFuture.json()) as { error: { code: number } }).error.code, -32022);

  // 4. Directory indexers classify cleanly under bot_crawler
  assert.equal(classifyClientFamily("mcptry.com indexer"), "bot_crawler");
  assert.equal(classifyClientFamily("PulseMCP/1.0"), "bot_crawler");
  assert.equal(classifyClientFamily("Smithery/1.0"), "bot_crawler");
});

