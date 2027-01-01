import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  findStalePhrases,
  lintBundleSkill,
  loadApiLiterals,
  renderBundleSkill,
} from "../scripts/lib/claude-bundle-text.mjs";

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SKILLS_ROOT = path.join(APP_ROOT, "skills");
const BUNDLE_ROOT = path.join(APP_ROOT, "plugins", "vivaldi-cycling");
const api: Set<string> = loadApiLiterals(APP_ROOT);

const SKILL_FILES = (fs.readdirSync(SKILLS_ROOT, { recursive: true }) as string[])
  .filter((rel) => rel.endsWith(".md"))
  .sort();

const readCanonical = (rel: string) => fs.readFileSync(path.join(SKILLS_ROOT, rel), "utf8");
const readBundled = (rel: string) => fs.readFileSync(path.join(BUNDLE_ROOT, "skills", rel), "utf8");

// Names that are deliberately described in words: weather-service parameters, the host's own tool
// search, and internal helper names. None of them is a Vivaldi tool input or output.
const DESCRIBED_IN_WORDS = new Set([
  "tool_search",
  "temperature_2m",
  "relative_humidity_2m",
  "surface_pressure",
  "wind_speed_10m",
  "wind_direction_10m",
  "wind_speed_unit",
  "start_date",
  "end_date",
  "normalize_180",
  "travel_bearing",
  "resolvePhysics",
  "oneOf",
  "avgPower",
  "sweatRateMlPerH",
]);

// Small integers that only occur inside those weather parameters, `null`-style sums, or the
// "-2 / 0 / +2 min" ladder that the bundle spells out.
const REPHRASED_NUMBERS = new Set(["0", "1", "2", "10"]);

function countNumbers(text: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const n of text.match(/\d+(?:[.,]\d+)*/g) ?? []) counts.set(n, (counts.get(n) ?? 0) + 1);
  return counts;
}

function identifiers(text: string): Set<string> {
  return new Set(text.match(/\b(?:[a-z][a-z0-9]*(?:[A-Z][A-Za-z0-9]*)+|[a-z][a-z0-9]*(?:_[A-Za-z0-9]+)+)\b/g) ?? []);
}

test("CB-1: bundled skills keep every coaching number and tool identifier from the canonical skills", () => {
  assert.equal(SKILL_FILES.length, 8);
  for (const rel of SKILL_FILES) {
    const canonical = readCanonical(rel);
    const bundled = readBundled(rel);
    const before = countNumbers(canonical);
    const after = countNumbers(bundled);
    for (const n of new Set([...before.keys(), ...after.keys()])) {
      if (REPHRASED_NUMBERS.has(n)) continue;
      assert.equal(after.get(n) ?? 0, before.get(n) ?? 0, `${rel}: count of number ${n} changed`);
    }
    const kept = identifiers(bundled);
    const lost = [...identifiers(canonical)].filter((id) => !kept.has(id) && !DESCRIBED_IN_WORDS.has(id));
    assert.deepEqual(lost, [], `${rel}: lost tool identifiers`);
  }
});

test("CB-2: bundled skills keep guardrail emphasis, headings, and list structure", () => {
  const shape = (text: string) => ({
    headings: text.match(/^#+ .*$/gm)?.length,
    bullets: text.match(/^\s*(?:-|\d+\.) /gm)?.length,
    tableRows: text.match(/^\|.*\|$/gm)?.length,
    guardrails: text.match(/\b(?:NEVER|ALWAYS|MANDATORY|DO NOT|ONLY|SAME)\b/g)?.length,
    never: text.match(/\bnever\b/gi)?.length,
    safety: text.match(/chest pain|dizziness|fainting|hyponatremia|over-drinking|not medical/gi)?.length,
  });
  for (const rel of SKILL_FILES) assert.deepEqual(shape(readBundled(rel)), shape(readCanonical(rel)), rel);
});

test("CB-3: bundled skills are lint-clean, no rewrite is stale, and evals stay out of the bundle", () => {
  assert.deepEqual(findStalePhrases(SKILL_FILES.map(readCanonical)), []);
  for (const rel of SKILL_FILES) assert.deepEqual(lintBundleSkill(readBundled(rel), api), [], rel);
  const bundled = fs.readdirSync(BUNDLE_ROOT, { recursive: true }) as string[];
  assert.deepEqual(bundled.filter((f) => f.includes("evals")), []);
});

test("CB-4: reference links in bundled skills resolve", () => {
  for (const rel of SKILL_FILES) {
    for (const [, target] of readBundled(rel).matchAll(/\]\(([^)]+)\)/g)) {
      assert.ok(fs.existsSync(path.join(BUNDLE_ROOT, "skills", path.dirname(rel), target)), `${rel}: ${target}`);
    }
  }
});

test("CB-5: arrows, adjacent code spans, decimals, and banned-jargon lists render correctly", () => {
  const render = (line: string) => renderBundleSkill(line, api);
  assert.equal(render("(`lb -> kg`, `°F -> °C`)"), "(lb to kg, °F to °C)");
  assert.equal(render("needs `>= 2` of `>= 120 s`"), "needs at least 2 of at least 120 s");
  assert.equal(render("pack `0.95` and `1.00`"), "pack 0.95 and 1.00");
  assert.equal(render("flag `r2Power < 0.90` / `wPrimeJ < 5,000 J`"), "flag `r2Power` below 0.90 / `wPrimeJ` below 5,000 J");
  assert.equal(render("Never print `CP`, `IF`. Ride at `~75–80% CP`."), "Never print CP, IF. Ride at about 75–80% Critical Power.");
  assert.equal(render('use `mode: "zones"`'), 'use `mode: "zones"`');
  assert.equal(render("for rides **`> 2 hours` or racing**"), "for rides **over 2 hours or racing**");
  assert.equal(render("`acclimatized: false` vs `true`"), "`acclimatized: false` vs `acclimatized: true`");
  assert.throws(() => render("broken `span"), /Unbalanced code span/);
});

test("CB-6: lint rejects the artifacts that shipped in earlier bundles", () => {
  for (const bad of [
    "(lb -above kg, mi -above km)",
    "(lb - above kg)",
    "missing <eleabove, entities",
    "never a ad-hoc climb detector",
    "parsing a FIT or TCX locally locally",
    "retains a at least 2,000 J",
    "grade at at most 3.0%",
    "**`load_tssabove 50,000 samples",
    "the `70 kg` rider",
    "escape it as &amp; first",
  ]) {
    assert.notDeepEqual(lintBundleSkill(bad, api), [], bad);
  }
});
