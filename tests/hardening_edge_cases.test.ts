import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { handleRequest } from "../src/index.ts";
import { executeToolCall, InvalidParamsError, TOOL_DEFINITIONS } from "../src/tools.ts";
import {
  computeAllometricCdaScale,
  optimizeClimbPacing,
  resolvePhysics,
  solveVelocityFromPower,
  WPrimeBalance,
} from "../src/physics.ts";
import { calculateCyclingPhysiology } from "../src/physiology.ts";
import { calculateFuelingPlan } from "../src/fueling.ts";
import { analyzeRouteGpx, parseGpxSafe, PayloadTooLargeError } from "../src/gpxParser.ts";
import { generateTrainingPlan, getTrainingWorkoutCatalog } from "../src/trainingPlan.ts";
import { clipDiagnosticSample, EphemeralRateLimiter, hashClientIp } from "../src/security.ts";
import {
  MAX_GPX_BYTES,
  MAX_REQUEST_BYTES,
  MCP_PROTOCOL_LEGACY,
  MCP_PROTOCOL_MODERN,
} from "../src/types.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(__dirname, "..");
const BASE = "https://mcp.vivaldi-cycling.app";

const MODERN_META = {
  "io.modelcontextprotocol/protocolVersion": MCP_PROTOCOL_MODERN,
  "io.modelcontextprotocol/clientCapabilities": {},
};

function readSchema(toolName: string): Record<string, unknown> {
  return JSON.parse(
    fs.readFileSync(path.join(APP_ROOT, "schemas", `${toolName}.output.schema.json`), "utf8"),
  ) as Record<string, unknown>;
}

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
    if (matches !== 1) errors.push(`${loc}: expected 1 oneOf match, got ${matches}`);
    return errors;
  }
  if (Array.isArray(schema.anyOf)) {
    const ok = (schema.anyOf as Array<Record<string, unknown>>).some(
      (branch) => validateSchema(value, branch, loc, []).length === 0,
    );
    if (!ok) errors.push(`${loc}: failed anyOf`);
    return errors;
  }
  if ("const" in schema && value !== schema.const) {
    errors.push(`${loc}: expected const ${JSON.stringify(schema.const)}, got ${JSON.stringify(value)}`);
  }
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    errors.push(`${loc}: ${JSON.stringify(value)} not in enum`);
  }
  if (schema.type !== undefined) {
    const allowed = Array.isArray(schema.type) ? (schema.type as string[]) : [schema.type as string];
    const actual =
      value === null
        ? "null"
        : Array.isArray(value)
          ? "array"
          : typeof value === "number"
            ? Number.isInteger(value)
              ? "integer"
              : "number"
            : typeof value;
    if (!(allowed.includes(actual) || (actual === "integer" && allowed.includes("number")))) {
      errors.push(`${loc}: expected ${JSON.stringify(allowed)}, got ${actual}`);
      return errors;
    }
  }
  if (typeof value === "string") {
    if (typeof schema.minLength === "number" && value.length < schema.minLength) {
      errors.push(`${loc}: length ${value.length} < ${schema.minLength}`);
    }
    if (typeof schema.maxLength === "number" && value.length > schema.maxLength) {
      errors.push(`${loc}: length ${value.length} > ${schema.maxLength}`);
    }
    if (typeof schema.pattern === "string" && !new RegExp(schema.pattern).test(value)) {
      errors.push(`${loc}: failed pattern ${schema.pattern}`);
    }
    if (schema.format === "uri") {
      try {
        new URL(value);
      } catch {
        errors.push(`${loc}: invalid uri ${value}`);
      }
    }
  }
  if (typeof value === "number") {
    if (typeof schema.minimum === "number" && value < schema.minimum) {
      errors.push(`${loc}: ${value} < ${schema.minimum}`);
    }
    if (typeof schema.maximum === "number" && value > schema.maximum) {
      errors.push(`${loc}: ${value} > ${schema.maximum}`);
    }
  }
  if (Array.isArray(value)) {
    if (typeof schema.minItems === "number" && value.length < schema.minItems) {
      errors.push(`${loc}: array len ${value.length} < ${schema.minItems}`);
    }
    if (typeof schema.maxItems === "number" && value.length > schema.maxItems) {
      errors.push(`${loc}: array len ${value.length} > ${schema.maxItems}`);
    }
    if (schema.items && typeof schema.items === "object") {
      value.forEach((item, i) =>
        validateSchema(item, schema.items as Record<string, unknown>, `${loc}[${i}]`, errors),
      );
    }
  } else if (value !== null && typeof value === "object") {
    const rec = value as Record<string, unknown>;
    for (const req of (schema.required ?? []) as string[]) {
      if (!Object.hasOwn(rec, req)) errors.push(`${loc}: missing required '${req}'`);
    }
    const props = (schema.properties ?? {}) as Record<string, Record<string, unknown>>;
    for (const [k, v] of Object.entries(rec)) {
      if (Object.hasOwn(props, k)) validateSchema(v, props[k], `${loc}.${k}`, errors);
      else if (schema.additionalProperties === false) errors.push(`${loc}: unexpected key '${k}'`);
    }
  }
  return errors;
}

function makePost(url: string, body: unknown, headers: Record<string, string> = {}): Request {
  return new Request(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

// ============================================================================
// DOMAIN REGRESSIONS: P0-1..4, P1-7..13, P1-17, P2-5, P2-6, P2-8
// ============================================================================

test("P0-1 / P1-7 / P2-8: multi-climb sensitivityHints sign sanity, totalDistanceKm route estimate, and avgGradientPct caveat", () => {
  const out = optimizeClimbPacing({
    climbs: [
      { name: "False Flat", lengthKm: 20, gainM: 100, startElevationM: 0, startKm: 0, endKm: 20 },
      { name: "Steep Pass", lengthKm: 10, gainM: 1200, startElevationM: 100, startKm: 40, endKm: 50 },
    ],
    athlete: { ftpWatts: 260, weightKg: 70 },
    intent: "max_effort",
    totalDistanceKm: 110,
  });

  // P0-1: no "+-" typo and rougher chipseal must never make rider faster
  for (const h of out.sensitivityHints) {
    assert.equal(h.message.includes("+-"), false, `Malformed sign in hint: ${h.message}`);
  }
  const roadHint = out.sensitivityHints.find((h) => h.parameter === "roadSurface");
  assert.ok(roadHint, "Expected roadSurface sensitivity hint");
  assert.ok(roadHint.timeDeltaSec > 0, `Rough tarmac must increase climb time, got ${roadHint.timeDeltaSec}s`);

  // P1-7: climb-only totalTimeSec preserved while totalDistanceKm populates non-climb estimate
  assert.equal(out.totalTimeSec, out.totalClimbTimeSec);
  assert.equal(out.estimatedNonClimbDistanceKm, 80);
  assert.ok((out.estimatedNonClimbTimeSec ?? 0) > 0);
  assert.ok((out.estimatedTotalRouteTimeSec ?? 0) > out.totalTimeSec);
  assert.equal(
    out.estimatedTotalRouteTimeSec,
    out.totalClimbTimeSec + (out.estimatedNonClimbTimeSec ?? 0),
  );

  // P2-8: divergent explicit avgGradientPct emits caveat and is used consistently
  const div = optimizeClimbPacing({
    climbs: [{ name: "Mismatch", lengthKm: 10, gainM: 200, avgGradientPct: 12 }],
    athlete: { ftpWatts: 260, weightKg: 70 },
    intent: "race",
  });
  assert.equal(div.climbs[0].avgGradientPct, 12);
  assert.notEqual(div.climbs[0].category, "Cat 4", "Category must follow explicit 12% gradient");
  assert.ok(div.assumptionsUsed.some((a) => /diverges >20%/i.test(a)));
});

test("P1-8 / P1-9: descent velocity continuity at -2%, mixed descent/flat GPX gap, and WPrimeBalance NaN guard", () => {
  const vAt199 = solveVelocityFromPower({
    cdaM2: 0.32,
    crr: 0.0035,
    windMs: 0,
    powerW: 0,
    gradePct: -1.99,
    totalMassKg: 80,
    tempC: 18,
    altitudeM: 0,
    drivetrainEff: 0.97,
    humidityPct: 50,
  });
  const vAt201 = solveVelocityFromPower({
    cdaM2: 0.32,
    crr: 0.0035,
    windMs: 0,
    powerW: 0,
    gradePct: -2.01,
    totalMassKg: 80,
    tempC: 18,
    altitudeM: 0,
    drivetrainEff: 0.97,
    humidityPct: 50,
  });
  assert.ok(Math.abs(vAt201 - vAt199) < 0.5, `Unexpected descent step jump: ${vAt199} vs ${vAt201} m/s`);

  // Mixed 5 km descent (-8%) + 15 km flat gap must not throw or produce non-finite outputs
  const mixed = analyzeRouteGpx({
    elevationProfile: [
      { distanceKm: 0, elevationM: 400 },
      { distanceKm: 6, elevationM: 900 },
      { distanceKm: 11, elevationM: 500 },
      { distanceKm: 26, elevationM: 500 },
      { distanceKm: 32, elevationM: 980 },
    ],
    athlete: { ftpWatts: 260, weightKg: 70 },
    intent: "race",
  });
  assert.ok(mixed.climbs.length >= 2);
  assert.ok(Number.isFinite(mixed.routeSummary.estimatedTotalTimeSec));
  assert.ok(mixed.routeSummary.estimatedTotalTimeSec > 0);

  // P1-9: WPrimeBalance.update ignores NaN / Infinity / non-positive durations
  const wb = new WPrimeBalance(20_000);
  wb.update(350, 250, 10, true);
  const before = wb.getBalance();
  assert.equal(before, 19_000);
  wb.update(200, 250, Number.NaN, true);
  wb.update(200, 250, Number.POSITIVE_INFINITY, true);
  wb.update(200, 250, -5, true);
  wb.update(Number.NaN, 250, 10, true);
  wb.update(200, Number.NaN, 10, true);
  assert.equal(wb.getBalance(), before, "Invalid updates must not poison W' balance");
});

test("P0-2 / P1-12: climb_vam water decoupling + heat factor parity and physiology caveats across all modes", () => {
  const vamOmittedGear = calculateCyclingPhysiology({
    mode: "climb_vam",
    lengthKm: 10,
    gainM: 700,
    powerWatts: 250,
    weightKg: 70,
  });
  const vamExplicitGear = calculateCyclingPhysiology({
    mode: "climb_vam",
    lengthKm: 10,
    gainM: 700,
    powerWatts: 250,
    weightKg: 70,
    gearMassKg: 1.5,
  });
  const vamZeroWater = calculateCyclingPhysiology({
    mode: "climb_vam",
    lengthKm: 10,
    gainM: 700,
    powerWatts: 250,
    weightKg: 70,
    gearMassKg: 1.5,
    waterMassKg: 0,
  });
  assert.equal(vamOmittedGear.result.totalMassKg, vamExplicitGear.result.totalMassKg);
  assert.equal(vamOmittedGear.result.timeSeconds, vamExplicitGear.result.timeSeconds);
  assert.ok(Math.abs((vamExplicitGear.result.totalMassKg as number) - (vamZeroWater.result.totalMassKg as number) - 1.2) < 0.01);

  // Hot climb parity between climb_vam and optimize_climb_pacing
  const hotVam = calculateCyclingPhysiology({
    mode: "climb_vam",
    lengthKm: 10,
    gainM: 700,
    powerWatts: 220,
    weightKg: 70,
    ftpWatts: 260,
    tempC: 35,
    humidityPct: 80,
    startElevationM: 1500,
  });
  const hotPace = optimizeClimbPacing({
    climbs: [{ lengthKm: 10, gainM: 700, startElevationM: 1500 }],
    athlete: { ftpWatts: 260, weightKg: 70 },
    environment: { tempC: 35, humidityPct: 80 },
  });
  assert.ok((hotVam.result.heatFactor as number) < 1);
  const vamFeas = hotVam.result.feasibility as { effectiveAltitudeCpW: number };
  assert.ok(
    Math.abs(vamFeas.effectiveAltitudeCpW - hotPace.climbs[0].effectiveCpW) <= 1,
    `Hot effectiveCp mismatch: climb_vam=${vamFeas.effectiveAltitudeCpW} vs pacing=${hotPace.climbs[0].effectiveCpW}`,
  );
  const heatOff = calculateCyclingPhysiology({
    mode: "climb_vam",
    lengthKm: 10,
    gainM: 700,
    powerWatts: 220,
    weightKg: 70,
    ftpWatts: 260,
    tempC: 35,
    humidityPct: 80,
    startElevationM: 1500,
    applyHeatPenalty: false,
  });
  assert.equal(heatOff.result.heatFactor, 1);

  // Extreme climb_vam watts caveat
  const extremeVam = calculateCyclingPhysiology({
    mode: "climb_vam",
    lengthKm: 10,
    gainM: 800,
    timeMinutes: 1,
    weightKg: 70,
  });
  assert.ok(extremeVam.caveats.some((c) => /upper power bound|32000|2,?500|impossible|extreme/i.test(c)));

  // Contradictory zones HR inputs
  const badZones = calculateCyclingPhysiology({
    mode: "zones",
    ftpWatts: 260,
    hrMax: 150,
    hrRest: 160,
    lthr: 180,
  });
  assert.ok(badZones.caveats.length >= 2, `Expected contradictory HR caveats, got ${JSON.stringify(badZones.caveats)}`);

  // morton3p inverted efforts -> poor fit caveat
  const badCp = calculateCyclingPhysiology({
    mode: "cp_wprime",
    model: "morton3p",
    efforts: [
      { durationSec: 5, watts: 200 },
      { durationSec: 60, watts: 300 },
      { durationSec: 300, watts: 400 },
      { durationSec: 600, watts: 500 },
    ],
  });
  assert.ok((badCp.result.r2Power as number) < 0.7);
  assert.ok(badCp.caveats.some((c) => /r²|r2|fit|monotonic|inverted/i.test(c)));

  // Extreme VO2max caveat in substrate_fatmax
  const badSub = calculateCyclingPhysiology({
    mode: "substrate_fatmax",
    weightKg: 35,
    ftpWatts: 700,
    profile: "very_trained",
    sex: "male",
  });
  assert.ok(badSub.caveats.some((c) => /vo2|extreme|implausible|range/i.test(c)));

  // load_tss sampling mismatch, omitted sex, and lthr > maxHr caveats
  const badLoad = calculateCyclingPhysiology({
    mode: "load_tss",
    movingTimeSec: 3600,
    ftpWatts: 250,
    wattsSamples: Array(60).fill(220),
    avgHr: 160,
    maxHr: 185,
    lthr: 210,
  });
  assert.ok(badLoad.caveats.some((c) => /sample|1 hz|length/i.test(c)));
  assert.ok(badLoad.caveats.some((c) => /sex/i.test(c)));
  assert.ok(badLoad.caveats.some((c) => /lthr/i.test(c)));
});

test("P0-4 / P1-10 / P1-17 / P2-5: GPX comments/CDATA, missing leading ele, namespaces, entity hint, duplicate distance, mean elev & merged defaults", () => {
  // P0-4a: Ignore <trkpt> inside XML comments and CDATA
  const commentedGpx = `<?xml version="1.0"?><gpx version="1.1"><trk><trkseg>
    <!-- <trkpt lat="0" lon="0"><ele>100</ele></trkpt> -->
    <desc><![CDATA[<trkpt lat="10" lon="10"><ele>200</ele></trkpt>]]></desc>
    <trkpt lat="46.0" lon="11.0"><ele>1000</ele></trkpt>
    <trkpt lat="46.01" lon="11.0"><ele>1010</ele></trkpt>
  </trkseg></trk></gpx>`;
  const parsedCommented = parseGpxSafe(commentedGpx);
  assert.equal(parsedCommented.rawPoints, 2);
  assert.ok(parsedCommented.distanceKm < 2, `Comment/CDATA leaked into distance: ${parsedCommented.distanceKm}`);

  // P0-4b: Missing first <ele> backfilled from first valid <ele> (no 0 m cliff)
  const missingFirstEle = `<?xml version="1.0"?><gpx version="1.1"><trk><trkseg>
    <trkpt lat="46.0" lon="11.0"></trkpt>
    <trkpt lat="46.005" lon="11.0"><ele>1600</ele></trkpt>
    <trkpt lat="46.01" lon="11.0"><ele>1610</ele></trkpt>
  </trkseg></trk></gpx>`;
  const parsedEle = parseGpxSafe(missingFirstEle);
  assert.equal(parsedEle.minElevationM, 1600);
  assert.ok(parsedEle.elevationGainM < 25, `Expected no fake cliff gain, got ${parsedEle.elevationGainM}`);

  // P1-17a: Namespaced GPX tags
  const nsGpx = `<?xml version="1.0"?><gpx:gpx version="1.1"><gpx:trk><gpx:trkseg>
    <gpx:trkpt lat="46.0" lon="11.0"><gpx:ele>500</gpx:ele></gpx:trkpt>
    <gpx:trkpt lat="46.01" lon="11.0"><gpx:ele>550</gpx:ele></gpx:trkpt>
  </gpx:trkseg></gpx:trk></gpx:gpx>`;
  assert.equal(parseGpxSafe(nsGpx).rawPoints, 2);

  // P1-17b: Custom entity rejection includes helpful hint
  const badEntityGpx = `<gpx><trk><name>R&D;</name><trkseg><trkpt lat="46" lon="11"><ele>100</ele></trkpt><trkpt lat="46.01" lon="11"><ele>120</ele></trkpt></trkseg></trk></gpx>`;
  assert.throws(
    () => parseGpxSafe(badEntityGpx),
    (err: unknown) => err instanceof Error && /entit|&amp;/i.test(err.message),
  );

  // P1-17c: Malformed lat/lon handled safely
  const badCoordGpx = `<gpx><trk><trkseg>
    <trkpt lat="abc" lon="11"><ele>100</ele></trkpt>
    <trkpt lat="46.0" lon="11.0"><ele>100</ele></trkpt>
    <trkpt lat="46.01" lon="11.0"><ele>150</ele></trkpt>
  </trkseg></trk></gpx>`;
  const parsedBadCoord = parseGpxSafe(badCoordGpx);
  assert.equal(parsedBadCoord.rawPoints, 2);

  // P2-5: Near-antipodal Haversine must stay finite
  const antiGpx = `<gpx><trk><trkseg>
    <trkpt lat="0.0" lon="0.0"><ele>100</ele></trkpt>
    <trkpt lat="0.0000001" lon="180.0"><ele>100</ele></trkpt>
  </trkseg></trk></gpx>`;
  assert.ok(Number.isFinite(parseGpxSafe(antiGpx).distanceKm));

  // P1-17d: Duplicate distanceKm rejected cleanly in elevationProfile
  assert.throws(
    () =>
      analyzeRouteGpx({
        elevationProfile: [
          { distanceKm: 0, elevationM: 100 },
          { distanceKm: 5, elevationM: 200 },
          { distanceKm: 5, elevationM: 400 },
        ],
        athlete: { ftpWatts: 260, weightKg: 70 },
      }),
    /strictly increasing|duplicate/i,
  );

  // P1-10: analyzeRouteGpx merges defaults, forwards altitude/heat toggles, uses mean elevation, zero ADR IDs
  const spikeOut = analyzeRouteGpx({
    elevationProfile: [
      { distanceKm: 0, elevationM: 100 },
      { distanceKm: 60, elevationM: 100 },
      { distanceKm: 70, elevationM: 2500 },
      { distanceKm: 80, elevationM: 100 },
      { distanceKm: 140, elevationM: 100 },
    ],
    athlete: { ftpWatts: 260, weightKg: 70 },
    applyAltitudePhysiology: false,
    applyHeatPenalty: false,
  });
  assert.ok(spikeOut.defaultsApplied.some((d) => /bikeProfile|roadSurface|tempC/i.test(d)));
  assert.ok(spikeOut.defaultsApplied.some((d) => /cho|sweat|sodium/i.test(d)));
  assert.equal(spikeOut.assumptionsUsed.some((a) => /\bADR-\d+/i.test(a)), false);
  // Compare fueling CHO vs a flat 2500 m ride (mean elevation should be much lower than 2500 m spike)
  assert.ok(spikeOut.assumptionsUsed.some((a) => /VI|1\.05/i.test(a)));
  assert.equal(spikeOut.climbs[0].altitudeFactor, 1);
  assert.equal(spikeOut.climbs[0].heatFactor, 1);
});

test("P1-11 / P2-6: fueling smooth transitions, light-sweater sodium cap, >200 mg caffeine split note, reconciled scheduleBlocks", () => {
  // Smooth transitions across 19.9->20.0 C (100% RH) and 24.9->25.0 C
  const f199 = calculateFuelingPlan({ durationMinutes: 180, weightKg: 70, tempC: 19.9, humidityPct: 100 });
  const f200 = calculateFuelingPlan({ durationMinutes: 180, weightKg: 70, tempC: 20.0, humidityPct: 100 });
  const sweatJumpPct = Math.abs(f200.sweatRateLPerH - f199.sweatRateLPerH) / f199.sweatRateLPerH;
  assert.ok(sweatJumpPct < 0.05, `Sweat rate step jump at 20C: ${(sweatJumpPct * 100).toFixed(2)}%`);

  const f249 = calculateFuelingPlan({ durationMinutes: 180, weightKg: 70, tempC: 24.9, humidityPct: 60 });
  const f250 = calculateFuelingPlan({ durationMinutes: 180, weightKg: 70, tempC: 25.0, humidityPct: 60 });
  const fluidJumpPct = Math.abs(f250.fluidMlPerH - f249.fluidMlPerH) / f249.fluidMlPerH;
  assert.ok(fluidJumpPct < 0.05, `Fluid step jump at 25C: ${(fluidJumpPct * 100).toFixed(2)}%`);

  // Light sweater sodium capped <= 100% of sweat Na loss
  const light = calculateFuelingPlan({
    durationMinutes: 180,
    weightKg: 55,
    sweatRateLPerH: 0.25,
    sweatSodiumMgPerL: 300,
  });
  const hourlySweatNaLoss = 0.25 * 300; // 75 mg/h
  assert.ok(
    light.sodiumMgPerH <= hourlySweatNaLoss,
    `Sodium ${light.sodiumMgPerH} mg/h exceeded sweat loss ${hourlySweatNaLoss} mg/h`,
  );

  // Heavy rider low-sensitivity caffeine > 200 mg emits split-dose note
  const caff = calculateFuelingPlan({
    durationMinutes: 240,
    weightKg: 100,
    includeCaffeine: true,
    caffeineSensitivity: "low",
  });
  assert.ok(caff.caffeinePlan && caff.caffeinePlan.totalDoseMg > 200);
  assert.match(caff.caffeinePlan.timingNote, /split|200 mg/i);

  // Reconciled scheduleBlocks sum === totals
  const plan = calculateFuelingPlan({
    durationMinutes: 170,
    weightKg: 72,
    scenario: "gran_fondo",
    choToleranceGPerH: 90,
    tempC: 26,
    humidityPct: 60,
  });
  const sumCho = plan.scheduleBlocks.reduce((s, b) => s + b.choG, 0);
  const sumFluid = plan.scheduleBlocks.reduce((s, b) => s + b.fluidMl, 0);
  const sumNa = plan.scheduleBlocks.reduce((s, b) => s + b.sodiumMg, 0);
  const totalFluidMl = Math.round(plan.totalFluidL * 1000);
  assert.equal(sumCho, plan.totalChoG, `scheduleBlocks CHO sum ${sumCho} != ${plan.totalChoG}`);
  assert.equal(sumFluid, totalFluidMl, `scheduleBlocks fluid sum ${sumFluid} != ${totalFluidMl}`);
  assert.equal(sumNa, plan.totalSodiumMg, `scheduleBlocks sodium sum ${sumNa} != ${plan.totalSodiumMg}`);
});

test("P0-3 / P1-13: trainingPlan hydration cap <= 950 mL/h, shortfall warning, ana_60 2x6 sets, off_season effectiveMesocycle, cpWatts", () => {
  const shortCapped = generateTrainingPlan({
    athlete: { ftpWatts: 260, weightKg: 70, currentCtl: 60, cpWatts: 274 },
    goal: { mesocycleType: "granfondo_prep", numWeeks: 4, mode: "hours", weeklyHours: 10 },
    schedule: {
      availableDays: [true, true, true, true, true, true, true],
      maxSessionMinutesByDay: [30, 30, 30, 30, 30, 30, 30],
    },
  });
  assert.ok(
    shortCapped.validation.warnings.some((w) => /shortfall|cap|below/i.test(w)) ||
      shortCapped.adjustmentsApplied.some((a) => /shortfall|cap|below/i.test(a)),
    "Expected shortfall warning/adjustment when weekday caps block target hours",
  );
  // Check P0-3 hydration hints across all sessions never mention 1.0-1.2 L/h
  for (const w of shortCapped.weeks) {
    for (const d of w.sessions) {
      if (d.fuelingHint) {
        assert.equal(/1\.0[-–]1\.2\s*L\/h/i.test(d.fuelingHint), false, `Unsafe hydration hint: ${d.fuelingHint}`);
      }
    }
  }

  // Also test 121-180 min ride fueling hint specifically
  const longRidePlan = generateTrainingPlan({
    athlete: { ftpWatts: 260, weightKg: 70, currentCtl: 75 },
    goal: { mesocycleType: "granfondo_prep", numWeeks: 4, mode: "hours", weeklyHours: 10 },
    schedule: {
      availableDays: [true, true, false, true, false, true, true],
      maxSessionMinutesByDay: [60, 60, null, 60, null, 150, 150],
    },
  });
  const mediumLongHints = longRidePlan.weeks
    .flatMap((w) => w.sessions)
    .filter((d) => d.durationMin >= 121 && d.durationMin <= 180)
    .map((d) => d.fuelingHint ?? "");
  assert.ok(mediumLongHints.length > 0);
  for (const hint of mediumLongHints) {
    assert.match(hint, /950\s*mL\/h/i, `Expected EAH 950 mL/h cap in hint: ${hint}`);
  }

  // P1-13: ana_60 has 2 sets of 6x30s with inter-set rest
  const ana60 = getTrainingWorkoutCatalog().find((w) => w.id === "ana_60");
  assert.ok(ana60);
  const workBlocks = ana60.blocks.filter((b) => b.phase === "work");
  assert.equal(workBlocks.length, 2, "Expected 2 work sets in ana_60");
  assert.equal(workBlocks[0].repeats, 6);
  assert.equal(workBlocks[1].repeats, 6);
  assert.equal(
    ana60.blocks.some((b) => b.phase === "recovery" && /between sets/i.test(b.description ?? "")),
    true,
    "Expected explicit inter-set rest block in ana_60",
  );

  // P1-13: off_season_transition reports effectiveMesocycle = "transition"
  const offSeason = generateTrainingPlan({
    athlete: { ftpWatts: 260, weightKg: 70, currentCtl: 45, readinessState: "off_season_transition" },
    goal: { mesocycleType: "vo2max_block", numWeeks: 3, mode: "hours", weeklyHours: 6 },
    schedule: { availableDays: [true, true, false, true, true, true, false] },
  });
  assert.equal(offSeason.summary.effectiveMesocycle, "transition");
});

// ============================================================================
// EDGE REGRESSIONS: P0-5, P2-9, P1-1..6, P2-7
// ============================================================================

test("P0-5 / P2-9: rejectUnknownKeys across all 5 tools, nested objects, all physiology oneOf branches, and XOR checks", () => {
  const unknownCases: Array<[string, Record<string, unknown>]> = [
    ["optimize_climb_pacing", { lengthKm: 10, gainM: 700, athlete: { ftpWatts: 260, weightKg: 70 }, temperatureC: 25 }],
    ["optimize_climb_pacing", { lengthKm: 10, gainM: 700, athlete: { ftpWatts: 260, weightKg: 70, ftp: 260 } }],
    ["optimize_climb_pacing", { lengthKm: 10, gainM: 700, athlete: { ftpWatts: 260, weightKg: 70 }, environment: { altitude: 1000 } }],
    ["optimize_climb_pacing", { lengthKm: 10, gainM: 700, athlete: { ftpWatts: 260, weightKg: 70 }, equipment: { bike: "aero" } }],
    ["optimize_climb_pacing", { climbs: [{ lengthKm: 10, gainM: 700, slope: 7 }], athlete: { ftpWatts: 260, weightKg: 70 } }],
    ["analyze_route_gpx", { gpxXml: "<gpx/>", athlete: { ftpWatts: 260, weightKg: 70 }, bogus: true }],
    ["analyze_route_gpx", { elevationProfile: [{ distanceKm: 0, elevationM: 100, alt: 100 }, { distanceKm: 5, elevationM: 250 }], athlete: { ftpWatts: 260, weightKg: 70 } }],
    ["calculate_fueling_plan", { durationMinutes: 120, weightKg: 70, carbs: 80 }],
    ["calculate_cycling_physiology", { mode: "zones", ftpWatts: 260, weightKg: 70 }],
    ["calculate_cycling_physiology", { mode: "climb_vam", lengthKm: 10, gainM: 700, powerWatts: 250, weightKg: 70, hrMax: 185 }],
    ["calculate_cycling_physiology", { mode: "cp_wprime", efforts: [{ durationSec: 180, watts: 380, extra: 1 }, { durationSec: 1200, watts: 290 }] }],
    ["calculate_cycling_physiology", { mode: "substrate_fatmax", weightKg: 70, tempC: 20 }],
    ["calculate_cycling_physiology", { mode: "load_tss", movingTimeSec: 3600, ftpWatts: 250, weightKg: 70 }],
    ["calculate_cycling_physiology", { mode: "altitude_adjustment", powerWatts: 250, altitudeM: 2000, tempC: 10 }],
    ["generate_training_plan", { athlete: { ftpWatts: 260, weightKg: 70 }, goal: { mesocycleType: "polarized", numWeeks: 4, mode: "hours", weeklyHours: 8 }, schedule: { availableDays: [true, true, false, true, false, true, true] }, extraTop: 1 }],
    ["generate_training_plan", { athlete: { ftpWatts: 260, weightKg: 70, badKey: 1 }, goal: { mesocycleType: "polarized", numWeeks: 4, mode: "hours", weeklyHours: 8 }, schedule: { availableDays: [true, true, false, true, false, true, true] } }],
    ["generate_training_plan", { athlete: { ftpWatts: 260, weightKg: 70 }, goal: { mesocycleType: "polarized", numWeeks: 4, mode: "hours", weeklyHours: 8, badGoal: 1 }, schedule: { availableDays: [true, true, false, true, false, true, true] } }],
    ["generate_training_plan", { athlete: { ftpWatts: 260, weightKg: 70 }, goal: { mesocycleType: "polarized", numWeeks: 4, mode: "hours", weeklyHours: 8 }, schedule: { availableDays: [true, true, false, true, false, true, true], badSched: 1 } }],
  ];
  for (const [tool, args] of unknownCases) {
    assert.throws(
      () => executeToolCall(tool, args),
      (err: unknown) => err instanceof InvalidParamsError && /Unknown propert.*Allowed keys:/i.test(err.message),
      `${tool} ${JSON.stringify(args)} should reject unknown keys with allowed list`,
    );
  }

  // P2-9: XOR checks
  assert.throws(
    () =>
      executeToolCall("analyze_route_gpx", {
        gpxXml: "<gpx/>",
        elevationProfile: [{ distanceKm: 0, elevationM: 100 }, { distanceKm: 1, elevationM: 150 }],
        athlete: { ftpWatts: 260, weightKg: 70 },
      }),
    InvalidParamsError,
  );
  assert.throws(
    () =>
      executeToolCall("generate_training_plan", {
        athlete: { ftpWatts: 260, weightKg: 70 },
        goal: { mesocycleType: "polarized", numWeeks: 4, mode: "hours", weeklyHours: 8, weeklyTss: 400 },
        schedule: { availableDays: [true, true, false, true, false, true, true] },
      }),
    InvalidParamsError,
  );
  assert.throws(
    () =>
      executeToolCall("generate_training_plan", {
        athlete: { ftpWatts: 260, weightKg: 70 },
        goal: { mesocycleType: "polarized", numWeeks: 4, mode: "tss", weeklyTss: 400, weeklyHours: 8 },
        schedule: { availableDays: [true, true, false, true, false, true, true] },
      }),
    InvalidParamsError,
  );
});

test("P1-1..6 / P2-7: pre-parse RL, LRU eviction, heavy load_tss bucket, POST headers, non-object params, discover instructions, legacy init lock, GPX escaping/UTF-8, PNG CSP, CORS scope, bidi strip", async () => {
  // P1-1: pre-parse rate limit rejects before body stream is accessed or buffered
  const blockedReq = new Request(`${BASE}/physics/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", "cf-connecting-ip": "192.0.2.1" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 0, method: "tools/list" }),
  });
  let bodyAccessed = false;
  Object.defineProperty(blockedReq, "body", {
    get() {
      bodyAccessed = true;
      return null;
    },
  });
  const blockedRes = await handleRequest(
    blockedReq,
    {
      RL_GENERAL: { async limit() { return { success: false }; } },
    },
  );
  assert.equal(blockedRes.status, 429);
  assert.equal(bodyAccessed, false, "Rate limit must fire before accessing request body");
  assert.equal(blockedReq.bodyUsed, false, "Rate limit must fire before consuming request body");
  assert.equal(blockedRes.headers.get("retry-after"), "60");
  assert.equal(blockedRes.headers.get("cache-control"), "no-store");
  assert.equal(blockedRes.headers.get("x-content-type-options"), "nosniff");
  assert.match((blockedRes.headers.get("vary") ?? "").toLowerCase(), /mcp-protocol-version/);

  // P1-1 / P1-3: Mcp-Name: analyze_route_gpx hits RL_GPX pre-parse; legacy heavy load_tss hits RL_GPX post-parse
  let gpxHitPre = false;
  const gpxPreRes = await handleRequest(
    makePost(
      `${BASE}/physics/mcp`,
      { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "analyze_route_gpx", arguments: {}, _meta: MODERN_META } },
      { "mcp-protocol-version": MCP_PROTOCOL_MODERN, "mcp-method": "tools/call", "mcp-name": "analyze_route_gpx", "cf-connecting-ip": "192.0.2.2" },
    ),
    { RL_GPX: { async limit() { gpxHitPre = true; return { success: false }; } } },
  );
  assert.equal(gpxHitPre, true);
  assert.equal(gpxPreRes.status, 429);

  let gpxHitHeavy = false;
  const heavyLoadRes = await handleRequest(
    makePost(
      `${BASE}/physics/mcp`,
      {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "calculate_cycling_physiology", arguments: { mode: "load_tss", movingTimeSec: 6000, ftpWatts: 250, wattsSamples: Array(5_001).fill(200) } },
      },
      { "cf-connecting-ip": "192.0.2.3" },
    ),
    {
      RL_GENERAL: { async limit() { return { success: true }; } },
      RL_GPX: { async limit() { gpxHitHeavy = true; return { success: false }; } },
    },
  );
  assert.equal(gpxHitHeavy, true);
  assert.equal(heavyLoadRes.status, 429);

  // P1-2: true LRU eviction >10,000 keys keeps hot blocked attacker blocked across 10,500 cold keys
  const rl = new EphemeralRateLimiter({ generalLimitPerMin: 2, gpxLimitPerMin: 2, globalBurstPerSec: 100_000 });
  const t0 = 1_000_000;
  assert.equal(rl.check("hot-attacker", false, t0).allowed, true);
  assert.equal(rl.check("hot-attacker", false, t0 + 1).allowed, true);
  assert.equal(rl.check("hot-attacker", false, t0 + 2).allowed, false);
  for (let i = 0; i < 10_500; i++) {
    rl.check(`cold-${i}`, false, t0 + 3 + i);
    if (i === 5_000) {
      assert.equal(rl.check("hot-attacker", false, t0 + 3 + i).allowed, false, "Hot attacker must stay blocked mid-churn");
    }
  }
  assert.equal(rl.check("hot-attacker", false, t0 + 11_000).allowed, false, "Hot blocked attacker must remain blocked after 10,500 cold keys (true LRU)");

  // P1-4 / P1-5: server/discover has instructions + no-store + Vary; non-object params -> -32602
  const discRes = await handleRequest(
    makePost(
      `${BASE}/physics/mcp`,
      { jsonrpc: "2.0", id: 3, method: "server/discover", params: { _meta: MODERN_META } },
      { "mcp-protocol-version": MCP_PROTOCOL_MODERN, "mcp-method": "server/discover", "cf-connecting-ip": "192.0.2.4" },
    ),
  );
  assert.equal(discRes.status, 200);
  assert.equal(discRes.headers.get("cache-control"), "no-store");
  const discJson = (await discRes.json()) as { result: { instructions?: string } };
  assert.ok(typeof discJson.result.instructions === "string" && discJson.result.instructions.length > 20);

  for (const badParams of [[], "foo", 123, null]) {
    const bpRes = await handleRequest(
      makePost(
        `${BASE}/physics/mcp`,
        { jsonrpc: "2.0", id: 4, method: "tools/list", params: badParams },
        { "cf-connecting-ip": "192.0.2.5" },
      ),
    );
    assert.equal(bpRes.status, 400);
    assert.equal(((await bpRes.json()) as { error: { code: number } }).error.code, -32602);
  }

  // Legacy initialize requesting 2026-07-28 stays locked to 2025-11-25
  const initRes = await handleRequest(
    makePost(
      `${BASE}/physics/mcp`,
      { jsonrpc: "2.0", id: 5, method: "initialize", params: { protocolVersion: MCP_PROTOCOL_MODERN, capabilities: {} } },
      { "cf-connecting-ip": "192.0.2.6" },
    ),
  );
  assert.equal(initRes.status, 200);
  assert.equal(((await initRes.json()) as { result: { protocolVersion: string } }).result.protocolVersion, MCP_PROTOCOL_LEGACY);

  // P1-6: 1.88 MB GPX survives JSON escaping inside 3 MB envelope
  const header = `<?xml version="1.0"?><gpx version="1.1"><trk><trkseg>`;
  const footer = `<trkpt lat="46.0" lon="11.0"><ele>1000</ele></trkpt><trkpt lat="46.01" lon="11.0"><ele>1050</ele></trkpt></trkseg></trk></gpx>`;
  const padLen = 1_880_000 - header.length - footer.length;
  const paddedGpx = `${header}<!--${"a".repeat(padLen - 7)}-->${footer}`;
  assert.ok(Buffer.byteLength(paddedGpx, "utf8") < MAX_GPX_BYTES);
  const bigGpxReqBody = JSON.stringify({
    jsonrpc: "2.0",
    id: 6,
    method: "tools/call",
    params: { name: "analyze_route_gpx", arguments: { gpxXml: paddedGpx, athlete: { ftpWatts: 260, weightKg: 70 } } },
  });
  assert.ok(Buffer.byteLength(bigGpxReqBody, "utf8") < MAX_REQUEST_BYTES);
  const bigGpxRes = await handleRequest(
    new Request(`${BASE}/physics/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", "cf-connecting-ip": "192.0.2.7" },
      body: bigGpxReqBody,
    }),
  );
  assert.equal(bigGpxRes.status, 200);
  assert.equal(((await bigGpxRes.json()) as { result: { isError: boolean } }).result.isError, false);

  // Multi-byte UTF-8 > 2 MB (fewer UTF-16 code units) rejected by parseGpxSafe with PayloadTooLargeError
  const emojiXml = `<gpx><desc>${"🚴".repeat(520_000)}</desc><trk><trkseg><trkpt lat="46" lon="11"><ele>100</ele></trkpt><trkpt lat="46.01" lon="11"><ele>150</ele></trkpt></trkseg></trk></gpx>`;
  assert.ok(emojiXml.length < MAX_GPX_BYTES, "UTF-16 code units must stay below 2M");
  assert.ok(Buffer.byteLength(emojiXml, "utf8") > MAX_GPX_BYTES, "UTF-8 byte length must exceed 2M");
  assert.throws(() => parseGpxSafe(emojiXml), PayloadTooLargeError);

  // P2-7: PNG icons return image/png + magic bytes + sandbox CSP; non-MCP GET omits CORS Allow-Methods
  for (const sz of [48, 96, 512]) {
    const iconRes = await handleRequest(new Request(`${BASE}/icons/icon-${sz}.png`));
    assert.equal(iconRes.status, 200);
    assert.equal(iconRes.headers.get("content-type"), "image/png");
    assert.equal(iconRes.headers.get("content-security-policy"), "default-src 'none'; sandbox");
    assert.equal(iconRes.headers.get("access-control-allow-methods"), null);
    const bytes = new Uint8Array(await iconRes.arrayBuffer());
    assert.deepEqual(Array.from(bytes.slice(0, 8)), [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  }

  // P2-7: Bidi override stripping in clipDiagnosticSample
  const bidiDirty = "abc\u202Edef\u2066ghi\u2069\u202A";
  const bidiClean = clipDiagnosticSample(bidiDirty, 48);
  assert.equal(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/.test(bidiClean), false);
  assert.equal(bidiClean, "abcdefghi");
});

// ============================================================================
// MULTI-STEP 5-TOOL CHAINING E2E
// ============================================================================

test("E2E 5-tool chain validates outputSchema at every step", () => {
  const schemas = new Map(TOOL_DEFINITIONS.map((t) => [t.name, readSchema(t.name)]));

  // Step 1: optimize_climb_pacing (multi-climb + totalDistanceKm)
  const step1 = executeToolCall("optimize_climb_pacing", {
    climbs: [
      { name: "Pass 1", lengthKm: 8.5, gainM: 610, startElevationM: 400, startKm: 15, endKm: 23.5 },
      { name: "Pass 2", lengthKm: 11.0, gainM: 820, startElevationM: 700, startKm: 55, endKm: 66 },
    ],
    athlete: { ftpWatts: 270, weightKg: 71 },
    intent: "race",
    totalDistanceKm: 115,
    environment: { tempC: 24, humidityPct: 60 },
  });
  assert.equal(step1.isError, false);
  assert.deepEqual(validateSchema(step1.structuredContent, schemas.get("optimize_climb_pacing")!), []);
  const estRouteSec = step1.structuredContent.estimatedTotalRouteTimeSec as number;
  assert.ok(estRouteSec > (step1.structuredContent.totalClimbTimeSec as number));

  // Step 2: calculate_fueling_plan using estimatedTotalRouteTimeSec
  const step2 = executeToolCall("calculate_fueling_plan", {
    durationMinutes: Math.round(estRouteSec / 60),
    scenario: "gran_fondo",
    weightKg: 71,
    tempC: 24,
    humidityPct: 60,
    choToleranceGPerH: 90,
  });
  assert.equal(step2.isError, false);
  assert.deepEqual(validateSchema(step2.structuredContent, schemas.get("calculate_fueling_plan")!), []);

  // Step 3: calculate_cycling_physiology (climb_vam + zones)
  const step3a = executeToolCall("calculate_cycling_physiology", {
    mode: "climb_vam",
    lengthKm: 11.0,
    gainM: 820,
    powerWatts: 245,
    weightKg: 71,
    ftpWatts: 270,
    tempC: 24,
    humidityPct: 60,
    startElevationM: 700,
  });
  assert.equal(step3a.isError, false);
  assert.deepEqual(validateSchema(step3a.structuredContent, schemas.get("calculate_cycling_physiology")!), []);

  const step3b = executeToolCall("calculate_cycling_physiology", {
    mode: "zones",
    ftpWatts: 270,
    hrMax: 186,
    hrRest: 48,
    lthr: 168,
  });
  assert.equal(step3b.isError, false);
  assert.deepEqual(validateSchema(step3b.structuredContent, schemas.get("calculate_cycling_physiology")!), []);

  // Step 4: analyze_route_gpx
  const step4 = executeToolCall("analyze_route_gpx", {
    elevationProfile: [
      { distanceKm: 0, elevationM: 400 },
      { distanceKm: 15, elevationM: 400 },
      { distanceKm: 23.5, elevationM: 1010 },
      { distanceKm: 55, elevationM: 700 },
      { distanceKm: 66, elevationM: 1520 },
      { distanceKm: 115, elevationM: 400 },
    ],
    athlete: { ftpWatts: 270, weightKg: 71 },
    intent: "race",
    environment: { tempC: 24, humidityPct: 60 },
  });
  assert.equal(step4.isError, false);
  assert.deepEqual(validateSchema(step4.structuredContent, schemas.get("analyze_route_gpx")!), []);

  // Step 5: generate_training_plan
  const step5 = executeToolCall("generate_training_plan", {
    athlete: { ftpWatts: 270, weightKg: 71, currentCtl: 68 },
    goal: { mesocycleType: "granfondo_prep", numWeeks: 4, mode: "hours", weeklyHours: 9 },
    schedule: { availableDays: [true, true, false, true, true, true, false], preferredLongDay: "saturday" },
  });
  assert.equal(step5.isError, false);
  assert.deepEqual(validateSchema(step5.structuredContent, schemas.get("generate_training_plan")!), []);
});

test("Wave 3 GPX security & parser hardening: distinct-prefix DoS cap, benign Public quote, quoted attr, direct-child ele, mismatched close tag", () => {
  // O(N^2) distinct-prefix floods fail fast (< 100 ms)
  let flood = "<gpx>";
  for (let i = 0; i < 15_000; i++) flood += `<p${i}:trkpt lat="45" lon="9">`;
  flood += '<trkpt lat="45" lon="9"/><trkpt lat="45.01" lon="9"/></gpx>';
  const t0 = performance.now();
  assert.throws(() => parseGpxSafe(flood), /namespace prefixes/i);
  assert.ok(performance.now() - t0 < 200, "Distinct-prefix flood took too long");

  let rev = "<gpx>";
  for (let i = 0; i < 6_000; i++) rev += `<p${i}:trkpt lat="45" lon="9">`;
  for (let i = 5_999; i >= 0; i--) rev += `</p${i}:trkpt>`;
  rev += "</gpx>";
  const t1 = performance.now();
  assert.throws(() => parseGpxSafe(rev), /namespace prefixes/i);
  assert.ok(performance.now() - t1 < 200, "Reverse-closed distinct-prefix flood took too long");

  // Benign Public/System quoted text in route metadata must parse cleanly
  const benign = `<gpx><metadata><name>Public "Gran Fondo" Route</name><desc>System "A" test</desc></metadata><trk><trkseg><trkpt lat="45.0" lon="9.0"><ele>100</ele></trkpt><trkpt lat="45.01" lon="9.0"><ele>150</ele></trkpt></trkseg></trk></gpx>`;
  assert.equal(parseGpxSafe(benign).rawPoints, 2);

  // Quoted attr decoy and nested <extensions><foo:ele> must not hijack lat or ele
  const decoy = `<gpx><trk><trkseg><trkpt desc="note lat='99.0'" lat="45.0" lon="9.0"><extensions><foo:ele>8000</foo:ele></extensions><ele>100</ele></trkpt><trkpt lat="45.01" lon="9.0"><ele>150</ele></trkpt></trkseg></trk></gpx>`;
  const parsedDecoy = parseGpxSafe(decoy);
  assert.equal(parsedDecoy.points[0].lat, 45.0);
  assert.equal(parsedDecoy.minElevationM, 100);
  assert.equal(parsedDecoy.maxElevationM, 150);

  // Mismatched elevation closing tag rejected
  const mismatch = `<gpx><trk><trkseg><trkpt lat="45.0" lon="9.0"><a:ele>100</b:ele></trkpt><trkpt lat="45.01" lon="9.0"><ele>150</ele></trkpt></trkseg></trk></gpx>`;
  assert.throws(() => parseGpxSafe(mismatch), /mismatched elevation closing tag/i);
});

test("Wave 3 domain hardening: physiology guards, climb_vam schema defaults & 0s parity, XOR, low CP, gaps, sparse arrays, trainingPlan capTotal, fueling", () => {
  // substrate_fatmax vo2max <= 3.5 rejected; zones hrMax: NaN rejected; 2p dup-duration & load_tss caveats
  assert.throws(
    () => calculateCyclingPhysiology({ mode: "substrate_fatmax", weightKg: 70, vo2maxMlKgMin: 3.5, hrRest: 50, hrMax: 190 }),
    RangeError,
  );
  assert.throws(
    () => calculateCyclingPhysiology({ mode: "zones", ftpWatts: 250, age: 40, hrMax: Number.NaN }),
    RangeError,
  );
  const dup2p = calculateCyclingPhysiology({
    mode: "cp_wprime",
    model: "2p",
    efforts: [
      { durationSec: 180, watts: 360 },
      { durationSec: 180, watts: 350 },
      { durationSec: 600, watts: 290 },
    ],
  });
  assert.ok(dup2p.caveats.some((c) => /duplicate effort durations/i.test(c)));
  const badLthr = calculateCyclingPhysiology({
    mode: "load_tss",
    movingTimeSec: 3600,
    ftpWatts: 250,
    avgHr: 195,
    maxHr: 185,
    hrRest: 55,
    lthr: 50,
  });
  assert.equal(badLthr.result.hrTss, null);
  assert.ok(badLthr.caveats.some((c) => /lthr.*<=.*hrRest/i.test(c)));
  const highAvgHr = calculateCyclingPhysiology({
    mode: "load_tss",
    movingTimeSec: 3600,
    ftpWatts: 250,
    avgHr: 195,
    maxHr: 185,
    hrRest: 55,
    lthr: 170,
    sex: "male",
  });
  assert.ok(highAvgHr.caveats.some((c) => /exceeds maxHr/i.test(c)));

  // climb_vam schema omits default on bikeMassKg, cdaM2, crr so gravel_upright uses 9.5 kg / 0.42 CdA
  const physSchema = JSON.parse(
    fs.readFileSync(path.join(APP_ROOT, "schemas", "calculate_cycling_physiology.input.schema.json"), "utf8"),
  ) as { oneOf: Array<{ properties: Record<string, Record<string, unknown>> }> };
  const vamBranch = physSchema.oneOf.find((b) => b.properties.mode?.const === "climb_vam")!;
  assert.equal("default" in vamBranch.properties.bikeMassKg, false);
  assert.equal("default" in vamBranch.properties.cdaM2, false);
  assert.equal("default" in vamBranch.properties.crr, false);
  const gravelVam = calculateCyclingPhysiology({
    mode: "climb_vam",
    lengthKm: 10,
    gainM: 700,
    powerWatts: 250,
    weightKg: 70,
    bikeProfile: "gravel_upright",
  });
  assert.equal(gravelVam.result.totalMassKg, 82.2);
  assert.equal(gravelVam.result.timeSeconds, 2588);

  // Exact 0s parity between climb_vam and optimizeClimbPacing on fractional geometry (incl. 23.62 km / 1135 m)
  for (const [len, gain, elev, ftp, wt] of [
    [24.3, 1808, 950, 280, 70],
    [23.62, 1135, 300, 260, 72],
  ] as const) {
    const paceFrac = optimizeClimbPacing({
      climbs: [{ lengthKm: len, gainM: gain, startElevationM: elev }],
      athlete: { ftpWatts: ftp, weightKg: wt },
      intent: "race",
    });
    const vamFrac = calculateCyclingPhysiology({
      mode: "climb_vam",
      lengthKm: len,
      gainM: gain,
      startElevationM: elev,
      powerWatts: paceFrac.climbs[0].recommendedTargetW,
      weightKg: wt,
    });
    assert.equal(vamFrac.result.timeSeconds, paceFrac.climbs[0].recommendedTimeSec);
  }

  // Low effectiveCpW never lifted above sea-level cpWatts
  const lowPace = optimizeClimbPacing({
    climbs: [{ lengthKm: 10, gainM: 700, startElevationM: 4000 }],
    athlete: { ftpWatts: 50, weightKg: 70 },
    environment: { tempC: 45, humidityPct: 100 },
  });
  assert.ok(lowPace.climbs[0].effectiveCpW < lowPace.athleteSummary.cpWatts);
  const lowE = lowPace.climbs[0].efforts;
  assert.ok(lowE.comfort.targetPowerW < lowE.tempo.targetPowerW);
  assert.ok(lowE.tempo.targetPowerW < lowE.race.targetPowerW);
  const lowVam = calculateCyclingPhysiology({
    mode: "climb_vam",
    lengthKm: 10,
    gainM: 700,
    startElevationM: 4000,
    powerWatts: 30,
    weightKg: 70,
    ftpWatts: 50,
    tempC: 45,
    humidityPct: 100,
  });
  assert.equal((lowVam.result.feasibility as { effectiveAltitudeCpW: number }).effectiveAltitudeCpW, lowPace.climbs[0].effectiveCpW);

  // optimize_climb_pacing strict XOR, empty climbs, inverted endKm < startKm, micro-gap timing
  assert.throws(
    () => executeToolCall("optimize_climb_pacing", { athlete: { ftpWatts: 260, weightKg: 70 }, climbs: [{ lengthKm: 5, gainM: 300 }], lengthKm: 5 }),
    InvalidParamsError,
  );
  assert.throws(
    () => executeToolCall("optimize_climb_pacing", { athlete: { ftpWatts: 260, weightKg: 70 }, climbs: [] }),
    InvalidParamsError,
  );
  assert.throws(
    () => executeToolCall("optimize_climb_pacing", { athlete: { ftpWatts: 260, weightKg: 70 }, climbs: [{ lengthKm: 5, gainM: 300, startKm: 20, endKm: 10 }] }),
    InvalidParamsError,
  );
  const micro = optimizeClimbPacing({
    climbs: [
      { lengthKm: 10, gainM: 500, startKm: 0, endKm: 10 },
      { lengthKm: 10, gainM: 500, startKm: 10.03, endKm: 20.03 },
    ],
    athlete: { ftpWatts: 260, weightKg: 70 },
    totalDistanceKm: 20.06,
  });
  assert.ok((micro.estimatedNonClimbTimeSec ?? 0) >= 4, `Micro-gap time unrealistic: ${micro.estimatedNonClimbTimeSec}s`);

  // Sparse arrays rejected cleanly across tools.ts
  const sparseClimbs = new Array(1);
  assert.throws(() => executeToolCall("optimize_climb_pacing", { athlete: { ftpWatts: 260, weightKg: 70 }, climbs: sparseClimbs }), InvalidParamsError);
  const sparseSamples = new Array(35);
  sparseSamples[0] = 200;
  assert.throws(() => executeToolCall("calculate_cycling_physiology", { mode: "load_tss", movingTimeSec: 35, ftpWatts: 250, wattsSamples: sparseSamples }), InvalidParamsError);
  const sparseDays = new Array(7);
  sparseDays[0] = true;
  assert.throws(
    () => executeToolCall("generate_training_plan", { athlete: { ftpWatts: 260, weightKg: 70 }, goal: { mesocycleType: "polarized", numWeeks: 4, mode: "hours", weeklyHours: 8 }, schedule: { availableDays: sparseDays } }),
    InvalidParamsError,
  );

  // trainingPlan capTotal honors top trainingDaysPerWeek & rejects invalid mesocycleType with RangeError
  const shortHours = generateTrainingPlan({
    athlete: { ftpWatts: 260, weightKg: 70, currentCtl: 60 },
    goal: { mesocycleType: "granfondo_prep", numWeeks: 4, mode: "hours", weeklyHours: 10 },
    schedule: { availableDays: [true, true, true, true, true, true, true], trainingDaysPerWeek: 2, maxSessionMinutesByDay: [90, 90, 90, 90, 90, 90, 90] },
  });
  assert.equal(shortHours.validation.valid, false);
  assert.ok(shortHours.validation.warnings.some((w) => /180 min max/.test(w)));
  const shortTss = generateTrainingPlan({
    athlete: { ftpWatts: 260, weightKg: 70, currentCtl: 60 },
    goal: { mesocycleType: "granfondo_prep", numWeeks: 4, mode: "tss", weeklyTss: 500 },
    schedule: { availableDays: [true, true, true, true, true, true, true], trainingDaysPerWeek: 2, maxSessionMinutesByDay: [90, 90, 90, 90, 90, 90, 90] },
  });
  assert.equal(shortTss.validation.valid, false);
  assert.throws(
    () => generateTrainingPlan({
      athlete: { ftpWatts: 260, weightKg: 70 },
      goal: { mesocycleType: "invalid_block" as never, numWeeks: 4, mode: "hours", weeklyHours: 6 },
      schedule: { availableDays: [true, true, false, true, false, true, true] },
    }),
    RangeError,
  );

  // fueling: unrounded sweat smoothness, direct sweatSodium clamp caveat, caffeine split-dose window
  const f104 = calculateFuelingPlan({ durationMinutes: 180, weightKg: 70, tempC: 10.4, humidityPct: 50 });
  const f105 = calculateFuelingPlan({ durationMinutes: 180, weightKg: 70, tempC: 10.5, humidityPct: 50 });
  assert.ok(Math.abs(f105.fluidMlPerH - f104.fluidMlPerH) / f104.fluidMlPerH < 0.015);
  const lowNa = calculateFuelingPlan({ durationMinutes: 180, weightKg: 70, sweatSodiumMgPerL: 200 });
  assert.equal(lowNa.sweatSodiumMgPerL, 300);
  assert.ok(lowNa.assumptionsUsed.some((a) => /clamped to 300 mg\/L/i.test(a)));
  const caff100 = calculateFuelingPlan({ durationMinutes: 100, weightKg: 80, includeCaffeine: true, caffeineSensitivity: "low" });
  assert.ok(caff100.caffeinePlan && caff100.caffeinePlan.timingMinute === 0 && caff100.caffeinePlan.totalDoseMg === 280);
  assert.match(caff100.caffeinePlan.timingNote, /pre-start/i);
  const caff30 = calculateFuelingPlan({ durationMinutes: 30, weightKg: 80, includeCaffeine: true, caffeineSensitivity: "low" });
  assert.equal(caff30.caffeinePlan?.totalDoseMg, 200);

  // Zero-climb analyzeRouteGpx includes physics defaults & short-duration fueling floor note
  const flatNoClimb = analyzeRouteGpx({
    elevationProfile: [{ distanceKm: 0, elevationM: 10 }, { distanceKm: 2, elevationM: 10 }],
    athlete: { ftpWatts: 260, weightKg: 70 },
  });
  assert.ok(flatNoClimb.defaultsApplied.some((d) => /bikeProfile|roadSurface/i.test(d)));
  assert.ok(flatNoClimb.assumptionsUsed.some((a) => /floored to the 15 min/i.test(a)));
});

test("Wave 3 edge security: C1 control stripping, modern ping Mcp-Method & stray Mcp-Name, RL routing, no 2x globalBurst", async () => {
  // C1 control characters U+0080-U+009F stripped
  const c1 = clipDiagnosticSample("ok\u009b[31m\u0085x", 48);
  assert.equal(/[\x00-\x1f\x7f-\x9f]/.test(c1), false);

  // Modern ping missing/mismatched Mcp-Method -> 400 -32020
  const pingNoMethod = await handleRequest(
    makePost(
      `${BASE}/physics/mcp`,
      { jsonrpc: "2.0", id: 1, method: "ping" },
      { "mcp-protocol-version": MCP_PROTOCOL_MODERN, "cf-connecting-ip": "198.51.100.1" },
    ),
  );
  assert.equal(pingNoMethod.status, 400);
  assert.equal(((await pingNoMethod.json()) as { error: { code: number } }).error.code, -32020);

  // Stray Mcp-Name on server/discover -> 400 -32020
  const discStray = await handleRequest(
    makePost(
      `${BASE}/physics/mcp`,
      { jsonrpc: "2.0", id: 2, method: "server/discover", params: { _meta: MODERN_META } },
      { "mcp-protocol-version": MCP_PROTOCOL_MODERN, "mcp-method": "server/discover", "mcp-name": "optimize_climb_pacing", "cf-connecting-ip": "198.51.100.2" },
    ),
  );
  assert.equal(discStray.status, 400);
  assert.equal(((await discStray.json()) as { error: { code: number } }).error.code, -32020);

  // Forged Mcp-Name: analyze_route_gpx on Mcp-Method: ping hits RL_GENERAL, not RL_GPX
  let hitGen = false;
  let hitGpx = false;
  await handleRequest(
    makePost(
      `${BASE}/physics/mcp`,
      { jsonrpc: "2.0", id: 3, method: "ping" },
      { "mcp-protocol-version": MCP_PROTOCOL_MODERN, "mcp-method": "ping", "mcp-name": "analyze_route_gpx", "cf-connecting-ip": "198.51.100.3" },
    ),
    {
      RL_GENERAL: { async limit() { hitGen = true; return { success: true }; } },
      RL_GPX: { async limit() { hitGpx = true; return { success: true }; } },
    },
  );
  assert.equal(hitGen, true);
  assert.equal(hitGpx, false);

  // Legacy GPX upgrade does not double-charge isolate globalBurst counter
  const rlBurst = new EphemeralRateLimiter({ generalLimitPerMin: 60, gpxLimitPerMin: 10, globalBurstPerSec: 1 });
  const now = 5_000_000;
  assert.equal(rlBurst.check("ip-1", false, now).allowed, true);
  assert.equal(rlBurst.check("ip-1", true, now, true).allowed, true, "skipGlobalBurst=true must not double-charge globalBurst");
  assert.equal(rlBurst.check("ip-2", false, now).allowed, false, "Next distinct request in same second hits globalBurst=1");
});

test("Wave 3d regressions: unversioned Mcp-Name RL escape, Mcp-Method/Mcp-Name rejection, TSS shortfall gate, caffeine finish buffer", async () => {
  // 1a. Unversioned Mcp-Name: analyze_route_gpx hits RL_GENERAL (429 when exhausted), NOT RL_GPX
  let genHits = 0;
  let gpxHits = 0;
  const rlEscapeRes = await handleRequest(
    makePost(
      `${BASE}/physics/mcp`,
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "calculate_fueling_plan", arguments: { durationMinutes: 60, weightKg: 70 } },
      },
      { "Mcp-Name": "analyze_route_gpx", "cf-connecting-ip": "203.0.113.88" },
    ),
    {
      RL_GENERAL: { async limit() { genHits++; return { success: false }; } },
      RL_GPX: { async limit() { gpxHits++; return { success: true }; } },
    },
  );
  assert.equal(genHits, 1);
  assert.equal(gpxHits, 0);
  assert.equal(rlEscapeRes.status, 429);

  // Even when RL_GENERAL permits, unversioned Mcp-Name on tools/call or ping returns 400 -32020
  for (const body of [
    { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "calculate_fueling_plan", arguments: { durationMinutes: 60, weightKg: 70 } } },
    { jsonrpc: "2.0", id: 3, method: "ping" },
  ]) {
    const strayRes = await handleRequest(
      makePost(`${BASE}/physics/mcp`, body, { "Mcp-Name": "analyze_route_gpx", "cf-connecting-ip": "203.0.113.89" }),
    );
    assert.equal(strayRes.status, 400);
    assert.equal(((await strayRes.json()) as { error: { code: number } }).error.code, -32020);
  }

  // 1b. Unversioned Mcp-Method mismatch on ping/initialize returns 400 -32020
  for (const [method, hdr] of [
    ["ping", "evil/mismatch"],
    ["ping", "ping"],
    ["initialize", "tools/call"],
  ] as const) {
    const res = await handleRequest(
      makePost(
        `${BASE}/physics/mcp`,
        { jsonrpc: "2.0", id: 4, method },
        { "Mcp-Method": hdr, "cf-connecting-ip": "203.0.113.90" },
      ),
    );
    assert.equal(res.status, 400, `unversioned ${method} + Mcp-Method: ${hdr} must return 400`);
    assert.equal(((await res.json()) as { error: { code: number } }).error.code, -32020);
  }

  // 1c. Modern ping with mismatched _meta protocolVersion returns 400 -32020
  const modernMismatchMeta = await handleRequest(
    makePost(
      `${BASE}/physics/mcp`,
      {
        jsonrpc: "2.0",
        id: 5,
        method: "ping",
        params: { _meta: { "io.modelcontextprotocol/protocolVersion": MCP_PROTOCOL_LEGACY } },
      },
      { "MCP-Protocol-Version": MCP_PROTOCOL_MODERN, "Mcp-Method": "ping", "cf-connecting-ip": "203.0.113.91" },
    ),
  );
  assert.equal(modernMismatchMeta.status, 400);
  assert.equal(((await modernMismatchMeta.json()) as { error: { code: number } }).error.code, -32020);

  // 1d. Legacy 2025-11-25 with Mcp-Name hits RL_GENERAL (not RL_GPX) and returns 400 -32020
  let legGen = 0;
  let legGpx = 0;
  const legRes = await handleRequest(
    makePost(
      `${BASE}/physics/mcp`,
      { jsonrpc: "2.0", id: 6, method: "ping" },
      { "MCP-Protocol-Version": MCP_PROTOCOL_LEGACY, "Mcp-Name": "analyze_route_gpx", "cf-connecting-ip": "203.0.113.92" },
    ),
    {
      RL_GENERAL: { async limit() { legGen++; return { success: true }; } },
      RL_GPX: { async limit() { legGpx++; return { success: true }; } },
    },
  );
  assert.equal(legGen, 1);
  assert.equal(legGpx, 0);
  assert.equal(legRes.status, 400);
  assert.equal(((await legRes.json()) as { error: { code: number } }).error.code, -32020);

  // 2. TSS-mode shortfall gate scales with targetTss (capTotal=270 min cannot satisfy weeklyTss=1200)
  const tssShort = generateTrainingPlan({
    athlete: { ftpWatts: 300, weightKg: 70, currentCtl: 120, currentAtl: 120 },
    goal: { mesocycleType: "threshold_development", numWeeks: 4, mode: "tss", weeklyTss: 1200 },
    schedule: {
      availableDays: [true, true, true, true, true, true, true],
      trainingDaysPerWeek: 3,
      maxSessionMinutesByDay: [90, 90, 90, 90, 90, 90, 90],
    },
  });
  assert.equal(tssShort.validation.valid, false);
  assert.ok(tssShort.weeks[0].actualTss < tssShort.weeks[0].targetTss * 0.65);

  // 3. Split caffeine 2nd dose always finishes strictly before ride end (>= 15 min buffer)
  const caff300 = calculateFuelingPlan({
    durationMinutes: 300,
    weightKg: 90,
    includeCaffeine: true,
    caffeineSensitivity: "low",
  });
  assert.ok(caff300.caffeinePlan && caff300.caffeinePlan.totalDoseMg > 200);
  assert.equal(caff300.caffeinePlan.timingMinute, 180);
  assert.ok(caff300.caffeinePlan.timingMinute + 60 <= 300 - 15);
  assert.doesNotMatch(caff300.caffeinePlan.timingNote, /too short/i);

  const caff133 = calculateFuelingPlan({
    durationMinutes: 133,
    weightKg: 90,
    includeCaffeine: true,
    caffeineSensitivity: "low",
  });
  assert.ok(caff133.caffeinePlan && caff133.caffeinePlan.totalDoseMg > 200);
  assert.equal(caff133.caffeinePlan.timingMinute, 0);
  assert.match(caff133.caffeinePlan.timingNote, /pre-start.*before the finish/i);

  // Exhaustive sweep across 15..300 min x 6 weights x 4 sensitivities (6,864 combos)
  for (let dur = 15; dur <= 300; dur++) {
    for (const wt of [50, 60, 70, 80, 90, 100]) {
      for (const sens of ["low", "moderate", "high", "avoid"] as const) {
        const res = calculateFuelingPlan({
          durationMinutes: dur,
          weightKg: wt,
          includeCaffeine: true,
          caffeineSensitivity: sens,
        });
        if (sens === "avoid") {
          assert.equal(res.caffeinePlan, null);
          continue;
        }
        assert.ok(res.caffeinePlan);
        if (res.caffeinePlan.totalDoseMg > 200) {
          if (res.caffeinePlan.timingMinute > 0) {
            assert.ok(
              res.caffeinePlan.timingMinute + 60 <= dur - 15,
              `Split 2nd dose too close to finish at dur=${dur}, wt=${wt}, sens=${sens}: timing=${res.caffeinePlan.timingMinute}`,
            );
          } else {
            assert.ok(dur >= 60, `Split dose allowed below 60 min at dur=${dur}`);
          }
        }
      }
    }
  }
});

test("Wave 3f regressions: valid modern 2026-07-28 ping and initialize return 200 OK while mismatched headers stay 400 -32020", async () => {
  // Valid modern 2026-07-28 ping without _meta
  const pingNoMeta = await handleRequest(
    makePost(
      `${BASE}/physics/mcp`,
      { jsonrpc: "2.0", id: 101, method: "ping" },
      {
        "MCP-Protocol-Version": MCP_PROTOCOL_MODERN,
        "Mcp-Method": "ping",
        "cf-connecting-ip": "203.0.113.101",
      },
    ),
  );
  assert.equal(pingNoMeta.status, 200);
  const pingNoMetaJson = (await pingNoMeta.json()) as { result: Record<string, unknown> };
  assert.deepEqual(pingNoMetaJson.result, {});

  // Valid modern 2026-07-28 ping with matching _meta["io.modelcontextprotocol/protocolVersion"]
  const pingWithMeta = await handleRequest(
    makePost(
      `${BASE}/physics/mcp`,
      {
        jsonrpc: "2.0",
        id: 102,
        method: "ping",
        params: { _meta: { "io.modelcontextprotocol/protocolVersion": MCP_PROTOCOL_MODERN } },
      },
      {
        "MCP-Protocol-Version": MCP_PROTOCOL_MODERN,
        "Mcp-Method": "ping",
        "cf-connecting-ip": "203.0.113.102",
      },
    ),
  );
  assert.equal(pingWithMeta.status, 200);
  const pingWithMetaJson = (await pingWithMeta.json()) as { result: Record<string, unknown> };
  assert.deepEqual(pingWithMetaJson.result, {});

  // Valid modern 2026-07-28 ping with trimmed whitespace and lowercase header name
  const pingTrimmed = await handleRequest(
    makePost(
      `${BASE}/physics/mcp`,
      { jsonrpc: "2.0", id: 103, method: "ping" },
      {
        "mcp-protocol-version": ` ${MCP_PROTOCOL_MODERN} `,
        "mcp-method": " ping ",
        "cf-connecting-ip": "203.0.113.103",
      },
    ),
  );
  assert.equal(pingTrimmed.status, 200);
  const pingTrimmedJson = (await pingTrimmed.json()) as { result: Record<string, unknown> };
  assert.deepEqual(pingTrimmedJson.result, {});

  // Valid modern 2026-07-28 initialize (without and with matching _meta)
  // Per dual-era rule in src/mcpHandler.ts:570, initialize negotiates legacy MCP_PROTOCOL_LEGACY (2025-11-25)
  for (const [id, params, ip] of [
    [104, undefined, "203.0.113.104"],
    [105, { _meta: MODERN_META }, "203.0.113.105"],
  ] as const) {
    const body = params
      ? { jsonrpc: "2.0", id, method: "initialize", params }
      : { jsonrpc: "2.0", id, method: "initialize" };
    const initRes = await handleRequest(
      makePost(`${BASE}/physics/mcp`, body, {
        "MCP-Protocol-Version": MCP_PROTOCOL_MODERN,
        "Mcp-Method": "initialize",
        "cf-connecting-ip": ip,
      }),
    );
    assert.equal(initRes.status, 200, `modern initialize id=${id} must return 200`);
    const initJson = (await initRes.json()) as { result: Record<string, unknown> };
    assert.equal(initJson.result.protocolVersion, MCP_PROTOCOL_LEGACY);
    assert.equal("resultType" in initJson.result, false);
    assert.equal("ttlMs" in initJson.result, false);
    assert.equal("cacheScope" in initJson.result, false);
  }

  // Negative controls: unversioned Mcp-Method mismatch and legacy 2025-11-25 + Mcp-Name stay 400 -32020
  const unversionedMismatch = await handleRequest(
    makePost(
      `${BASE}/physics/mcp`,
      { jsonrpc: "2.0", id: 106, method: "ping" },
      { "Mcp-Method": "evil/mismatch", "cf-connecting-ip": "203.0.113.106" },
    ),
  );
  assert.equal(unversionedMismatch.status, 400);
  assert.equal(((await unversionedMismatch.json()) as { error: { code: number } }).error.code, -32020);

  const legacyWithName = await handleRequest(
    makePost(
      `${BASE}/physics/mcp`,
      { jsonrpc: "2.0", id: 107, method: "ping" },
      {
        "MCP-Protocol-Version": MCP_PROTOCOL_LEGACY,
        "Mcp-Name": "analyze_route_gpx",
        "cf-connecting-ip": "203.0.113.107",
      },
    ),
  );
  assert.equal(legacyWithName.status, 400);
  assert.equal(((await legacyWithName.json()) as { error: { code: number } }).error.code, -32020);
});

test("Final polish regressions: monotonic caffeine split timing and throttled LRU sweep", () => {
  // Split-dose timing must be monotonically non-decreasing across 60..300 min (no 180->181 backward jump)
  let prevTiming = -1;
  for (let dur = 60; dur <= 300; dur++) {
    const plan = calculateFuelingPlan({
      durationMinutes: dur,
      weightKg: 80,
      includeCaffeine: true,
      caffeineSensitivity: "low",
    }).caffeinePlan;
    assert.ok(plan && plan.totalDoseMg > 200);
    assert.doesNotMatch(plan.timingNote, /too short/i);
    assert.ok(
      plan.timingMinute >= prevTiming,
      `Caffeine timingMinute jumped backwards at dur=${dur}: ${prevTiming} -> ${plan.timingMinute}`,
    );
    prevTiming = plan.timingMinute;
    if (dur === 165) assert.equal(plan.timingMinute, 45);
    if (dur === 180) assert.equal(plan.timingMinute, 60);
    if (dur === 181) assert.equal(plan.timingMinute, 61);
  }

  // Unique-IP flood at 10k bucket cap must stay fast (throttled full sweep) while preserving hot blocked keys
  const limiter = new EphemeralRateLimiter({ generalLimitPerMin: 2, globalBurstPerSec: 1_000_000 });
  const t0 = 1_767_000_000_000;
  assert.equal(limiter.check("hot-attacker", false, t0).allowed, true);
  assert.equal(limiter.check("hot-attacker", false, t0 + 1).allowed, true);
  assert.equal(limiter.check("hot-attacker", false, t0 + 2).allowed, false);

  for (let i = 0; i < 10_000; i++) {
    limiter.check(`seed-${i}`, false, t0 + 5);
  }
  const startMs = performance.now();
  for (let i = 0; i < 2_000; i++) {
    limiter.check("hot-attacker", false, t0 + 10);
    limiter.check(`flood-${i}`, false, t0 + 10);
  }
  const elapsedMs = performance.now() - startMs;
  assert.equal(limiter.check("hot-attacker", false, t0 + 15).allowed, false);
  assert.ok(elapsedMs < 150, `Expected throttled LRU sweep < 150 ms for 2k flood inserts, got ${elapsedMs.toFixed(1)} ms`);
});

test("hashClientIp with sharedSalt produces deterministic cross-isolate daily hashes and rotates at UTC midnight", async () => {
  const day1 = Date.parse("2026-12-27T12:00:00Z");
  const day1Later = Date.parse("2026-12-27T23:59:59Z");
  const day2 = Date.parse("2026-12-28T00:00:00Z");

  const h1 = await hashClientIp("203.0.113.42", day1, "test-salt-alpha");
  const h1b = await hashClientIp("203.0.113.42", day1Later, "test-salt-alpha");
  const h2 = await hashClientIp("203.0.113.42", day2, "test-salt-alpha");
  const hOtherSalt = await hashClientIp("203.0.113.42", day1, "test-salt-beta");
  const hOtherIp = await hashClientIp("203.0.113.43", day1, "test-salt-alpha");

  assert.match(h1, /^[0-9a-f]{32}$/);
  assert.equal(h1, h1b, "Same UTC day + sharedSalt must match across isolates");
  assert.notEqual(h1, h2, "Hash must rotate automatically at UTC midnight");
  assert.notEqual(h1, hOtherSalt, "Different sharedSalt must produce a different hash");
  assert.notEqual(h1, hOtherIp, "Different client IP must produce a different hash");
});

test("Phase A calibration fixes: no stale assumptionsUsed time, downsampled flag, climb metadata, routeQualityWarnings, fuelingEstimate parity, sensitivityHints", () => {
  // 1. Sparse 320-pt elevationProfile must report downsampled=false and no contradictory inter-climb route time
  const sparse320: Array<{ distanceKm: number; elevationM: number }> = [];
  for (let i = 0; i < 320; i++) {
    const d = (i / 319) * 100;
    const ele =
      d < 20
        ? 100
        : d < 30
          ? 100 + ((d - 20) / 10) * 600
          : d < 40
            ? 700 - ((d - 30) / 10) * 550
            : d < 65
              ? 150
              : d < 73
                ? 150 + ((d - 65) / 8) * 520
                : d < 85
                  ? 670 - ((d - 73) / 12) * 570
                  : 100;
    sparse320.push({ distanceKm: Math.round(d * 1000) / 1000, elevationM: Math.round(ele * 10) / 10 });
  }
  const cleanRes = analyzeRouteGpx({
    elevationProfile: sparse320,
    athlete: { ftpWatts: 280, weightKg: 72 },
    intent: "race",
    environment: { tempC: 18, humidityPct: 50 },
    choToleranceGPerH: 90,
  });
  assert.equal(cleanRes.routeSummary.rawPoints, 320);
  assert.equal(cleanRes.routeSummary.downsampled, false, "320 upsampled sparse points must NOT set downsampled=true");
  assert.equal(
    cleanRes.assumptionsUsed.some((a) => /estimatedTotalRouteTimeSec|taper to 25% CP/i.test(a)),
    false,
    "analyze_route_gpx must not emit stale optimizeClimbPacing inter-climb route time",
  );
  assert.deepEqual(cleanRes.routeQualityWarnings, []);
  assert.ok(cleanRes.climbs.length >= 2);
  for (const c of cleanRes.climbs) {
    assert.equal(c.endElevationM, c.startElevationM + c.gainM);
    assert.equal(c.workKj, Math.round((c.recommendedTargetW * c.recommendedTimeSec) / 1000));
    assert.equal(typeof c.startKm, "number");
    assert.equal(typeof c.endKm, "number");
    assert.ok((c.endKm as number) > (c.startKm as number));
  }

  // Dense >4,000-pt elevationProfile sets downsampled=true
  const dense5000 = Array.from({ length: 5000 }, (_, i) => ({
    distanceKm: Math.round((i / 4999) * 50 * 1000) / 1000,
    elevationM: 100 + Math.sin((i / 4999) * Math.PI) * 300,
  }));
  const denseRes = analyzeRouteGpx({
    elevationProfile: dense5000,
    athlete: { ftpWatts: 260, weightKg: 70 },
  });
  assert.equal(denseRes.routeSummary.rawPoints, 5000);
  assert.equal(denseRes.routeSummary.downsampled, true);

  // 2. optimizeClimbPacing climb metadata (optional startKm/endKm omitted when absent, populated when supplied)
  const flatClimb = optimizeClimbPacing({
    climbs: [{ name: "Solo Pass", lengthKm: 10, gainM: 700, startElevationM: 500 }],
    athlete: { ftpWatts: 270, weightKg: 70 },
    draftFactor: 0.75,
  });
  assert.equal(flatClimb.climbs[0].endElevationM, 1200);
  assert.equal(
    flatClimb.climbs[0].workKj,
    Math.round((flatClimb.climbs[0].recommendedTargetW * flatClimb.climbs[0].recommendedTimeSec) / 1000),
  );
  assert.equal("startKm" in flatClimb.climbs[0], false);
  assert.equal("endKm" in flatClimb.climbs[0], false);
  // Clarified sensitivityHints + draft comparison when draftFactor < 1.00
  for (const h of flatClimb.sensitivityHints) {
    assert.match(h.message, /^Climb-only delta:/);
  }
  const draftHint = flatClimb.sensitivityHints.find((h) => h.parameter === "draftFactor");
  assert.ok(draftHint, "Expected solo comparison hint when draftFactor=0.75");
  assert.equal(draftHint.alternativeTested, "1.00 (solo)");
  assert.ok(draftHint.timeDeltaSec > 0, `Riding solo vs 0.75 draft should add climb time, got ${draftHint.timeDeltaSec}s`);

  const kmClimb = optimizeClimbPacing({
    climbs: [{ name: "Mid Pass", lengthKm: 6, gainM: 420, startElevationM: 400, startKm: 25 }],
    athlete: { ftpWatts: 270, weightKg: 70 },
  });
  assert.equal(kmClimb.climbs[0].startKm, 25);
  assert.equal(kmClimb.climbs[0].endKm, 31);

  // 3. routeQualityWarnings: (a) >=1.0 km climb at >=15.0% avg gradient (switchback shortcut)
  const steepWall = analyzeRouteGpx({
    elevationProfile: [
      { distanceKm: 0, elevationM: 100 },
      { distanceKm: 5, elevationM: 100 },
      { distanceKm: 6.8, elevationM: 460 }, // 1.8 km @ 20%
      { distanceKm: 12, elevationM: 100 },
    ],
    athlete: { ftpWatts: 280, weightKg: 70 },
  });
  assert.ok(
    steepWall.routeQualityWarnings.some((w) => /15\.0%|switchback/i.test(w)),
    `Expected steep switchback warning, got ${JSON.stringify(steepWall.routeQualityWarnings)}`,
  );

  // 3. routeQualityWarnings: (b) DEM jitter (rawPositiveGain / smoothedGain > 1.6 with smoothedGain >= 200 m)
  const jitterPts: Array<{ distanceKm: number; elevationM: number }> = [];
  for (let i = 0; i <= 400; i++) {
    const d = (i / 400) * 20;
    const base = 200 + (i / 400) * 500;
    const noise = i % 2 === 0 ? 4 : -4; // +8 m every other step -> ~1600 m raw gain vs ~500 m smoothed
    jitterPts.push({ distanceKm: Math.round(d * 1000) / 1000, elevationM: Math.round((base + noise) * 10) / 10 });
  }
  const jitterRes = analyzeRouteGpx({
    elevationProfile: jitterPts,
    athlete: { ftpWatts: 280, weightKg: 70 },
  });
  assert.ok(
    jitterRes.routeQualityWarnings.some((w) => /jitter|1\.6x/i.test(w)),
    `Expected DEM jitter warning, got ${JSON.stringify(jitterRes.routeQualityWarnings)}`,
  );

  // Flat noisy profile (< 200 m smoothed gain) must NOT emit DEM jitter warning
  const flatNoisy: Array<{ distanceKm: number; elevationM: number }> = [];
  for (let i = 0; i <= 200; i++) {
    flatNoisy.push({ distanceKm: Math.round((i / 200) * 20 * 1000) / 1000, elevationM: 50 + (i % 2 === 0 ? 2 : -2) });
  }
  const flatNoisyRes = analyzeRouteGpx({
    elevationProfile: flatNoisy,
    athlete: { ftpWatts: 280, weightKg: 70 },
  });
  assert.equal(flatNoisyRes.routeQualityWarnings.length, 0);

  // 4. Harmonized fuelingEstimate exposes scenario, intensityFactor, eahSafetyCapMlPerH matching calculateFuelingPlan
  assert.ok(["recovery", "endurance", "tempo", "gran_fondo", "race"].includes(cleanRes.fuelingEstimate.scenario));
  assert.ok(cleanRes.fuelingEstimate.intensityFactor >= 0.4 && cleanRes.fuelingEstimate.intensityFactor <= 1.2);
  assert.ok(cleanRes.fuelingEstimate.eahSafetyCapMlPerH > 0 && cleanRes.fuelingEstimate.eahSafetyCapMlPerH <= 950);
  assert.ok(cleanRes.fuelingEstimate.fluidMlPerH <= cleanRes.fuelingEstimate.eahSafetyCapMlPerH);
  const crossCheck = calculateFuelingPlan({
    durationMinutes: cleanRes.fuelingEstimate.durationMinutes,
    scenario: cleanRes.fuelingEstimate.scenario,
    intensityFactor: cleanRes.fuelingEstimate.intensityFactor,
    weightKg: 72,
    choToleranceGPerH: 90,
    tempC: 18,
    humidityPct: 50,
    altitudeM: 256, // approximate check on scenario/IF parity using same inputs
  });
  assert.equal(crossCheck.scenario, cleanRes.fuelingEstimate.scenario);
  assert.equal(crossCheck.intensityFactor, cleanRes.fuelingEstimate.intensityFactor);
  assert.equal(crossCheck.choGPerH, cleanRes.fuelingEstimate.choGPerH);
  assert.equal(crossCheck.giDistressRisk.score, cleanRes.fuelingEstimate.giDistressRisk.score);
});

test("Phase B calibrated physics: rideContext enum, default draft + explicit precedence, technical descent caps, durability drift, VI/fueling coupling, recreational safety", () => {
  // 1. Prototype-chain, legacy colliding names & invalid rideContext rejection
  for (const badCtx of ["constructor", "toString", "pro_tour", "training", "granfondo", "race"]) {
    assert.throws(
      () =>
        executeToolCall("analyze_route_gpx", {
          elevationProfile: [
            { distanceKm: 0, elevationM: 100 },
            { distanceKm: 10, elevationM: 200 },
          ],
          athlete: { ftpWatts: 260, weightKg: 70 },
          rideContext: badCtx,
        }),
      InvalidParamsError,
    );
    assert.throws(
      () =>
        executeToolCall("optimize_climb_pacing", {
          lengthKm: 8,
          gainM: 500,
          athlete: { ftpWatts: 260, weightKg: 70 },
          rideContext: badCtx,
        }),
      InvalidParamsError,
    );
  }

  // 2. Schema check: draftFactor omits default so clients do not mask rideContext defaults
  for (const toolName of ["optimize_climb_pacing", "analyze_route_gpx"]) {
    const inSchema = JSON.parse(
      fs.readFileSync(path.join(APP_ROOT, "schemas", `${toolName}.input.schema.json`), "utf8"),
    ) as { properties: Record<string, Record<string, unknown>> };
    assert.equal("default" in inSchema.properties.draftFactor, false, `${toolName}.draftFactor must omit schema default`);
    assert.deepEqual(inSchema.properties.rideContext.enum, ["solo_training", "group_granfondo", "competitive_race"]);
    assert.equal(inSchema.properties.rideContext.default, "solo_training");
  }

  // 3. optimize_climb_pacing rideContext default drafting & explicit draftFactor precedence
  const pTrain = optimizeClimbPacing({
    climbs: [{ lengthKm: 12, gainM: 480, startElevationM: 200 }],
    athlete: { ftpWatts: 280, weightKg: 72 },
    intent: "race",
  });
  const pGf = optimizeClimbPacing({
    climbs: [{ lengthKm: 12, gainM: 480, startElevationM: 200 }],
    athlete: { ftpWatts: 280, weightKg: 72 },
    intent: "race",
    rideContext: "group_granfondo",
  });
  const pRace = optimizeClimbPacing({
    climbs: [{ lengthKm: 12, gainM: 480, startElevationM: 200 }],
    athlete: { ftpWatts: 280, weightKg: 72 },
    intent: "race",
    rideContext: "competitive_race",
  });
  const pGfExplicitDraft = optimizeClimbPacing({
    climbs: [{ lengthKm: 12, gainM: 480, startElevationM: 200 }],
    athlete: { ftpWatts: 280, weightKg: 72 },
    intent: "race",
    rideContext: "group_granfondo",
    draftFactor: 0.65,
  });
  const pTrainExplicitDraft = optimizeClimbPacing({
    climbs: [{ lengthKm: 12, gainM: 480, startElevationM: 200 }],
    athlete: { ftpWatts: 280, weightKg: 72 },
    intent: "race",
    rideContext: "solo_training",
    draftFactor: 0.65,
  });

  assert.equal(pTrain.rideContext, "solo_training");
  assert.equal(pGf.rideContext, "group_granfondo");
  assert.equal(pRace.rideContext, "competitive_race");
  assert.ok(pRace.totalTimeSec < pGf.totalTimeSec && pGf.totalTimeSec < pTrain.totalTimeSec);
  assert.equal(pGfExplicitDraft.totalTimeSec, pTrainExplicitDraft.totalTimeSec);
  assert.ok(pGfExplicitDraft.totalTimeSec < pGf.totalTimeSec);
  assert.ok(
    pGf.sensitivityHints.some((h) => h.parameter === "draftFactor" && h.alternativeTested === "1.00 (solo)"),
    "group_granfondo rideContext should emit solo comparison sensitivity hint",
  );

  // 4. Rolling 100 km route across solo_training / group_granfondo / competitive_race contexts
  const rolling100: Array<{ distanceKm: number; elevationM: number }> = [];
  for (let i = 0; i <= 250; i++) {
    const d = (i / 250) * 100;
    const ele =
      d < 20
        ? 100 + d * 2
        : d < 32
          ? 140 + ((d - 20) / 12) * 600
          : d < 42
            ? 740 - ((d - 32) / 10) * 620 // -6.2% descent
            : d < 65
              ? 120
              : d < 73
                ? 120 + ((d - 65) / 8) * 560
                : d < 82
                  ? 680 - ((d - 73) / 9) * 580 // -6.4% descent
                  : 100;
    rolling100.push({ distanceKm: Math.round(d * 1000) / 1000, elevationM: Math.round(ele * 10) / 10 });
  }

  const gTrain = analyzeRouteGpx({
    elevationProfile: rolling100,
    athlete: { ftpWatts: 300, weightKg: 72 },
    intent: "race",
    rideContext: "solo_training",
  });
  const gGf = analyzeRouteGpx({
    elevationProfile: rolling100,
    athlete: { ftpWatts: 300, weightKg: 72 },
    intent: "race",
    rideContext: "group_granfondo",
  });
  const gRace = analyzeRouteGpx({
    elevationProfile: rolling100,
    athlete: { ftpWatts: 300, weightKg: 72 },
    intent: "race",
    rideContext: "competitive_race",
  });

  assert.equal(gTrain.routeSummary.rideContext, "solo_training");
  assert.equal(gGf.routeSummary.rideContext, "group_granfondo");
  assert.equal(gRace.routeSummary.rideContext, "competitive_race");
  assert.ok(gRace.routeSummary.estimatedTotalTimeSec < gGf.routeSummary.estimatedTotalTimeSec);
  assert.ok(gGf.routeSummary.estimatedTotalTimeSec < gTrain.routeSummary.estimatedTotalTimeSec);
  const raceMeanW = (gRace.routeSummary.estimatedWorkKj * 1000) / gRace.routeSummary.estimatedTotalTimeSec;
  const gfMeanW = (gGf.routeSummary.estimatedWorkKj * 1000) / gGf.routeSummary.estimatedTotalTimeSec;
  const trainMeanW = (gTrain.routeSummary.estimatedWorkKj * 1000) / gTrain.routeSummary.estimatedTotalTimeSec;
  assert.ok(raceMeanW > gfMeanW && gfMeanW > trainMeanW, `Expected mean W ordering race(${raceMeanW.toFixed(1)}) > gf(${gfMeanW.toFixed(1)}) > train(${trainMeanW.toFixed(1)})`);
  const gTrainSameDraft = analyzeRouteGpx({
    elevationProfile: rolling100,
    athlete: { ftpWatts: 300, weightKg: 72 },
    intent: "race",
    rideContext: "solo_training",
    draftFactor: 0.75,
  });
  assert.ok(
    gRace.routeSummary.estimatedWorkKj > gTrainSameDraft.routeSummary.estimatedWorkKj,
    `At matched draftFactor=0.75, competitive_race work (${gRace.routeSummary.estimatedWorkKj} kJ) must exceed solo_training (${gTrainSameDraft.routeSummary.estimatedWorkKj} kJ)`,
  );
  assert.ok(gRace.fuelingEstimate.intensityFactor >= gGf.fuelingEstimate.intensityFactor);

  // Fueling scenario mapping across contexts & intents
  assert.equal(gTrain.fuelingEstimate.scenario, "race");
  assert.equal(gGf.fuelingEstimate.scenario, "gran_fondo");
  assert.equal(gRace.fuelingEstimate.scenario, "race");
  assert.equal(
    analyzeRouteGpx({
      elevationProfile: rolling100,
      athlete: { ftpWatts: 300, weightKg: 72 },
      intent: "comfort",
      rideContext: "group_granfondo",
    }).fuelingEstimate.scenario,
    "endurance",
  );
  assert.equal(
    analyzeRouteGpx({
      elevationProfile: rolling100,
      athlete: { ftpWatts: 300, weightKg: 72 },
      intent: "comfort",
      rideContext: "competitive_race",
    }).fuelingEstimate.scenario,
    "gran_fondo",
  );

  // 5. Steep -8% technical descent speed caps (solo_training <=43, group_granfondo <=49, competitive_race <=52.5 km/h)
  const steepDescent = [
    { distanceKm: 0, elevationM: 1000 },
    { distanceKm: 10, elevationM: 200 },
  ];
  const dTrain = analyzeRouteGpx({
    elevationProfile: steepDescent,
    athlete: { ftpWatts: 300, weightKg: 75 },
    intent: "race",
    rideContext: "solo_training",
  });
  const dGf = analyzeRouteGpx({
    elevationProfile: steepDescent,
    athlete: { ftpWatts: 300, weightKg: 75 },
    intent: "race",
    rideContext: "group_granfondo",
  });
  const dRace = analyzeRouteGpx({
    elevationProfile: steepDescent,
    athlete: { ftpWatts: 300, weightKg: 75 },
    intent: "race",
    rideContext: "competitive_race",
  });
  assert.ok(dTrain.routeSummary.estimatedAvgSpeedKmh <= 43.1, `solo_training steep descent too fast: ${dTrain.routeSummary.estimatedAvgSpeedKmh}`);
  assert.ok(dGf.routeSummary.estimatedAvgSpeedKmh <= 49.1, `group_granfondo steep descent too fast: ${dGf.routeSummary.estimatedAvgSpeedKmh}`);
  assert.ok(dRace.routeSummary.estimatedAvgSpeedKmh <= 52.6, `competitive_race steep descent too fast: ${dRace.routeSummary.estimatedAvgSpeedKmh}`);
  assert.ok(dTrain.routeSummary.estimatedAvgSpeedKmh < dGf.routeSummary.estimatedAvgSpeedKmh);
  assert.ok(dGf.routeSummary.estimatedAvgSpeedKmh < dRace.routeSummary.estimatedAvgSpeedKmh);

  // 6. Cumulative durability drift on >2h flat ride reduces average power slightly vs <2h ride
  const shortFlat = analyzeRouteGpx({
    elevationProfile: [{ distanceKm: 0, elevationM: 50 }, { distanceKm: 40, elevationM: 50 }],
    athlete: { ftpWatts: 250, weightKg: 72 },
    intent: "tempo",
    rideContext: "solo_training",
  });
  const longFlat = analyzeRouteGpx({
    elevationProfile: [{ distanceKm: 0, elevationM: 50 }, { distanceKm: 200, elevationM: 50 }],
    athlete: { ftpWatts: 250, weightKg: 72 },
    intent: "tempo",
    rideContext: "solo_training",
  });
  const shortMeanW = (shortFlat.routeSummary.estimatedWorkKj * 1000) / shortFlat.routeSummary.estimatedTotalTimeSec;
  const longMeanW = (longFlat.routeSummary.estimatedWorkKj * 1000) / longFlat.routeSummary.estimatedTotalTimeSec;
  assert.ok(longMeanW < shortMeanW, `Expected >2h durability drift (${longMeanW.toFixed(1)} W < ${shortMeanW.toFixed(1)} W)`);

  // 7. Recreational cyclist sanity guardrails (220 W / 75 kg, 2.93 W/kg)
  const recFlat = analyzeRouteGpx({
    elevationProfile: [{ distanceKm: 0, elevationM: 50 }, { distanceKm: 80, elevationM: 50 }],
    athlete: { ftpWatts: 220, weightKg: 75 },
    intent: "comfort",
    rideContext: "solo_training",
    choToleranceGPerH: 65,
  });
  assert.ok(recFlat.routeSummary.estimatedAvgSpeedKmh >= 24 && recFlat.routeSummary.estimatedAvgSpeedKmh <= 31);
  assert.ok(recFlat.fuelingEstimate.intensityFactor >= 0.5 && recFlat.fuelingEstimate.intensityFactor <= 0.6);
  assert.ok(recFlat.fuelingEstimate.fluidMlPerH <= recFlat.fuelingEstimate.eahSafetyCapMlPerH);

  const recGf = analyzeRouteGpx({
    elevationProfile: rolling100,
    athlete: { ftpWatts: 220, weightKg: 75 },
    intent: "tempo",
    rideContext: "group_granfondo",
    choToleranceGPerH: 65,
  });
  assert.ok(recGf.routeSummary.estimatedAvgSpeedKmh >= 22 && recGf.routeSummary.estimatedAvgSpeedKmh <= 32);
  assert.ok(recGf.fuelingEstimate.intensityFactor >= 0.65 && recGf.fuelingEstimate.intensityFactor <= 0.85);
  assert.ok(recGf.fuelingEstimate.fluidMlPerH <= recGf.fuelingEstimate.eahSafetyCapMlPerH);
});

test("v1.1.1 physics & fueling upgrades: allometric CdA (#7), climb draft taper (#4), inter-climb transition, GI cap fix, and neutral steep-wall warning (#11)", () => {
  // 1. Allometric CdA scaling anchored at 70 kg with 0 s parity to climb_vam & explicit cdaM2 bypass
  assert.equal(computeAllometricCdaScale(70), 1);
  assert.equal(computeAllometricCdaScale(35), 0.85);
  assert.equal(computeAllometricCdaScale(130), 1.18);

  const phys54 = resolvePhysics({ riderWeightKg: 54 });
  const phys70 = resolvePhysics({ riderWeightKg: 70 });
  const phys90 = resolvePhysics({ riderWeightKg: 90 });
  assert.equal(phys54.cdaM2, 0.288);
  assert.equal(phys70.cdaM2, 0.32);
  assert.equal(phys90.cdaM2, 0.354);

  // Explicit cdaM2 bypasses allometric scaling 100%
  const explicit54 = resolvePhysics({ equipment: { cdaM2: 0.32 }, riderWeightKg: 54 });
  const explicit90 = resolvePhysics({ equipment: { cdaM2: 0.32 }, riderWeightKg: 90 });
  assert.equal(explicit54.cdaM2, 0.32);
  assert.equal(explicit90.cdaM2, 0.32);

  // Exact 0 s climb_vam <-> optimizeClimbPacing parity across 54 / 70 / 90 kg
  for (const wKg of [54, 70, 90]) {
    const pace = optimizeClimbPacing({
      climbs: [{ lengthKm: 10, gainM: 700, startElevationM: 500 }],
      athlete: { ftpWatts: 260, weightKg: wKg },
      equipment: { bikeProfile: "race_road_drops" },
      intent: "race",
    });
    const targetW = pace.climbs[0].recommendedTargetW;
    const vam = calculateCyclingPhysiology({
      mode: "climb_vam",
      lengthKm: 10,
      gainM: 700,
      startElevationM: 500,
      powerWatts: targetW,
      weightKg: wKg,
      bikeProfile: "race_road_drops",
    });
    assert.equal(
      vam.result.timeSeconds,
      pace.climbs[0].recommendedTimeSec,
      `climb_vam parity drift at ${wKg} kg`,
    );
  }

  // Light 54 kg rider pro_aero_road sensitivityHint stays faster (negative delta)
  const lightPace = optimizeClimbPacing({
    climbs: [{ lengthKm: 12, gainM: 480, startElevationM: 200 }],
    athlete: { ftpWatts: 240, weightKg: 54 },
    intent: "race",
  });
  const aeroHint = lightPace.sensitivityHints.find((h) => h.parameter === "bikeProfile");
  assert.ok(aeroHint && aeroHint.timeDeltaSec < 0, `54 kg rider pro_aero_road must save time, got ${JSON.stringify(aeroHint)}`);

  // 2. Gradient-relaxed climb drafting (#4): implicit rideContext tapers to 1.00 at >=6.5%, explicit draftFactor stays unrelaxed
  const steepSolo = optimizeClimbPacing({
    climbs: [{ lengthKm: 10, gainM: 800, startElevationM: 500 }],
    athlete: { ftpWatts: 280, weightKg: 70 },
    intent: "race",
    rideContext: "solo_training",
  });
  const steepRaceImplicit = optimizeClimbPacing({
    climbs: [{ lengthKm: 10, gainM: 800, startElevationM: 500 }],
    athlete: { ftpWatts: 280, weightKg: 70 },
    intent: "race",
    rideContext: "competitive_race",
  });
  const steepExplicitDraft = optimizeClimbPacing({
    climbs: [{ lengthKm: 10, gainM: 800, startElevationM: 500 }],
    athlete: { ftpWatts: 280, weightKg: 70 },
    intent: "race",
    rideContext: "competitive_race",
    draftFactor: 0.75,
  });
  assert.equal(
    steepRaceImplicit.totalTimeSec,
    steepSolo.totalTimeSec,
    "Implicit competitive_race draft must taper to 1.00 solo on an 8% climb",
  );
  assert.ok(
    steepExplicitDraft.totalTimeSec < steepSolo.totalTimeSec,
    "Explicit draftFactor=0.75 must remain unrelaxed even on an 8% climb",
  );

  // README Stelvio (7.44%, 70 kg, 280 W, 16°C, 55% RH) keeps exact -70 s explicit small-group sensitivity hint
  const stelvio = optimizeClimbPacing({
    climbs: [{ name: "Passo dello Stelvio (Prato)", lengthKm: 24.3, gainM: 1808, startElevationM: 950 }],
    athlete: { ftpWatts: 280, weightKg: 70 },
    intent: "race",
    environment: { tempC: 16, humidityPct: 55 },
    equipment: { bikeProfile: "race_road_drops", roadSurface: "standard_road_tarmac" },
  });
  const stelvioDraft = stelvio.sensitivityHints.find((h) => h.parameter === "draftFactor");
  assert.ok(stelvioDraft && stelvioDraft.timeDeltaSec === -70, `Stelvio draft hint drifted: ${JSON.stringify(stelvioDraft)}`);

  // 3. computeInterClimbTransition harmonizes intent & rideContext for totalDistanceKm non-climb estimate
  const nonClimbComfort = optimizeClimbPacing({
    climbs: [{ lengthKm: 10, gainM: 700, startElevationM: 400 }],
    athlete: { ftpWatts: 280, weightKg: 72 },
    intent: "comfort",
    rideContext: "solo_training",
    totalDistanceKm: 100,
  });
  const nonClimbRaceSolo = optimizeClimbPacing({
    climbs: [{ lengthKm: 10, gainM: 700, startElevationM: 400 }],
    athlete: { ftpWatts: 280, weightKg: 72 },
    intent: "race",
    rideContext: "solo_training",
    totalDistanceKm: 100,
  });
  const nonClimbRacePack = optimizeClimbPacing({
    climbs: [{ lengthKm: 10, gainM: 700, startElevationM: 400 }],
    athlete: { ftpWatts: 280, weightKg: 72 },
    intent: "race",
    rideContext: "competitive_race",
    totalDistanceKm: 100,
  });
  assert.ok(
    (nonClimbComfort.estimatedNonClimbTimeSec ?? 0) > (nonClimbRaceSolo.estimatedNonClimbTimeSec ?? 0),
    "comfort intent must yield slower non-climb transition than race intent",
  );
  assert.ok(
    (nonClimbRaceSolo.estimatedNonClimbTimeSec ?? 0) > (nonClimbRacePack.estimatedNonClimbTimeSec ?? 0),
    "competitive_race context must yield faster non-climb transition than solo_training",
  );

  // 4. giDistressRisk capped-tolerance fix: 75 kg 4h temperate IF=0.77 tol=65 stays moderate (<60; was 68 high before fix), hot 30C hits high
  const giTemperate = calculateFuelingPlan({
    durationMinutes: 240,
    scenario: "gran_fondo",
    intensityFactor: 0.77,
    weightKg: 75,
    choToleranceGPerH: 65,
    tempC: 18,
    humidityPct: 50,
  });
  const giHot = calculateFuelingPlan({
    durationMinutes: 240,
    scenario: "gran_fondo",
    intensityFactor: 0.77,
    weightKg: 75,
    choToleranceGPerH: 65,
    tempC: 30,
    humidityPct: 75,
  });
  assert.equal(giTemperate.giDistressRisk.level, "moderate", `Expected moderate GI risk at 18C, got ${JSON.stringify(giTemperate.giDistressRisk)}`);
  assert.ok(giTemperate.giDistressRisk.score < 60);
  assert.equal(giHot.giDistressRisk.level, "high", `Expected high GI risk at 30C, got ${JSON.stringify(giHot.giDistressRisk)}`);
  assert.ok(giHot.giDistressRisk.score >= 60);

  // 5. #11 Neutral steep-wall warning mentions both genuine extreme paved walls and GPX switchback shortcuts
  const wallRes = analyzeRouteGpx({
    elevationProfile: [
      { distanceKm: 0, elevationM: 100 },
      { distanceKm: 5, elevationM: 100 },
      { distanceKm: 6.8, elevationM: 460 },
      { distanceKm: 12, elevationM: 100 },
    ],
    athlete: { ftpWatts: 280, weightKg: 70 },
  });
  assert.ok(
    wallRes.routeQualityWarnings.some((w) => /paved wall|Sormano|Angliru/i.test(w) && /switchback/i.test(w)),
    `Expected neutral wall + switchback warning, got ${JSON.stringify(wallRes.routeQualityWarnings)}`,
  );

  // 6. analyzeRouteGpx exposes estimatedAvgPowerW, forwards it into cool-weather sweat modeling, and emits >30 km constant-headwind note once
  const hilly100 = [
    { distanceKm: 0, elevationM: 200 },
    { distanceKm: 25, elevationM: 200 },
    { distanceKm: 35, elevationM: 700 },
    { distanceKm: 50, elevationM: 200 },
    { distanceKm: 70, elevationM: 200 },
    { distanceKm: 80, elevationM: 700 },
    { distanceKm: 100, elevationM: 200 },
  ];
  const strongCold = analyzeRouteGpx({
    elevationProfile: hilly100,
    athlete: { ftpWatts: 360, weightKg: 74 },
    intent: "comfort",
    rideContext: "solo_training",
    environment: { tempC: 5.5, windMs: 1.5, windYawDeg: 0 },
  });
  const easyCold = analyzeRouteGpx({
    elevationProfile: hilly100,
    athlete: { ftpWatts: 180, weightKg: 74 },
    intent: "comfort",
    rideContext: "solo_training",
    environment: { tempC: 5.5, windMs: 0 },
  });
  assert.ok(
    Math.abs(
      strongCold.routeSummary.estimatedAvgPowerW -
        Math.round((strongCold.routeSummary.estimatedWorkKj * 1000) / strongCold.routeSummary.estimatedTotalTimeSec),
    ) <= 1,
  );
  assert.ok(
    strongCold.fuelingEstimate.fluidMlPerH > easyCold.fuelingEstimate.fluidMlPerH,
    `360 W rider (${strongCold.fuelingEstimate.fluidMlPerH} mL/h) must exceed 180 W rider (${easyCold.fuelingEstimate.fluidMlPerH} mL/h) at 5.5 C via metabolic-heat sweat model`,
  );
  const headwindNotes = strongCold.assumptionsUsed.filter((a) =>
    a.includes("applied as a constant headwind across the entire route"),
  );
  assert.equal(headwindNotes.length, 1, "Expected exactly one >30 km constant-headwind assumption note");
  assert.equal(
    easyCold.assumptionsUsed.some((a) => a.includes("applied as a constant headwind across the entire route")),
    false,
  );
});

