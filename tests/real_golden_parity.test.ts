import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  analyzeRouteGpx,
  parseGpxSafe,
  PayloadTooLargeError,
  type ElevationProfilePointInput,
} from "../src/gpxParser.ts";
import { optimizeClimbPacing } from "../src/physics.ts";
import { executeToolCall, InvalidParamsError } from "../src/tools.ts";
import { handleRequest } from "../src/index.ts";
import { MAX_GPX_BYTES } from "../src/types.ts";

import {
  makeDolomiteQueenStageGpx,
  makeFlatPoValleyGpx,
  makeLombardiaStyleGpx,
  makeOversizedGpxXml,
  makeRollingSevenClimbsGpx,
} from "./fixtures/syntheticRoutes.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(__dirname, "..");
const EXTERNAL_GPX_DIR = process.env.VIVALDI_PARITY_GPX_DIR?.trim() || "";
const EXTERNAL_CAPTURES_DIR = process.env.VIVALDI_PARITY_CAPTURES_DIR?.trim() || "";
const PACING_GRID_PATH = path.join(APP_ROOT, "tests/fixtures/pacing-grid.json");
const HAS_EXTERNAL_GPX = Boolean(EXTERNAL_GPX_DIR) && fs.existsSync(EXTERNAL_GPX_DIR);
const HAS_EXTERNAL_CAPTURES =
  HAS_EXTERNAL_GPX && Boolean(EXTERNAL_CAPTURES_DIR) && fs.existsSync(EXTERNAL_CAPTURES_DIR);

interface ParityCapture {
  id: string;
  routeId: string;
  gpxPath: string;
  routeMeta: {
    name: string;
    distanceKm: number;
    elevationGainM: number;
  };
  mcp: {
    analyze_gpx_route: {
      route: {
        distanceKm: number;
        totalElevationGain: number;
      };
      climbs: Array<unknown>;
    };
  };
}

interface GridAthlete {
  id: string;
  ftpWatts: number;
  weightKg: number;
  wPrimeJ: number;
  cpWatts?: number;
}

interface GridClimb {
  id: string;
  index: number;
  lengthKm: number;
  gainM: number;
  avgGradient: number;
  startKm: number;
  endKm: number;
  startElevationM: number | null;
  category: string | null;
}

interface GridScenario {
  id: string;
  physics: {
    cda?: number;
    windMs?: number;
    tempC?: number;
    altitudeM?: number | null;
  };
}

test("REAL DATA 1: GPX corpus parsing <=2 MB and oversized >2 MB rejection (413)", () => {
  if (!HAS_EXTERNAL_GPX) {
    // Standalone CI: exercise all synthetic route profiles + oversized >2 MB 413 guard
    const synth = [
      makeDolomiteQueenStageGpx(),
      makeLombardiaStyleGpx(),
      makeFlatPoValleyGpx(),
      makeRollingSevenClimbsGpx(),
    ];
    for (const xml of synth) {
      const parsed = parseGpxSafe(xml);
      assert.ok(parsed.rawPoints >= 2);
      assert.ok(parsed.distanceKm > 50);
      assert.ok(Number.isFinite(parsed.elevationGainM));
    }
    const huge = makeOversizedGpxXml();
    assert.ok(Buffer.byteLength(huge, "utf8") > MAX_GPX_BYTES);
    assert.throws(
      () => parseGpxSafe(huge),
      (err: unknown) => err instanceof PayloadTooLargeError && err.statusCode === 413,
      "Oversized synthetic GPX should throw PayloadTooLargeError (413)",
    );
    return;
  }

  const gpxFiles = fs
    .readdirSync(EXTERNAL_GPX_DIR)
    .filter((f) => f.toLowerCase().endsWith(".gpx"))
    .sort();
  assert.ok(gpxFiles.length >= 1, `Expected at least 1 .gpx file in VIVALDI_PARITY_GPX_DIR, found ${gpxFiles.length}`);

  let parsedOk = 0;
  let tooLarge = 0;

  for (const file of gpxFiles) {
    const fullPath = path.join(EXTERNAL_GPX_DIR, file);
    const xml = fs.readFileSync(fullPath, "utf8");
    const bytes = Buffer.byteLength(xml, "utf8");
    if (bytes > MAX_GPX_BYTES) {
      assert.throws(
        () => parseGpxSafe(xml),
        (err: unknown) => err instanceof PayloadTooLargeError && err.statusCode === 413,
        `${file} (${bytes} B) should throw PayloadTooLargeError (413)`,
      );
      tooLarge++;
    } else {
      const parsed = parseGpxSafe(xml);
      assert.ok(parsed.rawPoints >= 2, `${file} should contain >= 2 points`);
      assert.ok(parsed.distanceKm > 0, `${file} should have distanceKm > 0`);
      assert.ok(Number.isFinite(parsed.elevationGainM), `${file} should have finite elevationGainM`);
      parsedOk++;
    }
  }

  assert.equal(parsedOk + tooLarge, gpxFiles.length, "Every external GPX file must either parse or reject with 413");
});

test("REAL DATA 2: route elevation/climb parity & rider-watt flat physics timing", () => {
  if (!HAS_EXTERNAL_CAPTURES) {
    const alpineStage = analyzeRouteGpx({
      gpxXml: makeDolomiteQueenStageGpx(),
      athlete: { ftpWatts: 270, weightKg: 70 },
      intent: "race",
    });
    assert.ok(alpineStage.routeSummary.climbsDetected >= 5, `Expected >=5 climbs, got ${alpineStage.routeSummary.climbsDetected}`);
    assert.ok(alpineStage.routeSummary.elevationGainM > 2900, `Expected alpine D+ > 2900 m, got ${alpineStage.routeSummary.elevationGainM}`);

    const flatXml = makeFlatPoValleyGpx();
    const fast = analyzeRouteGpx({ gpxXml: flatXml, athlete: { ftpWatts: 360, weightKg: 70 }, intent: "race" });
    const steady = analyzeRouteGpx({ gpxXml: flatXml, athlete: { ftpWatts: 220, weightKg: 70 }, intent: "race" });
    assert.equal(fast.routeSummary.climbsDetected, 0, "Flat loop must detect 0 climbs");
    assert.ok(fast.routeSummary.elevationGainM <= 60);
    assert.ok(fast.routeSummary.estimatedTotalTimeSec < steady.routeSummary.estimatedTotalTimeSec);
    assert.ok(fast.routeSummary.estimatedAvgSpeedKmh > steady.routeSummary.estimatedAvgSpeedKmh);
    return;
  }

  const files = fs
    .readdirSync(EXTERNAL_CAPTURES_DIR)
    .filter((f) => f.endsWith(".json"))
    .sort();

  const uniqueByGpx = new Map<string, ParityCapture>();
  for (const f of files) {
    const cap = JSON.parse(fs.readFileSync(path.join(EXTERNAL_CAPTURES_DIR, f), "utf8")) as ParityCapture;
    if (typeof cap.gpxPath !== "string" || !cap.gpxPath.toLowerCase().endsWith(".gpx")) continue;
    if (!uniqueByGpx.has(cap.gpxPath)) {
      uniqueByGpx.set(cap.gpxPath, cap);
    }
  }

  assert.ok(uniqueByGpx.size >= 1, `Expected at least 1 unique .gpx parity capture route, found ${uniqueByGpx.size}`);

  const mismatches: string[] = [];
  for (const [relGpx, cap] of uniqueByGpx.entries()) {
    const gpxFile = path.basename(relGpx);
    const fullGpx = path.join(EXTERNAL_GPX_DIR, gpxFile);
    if (!fs.existsSync(fullGpx)) continue;
    const xml = fs.readFileSync(fullGpx, "utf8");
    const res = analyzeRouteGpx({
      gpxXml: xml,
      athlete: { ftpWatts: 270, weightKg: 70 },
      intent: "race",
    });

    const expDist = cap.mcp.analyze_gpx_route.route.distanceKm;
    const expGain = cap.mcp.analyze_gpx_route.route.totalElevationGain;
    const expClimbs = cap.mcp.analyze_gpx_route.climbs.length;

    const distDiff = Math.abs(res.routeSummary.distanceKm - expDist);
    const gainDiff = Math.abs(res.routeSummary.elevationGainM - expGain);
    if (distDiff > 0.2 || gainDiff > 5 || res.routeSummary.climbsDetected !== expClimbs) {
      mismatches.push(
        `${cap.routeId}: dist ${res.routeSummary.distanceKm} vs ${expDist} (Δ${distDiff.toFixed(2)}), gain ${res.routeSummary.elevationGainM} vs ${expGain} (Δ${gainDiff.toFixed(1)}), climbs ${res.routeSummary.climbsDetected} vs ${expClimbs}`,
      );
    }
  }

  assert.equal(
    mismatches.length,
    0,
    `External parity capture mismatches (${mismatches.length}):\n${mismatches.join("\n")}`,
  );

  // Rider-specific flat timing check on synthetic flat route
  const flatXml = makeFlatPoValleyGpx();
  const fast = analyzeRouteGpx({
    gpxXml: flatXml,
    athlete: { ftpWatts: 360, weightKg: 70 },
    intent: "race",
  });
  const steady = analyzeRouteGpx({
    gpxXml: flatXml,
    athlete: { ftpWatts: 220, weightKg: 70 },
    intent: "race",
  });
  assert.ok(
    fast.routeSummary.estimatedTotalTimeSec < steady.routeSummary.estimatedTotalTimeSec,
    `Expected 360 W (${fast.routeSummary.estimatedTotalTimeSec}s) faster than 220 W (${steady.routeSummary.estimatedTotalTimeSec}s) on flat loop`,
  );
  assert.ok(
    fast.routeSummary.estimatedAvgSpeedKmh > steady.routeSummary.estimatedAvgSpeedKmh,
    "Expected higher avg speed for 360 W rider on flat loop",
  );
});

test("REAL DATA 3: compact elevationProfile (< 25 KB JSON) matches raw XML climbs and total time closely", () => {
  const xml = makeLombardiaStyleGpx();
  const parsed = parseGpxSafe(xml);

  const sampleCount = 600;
  const profile: ElevationProfilePointInput[] = [];
  for (let i = 0; i < sampleCount; i++) {
    const idx = Math.round((i / (sampleCount - 1)) * (parsed.smoothedProfile.length - 1));
    const [distM, eleM] = parsed.smoothedProfile[idx];
    profile.push({
      distanceKm: Math.round((distM / 1000) * 1000) / 1000,
      elevationM: Math.round(eleM * 10) / 10,
    });
  }

  const compactJsonBytes = Buffer.byteLength(JSON.stringify(profile), "utf8");
  assert.ok(compactJsonBytes < 25_000, `Expected compact elevationProfile JSON < 25 KB, got ${compactJsonBytes} B`);

  const fromXml = analyzeRouteGpx({
    gpxXml: xml,
    athlete: { ftpWatts: 270, weightKg: 70 },
    intent: "race",
  });
  const fromProfile = analyzeRouteGpx({
    elevationProfile: profile,
    athlete: { ftpWatts: 270, weightKg: 70 },
    intent: "race",
  });

  assert.equal(fromProfile.routeSummary.climbsDetected, fromXml.routeSummary.climbsDetected);
  assert.ok(
    Math.abs(fromProfile.routeSummary.distanceKm - fromXml.routeSummary.distanceKm) <= 0.3,
    `Compact distance mismatch: ${fromProfile.routeSummary.distanceKm} vs ${fromXml.routeSummary.distanceKm}`,
  );
  const timeDiffPct =
    Math.abs(fromProfile.routeSummary.estimatedTotalTimeSec - fromXml.routeSummary.estimatedTotalTimeSec) /
    fromXml.routeSummary.estimatedTotalTimeSec;
  assert.ok(
    timeDiffPct < 0.03,
    `Compact time diverged by ${(timeDiffPct * 100).toFixed(2)}% (${fromProfile.routeSummary.estimatedTotalTimeSec}s vs ${fromXml.routeSummary.estimatedTotalTimeSec}s)`,
  );
});

test("REAL DATA 4: 500-case Kyrie pacing grid (5 athletes × 10 climbs × 10 scenarios) — zero ordering violations", () => {
  const grid = JSON.parse(fs.readFileSync(PACING_GRID_PATH, "utf8")) as {
    athletes: GridAthlete[];
    climbs: GridClimb[];
    scenarios: GridScenario[];
  };
  assert.equal(grid.athletes.length, 5);
  assert.equal(grid.climbs.length, 10);
  assert.equal(grid.scenarios.length, 10);

  let evaluated = 0;
  for (const athlete of grid.athletes) {
    for (const scenario of grid.scenarios) {
      const out = optimizeClimbPacing({
        athlete: {
          ftpWatts: athlete.ftpWatts,
          weightKg: athlete.weightKg,
          cpWatts: athlete.cpWatts,
          wPrimeJ: athlete.wPrimeJ,
        },
        climbs: grid.climbs.map((c) => ({
          index: c.index,
          lengthKm: c.lengthKm,
          gainM: c.gainM,
          startElevationM: c.startElevationM ?? undefined,
          category: c.category ?? undefined,
        })),
        environment: {
          tempC: scenario.physics.tempC,
          altitudeM: scenario.physics.altitudeM ?? undefined,
          windMs: scenario.physics.windMs,
        },
        equipment: {
          cdaM2: scenario.physics.cda,
        },
      });

      assert.equal(out.climbs.length, 10);
      for (const c of out.climbs) {
        const e = c.efforts;
        assert.ok(
          e.comfort.targetPowerW < e.tempo.targetPowerW &&
            e.tempo.targetPowerW < e.race.targetPowerW &&
            e.race.targetPowerW < e.max_effort.targetPowerW,
          `Power ordering violation for ${athlete.id}/${scenario.id}/climb#${c.index}`,
        );
        assert.ok(
          e.comfort.timeSeconds >= e.tempo.timeSeconds &&
            e.tempo.timeSeconds >= e.race.timeSeconds &&
            e.race.timeSeconds >= e.max_effort.timeSeconds,
          `Time ordering violation for ${athlete.id}/${scenario.id}/climb#${c.index}`,
        );
        const r = c.raceReserve;
        assert.ok(
          r.comfort.wPrimePctAfter >= r.tempo.wPrimePctAfter &&
            r.tempo.wPrimePctAfter >= r.race.wPrimePctAfter &&
            r.race.wPrimePctAfter >= r.max_effort.wPrimePctAfter,
          `W' reserve ordering violation for ${athlete.id}/${scenario.id}/climb#${c.index}`,
        );
        evaluated++;
      }
    }
  }
  assert.equal(evaluated, 500);
});

test("REAL DATA 5: bidirectional climb_vam round-trip (sea level + high altitude), feasibility block, and XOR validation", () => {
  const cases = [
    { label: "sea level", lengthKm: 10, gainM: 700, startElevationM: 50, tempC: 20, powerWatts: 260, ftpWatts: 250 },
    { label: "high altitude Stelvio-like", lengthKm: 21.5, gainM: 1550, startElevationM: 1200, tempC: 10, powerWatts: 260, ftpWatts: 250 },
  ];

  for (const tc of cases) {
    const forward = executeToolCall("calculate_cycling_physiology", {
      mode: "climb_vam",
      lengthKm: tc.lengthKm,
      gainM: tc.gainM,
      startElevationM: tc.startElevationM,
      tempC: tc.tempC,
      powerWatts: tc.powerWatts,
      weightKg: 70,
      ftpWatts: tc.ftpWatts,
    });
    assert.equal(forward.isError, false, `${tc.label} forward should succeed`);
    const fwdRes = forward.structuredContent.result as Record<string, unknown>;
    assert.equal(fwdRes.solvedFor, "time_from_power");
    assert.ok(typeof fwdRes.timeMinutes === "number" && fwdRes.timeMinutes > 0);
    assert.ok(fwdRes.feasibility && typeof fwdRes.feasibility === "object", `${tc.label} must include feasibility`);
    const feas = fwdRes.feasibility as Record<string, unknown>;
    assert.equal(feas.ftpWatts, tc.ftpWatts);
    assert.equal(typeof feas.sustainable, "boolean");

    const inverse = executeToolCall("calculate_cycling_physiology", {
      mode: "climb_vam",
      lengthKm: tc.lengthKm,
      gainM: tc.gainM,
      startElevationM: tc.startElevationM,
      tempC: tc.tempC,
      timeMinutes: fwdRes.timeMinutes as number,
      weightKg: 70,
      ftpWatts: tc.ftpWatts,
    });
    assert.equal(inverse.isError, false, `${tc.label} inverse should succeed`);
    const invRes = inverse.structuredContent.result as Record<string, unknown>;
    assert.equal(invRes.solvedFor, "power_from_time");
    assert.ok(
      Math.abs((invRes.modeledPowerW as number) - tc.powerWatts) <= 1,
      `${tc.label} round-trip power drift: ${invRes.modeledPowerW} W vs ${tc.powerWatts} W`,
    );
  }

  // Both provided -> InvalidParamsError
  assert.throws(
    () =>
      executeToolCall("calculate_cycling_physiology", {
        mode: "climb_vam",
        lengthKm: 10,
        gainM: 700,
        weightKg: 70,
        timeMinutes: 40,
        powerWatts: 260,
      }),
    InvalidParamsError,
  );

  // Neither provided -> InvalidParamsError
  assert.throws(
    () =>
      executeToolCall("calculate_cycling_physiology", {
        mode: "climb_vam",
        lengthKm: 10,
        gainM: 700,
        weightKg: 70,
      }),
    InvalidParamsError,
  );
});

test("REAL DATA 6: decoupled /physics/mcp (5 tools) and /training/mcp (1 tool) enforce isolation, 405, 403, and removed calendar route returns 404", async () => {
  const postJson = (url: string, body: unknown, extraHeaders: Record<string, string> = {}) =>
    handleRequest(
      new Request(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "mcp-protocol-version": "2025-11-25",
          ...extraHeaders,
        },
        body: JSON.stringify(body),
      }),
    );

  // /physics/mcp lists all 5 evergreen science & training tools
  const physList = await postJson("https://mcp.vivaldi-cycling.app/physics/mcp", {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/list",
  });
  assert.equal(physList.status, 200);
  const physNames = ((await physList.json()) as { result: { tools: Array<{ name: string }> } }).result.tools.map(
    (t) => t.name,
  );
  assert.deepEqual(physNames, [
    "optimize_climb_pacing",
    "analyze_route_gpx",
    "calculate_fueling_plan",
    "calculate_cycling_physiology",
    "generate_training_plan",
  ]);

  // /physics/mcp rejects unknown tool names
  const physCallUnknown = await postJson("https://mcp.vivaldi-cycling.app/physics/mcp", {
    jsonrpc: "2.0",
    id: 2,
    method: "tools/call",
    params: { name: "unknown_tool", arguments: { query: "test" } },
  });
  assert.equal(physCallUnknown.status, 400);
  const physErr = (await physCallUnknown.json()) as { error: { code: number; message: string } };
  assert.equal(physErr.error.code, -32602);
  assert.match(physErr.error.message, /physics/i);

  // /training/mcp lists ONLY generate_training_plan
  const trainList = await postJson("https://mcp.vivaldi-cycling.app/training/mcp", {
    jsonrpc: "2.0",
    id: 3,
    method: "tools/list",
  });
  assert.equal(trainList.status, 200);
  const trainNames = ((await trainList.json()) as { result: { tools: Array<{ name: string }> } }).result.tools.map(
    (t) => t.name,
  );
  assert.deepEqual(trainNames, ["generate_training_plan"]);

  // /training/mcp rejects optimize_climb_pacing and calculate_fueling_plan
  for (const forbidden of ["optimize_climb_pacing", "calculate_fueling_plan"]) {
    const res = await postJson("https://mcp.vivaldi-cycling.app/training/mcp", {
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: forbidden, arguments: {} },
    });
    assert.equal(res.status, 400);
    const err = (await res.json()) as { error: { code: number; message: string } };
    assert.equal(err.error.code, -32602);
    assert.match(err.error.message, /training/i);
  }

  // Removed calendar endpoint returns 404 on POST and GET
  const calPath = "/calendar" + "/mcp";
  const calPost = await postJson(`https://mcp.vivaldi-cycling.app${calPath}`, {
    jsonrpc: "2.0",
    id: 5,
    method: "tools/list",
  });
  assert.equal(calPost.status, 404);
  const calGet = await handleRequest(new Request(`https://mcp.vivaldi-cycling.app${calPath}`, { method: "GET" }));
  assert.equal(calGet.status, 404);

  // GET / DELETE -> 405, evil Origin -> 403 on all active decoupled endpoints
  for (const endpoint of ["/physics/mcp", "/training/mcp", "/mcp"]) {
    const url = `https://mcp.vivaldi-cycling.app${endpoint}`;
    const getRes = await handleRequest(new Request(url, { method: "GET" }));
    assert.equal(getRes.status, 405, `GET ${endpoint} must return 405`);
    const delRes = await handleRequest(new Request(url, { method: "DELETE" }));
    assert.equal(delRes.status, 405, `DELETE ${endpoint} must return 405`);
    const evilRes = await postJson(
      url,
      { jsonrpc: "2.0", id: 7, method: "tools/list" },
      { origin: "https://evil.example" },
    );
    assert.equal(evilRes.status, 403, `evil Origin on ${endpoint} must return 403`);
  }

  // Discovery JSON exposes the 3 active endpoints + primaryLaunchEndpoint
  const rootRes = await handleRequest(new Request("https://mcp.vivaldi-cycling.app/", { method: "GET" }));
  assert.equal(rootRes.status, 200);
  const rootJson = (await rootRes.json()) as {
    primaryLaunchEndpoint: string;
    endpoints: Record<string, string>;
  };
  assert.equal(rootJson.primaryLaunchEndpoint, "/physics/mcp");
  assert.deepEqual(rootJson.endpoints, {
    default: "/mcp",
    physics: "/physics/mcp",
    training: "/training/mcp",
  });
});
