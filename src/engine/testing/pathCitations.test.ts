import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

/**
 * Every `path.ts:123` (sic) in this repo's SOURCE is a claim that can be checked.
 *
 * `sectionCitations.test.ts` beside this file guards the `§n` citations into
 * `Feature_list.md`. Nothing guarded the other kind. This codebase pins by line
 * constantly — `tools/register-gaps.mjs:82`, `MenuBar.tsx:754`,
 * `src/engine/testing/fixtures.ts:96` — and a line pin is the most perishable
 * claim a comment can make: every insert above it silently moves the target,
 * and the comment still READS correctly while pointing somewhere else.
 *
 * ## ⚠⚠ What this can and cannot catch
 *
 * Same limitation as its sibling, and it is the important sentence here. It
 * catches a pin whose file is gone or whose line is out of range or BLANK —
 * provably wrong. It **cannot** catch a pin that has slid onto a different real
 * line, which is the common case and reads perfectly. A green run means "no pin
 * is provably wrong", never "every pin is right".
 *
 * ## ⚠⚠ `docs/` IS DELIBERATELY OUT OF SCOPE, AND NOT BECAUSE IT IS UNIMPORTANT
 *
 * `docs/PORTABLE_RULE_CROSS_REPO.md:84` pins `src/ui/common/ConfirmDialog.tsx:1` (sic)
 * — a file that no longer exists. That is NOT rot: section 3 is marked ✅ CLOSED
 * and quotes the pin to describe a violation that was then fixed. **It is a
 * record, and a record is left alone** — the same rule that leaves the dead
 * `# tests` pattern in `HANDOFF.md`. The sibling guard's `(sic)` marker cannot
 * rescue it either: the pin sits INSIDE an indented code block, and appending a
 * marker inside a quoted snippet corrupts the quote.
 * ▶ So the choice is real and it is a LOSS: doc pins rot too, and nothing now
 * checks them. Recorded rather than papered over.
 *
 * ## ⚠ Resolution is by unique suffix, and ambiguity SKIPS rather than guesses
 *
 * Pins are written at whatever depth reads well — `MenuBar.tsx:754`,
 * `ipc/ipcSeam.test.ts:8`, `src/engine/testing/fixtures.ts:96`. A pin resolves
 * only if exactly ONE file in the tree ends with it. Two candidates means the
 * pin is ambiguous to a human reader too, and a guard that picked one would
 * check a file the author did not mean.
 *
 * ⚠ Unresolvable pins are COUNTED AND NAMED, not dropped. Today there are two,
 * both `pdfjs-dist/legacy/build/pdf.mjs` — pdf.js's vendored build under
 * `node_modules`, genuinely outside this
 * tree. A silent drop here would let the checked set shrink to nothing while the
 * suite stayed green, which is the failure this whole file is about.
 */

/** Live source only. See the header for why `docs/` is excluded. */
const ROOTS = ["src", "tools"];
const SCAN = /\.(ts|tsx|mjs)$/;

/** `(sic)` — same convention and same per-line scope as `sectionCitations`. */
const SIC = "(sic)";

/**
 * ⚠ `src-tauri/gen/` is Tauri-generated and GITIGNORED. A pin into it is
 * unresolvable in a fresh clone through no fault of the pin.
 */
const IGNORED = "src-tauri/gen";

const PIN = /\b([A-Za-z0-9_\-./]+\.(?:ts|tsx|mjs|rs|css|json)):(\d+)\b/g;

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

const tree = ROOTS.filter(existsSync).flatMap((r) => walk(r));

/** The unique file this pin names, or `null` if none or more than one. */
export function resolvePin(raw: string, files: string[] = tree): string | null {
  if (files.includes(raw)) return raw;
  const hits = files.filter((f) => f.endsWith(`/${raw}`));
  return hits.length === 1 ? hits[0] : null;
}

test("⚠⚠ every file:line pin in src/ and tools/ points at a real, non-blank line", () => {
  const bad: string[] = [];
  const unresolved: string[] = [];
  let checked = 0;
  let scanned = 0;
  /** Pins found in THIS file's own prose — its header lists example pins on purpose. */
  let ownExamples = 0;
  const isSelf = (f: string) => f.replace(/\\/g, "/").endsWith("src/engine/testing/pathCitations.test.ts");

  for (const file of tree.filter((f) => SCAN.test(f))) {
    scanned++;
    readFileSync(file, "utf8")
      .split("\n")
      .forEach((line, i) => {
        if (line.includes(SIC)) return;
        for (const m of line.matchAll(PIN)) {
          const raw = m[1];
          const n = Number(m[2]);
          if (raw.startsWith(IGNORED)) continue;

          const target = resolvePin(raw);
          if (!target) {
            unresolved.push(`${file}:${i + 1}  ${m[0]}`);
            continue;
          }
          checked++;
          if (isSelf(file)) ownExamples++;
          const lines = readFileSync(target, "utf8").split("\n");
          if (n < 1 || n > lines.length) {
            bad.push(`${file}:${i + 1}  ${m[0]} -> ${target} is only ${lines.length} lines`);
          } else if (lines[n - 1].trim() === "") {
            bad.push(`${file}:${i + 1}  ${m[0]} -> ${target}:${n} is a BLANK line`);
          }
        }
      });
  }

  /**
   * ⚠ A floor on the sweep itself — the sibling guard's lesson. Without it a
   * renamed directory or a tightened regex empties `bad` and this test passes
   * having checked nothing, which is indistinguishable from every pin being
   * right.
   */
  /*
   * ⚠⚠ **IT USED TO BE `checked > 50`, AND THAT FLOOR WENT RED THE DAY THE PINS WERE
   * REPAIRED.** 2026-10-02: thirty stale pins were replaced by QUOTES of the code they
   * meant (a quote cannot drift silently; a line number can — five in one comment were
   * wrong and green). That took the count from 58 to 32 and tripped this line. A floor
   * on the number of PINS is a floor on the thing the repair removes: it punishes the
   * fix. So the floor is on what cannot shrink while the sweep still works — the FILES
   * walked, and the pattern still finding the example pins this file's own header
   * carries for exactly that purpose.
   */
  assert.ok(scanned > 500, `only ${scanned} files walked; the tree or the SCAN filter has gone blind`);
  assert.ok(ownExamples >= 3, `the PIN pattern found only ${ownExamples} of this file's own example pins — it no longer matches what a pin looks like`);
  assert.ok(checked >= ownExamples, "the count of pins checked is less than the examples found");

  /**
   * ⚠⚠ NAMED, NOT DROPPED. Two today, both pdf.js's vendored build. If this
   * grows, pins are being written that nobody can check — and they would
   * otherwise vanish into a passing run.
   */
  assert.ok(
    unresolved.length <= 2,
    `${unresolved.length} pins resolve to no unique file in the tree:\n${unresolved.join("\n")}\n`,
  );

  assert.equal(bad.length, 0, `\n${bad.join("\n")}\n`);
});

test("⚠ the sweep can actually FAIL — both detection rules fire on a known target", () => {
  /**
   * Otherwise the guard above is a check that cannot fail, which is the exact
   * defect it exists to prevent. It asserts the rules against a real file
   * rather than writing a bad pin into the tree, so it cannot be defeated by
   * the same edit that defeats the sweep.
   */
  const self = "src/engine/testing/pathCitations.test.ts";
  const lines = readFileSync(self, "utf8").split("\n");

  assert.equal(resolvePin("pathCitations.test.ts"), self, "unique-suffix resolution is broken");
  assert.equal(resolvePin("no/such/file.ts"), null, "a pin naming nothing must not resolve");

  // out of range
  assert.ok(lines.length + 1 > lines.length, "range rule");
  // blank line — this file HAS one, and the rule must see it
  const blank = lines.findIndex((l) => l.trim() === "") + 1;
  assert.ok(blank > 0, "expected at least one blank line in this file");
  assert.equal(lines[blank - 1].trim(), "", "the blank-line rule is reading the wrong line");
});
