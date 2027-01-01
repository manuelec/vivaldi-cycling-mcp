import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import worker, { handleRequest, type WorkerEnv } from "../src/index.ts";
import { EphemeralRateLimiter, type AnalyticsEngineDataPoint } from "../src/security.ts";
import { getToolsForSurface } from "../src/tools.ts";
import { SERVER_VERSION } from "../src/types.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(__dirname, "..");
const BASE = "https://mcp.vivaldi-cycling.app";

function readJson(rel: string): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(path.join(APP_ROOT, rel), "utf8")) as Record<string, unknown>;
}

function makeMcpPost(url: string, body: unknown, headers: Record<string, string> = {}): Request {
  return new Request(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "mcp-protocol-version": "2025-11-25",
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

test("DR-1: Cloudflare Worker entrypoint, verification routes, /health, icon, and RL bindings", async () => {
  const ctx = { waitUntil: () => {} };

  // Unset verification tokens return 404 plain text
  const ch404 = await worker.fetch(new Request(`${BASE}/.well-known/openai-apps-challenge`), {}, ctx);
  assert.equal(ch404.status, 404);
  const reg404 = await worker.fetch(new Request(`${BASE}/.well-known/mcp-registry-auth`), {}, ctx);
  assert.equal(reg404.status, 404);

  // Set verification tokens return exact raw text/plain (never JSON)
  const envWithProofs: WorkerEnv = {
    OPENAI_APPS_CHALLENGE: "  openai-token-test-12345  ",
    MCP_REGISTRY_AUTH_PROOF: "v=MCPv1; k=ed25519; p=TESTPROOF==",
  };
  const ch200 = await worker.fetch(new Request(`${BASE}/.well-known/openai-apps-challenge`), envWithProofs, ctx);
  assert.equal(ch200.status, 200);
  assert.match(ch200.headers.get("content-type") ?? "", /^text\/plain/i);
  assert.equal(await ch200.text(), "openai-token-test-12345");

  const reg200 = await worker.fetch(new Request(`${BASE}/.well-known/mcp-registry-auth`), envWithProofs, ctx);
  assert.equal(reg200.status, 200);
  assert.match(reg200.headers.get("content-type") ?? "", /^text\/plain/i);
  assert.equal(await reg200.text(), "v=MCPv1; k=ed25519; p=TESTPROOF==");

  // /health and /icons/icon.svg (zero calendar counts or routes)
  const healthRes = await worker.fetch(new Request(`${BASE}/health`), {}, ctx);
  assert.equal(healthRes.status, 200);
  const health = (await healthRes.json()) as {
    status: string;
    version: string;
    primaryLaunchEndpoint: string;
    endpoints: Record<string, string>;
    catalog?: unknown;
  };
  assert.equal(health.status, "ok");
  assert.equal(health.version, "1.1.4");
  assert.equal(health.version, SERVER_VERSION);
  assert.equal(healthRes.headers.get("link"), '</llms.txt>; rel="describedby"');
  assert.equal(health.primaryLaunchEndpoint, "/physics/mcp");
  assert.deepEqual(health.endpoints, {
    default: "/mcp",
    physics: "/physics/mcp",
    training: "/training/mcp",
  });
  assert.equal(health.catalog, undefined, "Health response must not expose calendar catalog metadata");

  // / and /llms.txt and /llms-full.txt discovery routes
  const rootRes = await worker.fetch(new Request(`${BASE}/`), {}, ctx);
  assert.equal(rootRes.status, 200);
  assert.equal(rootRes.headers.get("link"), '</llms.txt>; rel="describedby"');
  for (const llmsPath of ["/llms.txt", "/llms-full.txt"]) {
    const res = await worker.fetch(new Request(`${BASE}${llmsPath}`), {}, ctx);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "text/plain; charset=utf-8");
    assert.equal(res.headers.get("content-security-policy"), "default-src 'none'; sandbox");
    if (llmsPath === "/llms-full.txt") {
      const txt = await res.text();
      assert.ok(txt.includes("`acclimatized`"), "/llms-full.txt must document acclimatized support");
    }
  }

  // wrangler.toml keeps [observability] enabled = false and declares WAE MCP_METRICS dataset
  const wranglerToml = fs.readFileSync(path.join(APP_ROOT, "wrangler.toml"), "utf8");
  assert.match(wranglerToml, /\[observability\]\s*\r?\nenabled\s*=\s*false/);
  assert.match(
    wranglerToml,
    /\[\[analytics_engine_datasets\]\]\s*\r?\nbinding\s*=\s*"MCP_METRICS"\s*\r?\ndataset\s*=\s*"vivaldi_mcp_telemetry"/,
  );

  // Worker entrypoint emits WAE MCP_METRICS on MCP routes only, skipping /health, /llms-full.txt, and 404
  const waePoints: AnalyticsEngineDataPoint[] = [];
  const waeEnv: WorkerEnv = {
    MCP_METRICS: {
      writeDataPoint(ev) {
        if (ev) waePoints.push(ev);
      },
    },
  };
  await worker.fetch(new Request(`${BASE}/health`), waeEnv, ctx);
  await worker.fetch(new Request(`${BASE}/llms-full.txt`), waeEnv, ctx);
  await worker.fetch(new Request(`${BASE}/.env`), waeEnv, ctx);
  assert.equal(waePoints.length, 0, "Non-MCP endpoints must not write to MCP_METRICS");

  const mcpOk = await worker.fetch(
    makeMcpPost(`${BASE}/physics/mcp`, { jsonrpc: "2.0", id: 1, method: "tools/list" }),
    waeEnv,
    ctx,
  );
  assert.equal(mcpOk.status, 200);
  assert.equal(waePoints.length, 1);
  assert.equal(waePoints[0].blobs?.[0], "physics");
  assert.equal(waePoints[0].blobs?.[2], "tools/list");
  assert.equal(waePoints[0].blobs?.[5], "ok");
  assert.equal(waePoints[0].doubles?.[0], 200);

  // Removed calendar route returns 404
  const calPath = "/calendar" + "/mcp";
  const cal404 = await worker.fetch(
    makeMcpPost(`${BASE}${calPath}`, { jsonrpc: "2.0", id: 1, method: "tools/list" }),
    {},
    ctx,
  );
  assert.equal(cal404.status, 404);

  const iconRes = await worker.fetch(new Request(`${BASE}/icons/icon.svg`), {}, ctx);
  assert.equal(iconRes.status, 200);
  assert.match(iconRes.headers.get("content-type") ?? "", /^image\/svg\+xml/i);
  assert.equal(await iconRes.text(), fs.readFileSync(path.join(APP_ROOT, "assets/icon.svg"), "utf8"));

  // Cloudflare RL_GENERAL binding returns 429 + Retry-After when limit() fails
  let generalKeySeen = "";
  const rlGeneralBlocked = await worker.fetch(
    makeMcpPost(
      `${BASE}/physics/mcp`,
      { jsonrpc: "2.0", id: 1, method: "tools/list" },
      { "cf-connecting-ip": "198.51.100.10" },
    ),
    {
      RL_GENERAL: {
        async limit({ key }) {
          generalKeySeen = key;
          return { success: false };
        },
      },
    },
    ctx,
  );
  assert.equal(rlGeneralBlocked.status, 429);
  assert.equal(rlGeneralBlocked.headers.get("retry-after"), "60");
  assert.ok(generalKeySeen.length >= 16, "Expected hashed IP key passed to RL_GENERAL");
  assert.ok(!generalKeySeen.includes("198.51.100.10"), "Raw IP must never be passed as RL key");

  // Cloudflare RL_GPX binding triggers specifically for analyze_route_gpx
  let gpxBindingCalled = false;
  const rlGpxBlocked = await worker.fetch(
    makeMcpPost(
      `${BASE}/physics/mcp`,
      {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "analyze_route_gpx", arguments: {} },
      },
      { "cf-connecting-ip": "198.51.100.11" },
    ),
    {
      RL_GENERAL: { async limit() { return { success: true }; } },
      RL_GPX: {
        async limit() {
          gpxBindingCalled = true;
          return { success: false };
        },
      },
    },
    ctx,
  );
  assert.equal(gpxBindingCalled, true, "RL_GPX must be invoked for analyze_route_gpx");
  assert.equal(rlGpxBlocked.status, 429);
  assert.equal(rlGpxBlocked.headers.get("retry-after"), "60");
});

test("DR-2: Browser connector CORS preflight & Origin isolation across all 3 active endpoints", async () => {
  const endpoints = ["/physics/mcp", "/training/mcp", "/mcp"];
  const allowedOrigins = ["https://claude.ai", "https://chatgpt.com", "https://vivaldi-cycling.app"];

  for (const ep of endpoints) {
    for (const origin of allowedOrigins) {
      const pre = await handleRequest(
        new Request(`${BASE}${ep}`, { method: "OPTIONS", headers: { origin } }),
        {},
        undefined,
        new EphemeralRateLimiter(),
      );
      assert.equal(pre.status, 204, `OPTIONS ${ep} for ${origin} expected 204`);
      assert.equal(pre.headers.get("access-control-allow-origin"), origin);
      assert.match(pre.headers.get("access-control-allow-methods") ?? "", /POST/);
    }

    const evilPre = await handleRequest(
      new Request(`${BASE}${ep}`, { method: "OPTIONS", headers: { origin: "https://attacker.example" } }),
      {},
      undefined,
      new EphemeralRateLimiter(),
    );
    assert.equal(evilPre.status, 403, `OPTIONS ${ep} for attacker origin must return 403`);

    const evilPost = await handleRequest(
      makeMcpPost(
        `${BASE}${ep}`,
        { jsonrpc: "2.0", id: 1, method: "tools/list" },
        { origin: "https://attacker.example" },
      ),
      {},
      undefined,
      new EphemeralRateLimiter(),
    );
    assert.equal(evilPost.status, 403, `POST ${ep} for attacker origin must return 403`);
  }
});

test("DR-3: Strict marketplace manifest lint (Registry, OpenAI, Antigravity, Claude, Cursor, Glama, Skills)", () => {
  // Official MCP Registry server.json
  const server = readJson("server.json") as {
    name: string;
    description: string;
    version: string;
    packages?: unknown;
    remotes: Array<{ type: string; url: string }>;
  };
  assert.equal(server.name, "io.github.manuelec/vivaldi-cycling-mcp");
  assert.ok(server.description.length > 10 && server.description.length <= 100);
  assert.match(server.version, /^\d+\.\d+\.\d+$/);
  assert.equal(server.version, SERVER_VERSION);
  assert.equal(server.packages, undefined, "Remote-only server.json must omit packages");
  assert.equal(server.remotes[0].type, "streamable-http");
  assert.equal(server.remotes[0].url, "https://mcp.vivaldi-cycling.app/physics/mcp");

  // OpenAI / Codex plugin
  const codex = readJson(".codex-plugin/plugin.json") as {
    version: string;
    description: string;
    interface: { shortDescription: string; composerIcon: string };
  };
  assert.equal(codex.version, server.version);
  assert.ok(codex.interface.shortDescription.length <= 30);
  assert.ok(codex.description.length <= 4000);
  assert.ok(fs.existsSync(path.join(APP_ROOT, codex.interface.composerIcon)));

  // Antigravity plugin (strict agy schema: logo instead of icon, no unsupported starterPrompts)
  const agy = readJson(".antigravity-plugin/plugin.json") as {
    version: string;
    logo: string;
    icon?: unknown;
    starterPrompts?: unknown;
  };
  assert.equal(agy.version, server.version);
  assert.ok(fs.existsSync(path.join(APP_ROOT, agy.logo)));
  assert.equal("icon" in agy, false, "agy manifest must use logo, not icon");
  assert.equal("starterPrompts" in agy, false, "agy manifest must not include unsupported starterPrompts");

  // Claude, Cursor, Root, Gemini, Glama
  const claude = readJson(".claude-plugin/plugin.json") as { version: string; privacyPolicyUrl?: string };
  const marketplace = readJson(".claude-plugin/marketplace.json") as { plugins: Array<{ version: string }> };
  const cursor = readJson(".cursor-plugin/plugin.json") as { version: string };
  const rootPlugin = readJson("plugin.json") as { version: string; license: string };
  const gemini = readJson("gemini-extension.json") as { version: string };
  const glama = readJson("glama.json") as { maintainers: string[] };

  assert.equal(claude.version, server.version);
  assert.equal(claude.privacyPolicyUrl, "https://vivaldi-cycling.app/en/privacy#mcp");
  assert.equal(marketplace.plugins[0].version, server.version);
  assert.equal(cursor.version, server.version);
  assert.equal(rootPlugin.version, server.version);
  assert.equal(rootPlugin.license, "Apache-2.0");
  assert.equal(gemini.version, server.version);
  assert.ok(glama.maintainers.includes("manuelec"));

  // Tool count cap (Cursor <= 40) & surface isolation
  assert.ok(getToolsForSurface("physics").length <= 40);
  assert.equal(getToolsForSurface("physics").length, 5);
  assert.equal(getToolsForSurface("training").length, 1);

  // All 4 SKILL.md files have valid frontmatter and stay under 500 lines
  const skillDirs = fs
    .readdirSync(path.join(APP_ROOT, "skills"), { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
  assert.deepEqual(skillDirs, [
    "cycling-performance-analysis",
    "cycling-race-pacing",
    "cycling-training-plan",
    "endurance-fueling",
  ]);
  for (const dir of skillDirs) {
    const raw = fs.readFileSync(path.join(APP_ROOT, "skills", dir, "SKILL.md"), "utf8");
    const lines = raw.split(/\r?\n/);
    assert.ok(lines.length < 500, `skills/${dir}/SKILL.md exceeds 500 lines (${lines.length})`);
    assert.match(raw, /^---\r?\n[\s\S]*?name:\s*\S+[\s\S]*?description:\s*\S+[\s\S]*?\r?\n---/);
  }
});

test("DR-4: 30-request concurrent stateless isolation & adversarial payload fuzzing", async () => {
  const limiter = new EphemeralRateLimiter();
  const baseBody = {
    jsonrpc: "2.0",
    id: 42,
    method: "tools/call",
    params: {
      name: "calculate_fueling_plan",
      arguments: { durationMinutes: 180, scenario: "gran_fondo", weightKg: 70, tempC: 24 },
    },
  };
  const baselineRes = await handleRequest(
    makeMcpPost(`${BASE}/physics/mcp`, baseBody, { "cf-connecting-ip": "203.0.113.1" }),
    {},
    undefined,
    limiter,
  );
  assert.equal(baselineRes.status, 200);
  const baselineText = await baselineRes.text();

  // 30 concurrent interleaved calls across surfaces and protocol eras
  const jobs = Array.from({ length: 30 }, (_, i) => {
    const ip = `203.0.113.${20 + i}`;
    if (i % 3 === 0) {
      return handleRequest(
        makeMcpPost(`${BASE}/physics/mcp`, baseBody, { "cf-connecting-ip": ip }),
        {},
        undefined,
        limiter,
      ).then(async (r) => ({ kind: "fuel", status: r.status, text: await r.text() }));
    }
    if (i % 3 === 1) {
      return handleRequest(
        makeMcpPost(
          `${BASE}/training/mcp`,
          {
            jsonrpc: "2.0",
            id: i,
            method: "tools/call",
            params: {
              name: "generate_training_plan",
              arguments: {
                athlete: { ftpWatts: 260, weightKg: 70, currentCtl: 55 },
                goal: { mesocycleType: "polarized", numWeeks: 2, mode: "hours", weeklyHours: 7 },
                schedule: { availableDays: [true, true, false, true, false, true, true] },
              },
              _meta: {
                "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                "io.modelcontextprotocol/clientCapabilities": {},
              },
            },
          },
          {
            "cf-connecting-ip": ip,
            "mcp-protocol-version": "2026-07-28",
            "mcp-method": "tools/call",
            "mcp-name": "generate_training_plan",
          },
        ),
        {},
        undefined,
        limiter,
      ).then(async (r) => ({ kind: "plan", status: r.status, text: await r.text() }));
    }
    return handleRequest(
      makeMcpPost(
        `${BASE}/mcp`,
        {
          jsonrpc: "2.0",
          id: i,
          method: "tools/call",
          params: {
            name: "calculate_cycling_physiology",
            arguments: { mode: "altitude_adjustment", powerWatts: 260, altitudeM: 2000 },
          },
        },
        { "cf-connecting-ip": ip },
      ),
      {},
      undefined,
      limiter,
    ).then(async (r) => ({ kind: "alt", status: r.status, text: await r.text() }));
  });

  const results = await Promise.all(jobs);
  for (const r of results) {
    assert.equal(r.status, 200, `${r.kind} returned ${r.status}`);
    if (r.kind === "fuel") {
      assert.equal(r.text, baselineText, "Concurrent response drifted from deterministic baseline");
    }
  }

  // Adversarial payloads
  const badJson = await handleRequest(
    new Request(`${BASE}/physics/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.200" },
      body: '{"jsonrpc":"2.0",',
    }),
    {},
    undefined,
    limiter,
  );
  assert.equal(badJson.status, 400);
  const badJsonBody = (await badJson.json()) as { error: { code: number } };
  assert.equal(badJsonBody.error.code, -32700);

  const badType = await handleRequest(
    new Request(`${BASE}/physics/mcp`, {
      method: "POST",
      headers: { "content-type": "text/plain", "cf-connecting-ip": "203.0.113.201" },
      body: "hello",
    }),
    {},
    undefined,
    limiter,
  );
  assert.equal(badType.status, 415);

  const hugeBody = await handleRequest(
    new Request(`${BASE}/physics/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.202" },
      body: `{"pad":"${"x".repeat(3_100_000)}"}`,
    }),
    {},
    undefined,
    limiter,
  );
  assert.equal(hugeBody.status, 413);

  const protoAttack = await handleRequest(
    makeMcpPost(
      `${BASE}/physics/mcp`,
      {
        jsonrpc: "2.0",
        id: 99,
        method: "tools/call",
        params: {
          name: "optimize_climb_pacing",
          arguments: {
            lengthKm: 10,
            gainM: 700,
            athlete: { ftpWatts: 250, weightKg: 70 },
            equipment: { bikeProfile: "__proto__" },
          },
        },
      },
      { "cf-connecting-ip": "203.0.113.203" },
    ),
    {},
    undefined,
    limiter,
  );
  const protoJson = (await protoAttack.json()) as { error?: { code: number } };
  assert.equal(protoJson.error?.code, -32602);

  // Wrong-surface isolation: optimize_climb_pacing must not run on /training/mcp
  const wrongSurface = await handleRequest(
    makeMcpPost(
      `${BASE}/training/mcp`,
      {
        jsonrpc: "2.0",
        id: 100,
        method: "tools/call",
        params: { name: "optimize_climb_pacing", arguments: { lengthKm: 5, gainM: 300, athlete: { ftpWatts: 250, weightKg: 70 } } },
      },
      { "cf-connecting-ip": "203.0.113.204" },
    ),
    {},
    undefined,
    limiter,
  );
  const wrongSurfaceJson = (await wrongSurface.json()) as { error?: { code: number } };
  assert.equal(wrongSurfaceJson.error?.code, -32602);
});
