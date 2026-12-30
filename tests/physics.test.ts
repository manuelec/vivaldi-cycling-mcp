import test from "node:test";
import assert from "node:assert/strict";
import {
  calculateAirDensity,
  calculateAltitudePowerFactor,
  calculateHeatPowerFactor,
  calculatePowerFromSpeed,
  computeClimbTimeAtConstantPower,
  dpOptimizePartial,
  optimizeClimbPacing,
  resolvePhysics,
  solveVelocityFromPower,
} from "../src/physics.ts";
import { executeToolCall, InvalidParamsError } from "../src/tools.ts";
import { analyzeRouteGpx } from "../src/gpxParser.ts";
import { BIKE_PROFILES, DP_MIN_WPRIME_J, DRAFT_FACTOR, ROAD_SURFACE_CRR } from "../src/types.ts";

test("exact sin/cos grade math diverges from small-angle approximation on steep gradients", () => {
  const massKg = 80;
  const speedMs = 2.5;
  const p20 = calculatePowerFromSpeed({
    speedMs,
    cdaM2: 0.32,
    crr: 0.0035,
    windMs: 0,
    gradePct: 20,
    totalMassKg: massKg,
    tempC: 18,
    altitudeM: 0,
    drivetrainEff: 0.97,
  });
  const theta = Math.atan(0.2);
  const rho = calculateAirDensity(18, 0);
  const expectedWheel =
    (massKg * 9.81 * Math.sin(theta) +
      massKg * 9.81 * Math.cos(theta) * 0.0035 +
      0.5 * 0.32 * rho * speedMs * speedMs) *
    speedMs;
  const expectedPedal = expectedWheel / 0.97;
  assert.ok(Math.abs(p20 - expectedPedal) < 0.01, `expected ${expectedPedal}, got ${p20}`);

  const solvedV = solveVelocityFromPower({
    cdaM2: 0.32,
    crr: 0.0035,
    windMs: 0,
    gradePct: 20,
    totalMassKg: massKg,
    powerW: expectedPedal,
    tempC: 18,
    altitudeM: 0,
    drivetrainEff: 0.97,
  });
  assert.ok(Math.abs(solvedV - speedMs) < 0.01, `round-trip velocity ${solvedV} vs ${speedMs}`);
});

test("solveVelocityFromPower handles steep descents and strong tailwinds without collapsing to 0.1 m/s", () => {
  const base = {
    cdaM2: 0.32,
    crr: 0.0035,
    totalMassKg: 78,
    tempC: 18,
    altitudeM: 0,
    drivetrainEff: 0.97,
  };
  const v5 = solveVelocityFromPower({ ...base, windMs: 0, gradePct: -5, powerW: 0 });
  const v10 = solveVelocityFromPower({ ...base, windMs: 0, gradePct: -10, powerW: 250 });
  const v15 = solveVelocityFromPower({ ...base, windMs: 0, gradePct: -15, powerW: 0 });
  const v30 = solveVelocityFromPower({ ...base, windMs: 0, gradePct: -30, powerW: 250 });
  const vTailwind = solveVelocityFromPower({ ...base, windMs: -20, gradePct: -5, powerW: 250 });

  assert.ok(v5 > 10, `expected -5% coasting > 10 m/s, got ${v5}`);
  assert.ok(v10 > v5, `expected -10% (${v10}) > -5% (${v5})`);
  assert.ok(v15 > v10, `expected -15% (${v15}) > -10% (${v10})`);
  assert.ok(v30 > v15, `expected -30% (${v30}) > -15% (${v15})`);
  assert.ok(vTailwind > 25, `expected -5% with -20 m/s tailwind > 25 m/s, got ${vTailwind}`);
});

test("humid air density uses ambient temp AT altitude (no double lapse rate) and honors QFE", () => {
  const rhoDry = calculateAirDensity(20, 2000, { humidityPct: 0 });
  const rhoHumid = calculateAirDensity(20, 2000, { humidityPct: 100 });
  const rhoCold = calculateAirDensity(5, 2000, { humidityPct: 0 });
  const rhoSea = calculateAirDensity(20, 0, { humidityPct: 50 });

  assert.ok(rhoDry < rhoSea, "2000 m must be less dense than sea level");
  assert.ok(rhoHumid < rhoDry, "humid air must be less dense than dry air at same T and P");
  assert.ok(rhoCold > rhoDry, "colder ambient air at 2000 m must be denser than warmer air");
  assert.ok(rhoDry > 0.92 && rhoDry < 0.97, `unexpected rhoDry at 20°C/2000m: ${rhoDry}`);

  const rhoLowQfe = calculateAirDensity(20, 2000, { barometricPressureHpa: 760 });
  const rhoHighQfe = calculateAirDensity(20, 2000, { barometricPressureHpa: 820 });
  assert.ok(rhoLowQfe < rhoHighQfe, "lower barometric pressure must reduce air density");
});

test("dpOptimizePartial honors explicit altitudeOverrideM", () => {
  const points = [
    { distanceKm: 0, elevationM: 0, gradientPct: 4 },
    { distanceKm: 1, elevationM: 40, gradientPct: 4 },
    { distanceKm: 2, elevationM: 80, gradientPct: 4 },
    { distanceKm: 3, elevationM: 120, gradientPct: 4 },
  ];
  const baseParams = {
    cp: 280,
    wPrimeJ: 20_000,
    totalMassKg: 78,
    cdaM2: 0.32,
    crr: 0.0035,
    tempC: 18,
    windMs: 0,
    humidityPct: 50,
    barometricPressureHpa: null,
    drivetrainEff: 0.97,
    draftFactor: 1.0,
    minWPrimeJ: 2_000,
  };
  const sea = dpOptimizePartial(points, { ...baseParams, altitudeOverrideM: 0 });
  const high = dpOptimizePartial(points, { ...baseParams, altitudeOverrideM: 2500 });
  assert.ok(sea && high, "DP must produce feasible solutions");
  assert.ok(
    high.totalTime < sea.totalTime,
    `expected high-altitude aero time (${high.totalTime}) < sea-level (${sea.totalTime})`,
  );
});

test("identical (gainM, lengthKm) climbs get unique index and distinct late-race targets", () => {
  const res = optimizeClimbPacing({
    climbs: [
      { name: "First Identical", lengthKm: 5, gainM: 400, startElevationM: 500, startKm: 10 },
      { name: "Second Identical", lengthKm: 5, gainM: 400, startElevationM: 500, startKm: 40 },
      { name: "Third Identical", lengthKm: 5, gainM: 400, startElevationM: 500, startKm: 70 },
    ],
    athlete: { ftpWatts: 260, weightKg: 70 },
    intent: "race",
  });
  assert.equal(res.climbs.length, 3);
  assert.deepEqual(res.climbs.map((c) => c.index), [1, 2, 3]);
  assert.ok(res.climbs[2].heuristicTargetW < res.climbs[0].heuristicTargetW);
  assert.ok(res.climbs[2].efforts.tempo.targetPowerW < res.climbs[0].efforts.tempo.targetPowerW);
});

test("DP W' rounding leak FIXED: Rolling25, Barbotto, and Stelvio never exceed usable 18,000 J budget or dip below 2,000 J", () => {
  const benchmarks = [
    { name: "Rolling25", lengthKm: 25, gainM: 250, startElevationM: 100 },
    { name: "Barbotto", lengthKm: 5.5, gainM: 380, startElevationM: 120 },
    { name: "Stelvio", lengthKm: 21.5, gainM: 1550, startElevationM: 1200 },
  ];
  for (const climb of benchmarks) {
    const res = optimizeClimbPacing({
      climbs: [climb],
      athlete: { ftpWatts: 260, weightKg: 72, cpWatts: 247, wPrimeJ: 20_000 },
      intent: "max_effort",
      applyAltitudePhysiology: false,
      applyHeatPenalty: false,
    });
    const me = res.climbs[0].efforts.max_effort;
    const rr = res.climbs[0].raceReserve.max_effort;
    assert.ok(me && rr, `${climb.name} max_effort should be feasible`);
    assert.ok(
      me.wPrimeUsageJ <= 18_000,
      `${climb.name}: wPrimeUsageJ (${me.wPrimeUsageJ}) exceeded usable 18,000 J`,
    );
    assert.ok(
      rr.wPrimeAfterJ >= DP_MIN_WPRIME_J,
      `${climb.name}: wPrimeAfterJ (${rr.wPrimeAfterJ}) dipped below ${DP_MIN_WPRIME_J} J`,
    );
    assert.ok(
      Math.abs((rr.wPrimeStartJ - rr.wPrimeAfterJ) - me.wPrimeUsageJ) <= 2,
      `${climb.name}: reserve delta (${rr.wPrimeStartJ - rr.wPrimeAfterJ}) != reported usage (${me.wPrimeUsageJ})`,
    );
  }

  // Multi-climb Loop reconciliation (Pass 2 DP start === Pass 3 raceReserve.max_effort start)
  const loopRes = optimizeClimbPacing({
    climbs: [
      { name: "Loop 1", lengthKm: 2, gainM: 160, startElevationM: 200 },
      { name: "Loop 2", lengthKm: 2, gainM: 160, startElevationM: 200 },
      { name: "Loop 3", lengthKm: 2, gainM: 160, startElevationM: 200 },
    ],
    athlete: { ftpWatts: 260, weightKg: 72, cpWatts: 247, wPrimeJ: 20_000 },
    intent: "max_effort",
    applyAltitudePhysiology: false,
    applyHeatPenalty: false,
  });
  for (const c of loopRes.climbs) {
    assert.ok(c.efforts.max_effort && c.raceReserve.max_effort);
    const delta = c.raceReserve.max_effort.wPrimeStartJ - c.raceReserve.max_effort.wPrimeAfterJ;
    assert.ok(
      Math.abs(delta - c.efforts.max_effort.wPrimeUsageJ) <= 2,
      `${c.name}: delta ${delta} != usage ${c.efforts.max_effort.wPrimeUsageJ}`,
    );
    assert.ok(c.raceReserve.max_effort.wPrimeAfterJ >= DP_MIN_WPRIME_J);
  }
});

test("H1 FIXED: Object.hasOwn rejects prototype-chain keys like 'constructor' in physics & tools", () => {
  assert.throws(
    () => resolvePhysics({ equipment: { bikeProfile: "constructor" as never } }),
    RangeError,
  );
  assert.throws(
    () => resolvePhysics({ equipment: { roadSurface: "constructor" as never } }),
    RangeError,
  );
  assert.throws(
    () => resolvePhysics({ equipment: { roadSurface: "hasOwnProperty" as never } }),
    RangeError,
  );
  assert.throws(
    () =>
      executeToolCall("optimize_climb_pacing", {
        lengthKm: 10,
        gainM: 700,
        athlete: { ftpWatts: 250, weightKg: 70 },
        equipment: { bikeProfile: "constructor" },
      }),
    InvalidParamsError,
  );
  assert.throws(
    () =>
      executeToolCall("optimize_climb_pacing", {
        lengthKm: 10,
        gainM: 700,
        athlete: { ftpWatts: 250, weightKg: 70 },
        equipment: { roadSurface: "constructor" },
      }),
    InvalidParamsError,
  );
});

test("direct module input guards reject Infinity, NaN, empty climbs, and invalid climb time params", () => {
  const phys = resolvePhysics({});
  assert.throws(
    () => computeClimbTimeAtConstantPower({ lengthKm: Infinity, avgGradientPct: 7, gainM: 700 }, 250, 78, phys),
    RangeError,
  );
  assert.throws(
    () => computeClimbTimeAtConstantPower({ lengthKm: 10, avgGradientPct: 7, gainM: 700 }, 0, 78, phys),
    RangeError,
  );
  assert.throws(
    () => optimizeClimbPacing({ climbs: [], athlete: { ftpWatts: 260, weightKg: 70 } }),
    RangeError,
  );
  assert.throws(
    () => optimizeClimbPacing({ climbs: [{ lengthKm: NaN, gainM: 500 }], athlete: { ftpWatts: 260, weightKg: 70 } }),
    RangeError,
  );
  assert.throws(
    () => optimizeClimbPacing({ climbs: [{ lengthKm: 5, gainM: -400 }], athlete: { ftpWatts: 260, weightKg: 70 } }),
    RangeError,
  );
  assert.throws(
    () => optimizeClimbPacing({ climbs: [{ lengthKm: 5, gainM: 400 }], athlete: { ftpWatts: 0, weightKg: 70 } }),
    RangeError,
  );
});

test("altitude physiology & heat penalty toggles, sensitivity hints gating, presets, and effort ordering", () => {
  const withPhys = optimizeClimbPacing({
    climbs: [{ lengthKm: 10, gainM: 800, startElevationM: 1800 }],
    athlete: { ftpWatts: 280, weightKg: 70 },
    environment: { tempC: 32, altitudeM: 2200, humidityPct: 70 },
  });
  const withoutPhys = optimizeClimbPacing({
    climbs: [{ lengthKm: 10, gainM: 800, startElevationM: 1800 }],
    athlete: { ftpWatts: 280, weightKg: 70 },
    environment: { tempC: 32, altitudeM: 2200, humidityPct: 70 },
    applyAltitudePhysiology: false,
    applyHeatPenalty: false,
  });

  assert.ok(withPhys.climbs[0].effectiveCpW < withoutPhys.climbs[0].effectiveCpW);
  assert.ok(withPhys.totalTimeSec > withoutPhys.totalTimeSec);
  assert.ok(calculateAltitudePowerFactor(2000, true) > calculateAltitudePowerFactor(2000, false));
  assert.ok(calculateHeatPowerFactor(34, 70) < 1.0);
  assert.equal(calculateHeatPowerFactor(18, 50), 1.0);

  // Heat sensitivity hint must NOT appear when applyHeatPenalty is false
  const noHeatHint = optimizeClimbPacing({
    climbs: [{ lengthKm: 10, gainM: 700 }],
    athlete: { ftpWatts: 260, weightKg: 72 },
    applyHeatPenalty: false,
  });
  assert.equal(
    noHeatHint.sensitivityHints.some((h) => h.parameter === "tempC"),
    false,
    "tempC heat penalty hint must be omitted when applyHeatPenalty=false",
  );

  const aero = optimizeClimbPacing({
    climbs: [{ lengthKm: 15, gainM: 300 }],
    athlete: { ftpWatts: 280, weightKg: 70 },
    equipment: { bikeProfile: "pro_aero_road", roadSurface: "smooth_race_tarmac" },
    draftFactor: DRAFT_FACTOR.peloton,
  });
  const roughSolo = optimizeClimbPacing({
    climbs: [{ lengthKm: 15, gainM: 300 }],
    athlete: { ftpWatts: 280, weightKg: 70 },
    equipment: { bikeProfile: "gravel_upright", roadSurface: "rough_gravel" },
    draftFactor: DRAFT_FACTOR.solo,
  });
  assert.ok(aero.totalTimeSec < roughSolo.totalTimeSec);
  assert.ok(BIKE_PROFILES.pro_aero_road.cdaM2 < BIKE_PROFILES.gravel_upright.cdaM2);
  assert.ok(ROAD_SURFACE_CRR.smooth_race_tarmac < ROAD_SURFACE_CRR.rough_gravel);

  const def = optimizeClimbPacing({
    climbs: [{ lengthKm: 10, gainM: 700 }],
    athlete: { ftpWatts: 260, weightKg: 72 },
  });
  assert.ok(def.defaultsApplied.length > 0);
  assert.ok(def.sensitivityHints.length >= 2);
  assert.match(def.safetyDisclaimer.en, /hyponatremia/i);
  assert.match(def.safetyDisclaimer.it, /iponatriemia/i);

  const e = def.climbs[0].efforts;
  assert.ok(e.comfort.targetPowerW < e.tempo.targetPowerW);
  assert.ok(e.tempo.targetPowerW < e.race.targetPowerW);
  if (e.max_effort) assert.ok(e.race.targetPowerW < e.max_effort.targetPowerW);
});

test("optimizeClimbPacing returns identical climb effort tiers and raceReserve across all intent values (single-call equivalence)", () => {
  const intents = ["comfort", "tempo", "race", "max_effort"] as const;
  const results = intents.map((intent) =>
    optimizeClimbPacing({
      climbs: [{ name: "Passo dello Stelvio", lengthKm: 24.6, gainM: 1840, startElevationM: 918 }],
      athlete: { ftpWatts: 250, weightKg: 75 },
      intent,
      rideContext: "solo_training",
      applyAltitudePhysiology: true,
    }),
  );

  const baseline = results[0].climbs[0];
  for (let i = 1; i < results.length; i++) {
    const current = results[i].climbs[0];
    for (const tier of intents) {
      const baseEffort = baseline.efforts[tier];
      const currEffort = current.efforts[tier];
      assert.ok(baseEffort && currEffort, `Expected tier '${tier}' to be populated for intent '${intents[i]}'`);
      assert.equal(currEffort.targetPowerW, baseEffort.targetPowerW);
      assert.equal(currEffort.targetWkg, baseEffort.targetWkg);
      assert.equal(currEffort.percentFtp, baseEffort.percentFtp);
      assert.equal(currEffort.percentCp, baseEffort.percentCp);
      assert.equal(currEffort.timeSeconds, baseEffort.timeSeconds);
      assert.equal(currEffort.timeLabel, baseEffort.timeLabel);
      assert.deepEqual(current.raceReserve[tier], baseline.raceReserve[tier]);
    }
  }
});

test("context-aware solo_training climb tiers (65-75% CP comfort, 76-87% CP tempo) and >30 km constant-headwind note", () => {
  const climbs = [
    { name: "Short Roller", lengthKm: 2.9, gainM: 116, startElevationM: 200 },
    { name: "Medium Climb", lengthKm: 6.5, gainM: 325, startElevationM: 250 },
    { name: "Long Col", lengthKm: 18.0, gainM: 1200, startElevationM: 500 },
  ];
  const solo = optimizeClimbPacing({
    climbs,
    athlete: { ftpWatts: 360, weightKg: 74 },
    rideContext: "solo_training",
    draftFactor: 1.0,
  });
  const gf = optimizeClimbPacing({
    climbs,
    athlete: { ftpWatts: 360, weightKg: 74 },
    rideContext: "group_granfondo",
    draftFactor: 1.0,
  });
  const race = optimizeClimbPacing({
    climbs,
    athlete: { ftpWatts: 360, weightKg: 74 },
    rideContext: "competitive_race",
    draftFactor: 1.0,
  });

  for (let i = 0; i < climbs.length; i++) {
    const s = solo.climbs[i].efforts;
    const g = gf.climbs[i].efforts;
    const r = race.climbs[i].efforts;

    assert.ok(
      s.comfort.percentCp >= 65 && s.comfort.percentCp <= 75,
      `solo_training comfort climb #${i + 1} (${s.comfort.percentCp}% CP) must stay in 65-75% CP`,
    );
    assert.ok(
      s.tempo.percentCp >= 76 && s.tempo.percentCp <= 87,
      `solo_training tempo climb #${i + 1} (${s.tempo.percentCp}% CP) must stay in 76-87% CP`,
    );
    assert.ok(s.comfort.targetPowerW < g.comfort.targetPowerW, "solo_training comfort must be easier than group_granfondo");
    assert.ok(s.tempo.targetPowerW < g.tempo.targetPowerW, "solo_training tempo must be easier than group_granfondo");
    assert.equal(g.comfort.targetPowerW, r.comfort.targetPowerW, "group_granfondo and competitive_race comfort must stay identical at matched draft");
    assert.equal(g.tempo.targetPowerW, r.tempo.targetPowerW, "group_granfondo and competitive_race tempo must stay identical at matched draft");
    if (i === 0) {
      assert.equal(s.race.targetPowerW, r.race.targetPowerW, "first-climb race tier must remain identical at matched draft");
    } else {
      assert.ok(
        Math.abs(s.race.targetPowerW - r.race.targetPowerW) <= 2,
        `subsequent-climb race tier must remain within 2 W (solo inter-climb W' recovery), got ${s.race.targetPowerW} vs ${r.race.targetPowerW}`,
      );
    }
    assert.ok(s.comfort.targetPowerW < s.tempo.targetPowerW && s.tempo.targetPowerW < s.race.targetPowerW);
    if (s.max_effort) assert.ok(s.race.targetPowerW < s.max_effort.targetPowerW);
  }

  // >30 km constant-headwind assumption note
  const headwindLong = optimizeClimbPacing({
    climbs: [{ lengthKm: 10, gainM: 600, startElevationM: 300 }],
    athlete: { ftpWatts: 280, weightKg: 72 },
    environment: { windMs: 2.5, windYawDeg: 0 },
    totalDistanceKm: 85,
  });
  assert.ok(
    headwindLong.assumptionsUsed.some((a) =>
      /Wind \(2\.5 m\/s\) applied as a constant headwind across the entire route; on loop or multi-directional courses, use windMs: 0 \(or windYawDeg: 90\)\./.test(a),
    ),
    `Expected >30 km constant headwind note, got ${JSON.stringify(headwindLong.assumptionsUsed)}`,
  );

  // Crosswind (yaw 90), tailwind (windMs < 0), and short climb (<=30 km) must NOT emit the note
  for (const args of [
    { climbs: [{ lengthKm: 10, gainM: 600 }], athlete: { ftpWatts: 280, weightKg: 72 }, environment: { windMs: 2.5, windYawDeg: 90 }, totalDistanceKm: 85 },
    { climbs: [{ lengthKm: 10, gainM: 600 }], athlete: { ftpWatts: 280, weightKg: 72 }, environment: { windMs: -2.5, windYawDeg: 0 }, totalDistanceKm: 85 },
    { climbs: [{ lengthKm: 10, gainM: 600 }], athlete: { ftpWatts: 280, weightKg: 72 }, environment: { windMs: 2.5, windYawDeg: 0 }, totalDistanceKm: 25 },
  ]) {
    const out = optimizeClimbPacing(args);
    assert.equal(
      out.assumptionsUsed.some((a) => a.includes("applied as a constant headwind across the entire route")),
      false,
    );
  }
});

test("rounded avgGradientPct within 0.15 pp snaps to exact gainM/(lengthKm*10) and altitude note surfaces", () => {
  const exactPrato = optimizeClimbPacing({
    climbs: [{ name: "Stelvio da Prato", lengthKm: 24.3, gainM: 1808, startElevationM: 950 }],
    athlete: { ftpWatts: 360, weightKg: 74 },
    intent: "max_effort",
  });
  const roundedPrato = optimizeClimbPacing({
    climbs: [{ name: "Stelvio da Prato", lengthKm: 24.3, gainM: 1808, avgGradientPct: 7.4, startElevationM: 950 }],
    athlete: { ftpWatts: 360, weightKg: 74 },
    intent: "max_effort",
  });
  assert.equal(roundedPrato.totalTimeSec, exactPrato.totalTimeSec, "1-decimal rounded avgGradientPct must not introduce time drift");
  assert.equal(roundedPrato.climbs[0].avgGradientPct, 7.44);
  assert.ok(
    exactPrato.assumptionsUsed.some((a) => /Sea-level CP \(379 W\) is scaled to altitude\/heat-adjusted effectiveCpW/i.test(a)),
    "Expected explicit sea-level vs altitude-adjusted CP assumption note",
  );
});

test("environment.acclimatized defaults to byte-identical false and applies ~4.0%/1000 m (floor 0.65) in optimizeClimbPacing & analyzeRouteGpx", () => {
  const stelvioBormio = {
    name: "Passo dello Stelvio (Bormio)",
    lengthKm: 21.63,
    gainM: 1549,
    startElevationM: 1201,
  };
  const athlete = { ftpWatts: 360, cpWatts: 380, weightKg: 73 };

  const omitted = optimizeClimbPacing({
    climbs: [stelvioBormio],
    athlete,
    intent: "race",
    environment: { tempC: 14, humidityPct: 50 },
    equipment: { bikeProfile: "race_road_drops", bikeMassKg: 7.8, waterMassKg: 0.75 },
  });
  const explicitFalse = optimizeClimbPacing({
    climbs: [stelvioBormio],
    athlete,
    intent: "race",
    environment: { tempC: 14, humidityPct: 50, acclimatized: false },
    equipment: { bikeProfile: "race_road_drops", bikeMassKg: 7.8, waterMassKg: 0.75 },
  });
  assert.equal(
    JSON.stringify(explicitFalse),
    JSON.stringify(omitted),
    "acclimatized: false must be byte-identical to omitted default",
  );

  const acclimatized = optimizeClimbPacing({
    climbs: [stelvioBormio],
    athlete,
    intent: "race",
    environment: { tempC: 14, humidityPct: 50, acclimatized: true },
    equipment: { bikeProfile: "race_road_drops", bikeMassKg: 7.8, waterMassKg: 0.75 },
  });

  const cNon = omitted.climbs[0];
  const cAcc = acclimatized.climbs[0];
  const midAlt = 1201 + 1549 * 0.5; // 1975.5 m
  assert.equal(cNon.altitudeFactor, Math.round(calculateAltitudePowerFactor(midAlt, false) * 1000) / 1000);
  assert.equal(cAcc.altitudeFactor, Math.round(calculateAltitudePowerFactor(midAlt, true) * 1000) / 1000);
  assert.ok(cAcc.altitudeFactor > cNon.altitudeFactor, "acclimatized altitudeFactor must exceed non-acclimatized");
  assert.ok(cAcc.effectiveCpW > cNon.effectiveCpW, "acclimatized effectiveCpW must exceed non-acclimatized");
  assert.ok(cAcc.recommendedTargetW > cNon.recommendedTargetW, "acclimatized target watts must increase at altitude");
  assert.ok(acclimatized.totalTimeSec < omitted.totalTimeSec, "acclimatized climb time must be faster at altitude");
  assert.ok(
    acclimatized.assumptionsUsed.some((a) => /acclimatized ~4\.0%\/1000 m above 300 m, floor 0\.65/i.test(a)),
    `Expected acclimatized assumption note, got ${JSON.stringify(acclimatized.assumptionsUsed)}`,
  );
  assert.ok(
    omitted.assumptionsUsed.some((a) => /non-acclimatized ~6\.3%\/1000 m above 300 m/i.test(a)),
    "Default must continue reporting non-acclimatized ~6.3%/1000 m",
  );

  // Acclimatized altitude floor 0.65 and disabled altitude physiology precedence
  assert.equal(calculateAltitudePowerFactor(10_000, true), 0.65);
  const disabledAlt = optimizeClimbPacing({
    climbs: [stelvioBormio],
    athlete,
    environment: { acclimatized: true },
    applyAltitudePhysiology: false,
  });
  assert.equal(disabledAlt.climbs[0].altitudeFactor, 1);
  assert.ok(disabledAlt.assumptionsUsed.some((a) => /altitude decrement disabled/i.test(a)));

  // analyzeRouteGpx elevationProfile: byte-identical default + acclimatized faster on climb & climb-free high-altitude route
  const climbProfile = Array.from({ length: 120 }, (_, i) => ({
    distanceKm: (i / 119) * 21.63,
    elevationM: 1201 + (i / 119) * 1549,
  }));
  const gpxOmitted = analyzeRouteGpx({
    elevationProfile: climbProfile,
    athlete,
    intent: "race",
    environment: { tempC: 14 },
  });
  const gpxFalse = analyzeRouteGpx({
    elevationProfile: climbProfile,
    athlete,
    intent: "race",
    environment: { tempC: 14, acclimatized: false },
  });
  const gpxAccl = analyzeRouteGpx({
    elevationProfile: climbProfile,
    athlete,
    intent: "race",
    environment: { tempC: 14, acclimatized: true },
  });
  assert.equal(JSON.stringify(gpxFalse), JSON.stringify(gpxOmitted));
  assert.ok(gpxAccl.routeSummary.estimatedTotalTimeSec < gpxOmitted.routeSummary.estimatedTotalTimeSec);
  assert.ok(gpxAccl.climbs.length >= 1 && gpxAccl.climbs[0].altitudeFactor > gpxOmitted.climbs[0].altitudeFactor);
  assert.ok(gpxAccl.assumptionsUsed.some((a) => /acclimatized ~4\.0%\/1000 m/i.test(a)));

  // Climb-free high-altitude flat route also honors acclimatized in non-climb segment physics & assumptionsUsed
  const flatHighProfile = Array.from({ length: 40 }, (_, i) => ({
    distanceKm: i * 0.5,
    elevationM: 2400,
  }));
  const flatNon = analyzeRouteGpx({
    elevationProfile: flatHighProfile,
    athlete,
    intent: "race",
    environment: { tempC: 14 },
  });
  const flatAccl = analyzeRouteGpx({
    elevationProfile: flatHighProfile,
    athlete,
    intent: "race",
    environment: { tempC: 14, acclimatized: true },
  });
  assert.equal(flatNon.climbs.length, 0);
  assert.ok(flatAccl.routeSummary.estimatedTotalTimeSec < flatNon.routeSummary.estimatedTotalTimeSec);
  assert.ok(flatAccl.assumptionsUsed.some((a) => /acclimatized ~4\.0%\/1000 m/i.test(a)));

  // Type validation rejects non-boolean acclimatized
  assert.throws(
    () => resolvePhysics({ environment: { acclimatized: "true" as never } }),
    RangeError,
  );
  assert.throws(
    () =>
      executeToolCall("optimize_climb_pacing", {
        lengthKm: 10,
        gainM: 700,
        athlete,
        environment: { acclimatized: "true" },
      }),
    InvalidParamsError,
  );
  assert.throws(
    () =>
      executeToolCall("analyze_route_gpx", {
        elevationProfile: flatHighProfile,
        athlete,
        environment: { acclimatized: 1 },
      }),
    InvalidParamsError,
  );
});

test("Sprint 3: 3-sector altitude/terrain-coupled pacingSplits, tierGuidance, short-climb full sector, and zero-drift Stelvio Prato", () => {
  const stelvioBormio = {
    name: "Passo dello Stelvio (Bormio)",
    lengthKm: 21.63,
    gainM: 1549,
    startElevationM: 1201,
  };
  const athlete = { ftpWatts: 360, cpWatts: 380, weightKg: 73 };

  for (const acclimatized of [false, true]) {
    const out = optimizeClimbPacing({
      climbs: [stelvioBormio],
      athlete,
      intent: "max_effort",
      environment: { tempC: 14, humidityPct: 50, acclimatized },
      equipment: { bikeProfile: "race_road_drops", bikeMassKg: 7.8, waterMassKg: 0.75 },
    });
    const climb = out.climbs[0];
    assert.equal(climb.pacingSplits.length, 3, "Long climb (>=1.5 km) must emit 3 sectors");
    const [lower, middle, upper] = climb.pacingSplits;
    assert.deepEqual(
      climb.pacingSplits.map((s) => s.sector),
      ["lower", "middle", "upper"],
    );

    // Elevation rises monotonically, air density & localEffectiveCpW drop monotonically, power tapers downward
    assert.ok(lower.startElevationM < lower.endElevationM);
    assert.ok(lower.endElevationM <= middle.endElevationM && middle.endElevationM < upper.endElevationM);
    assert.ok(lower.airDensityKgM3 > middle.airDensityKgM3 && middle.airDensityKgM3 > upper.airDensityKgM3);
    assert.ok(lower.localEffectiveCpW > middle.localEffectiveCpW && middle.localEffectiveCpW > upper.localEffectiveCpW);
    assert.ok(
      lower.targetPowerW > middle.targetPowerW && middle.targetPowerW > upper.targetPowerW,
      `Expected downward altitude power taper (acclimatized=${acclimatized}), got ${lower.targetPowerW}/${middle.targetPowerW}/${upper.targetPowerW} W`,
    );
    assert.ok(
      lower.singleClimbMaxEffortW > middle.singleClimbMaxEffortW &&
        middle.singleClimbMaxEffortW > upper.singleClimbMaxEffortW,
      "singleClimbMaxEffortW must taper downward with altitude",
    );
    for (const s of climb.pacingSplits) {
      assert.ok(s.estimatedTimeSec > 0 && /^\d+:\d{2}(:\d{2})?$/.test(s.estimatedTimeLabel));
      assert.ok(s.lengthKm > 0 && s.endKm > s.startKm);
    }

    // tierGuidance distinguishes single-climb TT/PR (max_effort), steady aerobic threshold (effectiveCpW), and multi-climb granfondo (race)
    assert.equal(climb.tierGuidance.singleClimbTtOrPr.tier, "max_effort");
    assert.equal(climb.tierGuidance.singleClimbTtOrPr.targetPowerW, climb.efforts.max_effort.targetPowerW);
    assert.equal(climb.tierGuidance.singleClimbTtOrPr.timeSeconds, climb.efforts.max_effort.timeSeconds);
    assert.ok(climb.tierGuidance.singleClimbTtOrPr.wPrimeAfterJ >= DP_MIN_WPRIME_J);
    assert.equal(climb.tierGuidance.steadyAerobicThreshold.targetPowerW, climb.effectiveCpW);
    assert.equal(climb.tierGuidance.multiClimbGranfondo.tier, "race");
    assert.equal(climb.tierGuidance.multiClimbGranfondo.targetPowerW, climb.efforts.race.targetPowerW);
    assert.ok(
      climb.tierGuidance.multiClimbGranfondo.targetPowerW < climb.tierGuidance.singleClimbTtOrPr.targetPowerW,
    );
  }

  // Short climb (< 1.5 km) collapses cleanly into 1 "full" sector
  const shortOut = optimizeClimbPacing({
    climbs: [{ name: "Short Ramp", lengthKm: 1.0, gainM: 80, startElevationM: 400 }],
    athlete,
    intent: "race",
  });
  assert.equal(shortOut.climbs[0].pacingSplits.length, 1);
  assert.equal(shortOut.climbs[0].pacingSplits[0].sector, "full");
  assert.equal(shortOut.climbs[0].pacingSplits[0].targetPowerW, shortOut.climbs[0].recommendedTargetW);

  // GPX / elevationProfile multi-gradient climb reflects real terrain variation per sector (not uniform grade)
  // Build a 6 km climb starting after 1 km flat:
  //   0..1 km flat @ 500 m
  //   1..3 km steep lower third @ 10% (+200 m -> 700 m)
  //   3..5 km gentler middle third @ 3.5% (+70 m -> 770 m)
  //   5..7 km steep upper third @ 9.5% (+190 m -> 960 m)
  //   7..8 km descent to 900 m
  const multiGradeProfile: Array<{ distanceKm: number; elevationM: number }> = [];
  for (let i = 0; i <= 160; i++) {
    const d = (i / 160) * 8.0;
    let ele: number;
    if (d <= 1.0) ele = 500;
    else if (d <= 3.0) ele = 500 + (d - 1.0) * 100;
    else if (d <= 5.0) ele = 700 + (d - 3.0) * 35;
    else if (d <= 7.0) ele = 770 + (d - 5.0) * 95;
    else ele = 960 - (d - 7.0) * 60;
    multiGradeProfile.push({ distanceKm: Number(d.toFixed(4)), elevationM: Number(ele.toFixed(2)) });
  }
  const gpxMulti = analyzeRouteGpx({
    elevationProfile: multiGradeProfile,
    athlete,
    intent: "max_effort",
    climbPreset: "major_climbs",
  });
  assert.equal(gpxMulti.climbs.length, 1, `Expected 1 major climb, got ${gpxMulti.climbs.length}`);
  const gClimb = gpxMulti.climbs[0];
  const gSplits = gClimb.pacingSplits;
  assert.equal(gSplits.length, 3);
  assert.ok(
    gSplits[0].avgGradientPct > gSplits[1].avgGradientPct + 3 &&
      gSplits[2].avgGradientPct > gSplits[1].avgGradientPct + 3,
    `Expected steep-gentle-steep terrain gradients in GPX pacingSplits, got ${gSplits.map((s) => s.avgGradientPct).join("%, ")}%`,
  );
  assert.ok(
    Math.abs(gSplits[0].startKm - (gClimb.startKm ?? 0)) <= 0.05 &&
      Math.abs(gSplits[2].endKm - (gClimb.endKm ?? 0)) <= 0.05,
    `Expected GPX pacingSplits [${gSplits[0].startKm}..${gSplits[2].endKm}] to align with climb [${gClimb.startKm}..${gClimb.endKm}]`,
  );

  // GPX / elevationProfile short detected climb (< 1.5 km) emits 1 "full" sector aligned with climb span
  const shortClimbProfile: Array<{ distanceKm: number; elevationM: number }> = [];
  for (let i = 0; i <= 80; i++) {
    const d = (i / 80) * 4.0;
    let ele: number;
    if (d <= 1.0) ele = 300;
    else if (d <= 1.9) ele = 300 + (d - 1.0) * 100; // 0.9 km @ 10% (+90 m)
    else ele = 390 - (d - 1.9) * 30;
    shortClimbProfile.push({ distanceKm: Number(d.toFixed(4)), elevationM: Number(ele.toFixed(2)) });
  }
  const gpxShort = analyzeRouteGpx({
    elevationProfile: shortClimbProfile,
    athlete,
    intent: "max_effort",
    climbPreset: "more_climbs",
  });
  assert.equal(gpxShort.climbs.length, 1, `Expected 1 short detected climb, got ${gpxShort.climbs.length}`);
  assert.ok(gpxShort.climbs[0].lengthKm < 1.5, `Expected short climb < 1.5 km, got ${gpxShort.climbs[0].lengthKm}`);
  assert.equal(gpxShort.climbs[0].pacingSplits.length, 1);
  assert.equal(gpxShort.climbs[0].pacingSplits[0].sector, "full");
  assert.ok(Math.abs(gpxShort.climbs[0].pacingSplits[0].startKm - (gpxShort.climbs[0].startKm ?? 0)) <= 0.05);
  assert.ok(Math.abs(gpxShort.climbs[0].pacingSplits[0].endKm - (gpxShort.climbs[0].endKm ?? 0)) <= 0.05);

  // Zero-drift regression on canonical README Stelvio Prato example
  const readmeStelvio = optimizeClimbPacing({
    athlete: { ftpWatts: 280, weightKg: 70 },
    climbs: [{ name: "Passo dello Stelvio (Prato)", lengthKm: 24.3, gainM: 1808, startElevationM: 950 }],
    intent: "race",
    environment: { tempC: 16, humidityPct: 55 },
    equipment: { bikeProfile: "race_road_drops", roadSurface: "standard_road_tarmac" },
  });
  assert.equal(readmeStelvio.totalTimeSec, 6529);
  assert.equal(readmeStelvio.rideContext, "solo_training");
  assert.equal(readmeStelvio.climbs[0].recommendedTargetW, 242);
  assert.equal(readmeStelvio.climbs[0].effectiveCpW, 266);
  assert.equal(readmeStelvio.climbs[0].airDensityKgM3, 0.971);
  assert.equal(readmeStelvio.athleteSummary.totalMassKg, 80.1);
});

test("Sprint 4: tt_aero on steep mountain climb (>= 6%) appends factual hill-climb TT assumption note", () => {
  const steepTt = optimizeClimbPacing({
    climbs: [{ name: "Stelvio Bormio", lengthKm: 21.5, gainM: 1533, startElevationM: 1225 }],
    athlete: { ftpWatts: 360, cpWatts: 380, weightKg: 72 },
    intent: "max_effort",
    equipment: { bikeProfile: "tt_aero" },
  });
  assert.ok(
    steepTt.assumptionsUsed.some((a) => /tt_aero.*8\.2 kg.*>= 6%.*race_road_drops/i.test(a)),
    `Expected steep tt_aero assumption note, got ${JSON.stringify(steepTt.assumptionsUsed)}`,
  );

  // Road bike on steep climb & tt_aero on rolling < 6% climb do NOT emit the steep tt_aero note
  const steepRoad = optimizeClimbPacing({
    climbs: [{ name: "Stelvio Bormio", lengthKm: 21.5, gainM: 1533, startElevationM: 1225 }],
    athlete: { ftpWatts: 360, cpWatts: 380, weightKg: 72 },
    intent: "max_effort",
    equipment: { bikeProfile: "race_road_drops" },
  });
  assert.equal(
    steepRoad.assumptionsUsed.some((a) => /Modeled bikeProfile='tt_aero'/i.test(a)),
    false,
  );

  const rollingTt = optimizeClimbPacing({
    climbs: [{ name: "Rolling Drag", lengthKm: 10, gainM: 400, startElevationM: 200 }],
    athlete: { ftpWatts: 360, cpWatts: 380, weightKg: 72 },
    intent: "max_effort",
    equipment: { bikeProfile: "tt_aero" },
  });
  assert.equal(
    rollingTt.assumptionsUsed.some((a) => /Modeled bikeProfile='tt_aero'/i.test(a)),
    false,
  );
});
