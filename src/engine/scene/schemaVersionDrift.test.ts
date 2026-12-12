import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SCHEMA_VERSION } from "./markup.ts";
import { amalgativeSiblings, devDir, siblingRepo } from "../testing/devDir.ts";

/**
 * ⚠ Derived here, not exported from `markup.ts`. Nothing in the editor uses the
 * major until a client handshakes, and exporting it would add a symbol
 * reachable only from this file — the shape `doorCensus.test.ts` refuses, which
 * it did on the first version of this test.
 */
const SCHEMA_MAJOR = Number(SCHEMA_VERSION.split(".")[0]);

/**
 * `CLAUDE.md` schema-vendoring coupling (1) — the markup wire version.
 *
 * ## ⚠⚠⚠ WHY TWO COPIES ARE SAFE ONLY WITH THIS FILE
 *
 * `SCHEMA_VERSION` now exists in **both** repos: here, where the schema is
 * owned, and in `amalgative_editor_servers/packages/protocol/src/markup.ts`,
 * which vendors it. ⚠⚠ Two sources of truth for a compatibility gate is
 * normally worse than one in the wrong place — **they can disagree while both
 * suites stay green**, and the symptom is every client refused at the
 * handshake with `schema_mismatch` over a schema nobody changed.
 *
 * ▶ What makes it safe is a test that reads the other copy, which is the
 * technique `CLAUDE.md` records for coupling (7) and which
 * `packages/protocol/test/vendorDrift.test.ts` already uses in the other
 * direction. This is the editor's half of it.
 *
 * ## ⚠⚠ A RED TEST HERE IS WORK IN THE SERVERS REPO, NOT HERE
 *
 * The editor AUTHORS the value. If the two disagree, the mirror is stale — and
 * ⚠ **never edit the servers repo from an editor session**: that is two
 * commits, each with its own gate.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..", "..", "..");
const MIRROR_PATH = "packages/protocol/src/markup.ts";

/**
 * The sibling, resolved through `devDir` + `siblingRepo`.
 *
 * ## ⚠⚠⚠ THIS FILE HARDCODED ONE SPELLING AND WENT DARK ON THE LINUX HOST
 *
 * Measured 2026-09-10 by a session on that machine: **three assertions here and
 * four in `collabProtocolDrift.test.ts` — seven gates — skipped**, because it
 * looked only for `amalgative_editor_servers` and that host calls the repo
 * **`Amalgative Server`**. The mirror was right there. Not a bare clone; a
 * spelling.
 *
 * ⚠⚠ **`devDir.ts`'s own docstring predicted this failure by name**, records
 * that it had already cost twelve dark byte-identity assertions once, and
 * exports {@link siblingRepo} to prevent exactly it. `licensingDrift`,
 * `portableDrift` and `chooserDrift` all use it. **These two did not** — and one
 * of them was written the same day the helper's warning was read.
 *
 * ⚠ The FIRST name stays canonical: it is what a failure message should print.
 */
const SERVER_NAMES = ["amalgative_editor_servers", "amalgative_servers", "Amalgative Server", "amalgative-editor-servers"] as const;
const DEV = devDir(resolve(ROOT, ".."));
const SIBLING_ROOT = siblingRepo(DEV, SERVER_NAMES);
/** ⚠ Kept for the failure message: what was actually looked at, in order. */
const CANDIDATES = SERVER_NAMES.map((n) => join(DEV, n));
const SIBLING = SIBLING_ROOT !== null && existsSync(join(SIBLING_ROOT, MIRROR_PATH)) ? SIBLING_ROOT : undefined;

/**
 * ⚠⚠⚠ **READ FROM `origin/main`, NOT FROM THE WORKING COPY — AND THIS IS THE
 * DEFECT THE FIRST VERSION SHIPPED WITH FOR ABOUT TEN MINUTES.**
 *
 * The first version read the file on disk. It passed. ▶ Then the checkout was
 * looked at: `amalgative_editor_servers` sits on **another session's branch**
 * (`docs/build-product-seam`) — `CLAUDE.md` even says so — and that branch is
 * behind `origin/main` by four protocol modules and eight tests. **The guard
 * was answering about a tree nobody ships.**
 *
 * ⚠ Both directions are wrong: a branch that had bumped the value would report
 * drift that does not exist, and a bump on `main` would be missed entirely.
 * The question is *"has the SHIPPED mirror drifted"*, and `origin/main` is
 * where the shipped value lives.
 *
 * ⚠ Falls back to the working copy when git cannot answer (a tarball, a shallow
 * clone) and SAYS SO, rather than skipping — a stale answer with its
 * provenance attached is worth more than no answer, as long as the provenance
 * is attached.
 */
function mirrorSource(): { text: string; from: string } | null {
  if (!SIBLING) return null;
  try {
    const text = execFileSync("git", ["-C", SIBLING, "show", `origin/main:${MIRROR_PATH}`], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    if (text.trim()) return { text, from: "origin/main" };
  } catch {
    /* git is unavailable, or the ref is not fetched. Fall through. */
  }
  const onDisk = join(SIBLING, MIRROR_PATH);
  if (!existsSync(onDisk)) return null;
  return { text: readFileSync(onDisk, "utf8"), from: "the WORKING COPY (origin/main was unreadable)" };
}

const MIRROR = mirrorSource();
const ABSENT = MIRROR === null;

/**
 * ⚠⚠ **NO "BUT SIBLINGS EXIST" TRIPWIRE HERE, DELIBERATELY.**
 *
 * `licensing/licensingDrift.test.ts` and `chooserDrift.test.ts` guard their
 * skips by asserting that no `Amalgative*` sibling exists — the idea being that
 * a skip should mean "bare clone", never "the repo got renamed". Sound in
 * principle, and ⚠ **three of this repo's standing test failures are that
 * pattern misfiring**: the guards hardcode `"Amalgative Draft"` while the
 * directories are `amalgative_draft`, so they fail on a checkout where nothing
 * is wrong.
 *
 * Copying it here would add a fourth known-false failure to the baseline.
 * The skip below is honest instead: it names both paths it looked at, so a
 * rename shows up as a skip with the search recorded rather than as a pass.
 */
/**
 * ⚠⚠⚠ **THIS TEST WAS `assert.ok(true)` AND COULD NOT FAIL.** It printed the
 * search and passed — so a skip and a healthy run were the same result, which is
 * the whole shape of the defect the Linux session found on 2026-09-10: seven
 * gates dark, and nothing said so.
 *
 * ▶ Now it is `licensingDrift`'s tripwire: **a bare clone has NO Amalgative
 * siblings at all; a rename leaves siblings that simply are not the name we look
 * for.** Absence is a skip; a rename is a failure.
 *
 * ⚠⚠ `collabProtocolDrift.test.ts` deliberately does not repeat this and points
 * here instead — *"repeating a heuristic in a second file is how two guards
 * start disagreeing about what a skip means"*. That deferral now points at
 * something that can actually fail; it did not before.
 */
test("⚠⚠⚠ the skip means a BARE CLONE — not a servers repo under another name", () => {
  if (!ABSENT) {
    console.warn(`schemaVersionDrift: comparing against ${MIRROR?.from}`);
    return;
  }
  /* ⚠ DIRECTORIES only. The workspace root also holds `amalgative.com`'s
     exports and a few `amalgative-*.pdf` fixtures, and a message that offers
     those as candidate repos sends the reader somewhere useless. */
  /* ⚠ Through the shared scan, which also excludes THIS checkout — in CI it is
     `amalgative_redline`, and it was reported as a renamed servers repo. */
  const siblings = amalgativeSiblings(DEV, ROOT);
  assert.deepEqual(
    siblings,
    [],
    `the servers repo is at none of [${SERVER_NAMES.join(", ")}] but these Amalgative siblings ` +
      `exist in ${DEV}: ${siblings.join(", ")} — so this file's drift gates are SKIPPING, not ` +
      `passing, and the mirror is probably one of those under a spelling this list does not know. ` +
      `Add it to SERVER_NAMES. Looked at:\n  ${CANDIDATES.join("\n  ")}`,
  );
  console.warn(`SKIP - no servers repo beside this one. Looked at:\n  ${CANDIDATES.join("\n  ")}`);
});

/**
 * ⚠⚠⚠ **THE ASSERTION. A DISAGREEMENT HERE REFUSES EVERY CLIENT AT THE
 * HANDSHAKE**, with `schema_mismatch`, over a schema neither side changed.
 */
test("⚠⚠ the vendored SCHEMA_VERSION has not drifted from ours", { skip: ABSENT }, () => {
  const src = (MIRROR as { text: string }).text;
  const m = /export const SCHEMA_VERSION = "([^"]+)"/.exec(src);
  assert.ok(m, "the mirror no longer declares SCHEMA_VERSION at all - the coupling has moved");
  assert.equal(
    m[1],
    SCHEMA_VERSION,
    `the servers repo carries ${m[1]} and the editor authors ${SCHEMA_VERSION}. ` +
      `The EDITOR owns this value (FAMILY_LOG.md, 2026-09-09), so the fix is a commit in ` +
      `amalgative_editor_servers - not here, and not from an editor session.`,
  );
});

/**
 * ⚠ The MAJOR is what `schemaCompatible()` actually compares, and it is
 * derived on both sides rather than written twice. Asserted separately because
 * a mirror that hardcoded `SCHEMA_MAJOR = 2` beside `SCHEMA_VERSION = "1.0.0"`
 * would pass the check above and still lock every client out.
 */
test("⚠ and neither does the MAJOR, which is what the handshake compares", { skip: ABSENT }, () => {
  const src = (MIRROR as { text: string }).text;
  const m = /export const SCHEMA_MAJOR = (\d+)/.exec(src);
  assert.ok(m, "the mirror no longer declares SCHEMA_MAJOR");
  assert.equal(Number(m[1]), SCHEMA_MAJOR, "the mirror's major disagrees with ours");
});

/**
 * ⚠ THE CONTROL. Without it the two tests above are satisfied by a regex that
 * matches nothing on a file that is not the one we think we are reading.
 */
test("⚠ the file we read really is the vendored markup schema", { skip: ABSENT }, () => {
  const src = (MIRROR as { text: string }).text;
  assert.match(src, /MarkupSchema/, "no MarkupSchema - this is not the vendored schema");
  assert.match(src, /passthrough\(\)/, "no passthrough - the vendoring discipline has changed");
});

test("our own value is a plain semver-shaped string", () => {
  assert.match(SCHEMA_VERSION, /^\d+\.\d+\.\d+$/);
  assert.equal(SCHEMA_MAJOR, 1);
});
