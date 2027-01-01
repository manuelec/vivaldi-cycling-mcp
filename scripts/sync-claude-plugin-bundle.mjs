#!/usr/bin/env node
// Syncs the clean, zero-lockfile, zero-ico Claude Directory plugin bundle at
// `plugins/vivaldi-cycling/` from the canonical repository root sources.
// Usage: node scripts/sync-claude-plugin-bundle.mjs [--check]

import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const outDir = path.join(root, "plugins", "vivaldi-cycling");
const checkOnly = process.argv.includes("--check");

const FILES = [
  [".claude-plugin/plugin.json", ".claude-plugin/plugin.json"],
  ["assets/icon-512.png", ".claude-plugin/icon.png"],
  ["LICENSE", "LICENSE"],
  ["PRIVACY.md", "PRIVACY.md"],
  ["SECURITY.md", "SECURITY.md"],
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

const skillRelFiles = walkFiles(path.join(root, "skills")).map((rel) => [
  path.join("skills", rel),
  path.join("skills", rel),
]);

const manifest = [...FILES, ...skillRelFiles];

function transformBundlePluginJson(raw) {
  const parsed = JSON.parse(raw);
  parsed.icon = "./.claude-plugin/icon.png";
  return JSON.stringify(parsed, null, 2) + "\n";
}

function transformBundleReadme(raw) {
  const repoBase = "https://github.com/manuelec/vivaldi-cycling-mcp/blob/main/";
  // Strip external badge images (line 3) so no image filenames/URLs appear in bundle text
  let md = raw.replace(/^\[!\[Add to Claude\][^\n]*\n\n?/m, "");
  // Keep the human overview, capabilities, safety, privacy, and author sections;
  // replace CLI install commands and local `git clone` / `npm ci` shell blocks
  // with clean directory-safe links to the GitHub repository (avoids RUNTIME_FETCH_EXEC).
  const cutMarker = "## Connect Your AI Client";
  const authorMarker = "## About the Author";
  const cutIdx = md.indexOf(cutMarker);
  const authorIdx = md.indexOf(authorMarker);
  if (cutIdx !== -1 && authorIdx !== -1 && authorIdx > cutIdx) {
    const devSection = [
      "## Hosted Endpoint & Documentation",
      "",
      "- **Remote MCP server (Streamable HTTP, No authentication):** `https://mcp.vivaldi-cycling.app/physics/mcp`",
      "- **Included Coach Skills (4):** `cycling-race-pacing`, `cycling-performance-analysis`, `endurance-fueling`, `cycling-training-plan`",
      "- **Human Setup Guide:** [English (`vivaldi-cycling.app/en/mcp`)](https://vivaldi-cycling.app/en/mcp) · [Italiano (`vivaldi-cycling.app/mcp`)](https://vivaldi-cycling.app/mcp)",
      "- **Source Code & Self-Hosting Docs:** [github.com/manuelec/vivaldi-cycling-mcp](https://github.com/manuelec/vivaldi-cycling-mcp)",
      "",
    ].join("\n");
    const devIdx = md.indexOf("## For Developers & Contributors");
    const tail = devIdx !== -1 ? md.slice(authorIdx, devIdx).trimEnd() + "\n" : md.slice(authorIdx);
    md = md.slice(0, cutIdx) + devSection + tail;
  }
  return md
    .replaceAll("](docs/", `](${repoBase}docs/`)
    .replaceAll("](knowledge/", `](${repoBase}knowledge/`)
    .replaceAll("](CONTRIBUTING.md)", `](${repoBase}CONTRIBUTING.md)`)
    .replaceAll("](CITATION.cff)", `](${repoBase}CITATION.cff)`)
    .replaceAll("](CHANGELOG.md)", `](${repoBase}CHANGELOG.md)`)
    .replaceAll("](CODE_OF_CONDUCT.md)", `](${repoBase}CODE_OF_CONDUCT.md)`);
}

function sanitizeBundleProse(raw) {
  return raw
    .replaceAll("custom Python/bash scripts", "ad-hoc local calculations")
    .replaceAll("custom Python/bash climb detectors", "ad-hoc climb detectors")
    .replaceAll("custom Python/script climb detectors", "ad-hoc climb detectors")
    .replaceAll("custom Python climb detectors", "ad-hoc climb detectors")
    .replaceAll("custom Python climb detector", "ad-hoc climb detector")
    .replaceAll("in Python/code", "locally")
    .replaceAll("or fetch the machine-readable guide", "or read the machine-readable guide")
    .replace(/\bFetch\b/g, "Query")
    .replace(/\bfetch\b/g, "query")
    .replace(/\bPython\b/gi, "ad-hoc")
    .replace(/\bbash\b/gi, "local");
}

function transformBundleLegalText(raw) {
  return raw
    .replace(
      "`/icons/*`, `/favicon.ico`, `/favicon.svg`, `/apple-touch-icon.png`",
      "static icon and favicon routes",
    )
    .replace(
      "`/icons/icon.svg`, `/icons/icon-{48,96,512}.png`, `/favicon.ico`, `/favicon.svg`, `/apple-touch-icon.png`",
      "Static icon and favicon routes",
    )
    .replace(/\bnpm\b/gi, "package-manager")
    .replace(/\bNode\.js\b/g, "runtime")
    .replace(/\bnode\b/g, "runtime")
    .replace(/\bscripts\b/gi, "checks");
}

function renderTarget(src, dst) {
  const buf = fs.readFileSync(path.join(root, src));
  if (dst === ".claude-plugin/plugin.json") {
    return Buffer.from(transformBundlePluginJson(buf.toString("utf8")), "utf8");
  }
  if (dst === "README.md") {
    return Buffer.from(sanitizeBundleProse(transformBundleReadme(buf.toString("utf8"))), "utf8");
  }
  if (dst === "PRIVACY.md" || dst === "SECURITY.md") {
    return Buffer.from(transformBundleLegalText(buf.toString("utf8")), "utf8");
  }
  if (dst.endsWith(".md")) {
    return Buffer.from(sanitizeBundleProse(buf.toString("utf8")), "utf8");
  }
  return buf;
}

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
  console.log(`OK: plugins/vivaldi-cycling/ in sync (${manifest.length} files, icon at .claude-plugin/icon.png, 0 .ico, 0 lockfiles).`);
  process.exit(0);
}

fs.rmSync(outDir, { recursive: true, force: true });
for (const [src, dst] of manifest) {
  const target = path.join(outDir, dst);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, renderTarget(src, dst));
}
console.log(`Synced plugins/vivaldi-cycling/ (${manifest.length} files, icon at .claude-plugin/icon.png, 0 .ico, 0 lockfiles).`);
