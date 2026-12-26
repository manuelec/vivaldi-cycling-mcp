import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fetchGranfondo, getCatalogCounts, searchGranfondo } from "../src/catalog.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CATALOG_PATH = path.resolve(__dirname, "../src/data/granfondo2027.generated.json");

test("generated catalog meets exact counts and zero-Strava / zero-GFNY / zero-GPX compliance", () => {
  const rawText = fs.readFileSync(CATALOG_PATH, "utf8");
  assert.equal(/strava/i.test(rawText), false, "Must contain ZERO occurrences of 'strava'");
  assert.equal(/gfny/i.test(rawText), false, "Must contain ZERO occurrences of 'gfny'");
  assert.equal(/\.gpx/i.test(rawText), false, "Must contain ZERO '.gpx' references");

  const counts = getCatalogCounts();
  assert.equal(counts.it, 83);
  assert.equal(counts.intlNonExcluded, 61);
  assert.equal(counts.total, 144);
  assert.equal(counts.excludedThirdPartyCircuit, 27);
  assert.ok(counts.withBridgedClimbs >= 15);
  assert.ok(counts.quarantinedGpxCount >= 11);

  const json = JSON.parse(rawText) as { events: Array<{ id: string; url: string; circuit: string }> };
  assert.equal(json.events.length, 144);
  const ids = new Set<string>();
  for (const ev of json.events) {
    assert.ok(ev.url.startsWith("https://"), `event ${ev.id} missing https url`);
    assert.ok(!ids.has(ev.id), `duplicate id ${ev.id}`);
    ids.add(ev.id);
    assert.notEqual(ev.circuit, "gfny");
  }
});

test("search supports synonyms, filters, non-empty URLs, and excludedNotice", () => {
  const dolomites = searchGranfondo({ query: "dolomites" });
  assert.ok(dolomites.totalMatches >= 1);
  assert.ok(dolomites.results.some((r) => r.id === "maratona-dles-dolomites"));
  assert.ok(dolomites.results.every((r) => r.url.startsWith("https://")));
  assert.match(dolomites.excludedNotice, /27/);

  const uci = searchGranfondo({ query: "", circuit: "uci-gfws", limit: 50 });
  assert.ok(uci.totalMatches >= 33);
  assert.ok(uci.results.every((r) => r.circuit === "uci-gfws"));

  const gfnySearch = searchGranfondo({ query: "gfny" });
  assert.equal(gfnySearch.totalMatches, 0);
});

test("fetch returns rich details + bridged climbs + itBadges and rejects unknown/excluded IDs", () => {
  const maratona = fetchGranfondo({ id: "maratona-dles-dolomites" });
  assert.ok(maratona);
  assert.ok(maratona.url.startsWith("https://"));
  assert.ok(maratona.metadata.climbs && maratona.metadata.climbs.length > 0);
  assert.ok(maratona.metadata.climbEditionNote);

  const treValli = fetchGranfondo({ id: "granfondo-tre-valli-varesine" });
  assert.ok(treValli);
  assert.equal(treValli.metadata.circuit, "uci-gfws");

  const fausto = fetchGranfondo({ id: "la-fausto-coppi" });
  assert.ok(fausto);
  assert.equal(fausto.metadata.circuit, "granfondo-series");

  assert.equal(fetchGranfondo({ id: "gfny-nyc" }), null);
  assert.equal(fetchGranfondo({ id: "non-existent-event-xyz" }), null);
});
