#!/usr/bin/env node
/**
 * REPORT — every `file:line` pin in `src/` and `tools/`, and what the line it names
 * actually holds.
 *
 * ## ⚠⚠ WHY THIS EXISTS BESIDE `pathCitations.test.ts`, WHICH ALREADY GUARDS PINS
 *
 * That test fails a pin whose file is gone, whose line is out of range, or whose line is
 * BLANK. Those are the cases a machine can be certain about. It cannot fail a pin that
 * names a perfectly ordinary line which simply is not the one the prose means — and that
 * is the common case, because every insert above a target moves it silently.
 *
 * ▶ Measured 2026-10-02, the day this was written: `registry.ts` said "`App.tsx:2664` (sic)
 * fires this on every open (`void ensurePageLabels(id)`)". `App.tsx:2664` (sic) was `);` and
 * the real call was at **3221** — stale by 557 lines, in three separate files, passing
 * the guard the whole time. It only became a FAILURE when an unrelated commit shifted it
 * one line further onto whitespace.
 *
 * ## ⚠⚠⚠ "SUSPECT" IS A LEAD, NOT A VERDICT — AND THE COUNT IS A FLOOR
 *
 * This tool flags a pin whose target is a blank line, a lone closing brace, an `import`,
 * or bare comment punctuation: lines prose almost never means to cite. **It cannot read
 * the prose.** A pin that has drifted onto a normal-looking wrong line passes this tool
 * exactly as it passes `pathCitations` — `App.tsx:2664` (sic) → `);` is caught here only
 * because `);` is punctuation, and `frameInset: {` would not have been.
 * ▶ So the number it prints is a FLOOR on how many pins are wrong, never a count. Do not
 * report "N stale pins"; report "N suspect, M traced".
 *
 * ## ▶ THE REPAIR IS TO QUOTE, NOT TO RENUMBER
 *
 * Renumbering buys one commit of accuracy. **Quote the code the prose is about** — a
 * quote either still matches or it does not, which is a thing a reader (and a grep) can
 * check, and it cannot drift silently. ⚠ And a repaired comment must not re-spell the
 * dead pin in `file:line` form: that re-arms this tool and `pathCitations` against text
 * that is deliberately historical.
 *
 * ## The two escape hatches, and neither is new
 *
 * - **`(sic)`** on the SAME LINE as the citation — the existing convention
 *   (`sectionCitations.test.ts`: "a citation QUOTED WITH ITS ERROR INTACT"; its own note
 *   records that putting `(sic)` on the next line of a wrapped comment does not work).
 *   `pathCitations` already skips such lines; so does this.
 * - **The self-exclusion below.** See `EXCLUDED`.
 *
 *   node tools/pin-sweep.mjs            # report
 *   npm run pins
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, basename, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const SCAN = /\.(ts|tsx|mjs)$/;
/* ⚠ The SAME pattern and marker as `pathCitations.test.ts`, deliberately: two tools that
   disagree about WHICH pins exist would make every difference between them unreadable. */
const PIN = /\b([A-Za-z0-9_\-./]+\.(?:ts|tsx|mjs|rs|css|json)):(\d+)\b/g;
const SIC = "(sic)";
const IGNORED = "src-tauri/gen";

/**
 * ⚠⚠ **THE SELF-EXCLUSION, AND IT IS SAID HERE RATHER THAN DONE QUIETLY.**
 *
 * A census that scans for a pattern will find that pattern in its own prose, and in the
 * prose of the guard it stands beside. `pathCitations.test.ts` names three example pins
 * while explaining what a pin is; this file names `App.tsx:2664` (sic) while explaining why it
 * was wrong. Neither is a claim about those lines, and "fixing" them would destroy the
 * explanation.
 *
 * ▶ CLAUDE.md records the general form, measured on `devDirUse.test.ts`: a self-scanning
 * census "matched every pattern it hunts, inside its own failure messages… Exclude the
 * census from its own scan, and SAY SO WHERE YOU DO IT." This is where.
 * ⚠ The cost is real and is the reason the list is two entries and not a convenience: a
 * genuinely stale pin inside either file is invisible to this tool. Check them by hand.
 */
const EXCLUDED = new Set(["src/engine/testing/pathCitations.test.ts", "tools/pin-sweep.mjs"]);

/** A line prose almost never means to cite. ⚠ Necessary, not sufficient — see the header. */
const suspect = (s) => {
  const t = s.trim();
  return t === "" || /^[}\])];?,?$/.test(t) || /^\*\/?$/.test(t) || t.startsWith("import ") || t === "{";
};

const tree = [];
for (const dir of ["src", "tools"]) {
  (function walk(d) {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.name === "node_modules" || e.name === ".git") continue;
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else tree.push(p);
    }
  })(join(ROOT, dir));
}

/* Resolve a pin's path the way a reader would: an exact tail, else a unique basename. */
const resolvePin = (raw) => {
  const exact = tree.filter((f) => f.endsWith("/" + raw));
  if (exact.length === 1) return exact[0];
  const byName = tree.filter((f) => basename(f) === basename(raw));
  return byName.length === 1 ? byName[0] : null;
};

/**
 * `--all` prints EVERY resolved pin with the line it points at — not only the suspects.
 * ⚠ It exists because of the floor: a pin on a normal-looking wrong line is invisible to
 * `suspect()`, and the only instrument for that is a person reading the citation's prose
 * beside the line it names. This makes that reading one command instead of sixty lookups.
 */
const ALL = process.argv.includes("--all");
let checked = 0;
let unresolved = 0;
const hits = [];
const every = [];
for (const file of tree.filter((f) => SCAN.test(f))) {
  const rel = relative(ROOT, file);
  if (EXCLUDED.has(rel)) continue;
  readFileSync(file, "utf8")
    .split("\n")
    .forEach((line, i) => {
      if (line.includes(SIC)) return;
      for (const m of line.matchAll(PIN)) {
        if (m[1].startsWith(IGNORED)) continue;
        const target = resolvePin(m[1]);
        if (!target) {
          unresolved++;
          continue;
        }
        const lines = readFileSync(target, "utf8").split("\n");
        const n = Number(m[2]);
        if (n < 1 || n > lines.length) continue; /* pathCitations fails this; not ours to repeat */
        checked++;
        every.push({ at: `${rel}:${i + 1}`, pin: m[0], holds: lines[n - 1].trim() || "(blank)", says: line.trim() });
        if (suspect(lines[n - 1])) {
          hits.push({ at: `${rel}:${i + 1}`, pin: m[0], holds: lines[n - 1].trim() || "(blank)" });
        }
      }
    });
}

/* ⚠⚠ ANTI-VACUITY: a sweep that resolved nothing would print "0 suspect" and read as a
   clean bill of health. Assert the POPULATION first — CLAUDE.md, "assert on the SIZE
   first, then the content". */
if (checked < 20) {
  console.error(`pin-sweep: only ${checked} pin(s) resolved — the scan found almost nothing, which is a BUG in the scan, not a clean result.`);
  process.exit(2);
}

console.log(`pins resolved and checked: ${checked}${unresolved ? `  (${unresolved} unresolved, not checked)` : ""}`);
console.log(`SUSPECT — the target is blank, a lone brace, an import, or comment punctuation: ${hits.length}`);
console.log("⚠ SUSPECT is a LEAD, not a verdict, and this count is a FLOOR: a pin that drifted onto a");
console.log("  normal-looking wrong line passes this tool. Repair by QUOTING the code, not renumbering.\n");
for (const h of hits) console.log(`${h.at}\n    cites ${h.pin}\n    -> ${JSON.stringify(h.holds)}\n`);

if (ALL) {
  console.log(`\nEVERY PIN (${every.length}) — read the citing line beside what it points at:`);
  for (const e of every) console.log(`\n${e.at}\n    says:  ${e.says.slice(0, 150)}\n    cites ${e.pin}\n    -> ${JSON.stringify(e.holds.slice(0, 150))}`);
}
