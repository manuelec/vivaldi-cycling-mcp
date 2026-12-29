import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { executeToolCall, TOOL_DEFINITIONS } from "../src/tools.ts";
import { ICON_SVG } from "../src/index.ts";
import { SERVER_DISPLAY_NAME, SOURCE_URLS } from "../src/types.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(__dirname, "..");

const REQUIRED_MANIFESTS = [
  "server.json",
  "plugin.json",
  "mcp.json",
  "glama.json",
  "gemini-extension.json",
  ".antigravity-plugin/plugin.json",
  "mcp_config.json",
  ".claude-plugin/plugin.json",
  ".claude-plugin/marketplace.json",
  ".codex-plugin/plugin.json",
  ".cursor-plugin/plugin.json",
  "LICENSE",
  "NOTICE",
  "README.md",
  "PRIVACY.md",
  "assets/icon.svg",
  "rules/vivaldi-cycling.md",
  "skills/cycling-performance-analysis/SKILL.md",
  "skills/cycling-race-pacing/SKILL.md",
  "skills/cycling-training-plan/SKILL.md",
  "skills/endurance-fueling/SKILL.md",
];

function readJson(relPath: string): Record<string, unknown> {
  const full = path.join(APP_ROOT, relPath);
  assert.ok(fs.existsSync(full), `Missing required file: ${relPath}`);
  return JSON.parse(fs.readFileSync(full, "utf8")) as Record<string, unknown>;
}

function stripSchemaMeta(schema: Record<string, unknown>): Record<string, unknown> {
  const clone: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(schema)) {
    if (k === "$schema" || k === "$id") continue;
    clone[k] = v;
  }
  return clone;
}

function collectDescriptions(node: unknown, out: string[] = []): string[] {
  if (!node || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    for (const item of node) collectDescriptions(item, out);
    return out;
  }
  for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
    if (k === "description" && typeof v === "string") out.push(v);
    else collectDescriptions(v, out);
  }
  return out;
}

/**
 * Lightweight recursive JSON Schema Draft 2020-12 validator for runtime tool outputs.
 */
function validateSchema(
  value: unknown,
  schema: Record<string, unknown>,
  loc = "$",
  errors: string[] = [],
): string[] {
  if (Array.isArray(schema.oneOf)) {
    const matches = (schema.oneOf as Array<Record<string, unknown>>).filter(
      (branch) => validateSchema(value, branch, loc, []).length === 0,
    ).length;
    if (matches !== 1) errors.push(`${loc}: expected exactly 1 oneOf match, got ${matches}`);
    return errors;
  }

  if (Array.isArray(schema.anyOf)) {
    const matched = (schema.anyOf as Array<Record<string, unknown>>).some(
      (branch) => validateSchema(value, branch, loc, []).length === 0,
    );
    if (!matched) errors.push(`${loc}: value did not match anyOf branches`);
    return errors;
  }

  if ("const" in schema) {
    if (value !== schema.const) {
      errors.push(`${loc}: expected const ${JSON.stringify(schema.const)}, got ${JSON.stringify(value)}`);
    }
  }

  if (Array.isArray(schema.enum)) {
    if (!schema.enum.includes(value)) {
      errors.push(`${loc}: value ${JSON.stringify(value)} not in enum ${JSON.stringify(schema.enum)}`);
    }
  }

  if (schema.type !== undefined) {
    const allowed = Array.isArray(schema.type) ? (schema.type as string[]) : [schema.type as string];
    const actualType =
      value === null
        ? "null"
        : Array.isArray(value)
          ? "array"
          : typeof value === "number"
            ? Number.isInteger(value)
              ? "integer"
              : "number"
            : typeof value;
    const typeOk =
      allowed.includes(actualType) || (actualType === "integer" && allowed.includes("number"));
    if (!typeOk) {
      errors.push(`${loc}: expected type ${JSON.stringify(allowed)}, got ${actualType} (${JSON.stringify(value)})`);
      return errors;
    }
  }

  if (typeof value === "string") {
    if (typeof schema.minLength === "number" && value.length < schema.minLength) {
      errors.push(`${loc}: string length ${value.length} < minLength ${schema.minLength}`);
    }
    if (typeof schema.maxLength === "number" && value.length > schema.maxLength) {
      errors.push(`${loc}: string length ${value.length} > maxLength ${schema.maxLength}`);
    }
    if (typeof schema.pattern === "string" && !new RegExp(schema.pattern).test(value)) {
      errors.push(`${loc}: string '${value}' failed pattern ${schema.pattern}`);
    }
    if (schema.format === "uri") {
      try {
        const u = new URL(value);
        if (!u.protocol) errors.push(`${loc}: invalid uri '${value}'`);
      } catch {
        errors.push(`${loc}: invalid uri '${value}'`);
      }
    }
  }

  if (typeof value === "number") {
    if (typeof schema.minimum === "number" && value < schema.minimum) {
      errors.push(`${loc}: number ${value} < minimum ${schema.minimum}`);
    }
    if (typeof schema.maximum === "number" && value > schema.maximum) {
      errors.push(`${loc}: number ${value} > maximum ${schema.maximum}`);
    }
  }

  if (Array.isArray(value)) {
    if (typeof schema.minItems === "number" && value.length < schema.minItems) {
      errors.push(`${loc}: array length ${value.length} < minItems ${schema.minItems}`);
    }
    if (typeof schema.maxItems === "number" && value.length > schema.maxItems) {
      errors.push(`${loc}: array length ${value.length} > maxItems ${schema.maxItems}`);
    }
    if (schema.items && typeof schema.items === "object") {
      const itemSchema = schema.items as Record<string, unknown>;
      for (let i = 0; i < value.length; i++) {
        validateSchema(value[i], itemSchema, `${loc}[${i}]`, errors);
      }
    }
  } else if (value !== null && typeof value === "object") {
    const rec = value as Record<string, unknown>;
    if (Array.isArray(schema.required)) {
      for (const reqKey of schema.required as string[]) {
        if (!Object.hasOwn(rec, reqKey)) {
          errors.push(`${loc}: missing required property '${reqKey}'`);
        }
      }
    }
    const props = (schema.properties ?? {}) as Record<string, Record<string, unknown>>;
    for (const [k, v] of Object.entries(rec)) {
      if (Object.hasOwn(props, k)) {
        validateSchema(v, props[k], `${loc}.${k}`, errors);
      } else if (schema.additionalProperties === false) {
        errors.push(`${loc}: unexpected additional property '${k}'`);
      }
    }
  }

  return errors;
}

function makeSyntheticGpx(count: number, climbGainM = 450): string {
  const pts: string[] = [];
  for (let i = 0; i < count; i++) {
    const frac = i / Math.max(1, count - 1);
    const lat = 46.5 + frac * 0.08;
    const lon = 11.8 + frac * 0.02;
    const ele = frac < 0.7 ? 1000 + (frac / 0.7) * climbGainM : 1000 + climbGainM - ((frac - 0.7) / 0.3) * 150;
    pts.push(`<trkpt lat="${lat.toFixed(6)}" lon="${lon.toFixed(6)}"><ele>${ele.toFixed(1)}</ele></trkpt>`);
  }
  return `<?xml version="1.0" encoding="UTF-8"?><gpx version="1.1"><trk><name>Test</name><trkseg>${pts.join("")}</trkseg></trk></gpx>`;
}

test("all multi-platform manifests, legal files, icon, rules, and skills exist and are valid", () => {
  for (const rel of REQUIRED_MANIFESTS) {
    assert.ok(fs.existsSync(path.join(APP_ROOT, rel)), `Missing required artifact: ${rel}`);
  }

  // server.json (Official MCP Registry 2025-12-11)
  const serverJson = readJson("server.json");
  assert.equal(
    serverJson.$schema,
    "https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json",
  );
  assert.equal(typeof serverJson.name, "string");
  assert.equal((serverJson.name as string).split("/").length, 2, "reverse-DNS name must contain exactly one '/'");
  assert.equal(serverJson.title, "Vivaldi Cycling MCP");
  assert.equal(SERVER_DISPLAY_NAME, "Vivaldi Cycling MCP");
  assert.equal(serverJson.websiteUrl, "https://vivaldi-cycling.app/en/mcp");
  for (const [urlKey, urlVal] of Object.entries(SOURCE_URLS)) {
    assert.ok(urlVal.startsWith("https://"), `SOURCE_URLS.${urlKey} must use HTTPS: ${urlVal}`);
    assert.notEqual(
      new URL(urlVal).pathname,
      "/kyrie",
      `SOURCE_URLS.${urlKey} must not point to gated /kyrie AuthGuard route: ${urlVal}`,
    );
  }
  const desc = String(serverJson.description ?? "");
  assert.ok(desc.length >= 1 && desc.length <= 100, `server.json description length (${desc.length}) must be 1..100`);
  assert.ok(Array.isArray(serverJson.remotes) && serverJson.remotes.length >= 1);
  assert.equal((serverJson.remotes as Array<{ type: string }>)[0].type, "streamable-http");

  // Antigravity displayName, logo, and mcp_config server prefix (< 64 chars with longest tool name)
  const agPlugin = readJson(".antigravity-plugin/plugin.json");
  const displayName = String(agPlugin.displayName ?? "");
  assert.ok(displayName.length > 0);
  assert.equal(/\b(plugin|mcp|antigravity|gemini|claude|cursor)\b/i.test(displayName), false);
  assert.equal(agPlugin.logo, "assets/icon.svg");
  assert.equal("icon" in agPlugin, false);
  assert.equal("starterPrompts" in agPlugin, false);
  assert.ok(Array.isArray(agPlugin.suggestedPrompts));
  assert.ok(
    agPlugin.suggestedPrompts.length >= 1 && agPlugin.suggestedPrompts.length <= 3,
    "suggestedPrompts must contain 1..3 items per Antigravity schema",
  );
  for (const p of agPlugin.suggestedPrompts) {
    assert.ok(typeof p === "string" && p.trim().length > 0);
  }

  const mcpConfig = readJson("mcp_config.json") as { mcpServers: Record<string, { url: string }> };
  const serverKeys = Object.keys(mcpConfig.mcpServers);
  assert.equal(serverKeys.length, 1);
  const longestToolLen = Math.max(...TOOL_DEFINITIONS.map((t) => t.name.length));
  const agPrefixLen = `mcp_${String(agPlugin.name)}_${serverKeys[0]}_`.length;
  assert.ok(
    agPrefixLen + longestToolLen <= 60,
    `Expected Antigravity full tool name <= 60 chars (headroom under 64), got ${agPrefixLen + longestToolLen}`,
  );
  const rootMcp = readJson("mcp.json") as { mcpServers: Record<string, { url?: string }> };
  const rootServerKeys = Object.keys(rootMcp.mcpServers);
  assert.deepEqual(rootServerKeys, ["physics"], "mcp.json must use concise 'physics' server key");
  const rootPrefixLen = `mcp_${String(agPlugin.name)}_${rootServerKeys[0]}_`.length;
  assert.ok(
    rootPrefixLen + longestToolLen <= 60,
    `Expected mcp.json full tool name <= 60 chars (headroom under 64), got ${rootPrefixLen + longestToolLen}`,
  );
  assert.ok(fs.existsSync(path.join(APP_ROOT, "CITATION.cff")));

  // Validate all other JSON manifests parse cleanly
  for (const rel of [
    "plugin.json",
    "mcp.json",
    "glama.json",
    "gemini-extension.json",
    "mcp_config.json",
    ".claude-plugin/plugin.json",
    ".claude-plugin/marketplace.json",
    ".codex-plugin/plugin.json",
    ".cursor-plugin/plugin.json",
  ]) {
    readJson(rel);
  }
});

test("ICON_SVG in src/index.ts matches assets/icon.svg byte-for-byte", () => {
  const assetSvg = fs.readFileSync(path.join(APP_ROOT, "assets/icon.svg"), "utf8");
  assert.equal(ICON_SVG, assetSvg);
});

test("all 10 schemas/*.schema.json match src/tools.ts deeply with zero 'override(s)' in descriptions", () => {
  const diskSchemas = fs
    .readdirSync(path.join(APP_ROOT, "schemas"))
    .filter((f) => f.endsWith(".schema.json"))
    .sort();
  assert.equal(diskSchemas.length, 10, `Expected exactly 10 schema files, got ${diskSchemas.length}`);
  assert.equal(TOOL_DEFINITIONS.length, 5, `Expected exactly 5 tools, got ${TOOL_DEFINITIONS.length}`);
  for (const tool of TOOL_DEFINITIONS) {
    const inSchema = readJson(`schemas/${tool.name}.input.schema.json`);
    const outSchema = readJson(`schemas/${tool.name}.output.schema.json`);
    assert.equal(inSchema.$schema, "https://json-schema.org/draft/2020-12/schema");
    assert.equal(outSchema.$schema, "https://json-schema.org/draft/2020-12/schema");
    assert.equal(inSchema.type, "object");
    assert.equal(outSchema.type, "object", `${tool.name} outputSchema root MUST be 'object'`);

    assert.deepEqual(
      stripSchemaMeta(inSchema),
      stripSchemaMeta(tool.inputSchema),
      `${tool.name}.input.schema.json drifted from src/tools.ts`,
    );
    assert.deepEqual(
      stripSchemaMeta(outSchema),
      stripSchemaMeta(tool.outputSchema),
      `${tool.name}.output.schema.json drifted from src/tools.ts`,
    );

    const descs = [
      tool.description,
      ...collectDescriptions(tool.inputSchema),
      ...collectDescriptions(tool.outputSchema),
    ];
    for (const d of descs) {
      assert.equal(
        /\boverrides?\b/i.test(d),
        false,
        `Forbidden 'override(s)' phrasing in ${tool.name} description: ${d}`,
      );
    }
    assert.equal(
      /\b(?:always use|must call|must use this tool)\b/i.test(tool.description),
      false,
      `Tool description must stay factual, not imperative: ${tool.name}`,
    );
  }
});

test("optimize_climb_pacing and analyze_route_gpx descriptions disclose single-call 4-tier efforts and raceReserve", () => {
  for (const toolName of ["optimize_climb_pacing", "analyze_route_gpx"] as const) {
    const tool = TOOL_DEFINITIONS.find((t) => t.name === toolName);
    assert.ok(tool, `Missing tool definition: ${toolName}`);
    const intentProp = (tool.inputSchema.properties as Record<string, { description?: string }>).intent;
    assert.ok(intentProp?.description, `${toolName} missing intent.description`);

    for (const [label, text] of [
      [`${toolName}.description`, tool.description],
      [`${toolName}.intent.description`, intentProp.description],
    ] as const) {
      assert.match(text, /\b(?:single|every) call\b/i, `${label} must disclose single-call behavior`);
      assert.match(text, /all four climb effort tiers/i, `${label} must disclose all four climb effort tiers`);
      for (const tier of ["comfort", "tempo", "race", "max_effort"]) {
        assert.match(text, new RegExp(`\\b${tier}\\b`), `${label} must name tier '${tier}'`);
      }
      assert.match(text, /climbs\[\]\.efforts/, `${label} must reference climbs[].efforts`);
      assert.match(text, /climbs\[\]\.raceReserve/, `${label} must reference climbs[].raceReserve`);
      assert.equal(/\boverrides?\b/i.test(text), false, `${label} must not use override(s)`);
      assert.equal(
        /\b(?:always use|must call|must use this tool)\b/i.test(text),
        false,
        `${label} must remain factual`,
      );
    }
  }
});

test("marketplace 9-term discovery substring probe matches every manifest", () => {
  const probeTerms = [
    "cycling",
    "bike",
    "ciclismo",
    "FTP",
    "power",
    "granfondo",
    "training plan",
    "nutrition",
    "coach",
  ];

  const manifests = [
    ".antigravity-plugin/plugin.json",
    "plugin.json",
    "server.json",
    ".claude-plugin/plugin.json",
    ".claude-plugin/marketplace.json",
    ".codex-plugin/plugin.json",
    ".cursor-plugin/plugin.json",
    "gemini-extension.json",
    "package.json",
  ];

  for (const rel of manifests) {
    const raw = readJson(rel);
    const parts: string[] = [];
    const addFields = (obj: Record<string, unknown> | undefined) => {
      if (!obj) return;
      for (const key of ["name", "displayName", "title", "description"]) {
        if (typeof obj[key] === "string") parts.push(obj[key] as string);
      }
      if (Array.isArray(obj.keywords)) {
        for (const kw of obj.keywords) {
          if (typeof kw === "string") parts.push(kw);
        }
      }
    };
    addFields(raw);
    if (raw.metadata && typeof raw.metadata === "object" && !Array.isArray(raw.metadata)) {
      addFields(raw.metadata as Record<string, unknown>);
    }
    if (Array.isArray(raw.plugins)) {
      for (const p of raw.plugins) {
        if (p && typeof p === "object" && !Array.isArray(p)) {
          addFields(p as Record<string, unknown>);
        }
      }
    }
    const haystack = parts.join(" ").toLowerCase();
    for (const term of probeTerms) {
      assert.ok(
        haystack.includes(term.toLowerCase()),
        `${rel} missed marketplace probe term '${term}' in searchable metadata`,
      );
    }
  }
});

test("live runtime outputs of all 5 tools (including caffeine avoid/high, all 6 physiology modes) pass outputSchema", () => {
  const schemas = new Map(
    TOOL_DEFINITIONS.map((t) => [t.name, readJson(`schemas/${t.name}.output.schema.json`)]),
  );

  const cases: Array<{ label: string; tool: string; args: Record<string, unknown> }> = [
    {
      label: "optimize_climb_pacing flat",
      tool: "optimize_climb_pacing",
      args: { lengthKm: 10, gainM: 700, athlete: { ftpWatts: 260, weightKg: 72 } },
    },
    {
      label: "optimize_climb_pacing array",
      tool: "optimize_climb_pacing",
      args: {
        climbs: [
          { name: "C1", lengthKm: 6, gainM: 420, startElevationM: 500, startKm: 10 },
          { name: "C2", lengthKm: 8, gainM: 600, startElevationM: 900, startKm: 40 },
        ],
        athlete: { ftpWatts: 260, weightKg: 72, wPrimeJ: 20000 },
        intent: "max_effort",
      },
    },
    {
      label: "analyze_route_gpx",
      tool: "analyze_route_gpx",
      args: {
        gpxXml: makeSyntheticGpx(200, 500),
        athlete: { ftpWatts: 260, weightKg: 72 },
        intent: "race",
        climbPreset: "major_climbs",
      },
    },
    {
      label: "analyze_route_gpx group_granfondo context",
      tool: "analyze_route_gpx",
      args: {
        gpxXml: makeSyntheticGpx(200, 500),
        athlete: { ftpWatts: 260, weightKg: 72 },
        intent: "tempo",
        rideContext: "group_granfondo",
        climbPreset: "more_climbs",
      },
    },
    {
      label: "optimize_climb_pacing competitive_race context",
      tool: "optimize_climb_pacing",
      args: {
        lengthKm: 10,
        gainM: 650,
        athlete: { ftpWatts: 280, weightKg: 72 },
        intent: "race",
        rideContext: "competitive_race",
      },
    },
    {
      label: "fueling caffeine avoid",
      tool: "calculate_fueling_plan",
      args: { durationMinutes: 240, weightKg: 70, includeCaffeine: true, caffeineSensitivity: "avoid" },
    },
    {
      label: "fueling caffeine high",
      tool: "calculate_fueling_plan",
      args: { durationMinutes: 240, weightKg: 70, includeCaffeine: true, caffeineSensitivity: "high" },
    },
    {
      label: "fueling short easy none",
      tool: "calculate_fueling_plan",
      args: { durationMinutes: 30, intensityFactor: 0.5, scenario: "recovery", weightKg: 70 },
    },
    {
      label: "fueling cool weather metabolic avgPowerWatts",
      tool: "calculate_fueling_plan",
      args: { durationMinutes: 300, intensityFactor: 0.72, scenario: "endurance", weightKg: 74, tempC: 5.5, avgPowerWatts: 240 },
    },
    {
      label: "physiology zones",
      tool: "calculate_cycling_physiology",
      args: { mode: "zones", ftpWatts: 260, age: 38, hrRest: 50, lthr: 168 },
    },
    {
      label: "physiology climb_vam",
      tool: "calculate_cycling_physiology",
      args: { mode: "climb_vam", lengthKm: 10, gainM: 800, timeMinutes: 40, weightKg: 70 },
    },
    {
      label: "physiology cp_wprime",
      tool: "calculate_cycling_physiology",
      args: {
        mode: "cp_wprime",
        model: "2p",
        efforts: [
          { durationSec: 180, watts: 390 },
          { durationSec: 1200, watts: 295 },
        ],
      },
    },
    {
      label: "physiology substrate_fatmax",
      tool: "calculate_cycling_physiology",
      args: { mode: "substrate_fatmax", weightKg: 70, ftpWatts: 260, profile: "trained", sex: "male", fedState: "fasted" },
    },
    {
      label: "physiology load_tss",
      tool: "calculate_cycling_physiology",
      args: { mode: "load_tss", movingTimeSec: 3600, ftpWatts: 250, avgWatts: 210, avgHr: 155, maxHr: 185, sex: "female" },
    },
    {
      label: "physiology altitude_adjustment",
      tool: "calculate_cycling_physiology",
      args: { mode: "altitude_adjustment", powerWatts: 280, altitudeM: 2200, acclimatized: true },
    },
    {
      label: "training_plan hours with weekday caps",
      tool: "generate_training_plan",
      args: {
        athlete: { ftpWatts: 260, weightKg: 72, currentCtl: 65 },
        goal: { mesocycleType: "threshold_development", numWeeks: 4, mode: "hours", weeklyHours: 8 },
        schedule: {
          availableDays: [true, true, true, true, false, true, true],
          trainingDaysPerWeek: 5,
          preferredLongDay: "sunday",
          maxSessionMinutesByDay: [60, 75, 60, 75, null, 240, 240],
        },
      },
    },
    {
      label: "training_plan tss polarized",
      tool: "generate_training_plan",
      args: {
        athlete: { ftpWatts: 280, weightKg: 70, currentCtl: 75, riderProfile: "climber" },
        goal: { mesocycleType: "polarized", numWeeks: 4, mode: "tss", weeklyTss: 480 },
        schedule: { availableDays: [true, true, false, true, true, true, false] },
      },
    },
    {
      label: "training_plan fatigued TSB < -25",
      tool: "generate_training_plan",
      args: {
        athlete: { ftpWatts: 270, weightKg: 72, currentCtl: 60, currentAtl: 95 },
        goal: { mesocycleType: "vo2max_block", numWeeks: 3, mode: "hours", weeklyHours: 9 },
        schedule: { availableDays: [true, true, true, true, false, true, true] },
      },
    },
    {
      label: "training_plan off_season_transition",
      tool: "generate_training_plan",
      args: {
        athlete: { ftpWatts: 260, weightKg: 70, currentCtl: 50, readinessState: "off_season_transition" },
        goal: { mesocycleType: "base_building", numWeeks: 3, mode: "hours", weeklyHours: 7 },
        schedule: { availableDays: [true, true, true, true, true, true, true] },
      },
    },
    {
      label: "training_plan 8-week granfondo_prep",
      tool: "generate_training_plan",
      args: {
        athlete: { ftpWatts: 290, weightKg: 72, currentCtl: 72, riderProfile: "all_rounder" },
        goal: { mesocycleType: "granfondo_prep", numWeeks: 8, mode: "hours", weeklyHours: 10, targetRaceDayIndex: 6 },
        schedule: { availableDays: [true, true, false, true, false, true, true], preferredLongDay: "saturday" },
      },
    },
  ];

  for (const tc of cases) {
    const res = executeToolCall(tc.tool, tc.args);
    assert.equal(res.isError, false, `${tc.label}: unexpected isError=${JSON.stringify(res.structuredContent)}`);
    const schema = schemas.get(tc.tool)!;
    const errs = validateSchema(res.structuredContent, schema);
    assert.deepEqual(errs, [], `${tc.label} failed outputSchema validation: ${errs.join("; ")}`);
  }

  // Explicitly confirm caffeine avoid returned null
  const avoidRes = executeToolCall("calculate_fueling_plan", {
    durationMinutes: 240,
    weightKg: 70,
    includeCaffeine: true,
    caffeineSensitivity: "avoid",
  });
  assert.ok(avoidRes.structuredContent);
  assert.equal(avoidRes.structuredContent.caffeinePlan, null);

  // Domain errors (isError: true) omit structuredContent to stay compliant with outputSchema
  const gpxErrRes = executeToolCall("analyze_route_gpx", {
    gpxXml: "<gpx><trk></trk></gpx>",
    athlete: { ftpWatts: 260, weightKg: 70 },
  });
  assert.equal(gpxErrRes.isError, true);
  assert.equal("structuredContent" in gpxErrRes, false);
  assert.equal(gpxErrRes.structuredContent, undefined);
});
