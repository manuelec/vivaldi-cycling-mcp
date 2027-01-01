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
  ["assets/icon-512.png", "assets/icon-512.png"],
  ["assets/icon.svg", "assets/icon.svg"],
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

function transformBundleReadme(raw) {
  const repoBase = "https://github.com/manuelec/vivaldi-cycling-mcp/blob/main/";
  return raw
    .replaceAll("](docs/", `](${repoBase}docs/`)
    .replaceAll("](knowledge/", `](${repoBase}knowledge/`)
    .replaceAll("](CONTRIBUTING.md)", `](${repoBase}CONTRIBUTING.md)`)
    .replaceAll("](CITATION.cff)", `](${repoBase}CITATION.cff)`)
    .replaceAll("](CHANGELOG.md)", `](${repoBase}CHANGELOG.md)`)
    .replaceAll("](CODE_OF_CONDUCT.md)", `](${repoBase}CODE_OF_CONDUCT.md)`);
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
    let a = fs.readFileSync(path.join(root, src));
    if (dst === "README.md") {
      a = Buffer.from(transformBundleReadme(a.toString("utf8")), "utf8");
    }
    const b = fs.readFileSync(path.join(outDir, dst));
    if (!a.equals(b)) {
      console.error(`FAIL: plugins/vivaldi-cycling/${dst} differs from ${src}. Run: node scripts/sync-claude-plugin-bundle.mjs`);
      process.exit(1);
    }
  }
  console.log(`OK: plugins/vivaldi-cycling/ in sync (${manifest.length} files, 0 .ico, 0 lockfiles).`);
  process.exit(0);
}

fs.rmSync(outDir, { recursive: true, force: true });
for (const [src, dst] of manifest) {
  const target = path.join(outDir, dst);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  if (dst === "README.md") {
    const md = transformBundleReadme(fs.readFileSync(path.join(root, src), "utf8"));
    fs.writeFileSync(target, md, "utf8");
  } else {
    fs.copyFileSync(path.join(root, src), target);
  }
}
console.log(`Synced plugins/vivaldi-cycling/ (${manifest.length} files, 0 .ico, 0 lockfiles).`);
