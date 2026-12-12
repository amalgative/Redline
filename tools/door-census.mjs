#!/usr/bin/env node
/**
 * **Which capabilities have no DOOR** — exported symbols and store methods whose
 * only callers are tests.
 *
 * ## ⚠⚠⚠ WHY, AND IT HAPPENED FIVE TIMES IN TWO DAYS
 *
 * §138, Preflight, `recentFilesStore.remove`, `addTag`/`moveTag`, and
 * `hatchScale` — each written, exported and unit-tested, with **no route a user
 * could take to it**. Every gate reported them healthy, *because a test is a
 * caller*. The suite proves a function works; it cannot ask whether anybody can
 * reach it. Full account: `docs/CAPABILITIES_WITHOUT_DOORS.md`.
 *
 * ## ⚠⚠ THE HAND-ROLLED SCAN THAT FOUND FOUR OF THEM WOULD HAVE MISSED TWO
 *
 * It matched `export function` only. `recentFilesStore.remove` — **the defect
 * that prompted the census** — is a store method, and `hatchScale` is a model
 * field reachable through a store action. Neither is an `export function`. So
 * this looks at four shapes, not one:
 *
 *   1. `export function NAME`
 *   2. `export const NAME = (…) =>`   (arrow functions)
 *   3. `export const NAME = …`         (values, tagged separately — noisier)
 *   4. **store methods**, from each `src/state/*Store.ts` interface
 *
 * ## ⚠ WHAT IT DELIBERATELY DOES NOT DO
 *
 * ⛔ **It does not decide anything.** A symbol with no product caller may be
 * legitimate test scaffolding, groundwork for a signposted gap, or a real
 * defect — and the difference is *what the register claims about it*, which
 * this cannot read. An orphan under a **Signposted** row is honest groundwork;
 * the same orphan under **Ships** is a promise that cannot be kept. It prints a
 * population for a human to triage, and says so.
 *
 * ⚠ A store method is counted only from files that IMPORT its store. Bare-name
 * matching on `clear` or `remove` finds hundreds of unrelated hits and reports
 * a clean bill of health for a store nothing uses.
 *
 *     node tools/door-census.mjs            # the population
 *     node tools/door-census.mjs --quiet    # counts only
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const QUIET = process.argv.includes("--quiet");

/** Every .ts/.tsx under src/, with its text. */
const files = [];
(function walk(dir) {
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) {
      if (e !== "node_modules") walk(p);
    } else if (/\.(ts|tsx)$/.test(p)) files.push(p);
  }
})("src");
/**
 * ⚠⚠⚠ **COMMENTS ARE STRIPPED, and that is not tidiness.** `App.tsx` contains
 * the prose *"a symptom this fix exists to remove"*, which a bare-name search
 * counts as a call to `recentFilesStore.remove`. `classNames.test.ts` strips
 * comments for exactly this reason and records that reading them produced three
 * phantom findings. *A scan for a string is a scan for a spelling.*
 */
const strip = (src) => src.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/(^|[^:])\/\/[^\n]*/g, "$1 ");
const text = new Map(files.map((f) => [f, strip(readFileSync(f, "utf8"))]));
/** The raw text, for the declaration scans — stripping can shift line shapes. */
const raw = new Map(files.map((f) => [f, readFileSync(f, "utf8")]));
const isTest = (f) => /\.test\.(ts|tsx)$/.test(f);
const prod = files.filter((f) => !isTest(f));

/**
 * Places where "no product caller" is the CORRECT answer.
 *
 * ⚠ An allow-list, not a threshold. `src/engine/testing/` exists to be called
 * from tests; a fixture builder that shipped to users would be the defect.
 * ⚠⚠ `src/ui/common/` is the PORTABLE library kept byte-identical with Draft
 * and Sequence — its callers may live in a sibling repo, so this cannot see
 * them and must not guess.
 */
const ALLOW_DIR = [/^src\/engine\/testing\//, /^src\/ui\/common\//];
const ALLOW_NAME = [/^reset[A-Z]/, /ForTest$/, /Fixture$/, /^__/];

/**
 * Test-only helpers the NAME rules cannot recognise — enumerated, with reasons.
 *
 * ## ⚠⚠ WHY THIS IS A LIST AND NOT A PATTERN
 *
 * Both entries below say *"⚠ Tests only"* in their own doc comment, and the
 * obvious rule is to read that comment. **Measured 2026-09-06: it would exempt
 * exactly these two out of 50 orphans** — and it would hand anyone a bypass they
 * could type into a comment. An enumerated list costs the same two lines and
 * cannot be widened by accident.
 *
 * ⚠ `resetUnsavedTracking` sits beside `trackedDocCount` and IS exempt, purely
 * because it happens to start with `reset`. That is the naming convention doing
 * a job intent should do, and it is why this list exists rather than a third
 * name pattern.
 *
 * ⚠⚠ Adding a row LOWERS the baseline by one — see `doorCensus.test.ts`. It is
 * not free: a wrong row hides a real orphan permanently.
 *
 * ⛔⛔ **THAT ALMOST HAPPENED HERE.** `forgetVersionStore` was about to be listed
 * beside `trackedDocCount` on the strength of the words "For tests" in its doc.
 * The rest of that sentence is **"and for closing a document"** — and nothing
 * closes a document with it. It is a REAL orphan: `amedStore`'s `stores` map
 * grows by one entry per document opened and is never pruned, while the close
 * handler in `App.tsx` drops thirteen other kinds of per-document state.
 * ▶ An exemption is a claim that no caller is CORRECT. Read the whole sentence
 * before making it.
 */
const ALLOW_EXACT = [
  { name: "trackedDocCount", home: "src/engine/documents/unsaved.ts",
    why: "reads the unsaved-baseline map's size; exists so a test can prove the map is emptied on close" },
  /*
   * A CROSS-REPO CONSTANT HAS NO DOOR TO HAVE, which is a different thing
   * from a capability that is missing one. `SCHEMA_VERSION` is the markup wire
   * version (CLAUDE.md coupling 1, spec_hard H12.4); the editor AUTHORS it and
   * `amalgative_editor_servers` mirrors it. Its only job in this repo is to be
   * compared against that mirror by `schemaVersionDrift.test.ts` — a drift test
   * is the mechanism, not an accidental sole caller.
   * Exempted here rather than by raising BASELINE, because raising the
   * baseline would say "one more capability is unreachable" and that is not
   * what this is. The collab client will use it at the handshake; the
   * exemption can go then.
   */
  { name: "SCHEMA_VERSION", home: "src/engine/scene/markup.ts",
    why: "the markup WIRE version - authored here, mirrored in amalgative_editor_servers, and compared by schemaVersionDrift.test.ts. Nothing in this repo handshakes yet" },
];

const allowed = (file, name) =>
  ALLOW_DIR.some((r) => r.test(file)) ||
  ALLOW_NAME.some((r) => r.test(name)) ||
  ALLOW_EXACT.some((e) => e.name === name && file.endsWith(e.home));

export const allowExact = () => ALLOW_EXACT.map((e) => ({ ...e }));

/** Symbols, by shape. */
const found = [];
for (const f of prod) {
  const src = raw.get(f);
  for (const m of src.matchAll(/^export (?:async )?function (\w+)/gm)) {
    found.push({ name: m[1], home: f, kind: "function" });
  }
  for (const m of src.matchAll(/^export const (\w+)\s*(?::[^=]+)?=\s*(?:async\s*)?\(/gm)) {
    found.push({ name: m[1], home: f, kind: "arrow" });
  }
  for (const m of src.matchAll(/^export const (\w+)\s*(?::[^=]+)?=\s*(?!\(|async)/gm)) {
    found.push({ name: m[1], home: f, kind: "value" });
  }
}

/**
 * Store methods, from each store's own interface.
 *
 * ⚠ Scoped to files that import the store — see the header. The store's hook is
 * the thing to look for; `recentFilesStore.ts` exports `useRecentFilesStore`,
 * and only a file naming that can be calling `remove` on it.
 */
for (const f of prod.filter((p) => /src\/state\/\w+Store\.tsx?$/.test(p))) {
  const src = raw.get(f);
  const hook = (src.match(/export const (use\w+)/) ?? [])[1];
  if (!hook) continue;
  const iface = src.match(/interface \w+Store\b[^{]*\{([\s\S]*?)\n\}/);
  if (!iface) continue;
  for (const m of iface[1].matchAll(/^\s{2}(\w+)\s*:\s*\(/gm)) {
    found.push({ name: m[1], home: f, kind: "store method", hook });
  }
}

/** Count references outside the defining file, split test vs product. */
const orphans = [];
for (const s of found) {
  if (allowed(s.home, s.name)) continue;
  /**
   * ⚠⚠ **A store method is matched by SHAPE, not by bare name**, and the first
   * version was not. `remove`, `clear`, `record` are ordinary English words; a
   * `\bremove\b` search hit a comment in `App.tsx` and reported the method as
   * reached. Worse, it also made the category unable to FAIL — measured
   * 2026-09-05, deleting every real caller still reported zero orphans.
   * ▶ So: a property access `.name`, or a call `name(`. Both are how a store
   * method is actually used, and neither matches prose.
   */
  const re =
    s.kind === "store method"
      ? new RegExp(`\\.${s.name}\\b|\\b${s.name}\\s*\\(`, "g")
      : new RegExp(`\\b${s.name}\\b`, "g");
  let inProd = 0;
  let inTest = 0;
  for (const f of files) {
    if (f === s.home) continue;
    // ⚠ A store method only counts where its store is in scope.
    if (s.kind === "store method" && !text.get(f).includes(s.hook)) continue;
    const n = (text.get(f).match(re) ?? []).length;
    if (!n) continue;
    if (isTest(f)) inTest += n;
    else inProd += n;
  }
  // Used inside its own module is a private helper, not a missing door.
  const atHome = (text.get(s.home).match(re) ?? []).length - 1;
  if (inProd === 0 && atHome <= 0 && inTest > 0) orphans.push({ ...s, inTest });
}

/**
 * The population, for `doorCensus.test.ts` to guard.
 *
 * ⚠ Exported so the guard runs the SAME code as the CLI. A test re-implementing
 * the scan would be a second instrument pointed the same way — it could agree
 * with itself while both drifted from what the tool actually reports.
 */
export const census = () => ({ scanned: found.length, orphans });

/* ⚠ Only prints when RUN, not when imported. */
const RUN_DIRECTLY = process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/^.*\//, ""));
if (!RUN_DIRECTLY) {
  // imported by a test — nothing to print
} else {

const byKind = (k) => orphans.filter((o) => o.kind === k);
console.log(`door-census: ${found.length} symbols scanned, ${orphans.length} reachable only from tests`);
for (const k of ["function", "arrow", "value", "store method"]) {
  const rows = byKind(k);
  console.log(`  ${k.padEnd(13)} ${rows.length}`);
  if (!QUIET) for (const r of rows) console.log(`      ${r.name}  (${r.home})  ${r.inTest} test refs`);
}
console.log(
  "\n⚠ This is a POPULATION, not a verdict. Whether an orphan is a defect depends\n" +
    "  on what COMMAND_REGISTER.html claims about its feature: under a Signposted\n" +
    "  row it is honest groundwork; under Ships it is a promise nobody can keep.\n" +
    "  See docs/CAPABILITIES_WITHOUT_DOORS.md.",
);

}
