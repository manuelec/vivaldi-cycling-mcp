import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_BUNDLE_ROOT = path.resolve(__dirname, "../knowledge");

const VALID_ACTOR_PREFIX_RE = /^(human|team|process):[a-z0-9][a-z0-9._:/-]*$/;
const VALID_STATUS_VALUES = new Set(["draft", "stable", "deprecated"]);
const ISO_DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_DATETIME_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/;

function isValidCalendarDate(year, month, day) {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

function parseIsoTimestamp(raw, allowDateOnly = false) {
  if (typeof raw !== "string") return null;
  const s = raw.trim();
  if (allowDateOnly) {
    const dm = ISO_DATE_ONLY_RE.exec(s);
    if (dm) {
      const y = Number(dm[1]);
      const mo = Number(dm[2]);
      const da = Number(dm[3]);
      return isValidCalendarDate(y, mo, da) ? Date.UTC(y, mo - 1, da) : null;
    }
  }
  const m = ISO_DATETIME_RE.exec(s);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const da = Number(m[3]);
  const hh = Number(m[4]);
  const mm = Number(m[5]);
  const ss = Number(m[6] ?? "0");
  if (!isValidCalendarDate(y, mo, da) || hh > 23 || mm > 59 || ss > 59) return null;
  const tz = m[7];
  if (tz !== "Z") {
    const [th, tm] = tz.slice(1).split(":").map(Number);
    if (th > 23 || tm > 59) return null;
  }
  const ms = Date.parse(s);
  return Number.isFinite(ms) ? ms : null;
}

function stripYamlComment(line) {
  let quote = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote === '"') {
      if (ch === "\\") {
        i++;
      } else if (ch === '"') {
        quote = null;
      }
      continue;
    }
    if (quote === "'") {
      if (ch === "'" && line[i + 1] === "'") {
        i++;
      } else if (ch === "'") {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === "#" && (i === 0 || /\s/.test(line[i - 1]))) {
      return line.slice(0, i).trimEnd();
    }
  }
  return line.trimEnd();
}

function splitTopLevel(input, delimiter) {
  const parts = [];
  let start = 0;
  let quote = null;
  let depthBrace = 0;
  let depthBracket = 0;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (quote === '"') {
      if (ch === "\\") i++;
      else if (ch === '"') quote = null;
      continue;
    }
    if (quote === "'") {
      if (ch === "'" && input[i + 1] === "'") i++;
      else if (ch === "'") quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === "{") {
      depthBrace++;
    } else if (ch === "}") {
      depthBrace--;
    } else if (ch === "[") {
      depthBracket++;
    } else if (ch === "]") {
      depthBracket--;
    } else if (ch === delimiter && depthBrace === 0 && depthBracket === 0) {
      parts.push(input.slice(start, i));
      start = i + 1;
    }
  }
  if (quote !== null || depthBrace !== 0 || depthBracket !== 0) {
    throw new Error(`Malformed YAML flow delimiter in: ${input}`);
  }
  parts.push(input.slice(start));
  return parts;
}

function findMappingColon(text) {
  let quote = null;
  let depthBrace = 0;
  let depthBracket = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote === '"') {
      if (ch === "\\") i++;
      else if (ch === '"') quote = null;
      continue;
    }
    if (quote === "'") {
      if (ch === "'" && text[i + 1] === "'") i++;
      else if (ch === "'") quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "{") depthBrace++;
    else if (ch === "}") depthBrace--;
    else if (ch === "[") depthBracket++;
    else if (ch === "]") depthBracket--;
    else if (ch === ":" && depthBrace === 0 && depthBracket === 0) {
      const next = text[i + 1];
      if (next === undefined || next === " " || next === "\t") return i;
    }
  }
  return -1;
}

function unquoteKey(rawKey) {
  const k = rawKey.trim();
  if (k.startsWith('"') && k.endsWith('"') && k.length >= 2) {
    return JSON.parse(k);
  }
  if (k.startsWith("'") && k.endsWith("'") && k.length >= 2) {
    return k.slice(1, -1).replace(/''/g, "'");
  }
  if (!k) throw new Error("Empty YAML key");
  return k;
}

function parseScalarOrFlow(raw, contextLabel) {
  const s = raw.trim();
  if (s === "") return "";
  if (s.startsWith('"')) {
    if (!s.endsWith('"') || s.length < 2) {
      throw new Error(`${contextLabel}: unterminated double-quoted string`);
    }
    return JSON.parse(s);
  }
  if (s.startsWith("'")) {
    if (!s.endsWith("'") || s.length < 2) {
      throw new Error(`${contextLabel}: unterminated single-quoted string`);
    }
    return s.slice(1, -1).replace(/''/g, "'");
  }
  if (s.startsWith("[")) {
    if (!s.endsWith("]")) throw new Error(`${contextLabel}: unterminated flow array`);
    const inner = s.slice(1, -1).trim();
    if (!inner) return [];
    return splitTopLevel(inner, ",")
      .map((part) => part.trim())
      .filter((part) => part.length > 0)
      .map((part) => parseScalarOrFlow(part, contextLabel));
  }
  if (s.startsWith("{")) {
    if (!s.endsWith("}")) throw new Error(`${contextLabel}: unterminated flow mapping`);
    const inner = s.slice(1, -1).trim();
    const obj = {};
    if (!inner) return obj;
    for (const part of splitTopLevel(inner, ",")) {
      const item = part.trim();
      if (!item) continue;
      const idx = findMappingColon(item);
      if (idx === -1) throw new Error(`${contextLabel}: expected key: value in flow mapping '${item}'`);
      const key = unquoteKey(item.slice(0, idx));
      if (Object.hasOwn(obj, key)) {
        throw new Error(`${contextLabel}: duplicate YAML key '${key}' in flow mapping`);
      }
      obj[key] = parseScalarOrFlow(item.slice(idx + 1), `${contextLabel}.${key}`);
    }
    return obj;
  }
  if (s === "true") return true;
  if (s === "false") return false;
  if (s === "null" || s === "~") return null;
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(s)) return Number(s);
  return s;
}

function parseYamlFrontmatter(yamlText, filePath) {
  const rawLines = yamlText.split(/\r?\n/);
  const lines = [];
  for (let i = 0; i < rawLines.length; i++) {
    const raw = rawLines[i];
    if (raw.includes("\t")) {
      throw new Error(`${filePath}: YAML frontmatter line ${i + 2} contains a tab character`);
    }
    const cleaned = stripYamlComment(raw);
    if (!cleaned.trim()) continue;
    const indent = cleaned.length - cleaned.trimStart().length;
    lines.push({ lineNo: i + 2, indent, text: cleaned.trimStart() });
  }

  let cursor = 0;

  function parseBlockScalar(indicator, minContentIndent) {
    const isFolded = indicator.startsWith(">");
    const stripChomp = indicator.endsWith("-");
    const parts = [];
    let scalarIndent = null;
    while (cursor < lines.length) {
      const next = lines[cursor];
      if (scalarIndent === null) {
        if (next.indent < minContentIndent) break;
        scalarIndent = next.indent;
      } else if (next.indent < scalarIndent) {
        break;
      }
      parts.push(next.text);
      cursor++;
    }
    const joined = isFolded ? parts.join(" ") : parts.join("\n");
    return stripChomp ? joined.trimEnd() : joined;
  }

  function parseBlock(minIndent) {
    if (cursor >= lines.length) return {};
    if (lines[cursor].text === "-" || lines[cursor].text.startsWith("- ")) {
      return parseSequence(lines[cursor].indent);
    }
    return parseMapping(lines[cursor].indent, minIndent);
  }

  function parseSequence(seqIndent) {
    const arr = [];
    while (cursor < lines.length) {
      const cur = lines[cursor];
      if (cur.indent < seqIndent) break;
      if (cur.indent > seqIndent) {
        throw new Error(`${filePath}: line ${cur.lineNo} unexpected indentation in YAML sequence`);
      }
      if (!(cur.text === "-" || cur.text.startsWith("- "))) break;

      const rest = cur.text === "-" ? "" : cur.text.slice(2).trimStart();
      cursor++;

      if (rest === "") {
        if (cursor < lines.length && lines[cursor].indent > seqIndent) {
          arr.push(parseBlock(seqIndent + 1));
        } else {
          arr.push(null);
        }
        continue;
      }

      if (rest.startsWith("{") || rest.startsWith("[") || rest.startsWith('"') || rest.startsWith("'")) {
        arr.push(parseScalarOrFlow(rest, `${filePath}:${cur.lineNo}`));
        continue;
      }

      const colonIdx = findMappingColon(rest);
      if (colonIdx !== -1) {
        const key = unquoteKey(rest.slice(0, colonIdx));
        const valText = rest.slice(colonIdx + 1).trim();
        const item = {};
        const itemKeyIndent = cur.indent + 2;
        if (valText === "") {
          if (cursor < lines.length && lines[cursor].indent > itemKeyIndent) {
            item[key] = parseBlock(itemKeyIndent + 1);
          } else {
            item[key] = null;
          }
        } else if (valText === ">" || valText === ">-" || valText === "|" || valText === "|-") {
          item[key] = parseBlockScalar(valText, itemKeyIndent + 1);
        } else {
          item[key] = parseScalarOrFlow(valText, `${filePath}:${cur.lineNo}.${key}`);
        }
        while (cursor < lines.length && lines[cursor].indent >= itemKeyIndent) {
          const next = lines[cursor];
          if (next.indent !== itemKeyIndent) {
            throw new Error(`${filePath}: line ${next.lineNo} inconsistent indentation in sequence mapping`);
          }
          if (next.text === "-" || next.text.startsWith("- ")) break;
          const nColon = findMappingColon(next.text);
          if (nColon === -1) {
            throw new Error(`${filePath}: line ${next.lineNo} expected key: value in YAML mapping`);
          }
          const nKey = unquoteKey(next.text.slice(0, nColon));
          if (Object.hasOwn(item, nKey)) {
            throw new Error(`${filePath}: duplicate YAML key '${nKey}' at line ${next.lineNo}`);
          }
          const nVal = next.text.slice(nColon + 1).trim();
          cursor++;
          if (nVal === "") {
            if (cursor < lines.length && lines[cursor].indent > itemKeyIndent) {
              item[nKey] = parseBlock(itemKeyIndent + 1);
            } else {
              item[nKey] = null;
            }
          } else if (nVal === ">" || nVal === ">-" || nVal === "|" || nVal === "|-") {
            item[nKey] = parseBlockScalar(nVal, itemKeyIndent + 1);
          } else {
            item[nKey] = parseScalarOrFlow(nVal, `${filePath}:${next.lineNo}.${nKey}`);
          }
        }
        arr.push(item);
        continue;
      }

      arr.push(parseScalarOrFlow(rest, `${filePath}:${cur.lineNo}`));
    }
    return arr;
  }

  function parseMapping(mapIndent, minIndent) {
    if (mapIndent < minIndent) return {};
    const obj = {};
    while (cursor < lines.length) {
      const cur = lines[cursor];
      if (cur.indent < mapIndent) break;
      if (cur.indent > mapIndent) {
        throw new Error(`${filePath}: line ${cur.lineNo} unexpected indentation in YAML mapping`);
      }
      if (cur.text === "-" || cur.text.startsWith("- ")) break;
      const colonIdx = findMappingColon(cur.text);
      if (colonIdx === -1) {
        throw new Error(`${filePath}: line ${cur.lineNo} expected 'key: value' in YAML frontmatter`);
      }
      const key = unquoteKey(cur.text.slice(0, colonIdx));
      if (Object.hasOwn(obj, key)) {
        throw new Error(`${filePath}: duplicate YAML key '${key}' at line ${cur.lineNo}`);
      }
      const valText = cur.text.slice(colonIdx + 1).trim();
      cursor++;
      if (valText === "") {
        if (cursor < lines.length && lines[cursor].indent > mapIndent) {
          obj[key] = parseBlock(mapIndent + 1);
        } else {
          obj[key] = null;
        }
      } else if (valText === ">" || valText === ">-" || valText === "|" || valText === "|-") {
        obj[key] = parseBlockScalar(valText, mapIndent + 1);
      } else {
        obj[key] = parseScalarOrFlow(valText, `${filePath}:${cur.lineNo}.${key}`);
      }
    }
    return obj;
  }

  const parsed = parseMapping(lines.length > 0 ? lines[0].indent : 0, 0);
  if (cursor < lines.length) {
    throw new Error(`${filePath}: unparsed trailing YAML at line ${lines[cursor].lineNo}`);
  }
  return parsed;
}

function splitFrontmatter(markdown) {
  const normalized = markdown.replace(/^\uFEFF/, "");
  const m = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(normalized);
  if (!m) {
    if (/^---[ \t]*(?:\r?\n|$)/.test(normalized)) {
      return { hasFrontmatter: true, unclosed: true, yaml: "", body: "" };
    }
    return { hasFrontmatter: false, unclosed: false, yaml: "", body: normalized };
  }
  return {
    hasFrontmatter: true,
    unclosed: false,
    yaml: m[1],
    body: normalized.slice(m[0].length),
  };
}

function stripCodeBlocksAndSpans(body) {
  const lines = body.split(/\r?\n/);
  const out = [];
  let fence = null;
  for (const line of lines) {
    const trimmed = line.trimStart();
    if (fence === null) {
      const open = /^(```+|~~~+)/.exec(trimmed);
      if (open) {
        fence = open[1][0].repeat(open[1].length);
        out.push("");
        continue;
      }
      out.push(line.replace(/`+[^`]*`+/g, ""));
    } else {
      const closeRe = new RegExp(`^${fence[0]}{${fence.length},}\\s*$`);
      if (closeRe.test(trimmed)) fence = null;
      out.push("");
    }
  }
  return out.join("\n");
}

function posixNormalize(p) {
  return path.posix.normalize(p).replace(/^\.\//, "");
}

function resolveBundleRelativePath(fromRelPosix, rawTarget) {
  const clean = rawTarget.split("#")[0].split("?")[0].trim();
  if (!clean) return { external: true, target: clean };
  if (/^(https?:|mailto:|data:|#)/i.test(clean)) return { external: true, target: clean };

  let resolvedPosix;
  if (clean.startsWith("/")) {
    resolvedPosix = path.posix.normalize(clean.slice(1));
  } else {
    const fromDir = path.posix.dirname(fromRelPosix);
    const joined = fromDir === "." ? clean : `${fromDir}/${clean}`;
    resolvedPosix = path.posix.normalize(joined);
  }
  const escapes = resolvedPosix === ".." || resolvedPosix.startsWith("../") || path.posix.isAbsolute(resolvedPosix);
  return { external: false, target: clean, resolvedPosix: posixNormalize(resolvedPosix), escapes };
}

function checkSourcesAndFootnotes(relPath, frontmatter, body, errors) {
  const sources = frontmatter.sources;
  const sourceIds = new Set();
  if (sources !== undefined) {
    if (!Array.isArray(sources)) {
      errors.push(`[OKF] ${relPath}: 'sources' must be an array`);
    } else {
      for (let i = 0; i < sources.length; i++) {
        const s = sources[i];
        if (!s || typeof s !== "object" || Array.isArray(s)) {
          errors.push(`[OKF] ${relPath}: sources[${i}] must be a mapping object`);
          continue;
        }
        for (const reqKey of ["id", "resource", "title"]) {
          if (typeof s[reqKey] !== "string" || !s[reqKey].trim()) {
            errors.push(`[OKF] ${relPath}: sources[${i}].${reqKey} must be a non-empty string`);
          }
        }
        if (typeof s.id === "string" && s.id.trim()) {
          const id = s.id.trim();
          if (sourceIds.has(id)) {
            errors.push(`[OKF] ${relPath}: duplicate source id '${id}'`);
          }
          sourceIds.add(id);
        }
      }
    }
  }

  const prose = stripCodeBlocksAndSpans(body);
  const definedFootnotes = new Set();
  const referencedFootnotes = new Set();

  for (const line of prose.split(/\r?\n/)) {
    const defMatch = /^\[\^([A-Za-z0-9._-]+)\]:/.exec(line);
    if (defMatch) {
      definedFootnotes.add(defMatch[1]);
      continue;
    }
    const refRe = /\[\^([A-Za-z0-9._-]+)\](?!:)/g;
    let rm;
    while ((rm = refRe.exec(line)) !== null) {
      referencedFootnotes.add(rm[1]);
    }
  }

  // Also capture inline footnote references on lines that aren't definitions
  for (const refId of referencedFootnotes) {
    if (!definedFootnotes.has(refId) && !sourceIds.has(refId)) {
      errors.push(`[OKF] ${relPath}: orphan footnote reference '[^${refId}]'`);
    } else if (!sourceIds.has(refId) && sourceIds.size > 0) {
      errors.push(`[OKF] ${relPath}: footnote '[^${refId}]' missing matching entry in frontmatter sources`);
    } else if (!definedFootnotes.has(refId)) {
      errors.push(`[OKF] ${relPath}: footnote reference '[^${refId}]' missing footnote definition`);
    }
  }
  for (const defId of definedFootnotes) {
    if (!referencedFootnotes.has(defId)) {
      errors.push(`[OKF] ${relPath}: unused footnote definition '[^${defId}]:'`);
    }
    if (sourceIds.size > 0 && !sourceIds.has(defId)) {
      errors.push(`[OKF] ${relPath}: footnote definition '[^${defId}]:' missing matching sources entry`);
    }
  }
  for (const srcId of sourceIds) {
    if (!referencedFootnotes.has(srcId)) {
      errors.push(`[OKF] ${relPath}: unused sources id '${srcId}' (not cited inline as [^${srcId}])`);
    }
  }
}

function checkLinks(relPath, body, knownPaths, errors) {
  const prose = stripCodeBlocksAndSpans(body);
  const inlineLinkRe = /!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
  const targets = [];
  let m;
  while ((m = inlineLinkRe.exec(prose)) !== null) {
    targets.push(m[1].trim());
  }
  const refDefs = new Map();
  const refDefRe = /^\[([^\]^][^\]]*)\]:\s*<?([^\s>]+)>?(?:\s+["'(].*["')])?\s*$/gm;
  let dm;
  while ((dm = refDefRe.exec(prose)) !== null) {
    refDefs.set(dm[1].trim().toLowerCase(), dm[2].trim());
  }
  const refUseRe = /!?\[([^\]]+)\]\[([^\]]*)\]/g;
  let rm;
  while ((rm = refUseRe.exec(prose)) !== null) {
    const refKey = (rm[2] || rm[1]).trim().toLowerCase();
    const def = refDefs.get(refKey);
    if (def) targets.push(def);
  }
  for (const [, defTarget] of refDefs) {
    targets.push(defTarget);
  }
  const resolvedInternal = new Set();
  for (const rawTarget of targets) {
    const res = resolveBundleRelativePath(relPath, rawTarget);
    if (res.external) continue;
    if (res.escapes) {
      errors.push(`[OKF-LINK] ${relPath}: relative link '${rawTarget}' escapes knowledge bundle root`);
      continue;
    }
    if (!knownPaths.has(res.resolvedPosix)) {
      errors.push(`[OKF-LINK] ${relPath}: broken relative link '${rawTarget}' (resolved to '${res.resolvedPosix}')`);
    } else {
      resolvedInternal.add(res.resolvedPosix);
    }
  }
  return resolvedInternal;
}

function hasComputationHeadingWithFence(body) {
  const lines = body.split(/\r?\n/);
  let inComputationSection = false;
  let openFence = null;
  for (const line of lines) {
    const trimmed = line.trimStart();
    if (openFence !== null) {
      const closeRe = new RegExp(`^${openFence[0]}{${openFence.length},}\\s*$`);
      if (closeRe.test(trimmed)) {
        return true;
      }
      continue;
    }
    const headingMatch = /^#{1,6}\s+(.+?)\s*$/.exec(trimmed);
    if (headingMatch) {
      if (inComputationSection) {
        inComputationSection = false;
      }
      if (/^Computation\b/i.test(headingMatch[1])) {
        inComputationSection = true;
      }
      continue;
    }
    if (inComputationSection) {
      const fenceMatch = /^(```+|~~~+)/.exec(trimmed);
      if (fenceMatch) {
        openFence = fenceMatch[1][0].repeat(fenceMatch[1].length);
      }
    }
  }
  return false;
}

function validateInBundleResourcePath(relPath, fieldLabel, rawPath, knownPaths, errors) {
  if (typeof rawPath !== "string" || !rawPath.trim()) {
    errors.push(`[OKF-PATH] ${relPath}: '${fieldLabel}' must be a non-empty path inside knowledge/`);
    return;
  }
  const resolved = resolveBundleRelativePath(relPath, rawPath);
  if (resolved.external && /^https?:/i.test(rawPath)) {
    errors.push(`[OKF-PATH] ${relPath}: '${fieldLabel}' points outside knowledge/ bundle (${rawPath})`);
  } else if (resolved.external || resolved.escapes || !knownPaths.has(resolved.resolvedPosix)) {
    errors.push(
      `[OKF-PATH] ${relPath}: '${fieldLabel}' must resolve inside knowledge/ bundle (got '${rawPath}')`,
    );
  }
}

function checkLogFile(relPath, content, errors) {
  const fm = splitFrontmatter(content);
  if (fm.hasFrontmatter) {
    errors.push(`[OKF-LOG] ${relPath}: log.md must NOT contain YAML frontmatter`);
  }
  const prose = stripCodeBlocksAndSpans(fm.body);
  const headingRe = /^##\s+(.+?)\s*$/;
  let prevDate = null;
  let headingCount = 0;
  for (const line of prose.split(/\r?\n/)) {
    const m = headingRe.exec(line);
    if (!m) continue;
    headingCount++;
    const heading = m[1];
    const dm = /^(\d{4}-\d{2}-\d{2})\b/.exec(heading);
    if (!dm) {
      errors.push(`[OKF-LOG] ${relPath}: heading '## ${heading}' must start with YYYY-MM-DD`);
      continue;
    }
    const ts = parseIsoTimestamp(dm[1], true);
    if (ts === null) {
      errors.push(`[OKF-LOG] ${relPath}: invalid calendar date '${dm[1]}' in log heading`);
      continue;
    }
    if (prevDate !== null && ts > prevDate.ts) {
      errors.push(`[OKF-LOG] ${relPath}: date '${dm[1]}' appears after older date '${prevDate.raw}' (must be newest-first)`);
    }
    prevDate = { raw: dm[1], ts };
  }
  if (headingCount === 0) {
    errors.push(`[OKF-LOG] ${relPath}: log.md must contain at least one '## YYYY-MM-DD' heading`);
  }
}

/**
 * Validate an in-memory Map of posix bundle-relative paths -> file contents.
 * Allows rigorous negative/adversarial testing without touching the filesystem.
 */
export function validateOkfFiles(filesMap) {
  const errors = [];
  const knownPaths = new Set();
  for (const rel of filesMap.keys()) {
    knownPaths.add(posixNormalize(rel));
  }

  let validatedConcepts = 0;
  let validatedComputations = 0;
  const humanActorsFound = [];
  const linksByFile = new Map();
  const cardPaths = [];

  if (!filesMap.has("index.md")) {
    errors.push("[OKF-INDEX] knowledge/index.md is required");
  } else {
    const rootFm = splitFrontmatter(filesMap.get("index.md"));
    if (!rootFm.hasFrontmatter || rootFm.unclosed) {
      errors.push("[OKF-INDEX] index.md: missing or unclosed YAML frontmatter");
    } else {
      try {
        const meta = parseYamlFrontmatter(rootFm.yaml, "index.md");
        if (String(meta.okf_version ?? "") !== "0.3") {
          errors.push(`[OKF-INDEX] index.md: okf_version must be "0.3", got ${JSON.stringify(meta.okf_version)}`);
        }
        for (const reqKey of ["title", "description", "license"]) {
          if (typeof meta[reqKey] !== "string" || !meta[reqKey].trim()) {
            errors.push(`[OKF-INDEX] index.md: required field '${reqKey}' must be a non-empty string`);
          }
        }
      } catch (err) {
        errors.push(`[OKF-INDEX] index.md: ${err instanceof Error ? err.message : String(err)}`);
      }
      linksByFile.set("index.md", checkLinks("index.md", rootFm.body, knownPaths, errors));
    }
  }

  if (filesMap.has("log.md")) {
    const logContent = filesMap.get("log.md");
    checkLogFile("log.md", logContent, errors);
    linksByFile.set("log.md", checkLinks("log.md", splitFrontmatter(logContent).body, knownPaths, errors));
  } else {
    errors.push("[OKF-LOG] log.md is required");
  }

  const sortedPaths = [...filesMap.keys()].map(posixNormalize).sort();
  for (const relPath of sortedPaths) {
    if (!relPath.endsWith(".md")) continue;
    if (relPath === "index.md" || relPath === "log.md") continue;

    const content = filesMap.get(relPath) ?? filesMap.get(`./${relPath}`);
    const baseName = path.posix.basename(relPath);
    const fm = splitFrontmatter(content);

    // Subdirectory index.md files must NOT carry frontmatter
    if (baseName === "index.md") {
      if (fm.hasFrontmatter) {
        errors.push(`[OKF-INDEX] ${relPath}: subdirectory index.md must NOT contain YAML frontmatter`);
      }
      linksByFile.set(relPath, checkLinks(relPath, fm.body, knownPaths, errors));
      continue;
    }

    cardPaths.push(relPath);

    if (!fm.hasFrontmatter) {
      errors.push(`[OKF] ${relPath}: concept/computation markdown file must include YAML frontmatter with 'type'`);
      continue;
    }
    if (fm.unclosed) {
      errors.push(`[OKF] ${relPath}: unclosed YAML frontmatter fence`);
      continue;
    }

    let meta;
    try {
      meta = parseYamlFrontmatter(fm.yaml, relPath);
    } catch (err) {
      errors.push(`[OKF] ${relPath}: ${err instanceof Error ? err.message : String(err)}`);
      continue;
    }

    if (typeof meta.type !== "string" || !meta.type.trim()) {
      errors.push(`[OKF] ${relPath}: required frontmatter field 'type' must be a non-empty string`);
      continue;
    }

    if (meta.status !== undefined && !VALID_STATUS_VALUES.has(meta.status)) {
      errors.push(`[OKF] ${relPath}: invalid status ${JSON.stringify(meta.status)} (expected draft|stable|deprecated)`);
    }

    if (meta.superseded_by !== undefined) {
      if (typeof meta.superseded_by !== "string" || !meta.superseded_by.trim()) {
        errors.push(`[OKF-PATH] ${relPath}: 'superseded_by' must be a non-empty path inside knowledge/`);
      } else {
        const supRes = resolveBundleRelativePath(relPath, meta.superseded_by);
        if (supRes.external || supRes.escapes || !knownPaths.has(supRes.resolvedPosix)) {
          errors.push(`[OKF-PATH] ${relPath}: 'superseded_by' target not found inside knowledge/ bundle ('${meta.superseded_by}')`);
        }
      }
    }

    let generatedTs = null;
    if (meta.generated !== undefined) {
      if (!meta.generated || typeof meta.generated !== "object" || Array.isArray(meta.generated)) {
        errors.push(`[OKF] ${relPath}: 'generated' must be an object with 'by' and 'at'`);
      } else {
        if (typeof meta.generated.by !== "string" || !meta.generated.by.trim()) {
          errors.push(`[OKF] ${relPath}: generated.by must be a non-empty string`);
        }
        generatedTs = parseIsoTimestamp(meta.generated.at, false);
        if (generatedTs === null) {
          errors.push(`[OKF] ${relPath}: generated.at must be a valid ISO 8601 UTC/offset timestamp`);
        }
      }
    }

    if (meta.stale_after !== undefined) {
      if (parseIsoTimestamp(meta.stale_after, true) === null) {
        errors.push(`[OKF] ${relPath}: stale_after must be a valid ISO 8601 date or timestamp`);
      }
    }

    if (meta.verified !== undefined) {
      // OKF v0.3 §5.2 & §11.2: accept either a list of { by, at } mappings OR a single bare { by, at } mapping.
      const verEntries = Array.isArray(meta.verified)
        ? meta.verified
        : meta.verified && typeof meta.verified === "object"
          ? [meta.verified]
          : null;
      if (!verEntries) {
        errors.push(`[OKF] ${relPath}: 'verified' must be an object or array of objects with 'by' and 'at'`);
      } else {
        for (let i = 0; i < verEntries.length; i++) {
          const entry = verEntries[i];
          if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
            errors.push(`[OKF] ${relPath}: verified[${i}] must be an object with 'by' and 'at'`);
            continue;
          }
          if (typeof entry.by !== "string" || !VALID_ACTOR_PREFIX_RE.test(entry.by)) {
            errors.push(
              `[OKF] ${relPath}: verified[${i}].by (${JSON.stringify(entry.by)}) must use lowercase prefix human:, team:, or process:`,
            );
          } else if (entry.by.startsWith("human:")) {
            humanActorsFound.push(`${relPath}:${entry.by}`);
          }
          const verTs = parseIsoTimestamp(entry.at, false);
          if (verTs === null) {
            errors.push(`[OKF] ${relPath}: verified[${i}].at must be a valid ISO 8601 UTC/offset timestamp`);
          } else if (generatedTs !== null && verTs < generatedTs) {
            errors.push(
              `[OKF] ${relPath}: stale verification verified[${i}].at (${entry.at}) precedes generated.at (${meta.generated.at})`,
            );
          }
        }
      }
    }

    if (meta.type === "Attested Computation") {
      validatedComputations++;
      if (typeof meta.runtime !== "string" || !meta.runtime.trim()) {
        errors.push(`[OKF] ${relPath}: Attested Computation requires non-empty 'runtime'`);
      }
      if (!Array.isArray(meta.parameters) || meta.parameters.length === 0) {
        errors.push(`[OKF] ${relPath}: Attested Computation requires non-empty 'parameters' array`);
      } else {
        const seenParams = new Set();
        for (let i = 0; i < meta.parameters.length; i++) {
          const p = meta.parameters[i];
          if (!p || typeof p !== "object" || Array.isArray(p)) {
            errors.push(`[OKF] ${relPath}: parameters[${i}] must be an object`);
            continue;
          }
          if (typeof p.name !== "string" || !p.name.trim()) {
            errors.push(`[OKF] ${relPath}: parameters[${i}].name must be a non-empty string`);
          } else if (seenParams.has(p.name)) {
            errors.push(`[OKF] ${relPath}: duplicate parameter name '${p.name}'`);
          } else {
            seenParams.add(p.name);
          }
          if (typeof p.type !== "string" || !p.type.trim()) {
            errors.push(`[OKF] ${relPath}: parameters[${i}].type must be a non-empty string`);
          }
        }
      }
      // OKF v0.3 §10.2: executor { resource, receipt? } and attester { resource } must be mappings, not bare strings.
      if (meta.executor !== undefined) {
        if (!meta.executor || typeof meta.executor !== "object" || Array.isArray(meta.executor)) {
          errors.push(`[OKF] ${relPath}: 'executor' must be a mapping object { resource, receipt? } per OKF v0.3 §10.2`);
        } else {
          validateInBundleResourcePath(relPath, "executor.resource", meta.executor.resource, knownPaths, errors);
          if (meta.executor.receipt !== undefined) {
            if (
              !Array.isArray(meta.executor.receipt) ||
              meta.executor.receipt.length === 0 ||
              meta.executor.receipt.some((r) => typeof r !== "string" || !r.trim())
            ) {
              errors.push(`[OKF] ${relPath}: 'executor.receipt' must be a non-empty array of strings`);
            }
          }
        }
      }
      if (meta.attester !== undefined) {
        if (!meta.attester || typeof meta.attester !== "object" || Array.isArray(meta.attester)) {
          errors.push(`[OKF] ${relPath}: 'attester' must be a mapping object { resource } per OKF v0.3 §10.2`);
        } else {
          validateInBundleResourcePath(relPath, "attester.resource", meta.attester.resource, knownPaths, errors);
        }
      }
      // OKF v0.3 §10.3: Attested Computation must supply either frontmatter 'computation' file path OR a '# Computation' fenced code block.
      if (meta.computation !== undefined) {
        validateInBundleResourcePath(relPath, "computation", meta.computation, knownPaths, errors);
      } else if (!hasComputationHeadingWithFence(fm.body)) {
        errors.push(
          `[OKF] ${relPath}: Attested Computation requires either frontmatter 'computation' path or a '# Computation' fenced code block (OKF v0.3 §10.3)`,
        );
      }
    } else {
      validatedConcepts++;
    }

    checkSourcesAndFootnotes(relPath, meta, fm.body, errors);
    linksByFile.set(relPath, checkLinks(relPath, fm.body, knownPaths, errors));
  }

  // Karpathy Wiki Lint: directory index completeness + zero peer-orphan cards in multi-card bundles
  const cardSet = new Set(cardPaths);
  const peerInboundCounts = new Map(cardPaths.map((p) => [p, 0]));
  for (const cardPath of cardPaths) {
    const dir = path.posix.dirname(cardPath);
    if (dir !== ".") {
      const dirIndex = `${dir}/index.md`;
      if (knownPaths.has(dirIndex)) {
        const indexLinks = linksByFile.get(dirIndex);
        if (!indexLinks || !indexLinks.has(cardPath)) {
          errors.push(`[OKF-LINT] ${cardPath}: missing index entry in ${dirIndex}`);
        }
      }
    }
    const outLinks = linksByFile.get(cardPath);
    if (outLinks) {
      for (const target of outLinks) {
        if (target !== cardPath && cardSet.has(target)) {
          peerInboundCounts.set(target, (peerInboundCounts.get(target) ?? 0) + 1);
        }
      }
    }
  }
  if (cardPaths.length >= 2) {
    for (const cardPath of cardPaths) {
      if ((peerInboundCounts.get(cardPath) ?? 0) < 1) {
        errors.push(
          `[OKF-LINT] ${cardPath}: near-orphan card has 0 inbound links from peer concept/computation cards`,
        );
      }
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    stats: {
      files: sortedPaths.length,
      concepts: validatedConcepts,
      computations: validatedComputations,
      humanActors: humanActorsFound,
    },
  };
}

function readBundleDir(dir, base = dir, out = new Map()) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      readBundleDir(full, base, out);
    } else if (entry.isFile()) {
      const rel = path.relative(base, full).split(path.sep).join("/");
      out.set(rel, fs.readFileSync(full, "utf8"));
    }
  }
  return out;
}

export function validateOkfBundle(bundleRoot = DEFAULT_BUNDLE_ROOT) {
  if (!fs.existsSync(bundleRoot)) {
    return {
      ok: false,
      errors: [`[OKF] bundle directory not found: ${bundleRoot}`],
      stats: { files: 0, concepts: 0, computations: 0, humanActors: [] },
    };
  }
  const filesMap = readBundleDir(bundleRoot);
  return validateOkfFiles(filesMap);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const target = process.argv[2] ? path.resolve(process.argv[2]) : DEFAULT_BUNDLE_ROOT;
  const result = validateOkfBundle(target);
  if (!result.ok) {
    console.error(`validate-okf: FAILED (${result.errors.length} violation${result.errors.length === 1 ? "" : "s"})`);
    for (const err of result.errors) console.error(`  - ${err}`);
    process.exit(1);
  }
  console.log(
    `validate-okf: OK (${result.stats.files} files, ${result.stats.concepts} concept cards, ${result.stats.computations} Attested Computations, okf_version 0.3, human-actors=${result.stats.humanActors.length})`,
  );
}
