#!/usr/bin/env node
/**
 * **Does the register's evidence have a DOOR?** — cross-checks
 * `COMMAND_REGISTER.html`'s certified rows against reachability.
 *
 * ## ⚠⚠⚠ THE CLAIM THIS EXISTS TO BREAK
 *
 * The register certifies a row on **model-field evidence**: a row reads
 * *present* because a tool name, a setting key, a markup field, a menu label or
 * an action name matched. **None of that is reachability.** A row can read
 * *present* for something no user can get to, and `docs/CAPABILITIES_WITHOUT_
 * DOORS.md` records five such capabilities found in two days — every gate
 * reported them healthy, *because a test is a caller*.
 *
 * `tools/door-census.mjs` already prints the population of orphaned symbols and
 * says in its own closing paragraph that the verdict "depends on what
 * COMMAND_REGISTER.html claims about its feature". This is the join it names.
 *
 * ## ⚠⚠ THREE LENSES, AND EACH ANSWERS A DIFFERENT QUESTION
 *
 * **LENS A — TypeScript symbols.** `door-census.mjs`'s four shapes, imported
 * rather than re-implemented so this runs the SAME code as the CLI and cannot
 * drift from it.
 *
 * ⛔ **MEASURED 2026-09-07: LENS A CANNOT SEE THE CASE THIS TOOL WAS BUILT
 * FOR.** `printer_input_slots` is a Rust command whose missing door is a missing
 * `invoke()` call. There is no TypeScript symbol for it — so there is nothing
 * for an orphan scan of `src/` to report. door-census walks `src/` only, and all
 * four of its shapes are TS declaration shapes. **The register's blindness and
 * door-census's blindness are the same blindness for this class**, which is
 * exactly why one instrument agreeing with another proves nothing here.
 *
 * **LENS B — the IPC seam, in the direction nothing asserts.** A Rust command
 * registered in `generate_handler!` with no `invoke("name")` anywhere in `src/`
 * is a capability whose only door would be a call that does not exist.
 *
 * ⚠⚠ **This is a FIFTH shape, and adding it was forced by measurement, not
 * chosen.** The brief said to reuse door-census's existing shapes. The
 * before-shot showed those four score the pre-change tree clean on the one case
 * whose answer was known. Tuning them until they passed would have produced a
 * guard that cannot fail — the failure mode this repo has hit repeatedly.
 *
 * ## ⚠⚠ THE REVERSE DIRECTION IS DELIBERATELY NOT ASSERTED, AND THE REASON HAS
 * EXPIRED
 *
 * `src/ipc/ipcSeam.test.ts` checks that every INVOKED command is registered, and
 * its header explains why it does not check the reverse: *"A registered command
 * with no caller is not broken — it is unused, which is a judgement rather than
 * a defect"*, and *"✅ Checked by hand on 2026-08-13: all 24 registered commands
 * had a caller somewhere in `src/`."*
 *
 * ▶ That reasoning is still right and this tool does not overturn it — **it
 * prints a population for a human to triage and asserts nothing.** But the
 * hand-check behind it has silently expired: there are **52** registered
 * commands now, not 24, and four of them had no caller. *A hand-check is a
 * measurement with a date on it; the population it described more than doubled.*
 *
 * ## ⚠ WHAT THIS CANNOT SEE — stated, because a skip reads as a pass
 *
 * - **Wrong-action wiring.** A control pointing at its neighbour's command is
 *   reachable and wrong; reachability cannot see it. That is the probe suite's
 *   wrong-action sweep, not this.
 * - **A door that exists but is unreachable in practice** — behind a disabled
 *   control, an impossible precondition, or a dialog nothing opens.
 * - **Callers in a sibling repo.** `src/ui/common/` and `src/updater/core/` are
 *   portable modules; their callers may live in Draft or Sequence and this must
 *   not guess. Flagged, never judged.
 * - ⚠⚠ **A DOOR DELETED WITHOUT REGENERATING THE REGISTER.** LENS C's stage 1
 *   reads `register-gaps.json`, a COMMITTED artefact. Measured 2026-09-07:
 *   deleting `PreflightDialog.tsx` and its menu label from a tree whose
 *   `register-gaps.json` still cites `Document ▸ Preflight…` leaves the row
 *   filtered out at stage 1 — it never reaches the door search, and the lens
 *   goes quiet. **This lens is only as fresh as the artefact it reads.** Run
 *   the census before trusting a clean LENS C on a tree whose UI has moved.
 *
 *     node --import tsx tools/register-reachability.mjs
 *     node --import tsx tools/register-reachability.mjs --root /path/to/tree
 *     node --import tsx tools/register-reachability.mjs --json
 *
 * ⚠ `--root` is what makes a before/after shot possible at all: point it at a
 * `git archive` of an older commit and the same code measures the older tree.
 */
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { stripComments } from "../src/engine/testing/stripComments.ts";

const argv = process.argv.slice(2);
const JSON_OUT = argv.includes("--json");
const rootArg = argv.indexOf("--root");
const ROOT = resolve(rootArg >= 0 ? argv[rootArg + 1] : ".");

const SRC = join(ROOT, "src");
const LIB_RS = join(ROOT, "src-tauri", "src", "lib.rs");
const GAPS = join(ROOT, "register-gaps.json");

for (const [what, path] of [["src/", SRC], ["lib.rs", LIB_RS], ["register-gaps.json", GAPS]]) {
  if (!existsSync(path)) {
    console.error(`register-reachability: no ${what} under ${ROOT} — wrong --root?`);
    process.exit(2);
  }
}

/* ── LENS B — the IPC seam, reverse direction ─────────────────────────────── */

/**
 * ⚠⚠ **Both patterns below are PINNED to `src/ipc/ipcSeam.test.ts`.** They are
 * copied verbatim, not re-derived, because a second instrument pointed at the
 * same seam with slightly different regexes would disagree with the guard and
 * neither would be obviously wrong. If ipcSeam's change, change these — and the
 * self-check below fails loudly if either stops reading.
 *
 * ⚠ The `generate_handler!` matcher takes the LAST path segment however deep the
 * path: `db::version::version_list_commits` is three segments, and a two-segment
 * pattern captures `version` and never sees the command name. ipcSeam's header
 * records that this false alarm looks exactly like the defect it exists to
 * catch.
 */
const INVOKE = /invoke\s*(?:<[\s\S]*?>)?\s*\(\s*["']([a-z_0-9]+)["']/g;
const HANDLER_ENTRY = /((?:[a-z_0-9]+\s*::\s*)+)([a-z_0-9]+)/g;

/** Product `.ts`/`.tsx` under `src/`. Tests excluded — see below. */
function sources(dir) {
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...sources(p));
    else if (/\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) out.push(p);
  }
  return out;
}

/**
 * Registered commands, with the Rust module each came from.
 *
 * ⚠ The module is kept because it is the only mechanical handle for joining a
 * command to a register row — see `rowsFor` below. It is a HINT, not a mapping.
 */
function registered() {
  const src = readFileSync(LIB_RS, "utf8");
  const open = src.indexOf("generate_handler![");
  if (open < 0) throw new Error("no generate_handler! in lib.rs — has the invoke seam moved?");
  const start = open + "generate_handler![".length;
  const end = src.indexOf("]", start);
  if (!(end > start)) throw new Error("generate_handler! is not closed — cannot read it");
  /**
   * ⚠⚠⚠ **RUST COMMENTS ARE STRIPPED, AND A MUTATION IS WHY.**
   *
   * Measured 2026-09-07. Commenting `// print::printer_input_slots,` out of the
   * handler block left this reporting **52 registered and the command still
   * orphaned** — a command that is no longer registered at all, printed as a
   * capability with no door. A FALSE POSITIVE, and the mutation survived, which
   * means the check was vacuous in that direction rather than the code correct.
   *
   * ▶ The discriminator that made it a diagnosis instead of a guess: DELETING
   * the same line **is** caught (52 → 51, the orphan disappears). So `lib.rs`
   * genuinely is read and the mutation genuinely reached this function — the
   * hole is specifically Rust comments, nothing wider.
   *
   * ⚠⚠ `src/ipc/ipcSeam.test.ts:99` reads `lib.rs` raw and inherits the same
   * hole, in the opposite and more dangerous direction: for its check a
   * commented-out registration makes an invoked command falsely appear
   * REGISTERED, so a real "command not found" would pass. **No live instance —
   * `lib.rs` has no commented-out registrations today — so this is latent, not
   * a defect on the tree.** Fixing it there is a separate job and is not mine.
   *
   * ⚠ `engine/testing/stripComments.ts` is deliberately NOT used here: it is a
   * JS/TS lexer, and Rust's lifetime syntax (`'a`) opens a string literal it can
   * never close. Inside a `generate_handler!` block there is nothing but paths,
   * commas, whitespace and comments — no string literals at all — so a scoped
   * strip is both safe and auditable. The assertion below is what keeps that
   * claim honest: the day a quote appears in this block, the assumption has
   * broken and this refuses to guess.
   */
  const block = src
    .slice(start, end)
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/\/\/[^\n]*/g, " ");
  /**
   * ⚠⚠ **STRIP FIRST, THEN ASSERT — and the first version had it backwards.**
   * Asserting on the RAW block threw on the real `lib.rs`, because two of its
   * comments contain apostrophes: *"the file chooser's filesystem"* and
   * *"Draft's `print/mod.rs`"*. Those are not string literals and nothing was
   * wrong with the block; the check was.
   *
   * ▶ It is worth what it cost: an apostrophe in a trailing comment is exactly
   * the shape that desynchronised Draft's stripper, and it is the argument for
   * not pointing a JS/TS lexer at Rust in the first place. Checked AFTER the
   * strip, a surviving quote really would mean a string literal had appeared
   * and the assumption behind this had broken.
   */
  if (/["']/.test(block)) {
    throw new Error(
      "a quote survived the comment strip inside generate_handler! — the " +
        "no-string-literals assumption behind it is broken; read it by hand",
    );
  }
  const out = new Map();
  for (const m of block.matchAll(HANDLER_ENTRY)) {
    out.set(m[2], m[1].replace(/\s|::/g, "").replace(/^.*?(\w+)$/, "$1"));
  }
  return out;
}

/**
 * Every `invoke("name")` in product source, with comments STRIPPED.
 *
 * ⚠⚠ **ipcSeam reads raw text and this does not, deliberately.** For ipcSeam's
 * direction a commented-out `invoke("x")` is harmless noise. For THIS direction
 * it is a false door: a call that exists only inside a comment would mark a
 * genuinely orphaned command as reached, and the orphan would never be reported.
 * Stripping can only ever ADD orphans here, never hide one.
 *
 * ⚠ `stripComments` from `engine/testing/`, never a regex. The naive form
 * deletes the rest of any line after a `//` inside a string — a URL is enough,
 * and a guard went blind over a shippable sentence that way (22 sites, 14 files,
 * 2026-09-06).
 */
function invocations() {
  const found = new Map();
  for (const file of sources(SRC)) {
    const text = stripComments(readFileSync(file, "utf8"));
    for (const m of text.matchAll(INVOKE)) {
      const line = text.slice(0, m.index).split("\n").length;
      if (!found.has(m[1])) found.set(m[1], []);
      found.get(m[1]).push(`${relative(ROOT, file)}:${line}`);
    }
  }
  return found;
}

const reg = registered();
const inv = invocations();

/**
 * ⚠⚠ **A sweep that reads nothing PASSES and reports the seam sound for ever.**
 * ipcSeam carries the same three checks for the same reason. Without them this
 * tool's happiest possible output — "0 orphans" — is also its failure mode.
 */
const sanity = [];
if (reg.size < 10) sanity.push(`only ${reg.size} registered commands — lib.rs is not being read`);
if (inv.size < 10) sanity.push(`only ${inv.size} distinct invocations — sources are not being read`);
if (![...inv.values()].flat().some((w) => w.includes("src/ipc/")))
  sanity.push("no invocation found under src/ipc/ — the reader is looking in the wrong place");
if (sanity.length) {
  console.error("register-reachability: SELF-CHECK FAILED\n  " + sanity.join("\n  "));
  process.exit(2);
}

const ipcOrphans = [...reg.keys()].filter((c) => !inv.has(c)).sort();

/* ── LENS A — door-census's four TypeScript shapes ────────────────────────── */

/**
 * ⚠ Imported from the TREE BEING MEASURED, and run with its cwd, because
 * door-census walks `"src"` relative to cwd at import time. That keeps a
 * before/after shot honest: the old tree is scored by the old tool.
 *
 * ⚠⚠ Imported rather than re-implemented — door-census exports `census()`
 * precisely so a caller runs the same code as its CLI. A re-implementation would
 * be a second instrument pointed the same way, free to agree with itself while
 * both drifted.
 */
const DOOR_CENSUS = join(ROOT, "tools", "door-census.mjs");
/**
 * ⚠⚠ **A TREE OLDER THAN THE INSTRUMENT IS A REAL CASE, NOT AN ERROR.**
 * `door-census.mjs` was written 2026-09-05; pointing `--root` at anything before
 * that — which is exactly what a before-shot does — finds no such file. This
 * degrades and SAYS SO. It must never silently report `0 orphans`, which is
 * indistinguishable from a clean tree and is the failure mode this whole tool
 * is built around.
 */
let doors = null;
if (existsSync(DOOR_CENSUS)) {
  const cwd0 = process.cwd();
  process.chdir(ROOT);
  const { census } = await import(pathToFileURL(DOOR_CENSUS).href);
  doors = census();
  process.chdir(cwd0);
}

/* ── The join onto register rows ──────────────────────────────────────────── */

const gaps = JSON.parse(readFileSync(GAPS, "utf8"));

/**
 * Register rows a Rust module plausibly belongs to.
 *
 * ⚠⚠ **A HINT, and labelled as one everywhere it is printed.** The rule is
 * mechanical and stated: a command registered as `print::printer_input_slots`
 * has module `print`, and a row citing an action named `print.*` is a candidate.
 * Nothing in the register names a Rust command, so there is no exact join to be
 * had — and inventing one that looks exact would be worse than saying so.
 *
 * ⚠ The last delete-list built by joining names collapsed under checking, three
 * false positives out of four. Every row this prints is for a human to verify.
 */
function rowsFor(module) {
  const hits = gaps.rows.filter((r) =>
    r.evidence.some((e) => new RegExp(`(^|\\b)${module}\\.`, "i").test(e)),
  );
  return hits;
}

const ipcRows = ipcOrphans.map((cmd) => {
  const module = reg.get(cmd);
  const rows = rowsFor(module);
  return {
    command: cmd,
    module,
    candidateRows: rows.map((r) => ({ op: r.op, status: r.status, evidence: r.evidence })),
  };
});

/**
 * LENS A's orphans, with any register row whose evidence names the symbol.
 *
 * ⚠ Evidence strings are tool names, setting keys, markup fields, menu labels
 * and action names — **not exported symbol names**. So this join is expected to
 * be sparse, and a symbol matching nothing is the normal case, not a bug in the
 * join. Recorded here because "we tried and it found nothing" is a measurement.
 */
const tsRows = (doors?.orphans ?? []).map((o) => ({
  ...o,
  namedByRows: gaps.rows
    .filter((r) => r.evidence.some((e) => new RegExp(`\\b${o.name}\\b`).test(e)))
    .map((r) => ({ op: r.op, status: r.status })),
}));

/* ── LENS C — action-only rows: evidence of a CAPABILITY, not of a SURFACE ── */

/**
 * **The rule is the repo's own, not mine.** `aed8cde` (2026-09-02), the commit
 * that gave Preflight a surface, ends:
 *
 *   > an action-only row is evidence of a CAPABILITY, not of a SURFACE.
 *
 * Its register row read `present` on evidence `["preflight.check"]` — a single
 * conductor action, reachable only through the AI assistant, in a build that has
 * no AI transport. A user without an API key could not run it at all, and the
 * register called it Ships.
 *
 * ## ⛔ THE OBVIOUS LENS IS REFUTED BY THE VERY CASE IT MUST CATCH
 *
 * The natural design is "an action nothing dispatches from `src/ui/` has no
 * door". **Measured 2026-09-07: it cannot see the Preflight fix at all.**
 *
 *   pre-fix  (aed8cde^): 98 of 132 actions undispatched · preflight.check among them
 *   post-fix (today)   : 98 of 132 actions undispatched · preflight.check STILL among them
 *
 * The number does not move and the case is flagged on BOTH sides, so it fails
 * the oracle in both directions. The reason is structural: **a door does not
 * have to go through the conductor.** `PreflightDialog.tsx` imports `preflight()`
 * from `engine/preflight/rules` and calls it directly; it never dispatches
 * `preflight.check`. The action registry is the ASSISTANT's surface, not the
 * UI's, and 74% of actions being undispatched from `src/ui/` is the design
 * working, not 98 missing doors.
 *
 * ▶ That population was measured and thrown away rather than shipped as a second
 * lens. A tool printing 98 rows of which none is a defect is worse than no tool.
 *
 * ## What is left, and it is in two stages
 *
 * **Stage 1** — rows the REGISTER cannot vouch for: `present`/`partial` rows
 * whose evidence contains no surface term at all. This is a statement about the
 * register's evidence, not yet about the product.
 *
 * **Stage 2** — does the PRODUCT have a door anyway? Searches `src/ui/` for the
 * row's own significant words. ⚠⚠ **Stage 2 is what makes this an instrument
 * rather than a re-reading of the register**: measured today, 12 rows reach
 * stage 1 and **11 of them have a door the register's evidence simply did not
 * capture** — `Reduce file size`, `Repair PDF` and `Summary report` all have
 * menu items. Reporting stage 1 alone would be a 12-row list with one real
 * finding in it.
 *
 * ⚠ Stage 2 CLEARS on any hit and never convicts on one. A hit is printed with
 * the file that produced it so a human can see whether it is a real door or a
 * word appearing in unrelated prose. **A zero is the finding**; everything else
 * is for reading.
 */
const SURFACE_EVIDENCE = [/▸/, /^tool:/, /^panel:/, /^setting:/, /^line style:/, /^measure as:/, /^dimension type:/];

/**
 * ⚠ Words too generic to prove a door. A stage-2 hit on "file" or "report"
 * would clear almost every row against almost any file, and a false CLEAR is the
 * dangerous direction — it hides a real finding rather than adding noise.
 */
const STOPWORDS = new Set([
  "the", "and", "for", "with", "from", "into", "per", "pdf", "file", "files", "page", "pages",
  "document", "documents", "markup", "markups", "size", "report", "check", "set", "list", "read",
  "saved", "standards", "linear", "wizard", "action", "actions",
]);

/**
 * ⚠⚠⚠ **COMMENTS STRIPPED, AND THE FIRST VERSION DID NOT — IT CLEARED THE ONE
 * CASE THIS LENS EXISTS TO CATCH.**
 *
 * Measured 2026-09-07 against `aed8cde^`, the tree where Preflight was known to
 * have no surface. Stage 2 reported **3 hits and CLEARED it**:
 *
 *   src/ui/common/PlotInkControls.tsx:10   " * The preflight report has always read …"
 *   src/ui/common/PlotSheetsControl.tsx:62 " … checking is the whole point of a preflight."
 *   src/ui/panels/AiPanel.tsx:309          "{/* Not a greyed button …  `preflight` returns" (sic)
 *
 * **All three are comments.** Not one is a control. A false CLEAR is the
 * dangerous direction here — it hides a real finding instead of adding noise —
 * and this one hid the oracle itself.
 *
 * ⚠ The lesson was already written down IN THIS FILE, in LENS B, and I did not
 * apply it one function later. *A lesson recorded in one place is not a lesson
 * applied* — the repo's own phrase for exactly this, and it cost the same hour
 * again.
 */
const uiFiles = existsSync(join(SRC, "ui")) ? sources(join(SRC, "ui")) : [];
const uiText = new Map(uiFiles.map((f) => [relative(ROOT, f), stripComments(readFileSync(f, "utf8"))]));

/** Significant words of a row's `op`, lowercased, stopwords and short words dropped. */
function opTokens(op) {
  return [...new Set(op.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 5 && !STOPWORDS.has(w)))];
}

const surfaceless = gaps.rows
  .filter((r) => r.status === "present" || r.status === "partial")
  .filter((r) => r.evidence.length && !r.evidence.some((e) => SURFACE_EVIDENCE.some((s) => s.test(e))))
  .map((r) => {
    const tokens = opTokens(r.op);
    const hits = [];
    for (const [file, text] of uiText) {
      for (const t of tokens) {
        if (new RegExp(t, "i").test(text)) hits.push({ file, token: t });
      }
    }
    return { op: r.op, status: r.status, evidence: r.evidence, tokens, hits };
  });

const noDoor = surfaceless.filter((r) => !r.hits.length);

const result = {
  root: ROOT,
  registered: reg.size,
  invokedDistinct: inv.size,
  ipcOrphans: ipcRows,
  tsScanned: doors?.scanned ?? null,
  tsOrphans: doors?.orphans.length ?? null,
  tsOrphansNamedByARow: tsRows.filter((t) => t.namedByRows.length).length,
  registerRows: gaps.rows.length,
  surfacelessRows: surfaceless.length,
  surfacelessWithNoDoor: noDoor.length,
};

if (JSON_OUT) {
  console.log(JSON.stringify({ ...result, tsRows }, null, 1));
} else {
  console.log(`register-reachability — root ${ROOT}`);
  console.log(
    `  register rows ${gaps.rows.length} · Rust commands registered ${reg.size} · ` +
      `distinct invoked ${inv.size} · TS symbols scanned ${doors?.scanned ?? "n/a"}`,
  );

  console.log(`\n▶ LENS B — registered Rust commands with NO invoke() anywhere in src/: ${ipcOrphans.length}`);
  for (const r of ipcRows) {
    console.log(`\n  ⛔ ${r.command}   (registered as ${r.module}::${r.command})`);
    if (!r.candidateRows.length) {
      console.log(`       no register row cites a "${r.module}.*" action — this capability has no row`);
    }
    for (const c of r.candidateRows) {
      console.log(`       candidate row (HINT, verify by hand): [${c.status}] ${c.op}`);
      console.log(`         evidence: ${c.evidence.join(" · ")}`);
    }
  }

  if (!doors) {
    console.log(
      "\n▶ LENS A — UNAVAILABLE on this tree: tools/door-census.mjs does not exist\n" +
        "    at this commit (it was written 2026-09-05). Reported as absent rather\n" +
        "    than as zero orphans, which would read as a clean tree.",
    );
  } else {
  console.log(
    `\n▶ LENS A — TS symbols reachable only from tests: ${doors.orphans.length} ` +
      `(of which named by a register row: ${result.tsOrphansNamedByARow})`,
  );
  for (const t of tsRows.filter((t) => t.namedByRows.length)) {
    console.log(`  ⛔ ${t.name} (${t.home}) — named by ${t.namedByRows.map((r) => `[${r.status}] ${r.op}`).join(", ")}`);
  }
  if (!result.tsOrphansNamedByARow) {
    console.log(
      "  none. ⚠ EXPECTED, not a clean bill of health: register evidence names\n" +
        "  tools, settings, fields, menu labels and actions — never exported symbol\n" +
        "  names. There is no join to be had here, which is itself the finding.",
    );
  }
  }

  console.log(
    `\n▶ LENS C — present/partial rows the register cannot vouch for ` +
      `(no surface evidence): ${surfaceless.length}`,
  );
  /**
   * ⚠⚠ **PRINTED, NOT ONLY DOCUMENTED — this is an EXPIRY CONDITION on the
   * number above.** Stage 1 reads `register-gaps.json`, a committed artefact.
   * Delete a door from `src/` without regenerating the census and the row is
   * filtered out on stale evidence: it never reaches the door search and this
   * lens goes quiet at exactly the wrong moment. Measured by mutation
   * 2026-09-07. A reader who sees a clean LENS C and does not see this line is
   * being told less than the tool knows.
   */
  console.log(
    "    ⚠ EXPIRY: stage 1 reads register-gaps.json, a COMMITTED artefact. A door\n" +
      "      deleted from src/ without regenerating the census is filtered out here\n" +
      "      on stale evidence and never reaches the door search. Regenerate the\n" +
      "      census FIRST; a clean LENS C over a stale artefact means nothing.",
  );
  console.log(
    `    of which NO door found in src/ui/ either: ${noDoor.length}` +
      (noDoor.length ? "   ⛔ these are the findings" : "   ✅ every one has a door the evidence missed"),
  );
  let cleared = 0;
  for (const r of surfaceless) {
    const mark = r.hits.length ? "  " : "⛔";
    console.log(`\n  ${mark} [${r.status}] ${r.op}`);
    console.log(`       evidence: ${r.evidence.join(" · ")}`);
    if (!r.hits.length) {
      console.log(`       NO src/ui/ file mentions any of: ${r.tokens.join(", ") || "(no significant words)"}`);
    } else {
      const shown = [...new Map(r.hits.map((h) => [h.file, h])).values()].slice(0, 3);
      console.log(
        `       door? ${r.hits.length} hit(s), e.g. ` +
          shown.map((h) => `${h.file} ("${h.token}")`).join(", ") +
          "  — CLEARED, verify the hit is a control and not prose",
      );
      cleared++;
    }
  }

  if (cleared) {
    console.log(
      `\n    ⚠ ${cleared} row(s) CLEARED by a word match, which is the WEAKER half of\n` +
        "      this lens. A clear means some src/ui/ file contains one of the row's\n" +
        "      words — not that a control exists. Read the named file before treating\n" +
        "      a clear as a door.",
    );
  }

  console.log(
    "\n⚠ This is a POPULATION, not a verdict, and it asserts nothing.\n" +
      "  A registered command with no caller may be deliberate groundwork, a\n" +
      "  portable module whose caller lives in a sibling repo, or a promise the\n" +
      "  register certifies and nobody can reach. The difference is what\n" +
      "  COMMAND_REGISTER.html claims — read the row, then read the source.\n" +
      "  Every candidate row above is a HINT from a module-name rule. Verify it.",
  );
}
