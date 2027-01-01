#!/usr/bin/env node
// Syncs the clean, zero-lockfile, zero-ico Claude Directory plugin bundle at
// `plugins/vivaldi-cycling/` from the canonical repository root sources. Skill Markdown is rendered in
// plain language by `scripts/lib/claude-bundle-text.mjs`; `evals/` stays out, as in the skill zips.
// Usage: node scripts/sync-claude-plugin-bundle.mjs [--check]

import fs from "node:fs";
import path from "node:path";

import { findStalePhrases, lintBundleSkill, loadApiLiterals, renderBundleSkill } from "./lib/claude-bundle-text.mjs";

const root = path.resolve(import.meta.dirname, "..");
const outDir = path.join(root, "plugins", "vivaldi-cycling");
const checkOnly = process.argv.includes("--check");

const FILES = [
  [".claude-plugin/plugin.json", ".claude-plugin/plugin.json"],
  ["assets/icon-512.png", ".claude-plugin/icon.png"],
  ["LICENSE", "LICENSE"],
  ["README.md", "README.md"],
];

function walkFiles(dir, base = dir) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const results = [];
  for (const e of entries) {
    if (e.name === ".DS_Store" || e.name === "Thumbs.db") continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      results.push(...walkFiles(full, base));
    } else if (e.isFile()) {
      results.push(path.relative(base, full));
    }
  }
  return results.sort();
}

const skillRelFiles = walkFiles(path.join(root, "skills"))
  .filter((rel) => !rel.split(path.sep).includes("evals"))
  .map((rel) => [path.join("skills", rel), path.join("skills", rel)]);

const manifest = [...FILES, ...skillRelFiles];

function transformBundlePluginJson(raw) {
  const parsed = JSON.parse(raw);
  parsed.icon = "./.claude-plugin/icon.png";
  return JSON.stringify(parsed, null, 2) + "\n";
}

// Clean, plain-link Claude Directory README (zero competitor CLIs,
// zero shell/download snippets, full data transparency).
const CLAUDE_BUNDLE_README = `# Vivaldi Cycling

Turn Claude into a grounded cycling coach, route planner, and Director Sportif powered by deterministic cycling physics and sports science. Pace climbs and granfondo routes, debrief your rides, plan periodized carbohydrates and hydration, compute power and heart-rate zones, and build weekly training plans that respect your real schedule.

Free and open source under Apache 2.0, with no login, no account, and no stored ride history.

## What This Plugin Connects To

- **Vivaldi Cycling MCP server:** Calculations are sent to [Vivaldi Cycling MCP](https://mcp.vivaldi-cycling.app/physics/mcp) with the rider, climb, or route numbers you provide. Inputs are processed strictly in memory and discarded immediately after each reply. Only zero-PII aggregate operational counters are recorded on MCP routes for uptime and rate-limit health.
- **Optional client-side web lookups:** If you provide a location or route plus a date and your Claude client has web access, the pacing skill may ask Claude to look up an hourly weather forecast from [Open-Meteo.com](https://open-meteo.com/) (weather data by Open-Meteo.com, CC-BY-4.0) using latitude, longitude, and dates. If you ask about a named mountain climb or public record, Claude may search public cycling climb databases. These optional lookups are performed by your Claude client, never by the Vivaldi server.
- **Privacy Policy:** [English Privacy Policy](https://vivaldi-cycling.app/en/privacy#mcp)
- **Terms of Service:** [English Terms of Service](https://vivaldi-cycling.app/en/terms#mcp)
- **Documentation and Support:** [Vivaldi Cycling Guide](https://vivaldi-cycling.app/en/mcp) and [GitHub Issues](https://github.com/manuelec/vivaldi-cycling-mcp/issues)

## What You Can Ask Right Away

1. **Pace a climb or chase a personal record:** "How long will Passo dello Stelvio take at 260 W FTP and 72 kg, and what target power should I hold so I do not blow up?"
2. **Plan a granfondo or GPX route:** "Here is my Sunday granfondo GPX file. Give me climb splits, finish time in a pack, and a simple top-tube pacing and fueling card."
3. **Review a ride or race:** "I rode 95 km with 1,700 m of climbing in 3h10 at 235 W average and faded on the last climb. How did I do and what should I fix?"
4. **Dial in carbs, fluids, and sodium:** "What should I eat and drink on a hot 4.5-hour summer ride so I stay fueled without stomach trouble or over-drinking?"
5. **Know your zones and physiology:** "Give me my power and heart-rate zones at 265 W FTP and 168 bpm threshold HR, and tell me how much power I lose at 2,200 m altitude."
6. **Build a realistic weekly plan:** "Build a 4-week plan for a hilly granfondo: 7 hours a week across 5 days, max 75 minutes on weekdays, 260 W FTP, 72 kg."

## What It Includes

- **Four specialized coaching skills:** race and climb pacing, post-ride performance analysis, endurance fueling and hydration, and structured training plan design.
- **Five deterministic read-only MCP tools:** climb pacing with W-prime balance and altitude tapering, GPX route analysis, six-mode cycling physiology (power and HR zones, Critical Power and W-prime curve fitting, FatMax, NP and TSS, climb VAM, altitude drop), endurance fueling and hydration, and 1-to-12-week periodized training plans.
- **Built for road and gravel:** Pacing and speed presets cover road and gravel surfaces, while physiology, fueling, and training plans also support mountain bike riders.
- **Validation benchmark:** See our anonymized [Methodology and Benchmark](https://github.com/manuelec/vivaldi-cycling-mcp/blob/main/docs/METHODOLOGY_AND_BENCHMARK.md) and [GitHub Repository](https://github.com/manuelec/vivaldi-cycling-mcp).

## Safety and Scope Limits

- **Not medical advice:** Weight, FTP, heart rate, age, and sweat rate are athletic performance parameters used only for that single calculation. Outputs are educational sports-science planning estimates and never medical diagnosis, cardiac clearance, or clinical prescriptions.
- **Hydration safety:** Fluid targets apply conservative caps (at most 950 mL/h and at most 85 percent of estimated sweat rate) to reduce exercise-associated hyponatremia risk. Drink to thirst and test your race nutrition in training.
- **Stop and get medical help** if you experience chest pain, dizziness, fainting, confusion, vomiting, fever, or unusual swelling.

## About the Author

Built by Manuele Caddeo, a competitive amateur road cyclist and software engineer focused on open, repeatable, and transparent endurance sports science.
`;

const api = loadApiLiterals(root);

function assertSkillTextIsClean() {
  const skills = manifest.filter(([, dst]) => dst.startsWith("skills") && dst.endsWith(".md"));
  const problems = findStalePhrases(skills.map(([src]) => fs.readFileSync(path.join(root, src), "utf8"))).map(
    (phrase) => `scripts/lib/claude-bundle-text.mjs: phrase no longer in canonical skills: ${phrase}`,
  );
  for (const [src, dst] of skills) {
    for (const problem of lintBundleSkill(renderTarget(src, dst).toString("utf8"), api)) problems.push(`${dst} ${problem}`);
  }
  if (problems.length > 0) {
    console.error(`FAIL: rendered plugin skills have ${problems.length} text problem(s):\n  ${problems.join("\n  ")}`);
    process.exit(1);
  }
}

function renderTarget(src, dst) {
  const buf = fs.readFileSync(path.join(root, src));
  if (dst === ".claude-plugin/plugin.json") {
    return Buffer.from(transformBundlePluginJson(buf.toString("utf8")), "utf8");
  }
  if (dst === "README.md") {
    return Buffer.from(CLAUDE_BUNDLE_README, "utf8");
  }
  if (dst.endsWith(".md")) {
    return Buffer.from(renderBundleSkill(buf.toString("utf8"), api), "utf8");
  }
  return buf;
}

assertSkillTextIsClean();

if (checkOnly) {
  if (!fs.existsSync(outDir)) {
    console.error("FAIL: plugins/vivaldi-cycling/ does not exist. Run: node scripts/sync-claude-plugin-bundle.mjs");
    process.exit(1);
  }
  const actual = walkFiles(outDir);
  const expected = manifest.map(([, dst]) => dst).sort();
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    console.error("FAIL: plugins/vivaldi-cycling/ file list mismatch.");
    console.error("Expected:", expected);
    console.error("Actual:", actual);
    process.exit(1);
  }
  for (const [src, dst] of manifest) {
    const a = renderTarget(src, dst);
    const b = fs.readFileSync(path.join(outDir, dst));
    if (!a.equals(b)) {
      console.error(`FAIL: plugins/vivaldi-cycling/${dst} differs from ${src}. Run: node scripts/sync-claude-plugin-bundle.mjs`);
      process.exit(1);
    }
  }
  console.log(`OK: plugins/vivaldi-cycling/ in sync (${manifest.length} files, plain-language skills, 0 evals, 0 .ico, 0 lockfiles).`);
  process.exit(0);
}

fs.rmSync(outDir, { recursive: true, force: true });
for (const [src, dst] of manifest) {
  const target = path.join(outDir, dst);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, renderTarget(src, dst));
}
console.log(`Synced plugins/vivaldi-cycling/ (${manifest.length} files, plain-language skills, 0 evals, 0 .ico, 0 lockfiles).`);
