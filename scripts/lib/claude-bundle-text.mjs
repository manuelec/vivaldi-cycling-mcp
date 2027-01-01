// Renders canonical `skills/**/*.md` into plain-language Markdown for the Claude Directory bundle.
//
// Editorial rule: code formatting is reserved for literal tool identifiers and values (derived from
// `schemas/`). Formulas, units, jargon, and prose are written as ordinary text, so the directory's
// word-matching text check has no shell-looking fragments to misread and the coaching stays readable.
//
// Canonical skills are never modified. Each PHRASES entry must match at least once across the skill
// set (`findStalePhrases`), so editing canonical wording fails the build instead of silently drifting.

import fs from "node:fs";
import path from "node:path";

const SKILL_NAMES = new Set([
  "cycling-race-pacing",
  "cycling-performance-analysis",
  "cycling-training-plan",
  "endurance-fueling",
]);

/** Tool names, property names, enum values, and const values declared in `schemas/*.schema.json`. */
export function loadApiLiterals(root) {
  // `isError` is an MCP envelope field; the rest are physiology outputs the schema leaves open.
  const literals = new Set(["isError", "comparison", "feasibility", "kilojoules", "rer"]);
  const visit = (node) => {
    if (!node || typeof node !== "object") return;
    if (node.properties && typeof node.properties === "object") {
      for (const key of Object.keys(node.properties)) literals.add(key);
    }
    if (Array.isArray(node.enum)) for (const value of node.enum) literals.add(String(value));
    if (node.const !== undefined) literals.add(String(node.const));
    for (const value of Object.values(node)) visit(value);
  };
  const dir = path.join(root, "schemas");
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith(".schema.json")).sort()) {
    literals.add(file.split(".")[0]);
    visit(JSON.parse(fs.readFileSync(path.join(dir, file), "utf8")));
  }
  return literals;
}

const COMPOUND_IDENTIFIER = /^(?:[a-z][a-z0-9]*(?:[A-Z][A-Za-z0-9]*)+|[a-z][a-z0-9]*(?:_[A-Za-z0-9]+)+)$/;

const UNITS = new Set(["kJ", "mL", "mmol"]);

const isIdentifier = (word, api) => !UNITS.has(word) && (api.has(word) || COMPOUND_IDENTIFIER.test(word));

/** True when a code span is a literal the model must reproduce exactly. */
export function isLiteralSpan(span, api) {
  if (SKILL_NAMES.has(span) || isIdentifier(span.replace(/^"(.*)"$/, "$1"), api)) return true;
  const pair = span.match(/^(\w+): ("?)([\w.:-]+)\2$/);
  return pair !== null && isIdentifier(pair[1], api);
}

// Exact canonical phrase -> plain-language phrase. Order matters: longer phrases first.
const PHRASES = [
  // Deferred tool loading
  [
    "(such as `claude.ai` Custom Connectors), Vivaldi tools are hidden behind `tool_search` until loaded:",
    "(such as custom connectors in Claude on the web), Vivaldi tools stay hidden until the host's tool search loads them:",
  ],
  ["activate the needed Vivaldi tool(s) via `tool_search` (search", "load the needed Vivaldi tool(s) with tool search (search for"],
  [
    'activate `"generate_training_plan"` (search `"vivaldi"` or `"generate_training_plan"` via `tool_search`, plus',
    'load `"generate_training_plan"` with tool search (search for "vivaldi" or `"generate_training_plan"`, plus',
  ],
  [
    'activate `"calculate_fueling_plan"` (search `"vivaldi"` or `"calculate_fueling_plan"` via `tool_search`)',
    'load `"calculate_fueling_plan"` with tool search (search for "vivaldi" or `"calculate_fueling_plan"`)',
  ],
  ["**Stateless Tool Activation & Zero-Storage Rule", "**Stateless Tool Loading & Zero-Storage Rule"],

  // Reference files as plain relative links
  ["`references/presets-and-errors.md`", "[Pacing Presets and Error Recovery](references/presets-and-errors.md)"],
  ["`references/analysis-workflows.md`", "[Analysis Workflows and Mode Contracts](references/analysis-workflows.md)"],
  ["`references/intake-and-debugging.md`", "[Plan Intake and Debugging](references/intake-and-debugging.md)"],
  ["`references/ratios-and-safety.md`", "[Fueling Ratios and Safety Bounds](references/ratios-and-safety.md)"],

  // File types, sites, and local calculation
  ["(`.fit`, `.gpx`, or Personal Ride Summaries)", "(FIT, GPX, or Personal Ride Summaries)"],
  ["`.fit`/`.gpx`", "FIT or GPX"],
  ["`.fit`/`.tcx`", "FIT or TCX"],
  ["`.fit`", "FIT"],
  ["intervals.icu", "Intervals ICU"],
  ["`climbfinder.com`, `cyclingcols.com`, `salite.ch`", "Climbfinder, CyclingCols, Salite"],
  ["web search/fetch is available", "web search is available"],
  ["custom Python/bash scripts", "improvised local calculations"],
  ["custom Python/bash climb detectors", "custom climb detectors"],
  ["custom Python/script climb detectors", "custom climb detectors"],
  ["custom Python climb detector", "custom climb detector"],
  ["locally in Python/code where", "locally, where"],

  // Optional client-side weather lookup
  [
    "HTTP fetch is available, fetch hourly Open-Meteo forecast (`temperature_2m,relative_humidity_2m,surface_pressure,wind_speed_10m,wind_direction_10m`, `wind_speed_unit=ms`, attribute *\"Weather data by Open-Meteo.com\"*)",
    "web access is available, look up the hourly Open-Meteo forecast (temperature, relative humidity, surface pressure, wind speed at 10 m in m/s, and wind direction at 10 m; attribute *\"Weather data by Open-Meteo\"*)",
  ],
  [
    "the client permits outbound HTTP, query `https://api.open-meteo.com/v1/forecast?latitude={lat}&longitude={lon}&hourly=temperature_2m,relative_humidity_2m,surface_pressure,wind_speed_10m,wind_direction_10m&wind_speed_unit=ms&timezone=auto&start_date={YYYY-MM-DD}&end_date={YYYY-MM-DD}`. Attribute *\"Weather data by Open-Meteo.com\"*",
    "the client has web access, look up the public Open-Meteo hourly forecast for that latitude, longitude, and date in the local time zone (temperature, relative humidity, surface pressure, wind speed at 10 m in m/s, and wind direction at 10 m). Attribute *\"Weather data by Open-Meteo\"*",
  ],
  [
    "`windYawDeg = normalize_180(wind_direction_10m - bearing)`",
    "`windYawDeg` (wind direction minus road bearing, normalized to within ±180°)",
  ],
  [
    "`windYawDeg = normalize_180(wind_direction_10m - travel_bearing)` (`0°` headwind, `±90°` crosswind, `±180°` tailwind)",
    "`windYawDeg` as wind direction minus travel bearing, normalized to within ±180° (0° headwind, ±90° crosswind, ±180° tailwind),",
  ],
  ["(`surface_pressure` = exact **QFE**)", "(forecast surface pressure is exact **QFE**)"],
  ["grid `elevation`", "grid elevation"],
  ["If outbound HTTP is unavailable", "If web access is unavailable"],

  // Formulas
  ["derive `ftpWatts = Math.round(cpWatts * 0.95)`", "derive `ftpWatts` as `cpWatts` × 0.95 (rounded)"],
  ["compute `CP = Math.round(ftp / 0.95)`", "compute Critical Power as FTP / 0.95, rounded"],
  [
    "Chain `Math.round((estimatedTotalRouteTimeSec ?? totalTimeSec) / 60)`",
    "Chain the duration in minutes (`estimatedTotalRouteTimeSec`, or `totalTimeSec` when that is absent, divided by 60 and rounded)",
  ],
  ["`estimatedTotalRouteTimeSec / 60`", "`estimatedTotalRouteTimeSec` divided by 60"],
  ["mental `m·g·h` math", "mental m·g·h math"],
  ["hypoxic `CP(z)` decay", "hypoxic Critical Power decay"],
  [
    "by `clamp((weightKg / 70)^0.4, 0.85, 1.18)`",
    "by (`weightKg` / 70) to the power 0.4, limited to the range 0.85 to 1.18",
  ],
  [
    "applies allometric `(weightKg / 70)^0.4` scaling",
    "applies allometric scaling of (`weightKg` / 70) to the power 0.4",
  ],
  ["applies allometric `(weightKg / 70)^0.4`", "applies allometric scaling of (`weightKg` / 70) to the power 0.4"],
  ["scaling (`ref = 70 kg`)", "scaling (reference rider 70 kg)"],
  [
    "floor `>= max(round(cp*0.96), 0.95*P_20m, P_60m)`",
    "floor: the highest of `cpWatts` × 0.96 rounded, best 20-min power × 0.95, and best 60-min power",
  ],
  ["`min(950 mL/h, floor(0.85 * sweatRateMlPerH))`", "the lower of 950 mL/h and 0.85 × hourly sweat rate"],
  ["Align any ride fluid advice with `min(950 mL/h, 85% sweat rate)`", "Align any ride fluid advice with the lower of 950 mL/h and 85% of sweat rate"],
  ["(`min(950 mL/h, 85% sweat rate)`", "(the lower of 950 mL/h and 85% of sweat rate"],
  ["(`MAX_TSS = 700`)", "(capped at 700)"],
  ["(`k = 1.67` fallback)", "(falls back to a factor of 1.67)"],
  ["(`NP / avgPower`)", "(NP divided by average power)"],
  ["already subtracts `W'/t`", "already subtracts the W′ contribution"],
  ["mismatching `gainM / lengthKm`", "that does not match `gainM` over `lengthKm`"],
  ["or `startElevationM + gainM > 4,500 m`", "or `startElevationM` plus `gainM` above 4,500 m"],
  ["`100% effectiveCpW`", "100% of `effectiveCpW`"],
  ["`~90% max_effort`", "about 90% of `max_effort`"],
  ["`bikeMassKg ~7.0–7.5 kg` for lightweight `< 60 kg` riders", "`bikeMassKg` of about 7.0–7.5 kg for lightweight riders under 60 kg"],

  // Comparisons that need sentence-level grammar
  ["**only on `> 2 h` / race rides**", "**only on race rides or rides over 2 h**"],
  ["`> 30 min`", "over-30-min"],
  ["even when `r2Power >= 0.98`", "even when `r2Power` is 0.98 or higher"],
  ["(even at `r2Power >= 0.98`)", "(even when `r2Power` is 0.98 or higher)"],
  ["when `totalDoseMg > 200 mg`", "when `totalDoseMg` is above 200 mg"],
  ["if `numWeeks <= 4`", "if `numWeeks` is at most 4"],
  ["with `draftFactor <= 0.65`", "with a `draftFactor` of 0.65 or less"],
  ["implies `CdA_eff <= 0.169 m²`", "implies a CdA_eff of at most 0.169 m²"],
  ["sandboxed or `> 16 days`", "sandboxed or if the date is over 16 days out"],
  ["or date `> 16 days`", "or the date is over 16 days out"],
  ["climbs `>= 1.5 km`", "climbs of at least 1.5 km"],
  ["climbs `>= 1.0 km`", "climbs of at least 1.0 km"],
  ["hill-climb `<= 75 min`", "hill-climb of at most 75 min"],
  ["key sessions `>= 150 min`", "key sessions of at least 150 min"],
  ["pointer if `>= 75 min`", "pointer if the ride is at least 75 min"],
  ["when requested or `<= 4 h`", "when requested or for rides of at most 4 h"],
  ["uses a lighter `~7.0–7.5 kg` XS/S bike", "uses a lighter XS/S bike of about 7.0–7.5 kg"],
  ["retains a `>= 2,000 J` W′ safety reserve", "retains a W′ safety reserve of at least 2,000 J"],
  ["over `> 12` weeks", "over 12 weeks"],
  ["for `> 12`-week prep horizons", "for prep horizons over 12 weeks"],
  [
    "chain sequential `<= 12`-week `generate_training_plan` blocks",
    "chain sequential `generate_training_plan` blocks of at most 12 weeks",
  ],
  [
    "from `resolved.draftFactor` at `<= 3.0%` grade up to `1.00` (solo) at `>= 6.5%`",
    "from the resolved `draftFactor` at grades of 3.0% or less up to 1.00 (solo) at 6.5% or more",
  ],
  ["`>= 1 km @ >= 15%`", "1 km or longer at 15% or steeper"],
  ["`1.7 km @ 17%`", "1.7 km at 17%"],
  ["from `>= 30` 1 Hz `wattsSamples`", "from 30 or more 1 Hz `wattsSamples`"],
  ["`2p` needs `>= 2` distinct durations `>= 120 s`", "`2p` needs at least 2 distinct durations of 120 s or longer"],
  [
    "`morton3p` needs `>= 4` efforts including `<= 15 s` and `>= 300 s`",
    "`morton3p` needs at least 4 efforts, including one of 15 s or shorter and one of 300 s or longer",
  ],
  ["(and `< 0.70` poor fit)", "(below 0.70 is a poor fit)"],
  ["`load_tss` > 50,000 samples", "`load_tss` above 50,000 samples"],
  ["physiological `CP >= FTP` is preserved", "physiological Critical Power at or above FTP is preserved"],
  ["so `CP >= FTP` and higher", "so Critical Power stays at or above FTP and higher"],
  ["lower-bound, `CP >= FTP` (", "lower-bound, Critical Power at or above FTP ("],
  ["(`CP >= FTP`", "(Critical Power at or above FTP"],
  ["(`cpWatts >= ftpWatts` for forward pacing)", "(`cpWatts` at or above `ftpWatts` for forward pacing)"],
  ["a coasting-depressed `cpWatts < ftpWatts`", "a coasting-depressed `cpWatts` below `ftpWatts`"],
  [
    "(`0 g/h` `< 45 min` easy, `~30–40 g/h` `1–2.5 h`, `~45–55 g/h` `3–5+ h`)",
    "(0 g/h for easy rides under 45 min, about 30–40 g/h for 1–2.5 h, and about 45–55 g/h for 3–5+ h)",
  ],
  ["Because `windMs > 0` (`windYawDeg: 0`)", "Because a `windMs` above 0 (with `windYawDeg: 0`)"],

  // Feasibility ladder, ranges, and mappings
  [
    "a 2–3 point `-2 / 0 / +2 min` feasibility ladder",
    "a 2–3 point feasibility ladder (2 min faster, on target, 2 min slower)",
  ],
  ["(`-2 / 0 / +2 min`)", "(2 min faster, on target, 2 min slower)"],
  ["(7 booleans `[Mon..Sun]`", "(7 booleans, Monday through Sunday"],
  ["`comfort→endurance`, `tempo→tempo`, `race/max→race`", "`comfort` gives `endurance`, `tempo` gives `tempo`, `race` and `max_effort` give `race`"],
  ["`comfort→endurance`, else `gran_fondo`", "`comfort` gives `endurance`, otherwise `gran_fondo`"],
  ["`comfort→gran_fondo`, else `race`", "`comfort` gives `gran_fondo`, otherwise `race`"],
  ["`pctFtpLow-pctFtpHigh` / `wattsLow-wattsHigh`", "`pctFtpLow` to `pctFtpHigh` / `wattsLow` to `wattsHigh`"],
  [
    '`rideContext: "solo_training" | "group_granfondo" | "competitive_race"`',
    '`rideContext` (`"solo_training"`, `"group_granfondo"`, or `"competitive_race"`)',
  ],
  ["relaxes `3.0%→6.5%`", "relaxes from 3.0% to 6.5% grade"],
  ["relaxes `3.0% → 6.5%` to solo `1.00`", "relaxes from 3.0% to 6.5% grade, reaching solo 1.00"],
  ["**Bidirectional `FTP ↔ CP`:**", "**FTP and Critical Power in both directions:**"],

  // Nested fields and object shapes
  ["`climbs[].efforts.{comfort, tempo, race, max_effort}`", "per-climb `efforts` for `comfort`, `tempo`, `race`, and `max_effort`"],
  ["`result.recommendedPacingBaseline.{ftpWatts, cpWatts}`", "`recommendedPacingBaseline` (both `ftpWatts` and `cpWatts`)"],
  ["`recommendedPacingBaseline.{ftpWatts, cpWatts}`", "`recommendedPacingBaseline` (both `ftpWatts` and `cpWatts`)"],
  [
    "`analyze_route_gpx.fuelingEstimate.scenario`/`intensityFactor`/`eahSafetyCapMlPerH`",
    "the `scenario`, `intensityFactor`, and `eahSafetyCapMlPerH` in the `fuelingEstimate` from `analyze_route_gpx`",
  ],
  ["`wattsSamples.length` vs `movingTimeSec` mismatch", "a mismatch between the `wattsSamples` count and `movingTimeSec`"],
  ["`validation.valid`, and `validation.warnings`", "and both `valid` and `warnings` from `validation`"],
  ["`environment: { acclimatized: true }`", "`acclimatized: true` inside `environment`"],
  ["`environment.acclimatized` on", "`acclimatized` inside `environment` on"],
  ["`equipment.cdaM2` is omitted, `resolvePhysics` automatically scales", "`cdaM2` inside `equipment` is omitted, the engine automatically scales"],
  ["`300–1,200` `{ distanceKm, elevationM }` points", "300–1,200 points of `distanceKm` and `elevationM`"],
  ["`300–1,200` `{ distanceKm, elevationM }` pts", "300–1,200 points of `distanceKm` and `elevationM`"],
  ["300–1,200 pt `{ distanceKm, elevationM }` profile**", "300–1,200 point profile of `distanceKm` and `elevationM`**"],
  ["uses a strict `oneOf` discriminated on `mode`", "accepts a strict set of keys for each `mode`"],

  // GPX markup
  [
    "(missing `<ele>`, entities, namespaced tags):** Explain that `<ele>` tags are required for climb detection and literal `&` inside `<name>`/`<desc>` must be escaped as `&amp;`. Namespaced tags (`<gpx:trkpt>`) are accepted;",
    "(missing elevation, entities, namespaced tags):** Explain that every track point needs an elevation (ele) tag for climb detection, and that a literal ampersand inside a name or description tag must be escaped as an XML entity. Namespaced track-point tags are accepted;",
  ],

  // Symmetric boolean code spans for acclimatized comparisons
  ["`acclimatized: true` vs `false`", "`acclimatized: true` vs `acclimatized: false`"],
  ["`acclimatized: false` vs `true`", "`acclimatized: false` vs `acclimatized: true`"],

  // Sample output fragments shown to the rider
  ["(`Climb-only delta:`)", '("Climb-only delta")'],
  ["(`+14 s / +0.1%`, `-12 W / -3.4%`)", '("+14 s / +0.1%", "-12 W / -3.4%")'],
  ["(`Load ████████░░ IF 0.84`)", '("Load ████████░░ IF 0.84")'],
  ["`Low ████████░░ 79% · Mod █░ 8% · High █░ 13%`", '"Low ████████░░ 79% · Mod █░ 8% · High █░ 13%"'],
  ["(e.g., ", "(for example, "],
  [", e.g., ", ", for example "],
  ["(e.g. ", "(for example, "],
  [" e.g. ", " such as "],
  [" — e.g., ", " — for example, "],
  ["; e.g., ", "; for example, "],
];

/** Phrases that no longer occur in the canonical skills (each one is a stale rewrite to fix). */
export function findStalePhrases(canonicalTexts) {
  const remaining = new Set(PHRASES.map(([from]) => from));
  for (const text of canonicalTexts) applyPhrases(text, remaining);
  return [...remaining];
}

function applyPhrases(text, unused) {
  let out = text;
  for (const [from, to] of PHRASES) {
    if (!out.includes(from)) continue;
    unused?.delete(from);
    out = out.replaceAll(from, to);
  }
  return out;
}

const TIME_UNIT = /^[+\d.,–-]+(?:\+)?\s?(?:s|min|h|hours|days|weeks)\b/;

function comparisonWord(op, operand) {
  if (op === ">=") return "at least";
  if (op === "<=") return "at most";
  const isDuration = TIME_UNIT.test(operand) || operand === "12";
  if (op === ">") return isDuration ? "over" : "above";
  return isDuration ? "under" : "below";
}

/** Plain prose for both ordinary text and unwrapped spans. */
function plainProse(text) {
  return text
    .replace(/~(?=\d)/g, "about ")
    .replace(/\bCP\b(?!\/W')/g, "Critical Power")
    .replace(/\bVI\b/g, "Variability Index");
}

/** Turns a non-literal code span into ordinary text, keeping embedded identifiers as code. */
function unwrapSpan(span, api) {
  if (/^".*"$/.test(span)) return span; // verbatim sample sentence
  if (span === "CP") return span; // the acronym itself, e.g. in banned-jargon lists
  if (span.includes(" | ")) return span.split(" | ").map((cell) => `"${cell}"`).join(", ");

  const call = span.match(/^(\w+)\((\w+)\)$/);
  if (call) return `\`${call[1]}\` with \`${call[2]}\``;

  const dotted = span.match(/^(climbs\[\]\.)?(?:([A-Za-z]\w*)\.)?([A-Za-z]\w*)$/);
  if (dotted && (dotted[1] || dotted[2])) {
    const [, perClimb, parent, leaf] = dotted;
    return `${perClimb ? "per-climb " : ""}\`${leaf}\`${parent ? ` from \`${parent}\`` : ""}`;
  }

  const array = span.match(/^(\w+)\[\]$/);
  if (array) return `\`${array[1]}\``;

  // Arrows must go first: "lb -> kg" contains ">" and would otherwise read as a comparison.
  const out = span
    .replace(/ -> /g, " to ")
    .replace(/\s*(>=|<=|>|<)\s*([^\s].*)$/, (_, op, operand) => ` ${comparisonWord(op, operand)} ${operand}`)
    .replace(/^([A-Za-z]\w*) = (?=[\d.])/, "$1 ")
    .replace(/(\d)\.\.(\d)/g, "$1 to $2")
    .replace(/ \* /g, " × ")
    .trim();
  const isExpression = out !== span;
  return plainProse(out).replace(/\b[a-z][A-Za-z0-9_]*\b/g, (word) =>
    isExpression && word !== "low" && word !== "hours" && isIdentifier(word, api) ? `\`${word}\`` : word,
  );
}

function renderLine(line, api) {
  const parts = line.split("`");
  if (parts.length % 2 === 0) throw new Error(`Unbalanced code span in canonical skill line: ${line.slice(0, 120)}`);
  return parts
    .map((part, i) => {
      if (i % 2 === 0) return plainProse(part);
      return isLiteralSpan(part, api) ? `\`${part}\`` : unwrapSpan(part, api);
    })
    .join("");
}

/** Fenced samples become indented code blocks; everything else is rendered line by line. */
export function renderBundleSkill(raw, api) {
  const frontmatter = raw.match(/^---\n[\s\S]*?\n---\n/)?.[0] ?? "";
  const head = frontmatter.replace(".fit/.gpx", "FIT/GPX");
  const lines = applyPhrases(raw.slice(frontmatter.length)).split("\n");

  const out = [];
  let fenceIndent = null;
  for (const line of lines) {
    const fence = line.match(/^(\s*)```/);
    if (fence) {
      if (fenceIndent === null && out.at(-1) !== "") out.push("");
      fenceIndent = fenceIndent === null ? fence[1] : null;
      continue;
    }
    out.push(fenceIndent === null ? renderLine(line, api) : `    ${line}`);
  }
  return head + out.join("\n");
}

const ARTIFACT_RULES = [
  ["repeated word", /\b([A-Za-z]{2,}) \1\b/i],
  ["broken article or preposition", /\b(?:a|an) at (?:least|most)\b|\bat at\b|\ba (?:ad-hoc|improvised)\b|\bover (?:over|above)\b/i],
  ["mangled arrow or comparison", /[-–] ?(?:above|below|over|under|at least|at most)\b/],
  ["doubled punctuation", /,,|\(\s|\s[,;)]/],
  ["option-like token", /(?:^|[\s(`"])--?[A-Za-z]{2,}/],
  ["arrow or angle bracket", /[<>]/],
  ["tilde", /~/],
  ["shell operator or variable", /&&|;;|\$[A-Za-z_{(]/],
  ["character code", /&#?\w+;/],
  ["brace expansion", /\.\{/],
  ["code fence", /^\s*```/],
  ["dotted code or bare domain", /\b[A-Za-z_]\w*(?:\[\])?\.[A-Za-z_]\w+/],
  ["script language or command name", /\b(?:bash|python|npm|npx|curl|wget|fetch)\b/i],
  ["host-internal tool name", /tool_search/],
];

/** Readability and plain-language problems in one rendered Markdown file (empty when clean). */
export function lintBundleSkill(text, api) {
  const problems = [];
  const body = text.replace(/^---\n[\s\S]*?\n---\n/, (m) => "\n".repeat(m.split("\n").length - 1));
  body.split("\n").forEach((line, i) => {
    const isSample = /^\s{4,}[{}"│┌└\]]/.test(line);
    const prose = line.replace(/\]\(references\/[a-z-]+\.md\)/g, "]");
    for (const [label, re] of ARTIFACT_RULES) {
      const hit = prose.match(re);
      if (hit) problems.push(`line ${i + 1}: ${label}: ${JSON.stringify(hit[0])}`);
    }
    const parts = line.split("`");
    if (parts.length % 2 === 0) problems.push(`line ${i + 1}: unbalanced code span`);
    else if (!isSample) {
      parts.forEach((part, j) => {
        if (j % 2 === 1 && !isLiteralSpan(part, api)) problems.push(`line ${i + 1}: non-literal code span: ${part}`);
      });
    }
  });
  return problems;
}
