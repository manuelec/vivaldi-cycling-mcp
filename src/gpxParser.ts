/**
 * Hardened, zero-DOM, pure-TypeScript GPX parser & stateless route analyzer.
 *
 * Security invariants:
 * - Hard UTF-8 byte limit: <= 2,000,000 bytes (throws PayloadTooLargeError -> HTTP 413).
 * - Non-entity-expanding scanner: strictly rejects <!DOCTYPE, <!ENTITY, SYSTEM, PUBLIC,
 *   and <?xml-stylesheet directives (zero XXE, zero Billion Laughs, zero outbound fetch).
 * - Allows standard Topografix GPX 1.1 xsi:schemaLocation attribute (never fetched) and
 *   valid printable XML 1.0 numeric character references (&#NNN; / &#xHHH;).
 * - Hard raw point cap: rejects > 50,000 <trkpt>/<rtept> points.
 * - Downsamples display/output points cleanly to <= 4,000 points preserving distance/elevation extrema.
 * - Validates finite coordinate bounds (lat [-90,90], lon [-180,180], ele [-500,9000]).
 * - Hard CPU execution budget (maxCpuMs = 5,000).
 *
 * Scientific parity:
 * - Exact pure-TS port of Vivaldi's canonical elevation smoothing (savgol moving avg + 2x Gaussian σ=8),
 *   ADR-071 P5b route elevation gain, ADR-071 P5c climb detection & snapping, and climb classification
 *   from mcp/compiled-algorithms/analysisEngine.cjs and climbDetection.cjs.
 * - Rider-specific segment physics timing (flat/climb/descent) via unified physics.ts.
 * - Full W'-aware climb pacing (NEVER emits estimated_times VAM table!).
 */

import {
  CLIMB_DETECTION_PRESETS,
  GPX_MAX_CPU_MS,
  MAX_GPX_ANALYZED_POINTS,
  MAX_GPX_BYTES,
  MAX_GPX_RAW_POINTS,
  PRIVACY_NOTE,
  SAFETY_DISCLAIMERS,
  SOURCE_URLS,
  type AthleteInput,
  type ClimbDetectionPreset,
  type ClimbInput,
  type EnvironmentInput,
  type EquipmentInput,
  type PacingIntent,
  type SafetyDisclaimerPair,
  type SensitivityHint,
} from "./types.ts";
import {
  calculateAltitudePowerFactor,
  calculateHeatPowerFactor,
  classifyClimb,
  formatClimbTimeLabel,
  getAthleteParams,
  optimizeClimbPacing,
  resolvePhysics,
  solveVelocityFromPower,
  type ClimbPacingOutputItem,
} from "./physics.ts";
import { calculateFuelingPlan, type FuelingPlanOutput } from "./fueling.ts";
import { clipDiagnosticSample } from "./security.ts";

export class PayloadTooLargeError extends Error {
  readonly statusCode = 413;
  constructor(message: string) {
    super(message);
    this.name = "PayloadTooLargeError";
  }
}

export class GpxSecurityError extends Error {
  readonly statusCode = 422;
  constructor(message: string) {
    super(message);
    this.name = "GpxSecurityError";
  }
}

export interface GpxPoint {
  lat: number;
  lon: number;
  ele: number;
  distM: number;
}

export interface ElevationProfilePointInput {
  distanceKm: number;
  elevationM: number;
}

export interface ParsedGpxRoute {
  rawPoints: number;
  analyzedPoints: number;
  downsampled: boolean;
  distanceKm: number;
  elevationGainM: number;
  elevationLossM: number;
  minElevationM: number;
  maxElevationM: number;
  points: GpxPoint[];
  /** Full-resolution [distanceM, smoothedElevationM] used by canonical climb detection. */
  smoothedProfile: Array<[number, number]>;
}

const FORBIDDEN_XML_PATTERNS: ReadonlyArray<[RegExp, string]> = [
  [/<!\s*DOCTYPE\b/i, "XML DOCTYPE declarations are forbidden."],
  [/<!\s*ENTITY\b/i, "XML ENTITY declarations are forbidden (anti-XXE / Billion Laughs)."],
  [/\bSYSTEM\s+["']/i, "External SYSTEM identifiers are forbidden."],
  [/\bPUBLIC\s+["']/i, "External PUBLIC identifiers are forbidden."],
  [/<\?xml-stylesheet\b/i, "XML stylesheet processing instructions are forbidden."],
];

const STRICT_DECIMAL_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
const TEXT_ENCODER = new TextEncoder();
const PRODUCTION_SMOOTH_SIGMA = 8;
const PRODUCTION_WINDOW_LENGTH = 50;

export function utf8ByteLength(input: string): number {
  return TEXT_ENCODER.encode(input).byteLength;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function isValidXml10Scalar(cp: number): boolean {
  return (
    cp === 0x09 ||
    cp === 0x0a ||
    cp === 0x0d ||
    (cp >= 0x20 && cp <= 0xd7ff) ||
    (cp >= 0xe000 && cp <= 0xfffd) ||
    (cp >= 0x10000 && cp <= 0x10ffff)
  );
}

function haversineMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6_371_000;
  const toRad = Math.PI / 180;
  const dLat = (lat2 - lat1) * toRad;
  const dLon = (lon2 - lon1) * toRad;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function parseStrictDecimal(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed || !STRICT_DECIMAL_RE.test(trimmed)) return null;
  const num = Number(trimmed);
  return Number.isFinite(num) ? num : null;
}

function isAttrNameBoundary(ch: number): boolean {
  // whitespace: space, tab, LF, CR
  return ch === 32 || ch === 9 || ch === 10 || ch === 13;
}

/**
 * ASCII-only lowercasing (A-Z -> a-z) preserving exact 1:1 UTF-16 code-unit indices.
 * Prevents String.prototype.toLowerCase() length expansions such as U+0130 ('İ' -> 'i\u0307').
 */
function asciiLowerCase(input: string): string {
  let out = "";
  let lastFlush = 0;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    if (ch >= 65 && ch <= 90) {
      if (i > lastFlush) out += input.slice(lastFlush, i);
      out += String.fromCharCode(ch + 32);
      lastFlush = i + 1;
    }
  }
  if (lastFlush === 0) return input;
  return lastFlush < input.length ? out + input.slice(lastFlush) : out;
}

function extractAttr(attrs: string, name: string): number | null {
  const lower = asciiLowerCase(attrs);
  const target = asciiLowerCase(name);
  let searchFrom = 0;

  while (searchFrom < lower.length) {
    const idx = lower.indexOf(target, searchFrom);
    if (idx === -1) return null;
    if (idx > 0 && !isAttrNameBoundary(lower.charCodeAt(idx - 1))) {
      searchFrom = idx + target.length;
      continue;
    }
    let pos = idx + target.length;
    while (pos < attrs.length && isAttrNameBoundary(attrs.charCodeAt(pos))) pos++;
    if (pos >= attrs.length || attrs.charCodeAt(pos) !== 61 /* '=' */) {
      searchFrom = idx + target.length;
      continue;
    }
    pos++;
    while (pos < attrs.length && isAttrNameBoundary(attrs.charCodeAt(pos))) pos++;
    if (pos >= attrs.length) return null;
    const quote = attrs.charCodeAt(pos);
    if (quote !== 34 /* '"' */ && quote !== 39 /* "'" */) return null;
    const valStart = pos + 1;
    const valEnd = attrs.indexOf(quote === 34 ? '"' : "'", valStart);
    if (valEnd === -1) return null;
    return parseStrictDecimal(attrs.slice(valStart, valEnd));
  }

  return null;
}

/**
 * Extract <ele>...</ele> strictly linearly inside a single point body.
 * Returns undefined if no <ele> tag exists; throws GpxSecurityError if <ele> has invalid/non-decimal content or out-of-range value.
 */
function extractElevationFromBody(body: string, bodyLower: string): number | undefined {
  let searchFrom = 0;
  while (searchFrom < bodyLower.length) {
    const openIdx = bodyLower.indexOf("<ele", searchFrom);
    if (openIdx === -1) return undefined;
    const afterName = openIdx + 4;
    if (afterName >= bodyLower.length) return undefined;
    const nextCh = bodyLower.charCodeAt(afterName);
    if (nextCh === 47 /* '/' */) {
      throw new GpxSecurityError("GPX elevation element must contain a valid decimal number.");
    }
    if (nextCh !== 62 /* '>' */ && !isAttrNameBoundary(nextCh)) {
      searchFrom = afterName;
      continue;
    }
    const openGt = body.indexOf(">", afterName);
    if (openGt === -1) return undefined;
    if (body.charCodeAt(openGt - 1) === 47 /* '/' */) {
      throw new GpxSecurityError("GPX elevation element must contain a valid decimal number.");
    }
    const closeIdx = bodyLower.indexOf("</ele>", openGt + 1);
    if (closeIdx === -1) return undefined;
    const rawText = body.slice(openGt + 1, closeIdx);
    const parsedEle = parseStrictDecimal(rawText);
    if (parsedEle === null || parsedEle < -500 || parsedEle > 9000) {
      const shown = clipDiagnosticSample(rawText);
      throw new GpxSecurityError(
        `GPX elevation out of valid bounds or non-decimal (ele=${shown} m).`,
      );
    }
    return parsedEle;
  }
  return undefined;
}

/**
 * Downsample points to <= maxPoints while preserving start, end, and local
 * elevation extrema inside each bucket.
 */
function downsamplePoints(points: GpxPoint[], maxPoints: number): GpxPoint[] {
  if (points.length <= maxPoints) return points;
  const out: GpxPoint[] = [points[0]];
  const interior = points.length - 2;
  const buckets = Math.floor((maxPoints - 2) / 2);
  const bucketSize = interior / buckets;

  for (let b = 0; b < buckets; b++) {
    const start = 1 + Math.floor(b * bucketSize);
    const end = Math.min(points.length - 1, 1 + Math.floor((b + 1) * bucketSize));
    if (start >= end) continue;
    let minPt = points[start];
    let maxPt = points[start];
    let minIdx = start;
    let maxIdx = start;
    for (let i = start + 1; i < end; i++) {
      if (points[i].ele < minPt.ele) {
        minPt = points[i];
        minIdx = i;
      }
      if (points[i].ele > maxPt.ele) {
        maxPt = points[i];
        maxIdx = i;
      }
    }
    if (minIdx === maxIdx) {
      out.push(minPt);
    } else if (minIdx < maxIdx) {
      out.push(minPt, maxPt);
    } else {
      out.push(maxPt, minPt);
    }
  }
  out.push(points[points.length - 1]);
  return out;
}

function findNextPointOpen(
  lower: string,
  tag: "<trkpt" | "<rtept",
  from: number,
): number {
  let pos = from;
  while (pos < lower.length) {
    const idx = lower.indexOf(tag, pos);
    if (idx === -1) return -1;
    const after = idx + tag.length;
    if (after >= lower.length) return -1;
    const ch = lower.charCodeAt(after);
    if (isAttrNameBoundary(ch) || ch === 62 /* '>' */ || ch === 47 /* '/' */) {
      return idx;
    }
    pos = after;
  }
  return -1;
}

// ============================================================================
// CANONICAL VIVALDI SMOOTHING, D+ (ADR-071 P5b) & CLIMB DETECTION (ADR-071 P5c)
// Ported verbatim from mcp/compiled-algorithms/analysisEngine.cjs
// ============================================================================

function gaussianFilter(data: number[], sigma: number): number[] {
  const size = Math.ceil(sigma * 3) * 2 + 1;
  const half = Math.floor(size / 2);
  const kernel = new Array<number>(size);
  let sum = 0;
  for (let i = 0; i < size; i++) {
    const x = i - half;
    const value = Math.exp(-(x * x) / (2 * sigma * sigma));
    kernel[i] = value;
    sum += value;
  }
  for (let i = 0; i < size; i++) kernel[i] /= sum;

  const filtered = new Array<number>(data.length);
  for (let i = 0; i < data.length; i++) {
    let value = 0;
    let weightSum = 0;
    for (let j = 0; j < size; j++) {
      const idx = i + j - half;
      if (idx >= 0 && idx < data.length) {
        value += data[idx] * kernel[j];
        weightSum += kernel[j];
      }
    }
    filtered[i] = value / weightSum;
  }
  return filtered;
}

function savgolMovingAvg(data: number[], windowLength: number): number[] {
  if (data.length < windowLength) return [...data];
  const result = new Array<number>(data.length);
  const halfWindow = Math.floor(windowLength / 2);
  // Prefix-sum O(N) exact equivalent of moving window mean
  const prefix = new Float64Array(data.length + 1);
  for (let i = 0; i < data.length; i++) prefix[i + 1] = prefix[i] + data[i];
  for (let i = 0; i < data.length; i++) {
    const start = Math.max(0, i - halfWindow);
    const end = Math.min(data.length, i + halfWindow + 1);
    result[i] = (prefix[end] - prefix[start]) / (end - start);
  }
  return result;
}

export function smoothElevationAdvanced(
  elevationProfile: Array<[number, number]>,
  sigma = PRODUCTION_SMOOTH_SIGMA,
  windowLength = PRODUCTION_WINDOW_LENGTH,
): Array<[number, number]> {
  if (elevationProfile.length < windowLength) {
    return elevationProfile.map(([d, e]) => [d, e]);
  }
  const elevations = elevationProfile.map((p) => p[1]);
  const sgSmoothed = savgolMovingAvg(elevations, windowLength);
  let smoothed = gaussianFilter(sgSmoothed, sigma);
  smoothed = gaussianFilter(smoothed, sigma);
  return elevationProfile.map(([dist], i) => [dist, smoothed[i]]);
}

function computeTotalGain(elevationProfile: Array<[number, number]>, minStepGain = 1): number {
  let gain = 0;
  for (let i = 1; i < elevationProfile.length; i++) {
    const delta = elevationProfile[i][1] - elevationProfile[i - 1][1];
    if (delta > minStepGain) gain += delta;
  }
  return gain;
}

function medianSpacingMeters(elevationProfile: Array<[number, number]>): number {
  if (elevationProfile.length < 2) return 0;
  const gaps: number[] = [];
  for (let i = 1; i < elevationProfile.length; i++) {
    gaps.push(elevationProfile[i][0] - elevationProfile[i - 1][0]);
  }
  gaps.sort((a, b) => a - b);
  return gaps[Math.floor(gaps.length / 2)];
}

/**
 * ADR-071 P5b canonical headline route D+ decoupled from σ=8 climb-smoothing profile.
 */
export function computeRouteElevationGain(
  rawElevationProfile: Array<[number, number]>,
  smoothedProfile?: Array<[number, number]>,
): number {
  const UPLIFT_RATIO_MIN = 1.25;
  const UPLIFT_RATIO_MAX = 1.45;
  const smooth = smoothedProfile ?? smoothElevationAdvanced(rawElevationProfile, PRODUCTION_SMOOTH_SIGMA);
  const smoothD = computeTotalGain(smooth, 0);
  const thresholdStep = Math.max(
    2,
    Math.min(3, Math.round(medianSpacingMeters(rawElevationProfile) / 6.5)),
  );
  const thresholdD = computeTotalGain(rawElevationProfile, thresholdStep);
  const ratio = thresholdD / Math.max(smoothD, 1);
  if (ratio >= UPLIFT_RATIO_MIN && ratio <= UPLIFT_RATIO_MAX) {
    return Math.round(thresholdD);
  }
  return Math.round(smoothD);
}

function computeRouteElevationLoss(
  rawElevationProfile: Array<[number, number]>,
  smoothedProfile: Array<[number, number]>,
): number {
  const rawInv: Array<[number, number]> = rawElevationProfile.map(([d, e]) => [d, -e]);
  const smoothInv: Array<[number, number]> = smoothedProfile.map(([d, e]) => [d, -e]);
  return computeRouteElevationGain(rawInv, smoothInv);
}

function isLocalMin(points: Array<[number, number]>, index: number, neighborCount = 10): boolean {
  const elevation = points[index][1];
  const start = Math.max(0, index - neighborCount);
  const end = Math.min(points.length, index + neighborCount + 1);
  for (let i = start; i < end; i++) {
    if (points[i][1] < elevation) return false;
  }
  return true;
}

function isLocalMax(points: Array<[number, number]>, index: number, neighborCount = 10): boolean {
  const elevation = points[index][1];
  const start = Math.max(0, index - neighborCount);
  const end = Math.min(points.length, index + neighborCount + 1);
  for (let i = start; i < end; i++) {
    if (points[i][1] > elevation) return false;
  }
  return true;
}

function snapClimbEdges(
  elevationProfile: Array<[number, number]>,
  startIndex: number,
  endIndex: number,
  avgSlope: number,
): { startIndex: number; endIndex: number } {
  const distance = elevationProfile[endIndex][0] - elevationProfile[startIndex][0];
  let snapWindow = Math.round(distance * 0.05);
  snapWindow = Math.max(100, Math.min(snapWindow, 500));
  const snapThreshold = Math.max(3, avgSlope - 4);

  while (startIndex < endIndex) {
    const winEndDist = elevationProfile[startIndex][0] + snapWindow;
    let idxWindow = -1;
    for (let k = startIndex; k < elevationProfile.length; k++) {
      if (elevationProfile[k][0] >= winEndDist) {
        idxWindow = k;
        break;
      }
    }
    if (idxWindow === -1 || idxWindow >= endIndex) break;
    const gainWin = elevationProfile[idxWindow][1] - elevationProfile[startIndex][1];
    const distWin = elevationProfile[idxWindow][0] - elevationProfile[startIndex][0];
    const slopeWin = distWin > 0 ? (gainWin / distWin) * 100 : 0;
    const gainCum = elevationProfile[endIndex][1] - elevationProfile[startIndex][1];
    const distCum = elevationProfile[endIndex][0] - elevationProfile[startIndex][0];
    const slopeCum = distCum > 0 ? (gainCum / distCum) * 100 : 0;
    if (slopeWin >= snapThreshold && slopeCum >= snapThreshold) break;
    startIndex++;
  }

  while (endIndex > startIndex) {
    const winStartDist = elevationProfile[endIndex][0] - snapWindow;
    let actualIdxWindow = -1;
    for (let k = endIndex; k >= 0; k--) {
      if (elevationProfile[k][0] <= winStartDist) {
        actualIdxWindow = k;
        break;
      }
    }
    if (actualIdxWindow === -1 || actualIdxWindow <= startIndex) break;
    const gainWin = elevationProfile[endIndex][1] - elevationProfile[actualIdxWindow][1];
    const distWin = elevationProfile[endIndex][0] - elevationProfile[actualIdxWindow][0];
    const slopeWin = distWin > 0 ? (gainWin / distWin) * 100 : 0;
    const gainCum = elevationProfile[endIndex][1] - elevationProfile[startIndex][1];
    const distCum = elevationProfile[endIndex][0] - elevationProfile[startIndex][0];
    const slopeCum = distCum > 0 ? (gainCum / distCum) * 100 : 0;
    if (slopeWin >= snapThreshold && slopeCum >= snapThreshold) break;
    endIndex--;
  }

  return { startIndex, endIndex };
}

interface CanonicalClimb {
  startIndex: number;
  endIndex: number;
  startDistance: number;
  endDistance: number;
  startElevation: number;
  endElevation: number;
  length: number;
  averageGradient: number;
  gain: number;
}

function detectClimbsCanonical(
  elevationProfile: Array<[number, number]>,
  minDistance = 300,
  neighborCount = 3,
  maxDropInside = 10,
): CanonicalClimb[] {
  if (elevationProfile.length < 2) return [];
  const MIN_AVG_SLOPE = 3;
  const slopeTolerance = 3;
  const MIN_MERGED_SLOPE = 3;
  const MIN_GAIN = 30;
  const MIN_SLOPE_FOR_LOW_GAIN = 7;
  // ADR-071 P5c — long gradual drags when snap collapses
  const GRADUAL_CLIMB_MIN_SLOPE = 2;

  const climbs: CanonicalClimb[] = [];
  const localMins: number[] = [];
  const localMaxs: number[] = [];
  for (let i = 0; i < elevationProfile.length; i++) {
    if (isLocalMin(elevationProfile, i, neighborCount)) localMins.push(i);
    if (isLocalMax(elevationProfile, i, neighborCount)) localMaxs.push(i);
  }
  if (localMins[0] !== 0) {
    const [, e1] = elevationProfile[0];
    const [, e2] = elevationProfile[1];
    if (e2 > e1) localMins.unshift(0);
  }
  localMins.sort((a, b) => a - b);
  localMaxs.sort((a, b) => a - b);

  let maxPointer = 0;
  for (const minIndex of localMins) {
    const [startDist, startElev] = elevationProfile[minIndex];
    while (maxPointer < localMaxs.length && localMaxs[maxPointer] <= minIndex) {
      maxPointer++;
    }
    if (maxPointer >= localMaxs.length) break;
    const maxIndex = localMaxs[maxPointer];
    const [endDist, endElev] = elevationProfile[maxIndex];
    if (endElev <= startElev) continue;

    let highestElev = startElev;
    let valid = true;
    for (let i = minIndex; i <= maxIndex; i++) {
      const e = elevationProfile[i][1];
      if (e > highestElev) highestElev = e;
      if (highestElev - e > maxDropInside) {
        valid = false;
        break;
      }
    }
    if (!valid) continue;

    const distance = endDist - startDist;
    const gain = endElev - startElev;
    const avgGradient = distance > 0 ? (gain / distance) * 100 : 0;
    const snapped = snapClimbEdges(elevationProfile, minIndex, maxIndex, avgGradient);

    let snapMinIndex = snapped.startIndex;
    let snapMaxIndex = snapped.endIndex;
    let snapStartDist = elevationProfile[snapMinIndex][0];
    let snapEndDist = elevationProfile[snapMaxIndex][0];
    let snapStartElev = elevationProfile[snapMinIndex][1];
    let snapEndElev = elevationProfile[snapMaxIndex][1];
    let snapDistance = snapEndDist - snapStartDist;
    let snapGain = snapEndElev - snapStartElev;
    let usedPreSnapFallback = false;

    const snapCollapsedGradualDrag =
      snapGain < MIN_GAIN &&
      distance >= 5000 &&
      gain >= 180 &&
      avgGradient >= GRADUAL_CLIMB_MIN_SLOPE &&
      avgGradient < MIN_AVG_SLOPE;
    if (snapCollapsedGradualDrag) {
      usedPreSnapFallback = true;
      snapMinIndex = minIndex;
      snapMaxIndex = maxIndex;
      snapStartDist = startDist;
      snapEndDist = endDist;
      snapStartElev = startElev;
      snapEndElev = endElev;
      snapDistance = distance;
      snapGain = gain;
    }

    const snapAvgGradient = snapDistance > 0 ? (snapGain / snapDistance) * 100 : 0;
    const minSlopeRequired = usedPreSnapFallback ? GRADUAL_CLIMB_MIN_SLOPE : MIN_AVG_SLOPE;
    const meetsClimbThreshold =
      snapDistance >= minDistance &&
      ((snapGain >= MIN_GAIN && snapAvgGradient >= minSlopeRequired) ||
        (snapGain < MIN_GAIN && snapAvgGradient >= MIN_SLOPE_FOR_LOW_GAIN));

    if (meetsClimbThreshold) {
      climbs.push({
        startIndex: snapMinIndex,
        endIndex: snapMaxIndex,
        startDistance: snapStartDist,
        endDistance: snapEndDist,
        startElevation: snapStartElev,
        endElevation: snapEndElev,
        length: snapDistance,
        averageGradient: snapAvgGradient,
        gain: snapGain,
      });
    }
  }

  const merged: CanonicalClimb[] = [];
  for (let i = 0; i < climbs.length; i++) {
    const current = { ...climbs[i] };
    let mergedSomething = true;
    while (i < climbs.length - 1 && mergedSomething) {
      mergedSomething = false;
      const next = climbs[i + 1];
      const longest = current.length >= next.length ? current : next;
      const gap = next.startDistance - current.endDistance;
      const dropBetween = current.endElevation - next.startElevation;
      const gapMax = longest.length * 0.15;
      const dropMax = longest.gain * 0.15;
      const combinedGain = next.endElevation - current.startElevation;
      const combinedDist = next.endDistance - current.startDistance;
      const combinedSlope = combinedDist > 0 ? (combinedGain / combinedDist) * 100 : 0;
      const slopeDiff = Math.abs(combinedSlope - longest.averageGradient);
      if (
        combinedSlope >= MIN_MERGED_SLOPE &&
        slopeDiff <= slopeTolerance &&
        (gap <= gapMax || dropBetween <= dropMax)
      ) {
        current.endIndex = next.endIndex;
        current.endDistance = next.endDistance;
        current.endElevation = next.endElevation;
        current.length = current.endDistance - current.startDistance;
        current.gain = current.endElevation - current.startElevation;
        current.averageGradient = current.length > 0 ? (current.gain / current.length) * 100 : 0;
        i++;
        mergedSomething = true;
      }
    }
    merged.push(current);
  }
  return merged;
}

function getElevationAtDistance(profile: Array<[number, number]>, targetDistance: number): number {
  if (profile.length === 0) return 0;
  if (targetDistance <= profile[0][0]) return profile[0][1];
  if (targetDistance >= profile[profile.length - 1][0]) return profile[profile.length - 1][1];
  // Binary search O(log N)
  let lo = 0;
  let hi = profile.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (profile[mid][0] <= targetDistance) lo = mid;
    else hi = mid;
  }
  const [d1, e1] = profile[lo];
  const [d2, e2] = profile[hi];
  if (d2 === d1) return e1;
  const ratio = (targetDistance - d1) / (d2 - d1);
  return e1 + ratio * (e2 - e1);
}

// ============================================================================
// SAFE GPX PARSER
// ============================================================================

/**
 * Parse raw GPX XML string without any DOM, entity expansion, or backtracking regexes.
 * Guaranteed linear O(N) scan with periodic CPU budget checks.
 */
export function parseGpxSafe(gpxXml: string, maxCpuMs = GPX_MAX_CPU_MS): ParsedGpxRoute {
  const startMs = Date.now();
  if (typeof gpxXml !== "string" || !gpxXml.trim()) {
    throw new GpxSecurityError("gpxXml must be a non-empty UTF-8 string.");
  }

  const byteLen = utf8ByteLength(gpxXml);
  if (byteLen > MAX_GPX_BYTES) {
    throw new PayloadTooLargeError(
      `GPX payload (${byteLen} bytes) exceeds maximum allowed limit of ${MAX_GPX_BYTES} bytes (2 MB).`,
    );
  }

  for (const [rx, msg] of FORBIDDEN_XML_PATTERNS) {
    if (rx.test(gpxXml)) {
      throw new GpxSecurityError(`Unsafe XML rejected: ${msg}`);
    }
  }

  // Allow basic XML 5 named entities and valid printable XML 1.0 numeric character references (never expanded).
  // Reject custom named entities and invalid/control/surrogate/overlong numeric references.
  const customEntityMatch = /&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z0-9_.-]+);/g;
  let ent: RegExpExecArray | null;
  while ((ent = customEntityMatch.exec(gpxXml)) !== null) {
    const name = ent[1];
    if (name === "amp" || name === "lt" || name === "gt" || name === "quot" || name === "apos") {
      continue;
    }
    if (name.startsWith("#x")) {
      const hex = name.slice(2);
      if (hex.length > 0 && hex.length <= 6) {
        const cp = parseInt(hex, 16);
        if (Number.isInteger(cp) && isValidXml10Scalar(cp)) continue;
      }
      throw new GpxSecurityError(
        `Unsafe or invalid numeric XML character reference rejected: &${clipDiagnosticSample(name)};`,
      );
    }
    if (name.startsWith("#")) {
      const dec = name.slice(1);
      if (dec.length > 0 && dec.length <= 7) {
        const cp = parseInt(dec, 10);
        if (Number.isInteger(cp) && isValidXml10Scalar(cp)) continue;
      }
      throw new GpxSecurityError(
        `Unsafe or invalid numeric XML character reference rejected: &${clipDiagnosticSample(name)};`,
      );
    }
    throw new GpxSecurityError(
      `Unsafe XML entity reference rejected: &${clipDiagnosticSample(name)};`,
    );
  }

  if (!/<gpx\b/i.test(gpxXml)) {
    if (/<TrainingCenterDatabase\b/i.test(gpxXml)) {
      throw new GpxSecurityError(
        "TCX files are not supported by analyze_route_gpx; convert or export the route as GPX 1.1.",
      );
    }
    throw new GpxSecurityError("Input does not contain a valid <gpx> root element.");
  }

  const lower = asciiLowerCase(gpxXml);
  const rawPts: Array<{ lat: number; lon: number; ele: number }> = [];
  let cursor = 0;
  let iterations = 0;
  let lastValidEle = 0;

  // Cache next closing tag positions so unclosed tags NEVER cause O(N^2) rescans
  let cachedCloseTrkpt = -2;
  let cachedCloseRtept = -2;
  let cachedOpenTrkpt = -2;
  let cachedOpenRtept = -2;

  while (cursor < lower.length) {
    iterations++;
    if ((iterations & 511) === 0 && Date.now() - startMs > maxCpuMs) {
      throw new GpxSecurityError("GPX parsing exceeded CPU execution budget.");
    }

    if (cachedOpenTrkpt < cursor && cachedOpenTrkpt !== -1) {
      cachedOpenTrkpt = findNextPointOpen(lower, "<trkpt", cursor);
    }
    if (cachedOpenRtept < cursor && cachedOpenRtept !== -1) {
      cachedOpenRtept = findNextPointOpen(lower, "<rtept", cursor);
    }

    let tagPos = -1;
    let isTrkpt = true;
    if (cachedOpenTrkpt === -1 && cachedOpenRtept === -1) {
      break;
    } else if (cachedOpenRtept === -1 || (cachedOpenTrkpt !== -1 && cachedOpenTrkpt < cachedOpenRtept)) {
      tagPos = cachedOpenTrkpt;
      isTrkpt = true;
    } else {
      tagPos = cachedOpenRtept;
      isTrkpt = false;
    }

    const tagName = isTrkpt ? "<trkpt" : "<rtept";
    const closeTag = isTrkpt ? "</trkpt>" : "</rtept>";
    const attrStart = tagPos + tagName.length;

    let gtPos = -1;
    let unexpectedLt = -1;
    for (let i = attrStart; i < gpxXml.length; i++) {
      const ch = gpxXml.charCodeAt(i);
      if (ch === 62 /* '>' */) {
        gtPos = i;
        break;
      }
      if (ch === 60 /* '<' */) {
        unexpectedLt = i;
        break;
      }
    }

    if (unexpectedLt !== -1) {
      cursor = unexpectedLt;
      continue;
    }
    if (gtPos === -1) {
      break;
    }

    const selfClosing = gpxXml.charCodeAt(gtPos - 1) === 47 /* '/' */;
    const attrs = gpxXml.slice(attrStart, selfClosing ? gtPos - 1 : gtPos);
    let body = "";
    let bodyLower = "";

    if (selfClosing) {
      cursor = gtPos + 1;
    } else {
      const bodyStart = gtPos + 1;
      if (isTrkpt) {
        if (cachedCloseTrkpt < bodyStart && cachedCloseTrkpt !== -1) {
          cachedCloseTrkpt = lower.indexOf(closeTag, bodyStart);
        }
      } else {
        if (cachedCloseRtept < bodyStart && cachedCloseRtept !== -1) {
          cachedCloseRtept = lower.indexOf(closeTag, bodyStart);
        }
      }
      const closeIdx = isTrkpt ? cachedCloseTrkpt : cachedCloseRtept;
      if (closeIdx === -1) {
        cursor = bodyStart;
        continue;
      }

      const nextSameOpen = findNextPointOpen(lower, tagName, bodyStart);
      if (nextSameOpen !== -1 && nextSameOpen < closeIdx) {
        if (isTrkpt) cachedOpenTrkpt = nextSameOpen;
        else cachedOpenRtept = nextSameOpen;
        cursor = nextSameOpen;
        continue;
      }

      body = gpxXml.slice(bodyStart, closeIdx);
      bodyLower = lower.slice(bodyStart, closeIdx);
      cursor = closeIdx + closeTag.length;
    }

    if (rawPts.length >= MAX_GPX_RAW_POINTS) {
      throw new GpxSecurityError(
        `GPX exceeds maximum raw point cap of ${MAX_GPX_RAW_POINTS} track/route points.`,
      );
    }

    const lat = extractAttr(attrs, "lat");
    const lon = extractAttr(attrs, "lon");
    if (lat === null || lon === null) continue;
    if (lat < -90 || lat > 90 || lon < -180 || lon > 180) {
      throw new GpxSecurityError(`GPX coordinate out of valid bounds (lat=${lat}, lon=${lon}).`);
    }

    const parsedEle = body ? extractElevationFromBody(body, bodyLower) : undefined;
    let ele = lastValidEle;
    if (parsedEle !== undefined) {
      ele = parsedEle;
      lastValidEle = ele;
    }
    rawPts.push({ lat, lon, ele });
  }

  if (rawPts.length < 2) {
    throw new GpxSecurityError("GPX must contain at least 2 valid <trkpt> or <rtept> points.");
  }

  const pointsWithDist: GpxPoint[] = [];
  const rawElevationProfile: Array<[number, number]> = [];
  let cumDistM = 0;
  let minEle = rawPts[0].ele;
  let maxEle = rawPts[0].ele;
  for (let i = 0; i < rawPts.length; i++) {
    if (i > 0) {
      cumDistM += haversineMeters(
        rawPts[i - 1].lat,
        rawPts[i - 1].lon,
        rawPts[i].lat,
        rawPts[i].lon,
      );
    }
    const e = rawPts[i].ele;
    if (e < minEle) minEle = e;
    if (e > maxEle) maxEle = e;
    pointsWithDist.push({ lat: rawPts[i].lat, lon: rawPts[i].lon, ele: e, distM: cumDistM });
    rawElevationProfile.push([cumDistM, e]);
  }

  const nRaw = rawElevationProfile.length;
  const effWindow =
    nRaw < 400 ? Math.max(3, Math.floor(nRaw / 25)) : PRODUCTION_WINDOW_LENGTH;
  const effSigma =
    nRaw < 400 ? Math.max(1, (nRaw / 400) * PRODUCTION_SMOOTH_SIGMA) : PRODUCTION_SMOOTH_SIGMA;
  const smoothedProfile = smoothElevationAdvanced(rawElevationProfile, effSigma, effWindow);
  const gainM = computeRouteElevationGain(rawElevationProfile, smoothedProfile);
  const lossM = computeRouteElevationLoss(rawElevationProfile, smoothedProfile);

  const downsampled = pointsWithDist.length > MAX_GPX_ANALYZED_POINTS;
  const smoothedGpxPts: GpxPoint[] = pointsWithDist.map((pt, idx) => ({
    ...pt,
    ele: smoothedProfile[idx][1],
  }));
  const analyzed = downsamplePoints(smoothedGpxPts, MAX_GPX_ANALYZED_POINTS);

  return {
    rawPoints: rawPts.length,
    analyzedPoints: analyzed.length,
    downsampled,
    distanceKm: Math.round((cumDistM / 1000) * 100) / 100,
    elevationGainM: gainM,
    elevationLossM: lossM,
    minElevationM: Math.round(minEle),
    maxElevationM: Math.round(maxEle),
    points: analyzed,
    smoothedProfile,
  };
}

function resampleProfileUniform(
  profile: Array<[number, number]>,
  stepM = 15,
  maxPts = 8_000,
): Array<[number, number]> {
  const total = profile[profile.length - 1][0];
  const effStep = Math.max(stepM, total / maxPts);
  const out: Array<[number, number]> = [];
  let j = 0;
  for (let d = profile[0][0]; d <= total + 1e-6; d += effStep) {
    const dc = Math.min(d, total);
    while (j + 1 < profile.length && profile[j + 1][0] < dc) j++;
    const [d1, e1] = profile[j];
    const [d2, e2] = profile[Math.min(j + 1, profile.length - 1)];
    const e = d2 > d1 ? e1 + ((dc - d1) / (d2 - d1)) * (e2 - e1) : e1;
    out.push([dc, e]);
  }
  if (out[out.length - 1][0] < total) {
    out.push([total, profile[profile.length - 1][1]]);
  }
  return out;
}

function buildParsedFromElevationProfile(input: ElevationProfilePointInput[]): ParsedGpxRoute {
  if (!Array.isArray(input) || input.length < 2) {
    throw new GpxSecurityError("elevationProfile must contain at least 2 points.");
  }
  if (input.length > 10_000) {
    throw new GpxSecurityError("elevationProfile supports at most 10,000 points.");
  }

  const rawElevationProfile: Array<[number, number]> = [];
  const pointsWithDist: GpxPoint[] = [];
  let prevDistKm = -1;
  let minEle = Infinity;
  let maxEle = -Infinity;

  for (let i = 0; i < input.length; i++) {
    const pt = input[i];
    if (
      !pt ||
      !Number.isFinite(pt.distanceKm) ||
      pt.distanceKm < 0 ||
      pt.distanceKm > 1000 ||
      !Number.isFinite(pt.elevationM) ||
      pt.elevationM < -500 ||
      pt.elevationM > 9000
    ) {
      throw new GpxSecurityError(`Invalid elevationProfile point at index ${i}.`);
    }
    if (pt.distanceKm < prevDistKm) {
      throw new GpxSecurityError(`elevationProfile must be monotonically non-decreasing in distanceKm (index ${i}).`);
    }
    prevDistKm = pt.distanceKm;
    const distM = pt.distanceKm * 1000;
    if (pt.elevationM < minEle) minEle = pt.elevationM;
    if (pt.elevationM > maxEle) maxEle = pt.elevationM;
    rawElevationProfile.push([distM, pt.elevationM]);
    pointsWithDist.push({ lat: 0, lon: 0, ele: pt.elevationM, distM });
  }

  const totalDistM = rawElevationProfile[rawElevationProfile.length - 1][0];
  if (totalDistM <= 0) {
    throw new GpxSecurityError("elevationProfile must cover a positive total distance.");
  }

  const medSpacing = medianSpacingMeters(rawElevationProfile);
  const isSparse = medSpacing > 40 || rawElevationProfile.length < 2_000;
  const baseProfile = isSparse
    ? resampleProfileUniform(rawElevationProfile, 15, 8_000)
    : rawElevationProfile;
  const smoothedProfile = isSparse
    ? smoothElevationAdvanced(baseProfile, 3, 15)
    : smoothElevationAdvanced(baseProfile, PRODUCTION_SMOOTH_SIGMA, PRODUCTION_WINDOW_LENGTH);
  const gainM = computeRouteElevationGain(rawElevationProfile, smoothedProfile);
  const lossM = computeRouteElevationLoss(rawElevationProfile, smoothedProfile);

  const smoothedGpxPts: GpxPoint[] = smoothedProfile.map(([distM, ele]) => ({
    lat: 0,
    lon: 0,
    ele,
    distM,
  }));
  const downsampled = smoothedGpxPts.length > MAX_GPX_ANALYZED_POINTS;
  const analyzed = downsamplePoints(smoothedGpxPts, MAX_GPX_ANALYZED_POINTS);

  return {
    rawPoints: input.length,
    analyzedPoints: analyzed.length,
    downsampled,
    distanceKm: Math.round((totalDistM / 1000) * 100) / 100,
    elevationGainM: gainM,
    elevationLossM: lossM,
    minElevationM: Math.round(minEle),
    maxElevationM: Math.round(maxEle),
    points: analyzed,
    smoothedProfile,
  };
}

function canonicalClimbsToInputs(rawClimbs: CanonicalClimb[]): ClimbInput[] {
  return rawClimbs.map((c, idx) => {
    const lengthKm = Math.round((c.length / 1000) * 100) / 100;
    const gainM = Math.round(c.gain);
    return {
      name: `Climb ${idx + 1}`,
      lengthKm,
      gainM,
      avgGradientPct: Math.round(c.averageGradient * 10) / 10,
      startElevationM: Math.round(c.startElevation),
      startKm: Math.round((c.startDistance / 1000) * 100) / 100,
      endKm: Math.round((c.endDistance / 1000) * 100) / 100,
      category: classifyClimb(lengthKm, gainM),
    };
  });
}

/**
 * Detect climbs from track points using Vivaldi's canonical detector and preset thresholds.
 */
export function detectClimbsFromPoints(
  points: GpxPoint[],
  preset: ClimbDetectionPreset = "more_climbs",
): ClimbInput[] {
  if (typeof preset !== "string" || !Object.hasOwn(CLIMB_DETECTION_PRESETS, preset)) {
    throw new RangeError(
      `Invalid climb detection preset '${clipDiagnosticSample(String(preset))}'. Expected one of: ${Object.keys(CLIMB_DETECTION_PRESETS).join(", ")}.`,
    );
  }
  const cfg = CLIMB_DETECTION_PRESETS[preset];
  const profile: Array<[number, number]> = points.map((p) => [p.distM, p.ele]);
  const detected = detectClimbsCanonical(profile, cfg.minDistanceM);
  return canonicalClimbsToInputs(detected);
}

// ============================================================================
// PUBLIC TOOL ENTRYPOINT
// ============================================================================

export interface AnalyzeRouteGpxInput {
  gpxXml?: string;
  elevationProfile?: ElevationProfilePointInput[];
  athlete: AthleteInput;
  intent?: PacingIntent;
  climbPreset?: ClimbDetectionPreset;
  environment?: EnvironmentInput;
  equipment?: EquipmentInput;
  draftFactor?: number;
  choToleranceGPerH?: number;
}

export interface AnalyzeRouteGpxOutput {
  routeSummary: {
    distanceKm: number;
    elevationGainM: number;
    elevationLossM: number;
    minElevationM: number;
    maxElevationM: number;
    rawPoints: number;
    analyzedPoints: number;
    downsampled: boolean;
    climbPreset: ClimbDetectionPreset;
    climbsDetected: number;
    estimatedTotalTimeSec: number;
    estimatedTotalTimeLabel: string;
    estimatedAvgSpeedKmh: number;
    estimatedWorkKj: number;
  };
  climbs: ClimbPacingOutputItem[];
  fuelingEstimate: Pick<
    FuelingPlanOutput,
    | "durationMinutes"
    | "choGPerH"
    | "totalChoG"
    | "glucoseFructoseRatio"
    | "fluidMlPerH"
    | "totalFluidL"
    | "sodiumMgPerH"
    | "giDistressRisk"
  >;
  assumptionsUsed: string[];
  defaultsApplied: string[];
  sensitivityHints: SensitivityHint[];
  safetyDisclaimer: SafetyDisclaimerPair;
  privacyNote: string;
  sourceUrl: string;
}

const FLAT_POWER_FACTOR: Record<PacingIntent, number> = {
  comfort: 0.55,
  tempo: 0.65,
  race: 0.72,
  max_effort: 0.78,
};

function computeRouteSegmentsPhysics(params: {
  smoothedProfile: Array<[number, number]>;
  rawClimbs: CanonicalClimb[];
  climbsPaced: ClimbPacingOutputItem[];
  athlete: AthleteInput;
  intent: PacingIntent;
  environment?: EnvironmentInput;
  equipment?: EquipmentInput;
  draftFactor?: number;
}): { totalTimeSec: number; totalWorkKj: number } {
  const { smoothedProfile, rawClimbs, climbsPaced, athlete, intent } = params;
  const resolved = resolvePhysics({
    environment: params.environment,
    equipment: params.equipment,
    draftFactor: params.draftFactor,
  });
  const ath = getAthleteParams(athlete);
  const totalMassKg = ath.weightKg + resolved.bikeMassKg + resolved.gearMassKg + resolved.waterMassKg;
  const totalDistanceM = smoothedProfile.length > 0 ? smoothedProfile[smoothedProfile.length - 1][0] : 0;

  let totalTimeSec = 0;
  let totalWorkJ = 0;
  let currentDist = 0;

  const addNonClimbGap = (startDist: number, endDist: number) => {
    const distM = endDist - startDist;
    if (distM <= 1) return;
    const startElev = getElevationAtDistance(smoothedProfile, startDist);
    const endElev = getElevationAtDistance(smoothedProfile, endDist);
    const elevDelta = endElev - startElev;
    const avgGradePct = (elevDelta / distM) * 100;
    const midAlt = resolved.altitudeM ?? Math.max(0, (startElev + endElev) * 0.5);

    if (avgGradePct < -2) {
      // Safe cornering/aero descent speed bound matching Vivaldi analysisEngine.cjs
      const descentKmh = clamp(35 + Math.abs(avgGradePct) * 8, 42, 62);
      const segSec = ((distM / 1000) / descentKmh) * 3600;
      totalTimeSec += segSec;
      totalWorkJ += ath.ftp * 0.12 * segSec;
      return;
    }

    const altFactor = resolved.applyAltitudePhysiology ? calculateAltitudePowerFactor(midAlt, false) : 1.0;
    const heatFactor = resolved.applyHeatPenalty ? calculateHeatPowerFactor(resolved.tempC, resolved.humidityPct) : 1.0;
    const effectiveCp = Math.max(60, ath.cp * altFactor * heatFactor);
    const flatPowerW = Math.max(50, effectiveCp * FLAT_POWER_FACTOR[intent]);

    const speedMs = solveVelocityFromPower({
      cdaM2: resolved.cdaM2,
      crr: resolved.crr,
      windMs: resolved.effectiveHeadwindMs,
      gradePct: avgGradePct,
      totalMassKg,
      powerW: flatPowerW,
      tempC: resolved.tempC,
      altitudeM: midAlt,
      drivetrainEff: resolved.drivetrainEff,
      humidityPct: resolved.humidityPct,
      barometricPressureHpa: resolved.barometricPressureHpa,
      draftFactor: resolved.draftFactor,
    });
    const segSec = distM / Math.max(0.5, speedMs);
    totalTimeSec += segSec;
    totalWorkJ += flatPowerW * segSec;
  };

  for (let i = 0; i < rawClimbs.length; i++) {
    const c = rawClimbs[i];
    if (c.startDistance > currentDist + 1) {
      addNonClimbGap(currentDist, c.startDistance);
    }
    const paced = climbsPaced[i];
    if (paced) {
      totalTimeSec += paced.recommendedTimeSec;
      totalWorkJ += paced.recommendedTargetW * paced.recommendedTimeSec;
    }
    currentDist = Math.max(currentDist, c.endDistance);
  }
  if (currentDist < totalDistanceM - 1) {
    addNonClimbGap(currentDist, totalDistanceM);
  }

  return {
    totalTimeSec: Math.max(1, Math.round(totalTimeSec)),
    totalWorkKj: Math.max(0, Math.round(totalWorkJ / 1000)),
  };
}

export function analyzeRouteGpx(input: AnalyzeRouteGpxInput): AnalyzeRouteGpxOutput {
  const startMs = Date.now();
  const hasGpx = typeof input.gpxXml === "string" && input.gpxXml.length > 0;
  const hasProfile = Array.isArray(input.elevationProfile) && input.elevationProfile.length > 0;
  if (!hasGpx && !hasProfile) {
    throw new GpxSecurityError(
      "Provide either 'gpxXml' (raw GPX 1.1 XML) or 'elevationProfile' (array of { distanceKm, elevationM } points).",
    );
  }

  const parsed = hasGpx
    ? parseGpxSafe(input.gpxXml!, GPX_MAX_CPU_MS)
    : buildParsedFromElevationProfile(input.elevationProfile!);

  const preset: ClimbDetectionPreset = input.climbPreset ?? "more_climbs";
  if (typeof preset !== "string" || !Object.hasOwn(CLIMB_DETECTION_PRESETS, preset)) {
    throw new RangeError(
      `Invalid climb detection preset '${clipDiagnosticSample(String(preset))}'. Expected one of: ${Object.keys(CLIMB_DETECTION_PRESETS).join(", ")}.`,
    );
  }
  const cfg = CLIMB_DETECTION_PRESETS[preset];
  const rawClimbs = detectClimbsCanonical(parsed.smoothedProfile, cfg.minDistanceM);
  const detectedClimbs = canonicalClimbsToInputs(rawClimbs);

  if (Date.now() - startMs > GPX_MAX_CPU_MS) {
    throw new GpxSecurityError("GPX route analysis exceeded CPU execution budget.");
  }

  const intent: PacingIntent = input.intent ?? "race";
  const pacing =
    detectedClimbs.length > 0
      ? optimizeClimbPacing({
          climbs: detectedClimbs,
          athlete: input.athlete,
          intent,
          environment: input.environment,
          equipment: input.equipment,
          draftFactor: input.draftFactor,
          totalDistanceKm: parsed.distanceKm,
        })
      : null;

  const routePhysics = computeRouteSegmentsPhysics({
    smoothedProfile: parsed.smoothedProfile,
    rawClimbs,
    climbsPaced: pacing?.climbs ?? [],
    athlete: input.athlete,
    intent,
    environment: input.environment,
    equipment: input.equipment,
    draftFactor: input.draftFactor,
  });

  const estAvgSpeedKmh =
    routePhysics.totalTimeSec > 0
      ? Math.round((parsed.distanceKm / (routePhysics.totalTimeSec / 3600)) * 10) / 10
      : 0;
  const estTotalMin = Math.max(15, Math.round(routePhysics.totalTimeSec / 60));
  const meanMechanicalW =
    routePhysics.totalTimeSec > 0
      ? (routePhysics.totalWorkKj * 1000) / routePhysics.totalTimeSec
      : input.athlete.ftpWatts * 0.65;
  const modeledIf =
    Math.round(Math.min(1.05, Math.max(0.5, (meanMechanicalW * 1.05) / input.athlete.ftpWatts)) * 100) /
    100;

  const fueling = calculateFuelingPlan({
    durationMinutes: estTotalMin,
    scenario: intent === "comfort" ? "endurance" : intent === "tempo" ? "tempo" : "race",
    intensityFactor: modeledIf,
    weightKg: input.athlete.weightKg,
    choToleranceGPerH: input.choToleranceGPerH,
    tempC: input.environment?.tempC,
    humidityPct: input.environment?.humidityPct,
    altitudeM: input.environment?.altitudeM ?? parsed.maxElevationM,
  });

  const assumptionsUsed = [
    ...(pacing?.assumptionsUsed ?? [
      "No climbs met detection thresholds; route summary, physics timing, and fueling estimate are still provided.",
    ]),
    `Canonical Vivaldi smoothing (moving avg w=${PRODUCTION_WINDOW_LENGTH} + 2×Gaussian σ=${PRODUCTION_SMOOTH_SIGMA}), ADR-071 P5b elevation gain, and climb preset '${preset}' (minDistance=${cfg.minDistanceM} m).`,
    `Non-climb flat segments modeled with rider sustainable power (${Math.round(FLAT_POWER_FACTOR[intent] * 100)}% of effective CP) and full aero/rolling/wind physics; descents capped at 42–62 km/h.`,
  ];

  return {
    routeSummary: {
      distanceKm: parsed.distanceKm,
      elevationGainM: parsed.elevationGainM,
      elevationLossM: parsed.elevationLossM,
      minElevationM: parsed.minElevationM,
      maxElevationM: parsed.maxElevationM,
      rawPoints: parsed.rawPoints,
      analyzedPoints: parsed.analyzedPoints,
      downsampled: parsed.downsampled,
      climbPreset: preset,
      climbsDetected: detectedClimbs.length,
      estimatedTotalTimeSec: routePhysics.totalTimeSec,
      estimatedTotalTimeLabel: formatClimbTimeLabel(routePhysics.totalTimeSec),
      estimatedAvgSpeedKmh: estAvgSpeedKmh,
      estimatedWorkKj: routePhysics.totalWorkKj,
    },
    climbs: pacing?.climbs ?? [],
    fuelingEstimate: {
      durationMinutes: fueling.durationMinutes,
      choGPerH: fueling.choGPerH,
      totalChoG: fueling.totalChoG,
      glucoseFructoseRatio: fueling.glucoseFructoseRatio,
      fluidMlPerH: fueling.fluidMlPerH,
      totalFluidL: fueling.totalFluidL,
      sodiumMgPerH: fueling.sodiumMgPerH,
      giDistressRisk: fueling.giDistressRisk,
    },
    assumptionsUsed,
    defaultsApplied: pacing?.defaultsApplied ?? fueling.defaultsApplied,
    sensitivityHints: pacing?.sensitivityHints ?? [],
    safetyDisclaimer: { ...SAFETY_DISCLAIMERS },
    privacyNote: PRIVACY_NOTE,
    sourceUrl: SOURCE_URLS.gpxAnalyzer,
  };
}
