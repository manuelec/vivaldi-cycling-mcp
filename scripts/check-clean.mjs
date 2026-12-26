import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const SKIP_DIRS = new Set(["node_modules", ".wrangler", "dist", ".git", "owner-docs"]);
const TEXT_EXTS = new Set([
  ".ts",
  ".js",
  ".mjs",
  ".cjs",
  ".json",
  ".md",
  ".toml",
  ".txt",
  ".yml",
  ".yaml",
  ".svg",
  ".gpx",
  ".html",
  ".css",
]);

// Assemble restricted tokens dynamically so this script itself stays spotless.
const DEAD_BRAND_RE = new RegExp("opti" + "maiz", "i");
const STRAVA_RE = new RegExp("stra" + "va", "i");
const OVERRIDE_WORD_RE = /\boverrides?\b/i;

const SRC_FORBIDDEN = [
  { label: "node:* import", re: /from\s+["']node:/ },
  { label: "@modelcontextprotocol import", re: /from\s+["']@modelcontextprotocol/ },
  { label: "@supabase import", re: /from\s+["']@supabase/ },
  { label: "@anthropic import", re: /from\s+["']@anthropic/ },
  { label: "restricted activity-source token", re: STRAVA_RE },
  { label: "console.log/debug", re: /\bconsole\.(?:log|debug)\s*\(/ },
];

const PUBLIC_SHELL_FORBIDDEN = [
  { label: "internal super-agent reference", re: /super[-_]?agent/i },
  { label: "internal supabase reference", re: /supabase/i },
  { label: "internal netlify reference", re: /netlify/i },
];

const EXPECTED_SCHEMAS = [
  "analyze_route_gpx.input.schema.json",
  "analyze_route_gpx.output.schema.json",
  "calculate_cycling_physiology.input.schema.json",
  "calculate_cycling_physiology.output.schema.json",
  "calculate_fueling_plan.input.schema.json",
  "calculate_fueling_plan.output.schema.json",
  "fetch.input.schema.json",
  "fetch.output.schema.json",
  "generate_training_plan.input.schema.json",
  "generate_training_plan.output.schema.json",
  "optimize_climb_pacing.input.schema.json",
  "optimize_climb_pacing.output.schema.json",
  "search.input.schema.json",
  "search.output.schema.json",
];

const PUBLIC_SHELL_PATHS = [
  "README.md",
  "PRIVACY.md",
  "SECURITY.md",
  "CONTRIBUTING.md",
  "NOTICE",
  "package.json",
  "wrangler.toml",
  "server.json",
  "mcp.json",
  "mcp_config.json",
  "plugin.json",
  "gemini-extension.json",
  ".antigravity-plugin",
  ".claude-plugin",
  ".codex-plugin",
  ".cursor-plugin",
  ".github",
  "rules",
  "skills",
  "schemas",
  "docs/README.md",
  "docs/ARCHITECTURE.md",
  "docs/FORMULAS_AND_FRAMEWORKS.md",
  "docs/SCIENCE_AND_REFERENCES.md",
];

function walkFiles(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  const stat = fs.statSync(dir);
  if (stat.isFile()) return [dir];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(full));
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out;
}

function isTextFile(filePath) {
  const base = path.basename(filePath);
  if (base === "NOTICE" || base === "LICENSE" || base === ".gitignore" || base === "CODEOWNERS") {
    return true;
  }
  return TEXT_EXTS.has(path.extname(filePath).toLowerCase());
}

function firstLineNumber(content, re) {
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (re.test(lines[i])) return i + 1;
  }
  return 1;
}

function checkDescriptionsInJson(node, fileRel, jsonPath, errors) {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    node.forEach((item, idx) => checkDescriptionsInJson(item, fileRel, `${jsonPath}[${idx}]`, errors));
    return;
  }
  for (const [k, v] of Object.entries(node)) {
    const nextPath = jsonPath ? `${jsonPath}.${k}` : k;
    if (k === "description" && typeof v === "string" && OVERRIDE_WORD_RE.test(v)) {
      errors.push(`[Rule D] ${fileRel} (${nextPath}): forbidden word matching /overrides?/i in description`);
    } else {
      checkDescriptionsInJson(v, fileRel, nextPath, errors);
    }
  }
}

function checkMarkdownLinks(fp, text, errors) {
  const rel = path.relative(ROOT, fp);
  const lines = text.split(/\r?\n/);
  const linkRe = /\[[^\]]*\]\(([^)#]+)(?:#[^)]*)?\)/g;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/\.\.\/\.\.\/\.\.\//.test(line)) {
      errors.push(`[Rule E] ${rel}:${i + 1}: forbidden parent-monorepo link (../../../)`);
    }
    let m;
    while ((m = linkRe.exec(line)) !== null) {
      const target = m[1].trim();
      if (!target || /^(https?:|mailto:|data:|#)/i.test(target)) continue;
      if (target.startsWith("/")) continue;
      const resolved = path.resolve(path.dirname(fp), target);
      if (!fs.existsSync(resolved)) {
        errors.push(`[Rule E] ${rel}:${i + 1}: broken relative markdown link '${target}'`);
      }
    }
  }
}

const errors = [];
const allFiles = walkFiles(ROOT);
let auditedCount = 0;

// Rule A: Global dead-brand ban across every text file (excluding owner-docs/)
for (const fp of allFiles) {
  if (!isTextFile(fp)) continue;
  const rel = path.relative(ROOT, fp);
  const text = fs.readFileSync(fp, "utf8");
  auditedCount++;
  if (DEAD_BRAND_RE.test(text)) {
    const line = firstLineNumber(text, DEAD_BRAND_RE);
    errors.push(`[Rule A] ${rel}:${line}: legacy dead-project brand name detected`);
  }
  if (fp.endsWith(".md")) {
    checkMarkdownLinks(fp, text, errors);
  }
}

// Rule B: Edge portability & forbidden tokens inside src/*.ts
for (const fp of walkFiles(path.join(ROOT, "src"))) {
  if (!fp.endsWith(".ts")) continue;
  const rel = path.relative(ROOT, fp);
  const text = fs.readFileSync(fp, "utf8");
  for (const rule of SRC_FORBIDDEN) {
    if (rule.re.test(text)) {
      const line = firstLineNumber(text, rule.re);
      errors.push(`[Rule B] ${rel}:${line}: forbidden ${rule.label}`);
    }
  }
}

// Rule C: Open-shell public files cleanliness
for (const p of PUBLIC_SHELL_PATHS) {
  const full = path.join(ROOT, p);
  if (!fs.existsSync(full)) continue;
  for (const fp of walkFiles(full)) {
    if (!isTextFile(fp)) continue;
    const rel = path.relative(ROOT, fp);
    const text = fs.readFileSync(fp, "utf8");
    for (const rule of PUBLIC_SHELL_FORBIDDEN) {
      if (rule.re.test(text)) {
        const line = firstLineNumber(text, rule.re);
        errors.push(`[Rule C] ${rel}:${line}: forbidden ${rule.label}`);
      }
    }
  }
}

// Rule D: Schema completeness, valid JSON, and zero "override(s)" in descriptions
const schemasDir = path.join(ROOT, "schemas");
const foundSchemas = fs.existsSync(schemasDir)
  ? fs.readdirSync(schemasDir).filter((f) => f.endsWith(".schema.json")).sort()
  : [];

for (const expected of EXPECTED_SCHEMAS) {
  if (!foundSchemas.includes(expected)) {
    errors.push(`[Rule D] schemas/${expected}: missing schema file`);
  }
}
for (const schemaName of foundSchemas) {
  const fp = path.join(schemasDir, schemaName);
  const rel = path.relative(ROOT, fp);
  try {
    const parsed = JSON.parse(fs.readFileSync(fp, "utf8"));
    checkDescriptionsInJson(parsed, rel, "", errors);
  } catch (err) {
    errors.push(`[Rule D] ${rel}: invalid JSON (${err instanceof Error ? err.message : String(err)})`);
  }
}

// Also scan description strings inside src/tools.ts
const toolsPath = path.join(ROOT, "src", "tools.ts");
if (fs.existsSync(toolsPath)) {
  const toolsText = fs.readFileSync(toolsPath, "utf8");
  const lines = toolsText.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/\bdescription\s*:/.test(line)) {
      const snippet = `${line} ${lines[i + 1] ?? ""}`;
      if (OVERRIDE_WORD_RE.test(snippet)) {
        const m = snippet.match(/description\s*:\s*["'`]([^"'`]*)["'`]/);
        if (m && OVERRIDE_WORD_RE.test(m[1])) {
          errors.push(`[Rule D] src/tools.ts:${i + 1}: forbidden word matching /overrides?/i in description`);
        }
      }
    }
  }
}

if (errors.length > 0) {
  console.error(`check-clean: FAILED (${errors.length} violation${errors.length === 1 ? "" : "s"})`);
  for (const e of errors) console.error(`  - ${e}`);
  process.exit(1);
}

console.log(`check-clean: OK (${auditedCount} files audited, 0 legacy tokens, ${foundSchemas.length} schemas clean)`);
