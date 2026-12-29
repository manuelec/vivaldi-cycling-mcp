import test from "node:test";
import assert from "node:assert/strict";
import { handleRequest } from "../src/index.ts";
import { buildTelemetryRecord, EphemeralRateLimiter, hashClientIp } from "../src/security.ts";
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
  assert.equal(discover.result._meta["io.modelcontextprotocol/serverInfo"].version, "1.1.3");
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
  assert.equal(init.result.serverInfo.version, "1.1.3");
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
  assert.ok(llmsText.includes("docs/METHODOLOGY_AND_BENCHMARK.md"));
  assert.ok(llmsText.includes("https://vivaldi-cycling.app/en/mcp"));
  assert.ok(llmsText.includes("https://vivaldi-cycling.app/mcp"));
  assert.ok(llmsText.includes("Grok Build"));
  assert.ok(llmsText.includes("ChatGPT"));
  assert.ok(llmsText.includes("Open-Meteo"));
  assert.ok(llmsText.includes("203"));
  assert.ok(llmsText.includes("https://vivaldi-cycling.app/terms#mcp"));

  const llmsFullText = await (await handleRequest(new Request("https://mcp.vivaldi-cycling.app/llms-full.txt"))).text();
  assert.ok(llmsFullText.includes(`Version: \`${SERVER_VERSION}\``));
  assert.ok(llmsFullText.includes("(`Vivaldi Cycling MCP`)"));
  assert.ok(llmsFullText.includes("https://vivaldi-cycling.app/en/mcp"));
  assert.ok(llmsFullText.includes("https://vivaldi-cycling.app/mcp"));
  assert.ok(llmsFullText.includes("Open-Meteo"));
  assert.ok(llmsFullText.includes("203"));
  assert.ok(llmsFullText.includes("107"));
  assert.ok(llmsFullText.includes("2-20 min"));

  // Connector-only initialize & server/discover instructions carry high-priority guidance within first 512 chars
  const initRes = await handleRequest(
    makePost({ jsonrpc: "2.0", id: 299, method: "initialize", params: { protocolVersion: MCP_PROTOCOL_LEGACY, capabilities: {} } }),
  );
  const initJson = (await initRes.json()) as { result: { instructions: string } };
  const instr = initJson.result.instructions;
  assert.ok(instr.slice(0, 512).includes("placeholder"), "First 512 chars of instructions must anchor missing-data rule");
  assert.ok(instr.includes("climb_vam") && instr.includes("load_tss") && instr.includes("effectiveCpW") && instr.includes("durability2hEstimate"));
  assert.equal(/\boverrides?\b/i.test(instr), false, "Server instructions must avoid forbidden 'override(s)' phrasing");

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

