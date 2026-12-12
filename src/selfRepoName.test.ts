import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { basename, join, relative } from "node:path";
import { stripComments } from "./engine/testing/stripComments.ts";
import { VERSION } from "./version.ts";

/**
 * No gate in this repo may resolve a path through THIS repo's own folder name.
 *
 * ⚠⚠ **A SIBLING GUARD CANNOT SEE ITS OWN REPO — BY CONSTRUCTION.** Proved in
 * the Draft repo 2026-08-26, not argued: they pointed a gate's `ownRepo` at a
 * folder name that does not exist, and `printDrift` went RED while
 * `siblingRepoNames` stayed **GREEN**. The sibling guard looks at the
 * FILESYSTEM, and this defect is not on the filesystem — it is in the SOURCE.
 * That green is why this file exists and why it is a lint over our own text
 * rather than another check of what is beside us.
 *
 * ⚠ The failure it prevents is silent. `chooserDrift.test.ts` and friends
 * resolve siblings from `HERE`, so renaming our own checkout moves the anchor
 * with it — which is the measured reason our suite held at 3442 pass / **0
 * skipped** straight through the Editor → Redline folder rename. One refactor
 * to an absolute path removes that property and NO test goes red to say so:
 * the gate simply stops finding its target and skips, and a skip reads as a
 * pass in a summary. This file turns that into a failure.
 *
 * ⚠⚠ **THIS TEST MUST NEVER WRITE ITS OWN REPO NAME AS A LITERAL** — it derives
 * it from `basename()` of the tree it is running in. Hardcoding it here would
 * be precisely the bug being linted, in the linter, and it would keep passing
 * after a rename while every gate it protects had broken. There is a test below
 * that enforces exactly this about this file.
 *
 * ⚠ **It catches the LITERAL only.** A folder name assembled from a variable,
 * read from config, or built by template slips straight through — the
 * string-vs-shape trap this project keeps rediscovering, and the reason "we
 * have a guard for that now" is a dangerous sentence. This raises the floor. It
 * does not close the class.
 */

const HERE = fileURLToPath(new URL(".", import.meta.url));
const ROOT = join(HERE, "..");

/** This checkout's folder name, MEASURED. Never spelled out — see above. */
const OWN = basename(ROOT);

/** Source trees whose path expressions we police. */
const SCANNED = ["src", "tools", "scripts"];
const EXTENSIONS = [".ts", ".tsx", ".mjs", ".js"];
const SKIP_DIRS = new Set(["node_modules", "dist", "generated", ".git", "target"]);

/**
 * A file may opt out on a line by naming this marker, for the rare case where
 * the repo's own folder name genuinely belongs in a path — for example a
 * runbook string that is documentation rather than resolution.
 */
const OPT_OUT = "self-repo-name-ok";

function sourceFiles(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    let entries;
    try {
      entries = readdirSync(dir);
    } catch {
      return; // a scanned tree may legitimately not exist
    }
    for (const entry of entries) {
      if (SKIP_DIRS.has(entry)) continue;
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) walk(full);
      else if (EXTENSIONS.some((e) => entry.endsWith(e))) out.push(full);
    }
  };
  for (const tree of SCANNED) walk(join(ROOT, tree));
  return out;
}

/**
 * Does this line use `name` as a PATH rather than as a label?
 *
 * ⚠⚠ **The distinction is the whole point, and it is the SHAPE, not the
 * string.** The `product:` field in `version.ts` and `eula.ts` is a live
 * user-facing label that MUST say the product's name; the identical bytes
 * inside `join(...)` are a path that must not. A check keyed on the string
 * alone would demand the product rename itself, which is how a guard gets
 * deleted instead of fixed.
 *
 * Two shapes count, both taken from real defects found in sibling repos:
 *   1. adjacent to a path separator — `"…/Amalgative X"`, `"Amalgative X/src"`
 *   2. a quoted argument to `join()` / `resolve()` — Draft's actual four bugs
 *
 * ⛔ **A URL IS NOT A PATH** (2026-10-20, Redline going open for 0.7.5 — Sequence's rule, measured
 * on its public snapshot 2026-10-13). The vendored licence now carries
 * `publicRepo: "https://github.com/amalgative/Redline"`, and in a clone named `Redline` shape 1
 * read that as a path through the checkout. A URL names a web page, so it is removed before the
 * shapes are tried — except `file://`, which IS a path.
 */
export function usesNameAsPath(line: string, name: string): boolean {
  if (line.includes(OPT_OUT)) return false;
  const quoted = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // A URL names a web page, not a folder on this disk — except `file://`, which is a path.
  const text = line.replace(/\b(?!file:)[a-z][a-z0-9+.-]*:\/\/[^\s"'`)]*/gi, " ");
  if (new RegExp(`/\\s*${quoted}|${quoted}\\s*/`).test(text)) return true;
  return new RegExp(`\\b(join|resolve)\\s*\\(`).test(text) &&
    new RegExp(`["'\`]${quoted}["'\`]`).test(text);
}

/** Every line in the scanned trees that uses `name` as a path. */
function offendersFor(name: string): string[] {
  const offenders: string[] = [];
  for (const file of sourceFiles()) {
    const lines = readFileSync(file, "utf8").split("\n");
    lines.forEach((line, i) => {
      if (usesNameAsPath(line, name)) offenders.push(`${relative(ROOT, file)}:${i + 1}  ${line.trim()}`);
    });
  }
  return offenders;
}

test("⚠⚠ no gate resolves a path through THIS repo's own folder name", () => {
  const offenders = offendersFor(OWN);
  assert.deepEqual(
    offenders,
    [],
    `These resolve a path through this repo's OWN folder name ("${OWN}"), so renaming ` +
      `this checkout breaks them silently — the gate stops finding its target and SKIPS, ` +
      `and no sibling guard can see it because a sibling guard cannot see its own repo:\n  ` +
      offenders.join("\n  ") +
      `\n\nAnchor on \`import.meta.url\` instead, so the anchor moves with the checkout. ` +
      `If a line genuinely needs the name, mark it \`${OPT_OUT}\`.`,
  );
});

/**
 * ⚠ The teeth-check, per Draft's standard: prove the detector FIRES rather than
 * trusting that an empty offender list means clean. An assertion that has never
 * been shown to fail is not evidence of anything — this repo's whole
 * vacuous-pass history is that mistake in different costumes.
 */
test("⚠ the detector actually fires — a clean list is not proof of a working check", () => {
  const N = "Amalgative Example";
  assert.ok(usesNameAsPath(`const D = join(HERE, "..", "${N}", "src");`, N), "join() arg missed");
  assert.ok(usesNameAsPath(`const D = \`\${workspace}${N}/src/ui/\`;`, N), "path separator missed");
  assert.ok(usesNameAsPath(`const D = "/var/home/x/Dev/${N}";`, N), "absolute path missed");

  // ...and does NOT fire on the product label, which must keep saying the name.
  assert.ok(!usesNameAsPath(`  product: "${N}",`, N), "flagged a user-facing label");
  assert.ok(!usesNameAsPath(`<h4>${N}</h4>`, N), "flagged UI text");
  assert.ok(!usesNameAsPath(`const D = join(HERE, "..", "${N}"); // ${OPT_OUT}`, N), "opt-out ignored");
  // ⛔ A URL is not a path (2026-10-20) — the vendored licence's repository URL, and an issues URL.
  assert.ok(!usesNameAsPath(`  publicRepo: "https://github.com/amalgative/${N}",`, N), "flagged a URL at the end of a string");
  assert.ok(!usesNameAsPath(`assert.equal(u, "https://github.com/amalgative/${N}/issues/new");`, N), "flagged a URL");
  // ...but `file://` IS a path, and a path after a URL on the same line still counts.
  assert.ok(usesNameAsPath(`const u = "file:///x/${N}/src";`, N), "a file:// path missed");
  assert.ok(usesNameAsPath(`const u = "https://example.com"; const D = "/x/${N}";`, N), "a path after a URL missed");
});

/**
 * ⚠⚠ The control that keeps the whole file honest. If nothing is scanned, the
 * offender list is empty and the first test passes for the worst reason.
 */
test("⚠⚠ the scan is actually reading files — an empty scan passes vacuously", () => {
  const files = sourceFiles();
  assert.ok(files.length > 50, `scanned only ${files.length} source files — the walk is not reaching the tree`);
  assert.ok(OWN.length > 0 && OWN !== "." && OWN !== "/", `own folder name resolved to "${OWN}"`);
});

/**
 * ⚠⚠ See the header: a linter that hardcodes the name it lints for is the bug
 * it exists to catch, and it would stay green through the very rename that
 * breaks everything it protects.
 */
test("⚠⚠ THIS file derives the repo name and never spells it out", () => {
  /* ⚠ The CODE, not the prose: the header may tell the history of a rename, and a public clone
     is a folder named after the product, which that history mentions (see below). */
  const self = stripComments(readFileSync(join(HERE, "selfRepoName.test.ts"), "utf8"));
  assert.ok(
    !self.includes(OWN),
    `selfRepoName.test.ts contains the literal "${OWN}". Derive it from basename() — ` +
      `hardcoding it here reproduces the exact defect this file lints for, in the linter.`,
  );
});

/**
 * ⛔⛔ **A PUBLIC CLONE IS A FOLDER NAMED AFTER THE PRODUCT, AND THIS FILE FAILED IN ONE.** Every
 * test above runs with the name of the checkout it is in — `amalgative_redline` on the Mac, the
 * product's full name on the Linux host — and neither is what `git clone` of the public repository
 * makes. Measured on Sequence 2026-10-13 in a folder named after its product: this same guard
 * flagged five lines, none a path. Measured here 2026-10-19 with the product's one-word name: a
 * probe comment that spelled an encoded path, and this file's own header, which tells the story of
 * a folder rename. So the scan also runs under that name on EVERY host, derived from the product
 * name in `version.ts` and never spelled here.
 */
test("⛔ a clone named after the product passes too — what `git clone` of the public repository makes", () => {
  const word = VERSION.product.split(/\s+/).pop() ?? "";
  assert.ok(word.length > 2, `the product's last word ("${word}") is not a usable clone name here`);
  assert.deepEqual(offendersFor(word), [], `in a clone named "${word}" these would read as paths through the checkout's own name`);
  assert.ok(!stripComments(readFileSync(join(HERE, "selfRepoName.test.ts"), "utf8")).includes(word), `selfRepoName.test.ts's code contains "${word}"`);
});
