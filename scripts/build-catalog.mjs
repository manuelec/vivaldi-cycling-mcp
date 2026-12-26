#!/usr/bin/env node
/**
 * Builds apps/vivaldi-mcp/src/data/granfondo2027.generated.json from the repo's
 * verified 2027 calendar JSONs and clean derived climb summaries in eventCms/snapshots/.
 *
 * STRICT COMPLIANCE FILTERS (hard assertions — build fails on any violation):
 * 1. Exclude ALL circuit === "gfny" rows (27 events; EU 2019/790 content-signals LLM ban).
 * 2. Exclude ALL Strava-tagged GPX files (detected dynamically from public/gpx/*.gpx +
 *    explicit quarantine list) and the 2 running marathons (boston_marathon.gpx, new_york_marathon.gpx).
 * 3. NEVER embed raw GPX tracks, gpxUrl paths, or any Strava reference in generated output.
 * 4. Every event MUST have a non-empty canonical https:// URL (required for OpenAI Deep Research citations).
 * 5. Hard-assert exact counts and zero forbidden tokens in the serialized output.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const APP_ROOT = path.resolve(__dirname, "..");
const REPO_ROOT = path.resolve(APP_ROOT, "..", "..");

const IT_PATH = path.join(REPO_ROOT, "client/data/granfondoCalendar/2027.json");
const INTL_PATH = path.join(REPO_ROOT, "client/data/granfondoCalendar/2027-intl.json");
const SNAPSHOTS_DIR = path.join(REPO_ROOT, "client/data/eventCms/snapshots");
const GPX_DIR = path.join(REPO_ROOT, "public/gpx");
const CALENDAR_BRIDGE_PATH = path.join(REPO_ROOT, "client/lib/public/granfondo2027Calendar.ts");
const OUTPUT_PATH = path.join(APP_ROOT, "src/data/granfondo2027.generated.json");

const QUARANTINED_GPX = new Set([
  "gf-alpes-dazur-87.gpx",
  "gf-alpes-dazur-136.gpx",
  "gf-montefeltro-2025-lungo.gpx",
  "gf-montefeltro-2025-medio.gpx",
  "gf_citta_livorno_granfondo.gpx",
  "gf_citta_livorno_mediofondo.gpx",
  "la-prosecco-cycling-2026.gpx",
  "la-stelvio-santini-long-route.gpx",
  "tre_valli_varesine_manuele_2023.gpx",
  "boston_marathon.gpx",
  "new_york_marathon.gpx",
]);

function scanQuarantinedGpxFiles() {
  const excluded = new Set(QUARANTINED_GPX);
  let totalGpxFiles = 0;
  if (fs.existsSync(GPX_DIR)) {
    for (const entry of fs.readdirSync(GPX_DIR)) {
      if (!entry.toLowerCase().endsWith(".gpx")) continue;
      totalGpxFiles += 1;
      const content = fs.readFileSync(path.join(GPX_DIR, entry), "utf8");
      if (/strava/i.test(content)) {
        excluded.add(entry);
      }
    }
  }
  return { excluded, totalGpxFiles };
}

function loadBridgeSlugMap() {
  const map = {};
  if (!fs.existsSync(CALENDAR_BRIDGE_PATH)) return map;
  const source = fs.readFileSync(CALENDAR_BRIDGE_PATH, "utf8");
  const blockMatch = source.match(/GRANFONDO_2027_TO_2026_SLUG[\s\S]*?=\s*\{([\s\S]*?)\};/);
  if (!blockMatch) return map;
  const entryRegex = /"([^"]+)"\s*:\s*"([^"]+)"/g;
  let m;
  while ((m = entryRegex.exec(blockMatch[1])) !== null) {
    map[m[1]] = m[2];
  }
  return map;
}

function loadCleanSnapshots(excludedGpx) {
  const snapshots = new Map();
  let excludedRoutesCount = 0;
  let excludedSnapshotsWithQuarantinedGpx = 0;

  if (!fs.existsSync(SNAPSHOTS_DIR)) {
    return { snapshots, excludedRoutesCount, excludedSnapshotsWithQuarantinedGpx };
  }

  for (const file of fs.readdirSync(SNAPSHOTS_DIR).sort()) {
    if (!file.endsWith(".json")) continue;
    const slug = file.replace(/\.json$/, "");
    const raw = JSON.parse(fs.readFileSync(path.join(SNAPSHOTS_DIR, file), "utf8"));
    const routes = Array.isArray(raw.routes) ? raw.routes : [];

    const cleanRoutes = [];
    let hadExcludedRoute = false;
    for (const route of routes) {
      const gpxBase = route.gpxUrl ? path.basename(String(route.gpxUrl)) : "";
      if (gpxBase && excludedGpx.has(gpxBase)) {
        excludedRoutesCount += 1;
        hadExcludedRoute = true;
        continue;
      }
      // Also guard against any unexpected forbidden string inside route metadata
      const climbs = Array.isArray(route.climbs)
        ? route.climbs
            .filter(
              (c) =>
                Number.isFinite(c.lengthKm) &&
                c.lengthKm > 0 &&
                Number.isFinite(c.gainM) &&
                c.gainM > 0,
            )
            .map((c, idx) => ({
              index: Number.isFinite(c.index) ? c.index : idx + 1,
              name: typeof c.name === "string" && c.name.trim() ? c.name.trim() : `Climb ${idx + 1}`,
              lengthKm: round2(c.lengthKm),
              gainM: Math.round(c.gainM),
              avgGradientPct: round1(
                Number.isFinite(c.avgGradientPct)
                  ? c.avgGradientPct
                  : (c.gainM / (c.lengthKm * 1000)) * 100,
              ),
              ...(Number.isFinite(c.startElevationM) ? { startElevationM: Math.round(c.startElevationM) } : {}),
              ...(Number.isFinite(c.maxGradientPct) ? { maxGradientPct: round1(c.maxGradientPct) } : {}),
              ...(typeof c.category === "string" && c.category.trim() ? { category: c.category.trim() } : {}),
            }))
        : [];

      cleanRoutes.push({
        routeId: String(route.routeId ?? "main"),
        name:
          typeof route.name?.en === "string" && route.name.en.trim()
            ? route.name.en.trim()
            : typeof route.name === "string" && route.name.trim()
              ? route.name.trim()
              : "Main Course",
        distanceKm: Number.isFinite(route.distanceKm) ? round1(route.distanceKm) : null,
        elevationGainM: Number.isFinite(route.elevationGainM) ? Math.round(route.elevationGainM) : null,
        climbs,
      });
    }

    if (hadExcludedRoute) excludedSnapshotsWithQuarantinedGpx += 1;

    if (cleanRoutes.length > 0) {
      // Pick the longest clean route as primary summary for distance/gain/climbs
      const sorted = [...cleanRoutes].sort((a, b) => (b.distanceKm ?? 0) - (a.distanceKm ?? 0));
      const primary = sorted[0];
      const editionYear = detectEditionYear(raw);
      snapshots.set(slug, {
        slug,
        editionYear,
        primaryRoute: primary,
        routesCount: cleanRoutes.length,
        verifiedAt: typeof raw.meta?.verifiedAt === "string" ? raw.meta.verifiedAt : null,
      });
    }
  }

  return { snapshots, excludedRoutesCount, excludedSnapshotsWithQuarantinedGpx };
}

function detectEditionYear(raw) {
  const candidates = [
    raw.meta?.seoTitle?.en,
    raw.meta?.seoTitle?.it,
    raw.meta?.verifiedAt,
  ].filter(Boolean);
  for (const text of candidates) {
    const m = String(text).match(/\b(202[4-9])\b/);
    if (m) return Number(m[1]);
  }
  return 2026;
}

function ensureHttpsUrl(candidate) {
  if (typeof candidate !== "string") return null;
  const trimmed = candidate.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") return null;
    if (/strava|gfny/i.test(parsed.hostname) || /strava|gfny/i.test(parsed.pathname) || /strava|gfny/i.test(parsed.search) || /strava|gfny/i.test(parsed.hash)) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

function round1(n) {
  return Math.round(n * 10) / 10;
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

function pickCanonicalUrl({ guideSlug, hasSnapshot, website, enduUrl, sourceUrl, id }) {
  if (guideSlug && hasSnapshot) {
    return `https://vivaldi-cycling.app/granfondo/${guideSlug}`;
  }
  const safeWebsite = ensureHttpsUrl(website);
  if (safeWebsite) return safeWebsite;
  const safeEndu = ensureHttpsUrl(enduUrl);
  if (safeEndu) return safeEndu;
  const safeSource = ensureHttpsUrl(sourceUrl);
  if (safeSource) return safeSource;
  return `https://vivaldi-cycling.app/granfondo-2027#${encodeURIComponent(id)}`;
}

function main() {
  const itJson = JSON.parse(fs.readFileSync(IT_PATH, "utf8"));
  const intlJson = JSON.parse(fs.readFileSync(INTL_PATH, "utf8"));

  const { excluded: excludedGpx, totalGpxFiles } = scanQuarantinedGpxFiles();
  const bridgeMap = loadBridgeSlugMap();
  const { snapshots, excludedRoutesCount, excludedSnapshotsWithQuarantinedGpx } =
    loadCleanSnapshots(excludedGpx);

  const itBadges = intlJson.itBadges && typeof intlJson.itBadges === "object" ? intlJson.itBadges : {};

  const itEventsRaw = Array.isArray(itJson.events) ? itJson.events : [];
  const intlEventsRaw = Array.isArray(intlJson.events) ? intlJson.events : [];

  const events = [];
  let bridgedClimbCount = 0;

  // 1. Italian events (83)
  for (const ev of itEventsRaw) {
    const id = String(ev.id).trim();
    const badge = itBadges[id];
    const circuit = badge?.circuit ?? "it";
    const guideSlug = bridgeMap[id] ?? null;
    const snap = guideSlug ? snapshots.get(guideSlug) : null;
    const primary = snap?.primaryRoute ?? null;
    const climbs = primary?.climbs ?? [];
    if (climbs.length > 0) bridgedClimbCount += 1;

    const organiserUrl = ensureHttpsUrl(ev.website);
    const enduUrl = ensureHttpsUrl(ev.enduUrl);
    const guideUrl = guideSlug && snap ? `https://vivaldi-cycling.app/granfondo/${guideSlug}` : null;
    const url = pickCanonicalUrl({
      guideSlug,
      hasSnapshot: Boolean(snap),
      website: organiserUrl,
      enduUrl,
      sourceUrl: badge?.sourceUrl,
      id,
    });

    const distancesKm =
      primary?.distanceKm != null
        ? [primary.distanceKm]
        : Number.isFinite(ev.longRouteKm)
          ? [round1(ev.longRouteKm)]
          : undefined;

    const record = {
      id,
      title: String(ev.name).trim(),
      url,
      date: typeof ev.date === "string" && ev.date.trim() ? ev.date.trim() : null,
      country: typeof ev.country === "string" && ev.country.trim() ? ev.country.trim().toUpperCase() : "IT",
      region: typeof ev.region === "string" && ev.region.trim() ? ev.region.trim() : undefined,
      city: typeof ev.location === "string" && ev.location.trim() ? ev.location.trim() : undefined,
      circuit,
      isQualifier: Boolean(badge?.isQualifier),
      championship: badge?.championship ?? null,
      status: typeof ev.status === "string" && ev.status.trim() ? ev.status.trim() : "date_confirmed",
      ...(distancesKm ? { distancesKm } : {}),
      ...(primary?.elevationGainM != null ? { elevationGainM: primary.elevationGainM } : {}),
      ...(organiserUrl ? { organiserUrl } : {}),
      ...(enduUrl ? { enduUrl } : {}),
      ...(guideUrl ? { guideUrl } : {}),
      ...(climbs.length > 0 ? { climbs } : {}),
      ...(climbs.length > 0
        ? {
            climbEditionNote: `Derived climb summary bridged from the ${snap.editionYear} edition route profile; verify official 2027 course details before race day.`,
          }
        : {}),
      attribution:
        ev.verifiedBy === "endu"
          ? "Date verified via ENDU SportsEvent listing and Vivaldi Cycling calendar."
          : "Date verified via official event organiser site and Vivaldi Cycling calendar.",
    };

    events.push(record);
  }

  // 2. Non-GFNY international events (61: 33 uci-gfws + 28 letape)
  let excludedGfnyCount = 0;
  for (const ev of intlEventsRaw) {
    if (String(ev.circuit ?? "").toLowerCase() === "gfny") {
      excludedGfnyCount += 1;
      continue;
    }

    const id = String(ev.id).trim();
    const circuit = String(ev.circuit).trim();
    const guideSlug = bridgeMap[id] ?? null;
    const snap = guideSlug ? snapshots.get(guideSlug) : null;
    const primary = snap?.primaryRoute ?? null;
    const climbs = primary?.climbs ?? [];
    if (climbs.length > 0) bridgedClimbCount += 1;

    const organiserUrl = ensureHttpsUrl(ev.website);
    const sourceUrl = ensureHttpsUrl(ev.sourceUrl);
    const guideUrl = guideSlug && snap ? `https://vivaldi-cycling.app/granfondo/${guideSlug}` : null;
    const url = pickCanonicalUrl({
      guideSlug,
      hasSnapshot: Boolean(snap),
      website: organiserUrl,
      enduUrl: null,
      sourceUrl,
      id,
    });

    const distancesKm =
      Array.isArray(ev.distancesKm) && ev.distancesKm.length > 0
        ? ev.distancesKm.filter((d) => Number.isFinite(d) && d > 0).map(round1)
        : primary?.distanceKm != null
          ? [primary.distanceKm]
          : undefined;

    const record = {
      id,
      title: String(ev.name).trim(),
      url,
      date: typeof ev.date === "string" && ev.date.trim() ? ev.date.trim() : null,
      country: String(ev.country ?? "").trim().toUpperCase(),
      city: typeof ev.location === "string" && ev.location.trim() ? ev.location.trim() : undefined,
      circuit,
      isQualifier: Boolean(ev.isQualifier),
      championship: ev.championship ?? null,
      status: typeof ev.status === "string" && ev.status.trim() ? ev.status.trim() : "date_tbc",
      ...(distancesKm && distancesKm.length > 0 ? { distancesKm } : {}),
      ...(primary?.elevationGainM != null ? { elevationGainM: primary.elevationGainM } : {}),
      ...(organiserUrl ? { organiserUrl } : {}),
      ...(sourceUrl ? { sourceUrl } : {}),
      ...(guideUrl ? { guideUrl } : {}),
      ...(climbs.length > 0 ? { climbs } : {}),
      ...(climbs.length > 0
        ? {
            climbEditionNote: `Derived climb summary bridged from the ${snap.editionYear} edition route profile; verify official 2027 course details before race day.`,
          }
        : {}),
      attribution:
        circuit === "uci-gfws"
          ? "Date verified via UCI Gran Fondo World Series official calendar."
          : circuit === "letape"
            ? "Date verified via L'Étape Series official calendar."
            : "Date verified via official event organiser site and Vivaldi Cycling calendar.",
    };

    events.push(record);
  }

  // Sort deterministically by date (nulls last), then title, then id
  events.sort((a, b) => {
    const da = a.date ?? "9999-12-31";
    const db = b.date ?? "9999-12-31";
    if (da !== db) return da.localeCompare(db);
    const ta = a.title.localeCompare(b.title);
    if (ta !== 0) return ta;
    return a.id.localeCompare(b.id);
  });

  const payload = {
    schemaVersion: "1.0.0",
    season: 2027,
    generatedBy: "apps/vivaldi-mcp/scripts/build-catalog.mjs",
    counts: {
      it: itEventsRaw.length,
      intlNonExcluded: events.length - itEventsRaw.length,
      total: events.length,
      excludedThirdPartyCircuit: excludedGfnyCount,
      withBridgedClimbs: bridgedClimbCount,
      quarantinedGpxCount: excludedGpx.size,
      totalRepoGpxScanned: totalGpxFiles,
      excludedSnapshotRoutes: excludedRoutesCount,
      excludedSnapshotsWithQuarantinedGpx,
    },
    excludedNotice: `Excludes ${excludedGfnyCount} events from circuits whose terms restrict LLM use (EU 2019/790). Raw GPX tracks are never embedded.`,
    sourceCatalogUrl: "https://vivaldi-cycling.app/granfondo-2027",
    events,
  };

  const serialized = JSON.stringify(payload, null, 2) + "\n";

  // HARD COMPLIANCE ASSERTIONS
  if (itEventsRaw.length !== 83) {
    throw new Error(`Expected 83 IT events, found ${itEventsRaw.length}`);
  }
  if (excludedGfnyCount !== 27) {
    throw new Error(`Expected 27 excluded circuit rows, found ${excludedGfnyCount}`);
  }
  if (events.length !== 144) {
    throw new Error(`Expected 144 total compliant events (83 IT + 61 intl), found ${events.length}`);
  }
  if (/strava/i.test(serialized)) {
    throw new Error("COMPLIANCE FAILURE: Found 'strava' token inside generated catalog JSON!");
  }
  if (/gfny/i.test(serialized)) {
    throw new Error("COMPLIANCE FAILURE: Found 'gfny' token inside generated catalog JSON!");
  }
  if (/\.gpx/i.test(serialized)) {
    throw new Error("COMPLIANCE FAILURE: Found '.gpx' path reference inside generated catalog JSON!");
  }
  for (const ev of events) {
    if (!ev.url || !ev.url.startsWith("https://")) {
      throw new Error(`Event '${ev.id}' missing valid https:// url`);
    }
    if (!ev.id || !ev.title) {
      throw new Error(`Event missing id or title: ${JSON.stringify(ev)}`);
    }
  }
  // Ensure unique IDs
  const seenIds = new Set();
  for (const ev of events) {
    if (seenIds.has(ev.id)) {
      throw new Error(`Duplicate event ID detected: ${ev.id}`);
    }
    seenIds.add(ev.id);
  }

  fs.mkdirSync(path.dirname(OUTPUT_PATH), { recursive: true });
  fs.writeFileSync(OUTPUT_PATH, serialized, "utf8");

  console.log("Generated:", path.relative(REPO_ROOT, OUTPUT_PATH));
  console.log(JSON.stringify(payload.counts, null, 2));
}

main();
