import test from "node:test";
import assert from "node:assert/strict";
import { calculateFuelingPlan } from "../src/fueling.ts";
import { calculateCyclingPhysiology } from "../src/physiology.ts";
import { executeToolCall, InvalidParamsError } from "../src/tools.ts";
import { sanitizeParamKeys } from "../src/security.ts";
import { MAX_TSS } from "../src/types.ts";

test("fueling engine computes canonical CHO ratios (none/1:0/2:1/1:0.8), EAH cap, caffeine avoid/ceiling, and blocks", () => {
  const shortEasy = calculateFuelingPlan({
    durationMinutes: 30,
    scenario: "recovery",
    intensityFactor: 0.5,
    weightKg: 70,
  });
  assert.equal(shortEasy.choGPerH, 0);
  assert.equal(shortEasy.totalChoG, 0);
  assert.equal(shortEasy.glucoseFructoseRatio, "none");

  const easyRide = calculateFuelingPlan({
    durationMinutes: 90,
    scenario: "endurance",
    weightKg: 65,
    choToleranceGPerH: 60,
    tempC: 15,
    sweatRateLPerH: 0.8,
  });
  assert.equal(easyRide.glucoseFructoseRatio, "1:0");
  assert.ok(easyRide.choGPerH >= 30 && easyRide.choGPerH <= 50);
  assert.equal(easyRide.sweatRateSource, "user_override");
  assert.equal(easyRide.sweatRateLPerH, 0.8);
  assert.equal(easyRide.caffeinePlan, null);
  assert.equal(easyRide.giDistressRisk.level, "low");

  const modRide = calculateFuelingPlan({
    durationMinutes: 150,
    scenario: "tempo",
    intensityFactor: 0.78,
    weightKg: 70,
    choToleranceGPerH: 75,
  });
  assert.equal(modRide.glucoseFructoseRatio, "2:1");
  assert.ok(modRide.choGPerH >= 51 && modRide.choGPerH <= 80);

  const highRace = calculateFuelingPlan({
    durationMinutes: 300,
    scenario: "race",
    intensityFactor: 0.9,
    weightKg: 75,
    choToleranceGPerH: 105,
    tempC: 31,
    humidityPct: 75,
    altitudeM: 2000,
    includeCaffeine: true,
    caffeineSensitivity: "low",
  });
  assert.equal(highRace.glucoseFructoseRatio, "1:0.8");
  assert.ok(highRace.choGPerH > 80 && highRace.choGPerH <= 105);
  assert.ok(highRace.fluidMlPerH <= highRace.eahSafetyCapMlPerH);
  assert.ok(highRace.eahSafetyCapMlPerH <= 950);
  assert.ok(highRace.fluidMlPerH < highRace.sweatRateLPerH * 1000);
  assert.ok(highRace.caffeinePlan && highRace.caffeinePlan.totalDoseMg <= 400);
  assert.ok(highRace.caffeinePlan.totalDoseMg <= 75 * 6);
  assert.ok(highRace.giDistressRisk.level === "high" || highRace.giDistressRisk.level === "moderate");
  assert.ok(highRace.scheduleBlocks.length >= 10);
  assert.match(highRace.safetyDisclaimer.en, /hyponatremia/i);

  // v1.1.3 periodized CHO: everyday endurance rides stay ~30-45 g/h (never inflated to default 75 g/h ceiling)
  const endurance2h = calculateFuelingPlan({
    durationMinutes: 120,
    scenario: "endurance",
    weightKg: 74,
  });
  assert.ok(endurance2h.choGPerH >= 30 && endurance2h.choGPerH <= 45, `Expected ~30-45 g/h for 2h endurance, got ${endurance2h.choGPerH}`);
  const endurance5h = calculateFuelingPlan({
    durationMinutes: 313,
    scenario: "endurance",
    intensityFactor: 0.60,
    weightKg: 74,
  });
  assert.ok(endurance5h.choGPerH >= 40 && endurance5h.choGPerH <= 50, `Expected ~40-50 g/h for 5h Z2, got ${endurance5h.choGPerH}`);
  assert.equal(endurance5h.glucoseFructoseRatio, "1:0");
  assert.match(highRace.safetyDisclaimer.it, /iponatriemia/i);
});

test("CRITICAL FIXED: caffeineSensitivity 'avoid' prescribes 0 mg (null) and unknown values throw", () => {
  const avoidDirect = calculateFuelingPlan({
    durationMinutes: 240,
    weightKg: 70,
    includeCaffeine: true,
    caffeineSensitivity: "avoid",
  });
  assert.equal(avoidDirect.caffeinePlan, null);
  assert.ok(avoidDirect.assumptionsUsed.some((a) => /0 mg/i.test(a)));

  const avoidTool = executeToolCall("calculate_fueling_plan", {
    durationMinutes: 240,
    weightKg: 72,
    includeCaffeine: true,
    caffeineSensitivity: "avoid",
  });
  assert.equal(avoidTool.isError, false);
  assert.equal(avoidTool.structuredContent.caffeinePlan, null);

  assert.throws(
    () =>
      calculateFuelingPlan({
        durationMinutes: 120,
        weightKg: 70,
        includeCaffeine: true,
        caffeineSensitivity: "extreme" as never,
      }),
    RangeError,
  );
  assert.throws(
    () =>
      executeToolCall("calculate_fueling_plan", {
        durationMinutes: 120,
        weightKg: 70,
        includeCaffeine: true,
        caffeineSensitivity: "extreme",
      }),
    InvalidParamsError,
  );
});

test("GI distress score is monotonically non-decreasing as choToleranceGPerH drops (50..120) and 0.25 L/h sweat clamp holds", () => {
  let prevScore = -1;
  for (let tol = 120; tol >= 50; tol -= 5) {
    const plan = calculateFuelingPlan({
      durationMinutes: 300,
      intensityFactor: 0.85,
      scenario: "race",
      weightKg: 75,
      tempC: 20,
      humidityPct: 50,
      choToleranceGPerH: tol,
    });
    assert.ok(
      plan.giDistressRisk.score >= prevScore,
      `GI risk dropped at tol=${tol}: ${plan.giDistressRisk.score} < ${prevScore}`,
    );
    prevScore = plan.giDistressRisk.score;
  }

  // Light sweater clamp inversion fix
  const lightSweat = calculateFuelingPlan({
    durationMinutes: 180,
    weightKg: 50,
    tempC: 10,
    sweatRateLPerH: 0.25,
  });
  assert.equal(lightSweat.eahSafetyCapMlPerH, 212);
  assert.ok(
    lightSweat.fluidMlPerH <= lightSweat.eahSafetyCapMlPerH,
    `fluidMlPerH (${lightSweat.fluidMlPerH}) > eahSafetyCapMlPerH (${lightSweat.eahSafetyCapMlPerH})`,
  );

  // Direct module invalid inputs throw RangeError
  assert.throws(() => calculateFuelingPlan({ durationMinutes: NaN, weightKg: 70 }), RangeError);
  assert.throws(() => calculateFuelingPlan({ durationMinutes: 60, weightKg: 0 }), RangeError);
  assert.throws(() => calculateFuelingPlan({ durationMinutes: 60, weightKg: 70, sweatRateLPerH: -1 }), RangeError);
  assert.throws(() => calculateFuelingPlan({ durationMinutes: 60, weightKg: 70, scenario: "constructor" as never }), RangeError);
});

test("physiology zones, climb_vam, and altitude_adjustment modes + strict validation", () => {
  const zones = calculateCyclingPhysiology({
    mode: "zones",
    ftpWatts: 250,
    age: 40,
    hrRest: 50,
    lthr: 168,
  });
  assert.equal((zones.result.powerZones as unknown[]).length, 7);
  assert.deepEqual(zones.result.sweetSpotWatts, { min: 220, max: 235 });
  assert.deepEqual(zones.result.hrMaxEstimated, { tanaka: 180, fox: 180 });
  assert.ok(Array.isArray(zones.result.cogganHrZones));
  assert.ok(Array.isArray(zones.result.karvonenHrrZones));

  // Tiny FTP must not produce inverted zone bands
  const tinyZones = calculateCyclingPhysiology({ mode: "zones", ftpWatts: 5 });
  for (const band of tinyZones.result.powerZones as Array<{ min: number; max: number | null }>) {
    if (band.max !== null) assert.ok(band.max >= band.min);
  }

  const vam = calculateCyclingPhysiology({
    mode: "climb_vam",
    lengthKm: 10,
    gainM: 800,
    timeMinutes: 40,
    weightKg: 70,
  });
  assert.equal(vam.result.vamMPerH, 1200);
  assert.ok((vam.result.modeledPowerW as number) > (vam.result.gravityWkg as number) * 70);

  const alt = calculateCyclingPhysiology({
    mode: "altitude_adjustment",
    powerWatts: 300,
    altitudeM: 2300,
    acclimatized: false,
  });
  const cmp = alt.result.comparison as { nonAcclimatizedPowerW: number; acclimatizedPowerW: number };
  assert.ok(cmp.nonAcclimatizedPowerW < 300);
  assert.ok(cmp.acclimatizedPowerW > cmp.nonAcclimatizedPowerW);

  // Reject invalid profile/sex/bounds cleanly via executeToolCall (-32602, zero TypeError crash!)
  assert.throws(
    () =>
      executeToolCall("calculate_cycling_physiology", {
        mode: "substrate_fatmax",
        ftpWatts: 280,
        weightKg: 70,
        profile: "pro",
      }),
    InvalidParamsError,
  );
  assert.throws(
    () =>
      executeToolCall("calculate_cycling_physiology", {
        mode: "substrate_fatmax",
        ftpWatts: 280,
        weightKg: 70,
        profile: "recreational",
      }),
    InvalidParamsError,
  );
  assert.throws(
    () =>
      executeToolCall("calculate_cycling_physiology", {
        mode: "climb_vam",
        lengthKm: 10,
        gainM: 800,
        timeMinutes: 40,
        weightKg: 70,
        bikeMassKg: -100,
      }),
    InvalidParamsError,
  );
  assert.throws(
    () =>
      executeToolCall("calculate_cycling_physiology", {
        mode: "climb_vam",
        lengthKm: 10,
        gainM: 800,
        timeMinutes: 40,
        weightKg: 70,
        drivetrainEff: 0,
      }),
    InvalidParamsError,
  );
  assert.throws(
    () =>
      executeToolCall("calculate_cycling_physiology", {
        mode: "climb_vam",
        lengthKm: 10,
        gainM: 800,
        timeMinutes: 40,
        weightKg: 70,
        gearMassKg: 11,
      }),
    InvalidParamsError,
  );
  assert.throws(
    () =>
      executeToolCall("calculate_cycling_physiology", {
        mode: "load_tss",
        movingTimeSec: 3600,
        ftpWatts: 250,
        wattsSamples: new Array(50_001).fill(200),
      }),
    InvalidParamsError,
  );
});

test("physiology cp_wprime supports power-space 2P & Morton 3P and rejects bad inputs", () => {
  const fit2p = calculateCyclingPhysiology({
    mode: "cp_wprime",
    model: "2p",
    weightKg: 70,
    efforts: [
      { durationSec: 180, watts: 280 + 20000 / 180 },
      { durationSec: 300, watts: 280 + 20000 / 300 },
      { durationSec: 720, watts: 280 + 20000 / 720 },
      { durationSec: 1200, watts: 280 + 20000 / 1200 },
    ],
  });
  assert.ok(Math.abs((fit2p.result.cpWatts as number) - 280) <= 2);
  assert.ok(Math.abs((fit2p.result.wPrimeJ as number) - 20000) <= 200);
  assert.ok((fit2p.result.r2Power as number) > 0.99);

  assert.throws(() =>
    calculateCyclingPhysiology({
      mode: "cp_wprime",
      model: "2p",
      efforts: [
        { durationSec: 30, watts: 600 },
        { durationSec: 60, watts: 480 },
      ],
    }),
  );

  const fit3p = calculateCyclingPhysiology({
    mode: "cp_wprime",
    model: "morton3p",
    weightKg: 70,
    efforts: [
      { durationSec: 5, watts: 1100 },
      { durationSec: 60, watts: 520 },
      { durationSec: 180, watts: 380 },
      { durationSec: 300, watts: 345 },
      { durationSec: 1200, watts: 298 },
    ],
  });
  assert.equal(fit3p.result.model, "morton3p");
  assert.ok((fit3p.result.cpWatts as number) > 250 && (fit3p.result.cpWatts as number) < 310);
  assert.ok((fit3p.result.pMaxWatts as number) >= 990);

  // Mass-start race MMP including 60-min interval triggers R²/SEE, >30 min, and theoretical-projection caveats
  const noisyRaceFit = calculateCyclingPhysiology({
    mode: "cp_wprime",
    model: "2p",
    weightKg: 74,
    efforts: [
      { durationSec: 300, watts: 426 },
      { durationSec: 600, watts: 414 },
      { durationSec: 1200, watts: 380 },
      { durationSec: 3600, watts: 332 },
    ],
  });
  assert.ok(
    noisyRaceFit.caveats.some((c) => /Moderate\/noisy CP fit/i.test(c) && /0\.771/.test(c)),
    `Expected moderate/noisy R² caveat, got: ${JSON.stringify(noisyRaceFit.caveats)}`,
  );
  assert.ok(
    noisyRaceFit.caveats.some((c) => /Long effort duration \(60 min > 30 min\)/i.test(c)),
    `Expected >30 min 2P hyperbolic domain caveat, got: ${JSON.stringify(noisyRaceFit.caveats)}`,
  );
  assert.ok(
    noisyRaceFit.caveats.some((c) => /Theoretical literature projection.*NOT measured/i.test(c)),
    `Expected explicit non-measured literature projection caveat, got: ${JSON.stringify(noisyRaceFit.caveats)}`,
  );
});

test("physiology substrate_fatmax removes stale TODO caveat and load_tss enforces canonical NP & MAX_TSS=700", () => {
  const fatmax = calculateCyclingPhysiology({
    mode: "substrate_fatmax",
    weightKg: 70,
    ftpWatts: 260,
    profile: "trained",
    sex: "male",
    fedState: "fasted",
  });
  assert.ok(fatmax.caveats.some((c) => c.includes("E_F = 9.75") && c.includes("E_C = 4.07")));
  assert.equal(fatmax.caveats.some((c) => /TODO/i.test(c)), false);
  assert.ok((fatmax.result.fatMax as { fatGPerH: number }).fatGPerH > 20);

  const shortNp = calculateCyclingPhysiology({
    mode: "load_tss",
    movingTimeSec: 20,
    ftpWatts: 250,
    wattsSamples: Array(20).fill(300),
  });
  assert.equal(shortNp.result.normalizedPowerW, null);
  assert.equal(shortNp.result.tss, null);

  const hugeTss = calculateCyclingPhysiology({
    mode: "load_tss",
    movingTimeSec: 36000,
    ftpWatts: 200,
    avgWatts: 260,
    avgHr: 165,
    maxHr: 185,
    hrRest: 50,
    sex: "male",
  });
  assert.equal(hugeTss.result.tss, MAX_TSS);
  assert.equal(hugeTss.result.tssClamped, true);
  assert.ok((hugeTss.result.hrTss as number) <= MAX_TSS);

  const variableSamples = Array.from({ length: 120 }, (_, i) => (i % 60 < 30 ? 350 : 150));
  const varTss = calculateCyclingPhysiology({
    mode: "load_tss",
    movingTimeSec: 120,
    ftpWatts: 250,
    wattsSamples: variableSamples,
  });
  assert.ok((varTss.result.normalizedPowerW as number) > (varTss.result.avgWatts as number));

  assert.throws(
    () =>
      calculateCyclingPhysiology({
        mode: "load_tss",
        movingTimeSec: 60,
        ftpWatts: 250,
        wattsSamples: [200, NaN, 200],
      }),
    RangeError,
  );
  assert.throws(
    () => calculateCyclingPhysiology({ mode: "load_tss", movingTimeSec: Infinity, ftpWatts: 250 }),
    RangeError,
  );
  assert.throws(
    () => calculateCyclingPhysiology({ mode: "climb_vam", lengthKm: Infinity, gainM: 500, timeMinutes: 30, weightKg: 70 }),
    RangeError,
  );

  const extremeHeat = calculateFuelingPlan({
    durationMinutes: 240,
    weightKg: 50,
    sweatRateLPerH: 2.5,
    tempC: 38,
    includeCaffeine: true,
    caffeineSensitivity: "low",
  });
  assert.ok(extremeHeat.fluidMlPerH <= 950);
  assert.ok(extremeHeat.caffeinePlan && extremeHeat.caffeinePlan.totalDoseMg <= 50 * 6);
});

test("metabolic-heat sweat modeling via optional avgPowerWatts lifts cool-weather cold floor while preserving EAH cap & backward compatibility", () => {
  const withoutPower = calculateFuelingPlan({
    durationMinutes: 300,
    scenario: "endurance",
    intensityFactor: 0.68,
    weightKg: 74,
    tempC: 5.5,
    humidityPct: 50,
  });
  const with240W = calculateFuelingPlan({
    durationMinutes: 300,
    scenario: "endurance",
    intensityFactor: 0.68,
    avgPowerWatts: 240,
    weightKg: 74,
    tempC: 5.5,
    humidityPct: 50,
  });
  const with140W = calculateFuelingPlan({
    durationMinutes: 300,
    scenario: "endurance",
    intensityFactor: 0.68,
    avgPowerWatts: 140,
    weightKg: 74,
    tempC: 5.5,
    humidityPct: 50,
  });

  // 74 kg @ 240 W in 5.5 C must yield realistic ~0.52-0.65 L/h sweat & ~380-480 mL/h fluids (not 0.35 L/h floor)
  assert.equal(withoutPower.sweatRateLPerH, 0.35);
  assert.ok(with240W.sweatRateLPerH >= 0.52 && with240W.sweatRateLPerH <= 0.65, `Expected 0.52..0.65 L/h, got ${with240W.sweatRateLPerH}`);
  assert.ok(with240W.fluidMlPerH >= 380 && with240W.fluidMlPerH <= 480, `Expected 380..480 mL/h, got ${with240W.fluidMlPerH}`);
  assert.ok(with240W.fluidMlPerH <= with240W.eahSafetyCapMlPerH);
  assert.ok(with240W.sweatRateLPerH > with140W.sweatRateLPerH, "Higher mechanical power must increase metabolic-heat sweat loss");
  assert.ok(with240W.assumptionsUsed.some((a) => /metabolic heat.*avgPowerWatts=240 W/i.test(a)));

  // Smooth temperature continuity across 19.9->20.0 C and 24.9->25.0 C with avgPowerWatts
  const p199 = calculateFuelingPlan({ durationMinutes: 180, weightKg: 74, avgPowerWatts: 220, tempC: 19.9, humidityPct: 80 });
  const p200 = calculateFuelingPlan({ durationMinutes: 180, weightKg: 74, avgPowerWatts: 220, tempC: 20.0, humidityPct: 80 });
  assert.ok(Math.abs(p200.sweatRateLPerH - p199.sweatRateLPerH) / p199.sweatRateLPerH < 0.05);

  // Hot high-power ride still obeys hard 950 mL/h EAH cap and distinguishes default vs declared gut tolerance
  const hotPro = calculateFuelingPlan({
    durationMinutes: 240,
    weightKg: 74,
    avgPowerWatts: 380,
    tempC: 35,
    humidityPct: 80,
  });
  assert.equal(hotPro.eahSafetyCapMlPerH, 950);
  assert.ok(hotPro.fluidMlPerH <= 950);
  assert.ok(
    hotPro.giDistressRisk.drivers.some((d) => /default 75 g\/h gut-tolerance ceiling/i.test(d)),
    `Expected default 75 g/h driver when choToleranceGPerH omitted, got: ${JSON.stringify(hotPro.giDistressRisk.drivers)}`,
  );
  const hotDeclared = calculateFuelingPlan({
    durationMinutes: 240,
    weightKg: 74,
    avgPowerWatts: 380,
    choToleranceGPerH: 75,
    tempC: 35,
    humidityPct: 80,
  });
  assert.ok(
    hotDeclared.giDistressRisk.drivers.some((d) => /exceeds declared gut tolerance/i.test(d)),
    `Expected declared tolerance driver when choToleranceGPerH supplied, got: ${JSON.stringify(hotDeclared.giDistressRisk.drivers)}`,
  );

  // Validation rejects out-of-range avgPowerWatts
  assert.throws(
    () => executeToolCall("calculate_fueling_plan", { durationMinutes: 180, weightKg: 70, avgPowerWatts: 25 }),
    InvalidParamsError,
  );
  assert.throws(
    () => executeToolCall("calculate_fueling_plan", { durationMinutes: 180, weightKg: 70, avgPowerWatts: 1500 }),
    InvalidParamsError,
  );
  assert.throws(
    () => calculateFuelingPlan({ durationMinutes: 180, weightKg: 70, avgPowerWatts: 0 }),
    RangeError,
  );
});

test("climb_vam acclimatized flag preserves byte-identical default and raises effectiveAltitudeCpW when true", () => {
  const baseArgs = {
    mode: "climb_vam" as const,
    lengthKm: 21.63,
    gainM: 1549,
    startElevationM: 1201,
    timeMinutes: 65,
    weightKg: 73,
    bikeProfile: "race_road_drops" as const,
    bikeMassKg: 7.8,
    waterMassKg: 0.75,
    tempC: 14,
    ftpWatts: 360,
    cpWatts: 380,
  };

  const omitted = calculateCyclingPhysiology(baseArgs);
  const explicitFalse = calculateCyclingPhysiology({ ...baseArgs, acclimatized: false });
  assert.equal(
    JSON.stringify(explicitFalse),
    JSON.stringify(omitted),
    "climb_vam acclimatized: false must be byte-identical to omitted default",
  );

  const accl = calculateCyclingPhysiology({ ...baseArgs, acclimatized: true });
  const nonFeas = omitted.result.feasibility as {
    altitudeFactor: number;
    effectiveAltitudeCpW: number;
    wPrimeRequiredJ: number;
  };
  const accFeas = accl.result.feasibility as {
    altitudeFactor: number;
    effectiveAltitudeCpW: number;
    wPrimeRequiredJ: number;
  };

  // Same mechanical climb physics (air density unchanged), higher physiological altitude retention
  assert.equal(accl.result.modeledPowerW, omitted.result.modeledPowerW);
  assert.equal(accl.result.altitudeFactor, 0.933);
  assert.equal(omitted.result.altitudeFactor, 0.894);
  assert.equal(accFeas.altitudeFactor, 0.933);
  assert.ok(accFeas.effectiveAltitudeCpW > nonFeas.effectiveAltitudeCpW);
  assert.ok(accFeas.wPrimeRequiredJ <= nonFeas.wPrimeRequiredJ);
  assert.ok(
    accl.assumptionsUsed.some((a) => /acclimatized ~4\.0%\/1000 m above 300 m, floor 0\.65/i.test(a)),
    `Expected acclimatized assumption note, got ${JSON.stringify(accl.assumptionsUsed)}`,
  );

  // Runtime tool call parity & validation
  const toolRes = executeToolCall("calculate_cycling_physiology", { ...baseArgs, acclimatized: true });
  assert.equal(toolRes.isError, false);
  assert.deepEqual(toolRes.structuredContent, accl);

  assert.throws(
    () => executeToolCall("calculate_cycling_physiology", { ...baseArgs, acclimatized: "yes" }),
    InvalidParamsError,
  );
});

test("Sprint 3: cp_wprime single-ride lower-bound & anti-double-discount safety (Test 3 GF Alassio regression)", () => {
  const alassioEfforts = [
    { durationSec: 300, watts: 416 },
    { durationSec: 600, watts: 384 },
    { durationSec: 1200, watts: 360 },
  ];

  // Default (fresh_exhaustive_tests) — backwards-compatible fit + anti-double-discount floor
  const freshFit = calculateCyclingPhysiology({
    mode: "cp_wprime",
    model: "2p",
    weightKg: 73,
    efforts: alassioEfforts,
  });
  assert.equal(freshFit.result.cpWatts, 344);
  assert.equal(freshFit.result.effortSource, "fresh_exhaustive_tests");
  assert.equal(freshFit.result.isLowerBoundOnly, false);
  assert.equal(freshFit.result.estimatedFtpWatts, 342, "20-min 360 W * 0.95 = 342 W must floor estimatedFtpWatts (never 327 W)");
  assert.equal(freshFit.result.doNotApplyAdditional095Discount, true);
  assert.ok(
    typeof freshFit.result.lowerBoundGuidance === "string" &&
      freshFit.result.lowerBoundGuidance.includes("0.95") &&
      freshFit.result.lowerBoundGuidance.includes("LOWER BOUND"),
  );
  const freshBaseline = freshFit.result.recommendedPacingBaseline as {
    ftpWatts: number;
    cpWatts: number;
    retainDeclaredBaseline: boolean;
    summary: string;
  };
  assert.equal(freshBaseline.ftpWatts, 342);
  assert.equal(freshBaseline.cpWatts, 344);
  assert.equal(freshBaseline.retainDeclaredBaseline, false);
  assert.ok(freshFit.defaultsApplied.includes("effortSource=fresh_exhaustive_tests"));
  assert.ok(freshFit.caveats.some((c) => /Do not apply an additional 0\.95/i.test(c)));

  // Single-ride / race MMP + declared FTP 360 W / CP 380 W (Test 3 exact scenario)
  const raceFit = calculateCyclingPhysiology({
    mode: "cp_wprime",
    model: "2p",
    weightKg: 73,
    efforts: alassioEfforts,
    effortSource: "single_ride_or_race",
    knownFtpWatts: 360,
    knownCpWatts: 380,
  });
  assert.equal(raceFit.result.cpWatts, 344);
  assert.equal(raceFit.result.effortSource, "single_ride_or_race");
  assert.equal(raceFit.result.isLowerBoundOnly, true);
  assert.equal(raceFit.result.estimatedFtpWatts, 342);
  assert.equal(raceFit.result.doNotApplyAdditional095Discount, true);
  assert.equal(raceFit.defaultsApplied.includes("effortSource=fresh_exhaustive_tests"), false);
  const baseline = raceFit.result.recommendedPacingBaseline as {
    ftpWatts: number;
    cpWatts: number;
    retainDeclaredBaseline: boolean;
    summary: string;
  };
  assert.equal(baseline.ftpWatts, 360);
  assert.equal(baseline.cpWatts, 380);
  assert.equal(baseline.retainDeclaredBaseline, true);
  assert.ok(baseline.summary.includes("360") && baseline.summary.includes("380"));
  assert.ok(raceFit.caveats.some((c) => /lower-bound fit/i.test(c) && /never downgrade/i.test(c)));

  // When fitted estimate exceeds declared baseline (e.g. declared FTP 300 W < fitted 342 W), retainDeclaredBaseline is false
  const upgradeFit = calculateCyclingPhysiology({
    mode: "cp_wprime",
    model: "2p",
    weightKg: 73,
    efforts: alassioEfforts,
    effortSource: "single_ride_or_race",
    knownFtpWatts: 300,
  });
  const upBaseline = upgradeFit.result.recommendedPacingBaseline as {
    ftpWatts: number;
    cpWatts: number;
    retainDeclaredBaseline: boolean;
    summary: string;
  };
  assert.equal(upBaseline.ftpWatts, 342);
  assert.equal(upBaseline.cpWatts, 360);
  assert.equal(upBaseline.retainDeclaredBaseline, false);

  // Morton 3-parameter model also surfaces identical safety fields
  const mortonRace = calculateCyclingPhysiology({
    mode: "cp_wprime",
    model: "morton3p",
    weightKg: 73,
    efforts: [
      { durationSec: 15, watts: 980 },
      { durationSec: 300, watts: 416 },
      { durationSec: 600, watts: 384 },
      { durationSec: 1200, watts: 360 },
    ],
    effortSource: "single_ride_or_race",
    knownFtpWatts: 360,
    knownCpWatts: 380,
  });
  assert.equal(mortonRace.result.model, "morton3p");
  assert.equal(mortonRace.result.isLowerBoundOnly, true);
  assert.equal(mortonRace.result.doNotApplyAdditional095Discount, true);
  assert.ok((mortonRace.result.estimatedFtpWatts as number) >= 342);
  assert.equal(
    (mortonRace.result.recommendedPacingBaseline as { retainDeclaredBaseline: boolean }).retainDeclaredBaseline,
    true,
  );

  // Runtime tool call parity, schema validation, and strict parameter validation
  const toolRes = executeToolCall("calculate_cycling_physiology", {
    mode: "cp_wprime",
    model: "2p",
    weightKg: 73,
    efforts: alassioEfforts,
    effortSource: "single_ride_or_race",
    knownFtpWatts: 360,
    knownCpWatts: 380,
  });
  assert.equal(toolRes.isError, false);
  assert.deepEqual(toolRes.structuredContent, raceFit);

  assert.throws(
    () =>
      executeToolCall("calculate_cycling_physiology", {
        mode: "cp_wprime",
        efforts: alassioEfforts,
        effortSource: "race_data",
      }),
    InvalidParamsError,
  );
  assert.throws(
    () =>
      executeToolCall("calculate_cycling_physiology", {
        mode: "cp_wprime",
        efforts: alassioEfforts,
        knownFtpWatts: 40,
      }),
    InvalidParamsError,
  );
  assert.throws(
    () =>
      executeToolCall("calculate_cycling_physiology", {
        mode: "cp_wprime",
        efforts: alassioEfforts,
        knownCpWatts: 900,
      }),
    InvalidParamsError,
  );
  assert.throws(
    () =>
      calculateCyclingPhysiology({
        mode: "cp_wprime",
        efforts: alassioEfforts,
        effortSource: "bad_source" as never,
      }),
    RangeError,
  );

  // Telemetry param-key allowlist preserves the 3 new safe parameter keys while collapsing unknown keys
  assert.equal(
    sanitizeParamKeys(["effortSource", "knownFtpWatts", "knownCpWatts", "custom_user_secret"]),
    "effortSource,knownFtpWatts,knownCpWatts,other_unknown_key",
  );
});

test("Sprint 4: load_tss pre-computed normalizedPowerWatts + variabilityIndex & cp_wprime always-present recommendedPacingBaseline (CP >= FTP) + canonical2To30MinFit", () => {
  // 1. Test 6 GF Alassio load_tss with pre-computed normalizedPowerWatts
  const alassioLoad = calculateCyclingPhysiology({
    mode: "load_tss",
    movingTimeSec: 9120,
    ftpWatts: 342,
    avgWatts: 295,
    normalizedPowerWatts: 328,
  });
  assert.equal(alassioLoad.result.normalizedPowerW, 328);
  assert.equal(alassioLoad.result.avgWatts, 295);
  assert.equal(alassioLoad.result.intensityFactor, 0.959);
  assert.equal(alassioLoad.result.variabilityIndex, 1.112);
  assert.equal(alassioLoad.result.tss, 233);
  assert.equal(alassioLoad.result.kilojoules, 2690);
  assert.ok(
    alassioLoad.assumptionsUsed.some((a) => /pre-computed Normalized Power \(328 W\)/i.test(a)),
    `Expected pre-computed NP assumption, got ${JSON.stringify(alassioLoad.assumptionsUsed)}`,
  );

  // Precedence: wattsSamples (>=30 samples) takes precedence over normalizedPowerWatts
  const sampleStream = Array.from({ length: 120 }, (_, i) => (i % 60 < 30 ? 350 : 150));
  const samplesOnlyLoad = calculateCyclingPhysiology({
    mode: "load_tss",
    movingTimeSec: 120,
    ftpWatts: 250,
    avgWatts: 250,
    wattsSamples: sampleStream,
  });
  const precedenceLoad = calculateCyclingPhysiology({
    mode: "load_tss",
    movingTimeSec: 120,
    ftpWatts: 250,
    avgWatts: 250,
    normalizedPowerWatts: 999,
    wattsSamples: sampleStream,
  });
  assert.equal(precedenceLoad.result.normalizedPowerW, samplesOnlyLoad.result.normalizedPowerW);
  assert.notEqual(precedenceLoad.result.normalizedPowerW, 999);
  assert.ok((precedenceLoad.result.variabilityIndex as number) > 1.0);

  // Unusual normalizedPowerWatts < avgWatts * 0.98 triggers caveat
  const lowNpLoad = calculateCyclingPhysiology({
    mode: "load_tss",
    movingTimeSec: 3600,
    ftpWatts: 280,
    avgWatts: 250,
    normalizedPowerWatts: 220,
  });
  assert.ok(
    lowNpLoad.caveats.some((c) => /below avgWatts/i.test(c)),
    `Expected NP < avgWatts caveat, got ${JSON.stringify(lowNpLoad.caveats)}`,
  );

  // Validation & telemetry allowlist for normalizedPowerWatts
  const toolLoad = executeToolCall("calculate_cycling_physiology", {
    mode: "load_tss",
    movingTimeSec: 9120,
    ftpWatts: 342,
    avgWatts: 295,
    normalizedPowerWatts: 328,
  });
  assert.equal(toolLoad.isError, false);
  assert.deepEqual(toolLoad.structuredContent, alassioLoad);
  for (const invalidNp of [-1, 2501, 3000]) {
    assert.throws(
      () =>
        executeToolCall("calculate_cycling_physiology", {
          mode: "load_tss",
          movingTimeSec: 3600,
          ftpWatts: 280,
          normalizedPowerWatts: invalidNp,
        }),
      InvalidParamsError,
    );
  }
  assert.throws(
    () =>
      calculateCyclingPhysiology({
        mode: "load_tss",
        movingTimeSec: 3600,
        ftpWatts: 280,
        normalizedPowerWatts: -10,
      }),
    RangeError,
  );
  assert.equal(sanitizeParamKeys(["normalizedPowerWatts"]), "normalizedPowerWatts");

  // 2. Test 6 Msg 2 (GF Alassio) & Msg 8 (Tre Valli) cp_wprime WITHOUT knownFtpWatts — raw OLS CP < FTP,
  //    canonical2To30MinFit excludes 3600s, and recommendedPacingBaseline enforces CP >= FTP!
  const alassioNoDeclared = calculateCyclingPhysiology({
    mode: "cp_wprime",
    model: "2p",
    weightKg: 72,
    effortSource: "single_ride_or_race",
    efforts: [
      { durationSec: 300, watts: 416 },
      { durationSec: 720, watts: 374 },
      { durationSec: 1200, watts: 360 },
      { durationSec: 3600, watts: 318 },
    ],
  });
  assert.equal(alassioNoDeclared.result.cpWatts, 325);
  assert.equal(alassioNoDeclared.result.estimatedFtpWatts, 342);
  const alassioClean = alassioNoDeclared.result.canonical2To30MinFit as {
    cpWatts: number;
    wPrimeJ: number;
    pointCount: number;
    excludedDurationsSec: number[];
  };
  assert.ok(alassioClean, "Expected canonical2To30MinFit when >30 min effort is supplied alongside >=2 efforts in 2-30 min");
  assert.equal(alassioClean.pointCount, 3);
  assert.deepEqual(alassioClean.excludedDurationsSec, [3600]);
  assert.equal(alassioClean.cpWatts, 342);
  assert.ok(alassioClean.cpWatts > (alassioNoDeclared.result.cpWatts as number));
  const alassioBase = alassioNoDeclared.result.recommendedPacingBaseline as {
    ftpWatts: number;
    cpWatts: number;
    retainDeclaredBaseline: boolean;
    summary: string;
  };
  assert.equal(alassioBase.ftpWatts, 342);
  assert.equal(alassioBase.cpWatts, 360);
  assert.equal(alassioBase.retainDeclaredBaseline, false);
  assert.ok(alassioBase.cpWatts >= alassioBase.ftpWatts);

  const treValliNoDeclared = calculateCyclingPhysiology({
    mode: "cp_wprime",
    model: "2p",
    weightKg: 72,
    effortSource: "single_ride_or_race",
    efforts: [
      { durationSec: 300, watts: 426 },
      { durationSec: 720, watts: 410 },
      { durationSec: 1200, watts: 380 },
      { durationSec: 3600, watts: 332 },
    ],
  });
  assert.equal(treValliNoDeclared.result.cpWatts, 348);
  assert.equal(treValliNoDeclared.result.estimatedFtpWatts, 361);
  const tvClean = treValliNoDeclared.result.canonical2To30MinFit as {
    cpWatts: number;
    excludedDurationsSec: number[];
  };
  assert.ok(tvClean && tvClean.cpWatts === 376 && tvClean.cpWatts > 348);
  assert.deepEqual(tvClean.excludedDurationsSec, [3600]);
  const tvBase = treValliNoDeclared.result.recommendedPacingBaseline as {
    ftpWatts: number;
    cpWatts: number;
    retainDeclaredBaseline: boolean;
  };
  assert.equal(tvBase.ftpWatts, 361);
  assert.equal(tvBase.cpWatts, 380);
  assert.equal(tvBase.retainDeclaredBaseline, false);

  // Morton 3P without declared FTP/CP also ALWAYS returns recommendedPacingBaseline with CP >= FTP
  const mortonNoDeclared = calculateCyclingPhysiology({
    mode: "cp_wprime",
    model: "morton3p",
    efforts: [
      { durationSec: 15, watts: 980 },
      { durationSec: 300, watts: 416 },
      { durationSec: 720, watts: 374 },
      { durationSec: 1200, watts: 360 },
    ],
  });
  const mBase = mortonNoDeclared.result.recommendedPacingBaseline as {
    ftpWatts: number;
    cpWatts: number;
    retainDeclaredBaseline: boolean;
  };
  assert.ok(mBase && mBase.cpWatts >= mBase.ftpWatts && mBase.ftpWatts >= 342);
  assert.equal(mBase.retainDeclaredBaseline, false);

  // 2P with >30 min effort + only 1 effort in 2-30 min cleanly omits canonical2To30MinFit while preserving CP >= FTP
  const singleShortPlus60m = calculateCyclingPhysiology({
    mode: "cp_wprime",
    model: "2p",
    effortSource: "single_ride_or_race",
    efforts: [
      { durationSec: 1200, watts: 360 },
      { durationSec: 3600, watts: 318 },
    ],
  });
  assert.equal("canonical2To30MinFit" in singleShortPlus60m.result, false);
  const sBase = singleShortPlus60m.result.recommendedPacingBaseline as {
    ftpWatts: number;
    cpWatts: number;
    retainDeclaredBaseline: boolean;
  };
  assert.ok(sBase && sBase.cpWatts >= sBase.ftpWatts && sBase.ftpWatts === 342 && sBase.cpWatts === 360);
  assert.equal(sBase.retainDeclaredBaseline, false);
});
