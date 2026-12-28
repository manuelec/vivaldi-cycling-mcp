/**
 * Hardened, zero-DOM, pure-TypeScript GPX parser & stateless route analyzer.
 *
 * Security invariants:
 * - Hard UTF-8 byte limit: <= 2,000,000 bytes (throws PayloadTooLargeError with statusCode 413;
 *   MCP tool execution catches it and returns HTTP 200 with isError: true, while HTTP JSON-RPC
 *   envelopes > 3,000,000 bytes return HTTP 413).
 * - Non-entity-expanding scanner: strictly rejects <!DOCTYPE, <!ENTITY, <?xml-stylesheet,
 *   and SYSTEM/PUBLIC identifiers inside markup declarations/comments (zero XXE, zero Billion
 *   Laughs, zero outbound fetch).
 * - Allows standard Topografix GPX 1.1 xsi:schemaLocation attribute (never fetched) and
 *   valid printable XML 1.0 numeric character references (&#NNN; / &#xHHH;).
 * - Hard raw point cap: rejects > 50,000 <trkpt>/<rtept> points.
 * - Downsamples display/output points cleanly to <= 4,000 points preserving distance/elevation extrema.
 * - Validates finite coordinate bounds (lat [-90,90], lon [-180,180], ele [-500,9000]).
 * - Hard CPU execution budget (maxCpuMs = 5,000) for Node/local hosts (Cloudflare Workers
 *   freezes Date.now() during pure CPU loops and enforces [limits] cpu_ms = 500).
 *
 * Scientific parity:
 * - Pure-TS canonical elevation smoothing (uniform moving average + 2x Gaussian σ=8),
 *   decoupled headline route elevation gain, climb detection & snapping, and multi-threshold classification.
 * - Rider-specific segment physics timing (flat/climb/descent) via unified physics.ts.
 * - Full W'-aware climb pacing (never emits static VAM time tables).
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
  type RideContext,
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
import {
  calculateFuelingPlan,
  type FuelingPlanOutput,
  type FuelingScenario,
} from "./fueling.ts";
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
  rawPositiveGainM: number;
  smoothedGainM: number;
  minElevationM: number;
  maxElevationM: number;
  points: GpxPoint[];
  /** Full-resolution [distanceM, smoothedElevationM] used by canonical climb detection. */
  smoothedProfile: Array<[number, number]>;
  missingElevation?: boolean;
  leadingMissingElevationPoints?: number;
  malformedPointsDropped?: number;
}

const MAX_GPX_POINT_PREFIXES = 8;

const FORBIDDEN_XML_PATTERNS: ReadonlyArray<[RegExp, string]> = [
  [/<!\s*DOCTYPE\b/i, "XML DOCTYPE declarations are forbidden."],
  [/<!\s*ENTITY\b/i, "XML ENTITY declarations are forbidden (anti-XXE / Billion Laughs)."],
  [/<\?xml-stylesheet\b/i, "XML stylesheet processing instructions are forbidden."],
];

const EXTERNAL_ID_PATTERNS: ReadonlyArray<[RegExp, string]> = [
  [/\bSYSTEM\s+["']/i, "External SYSTEM identifiers are forbidden."],
  [/\bPUBLIC\s+["']/i, "External PUBLIC identifiers are forbidden."],
];

function checkForbiddenExternalIdentifiers(xml: string): void {
  let pos = 0;
  while (pos < xml.length) {
    const start = xml.indexOf("<!", pos);
    if (start === -1) break;
    if (xml.startsWith("<![CDATA[", start)) {
      const cdataEnd = xml.indexOf("]]>", start + 9);
      if (cdataEnd === -1) return;
      pos = cdataEnd + 3;
      continue;
    }
    let end: number;
    if (xml.startsWith("<!--", start)) {
      const cmtEnd = xml.indexOf("-->", start + 4);
      end = cmtEnd === -1 ? xml.length : cmtEnd + 3;
    } else {
      const gtEnd = xml.indexOf(">", start + 2);
      end = gtEnd === -1 ? xml.length : gtEnd + 1;
    }
    const slice = xml.slice(start, end);
    for (const [rx, msg] of EXTERNAL_ID_PATTERNS) {
      if (rx.test(slice)) {
        throw new GpxSecurityError(`Unsafe XML rejected: ${msg}`);
      }
    }
    pos = end;
  }
}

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
  return 2 * R * Math.atan2(Math.sqrt(Math.max(0, a)), Math.sqrt(Math.max(0, 1 - a)));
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

function isXmlPrefixChar(ch: number): boolean {
  return (
    (ch >= 97 && ch <= 122) || // a-z
    (ch >= 65 && ch <= 90) || // A-Z
    (ch >= 48 && ch <= 57) || // 0-9
    ch === 95 || // _
    ch === 46 || // .
    ch === 45 // -
  );
}

function isXmlPrefixStartChar(ch: number): boolean {
  return (ch >= 97 && ch <= 122) || (ch >= 65 && ch <= 90) || ch === 95;
}

/**
 * Linear O(N) removal of XML comments (<!-- ... -->) and CDATA sections (<![CDATA[...]]>)
 * so embedded markup inside comments/CDATA is never parsed as real track/route points.
 */
function stripCommentsAndCdataLinear(xml: string): string {
  let pos = 0;
  let nextComment = xml.indexOf("<!--", 0);
  let nextCdata = xml.indexOf("<![CDATA[", 0);
  if (nextComment === -1 && nextCdata === -1) return xml;

  const chunks: string[] = [];
  while (pos < xml.length) {
    if (nextComment !== -1 && nextComment < pos) nextComment = xml.indexOf("<!--", pos);
    if (nextCdata !== -1 && nextCdata < pos) nextCdata = xml.indexOf("<![CDATA[", pos);

    const hasComment = nextComment !== -1;
    const hasCdata = nextCdata !== -1;
    if (!hasComment && !hasCdata) {
      chunks.push(xml.slice(pos));
      break;
    }

    if (hasComment && (!hasCdata || nextComment < nextCdata)) {
      chunks.push(xml.slice(pos, nextComment), " ");
      const end = xml.indexOf("-->", nextComment + 4);
      if (end === -1) {
        throw new GpxSecurityError("Malformed XML: unclosed comment block.");
      }
      pos = end + 3;
    } else {
      chunks.push(xml.slice(pos, nextCdata), " ");
      const end = xml.indexOf("]]>", nextCdata + 9);
      if (end === -1) {
        throw new GpxSecurityError("Malformed XML: unclosed CDATA section.");
      }
      pos = end + 3;
    }
  }
  return chunks.join("");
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
  let pos = 0;

  while (pos < lower.length) {
    while (pos < lower.length && isAttrNameBoundary(lower.charCodeAt(pos))) pos++;
    if (pos >= lower.length) return null;

    const nameStart = pos;
    while (
      pos < lower.length &&
      !isAttrNameBoundary(lower.charCodeAt(pos)) &&
      lower.charCodeAt(pos) !== 61 /* '=' */ &&
      lower.charCodeAt(pos) !== 47 /* '/' */ &&
      lower.charCodeAt(pos) !== 62 /* '>' */
    ) {
      pos++;
    }
    if (pos === nameStart) {
      pos++;
      continue;
    }
    const attrName = lower.slice(nameStart, pos);

    while (pos < lower.length && isAttrNameBoundary(lower.charCodeAt(pos))) pos++;
    if (pos >= lower.length || lower.charCodeAt(pos) !== 61 /* '=' */) {
      continue;
    }
    pos++;
    while (pos < lower.length && isAttrNameBoundary(lower.charCodeAt(pos))) pos++;
    if (pos >= lower.length) return null;

    const quote = attrs.charCodeAt(pos);
    if (quote !== 34 /* '"' */ && quote !== 39 /* "'" */) {
      // Malformed unquoted attribute value — advance to next whitespace so we stay O(N).
      while (pos < lower.length && !isAttrNameBoundary(lower.charCodeAt(pos))) pos++;
      continue;
    }
    const valStart = pos + 1;
    const valEnd = attrs.indexOf(quote === 34 ? '"' : "'", valStart);
    if (valEnd === -1) return null;
    if (attrName === target) {
      return parseStrictDecimal(attrs.slice(valStart, valEnd));
    }
    pos = valEnd + 1;
  }

  return null;
}

interface MatchedOpenTag {
  pos: number;
  attrStart: number;
  prefix: string;
  closeTag: string;
}

function matchPrefixedOpenTagAt(
  lower: string,
  localIdx: number,
  localLen: number,
): MatchedOpenTag | null {
  const afterName = localIdx + localLen;
  if (afterName >= lower.length) return null;
  const nextCh = lower.charCodeAt(afterName);
  if (nextCh !== 62 /* '>' */ && nextCh !== 47 /* '/' */ && !isAttrNameBoundary(nextCh)) {
    return null;
  }
  const prevIdx = localIdx - 1;
  if (prevIdx < 0) return null;
  const prevCh = lower.charCodeAt(prevIdx);
  if (prevCh === 60 /* '<' */) {
    return {
      pos: prevIdx,
      attrStart: afterName,
      prefix: "",
      closeTag: `</${lower.slice(localIdx, afterName)}>`,
    };
  }
  if (prevCh === 58 /* ':' */) {
    let pStart = prevIdx;
    while (pStart > 0 && isXmlPrefixChar(lower.charCodeAt(pStart - 1))) {
      pStart--;
    }
    if (
      pStart < prevIdx &&
      pStart > 0 &&
      lower.charCodeAt(pStart - 1) === 60 /* '<' */ &&
      isXmlPrefixStartChar(lower.charCodeAt(pStart))
    ) {
      const prefix = lower.slice(pStart, prevIdx);
      const qname = lower.slice(pStart, afterName);
      return {
        pos: pStart - 1,
        attrStart: afterName,
        prefix,
        closeTag: `</${qname}>`,
      };
    }
  }
  return null;
}

function findTagEndOutsideQuotes(text: string, from: number): number {
  let quote = 0;
  for (let i = from; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    if (quote !== 0) {
      if (ch === quote) quote = 0;
      continue;
    }
    if (ch === 34 /* '"' */ || ch === 39 /* "'" */) {
      quote = ch;
    } else if (ch === 62 /* '>' */) {
      return i;
    }
  }
  return -1;
}

function localXmlName(qname: string): string {
  const colon = qname.indexOf(":");
  return colon === -1 ? qname : qname.slice(colon + 1);
}

/**
 * Extract direct-child <ele>...</ele> (or namespaced <prefix:ele>...</prefix:ele>) strictly
 * linearly inside a single point body, ignoring nested elements such as <extensions>.
 * Throws GpxSecurityError if <ele> is self-closing, non-decimal, out of range, or mismatched.
 */
function extractElevationFromBody(body: string, bodyLower: string): number | undefined {
  let pos = 0;
  let depth = 0;

  while (pos < bodyLower.length) {
    const lt = bodyLower.indexOf("<", pos);
    if (lt === -1) return undefined;
    if (lt + 1 >= bodyLower.length) return undefined;
    const afterLt = bodyLower.charCodeAt(lt + 1);

    // Processing instruction <?...?> or markup declaration <!...>
    if (afterLt === 63 /* '?' */ || afterLt === 33 /* '!' */) {
      const end = bodyLower.indexOf(">", lt + 2);
      if (end === -1) return undefined;
      pos = end + 1;
      continue;
    }

    // Closing tag </...>
    if (afterLt === 47 /* '/' */) {
      const gt = bodyLower.indexOf(">", lt + 2);
      if (gt === -1) return undefined;
      const closeQName = bodyLower.slice(lt + 2, gt).trim();
      if (depth > 0) depth--;
      else if (localXmlName(closeQName) === "ele") {
        throw new GpxSecurityError(`Malformed XML: unexpected closing elevation tag </${clipDiagnosticSample(closeQName)}>.`);
      }
      pos = gt + 1;
      continue;
    }

    // Opening or self-closing tag <qname ...>
    let nameEnd = lt + 1;
    while (nameEnd < bodyLower.length) {
      const c = bodyLower.charCodeAt(nameEnd);
      if (c === 62 /* '>' */ || c === 47 /* '/' */ || isAttrNameBoundary(c)) break;
      nameEnd++;
    }
    const qname = bodyLower.slice(lt + 1, nameEnd);
    const localName = localXmlName(qname);
    const gt = findTagEndOutsideQuotes(body, nameEnd);
    if (gt === -1) return undefined;
    const selfClosing =
      (nameEnd < bodyLower.length && bodyLower.charCodeAt(nameEnd) === 47 /* '/' */) ||
      body.charCodeAt(gt - 1) === 47 /* '/' */;

    if (depth === 0 && localName === "ele") {
      if (selfClosing) {
        throw new GpxSecurityError("GPX elevation element must contain a valid decimal number.");
      }
      const nextClose = bodyLower.indexOf("</", gt + 1);
      if (nextClose === -1) return undefined;
      const closeGt = bodyLower.indexOf(">", nextClose + 2);
      if (closeGt === -1) return undefined;
      const closeQName = bodyLower.slice(nextClose + 2, closeGt).trim();
      if (closeQName !== qname) {
        if (localXmlName(closeQName) === "ele") {
          throw new GpxSecurityError(
            `Malformed XML: mismatched elevation closing tag (expected </${clipDiagnosticSample(qname)}>, got </${clipDiagnosticSample(closeQName)}>).`,
          );
        }
        return undefined;
      }
      const rawText = body.slice(gt + 1, nextClose);
      const parsedEle = parseStrictDecimal(rawText);
      if (parsedEle === null || parsedEle < -500 || parsedEle > 9000) {
        const shown = clipDiagnosticSample(rawText);
        throw new GpxSecurityError(
          `GPX elevation out of valid bounds or non-decimal (ele=${shown} m).`,
        );
      }
      return parsedEle;
    }

    if (!selfClosing && qname.length > 0) {
      depth++;
    }
    pos = gt + 1;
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
  localTag: "trkpt" | "rtept",
  from: number,
): MatchedOpenTag | null {
  let pos = from;
  while (pos < lower.length) {
    const idx = lower.indexOf(localTag, pos);
    if (idx === -1) return null;
    const match = matchPrefixedOpenTagAt(lower, idx, localTag.length);
    if (match) return match;
    pos = idx + localTag.length;
  }
  return null;
}

// ============================================================================
// CANONICAL ELEVATION SMOOTHING, DECOUPLED D+, AND CLIMB DETECTION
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
 * Canonical headline route D+ decoupled from the σ=8 climb-smoothing profile.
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
  // Fallback threshold for long gradual climbs when edge snapping collapses.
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
  checkForbiddenExternalIdentifiers(gpxXml);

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
      `Entity rejected: &${clipDiagnosticSample(name)}; (use &amp;).`,
    );
  }

  // Strip XML comments and CDATA linearly AFTER forbidden-pattern & entity checks
  // so embedded <trkpt>/<rtept> inside comments or CDATA are never parsed as coordinates.
  const strippedXml = stripCommentsAndCdataLinear(gpxXml);

  if (!/<(?:[a-zA-Z_][\w.-]*:)?gpx\b/i.test(strippedXml)) {
    if (/<(?:[a-zA-Z_][\w.-]*:)?TrainingCenterDatabase\b/i.test(strippedXml)) {
      throw new GpxSecurityError(
        "TCX files are not supported by analyze_route_gpx; convert or export the route as GPX 1.1.",
      );
    }
    throw new GpxSecurityError("Input does not contain a valid <gpx> root element.");
  }

  const lower = asciiLowerCase(strippedXml);
  const rawPts: Array<{ lat: number; lon: number; ele: number | null }> = [];
  let cursor = 0;
  let iterations = 0;
  let lastValidEle: number | null = null;
  let firstValidEle: number | null = null;
  let leadingMissingEleCount = 0;
  let malformedPointsDropped = 0;

  // Cap distinct point-tag namespace prefixes and cache next closing tag position per prefix
  // so unclosed or reverse-closed distinct prefixes NEVER cause O(N^2) rescans.
  const seenPointPrefixes = new Set<string>();
  const cachedCloseByTag = new Map<string, number>();
  let cachedOpenTrkpt: MatchedOpenTag | null | undefined = undefined;
  let cachedOpenRtept: MatchedOpenTag | null | undefined = undefined;

  while (cursor < lower.length) {
    iterations++;
    if ((iterations & 511) === 0 && Date.now() - startMs > maxCpuMs) {
      throw new GpxSecurityError("GPX parsing exceeded CPU execution budget.");
    }

    if (cachedOpenTrkpt === undefined || (cachedOpenTrkpt !== null && cachedOpenTrkpt.pos < cursor)) {
      cachedOpenTrkpt = findNextPointOpen(lower, "trkpt", cursor);
    }
    if (cachedOpenRtept === undefined || (cachedOpenRtept !== null && cachedOpenRtept.pos < cursor)) {
      cachedOpenRtept = findNextPointOpen(lower, "rtept", cursor);
    }

    let openMatch: MatchedOpenTag;
    let isTrkpt = true;
    if (cachedOpenTrkpt === null && cachedOpenRtept === null) {
      break;
    } else if (cachedOpenRtept === null || (cachedOpenTrkpt !== null && cachedOpenTrkpt.pos < cachedOpenRtept.pos)) {
      openMatch = cachedOpenTrkpt!;
      isTrkpt = true;
    } else {
      openMatch = cachedOpenRtept;
      isTrkpt = false;
    }

    if (openMatch.prefix && !seenPointPrefixes.has(openMatch.prefix)) {
      if (seenPointPrefixes.size >= MAX_GPX_POINT_PREFIXES) {
        throw new GpxSecurityError(
          `GPX exceeds maximum allowed distinct point-tag namespace prefixes (${MAX_GPX_POINT_PREFIXES}).`,
        );
      }
      seenPointPrefixes.add(openMatch.prefix);
    }

    const localTag = isTrkpt ? "trkpt" : "rtept";
    const closeTag = openMatch.closeTag;
    const attrStart = openMatch.attrStart;

    let gtPos = -1;
    let unexpectedLt = -1;
    for (let i = attrStart; i < strippedXml.length; i++) {
      const ch = strippedXml.charCodeAt(i);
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

    const selfClosing = strippedXml.charCodeAt(gtPos - 1) === 47 /* '/' */;
    const attrs = strippedXml.slice(attrStart, selfClosing ? gtPos - 1 : gtPos);
    let body = "";
    let bodyLower = "";

    if (selfClosing) {
      cursor = gtPos + 1;
    } else {
      const bodyStart = gtPos + 1;
      let closeIdx = cachedCloseByTag.get(closeTag);
      if (closeIdx === undefined || (closeIdx !== -1 && closeIdx < bodyStart)) {
        closeIdx = lower.indexOf(closeTag, bodyStart);
        cachedCloseByTag.set(closeTag, closeIdx);
      }
      if (closeIdx === -1) {
        cursor = bodyStart;
        continue;
      }

      const nextSameOpen = findNextPointOpen(lower, localTag, bodyStart);
      if (nextSameOpen !== null && nextSameOpen.pos < closeIdx) {
        if (isTrkpt) cachedOpenTrkpt = nextSameOpen;
        else cachedOpenRtept = nextSameOpen;
        cursor = nextSameOpen.pos;
        continue;
      }

      body = strippedXml.slice(bodyStart, closeIdx);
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
    if (lat === null || lon === null) {
      malformedPointsDropped++;
      continue;
    }
    if (lat < -90 || lat > 90 || lon < -180 || lon > 180) {
      throw new GpxSecurityError(`GPX coordinate out of valid bounds (lat=${lat}, lon=${lon}).`);
    }

    const parsedEle = body ? extractElevationFromBody(body, bodyLower) : undefined;
    let ele: number | null;
    if (parsedEle !== undefined) {
      if (firstValidEle === null) firstValidEle = parsedEle;
      ele = parsedEle;
      lastValidEle = ele;
    } else if (lastValidEle !== null) {
      ele = lastValidEle;
    } else {
      ele = null;
      leadingMissingEleCount++;
    }
    rawPts.push({ lat, lon, ele });
  }

  if (rawPts.length < 2) {
    throw new GpxSecurityError("GPX must contain at least 2 valid <trkpt> or <rtept> points.");
  }

  const missingElevation = firstValidEle === null;
  const fallbackEle = firstValidEle ?? 0;
  const resolvedRawPts: Array<{ lat: number; lon: number; ele: number }> = rawPts.map((pt) => ({
    lat: pt.lat,
    lon: pt.lon,
    ele: pt.ele ?? fallbackEle,
  }));

  const pointsWithDist: GpxPoint[] = [];
  const rawElevationProfile: Array<[number, number]> = [];
  let cumDistM = 0;
  let minEle = resolvedRawPts[0].ele;
  let maxEle = resolvedRawPts[0].ele;
  for (let i = 0; i < resolvedRawPts.length; i++) {
    if (i > 0) {
      cumDistM += haversineMeters(
        resolvedRawPts[i - 1].lat,
        resolvedRawPts[i - 1].lon,
        resolvedRawPts[i].lat,
        resolvedRawPts[i].lon,
      );
    }
    const e = resolvedRawPts[i].ele;
    if (e < minEle) minEle = e;
    if (e > maxEle) maxEle = e;
    pointsWithDist.push({
      lat: resolvedRawPts[i].lat,
      lon: resolvedRawPts[i].lon,
      ele: e,
      distM: cumDistM,
    });
    rawElevationProfile.push([cumDistM, e]);
  }

  const nRaw = rawElevationProfile.length;
  const effWindow =
    nRaw < 400 ? Math.max(3, Math.floor(nRaw / 25)) : PRODUCTION_WINDOW_LENGTH;
  const effSigma =
    nRaw < 400 ? Math.max(1, (nRaw / 400) * PRODUCTION_SMOOTH_SIGMA) : PRODUCTION_SMOOTH_SIGMA;
  const smoothedProfile = smoothElevationAdvanced(rawElevationProfile, effSigma, effWindow);
  const rawPositiveGainM = missingElevation ? 0 : Math.round(computeTotalGain(rawElevationProfile, 0));
  const smoothedGainM = missingElevation ? 0 : Math.round(computeTotalGain(smoothedProfile, 0));
  const gainM = missingElevation ? 0 : computeRouteElevationGain(rawElevationProfile, smoothedProfile);
  const lossM = missingElevation ? 0 : computeRouteElevationLoss(rawElevationProfile, smoothedProfile);

  const downsampled = pointsWithDist.length > MAX_GPX_ANALYZED_POINTS;
  const smoothedGpxPts: GpxPoint[] = pointsWithDist.map((pt, idx) => ({
    ...pt,
    ele: smoothedProfile[idx][1],
  }));
  const analyzed = downsamplePoints(smoothedGpxPts, MAX_GPX_ANALYZED_POINTS);

  return {
    rawPoints: resolvedRawPts.length,
    analyzedPoints: analyzed.length,
    downsampled,
    distanceKm: Math.round((cumDistM / 1000) * 100) / 100,
    elevationGainM: gainM,
    elevationLossM: lossM,
    rawPositiveGainM,
    smoothedGainM,
    minElevationM: Math.round(minEle),
    maxElevationM: Math.round(maxEle),
    points: analyzed,
    smoothedProfile,
    ...(missingElevation ? { missingElevation: true } : {}),
    ...(leadingMissingEleCount > 0 && !missingElevation
      ? { leadingMissingElevationPoints: leadingMissingEleCount }
      : {}),
    ...(malformedPointsDropped > 0 ? { malformedPointsDropped } : {}),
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
    if (i > 0 && pt.distanceKm === prevDistKm) {
      const jumpM = Math.abs(pt.elevationM - input[i - 1].elevationM);
      if (jumpM > 100) {
        throw new GpxSecurityError(
          `Invalid elevationProfile vertical cliff at index ${i}: ${Math.round(jumpM)} m jump at duplicate distanceKm=${pt.distanceKm}.`,
        );
      }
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
  const rawPositiveGainM = Math.round(computeTotalGain(rawElevationProfile, 0));
  const smoothedGainM = Math.round(computeTotalGain(smoothedProfile, 0));
  const gainM = computeRouteElevationGain(rawElevationProfile, smoothedProfile);
  const lossM = computeRouteElevationLoss(rawElevationProfile, smoothedProfile);

  const smoothedGpxPts: GpxPoint[] = smoothedProfile.map(([distM, ele]) => ({
    lat: 0,
    lon: 0,
    ele,
    distM,
  }));
  const downsampled = input.length > MAX_GPX_ANALYZED_POINTS;
  const analyzed = downsamplePoints(smoothedGpxPts, MAX_GPX_ANALYZED_POINTS);

  return {
    rawPoints: input.length,
    analyzedPoints: analyzed.length,
    downsampled,
    distanceKm: Math.round((totalDistM / 1000) * 100) / 100,
    elevationGainM: gainM,
    elevationLossM: lossM,
    rawPositiveGainM,
    smoothedGainM,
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
 * Detect climbs from track points using canonical thresholds and preset parameters.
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
  rideContext?: RideContext;
  climbPreset?: ClimbDetectionPreset;
  environment?: EnvironmentInput;
  equipment?: EquipmentInput;
  draftFactor?: number;
  choToleranceGPerH?: number;
  applyAltitudePhysiology?: boolean;
  applyHeatPenalty?: boolean;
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
    rideContext: RideContext;
    climbsDetected: number;
    estimatedTotalTimeSec: number;
    estimatedTotalTimeLabel: string;
    estimatedAvgSpeedKmh: number;
    estimatedWorkKj: number;
  };
  climbs: ClimbPacingOutputItem[];
  routeQualityWarnings: string[];
  fuelingEstimate: Pick<
    FuelingPlanOutput,
    | "durationMinutes"
    | "scenario"
    | "intensityFactor"
    | "choGPerH"
    | "totalChoG"
    | "glucoseFructoseRatio"
    | "fluidMlPerH"
    | "totalFluidL"
    | "eahSafetyCapMlPerH"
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

const GRADE_KNOTS = [-7, -5, -3, -1.5, 0, 2, 4.5] as const;

const NON_CLIMB_POWER_CURVES: Record<RideContext, Record<PacingIntent, readonly number[]>> = {
  training: {
    comfort: [0.09, 0.10, 0.22, 0.36, 0.50, 0.61, 0.74],
    tempo: [0.10, 0.12, 0.26, 0.44, 0.60, 0.70, 0.83],
    race: [0.12, 0.16, 0.32, 0.52, 0.68, 0.78, 0.90],
    max_effort: [0.14, 0.18, 0.36, 0.56, 0.74, 0.84, 0.96],
  },
  granfondo: {
    comfort: [0.12, 0.14, 0.26, 0.42, 0.53, 0.63, 0.75],
    tempo: [0.15, 0.18, 0.32, 0.50, 0.63, 0.73, 0.84],
    race: [0.20, 0.26, 0.42, 0.58, 0.69, 0.79, 0.90],
    max_effort: [0.24, 0.30, 0.46, 0.63, 0.75, 0.85, 0.95],
  },
  race: {
    comfort: [0.15, 0.18, 0.32, 0.46, 0.55, 0.65, 0.76],
    tempo: [0.22, 0.26, 0.40, 0.56, 0.65, 0.75, 0.86],
    race: [0.34, 0.42, 0.56, 0.68, 0.71, 0.82, 0.93],
    max_effort: [0.38, 0.46, 0.60, 0.72, 0.77, 0.88, 0.98],
  },
};

const DESCENT_PHYSICS_BY_CONTEXT: Record<
  RideContext,
  { cornerDragPerPct: number; maxCapKmh: number; steepCapKmh: number }
> = {
  training: { cornerDragPerPct: 0.16, maxCapKmh: 52, steepCapKmh: 43 },
  granfondo: { cornerDragPerPct: 0.09, maxCapKmh: 58, steepCapKmh: 49 },
  race: { cornerDragPerPct: 0.06, maxCapKmh: 62, steepCapKmh: 52.5 },
};

const SURGE_VI_BASE: Record<RideContext, Record<PacingIntent, number>> = {
  training: { comfort: 1.02, tempo: 1.03, race: 1.04, max_effort: 1.05 },
  granfondo: { comfort: 1.03, tempo: 1.05, race: 1.07, max_effort: 1.08 },
  race: { comfort: 1.04, tempo: 1.06, race: 1.09, max_effort: 1.10 },
};

function interpolateGradePowerFactor(
  gradePct: number,
  rideContext: RideContext,
  intent: PacingIntent,
): number {
  const curve = NON_CLIMB_POWER_CURVES[rideContext][intent];
  if (gradePct <= GRADE_KNOTS[0]) return curve[0];
  const last = GRADE_KNOTS.length - 1;
  if (gradePct >= GRADE_KNOTS[last]) return curve[last];
  for (let i = 0; i < last; i++) {
    const g0 = GRADE_KNOTS[i];
    const g1 = GRADE_KNOTS[i + 1];
    if (gradePct <= g1) {
      const t = (gradePct - g0) / (g1 - g0);
      return curve[i] + t * (curve[i + 1] - curve[i]);
    }
  }
  return curve[last];
}

function mapRideContextToFuelingScenario(
  rideContext: RideContext,
  intent: PacingIntent,
): FuelingScenario {
  if (rideContext === "granfondo") {
    return intent === "comfort" ? "endurance" : "gran_fondo";
  }
  if (rideContext === "race") {
    return intent === "comfort" ? "gran_fondo" : "race";
  }
  return intent === "comfort" ? "endurance" : intent === "tempo" ? "tempo" : "race";
}

function computeDistanceWeightedMeanElevation(profile: Array<[number, number]>): number {
  if (profile.length === 0) return 0;
  if (profile.length === 1) return Math.max(0, Math.round(profile[0][1]));
  let weightedSum = 0;
  let totalDist = 0;
  for (let i = 1; i < profile.length; i++) {
    const d = profile[i][0] - profile[i - 1][0];
    if (d <= 0) continue;
    weightedSum += 0.5 * (profile[i][1] + profile[i - 1][1]) * d;
    totalDist += d;
  }
  if (totalDist <= 0) return Math.max(0, Math.round(profile[0][1]));
  return Math.max(0, Math.round(weightedSum / totalDist));
}

function computeRouteSegmentsPhysics(params: {
  smoothedProfile: Array<[number, number]>;
  rawClimbs: CanonicalClimb[];
  climbsPaced: ClimbPacingOutputItem[];
  athlete: AthleteInput;
  intent: PacingIntent;
  rideContext?: RideContext;
  environment?: EnvironmentInput;
  equipment?: EquipmentInput;
  draftFactor?: number;
  applyAltitudePhysiology?: boolean;
  applyHeatPenalty?: boolean;
}): {
  totalTimeSec: number;
  totalWorkKj: number;
  meanMechanicalW: number;
  terrainNpW: number;
  viTerrain: number;
  viSurge: number;
  effectiveVi: number;
  rideContext: RideContext;
  defaultsApplied: string[];
} {
  const { smoothedProfile, rawClimbs, climbsPaced, athlete, intent } = params;
  const resolved = resolvePhysics({
    environment: params.environment,
    equipment: params.equipment,
    rideContext: params.rideContext,
    draftFactor: params.draftFactor,
    applyAltitudePhysiology: params.applyAltitudePhysiology,
    applyHeatPenalty: params.applyHeatPenalty,
  });
  const rideContext = resolved.rideContext;
  const descCfg = DESCENT_PHYSICS_BY_CONTEXT[rideContext];
  const ath = getAthleteParams(athlete);
  const totalMassKg = ath.weightKg + resolved.bikeMassKg + resolved.gearMassKg + resolved.waterMassKg;
  const totalDistanceM = smoothedProfile.length > 0 ? smoothedProfile[smoothedProfile.length - 1][0] : 0;

  let totalTimeSec = 0;
  let totalWorkJ = 0;
  let totalPower4Sec = 0;
  let currentDist = 0;

  const SUBSEG_STEP_M = 200;

  const addSubSegment = (d0: number, e0: number, d1: number, e1: number) => {
    const segM = d1 - d0;
    if (segM <= 0.5) return;
    const gradePct = clamp(((e1 - e0) / segM) * 100, -30, 30);
    const midAlt = resolved.altitudeM ?? Math.max(0, (e0 + e1) * 0.5);
    const altFactor = resolved.applyAltitudePhysiology ? calculateAltitudePowerFactor(midAlt, false) : 1.0;
    const heatFactor = resolved.applyHeatPenalty ? calculateHeatPowerFactor(resolved.tempC, resolved.humidityPct) : 1.0;
    const effectiveCp = Math.max(1, Math.min(ath.cp, ath.cp * altFactor * heatFactor));

    const segFactor = interpolateGradePowerFactor(gradePct, rideContext, intent);
    const elapsedHours = totalTimeSec / 3600;
    const durabilityFactor = clamp(1.0 - Math.max(0, elapsedHours - 2.0) * 0.03, 0.88, 1.0);
    const segPowerW = Math.max(1, effectiveCp * segFactor * durabilityFactor);

    // Riders naturally open gaps on descents: relax draft linearly from -1% to -5%.
    const descRelax = gradePct < -1 ? clamp((-gradePct - 1) / 4, 0, 1) : 0;
    const segDraft = resolved.draftFactor + descRelax * (1.0 - resolved.draftFactor);

    // Cornering/braking aerodynamic drag on steeper descents (< -2%).
    const segCda =
      gradePct < -2
        ? resolved.cdaM2 * (1 + descCfg.cornerDragPerPct * Math.min(10, -gradePct - 2))
        : resolved.cdaM2;

    const speedMs = solveVelocityFromPower({
      cdaM2: segCda,
      crr: resolved.crr,
      windMs: resolved.effectiveHeadwindMs,
      gradePct,
      totalMassKg,
      powerW: segPowerW,
      tempC: resolved.tempC,
      altitudeM: midAlt,
      drivetrainEff: resolved.drivetrainEff,
      humidityPct: resolved.humidityPct,
      barometricPressureHpa: resolved.barometricPressureHpa,
      draftFactor: segDraft,
    });

    // Tapered technical-descent speed cap from -4% down to -7.5%.
    let descentCapKmh = descCfg.maxCapKmh;
    if (gradePct < -4) {
      const steepFrac = clamp((-gradePct - 4) / 3.5, 0, 1);
      descentCapKmh = descCfg.maxCapKmh - steepFrac * (descCfg.maxCapKmh - descCfg.steepCapKmh);
    }
    const speedKmh = Math.max(6, Math.min(speedMs * 3.6, descentCapKmh));
    const segSec = segM / (speedKmh / 3.6);
    totalTimeSec += segSec;
    totalWorkJ += segPowerW * segSec;
    totalPower4Sec += Math.pow(segPowerW, 4) * segSec;
  };

  // Walk non-climb gaps segment-by-segment along smoothedProfile so a steep descent
  // followed by a flat valley is never collapsed into one constant-speed descent.
  const addNonClimbGap = (startDist: number, endDist: number) => {
    const distM = endDist - startDist;
    if (distM <= 1) return;
    let d0 = startDist;
    let e0 = getElevationAtDistance(smoothedProfile, startDist);
    while (d0 < endDist - 0.5) {
      const d1 = Math.min(endDist, d0 + SUBSEG_STEP_M);
      const e1 = getElevationAtDistance(smoothedProfile, d1);
      addSubSegment(d0, e0, d1, e1);
      d0 = d1;
      e0 = e1;
    }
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
      totalPower4Sec += Math.pow(paced.recommendedTargetW, 4) * paced.recommendedTimeSec;
    }
    currentDist = Math.max(currentDist, c.endDistance);
  }
  if (currentDist < totalDistanceM - 1) {
    addNonClimbGap(currentDist, totalDistanceM);
  }

  const meanMechanicalW = totalTimeSec > 0 ? totalWorkJ / totalTimeSec : 0;
  const terrainNpW = totalTimeSec > 0 ? Math.pow(totalPower4Sec / totalTimeSec, 0.25) : 0;
  const viTerrain = meanMechanicalW > 0 ? Math.max(1.0, terrainNpW / meanMechanicalW) : 1.0;
  const viSurge = SURGE_VI_BASE[rideContext][intent];
  const effectiveVi = 1.0 + Math.hypot(viTerrain - 1.0, viSurge - 1.0);

  return {
    totalTimeSec: Math.max(1, Math.round(totalTimeSec)),
    totalWorkKj: Math.max(0, Math.round(totalWorkJ / 1000)),
    meanMechanicalW,
    terrainNpW,
    viTerrain,
    viSurge,
    effectiveVi,
    rideContext,
    defaultsApplied: resolved.defaultsApplied,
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
  const rawClimbs = parsed.missingElevation
    ? []
    : detectClimbsCanonical(parsed.smoothedProfile, cfg.minDistanceM);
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
          rideContext: input.rideContext,
          environment: input.environment,
          equipment: input.equipment,
          draftFactor: input.draftFactor,
          applyAltitudePhysiology: input.applyAltitudePhysiology,
          applyHeatPenalty: input.applyHeatPenalty,
        })
      : null;

  const routeQualityWarnings: string[] = [];
  for (let i = 0; i < detectedClimbs.length; i++) {
    const c = detectedClimbs[i];
    const grad = c.avgGradientPct ?? 0;
    if (c.lengthKm >= 1.0 && grad >= 15.0) {
      const kmRange =
        c.startKm !== undefined && c.endKm !== undefined
          ? `, km ${c.startKm}-${c.endKm}`
          : "";
      routeQualityWarnings.push(
        `Climb ${i + 1} (${c.lengthKm} km @ ${grad}% avg gradient${kmRange}) exceeds 15.0% over >=1.0 km — verify the GPX track for possible router switchback shortcuts or elevation spikes.`,
      );
    }
  }
  if (!parsed.missingElevation && parsed.smoothedGainM >= 200) {
    const gainNoiseRatio = parsed.rawPositiveGainM / parsed.smoothedGainM;
    if (gainNoiseRatio > 1.6) {
      routeQualityWarnings.push(
        `Elevated DEM/elevation jitter detected: raw unsmoothed positive gain (${parsed.rawPositiveGainM} m) is ${(Math.round(gainNoiseRatio * 100) / 100).toFixed(2)}x smoothed gain (${parsed.smoothedGainM} m, >1.6x threshold). Verify elevation against a barometric recording or official race profile.`,
      );
    }
  }

  const routePhysics = computeRouteSegmentsPhysics({
    smoothedProfile: parsed.smoothedProfile,
    rawClimbs,
    climbsPaced: pacing?.climbs ?? [],
    athlete: input.athlete,
    intent,
    rideContext: input.rideContext,
    environment: input.environment,
    equipment: input.equipment,
    draftFactor: input.draftFactor,
    applyAltitudePhysiology: input.applyAltitudePhysiology,
    applyHeatPenalty: input.applyHeatPenalty,
  });
  const rideContext = routePhysics.rideContext;
  const descCfg = DESCENT_PHYSICS_BY_CONTEXT[rideContext];

  const estAvgSpeedKmh =
    routePhysics.totalTimeSec > 0
      ? Math.round((parsed.distanceKm / (routePhysics.totalTimeSec / 3600)) * 10) / 10
      : 0;
  const rawEstTotalMin = Math.round(routePhysics.totalTimeSec / 60);
  const estTotalMin = Math.max(15, rawEstTotalMin);
  const meanMechanicalW =
    routePhysics.meanMechanicalW > 0
      ? routePhysics.meanMechanicalW
      : input.athlete.ftpWatts * 0.65;
  const modeledNpW = meanMechanicalW * routePhysics.effectiveVi;
  const modeledIf =
    Math.round(Math.min(1.05, Math.max(0.5, modeledNpW / input.athlete.ftpWatts)) * 100) /
    100;
  const meanElevationM = computeDistanceWeightedMeanElevation(parsed.smoothedProfile);

  const fueling = calculateFuelingPlan({
    durationMinutes: estTotalMin,
    scenario: mapRideContextToFuelingScenario(rideContext, intent),
    intensityFactor: modeledIf,
    weightKg: input.athlete.weightKg,
    choToleranceGPerH: input.choToleranceGPerH,
    tempC: input.environment?.tempC,
    humidityPct: input.environment?.humidityPct,
    altitudeM: input.environment?.altitudeM ?? meanElevationM,
  });

  const round2Val = (v: number) => Math.round(v * 100) / 100;
  const assumptionsUsed = [
    ...(pacing?.assumptionsUsed ?? [
      parsed.missingElevation
        ? "GPX track contained no <ele> tags; climb detection and elevation gain were skipped (flat 0 m baseline used for distance-based duration/fueling)."
        : "No climbs met detection thresholds; route summary, physics timing, and fueling estimate are still provided.",
    ]),
    `Canonical elevation smoothing (uniform moving average w=${PRODUCTION_WINDOW_LENGTH} + 2×Gaussian σ=${PRODUCTION_SMOOTH_SIGMA}), decoupled headline elevation gain, and climb preset '${preset}' (minDistance=${cfg.minDistanceM} m).`,
    `Non-climb segments (rideContext='${rideContext}', intent='${intent}') solved in 200 m steps using piecewise-linear grade-binned power (% effective CP), gentle cumulative durability drift (>2 h, -3%/h, floor 0.88), descent draft relaxation (-1% to -5%), cornering/braking drag (+${Math.round(descCfg.cornerDragPerPct * 100)}%/pct below -2%), and tapered descent speed cap (${descCfg.maxCapKmh} km/h down to ${descCfg.steepCapKmh} km/h at <=-7.5%).`,
    `Fueling altitude uses distance-weighted mean route elevation (${meanElevationM} m unless environment.altitudeM is supplied); coupled fueling runs scenario='${fueling.scenario}' with IF=${modeledIf} (mean ${Math.round(meanMechanicalW)} W, terrain NP ${Math.round(routePhysics.terrainNpW)} W, effective VI=${round2Val(routePhysics.effectiveVi)} combining terrain VI=${round2Val(routePhysics.viTerrain)} and surge VI=${round2Val(routePhysics.viSurge)} in quadrature, clamped to [0.50, 1.05]) and EAH fluid cap <= ${fueling.eahSafetyCapMlPerH} ml/h.`,
  ];
  if (rawEstTotalMin < 15) {
    assumptionsUsed.push(
      `Estimated route duration (${Math.max(1, rawEstTotalMin)} min) is under 15 min; fuelingEstimate.durationMinutes was floored to the 15 min fueling-model minimum.`,
    );
  }
  if (parsed.leadingMissingElevationPoints && parsed.leadingMissingElevationPoints > 0) {
    assumptionsUsed.push(
      `Backfilled ${parsed.leadingMissingElevationPoints} leading track/route point(s) lacking <ele> from the first observed valid elevation.`,
    );
  }
  if (parsed.malformedPointsDropped && parsed.malformedPointsDropped > 0) {
    assumptionsUsed.push(
      `Dropped ${parsed.malformedPointsDropped} track/route point(s) with missing or malformed lat/lon attributes.`,
    );
  }

  const defaultsApplied = Array.from(
    new Set([
      ...(pacing?.defaultsApplied ?? routePhysics.defaultsApplied),
      ...fueling.defaultsApplied,
    ]),
  );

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
      rideContext,
      climbsDetected: detectedClimbs.length,
      estimatedTotalTimeSec: routePhysics.totalTimeSec,
      estimatedTotalTimeLabel: formatClimbTimeLabel(routePhysics.totalTimeSec),
      estimatedAvgSpeedKmh: estAvgSpeedKmh,
      estimatedWorkKj: routePhysics.totalWorkKj,
    },
    climbs: pacing?.climbs ?? [],
    routeQualityWarnings,
    fuelingEstimate: {
      durationMinutes: fueling.durationMinutes,
      scenario: fueling.scenario,
      intensityFactor: fueling.intensityFactor,
      choGPerH: fueling.choGPerH,
      totalChoG: fueling.totalChoG,
      glucoseFructoseRatio: fueling.glucoseFructoseRatio,
      fluidMlPerH: fueling.fluidMlPerH,
      totalFluidL: fueling.totalFluidL,
      eahSafetyCapMlPerH: fueling.eahSafetyCapMlPerH,
      sodiumMgPerH: fueling.sodiumMgPerH,
      giDistressRisk: fueling.giDistressRisk,
    },
    assumptionsUsed,
    defaultsApplied,
    sensitivityHints: pacing?.sensitivityHints ?? [],
    safetyDisclaimer: { ...SAFETY_DISCLAIMERS },
    privacyNote: PRIVACY_NOTE,
    sourceUrl: SOURCE_URLS.gpxAnalyzer,
  };
}
