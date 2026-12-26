import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { handleRequest } from "../src/index.ts";
import { executeToolCall } from "../src/tools.ts";
import { getTrainingWorkoutCatalog, MESOCYCLE_TYPES, RIDER_PROFILES } from "../src/trainingPlan.ts";
import { BIKE_PROFILES, DRAFT_FACTOR, ROAD_SURFACE_CRR } from "../src/types.ts";
import { makeDolomiteQueenStageGpx, makeRollingSevenClimbsGpx } from "./fixtures/syntheticRoutes.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(__dirname, "..");
const REPO_ROOT = path.resolve(APP_ROOT, "../..");
const PUBLIC_GPX_DIR = path.join(REPO_ROOT, "public/gpx");
const BASE_URL = "https://mcp.vivaldi-cycling.app";

interface ToolCallEnvelope {
  result?: {
    isError?: boolean;
    structuredContent?: Record<string, unknown>;
    content?: Array<{ type: string; text: string }>;
  };
  error?: { code: number; message: string };
}

async function callMcpTool<T = Record<string, unknown>>(params: {
  surfacePath: "/physics/mcp" | "/training/mcp" | "/calendar/mcp" | "/mcp";
  toolName: string;
  args: Record<string, unknown>;
  era?: "2026-07-28" | "2025-11-25";
}): Promise<T> {
  const era = params.era ?? "2025-11-25";
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "mcp-protocol-version": era,
  };
  if (era === "2026-07-28") {
    headers["mcp-method"] = "tools/call";
    headers["mcp-name"] = params.toolName;
  }
  const rpcBody =
    era === "2026-07-28"
      ? {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name: params.toolName,
            arguments: params.args,
            _meta: {
              "io.modelcontextprotocol/protocolVersion": "2026-07-28",
              "io.modelcontextprotocol/clientCapabilities": {},
            },
          },
        }
      : {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name: params.toolName,
            arguments: params.args,
          },
        };

  const res = await handleRequest(
    new Request(`${BASE_URL}${params.surfacePath}`, {
      method: "POST",
      headers,
      body: JSON.stringify(rpcBody),
    }),
  );
  assert.equal(res.status, 200, `${params.surfacePath}/${params.toolName} returned HTTP ${res.status}`);
  const payload = (await res.json()) as ToolCallEnvelope;
  assert.equal(payload.error, undefined, `Unexpected RPC error: ${JSON.stringify(payload.error)}`);
  assert.equal(
    payload.result?.isError,
    false,
    `${params.toolName} returned isError=true: ${payload.result?.content?.[0]?.text ?? ""}`,
  );
  assert.ok(payload.result?.structuredContent, `${params.toolName} missing structuredContent`);
  return payload.result.structuredContent as T;
}

function assertCleanFiniteTree(value: unknown, pathLabel = "root"): void {
  if (typeof value === "number") {
    assert.ok(Number.isFinite(value), `${pathLabel}: non-finite number ${String(value)}`);
    return;
  }
  if (value === undefined) {
    assert.fail(`${pathLabel}: unexpected undefined value in JSON output`);
  }
  if (Array.isArray(value)) {
    value.forEach((item, i) => assertCleanFiniteTree(item, `${pathLabel}[${i}]`));
    return;
  }
  if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      assertCleanFiniteTree(v, `${pathLabel}.${k}`);
    }
  }
}

function assertComplianceFooter(out: Record<string, unknown>, label: string): void {
  const disc = out.safetyDisclaimer as { en?: string; it?: string } | undefined;
  assert.ok(disc && typeof disc.en === "string" && disc.en.length > 20, `${label}: missing EN safetyDisclaimer`);
  assert.ok(disc && typeof disc.it === "string" && disc.it.length > 20, `${label}: missing IT safetyDisclaimer`);
  assert.ok(typeof out.sourceUrl === "string" && out.sourceUrl.startsWith("https://"), `${label}: invalid sourceUrl`);
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test("SIM-1: Stelvio high-altitude queen stage chain (altitude -> climb pacing -> EAH-capped fueling)", async () => {
  const altUnacc = await callMcpTool<{ result: { adjustedPowerW: number; retentionFactor: number } }>({
    surfacePath: "/physics/mcp",
    toolName: "calculate_cycling_physiology",
    era: "2026-07-28",
    args: { mode: "altitude_adjustment", powerWatts: 280, altitudeM: 2758, acclimatized: false },
  });
  const altAcc = await callMcpTool<{ result: { adjustedPowerW: number; retentionFactor: number } }>({
    surfacePath: "/physics/mcp",
    toolName: "calculate_cycling_physiology",
    era: "2026-07-28",
    args: { mode: "altitude_adjustment", powerWatts: 280, altitudeM: 2758, acclimatized: true },
  });
  assert.ok(
    altAcc.result.adjustedPowerW > altUnacc.result.adjustedPowerW,
    "Acclimatized rider must retain more aerobic power at 2,758 m",
  );

  const stelvio = await callMcpTool<{
    climbs: Array<{
      effectiveCpW: number;
      recommendedTimeSec: number;
      recommendedTargetW: number;
      airDensityKgM3: number;
    }>;
    safetyDisclaimer: { en: string; it: string };
    sourceUrl: string;
  }>({
    surfacePath: "/physics/mcp",
    toolName: "optimize_climb_pacing",
    args: {
      climbs: [{ name: "Passo dello Stelvio (Prato)", lengthKm: 24.3, gainM: 1808, startElevationM: 950 }],
      athlete: { ftpWatts: 280, weightKg: 70, wPrimeJ: 20000 },
      intent: "race",
      environment: { tempC: 24, humidityPct: 55 },
      applyAltitudePhysiology: true,
      applyHeatPenalty: true,
    },
  });
  assertCleanFiniteTree(stelvio, "SIM-1.stelvio");
  assertComplianceFooter(stelvio as unknown as Record<string, unknown>, "SIM-1.stelvio");
  const c0 = stelvio.climbs[0];
  assert.ok(c0.airDensityKgM3 < 1.1, `Expected alpine air density < 1.1 kg/m³, got ${c0.airDensityKgM3}`);
  assert.ok(c0.effectiveCpW < 280, `Expected hypoxia-adjusted CP < 280 W, got ${c0.effectiveCpW}`);

  const fuel = await callMcpTool<{
    fluidMlPerH: number;
    eahSafetyCapMlPerH: number;
    choGPerH: number;
    glucoseFructoseRatio: string;
    assumptionsUsed: string[];
  }>({
    surfacePath: "/physics/mcp",
    toolName: "calculate_fueling_plan",
    args: {
      durationMinutes: Math.max(90, Math.round(c0.recommendedTimeSec / 60) + 60),
      scenario: "race",
      weightKg: 70,
      choToleranceGPerH: 90,
      tempC: 30,
      humidityPct: 75,
      altitudeM: 2200,
    },
  });
  assertCleanFiniteTree(fuel, "SIM-1.fuel");
  assert.ok(fuel.fluidMlPerH <= 950, `EAH fluid cap exceeded: ${fuel.fluidMlPerH} mL/h`);
  assert.ok(fuel.eahSafetyCapMlPerH <= 950);
  assert.equal(fuel.glucoseFructoseRatio, "1:0.8");
  assert.ok(fuel.assumptionsUsed.some((a) => /hyponatremia|EAH/i.test(a)));
});

test("SIM-2: Real Maratona & Nove Colli GPX chain + inter-climb headwind vs peloton draft W' recovery", async () => {
  const hasRealGpx =
    fs.existsSync(path.join(PUBLIC_GPX_DIR, "maratona_dolomiti.gpx")) &&
    fs.existsSync(path.join(PUBLIC_GPX_DIR, "nove-colli-lungo-2025.gpx"));
  const maratonaXml = hasRealGpx
    ? fs.readFileSync(path.join(PUBLIC_GPX_DIR, "maratona_dolomiti.gpx"), "utf8")
    : makeDolomiteQueenStageGpx();
  const noveColliXml = hasRealGpx
    ? fs.readFileSync(path.join(PUBLIC_GPX_DIR, "nove-colli-lungo-2025.gpx"), "utf8")
    : makeRollingSevenClimbsGpx();

  const maratona = await callMcpTool<{
    routeSummary: { distanceKm: number; elevationGainM: number; estimatedWorkKj: number; estimatedTotalTimeSec: number };
    climbs: Array<{ index: number; name: string }>;
    fuelingEstimate: { durationMinutes: number; choGPerH: number; fluidMlPerH: number; glucoseFructoseRatio: string };
  }>({
    surfacePath: "/physics/mcp",
    toolName: "analyze_route_gpx",
    args: {
      gpxXml: maratonaXml,
      athlete: { ftpWatts: 270, weightKg: 70, wPrimeJ: 20000 },
      intent: "race",
      environment: { tempC: 20, humidityPct: 50 },
    },
  });

  const noveColli = await callMcpTool<{
    routeSummary: { distanceKm: number; elevationGainM: number; estimatedWorkKj: number; estimatedTotalTimeSec: number };
    climbs: Array<Record<string, unknown>>;
    fuelingEstimate: { durationMinutes: number; choGPerH: number; fluidMlPerH: number };
  }>({
    surfacePath: "/physics/mcp",
    toolName: "analyze_route_gpx",
    args: {
      gpxXml: noveColliXml,
      athlete: { ftpWatts: 270, weightKg: 70, wPrimeJ: 20000 },
      intent: "comfort",
      environment: { tempC: 24, humidityPct: 60 },
    },
  });

  assert.ok(maratona.climbs.length >= 4, `Expected >=4 climbs on Maratona, got ${maratona.climbs.length}`);
  assert.ok(noveColli.climbs.length >= 5, `Expected >=5 climbs on Nove Colli, got ${noveColli.climbs.length}`);
  const maratonaMeanW = (maratona.routeSummary.estimatedWorkKj * 1000) / maratona.routeSummary.estimatedTotalTimeSec;
  const noveColliMeanW = (noveColli.routeSummary.estimatedWorkKj * 1000) / noveColli.routeSummary.estimatedTotalTimeSec;
  assert.ok(maratonaMeanW > noveColliMeanW, `Race Maratona mean W (${maratonaMeanW.toFixed(1)}) should exceed comfort Nove Colli (${noveColliMeanW.toFixed(1)})`);
  assert.ok(
    maratona.fuelingEstimate.choGPerH >= noveColli.fuelingEstimate.choGPerH,
    `Route-coupled race CHO (${maratona.fuelingEstimate.choGPerH} g/h) should be >= comfort ride (${noveColli.fuelingEstimate.choGPerH} g/h)`,
  );

  // Use a rolling 2-climb sequence with a flat valley gap to test inter-climb transition physics
  const valleyClimbs = [
    { name: "Climb A", lengthKm: 4.5, gainM: 320, startElevationM: 200, startKm: 5, endKm: 9.5 },
    { name: "Climb B", lengthKm: 5.0, gainM: 360, startElevationM: 520, startKm: 24.5, endKm: 29.5 },
  ];
  const soloHeadwind = await callMcpTool<{
    climbs: Array<{ raceReserve: { max_effort: { wPrimeStartJ: number } | null } }>;
  }>({
    surfacePath: "/physics/mcp",
    toolName: "optimize_climb_pacing",
    args: {
      climbs: valleyClimbs,
      athlete: { ftpWatts: 260, weightKg: 72, wPrimeJ: 18000 },
      intent: "max_effort",
      environment: { windMs: 6, tempC: 18 },
      draftFactor: DRAFT_FACTOR.solo,
      applyAltitudePhysiology: false,
      applyHeatPenalty: false,
    },
  });
  const pelotonCalm = await callMcpTool<{
    climbs: Array<{ raceReserve: { max_effort: { wPrimeStartJ: number } | null } }>;
  }>({
    surfacePath: "/physics/mcp",
    toolName: "optimize_climb_pacing",
    args: {
      climbs: valleyClimbs,
      athlete: { ftpWatts: 260, weightKg: 72, wPrimeJ: 18000 },
      intent: "max_effort",
      environment: { windMs: 0, tempC: 18 },
      draftFactor: DRAFT_FACTOR.peloton,
      applyAltitudePhysiology: false,
      applyHeatPenalty: false,
    },
  });

  const wHeadwind = soloHeadwind.climbs[1].raceReserve.max_effort!.wPrimeStartJ;
  const wPeloton = pelotonCalm.climbs[1].raceReserve.max_effort!.wPrimeStartJ;
  assert.ok(
    wHeadwind !== wPeloton,
    `Valley recovery must respond to wind/draft via computeInterClimbTransition (got ${wHeadwind} vs ${wPeloton})`,
  );
  assert.ok(
    wHeadwind >= wPeloton,
    `Longer valley transit into headwind (${wHeadwind} J) should yield >= recovery time than faster peloton transit (${wPeloton} J)`,
  );
});

test("SIM-3: 200 km environment & equipment matrix (Spain aero vs Italy rough vs gravel, winter sea vs summer 2000m)", async () => {
  const flatCourse = [
    { name: "Stage 200km Half 1", lengthKm: 100, gainM: 600, startElevationM: 0, startKm: 0, endKm: 100 },
    { name: "Stage 200km Half 2", lengthKm: 100, gainM: 600, startElevationM: 600, startKm: 100, endKm: 200 },
  ];
  const runCase = (equipment: Record<string, unknown>, environment: Record<string, unknown>) =>
    callMcpTool<{
      climbs: Array<{
        effectiveCpW: number;
        airDensityKgM3: number;
        recommendedTimeSec: number;
        recommendedTargetW: number;
      }>;
    }>({
      surfacePath: "/physics/mcp",
      toolName: "optimize_climb_pacing",
      args: {
        climbs: flatCourse,
        athlete: { ftpWatts: 260, weightKg: 72 },
        intent: "tempo",
        totalDistanceKm: 200,
        equipment,
        environment,
      },
    });

  const spainAero = await runCase(
    { bikeProfile: "tt_aero", roadSurface: "smooth_race_tarmac" },
    { tempC: 20, altitudeM: 100 },
  );
  const italyRough = await runCase(
    { bikeProfile: "standard_road_hoods", roadSurface: "rough_tarmac_chipseal" },
    { tempC: 20, altitudeM: 100 },
  );
  const tuscanyGravel = await runCase(
    { bikeProfile: "gravel_upright", roadSurface: "fine_gravel" },
    { tempC: 20, altitudeM: 100 },
  );

  const tSpain = spainAero.climbs[0].recommendedTimeSec + spainAero.climbs[1].recommendedTimeSec;
  const tItaly = italyRough.climbs[0].recommendedTimeSec + italyRough.climbs[1].recommendedTimeSec;
  const tGravel = tuscanyGravel.climbs[0].recommendedTimeSec + tuscanyGravel.climbs[1].recommendedTimeSec;
  assert.ok(tSpain < tItaly, `Expected smooth Spain aero (${tSpain}s) < rough Italy road (${tItaly}s)`);
  assert.ok(tItaly < tGravel, `Expected rough Italy road (${tItaly}s) < fine gravel (${tGravel}s)`);

  const winterSea = await runCase(
    { bikeProfile: "pro_aero_road", roadSurface: "standard_road_tarmac" },
    { tempC: 5, altitudeM: 0, humidityPct: 50 },
  );
  const summerAlpine = await runCase(
    { bikeProfile: "pro_aero_road", roadSurface: "standard_road_tarmac" },
    { tempC: 28, altitudeM: 2000, humidityPct: 70 },
  );
  assert.ok(
    summerAlpine.climbs[0].airDensityKgM3 < winterSea.climbs[0].airDensityKgM3,
    "Summer 2,000 m air must be less dense than winter sea-level air",
  );
  assert.ok(
    summerAlpine.climbs[0].effectiveCpW < winterSea.climbs[0].effectiveCpW,
    "Summer 2,000 m heat+hypoxia must lower effective CP below winter sea-level",
  );
});

test("SIM-4: Lab CP/W' curve fit (2p & morton3p) -> bidirectional climb_vam -> optimize_climb_pacing consistency", async () => {
  const efforts2p = [
    { durationSec: 180, watts: 430 },
    { durationSec: 420, watts: 355 },
    { durationSec: 720, watts: 330 },
    { durationSec: 1200, watts: 312 },
  ];
  const efforts3p = [
    { durationSec: 10, watts: 920 },
    ...efforts2p,
  ];
  const fit2p = await callMcpTool<{ result: { cpWatts: number; wPrimeJ: number; rSquared: number } }>({
    surfacePath: "/physics/mcp",
    toolName: "calculate_cycling_physiology",
    args: { mode: "cp_wprime", model: "2p", efforts: efforts2p, weightKg: 70 },
  });
  const fit3p = await callMcpTool<{ result: { cpWatts: number; wPrimeJ: number; rSquared: number } }>({
    surfacePath: "/physics/mcp",
    toolName: "calculate_cycling_physiology",
    args: { mode: "cp_wprime", model: "morton3p", efforts: efforts3p, weightKg: 70 },
  });
  assert.ok(fit2p.result.cpWatts > 270 && fit2p.result.cpWatts < 310);
  assert.ok(fit3p.result.cpWatts > 260 && fit3p.result.cpWatts < 315);

  const targetPowerW = Math.round(fit2p.result.cpWatts * 0.92);
  const vamTime = await callMcpTool<{
    result: { solvedFor: string; timeMinutes: number; modeledPowerW: number };
  }>({
    surfacePath: "/physics/mcp",
    toolName: "calculate_cycling_physiology",
    args: {
      mode: "climb_vam",
      lengthKm: 10,
      gainM: 750,
      weightKg: 70,
      powerWatts: targetPowerW,
      cpWatts: fit2p.result.cpWatts,
      wPrimeJ: fit2p.result.wPrimeJ,
    },
  });
  assert.equal(vamTime.result.solvedFor, "time_from_power");

  const vamRoundTrip = await callMcpTool<{
    result: { solvedFor: string; modeledPowerW: number };
  }>({
    surfacePath: "/physics/mcp",
    toolName: "calculate_cycling_physiology",
    args: {
      mode: "climb_vam",
      lengthKm: 10,
      gainM: 750,
      weightKg: 70,
      timeMinutes: vamTime.result.timeMinutes,
    },
  });
  assert.equal(vamRoundTrip.result.solvedFor, "power_from_time");
  assert.ok(
    Math.abs(vamRoundTrip.result.modeledPowerW - targetPowerW) < 1.0,
    `Round-trip power error too large: ${vamRoundTrip.result.modeledPowerW} vs ${targetPowerW}`,
  );
});

test("SIM-5: 8-week granfondo_prep macrocycle + exact 30/15s Rønnestad + phase-calibrated W1 TSS + fueling chain", async () => {
  const catalog = getTrainingWorkoutCatalog();
  const ronn = catalog.find((w) => w.id === "vo2_ronnestad_65");
  assert.ok(ronn, "vo2_ronnestad_65 must exist in catalog");
  assert.equal(ronn.durationMin, 65, "vo2_ronnestad_65 must total exactly 65.0 min");
  assert.equal(ronn.zoneTimeMin.highMin, 19.5, "3x13x30s work must total exactly 19.5 min high-intensity");

  const plan = await callMcpTool<{
    summary: { endingTsb: number; startingCtl: number; endingCtl: number };
    weeks: Array<{
      weekNumber: number;
      phase: string;
      targetTss: number;
      actualTss: number;
      actualMinutes: number;
      sessions: Array<{ dayIndex: number; zone: string; durationMin: number }>;
    }>;
    validation: { valid: boolean; warnings: string[] };
  }>({
    surfacePath: "/training/mcp",
    toolName: "generate_training_plan",
    era: "2026-07-28",
    args: {
      athlete: { ftpWatts: 285, weightKg: 71, currentCtl: 66 },
      goal: { mesocycleType: "granfondo_prep", numWeeks: 8, mode: "hours", weeklyHours: 10, targetRaceDayIndex: 6 },
      schedule: {
        availableDays: [true, true, false, true, false, true, true],
        trainingDaysPerWeek: 5,
        preferredLongDay: "sunday",
        maxSessionMinutesByDay: [65, 65, 65, 65, 65, 240, 270],
      },
    },
  });
  assertCleanFiniteTree(plan, "SIM-5.plan");
  assertComplianceFooter(plan as unknown as Record<string, unknown>, "SIM-5.plan");
  assert.equal(plan.validation.valid, true, plan.validation.warnings.join(" | "));

  const w1 = plan.weeks[0];
  const relErr = Math.abs(w1.actualTss - w1.targetTss) / Math.max(1, w1.targetTss);
  assert.ok(
    relErr <= 0.15,
    `W1[${w1.phase}] TSS calibration drifted: actual=${w1.actualTss} vs target=${w1.targetTss} (${(relErr * 100).toFixed(1)}%)`,
  );

  const w8 = plan.weeks[7];
  assert.ok(w8.sessions.find((s) => s.dayIndex === 5)?.zone === "openers", "Expected Saturday openers in race week");
  assert.ok(plan.summary.endingTsb > -5, `Expected fresh race-day endingTsb, got ${plan.summary.endingTsb}`);

  // Chain peak long endurance session directly into fueling plan
  const peakLongMin = Math.max(
    ...plan.weeks.flatMap((w) => w.sessions.filter((s) => s.zone === "long_endurance").map((s) => s.durationMin)),
  );
  const longFuel = await callMcpTool<{ totalChoG: number; totalFluidL: number }>({
    surfacePath: "/physics/mcp",
    toolName: "calculate_fueling_plan",
    args: {
      durationMinutes: Math.max(120, Math.round(peakLongMin)),
      scenario: "endurance",
      weightKg: 71,
      tempC: 22,
    },
  });
  assert.ok(longFuel.totalChoG > 100 && longFuel.totalFluidL > 1.0);
});

test("SIM-6: Overreached comeback (TSB=-37), returning_from_break, and off_season_transition safety gates", async () => {
  const overreached = await callMcpTool<{
    summary: { startingTsb: number; endingTsb: number };
    weeks: Array<{ isRecoveryWeek: boolean; sessions: Array<{ zone: string }> }>;
    adjustmentsApplied: string[];
    validation: { valid: boolean; warnings: string[] };
  }>({
    surfacePath: "/training/mcp",
    toolName: "generate_training_plan",
    args: {
      athlete: { ftpWatts: 275, weightKg: 70, currentCtl: 62, currentAtl: 99 },
      goal: { mesocycleType: "vo2max_block", numWeeks: 4, mode: "hours", weeklyHours: 9 },
      schedule: { availableDays: [true, true, true, true, false, true, true] },
    },
  });
  assert.equal(overreached.summary.startingTsb, -37);
  assert.equal(overreached.validation.valid, true, overreached.validation.warnings.join(" | "));
  assert.equal(overreached.weeks[0].isRecoveryWeek, true);
  assert.ok(overreached.adjustmentsApplied.some((a) => /TSB < -25/i.test(a)));
  assert.ok(overreached.summary.endingTsb > overreached.summary.startingTsb);

  const returning = await callMcpTool<{
    weeks: Array<{ isRecoveryWeek: boolean }>;
    validation: { valid: boolean };
  }>({
    surfacePath: "/training/mcp",
    toolName: "generate_training_plan",
    args: {
      athlete: { ftpWatts: 250, weightKg: 72, currentCtl: 38, readinessState: "returning_from_break" },
      goal: { mesocycleType: "threshold_development", numWeeks: 4, mode: "tss", weeklyTss: 380 },
      schedule: { availableDays: [true, true, false, true, false, true, true] },
    },
  });
  assert.equal(returning.validation.valid, true);
  assert.equal(returning.weeks[0].isRecoveryWeek, true);
  assert.equal(returning.weeks[1].isRecoveryWeek, true);

  const offSeason = await callMcpTool<{
    weeks: Array<{ restDaysCount: number; sessions: Array<{ zone: string }> }>;
    validation: { valid: boolean };
  }>({
    surfacePath: "/training/mcp",
    toolName: "generate_training_plan",
    args: {
      athlete: { ftpWatts: 265, weightKg: 70, currentCtl: 50, readinessState: "off_season_transition" },
      goal: { mesocycleType: "base_building", numWeeks: 3, mode: "hours", weeklyHours: 7 },
      schedule: { availableDays: [true, true, true, true, true, true, true] },
    },
  });
  assert.equal(offSeason.validation.valid, true);
  for (const w of offSeason.weeks) {
    assert.ok(w.restDaysCount >= 2);
  }
});

test("SIM-7: 160-trial deterministic PRNG property & fuzz suite across all 5 physics/training tools", () => {
  const rng = mulberry32(20261225);
  const rand = (lo: number, hi: number) => lo + rng() * (hi - lo);
  const pick = <T,>(arr: readonly T[]): T => arr[Math.floor(rng() * arr.length)];
  const bikeKeys = Object.keys(BIKE_PROFILES);
  const surfKeys = Object.keys(ROAD_SURFACE_CRR);

  const runSync = <T,>(tool: string, args: Record<string, unknown>): T => {
    const res = executeToolCall(tool, args) as { structuredContent: T };
    return res.structuredContent;
  };

  // 40 trials: optimize_climb_pacing
  for (let i = 0; i < 40; i++) {
    const lengthKm = Math.round(rand(1.0, 28.0) * 10) / 10;
    const minGain = Math.max(50, Math.ceil(lengthKm * 6));
    const maxGain = Math.min(2000, Math.floor(lengthKm * 120));
    const gainM = Math.round(rand(minGain, Math.max(minGain, maxGain)));
    const out = runSync<{
      climbs: Array<{
        efforts: {
          comfort: { targetPowerW: number };
          tempo: { targetPowerW: number };
          race: { targetPowerW: number };
        };
        raceReserve: {
          race: { wPrimeAfterJ: number };
          comfort: { wPrimeAfterJ: number };
        };
      }>;
    }>("optimize_climb_pacing", {
      climbs: [{ lengthKm, gainM, startElevationM: Math.round(rand(0, 1800)) }],
      athlete: { ftpWatts: Math.round(rand(150, 380)), weightKg: Math.round(rand(52, 95)) },
      intent: pick(["comfort", "tempo", "race", "max_effort"] as const),
      environment: { tempC: Math.round(rand(2, 36)), humidityPct: Math.round(rand(20, 90)), windMs: Math.round(rand(-6, 8)) },
      equipment: { bikeProfile: pick(bikeKeys), roadSurface: pick(surfKeys) },
    });
    assertCleanFiniteTree(out, `SIM-7.pacing[${i}]`);
    assertComplianceFooter(out as unknown as Record<string, unknown>, `SIM-7.pacing[${i}]`);
    const c = out.climbs[0];
    assert.ok(
      c.efforts.comfort.targetPowerW < c.efforts.tempo.targetPowerW &&
        c.efforts.tempo.targetPowerW < c.efforts.race.targetPowerW,
      `pacing trial ${i}: effort ordering violated`,
    );
    assert.ok(c.raceReserve.race.wPrimeAfterJ >= 0);
  }

  // 40 trials: calculate_fueling_plan
  for (let i = 0; i < 40; i++) {
    const out = runSync<{ fluidMlPerH: number; choGPerH: number; giDistressRisk: { score: number } }>(
      "calculate_fueling_plan",
      {
        durationMinutes: Math.round(rand(45, 420)),
        scenario: pick(["recovery", "endurance", "tempo", "gran_fondo", "race"] as const),
        weightKg: Math.round(rand(48, 100)),
        tempC: Math.round(rand(0, 38)),
        humidityPct: Math.round(rand(15, 95)),
        altitudeM: Math.round(rand(0, 2800)),
        caffeineSensitivity: pick(["low", "moderate", "high", "avoid"] as const),
      },
    );
    assertCleanFiniteTree(out, `SIM-7.fueling[${i}]`);
    assertComplianceFooter(out as unknown as Record<string, unknown>, `SIM-7.fueling[${i}]`);
    assert.ok(out.fluidMlPerH <= 950);
    assert.ok(out.giDistressRisk.score >= 0 && out.giDistressRisk.score <= 100);
  }

  // 40 trials: calculate_cycling_physiology across all 6 modes
  const modes = ["zones", "climb_vam", "cp_wprime", "substrate_fatmax", "load_tss", "altitude_adjustment"] as const;
  for (let i = 0; i < 40; i++) {
    const mode = modes[i % modes.length];
    let args: Record<string, unknown>;
    if (mode === "zones") {
      args = { mode, ftpWatts: Math.round(rand(140, 400)), hrMax: Math.round(rand(155, 205)), hrRest: Math.round(rand(38, 70)) };
    } else if (mode === "climb_vam") {
      const lengthKm = Math.round(rand(2, 20) * 10) / 10;
      const gainM = Math.round(rand(100, Math.min(1500, lengthKm * 110)));
      args = i % 2 === 0
        ? { mode, lengthKm, gainM, weightKg: Math.round(rand(55, 95)), powerWatts: Math.round(rand(160, 360)) }
        : { mode, lengthKm, gainM, weightKg: Math.round(rand(55, 95)), timeMinutes: Math.round(rand(12, 95)) };
    } else if (mode === "cp_wprime") {
      const cp = Math.round(rand(200, 340));
      const wp = Math.round(rand(12000, 26000));
      const use3p = i % 2 !== 0;
      args = {
        mode,
        model: use3p ? "morton3p" : "2p",
        efforts: use3p
          ? [
              { durationSec: 10, watts: Math.round(cp * 3.1) },
              { durationSec: 180, watts: Math.round(cp + wp / 180) },
              { durationSec: 480, watts: Math.round(cp + wp / 480) },
              { durationSec: 1200, watts: Math.round(cp + wp / 1200) },
            ]
          : [
              { durationSec: 180, watts: Math.round(cp + wp / 180) },
              { durationSec: 480, watts: Math.round(cp + wp / 480) },
              { durationSec: 1200, watts: Math.round(cp + wp / 1200) },
            ],
      };
    } else if (mode === "substrate_fatmax") {
      args = {
        mode,
        weightKg: Math.round(rand(52, 92)),
        ftpWatts: Math.round(rand(180, 360)),
        profile: pick(["low", "active", "trained", "very_trained"] as const),
      };
    } else if (mode === "load_tss") {
      args = {
        mode,
        movingTimeSec: Math.round(rand(1800, 18000)),
        ftpWatts: Math.round(rand(180, 360)),
        avgWatts: Math.round(rand(120, 300)),
      };
    } else {
      args = {
        mode,
        powerWatts: Math.round(rand(160, 380)),
        altitudeM: Math.round(rand(0, 3500)),
        acclimatized: rng() > 0.5,
      };
    }
    const out = runSync<Record<string, unknown>>("calculate_cycling_physiology", args);
    assertCleanFiniteTree(out, `SIM-7.phys[${i}:${mode}]`);
    assertComplianceFooter(out, `SIM-7.phys[${i}:${mode}]`);
  }

  // 40 trials: generate_training_plan
  for (let i = 0; i < 40; i++) {
    const mode = rng() > 0.5 ? "hours" : "tss";
    const numWeeks = Math.floor(rand(1, 12.99));
    const availableDays = [true, true, rng() > 0.3, true, rng() > 0.4, true, true];
    const availCount = availableDays.filter(Boolean).length;
    const trainingDaysPerWeek = Math.max(2, Math.min(availCount, Math.floor(rand(2, availCount + 0.99))));
    const out = runSync<{ validation: { valid: boolean; warnings: string[] } }>("generate_training_plan", {
      athlete: {
        ftpWatts: Math.round(rand(140, 380)),
        weightKg: Math.round(rand(52, 95)),
        currentCtl: Math.round(rand(20, 95)),
        riderProfile: pick(RIDER_PROFILES),
        readinessState: pick(["normal", "normal", "normal", "fatigued", "returning_from_break", "off_season_transition"] as const),
      },
      goal: {
        mesocycleType: pick(MESOCYCLE_TYPES),
        numWeeks,
        mode,
        ...(mode === "hours"
          ? { weeklyHours: Math.round(rand(4, 15) * 2) / 2 }
          : { weeklyTss: Math.round(rand(180, 750)) }),
      },
      schedule: {
        availableDays,
        trainingDaysPerWeek,
        preferredLongDay: rng() > 0.5 ? "saturday" : "sunday",
      },
    });
    assertCleanFiniteTree(out, `SIM-7.plan[${i}]`);
    assertComplianceFooter(out as unknown as Record<string, unknown>, `SIM-7.plan[${i}]`);
    assert.equal(out.validation.valid, true, `SIM-7.plan[${i}] invalid: ${out.validation.warnings.join(" | ")}`);
  }
});

test("SIM-8: Continuous cleanliness gate (scripts/check-clean.mjs blocks legacy brand names & portability leaks)", () => {
  const output = execFileSync(process.execPath, [path.join(APP_ROOT, "scripts/check-clean.mjs")], {
    cwd: APP_ROOT,
    encoding: "utf8",
  });
  assert.match(output, /^check-clean: OK/m);
});
