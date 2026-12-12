/**
 * Aggregate V8 block coverage from a probe run and report code in `src/` that
 * **no probe ever executed**.
 *
 * ⚠⚠ **This exists because grep cannot answer the question.** "Which shipped
 * guards have branches that never execute" is a question about EXECUTION, and
 * this repo's record is that searching for a NAME instead of a CAPABILITY
 * reports the opposite of the truth. Five defects here were found by driving an
 * undriven branch; this is the instrument that says WHICH branch to drive next.
 *
 * ⚠ Block coverage, not function coverage. The interesting cases are anonymous
 * — autosave's rejection handler was a literal `() => {}` — so a report keyed on
 * function names is blind to exactly the class that has produced the defects.
 * Uncovered RANGES inside executed functions are the payload.
 *
 * ⚠ Offsets are into Vite's TRANSFORMED module text, so the served inline
 * sourcemap is decoded to get real `.tsx` lines. Reporting transformed lines
 * would be the `lstat`-for-a-file-size mistake in a new costume: a confident
 * number from the wrong instrument.
 *
 *   COVERAGE=<dir> node tools/canvas-drive/run-all.mjs      # collect
 *   node tools/canvas-drive/coverage-report.mjs <dir>       # report
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2];
if (!dir) {
  console.error("usage: node tools/canvas-drive/coverage-report.mjs <coverage-dir>");
  process.exit(2);
}
const URL_BASE = process.env.URL || "http://localhost:1440/";

/**
 * ⚠⚠ **A SIZE FLOOR ALONE WOULD MISS THE ENTIRE DEFECT CLASS.** Autosave's
 * rejection handler — one of the five defects this method has produced — was a
 * literal `() => {}`. Its uncovered range is a handful of BYTES. A report that
 * only showed runs over some interesting-looking size would have been silent on
 * the very thing it exists to find, while looking thorough.
 *
 * So there are two floors. Anything that LOOKS like a failure path is reported
 * at any size; everything else needs bulk to be worth a line.
 */
const MIN_RUN = Number(process.env.MIN_RUN || 60);
const MIN_ERR_RUN = Number(process.env.MIN_ERR_RUN || 2);

/**
 * ⚠ Matched against the run AND the ~160 bytes BEFORE it. A tiny uncovered
 * range's own text is often just `{}` or `null` — the evidence that it is a
 * failure path lives in what precedes it (`.catch(`, `onRejected`, `else`).
 */
const ERR = /\bcatch\b|\bthrow\b|\breject|\bfinally\b|setError|setNotice|console\.(?:error|warn)|new Error|Error\(|\bfail|\berr\b|\berror\b/i;

/**
 * ⚠⚠ **A MODULE NOBODY OPENED IS NOT AN UNDRIVEN BRANCH.** A panel no probe
 * ever opens is uncovered in one enormous run, and sorting by size buries every
 * real finding under it. The payload is a gap inside a module that IS exercised
 * — the shape all five prior defects had. Modules below this coverage are
 * summarised as a count, not listed.
 */
const EXERCISED = Number(process.env.EXERCISED || 0.25);

/**
 * ⚠⚠ **THE DEV SERVER INJECTS CODE THAT NEVER SHIPS.** `@vitejs/plugin-react`
 * adds a React-Refresh preamble and an HMR footer to every module, and their
 * failure paths are of course never taken. Reporting them as undriven SHIPPED
 * guards would be a confident answer from the wrong instrument — the exact
 * mistake this repo keeps paying for. Measured: 5 of the first 55 hits.
 */
const INJECTED = /\$RefreshReg\$|\$RefreshSig\$|import\.meta\.hot|vitejs\/plugin-react|__vite__|hot\.accept|prevRefreshReg/;

/**
 * ⚠⚠ **SCOPE, STATED RATHER THAN IMPLIED.** This instrument sees only what the
 * BROWSER ran. A branch the probes never took may be covered perfectly well by
 * the unit suite — most of `src/engine` is — so listing engine gaps here would
 * send the next session after code that is already tested.
 *
 * The question this answers is the narrow one that has produced five defects:
 * **wiring** — `src/ui` and `src/state` — where a failure path is reachable
 * only by driving the app, and where no unit test looks. `npm test`'s own
 * typecheck does not even read most of `src/ui`.
 *
 * ⛔ So a clean report here is NOT "everything is driven". It is "the wiring
 * layer has no undriven failure path this instrument can see". Set SCOPE= to
 * widen it deliberately.
 */
const SCOPE = new RegExp(process.env.SCOPE || "/src/(ui|state)/");

/**
 * ⚠⚠ **"NO PROBE RAN IT" IS NOT "NOTHING RAN IT", AND THE DIFFERENCE IS THE
 * WHOLE REPORT.** Measured on the first full run: of the top candidates,
 * `saveHealthStore`, `registrationStore`, `secretsStore` and `fileDialogRequest`
 * all have unit tests — their branches are covered, just not by a BROWSER. Four
 * of the seven leads were noise. Only a module with NO unit test and no probe
 * coverage is undriven by anything, which is the state all five prior defects
 * were in.
 *
 * ⚠ A sibling `.test.ts(x)` is a coarse signal — it says a file is tested, not
 * that THIS branch is. It is used to RANK, never to exclude, so a wrong guess
 * here demotes a lead rather than hiding it.
 *
 * ⚠⚠ **THE SERVED PATH, NOT THE SOURCEMAP'S `sources`.** The first version read
 * `origFile`, which Vite fills with a BASENAME — so a store in `src/state` was
 * looked for directly under src/, one directory too high, where nothing is; and
 * the report announced "NO UNIT TEST" for all 220 hits, including four I had
 * just confirmed by hand.
 * A confident wrong answer from the wrong field: the next session would have
 * chased every lead believing none were covered. The served URL path carries
 * the real directory, so it is what is used, and `selfCheck` below refuses to
 * print a report when the resolver cannot find tests it is known to have.
 */
const REPO_SRC = new URL("../../src/", import.meta.url);
function hasUnitTest(path) {
  const rel = path.split("/src/").pop();
  if (!rel || rel === path) return false;
  const stem = rel.replace(/\.(tsx?|jsx?)$/, "");
  return ["ts", "tsx"].some((ext) => existsSync(new URL(`${stem}.test.${ext}`, REPO_SRC)));
}

/**
 * ⚠⚠ **A POSITIVE CONTROL, because this resolver already lied once.** If it
 * cannot find a test file that plainly exists, every "NO UNIT TEST" tag below is
 * worthless — and worthless in the confident direction. Refuse rather than
 * print. ⚠ Both directions: a path with no test must also come back false, or a
 * resolver returning `true` for everything would pass this.
 */
function selfCheck() {
  const known = ["/src/state/secretsStore.ts", "/src/state/registrationStore.ts"];
  const missing = known.filter((k) => !hasUnitTest(k));
  if (missing.length) {
    console.error(`the unit-test resolver cannot see ${missing.join(", ")} — every NO-UNIT-TEST tag would be wrong`);
    process.exit(2);
  }
  if (hasUnitTest("/src/does/not/exist.ts")) {
    console.error("the unit-test resolver returns true for a file that does not exist");
    process.exit(2);
  }
}
selfCheck();

/* ── minimal source-map decoding (VLQ) ────────────────────────────────────── */
const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
function decodeVlq(str) {
  const out = [];
  let shift = 0, value = 0;
  for (const ch of str) {
    const d = B64.indexOf(ch);
    if (d < 0) throw new Error(`bad VLQ char ${ch}`);
    value += (d & 31) << shift;
    if (d & 32) { shift += 5; continue; }
    const neg = value & 1;
    value >>= 1;
    out.push(neg ? (value === 0 ? -0x80000000 : -value) : value);
    shift = 0; value = 0;
  }
  return out;
}

/** → sorted [{genLine, genCol, srcIdx, srcLine}] for a decoded `mappings`. */
function parseMappings(mappings) {
  const rows = [];
  let srcIdx = 0, srcLine = 0, srcCol = 0;
  mappings.split(";").forEach((line, genLine) => {
    let genCol = 0;
    if (!line) return;
    for (const seg of line.split(",")) {
      if (!seg) continue;
      const f = decodeVlq(seg);
      genCol += f[0];
      if (f.length >= 4) {
        srcIdx += f[1]; srcLine += f[2]; srcCol += f[3];
        rows.push({ genLine, genCol, srcIdx, srcLine });
      }
    }
  });
  return rows;
}

/** Offset → {line, col} in a text. */
function offsetToLineCol(text, offset) {
  let line = 0, last = 0;
  for (let i = 0; i < offset && i < text.length; i++) {
    if (text[i] === "\n") { line++; last = i + 1; }
  }
  return { line, col: offset - last };
}

/* ── load the per-probe dumps ─────────────────────────────────────────────── */
const files = readdirSync(dir).filter((f) => f.endsWith(".json"));
if (!files.length) {
  console.error(`no coverage dumps in ${dir} — was COVERAGE set for the run?`);
  process.exit(2);
}
/** url → { len, covered: Uint8Array, probes: Set } */
const acc = new Map();

for (const f of files) {
  const probe = f.replace(/\.json$/, "");
  let entries;
  try { entries = JSON.parse(readFileSync(join(dir, f), "utf8")); }
  catch { console.error(`  ⚠ unreadable dump: ${f}`); continue; }
  for (const e of entries) {
    if (!e.url.includes("/src/")) continue;
    const len = e.length ?? 0;
    if (!len) continue;
    let a = acc.get(e.url);
    if (!a) { a = { len, covered: new Uint8Array(len), probes: new Set() }; acc.set(e.url, a); }
    if (a.len !== len) {
      // The module was re-transformed mid-run; offsets no longer comparable.
      console.error(`  ⚠ ${e.url} changed length between probes (${a.len} vs ${len}) — skipped`);
      acc.delete(e.url);
      continue;
    }
    a.probes.add(probe);
    /*
     * ⚠ V8 block ranges NEST. Painting outermost-first and letting inner ranges
     * overwrite is what makes an uncovered `catch` inside a covered function
     * show up at all — the naive "any range with count>0 covers its span" loses
     * exactly the branches this report exists to find.
     */
    const paint = new Int32Array(len);
    const all = [];
    for (const fn of e.functions) for (const r of fn.ranges) all.push(r);
    all.sort((x, y) => (y.endOffset - y.startOffset) - (x.endOffset - x.startOffset));
    for (const r of all) {
      const end = Math.min(r.endOffset, len);
      for (let i = r.startOffset; i < end; i++) paint[i] = r.count;
    }
    for (let i = 0; i < len; i++) if (paint[i] > 0) a.covered[i] = 1;
  }
}

/* ── report ───────────────────────────────────────────────────────────────── */
const results = [];
for (const [url, a] of acc) {
  const path = url.replace(/^https?:\/\/[^/]+/, "").split("?")[0];
  let served;
  try {
    const res = await fetch(new URL(path, URL_BASE));
    if (!res.ok) { console.error(`  ⚠ ${path}: HTTP ${res.status}`); continue; }
    served = await res.text();
  } catch (err) { console.error(`  ⚠ ${path}: ${err.message}`); continue; }

  // ⚠ Re-fetched text must be the text that was measured, or every offset lies.
  if (served.length !== a.len) {
    console.error(`  ⚠ ${path}: served ${served.length} bytes, measured ${a.len} — SKIPPED (offsets would be wrong)`);
    continue;
  }

  const m = /\/\/# sourceMappingURL=data:application\/json;(?:charset=utf-8;)?base64,([A-Za-z0-9+/=]+)/.exec(served);
  let rows = null, sources = null;
  if (m) {
    try {
      const map = JSON.parse(Buffer.from(m[1], "base64").toString("utf8"));
      rows = parseMappings(map.mappings || "");
      sources = map.sources || [];
    } catch { /* fall back to transformed lines, labelled as such */ }
  }

  let coveredBytes = 0;
  for (let k = 0; k < a.len; k++) if (a.covered[k]) coveredBytes++;
  const pct = a.len ? coveredBytes / a.len : 0;

  // maximal uncovered runs
  const runs = [];
  let i = 0;
  while (i < a.len) {
    if (a.covered[i]) { i++; continue; }
    const start = i;
    while (i < a.len && !a.covered[i]) i++;
    const size = i - start;
    const ctx = served.slice(Math.max(0, start - 160), i);
    const isErr = ERR.test(ctx);
    if (INJECTED.test(ctx)) continue;
    if (size >= (isErr ? MIN_ERR_RUN : MIN_RUN)) {
      // ⚠ An EMPTY catch/handler is the autosave shape exactly — called out.
      const empty = /^[{}\s;]*$/.test(served.slice(start, i));
      runs.push({ start, end: i, isErr, empty });
    }
  }
  if (!runs.length) continue;

  for (const r of runs) {
    const gen = offsetToLineCol(served, r.start);
    let origLine = null, origFile = null;
    if (rows) {
      // nearest mapping at or before the generated position
      let best = null;
      for (const row of rows) {
        if (row.genLine < gen.line || (row.genLine === gen.line && row.genCol <= gen.col)) {
          if (!best || row.genLine > best.genLine || (row.genLine === best.genLine && row.genCol > best.genCol)) best = row;
        }
      }
      if (best) { origLine = best.srcLine + 1; origFile = sources?.[best.srcIdx] ?? null; }
    }
    results.push({
      path, origFile, origLine, genLine: gen.line + 1, bytes: r.end - r.start,
      probes: a.probes.size, pct, isErr: r.isErr, empty: r.empty,
      tested: hasUnitTest(path),
      before: served.slice(Math.max(0, r.start - 90), r.start).replace(/\s+/g, " ").trim(),
      text: served.slice(r.start, Math.min(r.end, r.start + 200)).replace(/\s+/g, " ").trim(),
    });
  }
}

const inScope = results.filter((r) => SCOPE.test(r.path));
const outOfScope = results.length - inScope.length;
const cold = inScope.filter((r) => r.pct < EXERCISED);
const live = inScope.filter((r) => r.pct >= EXERCISED);
const coldFiles = new Set(cold.map((r) => r.origFile ?? r.path));

/*
 * ⚠ Failure paths first, then the most-exercised module — a gap in a module
 * that is otherwise 90% driven is far more surprising, and far more likely to
 * be a real one, than a gap in one that barely ran.
 */
live.sort(
  (x, y) =>
    (x.tested - y.tested) || (y.empty - x.empty) || (y.isErr - x.isErr) ||
    (y.pct - x.pct) || (y.bytes - x.bytes),
);

const where = (r) => (r.origLine ? `${r.origFile ?? r.path}:${r.origLine}` : `${r.path}:~${r.genLine} (transformed)`);

console.log(`\nUNDRIVEN CODE — ${acc.size} src modules, ${files.length} probe dumps`);
console.log(`SCOPE ${SCOPE} — ${outOfScope} gaps outside it NOT listed (mostly src/engine, which the`);
console.log(`unit suite covers and this instrument cannot see). A clean report is not "all driven".\n`);
console.log(`⛔ ${coldFiles.size} modules were under ${Math.round(EXERCISED * 100)}% covered — no probe meaningfully`);
console.log(`   opened them, so their gaps are "never opened", not "never taken". NOT listed:`);
console.log(`   ${[...coldFiles].map((f) => String(f).split("/").pop()).sort().join(", ")}\n`);

const errs = live.filter((r) => r.isErr);
const undriven = errs.filter((r) => !r.tested);

/*
 * ⚠⚠⚠ SMALL FIRST, AND THE SORT USED TO DO THE OPPOSITE — which buried the one
 * class this file's own header says it exists to find.
 *
 * Measured 2026-09-01 on a full 41-probe run: 224 failure-path gaps, byte sizes
 * **4 to 45,352, median 161**. Sixty-three were **500 B or more** — and reading
 * them shows what they are: WHOLE CALLBACKS no probe ever invokes
 * (`runBatchLinkOp`, `extractDocPages`, `exportMarkups`, `openPath`…). They
 * match {@link ERR} only because their bodies happen to contain `catch` or
 * `setError`. **A pattern that matches too much**, and with `bytes` sorted
 * DESCENDING they filled the top of the report while the 121 gaps under 200 B
 * sat below them.
 *
 * The header already argues the point — *"autosave's rejection handler was a
 * literal `() => {}`… a report that only showed runs over some
 * interesting-looking size would have been silent on the very thing it exists to
 * find"*. That reasoning produced {@link MIN_ERR_RUN}, and then the sort undid
 * it at the display layer.
 *
 * ⚠ An undriven whole feature is still worth knowing; it is a different and
 * less urgent question ("no probe does this at all"), so it is still listed —
 * last, and labelled.
 */
const SMALL = Number(process.env.SMALL || 200);
errs.sort(
  (x, y) =>
    (x.tested - y.tested) ||
    ((x.bytes >= SMALL) - (y.bytes >= SMALL)) ||
    (y.empty - x.empty) ||
    (y.pct - x.pct) ||
    (x.bytes - y.bytes),
);
const smallErrs = errs.filter((r) => r.bytes < SMALL).length;
console.log(`▶ ${errs.length} FAILURE-PATH gaps in exercised modules; ${undriven.length} of them in`);
console.log(`  files with NO UNIT TEST — driven by NOTHING, which is the payload.`);
console.log(`⚠ ${smallErrs} are under ${SMALL}B and come FIRST: that is the shape every defect this`);
console.log(`  method has found (an empty rejection handler). The ${errs.length - smallErrs} at or above ${SMALL}B are`);
console.log(`  mostly WHOLE CALLBACKS no probe invokes — a different question, listed after.\n`);
for (const r of errs) {
  const tag = r.tested ? "   (unit-tested file)" : " ⛔ NO UNIT TEST";
  console.log(`  ${r.empty ? "⚠ EMPTY " : ""}${where(r)}${tag}   [module ${Math.round(r.pct * 100)}% covered, ${r.bytes}B never run]`);
  if (r.before) console.log(`      …${r.before.slice(-80)}`);
  console.log(`      >> ${r.text.slice(0, 150)}`);
}

const rest = live.filter((r) => !r.isErr);
const REST = Number(process.env.REST || 15);
console.log(`\n▶ ${rest.length} other gaps in exercised modules (largest ${REST}):\n`);
for (const r of rest.slice(0, REST)) {
  console.log(`  ${where(r)}   [module ${Math.round(r.pct * 100)}% covered, ${r.bytes}B]`);
  console.log(`      >> ${r.text.slice(0, 130)}`);
}

/*
 * ⚠⚠ NEVER-RENDERED USER-FACING TEXT — added 2026-09-01, and the reason is a
 * defect rather than a hunch.
 *
 * Coverage lead 4 was filed as "a message never rendered". Reading the code
 * around it showed the message **could not** render: it was gated on
 * `activeTool === "registerpoint"` with six picks in, and the only two places
 * that arm that tool reset the picks — while the completion handler switched the
 * tool away. §171's collinear failure therefore told the user NOTHING, and the
 * sentence written to explain it was dead code. **Its own wording turned out to
 * be the specification for the branch nobody had written.**
 *
 * That shape is searchable: an uncovered range carrying a SENTENCE. So this
 * section lists them, whatever their size and whether or not they look like
 * failure paths — the §171 string is neither small nor `catch`-shaped, and both
 * of the other floors would have missed it.
 *
 * ⚠⚠ **IT IS A READING LIST, NOT A DEFECT LIST, AND THE DIFFERENCE MATTERS.**
 * Most hits are ordinary branches no probe happened to take; the string is
 * perfectly reachable. Only reading the gate tells you which. Treated as a
 * defect list it would send someone "fixing" text that works.
 */
const PROSE = /"([A-Z][^"]{19,})"|'([A-Z][^']{19,})'/;
const prose = live
  .filter((r) => PROSE.test(r.text) && /\s\w+\s\w+\s/.test(PROSE.exec(r.text)[0]))
  .sort((x, y) => (x.tested - y.tested) || (y.pct - x.pct) || (x.bytes - y.bytes));
console.log(`\n▶ ${prose.length} gaps carrying USER-FACING TEXT that never rendered.`);
console.log(`  ⚠ A READING LIST, not a defect list: most are branches no probe took, and the`);
console.log(`  string is reachable. Only reading the GATE says which. The one that was not`);
console.log(`  reachable (§171's collinear guidance) was a real defect — that is why this exists.\n`);
for (const r of prose.slice(0, Number(process.env.PROSE_N || 40))) {
  const tag = r.tested ? "   (unit-tested file)" : " ⛔ NO UNIT TEST";
  console.log(`  ${where(r)}${tag}   [module ${Math.round(r.pct * 100)}% covered, ${r.bytes}B]`);
  console.log(`      >> ${(PROSE.exec(r.text) || [""])[0].slice(0, 130)}`);
}
