import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { amalgativeSiblings, devDir, fileAtOriginMain, originMainRef, siblingRepo } from "../../engine/testing/devDir.ts";
import { LANDING_RULE } from "../../engine/testing/landingRule.ts";
import { join } from "node:path";

/**
 * ⚠⚠⚠ **THE PORTABLE CONTROLS NOTHING WAS HOLDING.**
 *
 * `chooserDrift` pins the file-chooser modules. Draft's `plotDrift` pins the
 * plot ones. Measured on 2026-08-28, **twenty-four** files in `ui/common` are
 * byte-identical between the two repos — so four were identical, portable, and
 * pinned by nothing at all: the ones below.
 *
 * ⚠⚠ **Found by NEEDING it.** `ColorField` took a required `ColorFieldText`
 * prop that day, which meant editing it in Draft and copying it here to
 * FOURTEEN call sites. Nothing would have reported this repo being left behind
 * — and two quietly diverging copies is exactly how `FileChooser.tsx` came to
 * differ by ~630 lines.
 *
 * ⚠ **An UNGATED file is not a free one; it is one nothing will TELL you about.**
 *
 * ⚠ This is the mirror of Draft's `portableDrift.test.ts`, hand-written because
 * the suites differ (`node:test` here, vitest there). **Both directions, the
 * same rule** — the shape `chooserDrift` already follows.
 *
 * ⛔ NOT pinned, measured rather than assumed: `FileChooser.tsx` (~630 lines,
 * this repo's footer layout, its owner's taste), `Tooltip.tsx` (~41 lines,
 * Draft has `TooltipLayer.tsx` and `tooltipPlace.ts` and this repo has
 * neither), `ContextMenu.tsx` (~12 lines, not diffed — an honest "not checked").
 */

const HERE = fileURLToPath(new URL(".", import.meta.url));
/** `~/Dev/Amalgative Draft` — a sibling of this repo, per `~/Dev/DevEnv/ENVIRONMENT.md`. */
/**
 * ⚠⚠ Resolved through `devDir`, which tries git before falling back to this
 * `HERE`-relative path. In a WORKTREE the fallback points at the worktree's
 * own parent, which holds no sibling repos, and every gate below would SKIP
 * while the bare-clone guard passed. ⚠ It still never spells this repo's own
 * name — see `devDir.ts` for why that is the constraint that matters.
 */
const DEV = devDir(join(HERE, "..", "..", "..", ".."));

/**
 * ## ⚠⚠⚠ TWO CHANGES ON 2026-09-10, AND BOTH WERE FOUND BY THE GATE BEING DARK
 *
 * **(i) The sibling is resolved under either spelling.** This said
 * `join(DEV, "Amalgative Draft", …)`; the macOS workspace names it
 * `amalgative_draft`, so every assertion below took the bare-clone branch and
 * the guard fired *"point DRAFT at the new name"* — correct, and checking
 * nothing.
 *
 * **(ii) It reads Draft's `origin/main`, not Draft's CHECKOUT.** A drift gate
 * asks *"has the other repo got what we have?"* — a question about what Draft
 * SHIPS. A checkout answers a different one: what somebody has on disk, on
 * whatever branch, at whatever age. ▶ Measured: `amalgative_draft` here is
 * **1715 commits behind its own `origin/main`**, and reading its tree reports
 * `ColorField.tsx` as drifted when it is byte-identical to the ref. The
 * instruction printed on that failure is *"port the difference, in whichever
 * direction it belongs"* — which would mean copying a 2026-07-24 file over a
 * 2026-09-08 one. **A regression manufactured by a guard.**
 *
 * ⚠ This is `amalgative_editor`'s own 2026-09-09 finding — *a cross-repo guard
 * must read `origin/main`* — measured again from the opposite direction: there
 * a stale checkout produced a false PASS, here it would produce a false FAILURE.
 *
 * ⚠⚠ **Two questions, two answers, never confused:** whether Draft is beside us
 * at all is ABSENT and SKIPS, so a bare clone stays green; whether a Draft that
 * IS there can answer for its own `origin/main` is UNHEALTHY and FAILS.
 * CLAUDE.md: skip on absent, never on unhealthy.
 */
const DRAFT_REPO = siblingRepo(DEV, ["Amalgative Draft", "amalgative_draft"]);
const ABSENT = DRAFT_REPO === null;

/**
 * ⚠ This gate reads a MOVING ref, so it names the commit it read — on a pass too
 * (`devDir.ts`, `originMainRef`; the reason is `plotDrift.test.ts`'s, 2026-10-06).
 */
test("the Draft commit this gate READ is named", { skip: ABSENT }, (t) => {
  const ref = DRAFT_REPO ? originMainRef(DRAFT_REPO) : null;
  assert.ok(ref, "Draft is checked out here but `git rev-parse origin/main` did not answer");
  assert.match(ref.sha, /^[0-9a-f]{40}$/);
  t.diagnostic(`portableDrift compared against Draft origin/main ${ref.sha.slice(0, 8)} (this clone last fetched it ${ref.fetchedAt ?? "NEVER"})`);
});
/** Draft's copy as SHIPPED. `null` = the repo is there and could not answer. */
const draft = (f: string) => (DRAFT_REPO ? fileAtOriginMain(DRAFT_REPO, `src/ui/common/${f}`) : null);

const read = (dir: string, f: string) => readFileSync(join(dir, f), "utf8");

/**
 * ⚠⚠ **A SKIP MUST MEAN "BARE CLONE", NEVER "THE SIBLING GOT RENAMED".**
 * The same tell `chooserDrift` uses, and for the same reason: this repo's own
 * folder was renamed on 2026-08-26 and three gates in two repos went quiet.
 */
test("⚠⚠ the skip means a bare clone — NOT a sibling that was renamed", () => {
  if (!ABSENT) return; // Draft is where we expect; nothing to prove.
  /* ⚠ Through the shared scan, which excludes THIS checkout — in CI it is named
     `amalgative_redline` and was reported as its own renamed sibling. */
  const siblings = amalgativeSiblings(DEV, join(HERE, "..", "..", ".."));
  assert.equal(
    siblings.length,
    0,
    `Draft is at none of ["Amalgative Draft", "amalgative_draft"] but these Amalgative siblings exist: ` +
      `${siblings.join(", ")} — this file's byte-identity gates are SKIPPING, not passing. ` +
      "Add the new name to the list in `siblingRepo(DEV, …)`.",
  );
});

/**
 * ⚠⚠ **A REPO THAT CANNOT ANSWER FOR ITS OWN `origin/main` IS A GATE THAT
 * CANNOT RUN, AND THAT IS A FAILURE RATHER THAN A SKIP.** Never fetched, a
 * different default branch, a shallow clone — each leaves every comparison
 * below reading `null`, and skipping on it would be a skip condition that
 * overlaps the failure condition. CLAUDE.md: skip on ABSENT, never on
 * UNHEALTHY.
 */
test("⚠⚠ Draft is present AND can answer for its origin/main", { skip: ABSENT }, () => {
  const src = draft("Select.tsx");
  assert.ok(
    src !== null,
    `${DRAFT_REPO} is there but \`git show origin/main:src/ui/common/Select.tsx\` gave nothing — ` +
      "fetch it, or check its default branch. Every gate below is comparing against nothing.",
  );
  /** ⚠ And a comparison that reads two empty strings passes vacuously. */
  assert.ok(
    (src ?? "").length > 1000,
    `Draft's Select.tsx read as ${(src ?? "").length} chars — the ref resolves but the content is not a component`,
  );
});

/**
 * ⚠ One test each rather than a loop, so a failure names the file in its title
 * without anyone reading the message — `chooserDrift`'s rule.
 */
for (const file of ["ColorField.tsx", "Select.tsx", "SizeSelect.tsx", "Toggle.tsx"]) {
  test(`⚠ ${file} is BYTE-IDENTICAL to Draft's`, { skip: ABSENT }, () => {
    assert.equal(
      read(HERE, file),
      draft(file),
      `${file} has drifted from Draft's origin/main — port the difference, in whichever direction it belongs. ` +
        "⚠ Compare against the REF, not a checkout: a stale clone here is 1715 commits behind and would send " +
        `the port backwards.\n\n${LANDING_RULE}`,
    );
  });
}
