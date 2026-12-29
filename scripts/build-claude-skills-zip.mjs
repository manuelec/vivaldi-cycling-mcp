import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { deflateRawSync } from "node:zlib";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const SKILLS_DIR = path.join(ROOT, "skills");
const OUT_DIR = path.join(ROOT, "dist", "claude-skills");

// Deterministic DOS timestamp: 2026-12-29 00:00:00
const DOS_TIME = 0;
const DOS_DATE = ((2026 - 1980) << 9) | (12 << 5) | 29;

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function buildZipBuffer(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf8");
    const isDir = entry.isDir === true;
    const raw = isDir ? Buffer.alloc(0) : entry.data;
    const checksum = isDir ? 0 : crc32(raw);

    let method = 0;
    let payload = raw;
    if (!isDir && raw.length > 0) {
      const compressed = deflateRawSync(raw, { level: 9 });
      if (compressed.length < raw.length) {
        method = 8;
        payload = compressed;
      }
    }

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0); // Local file header signature
    localHeader.writeUInt16LE(20, 4); // Version needed to extract (2.0)
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(DOS_TIME, 10);
    localHeader.writeUInt16LE(DOS_DATE, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(raw.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28); // Extra field length

    localParts.push(localHeader, nameBuf, payload);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0); // Central directory signature
    centralHeader.writeUInt16LE((3 << 8) | 20, 4); // Version made by: Unix + 2.0
    centralHeader.writeUInt16LE(20, 6); // Version needed
    centralHeader.writeUInt16LE(0x0800, 8); // UTF-8 filename flag
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(DOS_TIME, 12);
    centralHeader.writeUInt16LE(DOS_DATE, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(raw.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30); // Extra length
    centralHeader.writeUInt16LE(0, 32); // File comment length
    centralHeader.writeUInt16LE(0, 34); // Disk number start
    centralHeader.writeUInt16LE(0, 36); // Internal file attributes
    const extAttr = isDir ? ((0o040755 << 16) | 0x10) >>> 0 : (0o100644 << 16) >>> 0;
    centralHeader.writeUInt32LE(extAttr, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + payload.length;
  }

  const centralSize = centralParts.reduce((sum, b) => sum + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); // End of central directory signature
  eocd.writeUInt16LE(0, 4); // Disk number
  eocd.writeUInt16LE(0, 6); // Start disk
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20); // Comment length

  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

function parseFrontmatter(raw) {
  const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) throw new Error("Missing YAML frontmatter in SKILL.md");
  const out = {};
  const lines = m[1].split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const km = lines[i].match(/^([a-zA-Z0-9_-]+):\s*(.*)$/);
    if (!km) continue;
    const key = km[1];
    let val = km[2].trim();
    if (val === ">-" || val === ">" || val === "|" || val === "|-") {
      const parts = [];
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

function collectRuntimeEntries(skillName, skillDir) {
  const entries = [{ name: `${skillName}/`, isDir: true }];
  const skillMdPath = path.join(skillDir, "SKILL.md");
  if (!fs.existsSync(skillMdPath)) {
    throw new Error(`Missing SKILL.md in skills/${skillName}`);
  }
  const skillMdRaw = fs.readFileSync(skillMdPath, "utf8");
  const fm = parseFrontmatter(skillMdRaw);
  if (fm.name !== skillName) {
    throw new Error(`skills/${skillName}/SKILL.md frontmatter name '${fm.name}' does not match directory`);
  }
  if (!fm.description || !fm.description.startsWith("Use this skill when") || fm.description.length > 250) {
    throw new Error(`skills/${skillName}/SKILL.md description invalid or > 250 chars`);
  }
  entries.push({ name: `${skillName}/SKILL.md`, isDir: false, data: Buffer.from(skillMdRaw, "utf8") });

  const allowedSubdirs = ["references", "scripts", "assets"];
  for (const sub of allowedSubdirs) {
    const subDir = path.join(skillDir, sub);
    if (!fs.existsSync(subDir) || !fs.statSync(subDir).isDirectory()) continue;
    const files = fs
      .readdirSync(subDir, { withFileTypes: true })
      .filter((d) => d.isFile() && !d.name.startsWith("."))
      .map((d) => d.name)
      .sort();
    if (files.length === 0) continue;
    entries.push({ name: `${skillName}/${sub}/`, isDir: true });
    for (const file of files) {
      entries.push({
        name: `${skillName}/${sub}/${file}`,
        isDir: false,
        data: fs.readFileSync(path.join(subDir, file)),
      });
    }
  }
  return entries;
}

function main() {
  if (!fs.existsSync(SKILLS_DIR)) {
    throw new Error(`Skills directory not found: ${SKILLS_DIR}`);
  }
  fs.mkdirSync(OUT_DIR, { recursive: true });
  for (const existing of fs.readdirSync(OUT_DIR)) {
    if (existing.endsWith(".zip")) {
      fs.unlinkSync(path.join(OUT_DIR, existing));
    }
  }

  const skills = fs
    .readdirSync(SKILLS_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith("."))
    .map((d) => d.name)
    .sort();

  const built = [];
  for (const skillName of skills) {
    const entries = collectRuntimeEntries(skillName, path.join(SKILLS_DIR, skillName));
    const zipBuf = buildZipBuffer(entries);
    const outPath = path.join(OUT_DIR, `${skillName}.zip`);
    fs.writeFileSync(outPath, zipBuf);
    const fileCount = entries.filter((e) => !e.isDir).length;
    built.push({ skillName, outRel: path.relative(ROOT, outPath), fileCount, bytes: zipBuf.length });
  }

  console.log(`build-claude-skills-zip: OK (${built.length} Claude.ai skill archives in dist/claude-skills/ — gitignored)`);
  for (const b of built) {
    console.log(`  - ${b.outRel} (${b.fileCount} files, ${b.bytes} bytes)`);
  }
}

main();
