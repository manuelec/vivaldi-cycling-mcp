import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { validateOkfBundle, validateOkfFiles } from "../scripts/validate-okf.mjs";
import { executeToolCall, TOOL_DEFINITIONS } from "../src/tools.ts";
import { optimizeClimbPacing, solveVelocityFromPower, calculateAirDensity } from "../src/physics.ts";
import { calculateFuelingPlan } from "../src/fueling.ts";
import { MAX_GPX_BYTES, MAX_REQUEST_BYTES } from "../src/types.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(__dirname, "..");

const CALENDAR_LEAK_RE = new RegExp(
  [
    "granfondo[-_]?20" + "27",
    "build-" + "catalog",
    "validate-" + "catalog",
    "CALENDAR_" + "FEED_URL",
    "\\bgf" + "ny\\b",
    "endu\\." + "net",
    "/calendar" + "/mcp",
    "144\\s+" + "events",
    "83\\s+" + "IT\\b",
    "61\\s+" + "intl\\b",
    "L['\\u2019]" + "Etape",
    "Maratona dles " + "Dolomites",
    "Nove[-\\s]+" + "Colli",
    "\\bsport" + "ful\\b",
    "oetz" + "taler",
    "mallorca\\s+" + "312",
    "UCI\\s+" + "GFWS",
  ].join("|"),
  "i",
);

function readJson(relPath: string): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(path.join(APP_ROOT, relPath), "utf8")) as Record<string, unknown>;
}

function validateSchema(
  value: unknown,
  schema: Record<string, unknown>,
  loc = "$",
  errors: string[] = [],
): string[] {
  if (Array.isArray(schema.oneOf)) {
    const matches = (schema.oneOf as Array<Record<string, unknown>>).filter(
      (b) => validateSchema(value, b, loc, []).length === 0,
    ).length;
    if (matches !== 1) errors.push(`${loc}: expected 1 oneOf match, got ${matches}`);
    return errors;
  }
  if (Array.isArray(schema.anyOf)) {
    if (!(schema.anyOf as Array<Record<string, unknown>>).some((b) => validateSchema(value, b, loc, []).length === 0)) {
      errors.push(`${loc}: failed anyOf`);
    }
    return errors;
  }
  if ("const" in schema && value !== schema.const) errors.push(`${loc}: const mismatch`);
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) errors.push(`${loc}: enum mismatch`);
  if (schema.type !== undefined) {
    const allowed = Array.isArray(schema.type) ? (schema.type as string[]) : [schema.type as string];
    const actual =
      value === null
        ? "null"
        : Array.isArray(value)
          ? "array"
          : typeof value === "number"
            ? Number.isInteger(value)
              ? "integer"
              : "number"
            : typeof value;
    if (!(allowed.includes(actual) || (actual === "integer" && allowed.includes("number")))) {
      errors.push(`${loc}: type mismatch (${actual})`);
      return errors;
    }
  }
  if (Array.isArray(value) && schema.items && typeof schema.items === "object") {
    value.forEach((v, i) => validateSchema(v, schema.items as Record<string, unknown>, `${loc}[${i}]`, errors));
  } else if (value !== null && typeof value === "object") {
    const rec = value as Record<string, unknown>;
    for (const req of (schema.required ?? []) as string[]) {
      if (!Object.hasOwn(rec, req)) errors.push(`${loc}: missing '${req}'`);
    }
    const props = (schema.properties ?? {}) as Record<string, Record<string, unknown>>;
    for (const [k, v] of Object.entries(rec)) {
      if (Object.hasOwn(props, k)) validateSchema(v, props[k], `${loc}.${k}`, errors);
      else if (schema.additionalProperties === false) errors.push(`${loc}: extra '${k}'`);
    }
  }
  return errors;
}

function parseFrontmatterSimple(raw: string): Record<string, string> {
  const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  assert.ok(m, "Missing YAML frontmatter");
  const out: Record<string, string> = {};
  const lines = m[1].split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const km = line.match(/^([a-zA-Z0-9_-]+):\s*(.*)$/);
    if (!km) continue;
    const key = km[1];
    let val = km[2].trim();
    if (val === ">-" || val === ">" || val === "|" || val === "|-") {
      const parts: string[] = [];
      while (i + 1 < lines.length && /^\s+/.test(lines[i + 1])) {
        parts.push(lines[++i].trim());
      }
      val = parts.join(" ");
    } else if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

test("OKF v0.3 bundle validates cleanly with honest pre-review provenance (human-actors=0)", () => {
  const report = validateOkfBundle(path.join(APP_ROOT, "knowledge"));
  assert.equal(report.ok, true, `OKF errors: ${JSON.stringify(report.errors)}`);
  assert.equal(report.stats.files, 14);
  assert.equal(report.stats.humanActors.length, 0, "Automated bundle must not forge human-reviewed actor stamps");
  assert.equal(report.stats.concepts, 5);
  assert.equal(report.stats.computations, 5);
  const rootIndex = fs.readFileSync(path.join(APP_ROOT, "knowledge", "index.md"), "utf8");
  assert.match(rootIndex, /okf_version:\s*"0\.3"/);
});

test("OKF validator rejects invalid bundles (negative unit tests)", () => {
  const baseIndex = `---\nokf_version: "0.3"\ntitle: "Test"\ndescription: "Test bundle"\nlicense: "Apache-2.0"\n---\n# Test\n`;
  const baseConcept = `---\ntype: Concept\ntitle: "Item"\n---\n# Item\n`;

  const cases: Array<{ label: string; files: Record<string, string> }> = [
    {
      label: "missing okf_version",
      files: { "index.md": `---\ntitle: "Test"\n---\n# Test\n` },
    },
    {
      label: "verified timestamp older than generated",
      files: {
        "index.md": baseIndex,
        "item.md": `---\ntype: Concept\ntitle: "Stale"\ngenerated: { by: "bot/1", at: "2026-12-26T12:00:00Z" }\nverified:\n  - { by: "process:ci", at: "2026-12-25T12:00:00Z" }\n---\n# Stale\n`,
      },
    },
    {
      label: "uppercase actor prefix",
      files: {
        "index.md": baseIndex,
        "item.md": `---\ntype: Concept\ntitle: "Bad Actor"\nverified:\n  - { by: "Human:alice", at: "2026-12-26T12:00:00Z" }\n---\n# Bad\n`,
      },
    },
    {
      label: "broken relative link",
      files: {
        "index.md": baseIndex,
        "item.md": `---\ntype: Concept\ntitle: "Broken"\n---\nSee [missing](./does-not-exist.md).\n`,
      },
    },
    {
      label: "path escape link",
      files: {
        "index.md": baseIndex,
        "concepts/item.md": `---\ntype: Concept\ntitle: "Escape"\n---\nSee [escape](../../README.md).\n`,
      },
    },
    {
      label: "frontmatter inside log.md",
      files: {
        "index.md": baseIndex,
        "log.md": `---\ntitle: "Bad"\n---\n## 2026-12-26\nEntry.\n`,
      },
    },
    {
      label: "Attested Computation missing runtime",
      files: {
        "index.md": baseIndex,
        "computations/op.md": `---\ntype: Attested Computation\ntitle: "Op"\nparameters:\n  - { name: x, type: number }\n---\n# Op\n`,
      },
    },
    {
      label: "frontmatter inside subdir index.md",
      files: {
        "index.md": baseIndex,
        "concepts/index.md": `---\ntitle: "Subdir"\n---\n# Subdir\n`,
        "concepts/item.md": baseConcept,
      },
    },
    {
      label: "broken reference-style link",
      files: {
        "index.md": baseIndex,
        "log.md": `## 2026-12-26\nEntry.\n`,
        "concepts/item.md": `---\ntype: Concept\ntitle: "RefLink"\n---\nSee [missing][m].\n\n[m]: ./no-such-file.md\n`,
      },
    },
    {
      label: "broken superseded_by target",
      files: {
        "index.md": baseIndex,
        "log.md": `## 2026-12-26\nEntry.\n`,
        "concepts/item.md": `---\ntype: Concept\ntitle: "Sup"\nstatus: deprecated\nsuperseded_by: ./ghost.md\n---\nBody.\n`,
      },
    },
    {
      label: "bare string executor violates OKF v0.3 §10.2",
      files: {
        "index.md": baseIndex,
        "log.md": `## 2026-12-28\nEntry.\n`,
        "references/exec.mjs": `export default () => ({ ok: true });\n`,
        "computations/op.md": `---\ntype: Attested Computation\ntitle: "Op"\nruntime: mcp-vivaldi-cycling\nexecutor: ../references/exec.mjs\nparameters:\n  - { name: x, type: number }\n---\n# Computation\n\n\`\`\`json\n{"x":1}\n\`\`\`\n`,
      },
    },
    {
      label: "bare string attester violates OKF v0.3 §10.2",
      files: {
        "index.md": baseIndex,
        "log.md": `## 2026-12-28\nEntry.\n`,
        "references/attest.mjs": `export default () => ({ ok: true });\n`,
        "computations/op.md": `---\ntype: Attested Computation\ntitle: "Op"\nruntime: mcp-vivaldi-cycling\nattester: ../references/attest.mjs\nparameters:\n  - { name: x, type: number }\n---\n# Computation\n\n\`\`\`json\n{"x":1}\n\`\`\`\n`,
      },
    },
    {
      label: "Attested Computation missing # Computation fence violates OKF v0.3 §10.3",
      files: {
        "index.md": baseIndex,
        "log.md": `## 2026-12-28\nEntry.\n`,
        "computations/op.md": `---\ntype: Attested Computation\ntitle: "Op"\nruntime: mcp-vivaldi-cycling\nparameters:\n  - { name: x, type: number }\n---\nNo fenced computation block.\n`,
      },
    },
    {
      label: "card missing from subdirectory index.md violates Karpathy lint",
      files: {
        "index.md": baseIndex,
        "log.md": `## 2026-12-28\nEntry.\n`,
        "concepts/index.md": `# Concepts\n`,
        "concepts/item.md": baseConcept,
      },
    },
    {
      label: "near-orphan card with 0 peer inbound links violates Karpathy lint",
      files: {
        "index.md": baseIndex,
        "log.md": `## 2026-12-28\nEntry.\n`,
        "concepts/index.md": `# Concepts\n* [A](a.md)\n* [B](b.md)\n`,
        "concepts/a.md": `---\ntype: Concept\ntitle: "A"\n---\nSee [B](b.md).\n`,
        "concepts/b.md": `---\ntype: Concept\ntitle: "B"\n---\nNo link back to A.\n`,
      },
    },
  ];

  for (const tc of cases) {
    const res = validateOkfFiles(new Map(Object.entries(tc.files)));
    assert.equal(res.ok, false, `Expected OKF validator to reject '${tc.label}'`);
  }

  // Positive check: folded YAML block scalar (>-) parses cleanly
  const foldedRes = validateOkfFiles(
    new Map([
      ["index.md", `---\nokf_version: "0.3"\ntitle: "Test"\ndescription: >-\n  Multi-line folded\n  description.\nlicense: "Apache-2.0"\n---\n# Test\n`],
      ["log.md", `## 2026-12-26\nEntry.\n`],
      ["concepts/item.md", `---\ntype: Reference\ntitle: "Folded"\nstatus: draft\n---\nBody.\n`],
    ]),
  );
  assert.equal(foldedRes.ok, true, `Expected folded scalar bundle to pass: ${JSON.stringify(foldedRes.errors)}`);

  // Positive check: OKF v0.3 §5.2 bare verified mapping + §10.2 executor/attester objects + §10.3 # Computation + Karpathy cross-links
  const okf03Res = validateOkfFiles(
    new Map([
      ["index.md", baseIndex],
      ["log.md", `## 2026-12-28\nEntry.\n`],
      ["references/exec.mjs", `export default () => ({ ok: true });\n`],
      ["references/attest.mjs", `export default () => ({ ok: true });\n`],
      ["concepts/index.md", `# Concepts\n* [A](a.md)\n`],
      ["computations/index.md", `# Computations\n* [Op](op.md)\n`],
      [
        "concepts/a.md",
        `---\ntype: Reference\ntitle: "A"\nstatus: draft\ngenerated: { by: "bot/1", at: "2026-12-28T12:00:00Z" }\nverified: { by: "process:ci", at: "2026-12-28T12:00:00Z" }\n---\nInvoke [Op](../computations/op.md).\n`,
      ],
      [
        "computations/op.md",
        `---\ntype: Attested Computation\ntitle: "Op"\nruntime: mcp-vivaldi-cycling\nexecutor: { resource: ../references/exec.mjs, receipt: ["sha256"] }\nattester: { resource: ../references/attest.mjs }\nparameters:\n  - { name: x, type: number }\n---\n# Computation\n\n\`\`\`json\n{"x":1}\n\`\`\`\n\nSee [A](../concepts/a.md).\n`,
      ],
    ]),
  );
  assert.equal(okf03Res.ok, true, `Expected OKF v0.3 §10.2/§5.2 bundle to pass: ${JSON.stringify(okf03Res.errors)}`);
});

test("all 5 OKF # Computation JSON blocks execute cleanly and satisfy outputSchema", () => {
  const schemas = new Map(TOOL_DEFINITIONS.map((t) => [t.name, readJson(`schemas/${t.name}.output.schema.json`)]));
  const compDir = path.join(APP_ROOT, "knowledge", "computations");
  const compFiles = fs.readdirSync(compDir).filter((f) => f.endsWith(".md") && f !== "index.md").sort();
  assert.equal(compFiles.length, 5);

  const seenTools = new Set<string>();
  for (const file of compFiles) {
    const raw = fs.readFileSync(path.join(compDir, file), "utf8");
    const m = raw.match(/# Computation[\s\S]*?```json\r?\n([\s\S]*?)\r?\n```/);
    assert.ok(m, `Missing # Computation JSON block in ${file}`);
    const payload = JSON.parse(m[1]) as {
      method: string;
      params: { name: string; arguments: Record<string, unknown> };
    };
    assert.equal(payload.method, "tools/call");
    const toolName = payload.params.name;
    seenTools.add(toolName);
    const out = executeToolCall(toolName, payload.params.arguments);
    assert.equal(out.isError, false, `${file} (${toolName}) returned isError=true`);
    const schema = schemas.get(toolName);
    assert.ok(schema, `No output schema for ${toolName}`);
    assert.deepEqual(validateSchema(out.structuredContent, schema), [], `${file} output failed schema`);
  }
  assert.equal(seenTools.size, 5, "Each of the 5 MCP tools must have an executable computation card");

  // Bidirectional parameter parity across all schemas (including all oneOf branches)
  for (const file of compFiles) {
    const raw = fs.readFileSync(path.join(compDir, file), "utf8");
    const toolMatch = raw.match(/^x-vivaldi-mcp-tool:\s*(\S+)/m);
    assert.ok(toolMatch, `Missing x-vivaldi-mcp-tool in ${file}`);
    const toolName = toolMatch[1];
    const inSchema = readJson(`schemas/${toolName}.input.schema.json`);
    const schemaParams = new Set<string>();
    const collectProps = (node: Record<string, unknown>) => {
      if (node.properties && typeof node.properties === "object") {
        for (const k of Object.keys(node.properties as Record<string, unknown>)) schemaParams.add(k);
      }
      if (Array.isArray(node.oneOf)) {
        for (const branch of node.oneOf as Array<Record<string, unknown>>) collectProps(branch);
      }
    };
    collectProps(inSchema);

    const fmMatch = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    assert.ok(fmMatch, `Missing frontmatter in ${file}`);
    const paramsBlock = fmMatch[1].match(/^parameters:\r?\n((?:[ \t]+-.*\r?\n)+)/m);
    assert.ok(paramsBlock, `Missing parameters block in ${file}`);
    const cardParams = new Set<string>();
    for (const mLine of paramsBlock[1].matchAll(/name:\s*([a-zA-Z0-9_]+)/g)) {
      cardParams.add(mLine[1]);
    }
    const missingFromCard = [...schemaParams].filter((p) => !cardParams.has(p)).sort();
    const extraInCard = [...cardParams].filter((p) => !schemaParams.has(p)).sort();
    assert.deepEqual(missingFromCard, [], `${file} omits schema parameters: ${missingFromCard.join(", ")}`);
    assert.deepEqual(extraInCard, [], `${file} lists unknown parameters: ${extraInCard.join(", ")}`);
  }
});

test("all 4 AAIF Agent Skills (SKILL.md + references + eval_queries.json) are valid and calendar-free", () => {
  const expectedSkills = [
    "cycling-performance-analysis",
    "cycling-race-pacing",
    "cycling-training-plan",
    "endurance-fueling",
  ];
  const skillsRoot = path.join(APP_ROOT, "skills");
  const foundSkills = fs
    .readdirSync(skillsRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
  assert.deepEqual(foundSkills, expectedSkills);

  const allQueries = new Set<string>();

  for (const skill of expectedSkills) {
    const dir = path.join(skillsRoot, skill);
    const skillMd = fs.readFileSync(path.join(dir, "SKILL.md"), "utf8");
    const lineCount = skillMd.split(/\r?\n/).length;
    assert.ok(lineCount < 500, `skills/${skill}/SKILL.md has ${lineCount} lines (>=500)`);
    assert.equal(CALENDAR_LEAK_RE.test(skillMd), false, `Calendar leak in skills/${skill}/SKILL.md`);

    const fm = parseFrontmatterSimple(skillMd);
    assert.equal(fm.name, skill);
    assert.match(fm.name, /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    assert.ok(fm.name.length >= 1 && fm.name.length <= 64);
    assert.ok(fm.description.startsWith("Use this skill when"), `skills/${skill} description must be imperative`);
    assert.ok(
      fm.description.length <= 250,
      `skills/${skill} description (${fm.description.length} chars) exceeds 250-char context-budget ceiling`,
    );
    assert.equal(fm.license, "Apache-2.0");

    // References must exist and stay 1 level deep
    const refsDir = path.join(dir, "references");
    if (fs.existsSync(refsDir)) {
      const refEntries = fs.readdirSync(refsDir, { withFileTypes: true });
      for (const e of refEntries) {
        assert.equal(e.isDirectory(), false, `Nested dir forbidden under skills/${skill}/references/${e.name}`);
        const refText = fs.readFileSync(path.join(refsDir, e.name), "utf8");
        assert.equal(CALENDAR_LEAK_RE.test(refText), false, `Calendar leak in skills/${skill}/references/${e.name}`);
      }
    }
    const refLinkRe = /references\/([a-zA-Z0-9._-]+\.md)/g;
    let rm;
    while ((rm = refLinkRe.exec(skillMd)) !== null) {
      assert.ok(fs.existsSync(path.join(refsDir, rm[1])), `Missing referenced file references/${rm[1]} in ${skill}`);
    }

    // Eval queries (>=10 positive, >=10 negative, IT & EN, zero dupes, zero calendar leaks)
    const evals = JSON.parse(
      fs.readFileSync(path.join(dir, "evals", "eval_queries.json"), "utf8"),
    ) as Array<{ query: string; should_trigger: boolean }>;
    const positives = evals.filter((q) => q.should_trigger === true);
    const negatives = evals.filter((q) => q.should_trigger === false);
    assert.ok(positives.length >= 10, `${skill}: expected >=10 positive eval queries, got ${positives.length}`);
    assert.ok(negatives.length >= 10, `${skill}: expected >=10 negative eval queries, got ${negatives.length}`);

    const joined = evals.map((q) => q.query).join(" ");
    assert.equal(CALENDAR_LEAK_RE.test(joined), false, `Calendar leak in skills/${skill}/evals/eval_queries.json`);
    assert.ok(/\b(quanti|quanto|fammi|salita|ore|bici|allenamento|settimane|carboidrati)\b/i.test(joined), `${skill} evals missing IT queries`);
    assert.ok(/\b(how|what|build|climb|ride|plan|pace|hours|weeks)\b/i.test(joined), `${skill} evals missing EN queries`);

    for (const q of evals) {
      const norm = q.query.trim().toLowerCase();
      assert.equal(allQueries.has(norm), false, `Duplicate eval query across skills: ${q.query}`);
      allQueries.add(norm);
    }
  }
});

test("docs, README Stelvio example, ADR layout, root AGENTS.md absence, and Apache-2.0 license parity", () => {
  // Constants parity in ARCHITECTURE.md and SECURITY.md
  assert.equal(MAX_REQUEST_BYTES, 3_000_000);
  assert.equal(MAX_GPX_BYTES, 2_000_000);
  const arch = fs.readFileSync(path.join(APP_ROOT, "docs/ARCHITECTURE.md"), "utf8");
  const sec = fs.readFileSync(path.join(APP_ROOT, "SECURITY.md"), "utf8");
  assert.match(arch, /3\s*MB/);
  assert.match(arch, /2\s*MB/);
  assert.match(sec, /3\s*MB/);
  assert.match(sec, /2\s*MB/);

  // FORMULAS_AND_FRAMEWORKS.md Mermaid power-share chart within ±1 pp of live physics
  const formulas = fs.readFileSync(path.join(APP_ROOT, "docs/FORMULAS_AND_FRAMEWORKS.md"), "utf8");
  const gravMatch = formulas.match(/line "Gravity" \[([^\]]+)\]/);
  const aeroMatch = formulas.match(/line "Aero Drag" \[([^\]]+)\]/);
  const rollMatch = formulas.match(/line "Rolling" \[([^\]]+)\]/);
  assert.ok(gravMatch && aeroMatch && rollMatch, "Missing Mermaid power-share lines");
  const docGrav = gravMatch[1].split(",").map((s) => Number(s.trim()));
  const docAero = aeroMatch[1].split(",").map((s) => Number(s.trim()));
  const docRoll = rollMatch[1].split(",").map((s) => Number(s.trim()));
  const grades = [0, 2, 4, 6, 8, 10, 12, 14];
  const rho = calculateAirDensity(18, 0, { humidityPct: 50 });
  grades.forEach((g, i) => {
    const v = solveVelocityFromPower({
      cdaM2: 0.32,
      crr: 0.0035,
      windMs: 0,
      powerW: 250,
      gradePct: g,
      totalMassKg: 80,
      tempC: 18,
      altitudeM: 0,
      drivetrainEff: 1.0,
      humidityPct: 50,
    });
    const theta = Math.atan(g / 100);
    const pG = 80 * 9.81 * Math.sin(theta) * v;
    const pR = 80 * 9.81 * 0.0035 * Math.cos(theta) * v;
    const pA = 0.5 * rho * 0.32 * v * v * v;
    const tot = pG + pR + pA;
    assert.ok(Math.abs((pG / tot) * 100 - docGrav[i]) <= 1, `Gravity share drift at ${g}%`);
    assert.ok(Math.abs((pA / tot) * 100 - docAero[i]) <= 1, `Aero share drift at ${g}%`);
    assert.ok(Math.abs((pR / tot) * 100 - docRoll[i]) <= 1, `Rolling share drift at ${g}%`);
  });

  // SCIENCE_AND_REFERENCES.md §4.4 fueling table exact match
  const sci = fs.readFileSync(path.join(APP_ROOT, "docs/SCIENCE_AND_REFERENCES.md"), "utf8");
  const expectedScenarios = [
    { args: { durationMinutes: 180, weightKg: 72, tempC: 18, humidityPct: 50, intensityFactor: 0.75, choToleranceGPerH: 90, scenario: "gran_fondo" as const }, row: "`74` | `2:1` | `0.59` | `427` | `363` | `25/100` (low)" },
    { args: { durationMinutes: 180, weightKg: 72, tempC: 30, humidityPct: 75, intensityFactor: 0.80, choToleranceGPerH: 90, scenario: "gran_fondo" as const }, row: "`79` | `2:1` | `1.18` | `947` | `724` | `53/100` (moderate)" },
    { args: { durationMinutes: 360, weightKg: 72, tempC: 14, humidityPct: 55, intensityFactor: 0.70, choToleranceGPerH: 100, scenario: "gran_fondo" as const }, row: "`83` | `1:0.8` | `0.44` | `320` | `272` | `35/100` (moderate)" },
    { args: { durationMinutes: 360, weightKg: 72, tempC: 26, humidityPct: 60, intensityFactor: 0.78, choToleranceGPerH: 120, scenario: "gran_fondo" as const }, row: "`93` | `1:0.8` | `0.94` | `731` | `573` | `66/100` (high)" },
  ];
  for (const s of expectedScenarios) {
    const out = calculateFuelingPlan(s.args);
    const liveRow = `\`${out.choGPerH}\` | \`${out.glucoseFructoseRatio}\` | \`${out.sweatRateLPerH.toFixed(2)}\` | \`${out.fluidMlPerH}\` | \`${out.sodiumMgPerH}\` | \`${out.giDistressRisk.score}/100\` (${out.giDistressRisk.level})`;
    assert.equal(liveRow, s.row);
    assert.ok(sci.includes(s.row), `Missing §4.4 row in SCIENCE_AND_REFERENCES.md: ${s.row}`);
  }

  // README.md Stelvio worked example matches live optimizeClimbPacing()
  const readme = fs.readFileSync(path.join(APP_ROOT, "README.md"), "utf8");
  const stelvio = optimizeClimbPacing({
    athlete: { ftpWatts: 280, weightKg: 70 },
    climbs: [{ name: "Passo dello Stelvio (Prato)", lengthKm: 24.3, gainM: 1808, startElevationM: 950 }],
    intent: "race",
    environment: { tempC: 16, humidityPct: 55 },
    equipment: { bikeProfile: "race_road_drops", roadSurface: "standard_road_tarmac" },
  });
  assert.ok(readme.includes(`"totalTimeSec": ${stelvio.totalTimeSec}`));
  assert.ok(readme.includes(`"recommendedTargetW": ${stelvio.climbs[0].recommendedTargetW}`));
  assert.ok(readme.includes(`"effectiveCpW": ${stelvio.climbs[0].effectiveCpW}`));
  assert.ok(readme.includes(`"airDensityKgM3": ${stelvio.climbs[0].airDensityKgM3}`));
  assert.ok(readme.includes(`"totalMassKg": ${stelvio.athleteSummary.totalMassKg}`));
  assert.ok(readme.includes(`"rideContext": "solo_training"`));

  // Root AGENTS.md and legacy always-on rules/AGENTS.md absent; conditional rules/vivaldi-cycling.md present
  assert.equal(fs.existsSync(path.join(APP_ROOT, "AGENTS.md")), false, "Root AGENTS.md must stay absent");
  assert.equal(fs.existsSync(path.join(APP_ROOT, "rules/AGENTS.md")), false, "Legacy always-on rules/AGENTS.md must stay absent");
  assert.equal(fs.existsSync(path.join(APP_ROOT, "rules/vivaldi-cycling.md")), true);
  const rulesText = fs.readFileSync(path.join(APP_ROOT, "rules/vivaldi-cycling.md"), "utf8");
  assert.match(rulesText, /^---\r?\ntrigger:\s*model_decision\r?\ndescription:\s*"[^"]+"\r?\n---/);
  assert.match(rulesText, /Base Cyclist Mode/);
  assert.match(rulesText, /Advanced \/ Data-Driven Mode/);
  assert.match(rulesText, /Top-Tube Roadbook/);
  assert.match(rulesText, /solo_training/);
  assert.match(rulesText, /group_granfondo/);
  assert.match(rulesText, /competitive_race/);
  assert.match(rulesText, /cycling-performance-analysis/);
  assert.match(rulesText, /climbs\[\]\.efforts/);
  assert.match(rulesText, /climbs\[\]\.raceReserve/);
  assert.match(rulesText, /all 4 (?:climb effort )?tiers/i);
  assert.match(rulesText, /do not emit parallel calls across `intent` values/i);
  // P0-3 / P0-2 / P1 live-test UX & orchestration guardrails
  assert.match(rulesText, /70 kg.*250 W/);
  assert.match(rulesText, /<= ~900/);
  assert.match(rulesText, /mode: "zones"/);
  assert.match(rulesText, /never.*max_effort/i);
  assert.match(rulesText, /poco vento/i);
  assert.match(rulesText, /windMs: 0/);
  assert.match(rulesText, /CdA 0\.327 m²/);
  assert.match(rulesText, /choToleranceGPerH/);
  assert.match(rulesText, /> 2 h/);
  assert.match(rulesText, /open-meteo\.com/i);
  assert.match(rulesText, /ftpWatts = Math\.round\(cpWatts \* 0\.95\)/);
  assert.match(rulesText, /avgPowerWatts/);

  const pacingSkillText = fs.readFileSync(
    path.join(APP_ROOT, "skills/cycling-race-pacing/SKILL.md"),
    "utf8",
  );
  assert.match(pacingSkillText, /A single call already returns all 4 climb effort tiers/);
  assert.match(pacingSkillText, /climbs\[\]\.efforts\.\{comfort, tempo, race, max_effort\}/);
  assert.match(pacingSkillText, /climbs\[\]\.raceReserve/);
  assert.match(pacingSkillText, /never emit multiple or parallel calls across `intent` values/i);
  assert.match(pacingSkillText, /70 kg.*250 W/);
  assert.match(pacingSkillText, /<= ~900/);
  assert.match(pacingSkillText, /mode: "zones"/);
  assert.match(pacingSkillText, /NEVER emit a 4-tier race table or `max_effort`/);
  assert.match(pacingSkillText, /poco vento/i);
  assert.match(pacingSkillText, /windMs: 0/);
  assert.match(pacingSkillText, /Bad Base Mode:/);
  assert.match(pacingSkillText, /Good Base Mode:/);
  assert.match(pacingSkillText, /choToleranceGPerH/);
  assert.match(pacingSkillText, /> 2 h/);
  assert.match(pacingSkillText, /Open-Meteo/i);
  assert.match(pacingSkillText, /race_road_drops/);
  assert.match(pacingSkillText, /avgPowerWatts/);

  const fuelingSkillText = fs.readFileSync(
    path.join(APP_ROOT, "skills/endurance-fueling/SKILL.md"),
    "utf8",
  );
  assert.match(fuelingSkillText, /<= ~900/);
  assert.match(fuelingSkillText, /choToleranceGPerH/);
  assert.match(fuelingSkillText, /> 2 hours/);
  assert.match(fuelingSkillText, /avgPowerWatts/);

  assert.equal(fs.existsSync(path.join(APP_ROOT, "docs/ADR-001-okf-and-standards.md")), true);
  assert.equal(fs.existsSync(path.join(APP_ROOT, "docs/ADR-001-standards-and-ocf.md")), false);

  // Apache-2.0 parity across LICENSE, package.json, and plugin manifests that declare license
  const lic = fs.readFileSync(path.join(APP_ROOT, "LICENSE"), "utf8");
  assert.match(lic, /Apache License\s+Version 2\.0/);
  for (const rel of [
    "package.json",
    "plugin.json",
    ".antigravity-plugin/plugin.json",
    ".claude-plugin/plugin.json",
    ".codex-plugin/plugin.json",
    ".cursor-plugin/plugin.json",
  ]) {
    assert.equal(readJson(rel).license, "Apache-2.0", `${rel} must declare Apache-2.0`);
  }
});

function listZipEntries(buf: Buffer): string[] {
  // Parse ZIP End-of-Central-Directory (EOCD) and Central Directory entries directly in pure Node
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  assert.ok(eocdOffset >= 0, "Invalid ZIP archive: missing EOCD signature");
  const entryCount = buf.readUInt16LE(eocdOffset + 10);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);
  const names: string[] = [];
  let ptr = cdOffset;
  for (let i = 0; i < entryCount; i++) {
    assert.equal(buf.readUInt32LE(ptr), 0x02014b50, `Invalid central directory signature at entry ${i}`);
    const nameLen = buf.readUInt16LE(ptr + 28);
    const extraLen = buf.readUInt16LE(ptr + 30);
    const commentLen = buf.readUInt16LE(ptr + 32);
    names.push(buf.subarray(ptr + 46, ptr + 46 + nameLen).toString("utf8"));
    ptr += 46 + nameLen + extraLen + commentLen;
  }
  return names;
}

test("scripts/build-claude-skills-zip.mjs builds all 4 Claude.ai skill zips with SKILL.md + references/ and zero evals/", () => {
  execFileSync(process.execPath, [path.join(APP_ROOT, "scripts/build-claude-skills-zip.mjs")], {
    cwd: APP_ROOT,
    stdio: "pipe",
  });

  const expectedSkills = [
    "cycling-performance-analysis",
    "cycling-race-pacing",
    "cycling-training-plan",
    "endurance-fueling",
  ];
  const distDir = path.join(APP_ROOT, "dist", "claude-skills");
  for (const skill of expectedSkills) {
    const zipPath = path.join(distDir, `${skill}.zip`);
    assert.ok(fs.existsSync(zipPath), `Missing built zip archive: ${zipPath}`);
    const buf = fs.readFileSync(zipPath);
    assert.ok(buf.length > 500, `Zip archive unexpectedly small: ${zipPath} (${buf.length} B)`);
    const entries = listZipEntries(buf);
    assert.ok(entries.includes(`${skill}/SKILL.md`), `${skill}.zip missing ${skill}/SKILL.md: ${JSON.stringify(entries)}`);
    assert.ok(
      entries.some((e) => e.startsWith(`${skill}/references/`) && e.endsWith(".md")),
      `${skill}.zip missing ${skill}/references/*.md: ${JSON.stringify(entries)}`,
    );
    assert.equal(
      entries.some((e) => /(?:^|\/)evals(?:\/|$)/i.test(e)),
      false,
      `${skill}.zip must not bundle evals/: ${JSON.stringify(entries)}`,
    );
  }
});
