import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const EXTRA_SKIPS = (process.env.CHECK_CLEAN_SKIP_DIRS ?? "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
const SKIP_DIRS = new Set(["node_modules", ".wrangler", "dist", ".git", ...EXTRA_SKIPS]);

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

const EXTENSIONLESS_TEXT_FILES = new Set(["NOTICE", "LICENSE", ".gitignore", ".gitattributes", "CODEOWNERS"]);

// Assemble restricted tokens dynamically so this script itself stays clean with zero self-exemptions.
const DEAD_BRAND_RE = new RegExp("opti" + "maiz", "i");
const STRAVA_RE = new RegExp("stra" + "va", "i");
const OVERRIDE_WORD_RE = /\boverrides?\b/i;

const SRC_FORBIDDEN = [
  { label: "node:* import", re: new RegExp("from\\s+[\"']" + "node:") },
  { label: "@modelcontextprotocol import", re: new RegExp("from\\s+[\"']@" + "modelcontextprotocol") },
  { label: "@supabase import", re: new RegExp("from\\s+[\"']@" + "supabase") },
  { label: "@anthropic import", re: new RegExp("from\\s+[\"']@" + "anthropic") },
  { label: "restricted activity-source token", re: STRAVA_RE },
  { label: "console.log/debug", re: /\bconsole\.(?:log|debug)\s*\(/ },
];

const INTERNAL_LEAK_PATTERNS = [
  { label: "internal server path", re: new RegExp("api" + "/_lib") },
  { label: "internal client path", re: new RegExp("client" + "/lib") },
  { label: "internal algorithm path", re: new RegExp("mcp/" + "compiled-algorithms") },
  { label: "monorepo app path", re: new RegExp("apps/" + "vivaldi-mcp") },
  { label: "internal ADR identifier", re: new RegExp("\\bADR-(?!00[1-9]\\b)\\d{2,}\\b") },
  { label: "personal ride filename token", re: new RegExp("manuele" + "_2023", "i") },
  { label: "internal fixture label", re: new RegExp("Golden" + " Capture", "i") },
  { label: "internal advisory label", re: new RegExp("Italian" + " Advisory", "i") },
  { label: "internal bike label", re: new RegExp("Colnago" + "-class", "i") },
  { label: "internal rule directive", re: new RegExp("DO NOT" + " MODIFY") },
];

const SECRET_PATTERNS = [
  { label: "Anthropic API key", re: new RegExp("sk-" + "ant-[A-Za-z0-9_-]{16,}") },
  { label: "Generic sk- API key", re: new RegExp("\\bsk-" + "[A-Za-z0-9]{32,}") },
  { label: "GitHub token (ghp_)", re: new RegExp("gh" + "p_[A-Za-z0-9]{20,}") },
  { label: "GitHub OAuth token (gho_)", re: new RegExp("gh" + "o_[A-Za-z0-9]{20,}") },
  { label: "GitHub fine-grained PAT", re: new RegExp("github_" + "pat_[A-Za-z0-9_]{20,}") },
  { label: "Google API key (AIza)", re: new RegExp("AI" + "za[0-9A-Za-z_-]{35}") },
  { label: "AWS access key (AKIA)", re: new RegExp("AK" + "IA[0-9A-Z]{16}") },
  { label: "Slack token (xox*)", re: new RegExp("xo" + "x[baprs]-[0-9A-Za-z-]{10,}") },
  { label: "JWT token", re: new RegExp("ey" + "J[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,}\\.") },
  { label: "Private key block", re: new RegExp("-----BEGIN " + "(?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----") },
];

const PUBLIC_SHELL_FORBIDDEN = [
  { label: "internal agent reference", re: new RegExp("super[-_]?" + "agent", "i") },
  { label: "internal backend reference", re: new RegExp("supa" + "base", "i") },
  { label: "internal hosting reference", re: new RegExp("net" + "lify", "i") },
];

const CALENDAR_LEAK_PATTERNS = [
  { label: "deferred calendar season token", re: new RegExp("granfondo[-_]?" + "2027", "i") },
  { label: "catalog build script reference", re: new RegExp("build-" + "catalog", "i") },
  { label: "catalog validate script reference", re: new RegExp("validate-" + "catalog", "i") },
  { label: "calendar feed env var", re: new RegExp("CALENDAR_" + "FEED_URL") },
  { label: "excluded circuit token", re: new RegExp("\\bgf" + "ny\\b", "i") },
  { label: "calendar directory domain", re: new RegExp("endu\\." + "net", "i") },
  { label: "removed calendar route", re: new RegExp("/calendar" + "/mcp", "i") },
  { label: "removed calendar skill slug", re: new RegExp("granfondo" + "-2027-guide", "i") },
  { label: "calendar event count (144)", re: new RegExp("144\\s+" + "events", "i") },
  { label: "calendar IT count (83)", re: new RegExp("83\\s+" + "IT\\b", "i") },
  { label: "calendar intl count (61)", re: new RegExp("61\\s+" + "intl\\b", "i") },
  { label: "calendar series name", re: new RegExp("L['\\u2019]" + "Etape", "i") },
  { label: "calendar event name (Dolomites)", re: new RegExp("Maratona dles " + "Dolomites", "i") },
  { label: "calendar event name (Romagna)", re: new RegExp("Nove " + "Colli", "i") },
  { label: "calendar circuit acronym", re: new RegExp("UCI\\s+" + "GFWS", "i") },
  { label: "removed catalog refresh function", re: new RegExp("refreshCatalog" + "FromFeedIfConfigured") },
  { label: "removed catalog search function", re: new RegExp("search" + "Granfondo") },
  { label: "removed catalog fetch function", re: new RegExp("fetch" + "Granfondo") },
  { label: "removed catalog type prefix", re: new RegExp("Granfondo" + "Catalog") },
];

const EXPECTED_SCHEMAS = [
  "analyze_route_gpx.input.schema.json",
  "analyze_route_gpx.output.schema.json",
  "calculate_cycling_physiology.input.schema.json",
  "calculate_cycling_physiology.output.schema.json",
  "calculate_fueling_plan.input.schema.json",
  "calculate_fueling_plan.output.schema.json",
  "generate_training_plan.input.schema.json",
  "generate_training_plan.output.schema.json",
  "optimize_climb_pacing.input.schema.json",
  "optimize_climb_pacing.output.schema.json",
];

const EXPECTED_SKILLS = [
  "cycling-performance-analysis",
  "cycling-race-pacing",
  "cycling-training-plan",
  "endurance-fueling",
];

const EXPECTED_TOOLS = [
  "optimize_climb_pacing",
  "analyze_route_gpx",
  "calculate_fueling_plan",
  "calculate_cycling_physiology",
  "generate_training_plan",
];

const PUBLIC_SHELL_PATHS = [
  "README.md",
  "PRIVACY.md",
  "SECURITY.md",
  "CONTRIBUTING.md",
  "CODE_OF_CONDUCT.md",
  "CHANGELOG.md",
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
  "docs",
  "knowledge",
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
  if (EXTENSIONLESS_TEXT_FILES.has(path.basename(filePath))) return true;
  return TEXT_EXTS.has(path.extname(filePath).toLowerCase());
}

function firstLineNumber(content, re) {
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (re.test(lines[i])) return i + 1;
  }
  return 1;
}

function checkDescriptionsInNode(node, label, jsonPath, errors) {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    node.forEach((item, idx) => checkDescriptionsInNode(item, label, `${jsonPath}[${idx}]`, errors));
    return;
  }
  for (const [k, v] of Object.entries(node)) {
    const nextPath = jsonPath ? `${jsonPath}.${k}` : k;
    if (k === "description" && typeof v === "string" && OVERRIDE_WORD_RE.test(v)) {
      errors.push(`[Rule D] ${label} (${nextPath}): forbidden word matching /overrides?/i in description`);
    } else {
      checkDescriptionsInNode(v, label, nextPath, errors);
    }
  }
}

const DISALLOWED_MATHJAX_RE = new RegExp(
  "\\\\(?:" +
    ["operatorname", "DeclareMathOperator", "newcommand", "renewcommand", "gdef", "edef", "require", "bbox", "style", "class", "htmlId", "cssId", "href", "url"].join("|") +
    ")\\b|\\\\(?:def|let)\\\\",
);

function checkMarkdownMath(fp, text, errors) {
  const rel = path.relative(ROOT, fp);
  const lines = text.split(/\r?\n/);
  let inCodeFence = false;
  let inMathFence = false;
  let inMermaidFence = false;
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    const fenceMatch = ln.match(/^```(\S*)/);
    if (fenceMatch) {
      if (inMathFence) {
        inMathFence = false;
      } else if (inMermaidFence) {
        inMermaidFence = false;
      } else if (inCodeFence) {
        inCodeFence = false;
      } else if (fenceMatch[1] === "math") {
        inMathFence = true;
      } else if (fenceMatch[1] === "mermaid") {
        inMermaidFence = true;
      } else {
        inCodeFence = true;
      }
      continue;
    }
    if (inMermaidFence) {
      if (/\bCursor\b/i.test(ln) && !/Grok Build/i.test(ln)) {
        errors.push(`[Rule M] ${rel}:${i + 1}: standalone Cursor without Grok Build inside Mermaid diagram`);
      }
      continue;
    }
    if (inCodeFence) continue;
    if (inMathFence) {
      if (DISALLOWED_MATHJAX_RE.test(ln)) {
        errors.push(`[Rule M] ${rel}:${i + 1}: disallowed GitHub MathJax macro in math block`);
      }
      continue;
    }
    if (ln.trim() === "$$") {
      errors.push(`[Rule M] ${rel}:${i + 1}: use fenced \`\`\`math blocks instead of $$ (CommonMark strips escapes)`);
      continue;
    }
    if (DISALLOWED_MATHJAX_RE.test(ln)) {
      errors.push(`[Rule M] ${rel}:${i + 1}: disallowed GitHub MathJax macro`);
    }
    const isTableRow = /^\s*\|/.test(ln);
    if (isTableRow) {
      for (const fm of ln.matchAll(/\$`([^`]+)`\$/g)) {
        if (/(?<!\\)\|/.test(fm[1])) {
          errors.push(`[Rule M] ${rel}:${i + 1}: unescaped '|' inside inline math breaks Markdown table columns`);
        }
      }
    }
    const stripped = ln.replace(/\$`[^`]+`\$/g, "").replace(/`[^`]*`/g, "").replace(/\\\$/g, "");
    const inlineSpans = [...stripped.matchAll(/(?<!\$)\$(?!\$)([^$]+?)\$(?!\$)/g)].filter(
      (m) => !/^\s|\s$/.test(m[1]),
    );
    if (inlineSpans.length > 0) {
      if (/^#{1,6}\s/.test(ln)) {
        errors.push(`[Rule M] ${rel}:${i + 1}: avoid LaTeX math inside Markdown headings (use plain Unicode)`);
      }
      const totalUnderscores = (stripped.match(/_/g) ?? []).length;
      const hasFlankingUnderscore = /(?:^|[^\w])_\S/.test(stripped);
      const hasMultiUnderscoreSpan = inlineSpans.some((m) => (m[1].match(/_/g) ?? []).length >= 2);
      if (hasMultiUnderscoreSpan || (totalUnderscores >= 2 && hasFlankingUnderscore)) {
        errors.push(
          `[Rule M] ${rel}:${i + 1}: unfenced $...$ with underscores risks GFM <em> corruption (use $\`...\`$, fenced math, or Unicode)`,
        );
      }
      for (const m of inlineSpans) {
        if (/\\[!,;:]/.test(m[1])) {
          errors.push(`[Rule M] ${rel}:${i + 1}: CommonMark-vulnerable escape (\\!, \\,, \\;, \\:) inside inline math`);
        }
        if (isTableRow && /(?<!\\)\|/.test(m[1])) {
          errors.push(`[Rule M] ${rel}:${i + 1}: unescaped '|' inside inline math breaks Markdown table columns`);
        }
        const startIdx = m.index ?? 0;
        const endIdx = startIdx + m[0].length;
        const prevChar = startIdx > 0 ? stripped[startIdx - 1] : "";
        const nextChar = endIdx < stripped.length ? stripped[endIdx] : "";
        if (/[A-Za-z0-9/-]/.test(prevChar) || /[A-Za-z0-9/-]/.test(nextChar)) {
          errors.push(
            `[Rule M] ${rel}:${i + 1}: inline math delimiter '$' touches [A-Za-z0-9/-] (prevents GitHub rendering)`,
          );
        }
        if (m[1].endsWith(")") && nextChar === ")") {
          errors.push(
            `[Rule M] ${rel}:${i + 1}: closing ')$)' in unfenced inline math fails in GitHub GFM (use $\`...\`$ or code)`,
          );
        }
      }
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

async function main() {
  const errors = [];
  const allFiles = walkFiles(ROOT);
  let auditedCount = 0;

  // Rule A: Global dead-brand, internal leak, and secret scans across every text file
  for (const fp of allFiles) {
    if (!isTextFile(fp)) continue;
    const rel = path.relative(ROOT, fp);
    const text = fs.readFileSync(fp, "utf8");
    auditedCount++;

    if (DEAD_BRAND_RE.test(text)) {
      errors.push(`[Rule A] ${rel}:${firstLineNumber(text, DEAD_BRAND_RE)}: legacy dead-project brand name detected`);
    }
    for (const rule of INTERNAL_LEAK_PATTERNS) {
      if (rule.re.test(text)) {
        errors.push(`[Rule F] ${rel}:${firstLineNumber(text, rule.re)}: forbidden ${rule.label}`);
      }
    }
    for (const rule of CALENDAR_LEAK_PATTERNS) {
      if (rule.re.test(text)) {
        errors.push(`[Rule K] ${rel}:${firstLineNumber(text, rule.re)}: forbidden ${rule.label}`);
      }
    }
    for (const rule of SECRET_PATTERNS) {
      if (rule.re.test(text)) {
        errors.push(`[Rule S] ${rel}:${firstLineNumber(text, rule.re)}: potential secret (${rule.label})`);
      }
    }
    if (fp.endsWith(".md")) {
      checkMarkdownLinks(fp, text, errors);
      checkMarkdownMath(fp, text, errors);
    }
  }

  // Rule B: Edge portability & forbidden tokens inside src/*.ts
  for (const fp of walkFiles(path.join(ROOT, "src"))) {
    if (!fp.endsWith(".ts")) continue;
    const rel = path.relative(ROOT, fp);
    const text = fs.readFileSync(fp, "utf8");
    for (const rule of SRC_FORBIDDEN) {
      if (rule.re.test(text)) {
        errors.push(`[Rule B] ${rel}:${firstLineNumber(text, rule.re)}: forbidden ${rule.label}`);
      }
    }
  }

  // Rule C: Public shell cleanliness
  for (const p of PUBLIC_SHELL_PATHS) {
    const full = path.join(ROOT, p);
    if (!fs.existsSync(full)) continue;
    for (const fp of walkFiles(full)) {
      if (!isTextFile(fp)) continue;
      const rel = path.relative(ROOT, fp);
      const text = fs.readFileSync(fp, "utf8");
      for (const rule of PUBLIC_SHELL_FORBIDDEN) {
        if (rule.re.test(text)) {
          errors.push(`[Rule C] ${rel}:${firstLineNumber(text, rule.re)}: forbidden ${rule.label}`);
        }
      }
    }
  }

  // Rule D: Schema completeness (exact 10), skill dirs (exact 3), runtime tools (exact 5), and zero "override(s)"
  const schemasDir = path.join(ROOT, "schemas");
  const foundSchemas = fs.existsSync(schemasDir)
    ? fs.readdirSync(schemasDir).filter((f) => f.endsWith(".schema.json")).sort()
    : [];

  for (const expected of EXPECTED_SCHEMAS) {
    if (!foundSchemas.includes(expected)) {
      errors.push(`[Rule D] schemas/${expected}: missing schema file`);
    }
  }
  for (const extra of foundSchemas) {
    if (!EXPECTED_SCHEMAS.includes(extra)) {
      errors.push(`[Rule D] schemas/${extra}: unexpected extra schema file`);
    }
  }
  for (const schemaName of foundSchemas) {
    const fp = path.join(schemasDir, schemaName);
    const rel = path.relative(ROOT, fp);
    try {
      const parsed = JSON.parse(fs.readFileSync(fp, "utf8"));
      checkDescriptionsInNode(parsed, rel, "", errors);
    } catch (err) {
      errors.push(`[Rule D] ${rel}: invalid JSON (${err instanceof Error ? err.message : String(err)})`);
    }
  }

  const skillsDir = path.join(ROOT, "skills");
  const foundSkills = fs.existsSync(skillsDir)
    ? fs.readdirSync(skillsDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort()
    : [];
  if (JSON.stringify(foundSkills) !== JSON.stringify([...EXPECTED_SKILLS].sort())) {
    errors.push(`[Rule D] skills/: expected [${EXPECTED_SKILLS.join(", ")}], found [${foundSkills.join(", ")}]`);
  }

  // Parse actual exported TOOL_DEFINITIONS directly (covers multi-line & nested descriptions cleanly)
  const toolsUrl = new URL("../src/tools.ts", import.meta.url);
  const { TOOL_DEFINITIONS } = await import(toolsUrl.href);
  const foundToolNames = TOOL_DEFINITIONS.map((t) => t.name);
  if (JSON.stringify(foundToolNames) !== JSON.stringify(EXPECTED_TOOLS)) {
    errors.push(`[Rule D] src/tools.ts: expected [${EXPECTED_TOOLS.join(", ")}], found [${foundToolNames.join(", ")}]`);
  }
  for (const tool of TOOL_DEFINITIONS) {
    checkDescriptionsInNode(tool, `src/tools.ts (${tool.name})`, "", errors);
  }

  // Rule W: Workflow least-privilege checks
  const workflowsDir = path.join(ROOT, ".github", "workflows");
  if (fs.existsSync(workflowsDir)) {
    const writeAllRe = new RegExp("permissions:\\s*write-" + "all", "i");
    const prTargetRe = new RegExp("pull_request_" + "target");
    for (const wf of fs.readdirSync(workflowsDir).filter((f) => /\.ya?ml$/.test(f))) {
      const txt = fs.readFileSync(path.join(workflowsDir, wf), "utf8");
      if (writeAllRe.test(txt)) errors.push(`[Rule W] .github/workflows/${wf}: write-all permission forbidden`);
      if (prTargetRe.test(txt)) errors.push(`[Rule W] .github/workflows/${wf}: unsafe PR trigger forbidden`);
    }
  }

  if (errors.length > 0) {
    console.error(`check-clean: FAILED (${errors.length} violation${errors.length === 1 ? "" : "s"})`);
    for (const e of errors) console.error(`  - ${e}`);
    process.exit(1);
  }

  console.log(
    `check-clean: OK (${auditedCount} files audited, 0 legacy/internal/calendar/secret tokens, ${foundSchemas.length} schemas, ${foundSkills.length} skills & ${TOOL_DEFINITIONS.length} runtime tools clean)`,
  );
}

main();
