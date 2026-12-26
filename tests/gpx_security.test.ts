import test from "node:test";
import assert from "node:assert/strict";
import {
  analyzeRouteGpx,
  detectClimbsFromPoints,
  GpxSecurityError,
  parseGpxSafe,
  PayloadTooLargeError,
} from "../src/gpxParser.ts";
import { MAX_GPX_ANALYZED_POINTS, MAX_GPX_BYTES, MAX_GPX_RAW_POINTS } from "../src/types.ts";
import { executeToolCall } from "../src/tools.ts";

function makeSyntheticGpx(count: number, climbGainM = 400): string {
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

test("rejects XXE, Billion Laughs, DOCTYPE, SYSTEM, PUBLIC, custom/invalid numeric entities; accepts standard GPX 1.1 schemaLocation & printable numeric refs", () => {
  const attacks = [
    `<!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><gpx><trk><trkseg><trkpt lat="45" lon="9"><ele>100</ele></trkpt></trkseg></trk></gpx>`,
    `<!ENTITY lol "lol"><gpx><trkpt lat="45" lon="9"/><trkpt lat="45.1" lon="9"/></gpx>`,
    `<?xml-stylesheet type="text/xsl" href="https://evil.example/x.xsl"?><gpx><trkpt lat="45" lon="9"/><trkpt lat="45.1" lon="9"/></gpx>`,
    `<gpx><name>&secret;</name><trkpt lat="45" lon="9"/><trkpt lat="45.1" lon="9"/></gpx>`,
    `<gpx><name>&#0;</name><trkpt lat="45" lon="9"/><trkpt lat="45.1" lon="9"/></gpx>`,
    `<gpx><name>&#x07;</name><trkpt lat="45" lon="9"/><trkpt lat="45.1" lon="9"/></gpx>`,
    `<gpx><name>&#xD800;</name><trkpt lat="45" lon="9"/><trkpt lat="45.1" lon="9"/></gpx>`,
    `<gpx><name>&#x110000;</name><trkpt lat="45" lon="9"/><trkpt lat="45.1" lon="9"/></gpx>`,
    `<gpx><name>&#99999999;</name><trkpt lat="45" lon="9"/><trkpt lat="45.1" lon="9"/></gpx>`,
    `<gpx><trkpt lat="45" lon="9"/><!-- SYSTEM "http://evil" --><trkpt lat="45.1" lon="9"/></gpx>`,
    `<gpx><trkpt lat="45" lon="9"/><!-- PUBLIC "-//W3C//DTD" --><trkpt lat="45.1" lon="9"/></gpx>`,
  ];
  for (const payload of attacks) {
    assert.throws(() => parseGpxSafe(payload), GpxSecurityError, `should reject: ${payload.slice(0, 60)}`);
  }

  // Standard GPX 1.1 schemaLocation attributes and valid printable numeric character refs are accepted safely (zero network I/O)
  const validWithSchemaAndRefs = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
     xsi:schemaLocation="http://www.topografix.com/GPX/1/1 http://www.topografix.com/GPX/1/1/gpx.xsd">
  <metadata><name>L&#039;Eroica &#x27;27 &#65;</name></metadata>
  <trk><trkseg>
    <trkpt lat="45.0" lon="9.0"><ele>100</ele></trkpt>
    <trkpt lat="45.01" lon="9.01"><ele>150</ele></trkpt>
  </trkseg></trk>
</gpx>`;
  const parsed = parseGpxSafe(validWithSchemaAndRefs);
  assert.equal(parsed.rawPoints, 2);

  // Helpful TCX diagnostic message instead of generic root error
  assert.throws(
    () => parseGpxSafe(`<TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2"></TrainingCenterDatabase>`),
    (err: unknown) => err instanceof GpxSecurityError && /TCX/i.test(err.message),
  );
});

test("C1 FIXED: linear O(N) GPX scanner rejects 500 KB and 1.95 MB unclosed ReDoS payloads in < 500 ms", () => {
  // Warm up JIT before timing under parallel test execution
  parseGpxSafe(makeSyntheticGpx(20, 50));

  const payloads = [
    { label: "500KB unclosed trkpt", xml: "<gpx>" + '<trkpt lat="45" lon="10">'.repeat(20_000) + "</gpx>" },
    { label: "1.95MB unclosed trkpt", xml: "<gpx>" + '<trkpt lat="45" lon="10">'.repeat(78_000) + "</gpx>" },
    { label: "1.95MB unclosed start tag", xml: "<gpx>" + '<trkpt lat="45" '.repeat(120_000) + "</gpx>" },
    { label: "1.95MB unclosed ele", xml: "<gpx>" + '<trkpt lat="45" lon="10"><ele>100'.repeat(59_000) + "</gpx>" },
    { label: "1.95MB unclosed trkpt with single close", xml: "<gpx>" + '<trkpt lat="45" lon="10">'.repeat(78_000) + "</trkpt></gpx>" },
  ];

  for (const p of payloads) {
    const start = performance.now();
    assert.throws(() => parseGpxSafe(p.xml), GpxSecurityError, `${p.label} must throw GpxSecurityError`);
    const elapsedMs = performance.now() - start;
    assert.ok(elapsedMs < 500, `${p.label} took ${elapsedMs.toFixed(1)} ms (must be < 500 ms)`);
  }
});

test("H2/L3/N1/N2/N4 FIXED: rejects empty/bare-self-closing/non-decimal/hex elevation, clips error reflection, guards preset", () => {
  const bad = [
    `<gpx><trkpt lat="" lon=""><ele>100</ele></trkpt><trkpt lat="" lon="10"><ele>150</ele></trkpt></gpx>`,
    `<gpx><trkpt lat="45" lon="10"><ele>0x64</ele></trkpt><trkpt lat="45.01" lon="10.01"><ele>150</ele></trkpt></gpx>`,
    `<gpx><trkpt lat="45" lon="10"><ele>NaN</ele></trkpt><trkpt lat="45.01" lon="10.01"><ele>150</ele></trkpt></gpx>`,
    `<gpx><trkpt lat="45" lon="10"><ele>Infinity</ele></trkpt><trkpt lat="45.01" lon="10.01"><ele>150</ele></trkpt></gpx>`,
    `<gpx><trkpt lat="45" lon="10"><ele></ele></trkpt><trkpt lat="45.01" lon="10.01"><ele>150</ele></trkpt></gpx>`,
    `<gpx><trkpt lat="45" lon="10"><ele/></trkpt><trkpt lat="45.01" lon="10.01"><ele>150</ele></trkpt></gpx>`,
    `<gpx><trkpt lat="45" lon="10"><ele /></trkpt><trkpt lat="45.01" lon="10.01"><ele>150</ele></trkpt></gpx>`,
  ];
  for (const payload of bad) {
    assert.throws(() => parseGpxSafe(payload), GpxSecurityError, `should reject: ${payload.slice(0, 70)}`);
  }

  // N1: 1.95 MB invalid <ele> payload must produce a truncated (< 500 B) error message
  const hugeEle =
    '<gpx><trkpt lat="45" lon="10"><ele>' +
    "A".repeat(1_950_000) +
    '</ele></trkpt><trkpt lat="45.01" lon="10.01"><ele>100</ele></trkpt></gpx>';
  assert.throws(
    () => parseGpxSafe(hugeEle),
    (err: unknown) => {
      assert.ok(err instanceof GpxSecurityError);
      assert.ok(Buffer.byteLength(err.message, "utf8") < 500, `error too long: ${err.message.length}`);
      assert.ok(err.message.includes("..."));
      return true;
    },
  );

  // N4: prototype-chain keys rejected by detectClimbsFromPoints()
  const parsed = parseGpxSafe(makeSyntheticGpx(40, 200));
  for (const badPreset of ["constructor", "toString", "__proto__"]) {
    assert.throws(
      () => detectClimbsFromPoints(parsed.points, badPreset as never),
      RangeError,
      `preset '${badPreset}' must throw RangeError`,
    );
  }
});

test("enforces hard 2 MB byte limit with PayloadTooLargeError (statusCode 413)", () => {
  const oversized = "<gpx>" + " ".repeat(MAX_GPX_BYTES + 10) + "</gpx>";
  assert.throws(
    () => parseGpxSafe(oversized),
    (err: unknown) => err instanceof PayloadTooLargeError && err.statusCode === 413,
  );
});

test("rejects > 50,000 raw track points and out-of-bounds coordinates", () => {
  const pts = `<trkpt lat="45" lon="9"/>`.repeat(MAX_GPX_RAW_POINTS + 1);
  assert.throws(() => parseGpxSafe(`<gpx>${pts}</gpx>`), GpxSecurityError);

  assert.throws(
    () => parseGpxSafe(`<gpx><trkpt lat="95" lon="9"/><trkpt lat="45" lon="9"/></gpx>`),
    GpxSecurityError,
  );
  assert.throws(
    () => parseGpxSafe(`<gpx><trkpt lat="45" lon="9"><ele>12000</ele></trkpt><trkpt lat="45.01" lon="9"/></gpx>`),
    GpxSecurityError,
  );
});

test("downsamples > 4,000 points and produces W'-aware pacing without estimated_times", () => {
  const bigGpx = makeSyntheticGpx(6000, 500);
  const parsed = parseGpxSafe(bigGpx);
  assert.equal(parsed.rawPoints, 6000);
  assert.equal(parsed.downsampled, true);
  assert.ok(parsed.analyzedPoints <= MAX_GPX_ANALYZED_POINTS);

  const analyzed = analyzeRouteGpx({
    gpxXml: makeSyntheticGpx(400, 550),
    athlete: { ftpWatts: 260, weightKg: 72 },
    intent: "race",
    climbPreset: "major_climbs",
  });
  assert.ok(analyzed.routeSummary.climbsDetected >= 1);
  assert.ok(analyzed.climbs[0].raceReserve.race.wPrimePctAfter >= 0);
  assert.equal("estimated_times" in analyzed, false);
  assert.match(analyzed.privacyNote, /zero/i);
  assert.match(analyzed.safetyDisclaimer.en, /hyponatremia/i);
  assert.ok(analyzed.fuelingEstimate.choGPerH >= 30);
});

test("F1 FIXED: UTF-16 expanding uppercase chars (İ / U+0130) preserve exact GPX tag and attribute indices", () => {
  // 10 km, 1,000 m climb (500 m -> 1,500 m, 101 pts, 100 m spacing) with <name>İstanbul</name>
  const pts: string[] = [];
  for (let i = 0; i <= 100; i++) {
    const lat = 41.0 + i * 0.0009;
    const ele = 500 + i * 10;
    pts.push(`<trkpt lat="${lat.toFixed(6)}" lon="29.000000"><ele>${ele}</ele></trkpt>`);
  }
  const istanbulClimb = `<gpx><metadata><name>İstanbul</name></metadata><trk><trkseg>${pts.join("")}</trkseg></trk></gpx>`;
  const parsedClimb = parseGpxSafe(istanbulClimb);
  assert.equal(parsedClimb.rawPoints, 101);
  assert.equal(parsedClimb.minElevationM, 500);
  assert.equal(parsedClimb.maxElevationM, 1500);
  assert.ok(
    parsedClimb.elevationGainM >= 950 && parsedClimb.elevationGainM <= 1050,
    `Expected ~1000 m gain, got ${parsedClimb.elevationGainM}`,
  );

  // Explicit 2-point check with <name>İstanbul Granfondo</name>
  const twoPt = `<gpx><metadata><name>İstanbul Granfondo</name></metadata><trk><trkseg><trkpt lat="41.0" lon="29.0"><ele>10</ele></trkpt><trkpt lat="41.01" lon="29.01"><ele>110</ele></trkpt></trkseg></trk></gpx>`;
  const parsedTwo = parseGpxSafe(twoPt);
  assert.equal(parsedTwo.rawPoints, 2);
  assert.equal(parsedTwo.minElevationM, 10);
  assert.equal(parsedTwo.maxElevationM, 110);

  // 10x 'İ' before valid trackpoints + 'İ' inside attribute
  const tenI = `<gpx><name>${"İ".repeat(10)}</name><trkpt title="İstanbul" lat="41.0" lon="29.0"><ele>10</ele></trkpt><trkpt lat="41.01" lon="29.01"><ele>110</ele></trkpt></gpx>`;
  const parsedTenI = parseGpxSafe(tenI);
  assert.equal(parsedTenI.rawPoints, 2);
  assert.equal(parsedTenI.minElevationM, 10);
  assert.equal(parsedTenI.maxElevationM, 110);
});

test("F2 FIXED: cumulative elevation hysteresis preserves steady high-resolution and downsampled climb gain", () => {
  // 2,501-pt steady 10 km 10% climb (500 m -> 1,500 m, 0.4 m/pt — previously collapsed to 0 m!)
  const steadyPts: string[] = [];
  for (let i = 0; i <= 2500; i++) {
    const lat = 46.0 + (i / 2500) * 0.09;
    const ele = 500 + (i / 2500) * 1000;
    steadyPts.push(`<trkpt lat="${lat.toFixed(6)}" lon="11.000000"><ele>${ele.toFixed(2)}</ele></trkpt>`);
  }
  const steady = parseGpxSafe(`<gpx><trk><trkseg>${steadyPts.join("")}</trkseg></trk></gpx>`);
  assert.equal(steady.rawPoints, 2501);
  assert.equal(steady.downsampled, false);
  assert.ok(
    steady.elevationGainM >= 950 && steady.elevationGainM <= 1050,
    `Expected ~1000 m steady gain, got ${steady.elevationGainM}`,
  );

  // 5,001-pt downsampled climb/descent (500 -> 1500 -> 500 m)
  const upDownPts: string[] = [];
  for (let i = 0; i <= 5000; i++) {
    const frac = i / 5000;
    const lat = 46.0 + frac * 0.2;
    const ele = frac <= 0.5 ? 500 + (frac / 0.5) * 1000 : 1500 - ((frac - 0.5) / 0.5) * 1000;
    upDownPts.push(`<trkpt lat="${lat.toFixed(6)}" lon="11.000000"><ele>${ele.toFixed(2)}</ele></trkpt>`);
  }
  const upDown = parseGpxSafe(`<gpx><trk><trkseg>${upDownPts.join("")}</trkseg></trk></gpx>`);
  assert.equal(upDown.downsampled, true);
  assert.ok(
    upDown.elevationGainM >= 950 && upDown.elevationGainM <= 1050,
    `Expected ~1000 m downsampled gain, got ${upDown.elevationGainM}`,
  );
  assert.ok(
    upDown.elevationLossM >= 950 && upDown.elevationLossM <= 1050,
    `Expected ~1000 m downsampled loss, got ${upDown.elevationLossM}`,
  );
});

test("R3-1/R3-3/R3-4 FIXED: clips 1.95 MB custom entity, prevents lone surrogates & control chars, rejects <ele/ > and <ele/\\t>", () => {
  const loneSurrogateRe = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
  const controlCharRe = /[\x00-\x1f\x7f]/;

  // R3-1: 1.95 MB custom entity payload
  const entXml = `<gpx><trkpt lat="45" lon="10"><name>&${"A".repeat(1_950_000)};</name><ele>100</ele></trkpt><trkpt lat="45.01" lon="10.01"><ele>100</ele></trkpt></gpx>`;
  assert.throws(
    () => parseGpxSafe(entXml),
    (err: unknown) => {
      assert.ok(err instanceof GpxSecurityError);
      assert.ok(Buffer.byteLength(err.message, "utf8") < 500, `entity err too long: ${err.message.length}`);
      assert.ok(err.message.includes("..."));
      return true;
    },
  );
  const toolRes = executeToolCall("analyze_route_gpx", {
    gpxXml: entXml,
    athlete: { ftpWatts: 250, weightKg: 70 },
  });
  assert.equal(toolRes.isError, true);
  assert.ok(Buffer.byteLength(JSON.stringify(toolRes), "utf8") < 500);

  // R3-3: surrogate boundary and control/ANSI sanitization
  const emojiEle = `<gpx><trkpt lat="45" lon="10"><ele>${"a".repeat(47)}🚴${"b".repeat(100)}</ele></trkpt><trkpt lat="45.01" lon="10.01"><ele>100</ele></trkpt></gpx>`;
  assert.throws(
    () => parseGpxSafe(emojiEle),
    (err: unknown) => {
      assert.ok(err instanceof GpxSecurityError);
      assert.equal(loneSurrogateRe.test(err.message), false, "must not emit lone UTF-16 surrogate");
      assert.ok(err.message.includes("🚴"));
      assert.ok(err.message.includes("..."));
      return true;
    },
  );

  const loneInInput = `<gpx><trkpt lat="45" lon="10"><ele>${"a".repeat(47)}\uD83D${"b".repeat(100)}</ele></trkpt><trkpt lat="45.01" lon="10.01"><ele>100</ele></trkpt></gpx>`;
  assert.throws(
    () => parseGpxSafe(loneInInput),
    (err: unknown) => {
      assert.ok(err instanceof GpxSecurityError);
      assert.equal(loneSurrogateRe.test(err.message), false, "must replace unpaired input surrogate");
      return true;
    },
  );

  const ctlEle = `<gpx><trkpt lat="45" lon="10"><ele>\x1b[31mFAKE\nLINE2\r\t\x00\x07\x1b[0m${"X".repeat(100)}</ele></trkpt><trkpt lat="45.01" lon="10.01"><ele>100</ele></trkpt></gpx>`;
  assert.throws(
    () => parseGpxSafe(ctlEle),
    (err: unknown) => {
      assert.ok(err instanceof GpxSecurityError);
      assert.equal(controlCharRe.test(err.message), false, "must strip control/ANSI characters");
      return true;
    },
  );

  // R3-4: malformed self-closing <ele/ > and <ele/\t> rejected
  for (const badEle of [
    `<gpx><trkpt lat="45" lon="10"><ele/ ></trkpt><trkpt lat="45.01" lon="10.01"><ele>100</ele></trkpt></gpx>`,
    `<gpx><trkpt lat="45" lon="10"><ele/\t></trkpt><trkpt lat="45.01" lon="10.01"><ele>100</ele></trkpt></gpx>`,
    `<gpx><trkpt lat="45" lon="10"><ele/\n></trkpt><trkpt lat="45.01" lon="10.01"><ele>100</ele></trkpt></gpx>`,
    `<gpx><trkpt lat="45" lon="10"><ele/foo="1"/></trkpt><trkpt lat="45.01" lon="10.01"><ele>100</ele></trkpt></gpx>`,
  ]) {
    assert.throws(() => parseGpxSafe(badEle), GpxSecurityError, `should reject: ${badEle}`);
  }
});
