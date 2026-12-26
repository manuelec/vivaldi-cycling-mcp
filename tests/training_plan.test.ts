import test from "node:test";
import assert from "node:assert/strict";

import {
  classifyAthleteLevel,
  generateTrainingPlan,
  getTrainingWorkoutCatalog,
  MESOCYCLE_TYPES,
  type MesocycleType,
  type RiderProfile,
  type TrainingPlanInput,
} from "../src/trainingPlan.ts";
import { executeToolCall, InvalidParamsError } from "../src/tools.ts";

const HARD_HIT_ZONES = new Set([
  "sweetspot",
  "norwegian_subthreshold",
  "threshold",
  "vo2max",
  "anaerobic",
]);
const ANY_HIT_ZONES = new Set([
  "tempo",
  "sweetspot",
  "norwegian_subthreshold",
  "threshold",
  "vo2max",
  "anaerobic",
]);

function recomputeCogganFromBlocks(
  blocks: ReturnType<typeof getTrainingWorkoutCatalog>[number]["blocks"],
): { durationMin: number; ifVal: number; tss: number } {
  let totalMin = 0;
  let fourthSum = 0;
  const add = (min: number, pctMid: number) => {
    totalMin += min;
    fourthSum += min * Math.pow(pctMid / 100, 4);
  };
  for (const b of blocks) {
    const mid = (b.pctFtpLow + b.pctFtpHigh) * 0.5;
    const reps = b.repeats && b.repeats > 1 ? b.repeats : 1;
    for (let r = 0; r < reps; r++) {
      add(b.durationMin, mid);
      if (r < reps - 1 && b.recoveryMin && b.recoveryMin > 0) {
        add(b.recoveryMin, b.recoveryPctFtp ?? 50);
      }
    }
  }
  if (totalMin === 0) return { durationMin: 0, ifVal: 0, tss: 0 };
  const ifVal = Math.pow(fourthSum / totalMin, 0.25);
  const tss = Math.round(ifVal * ifVal * (totalMin / 60) * 100);
  return { durationMin: Math.round(totalMin * 10) / 10, ifVal, tss };
}

test("TP-1: Coggan interval math integrity across all workout catalog templates", () => {
  const catalog = getTrainingWorkoutCatalog();
  assert.ok(catalog.length >= 35, `Expected >= 35 workout templates, got ${catalog.length}`);

  for (const w of catalog) {
    const check = recomputeCogganFromBlocks(w.blocks);
    assert.equal(w.durationMin, check.durationMin, `${w.id}: duration mismatch`);
    assert.ok(Math.abs(w.tss - check.tss) <= 1, `${w.id}: TSS ${w.tss} vs recomputed ${check.tss}`);
    assert.ok(
      Math.abs(w.intensityFactor - Math.round(check.ifVal * 100) / 100) <= 0.01,
      `${w.id}: IF mismatch`,
    );
    if (w.durationMin >= 60) {
      assert.ok(
        w.intensityFactor <= 1.0,
        `${w.id}: impossible IF=${w.intensityFactor} for ${w.durationMin}-min session`,
      );
    }
  }

  // Watt scaling linearity check: 300 W vs 200 W FTP
  const makeBase = (ftpWatts: number): TrainingPlanInput => ({
    athlete: { ftpWatts, weightKg: 70, currentCtl: 60 },
    goal: { mesocycleType: "threshold_development", numWeeks: 1, mode: "tss", weeklyTss: 400 },
    schedule: { availableDays: [false, true, false, true, false, false, true] },
  });
  const p200 = generateTrainingPlan(makeBase(200));
  const p300 = generateTrainingPlan(makeBase(300));
  const s200 = p200.weeks[0].sessions.find((s) => s.zone === "threshold")!;
  const s300 = p300.weeks[0].sessions.find((s) => s.zone === "threshold")!;
  assert.ok(s200 && s300, "Expected threshold sessions in both plans");
  const w200 = s200.intervals.find((b) => b.phase === "work")!;
  const w300 = s300.intervals.find((b) => b.phase === "work")!;
  assert.ok(Math.abs(w300.wattsLow / w200.wattsLow - 1.5) < 0.05, "Watts must scale linearly with FTP");
});

test("TP-2: Stress matrix — 11 mesocycles × multiple profiles/levels/modes all pass validation.valid === true", () => {
  const athletes: Array<{ label: string; ftpWatts: number; weightKg: number; ctl: number; weeklyHours: number; weeklyTss: number }> = [
    { label: "Cat4_hours", ftpWatts: 215, weightKg: 74, ctl: 45, weeklyHours: 7, weeklyTss: 360 },
    { label: "Cat3_tss", ftpWatts: 265, weightKg: 72, ctl: 65, weeklyHours: 9, weeklyTss: 480 },
    { label: "Cat2_hours", ftpWatts: 300, weightKg: 72, ctl: 80, weeklyHours: 12, weeklyTss: 620 },
  ];
  const profiles: RiderProfile[] = ["all_rounder", "climber", "sprinter"];

  let count = 0;
  for (const meso of MESOCYCLE_TYPES) {
    for (const ath of athletes) {
      for (const mode of ["hours", "tss"] as const) {
        const riderProfile = profiles[count % profiles.length];
        const numWeeks = meso === "granfondo_prep" ? 6 : meso === "peak_taper" ? 2 : 4;
        const plan = generateTrainingPlan({
          athlete: {
            ftpWatts: ath.ftpWatts,
            weightKg: ath.weightKg,
            currentCtl: ath.ctl,
            riderProfile,
          },
          goal: {
            mesocycleType: meso as MesocycleType,
            numWeeks,
            mode,
            ...(mode === "hours" ? { weeklyHours: ath.weeklyHours } : { weeklyTss: ath.weeklyTss }),
          },
          schedule: {
            availableDays: [true, true, true, true, false, true, true],
            trainingDaysPerWeek: 5,
            preferredLongDay: "sunday",
          },
        });
        assert.equal(
          plan.validation.valid,
          true,
          `Matrix failure for ${meso}/${ath.label}/${mode}/${riderProfile}: ${plan.validation.warnings.join(" | ")}`,
        );
        count++;
      }
    }
  }
  assert.equal(count, 66);
});

test("TP-3: Hard weekday duration caps & exact trainingDaysPerWeek honored without hours blowup", () => {
  const caps: Array<number | null> = [60, 60, 60, 60, 60, 240, 180];
  const plan = generateTrainingPlan({
    athlete: { ftpWatts: 310, weightKg: 72, currentCtl: 75 },
    goal: { mesocycleType: "threshold_development", numWeeks: 4, mode: "hours", weeklyHours: 8 },
    schedule: {
      availableDays: [true, true, true, true, true, true, true],
      trainingDaysPerWeek: 4,
      preferredLongDay: "saturday",
      maxSessionMinutesByDay: caps,
    },
  });

  assert.equal(plan.validation.valid, true, plan.validation.warnings.join(" | "));
  for (const week of plan.weeks) {
    assert.ok(
      week.trainingDaysCount <= 4,
      `W${week.weekNumber}: active days ${week.trainingDaysCount} > 4`,
    );
    for (const s of week.sessions) {
      const cap = caps[s.dayIndex];
      if (cap !== null && s.workoutId !== "rest_day") {
        assert.ok(
          s.durationMin <= cap,
          `W${week.weekNumber} ${s.dayName}: ${s.durationMin}m > cap ${cap}m`,
        );
      }
    }
    assert.ok(
      week.actualMinutes <= 10.5 * 60,
      `W${week.weekNumber}: hours blowup (${week.actualMinutes}m for 8h target)`,
    );
  }
});

test("TP-4: 7-day availability recovery week always has >=1 rest day, zero HIT, and <= prior build max duration", () => {
  const plan = generateTrainingPlan({
    athlete: { ftpWatts: 340, weightKg: 72, currentCtl: 85 },
    goal: { mesocycleType: "base_building", numWeeks: 8, mode: "hours", weeklyHours: 12 },
    schedule: {
      availableDays: [true, true, true, true, true, true, true],
      trainingDaysPerWeek: 7,
      preferredLongDay: "saturday",
    },
  });

  assert.equal(plan.validation.valid, true, plan.validation.warnings.join(" | "));
  let maxBuildDur = 0;
  let recoveryWeeksSeen = 0;
  for (const w of plan.weeks) {
    if (w.isRecoveryWeek) {
      recoveryWeeksSeen++;
      assert.ok(w.restDaysCount >= 1, `W${w.weekNumber}: recovery week missing rest day`);
      const recHit = w.sessions.filter((s) => ANY_HIT_ZONES.has(s.zone));
      assert.equal(recHit.length, 0, `W${w.weekNumber}: HIT inside recovery week`);
      const longestRec = Math.max(...w.sessions.map((s) => s.durationMin));
      if (maxBuildDur > 0) {
        assert.ok(
          longestRec <= maxBuildDur,
          `W${w.weekNumber}: recovery longest ${longestRec}m > prior build max ${maxBuildDur}m`,
        );
      }
    } else {
      maxBuildDur = Math.max(maxBuildDur, ...w.sessions.map((s) => s.durationMin));
    }
  }
  assert.ok(recoveryWeeksSeen >= 2, "Expected >= 2 recovery weeks in 8-week block");
});

test("TP-5: Beginner / Untrained / Cat5 safety caps prevent excessive daily TSS and maximal VO2max", () => {
  for (const tc of [
    { label: "Untrained", ftpWatts: 80, weightKg: 70, expectedCap: 65 },
    { label: "Cat5 Beginner", ftpWatts: 150, weightKg: 75, expectedCap: 90 },
  ]) {
    const level = classifyAthleteLevel(tc.ftpWatts / tc.weightKg);
    assert.equal(level.label, tc.label);
    assert.equal(level.maxDailyTss, tc.expectedCap);

    const plan = generateTrainingPlan({
      athlete: { ftpWatts: tc.ftpWatts, weightKg: tc.weightKg, currentCtl: 20 },
      goal: { mesocycleType: "vo2max_block", numWeeks: 3, mode: "tss", weeklyTss: 500 },
      schedule: { availableDays: [true, true, false, true, true, true, false] },
    });

    assert.equal(plan.validation.valid, true, `${tc.label}: ${plan.validation.warnings.join(" | ")}`);
    for (const w of plan.weeks) {
      for (const s of w.sessions) {
        assert.ok(
          s.tss <= tc.expectedCap,
          `${tc.label} W${w.weekNumber} ${s.dayName}: ${s.tss} TSS > cap ${tc.expectedCap}`,
        );
        assert.notEqual(s.zone, "vo2max", `${tc.label} must not be assigned maximal VO2max repeats`);
        assert.notEqual(s.zone, "long_endurance", `${tc.label} must not be assigned long rides`);
      }
    }
  }
});

test("TP-6: Polarized 80/20 strictness, Norwegian sub-threshold purity, and amateur VO2max shock cap", () => {
  const pol = generateTrainingPlan({
    athlete: { ftpWatts: 280, weightKg: 70, currentCtl: 75 },
    goal: { mesocycleType: "polarized", numWeeks: 4, mode: "hours", weeklyHours: 10 },
    schedule: { availableDays: [true, true, true, true, false, true, true], trainingDaysPerWeek: 5 },
  });
  assert.equal(pol.validation.valid, true, pol.validation.warnings.join(" | "));
  for (const w of pol.weeks) {
    for (const s of w.sessions) {
      assert.equal(
        s.zone === "tempo" || s.zone === "sweetspot" || s.zone === "threshold",
        false,
        `Polarized W${w.weekNumber} ${s.dayName} leaked mid-zone '${s.zone}'`,
      );
    }
    if (!w.isRecoveryWeek) {
      assert.ok(
        w.zoneDistributionPct.lowPct >= 75,
        `Polarized W${w.weekNumber} lowPct=${w.zoneDistributionPct.lowPct}% < 75%`,
      );
    }
  }

  const nor = generateTrainingPlan({
    athlete: { ftpWatts: 285, weightKg: 70, currentCtl: 75 },
    goal: { mesocycleType: "norwegian_subthreshold", numWeeks: 4, mode: "hours", weeklyHours: 9 },
    schedule: { availableDays: [true, true, false, true, true, true, false] },
  });
  assert.equal(nor.validation.valid, true, nor.validation.warnings.join(" | "));
  const norWorkouts = nor.weeks.flatMap((w) => w.sessions).filter((s) => s.zone === "norwegian_subthreshold");
  assert.ok(norWorkouts.length >= 4, "Expected Norwegian sub-threshold sessions");

  // Amateur (< 3.7 W/kg) VO2max shock cap <= 2 HIT/week
  const amVo2 = generateTrainingPlan({
    athlete: { ftpWatts: 230, weightKg: 72, currentCtl: 55 }, // 3.19 W/kg
    goal: { mesocycleType: "vo2max_block", numWeeks: 3, mode: "tss", weeklyTss: 420 },
    schedule: { availableDays: [true, true, true, true, true, true, false] },
  });
  assert.equal(amVo2.validation.valid, true, amVo2.validation.warnings.join(" | "));
  for (const w of amVo2.weeks) {
    const hardCount = w.sessions.filter((s) => HARD_HIT_ZONES.has(s.zone)).length;
    assert.ok(hardCount <= 2, `Amateur VO2max W${w.weekNumber} assigned ${hardCount} hard sessions (>2)`);
  }
});

test("TP-7: Cross-week HIT spacing >= 48h (including Sunday -> Monday) across 8 weeks", () => {
  const plan = generateTrainingPlan({
    athlete: { ftpWatts: 310, weightKg: 70, currentCtl: 80 },
    goal: { mesocycleType: "threshold_development", numWeeks: 8, mode: "tss", weeklyTss: 520 },
    schedule: { availableDays: [true, true, true, true, true, true, true] },
  });
  assert.equal(plan.validation.valid, true, plan.validation.warnings.join(" | "));

  let lastHardDay = -99;
  plan.weeks.forEach((w, wi) => {
    for (const s of w.sessions) {
      if (HARD_HIT_ZONES.has(s.zone)) {
        const g = wi * 7 + s.dayIndex;
        assert.ok(
          g - lastHardDay >= 2,
          `HIT spacing violation W${w.weekNumber} ${s.dayName} (gap=${g - lastHardDay})`,
        );
        lastHardDay = g;
      }
    }
  });
});

test("TP-8: PMC simulation, acute fatigue gate (TSB < -25), returning_from_break, off_season_transition, and taper freshness", () => {
  // Acute fatigue gate: CTL=60, ATL=95 -> TSB=-35
  const fatigued = generateTrainingPlan({
    athlete: { ftpWatts: 270, weightKg: 72, currentCtl: 60, currentAtl: 95 },
    goal: { mesocycleType: "vo2max_block", numWeeks: 3, mode: "hours", weeklyHours: 9 },
    schedule: { availableDays: [true, true, true, true, false, true, true] },
  });
  assert.equal(fatigued.validation.valid, true, fatigued.validation.warnings.join(" | "));
  assert.equal(fatigued.summary.startingTsb, -35);
  assert.equal(fatigued.weeks[0].isRecoveryWeek, true);
  assert.ok(fatigued.weeks[0].sessions.every((s) => !ANY_HIT_ZONES.has(s.zone)));
  assert.ok(fatigued.adjustmentsApplied.some((a) => /TSB < -25/i.test(a)));

  // Returning from break
  const comeback = generateTrainingPlan({
    athlete: { ftpWatts: 260, weightKg: 70, currentCtl: 40, readinessState: "returning_from_break" },
    goal: { mesocycleType: "threshold_development", numWeeks: 4, mode: "hours", weeklyHours: 8 },
    schedule: { availableDays: [true, true, false, true, false, true, true] },
  });
  assert.equal(comeback.validation.valid, true, comeback.validation.warnings.join(" | "));
  assert.equal(comeback.weeks[0].isRecoveryWeek, true);
  assert.equal(comeback.weeks[1].isRecoveryWeek, true);

  // Off-season transition
  const off = generateTrainingPlan({
    athlete: { ftpWatts: 260, weightKg: 70, currentCtl: 50, readinessState: "off_season_transition" },
    goal: { mesocycleType: "base_building", numWeeks: 3, mode: "hours", weeklyHours: 7 },
    schedule: { availableDays: [true, true, true, true, true, true, true] },
  });
  assert.equal(off.validation.valid, true, off.validation.warnings.join(" | "));
  for (const w of off.weeks) {
    assert.ok(w.restDaysCount >= 2, `Off-season W${w.weekNumber} must have >= 2 rest days`);
    assert.ok(w.sessions.every((s) => !ANY_HIT_ZONES.has(s.zone)));
  }

  // Taper freshness: ending TSB improves sharply over pre-taper
  const taper = generateTrainingPlan({
    athlete: { ftpWatts: 280, weightKg: 70, currentCtl: 70, currentAtl: 78 },
    goal: { mesocycleType: "peak_taper", numWeeks: 2, mode: "hours", weeklyHours: 9, targetRaceDayIndex: 6 },
    schedule: { availableDays: [true, true, false, true, false, true, true] },
  });
  assert.equal(taper.validation.valid, true, taper.validation.warnings.join(" | "));
  assert.ok(
    taper.summary.endingTsb > taper.summary.startingTsb,
    `Expected taper endingTsb (${taper.summary.endingTsb}) > startingTsb (${taper.summary.startingTsb})`,
  );
  const satSession = taper.weeks[1].sessions.find((s) => s.dayIndex === 5)!;
  assert.equal(satSession.zone, "openers", "Expected Saturday openers before Sunday race");
});

test("TP-9: Multi-phase macrocycle (8w granfondo_prep, 6w race_specific) & transparent adjustments on peak_taper/vo2max_block > limit", () => {
  const gf = generateTrainingPlan({
    athlete: { ftpWatts: 280, weightKg: 72, currentCtl: 68 },
    goal: { mesocycleType: "granfondo_prep", numWeeks: 8, mode: "hours", weeklyHours: 10 },
    schedule: { availableDays: [true, true, false, true, false, true, true] },
  });
  assert.equal(gf.validation.valid, true, gf.validation.warnings.join(" | "));
  assert.equal(gf.weeks.length, 8);
  assert.equal(gf.weeks[6].phase, "sharpening");
  assert.equal(gf.weeks[7].phase, "race_taper");
  assert.ok(gf.weeks[7].actualTss < gf.weeks[5].actualTss, "Taper week must drop load");

  const longPeak = generateTrainingPlan({
    athlete: { ftpWatts: 270, weightKg: 70, currentCtl: 65 },
    goal: { mesocycleType: "peak_taper", numWeeks: 5, mode: "hours", weeklyHours: 8 },
    schedule: { availableDays: [true, true, false, true, false, true, true] },
  });
  assert.equal(longPeak.validation.valid, true, longPeak.validation.warnings.join(" | "));
  assert.equal(longPeak.weeks.length, 5);
  assert.ok(longPeak.adjustmentsApplied.some((a) => /Bosquet/i.test(a)));

  const longVo2 = generateTrainingPlan({
    athlete: { ftpWatts: 300, weightKg: 70, currentCtl: 75 },
    goal: { mesocycleType: "vo2max_block", numWeeks: 5, mode: "tss", weeklyTss: 500 },
    schedule: { availableDays: [true, true, true, true, false, true, true] },
  });
  assert.equal(longVo2.validation.valid, true, longVo2.validation.warnings.join(" | "));
  assert.equal(longVo2.weeks.length, 5);
  assert.ok(longVo2.adjustmentsApplied.some((a) => /Buchheit/i.test(a)));
});

test("TP-10: Extreme edge cases (CTL=0, weekday-only, weekend-only) & InvalidParamsError rejections", () => {
  const ctl0 = generateTrainingPlan({
    athlete: { ftpWatts: 180, weightKg: 72, currentCtl: 0 },
    goal: { mesocycleType: "base_building", numWeeks: 3, mode: "tss", weeklyTss: 400 },
    schedule: { availableDays: [true, true, false, true, false, true, false] },
  });
  assert.equal(ctl0.validation.valid, true, ctl0.validation.warnings.join(" | "));
  assert.ok(Number.isFinite(ctl0.summary.endingCtl) && Number.isFinite(ctl0.summary.endingTsb));
  assert.ok(ctl0.summary.adjustedWeeklyTss <= 210);

  const weekdayOnly = generateTrainingPlan({
    athlete: { ftpWatts: 260, weightKg: 70, currentCtl: 55 },
    goal: { mesocycleType: "threshold_development", numWeeks: 2, mode: "hours", weeklyHours: 5 },
    schedule: { availableDays: [true, true, true, true, true, false, false] },
  });
  assert.equal(weekdayOnly.validation.valid, true, weekdayOnly.validation.warnings.join(" | "));
  assert.equal(weekdayOnly.weeks[0].sessions[5].workoutId, "rest_day");
  assert.equal(weekdayOnly.weeks[0].sessions[6].workoutId, "rest_day");

  const weekendOnly = generateTrainingPlan({
    athlete: { ftpWatts: 260, weightKg: 70, currentCtl: 40 },
    goal: { mesocycleType: "base_building", numWeeks: 2, mode: "hours", weeklyHours: 6 },
    schedule: { availableDays: [false, false, false, false, false, true, true] },
  });
  assert.equal(weekendOnly.validation.valid, true, weekendOnly.validation.warnings.join(" | "));

  // Invalid inputs via tools.ts throw InvalidParamsError (-32602)
  const badPayloads: Array<Record<string, unknown>> = [
    {
      athlete: { ftpWatts: 250, weightKg: 70 },
      goal: { mesocycleType: "polarized", numWeeks: 4, mode: "hours" }, // missing weeklyHours
      schedule: { availableDays: [true, true, false, true, false, true, false] },
    },
    {
      athlete: { ftpWatts: 250, weightKg: 70 },
      goal: { mesocycleType: "polarized", numWeeks: 4, mode: "tss" }, // missing weeklyTss
      schedule: { availableDays: [true, true, false, true, false, true, false] },
    },
    {
      athlete: { ftpWatts: 250, weightKg: 70 },
      goal: { mesocycleType: "polarized", numWeeks: 4, mode: "hours", weeklyHours: 8 },
      schedule: { availableDays: [true, false, false, false, false, false, false] }, // <2 true
    },
    {
      athlete: { ftpWatts: 250, weightKg: 70 },
      goal: { mesocycleType: "polarized", numWeeks: 4, mode: "hours", weeklyHours: 8 },
      schedule: {
        availableDays: [true, true, false, true, false, false, false],
        trainingDaysPerWeek: 5, // exceeds true count (3)
      },
    },
    {
      athlete: { ftpWatts: 250, weightKg: 70 },
      goal: { mesocycleType: "polarized", numWeeks: 4, mode: "hours", weeklyHours: 8 },
      schedule: {
        availableDays: [true, true, false, true, false, true, false],
        maxSessionMinutesByDay: [60, 60, 60], // wrong length
      },
    },
    {
      athlete: { ftpWatts: 250, weightKg: 70 },
      goal: { mesocycleType: "polarized", numWeeks: 15, mode: "hours", weeklyHours: 8 }, // >12
      schedule: { availableDays: [true, true, false, true, false, true, false] },
    },
  ];
  for (const payload of badPayloads) {
    assert.throws(
      () => executeToolCall("generate_training_plan", payload),
      InvalidParamsError,
      `Expected InvalidParamsError for ${JSON.stringify(payload)}`,
    );
  }
});
