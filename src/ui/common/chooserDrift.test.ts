import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { amalgativeSiblings, devDir, fileAtOriginMain, originMainRef, siblingRepo } from "../../engine/testing/devDir.ts";
import { LANDING_RULE } from "../../engine/testing/landingRule.ts";
import { join } from "node:path";

/**
 * The file chooser is a COPY of `amalgative_draft`'s, and copies drift.
 *
 * ⚠⚠ **This is the price of the port, made visible.** `FileChooser.tsx` is
 * deliberately host-agnostic — "an adapter, so this component belongs to no
 * application" — which is what let it arrive here unchanged and typecheck on the
 * first try. Nothing enforces that it STAYS the same file in both repos, and two
 * quietly diverging 944-line components is the worst outcome available: a fix
 * made in one and lost in the other, with neither side told.
 *
 * ⚠ **Skipped when Draft is not beside us, by design** — the same rule
 * `amalgative_draft`'s own `versionDrift.test.ts` follows so a bare clone stays
 * green. ⚠ A skip is not a pass. Do NOT "fix" a skip by pinning counts.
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
 * the guard below fired *"point DRAFT at the new name"* — correct, and checking
 * nothing. ⚠ The guard did exactly its job: it FAILED loudly and named what it
 * found. What nobody had done was act on it, because the message reads like an
 * environmental quirk rather than five dark pins.
 *
 * **(ii) It reads Draft's `origin/main`, not Draft's CHECKOUT.** See
 * `portableDrift.test.ts` and `devDir.ts` for the measurement: the clone here is
 * **1715 commits behind its own `origin/main`**, and a gate reading its tree
 * reports files as drifted that are byte-identical to the ref — sending the
 * port backwards. ⚠ Ask what the other repo SHIPS, not what somebody has on
 * disk.
 *
 * ⚠⚠ Whether Draft is beside us at all is ABSENT and SKIPS (a bare clone stays
 * green); whether a Draft that IS there can answer for its `origin/main` is
 * UNHEALTHY and FAILS.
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
  t.diagnostic(`chooserDrift compared against Draft origin/main ${ref.sha.slice(0, 8)} (this clone last fetched it ${ref.fetchedAt ?? "NEVER"})`);
});
/** Draft's copy as SHIPPED. `null` = the repo is there and could not answer. */
const draft = (f: string) => (DRAFT_REPO ? fileAtOriginMain(DRAFT_REPO, `src/ui/common/${f}`) : null);

const read = (dir: string, f: string) => readFileSync(join(dir, f), "utf8");

/** The directory holding this repo and its siblings (`~/Dev`). */

/**
 * ⚠⚠ **A SKIP MUST MEAN "BARE CLONE", NEVER "THE SIBLING GOT RENAMED".**
 *
 * The skip above exists so a fresh clone stays green, and that is right. But it
 * resolves Draft by a **hardcoded directory name**, so the day
 * `~/Dev/Amalgative Draft` is renamed, every byte-identity assertion in this
 * file switches itself off — silently, with the suite green and nothing to
 * read. Three product renames are in flight as this is written (Manage →
 * Sequence, the servers repo, and Editor → Redline), and local directories had
 * NOT yet been renamed when this guard was added, which is the only reason
 * there was still time to write it.
 *
 * ⚠ The tell that separates the two cases: a bare clone has **no Amalgative
 * siblings at all**; a renamed one has siblings, just not under the name we
 * look for. This fails loudly in the second case and names what it found, so
 * the fix is a one-line path edit rather than an archaeology session.
 *
 * ⚠ Reported by the Sequence session, whose own gate resolved
 * `~/Dev/Amalgative Editor` by hardcoded name. THIS repo's folder WAS renamed to
 * `Amalgative Redline` on 2026-08-26; Sequence and Draft were notified and both
 * gates were repointed. Draft's run at the time: 1 failed, 7 skipped — it FAILED
 * loudly and named all three of its call sites, which is what this shape is for.
 *
 * ⚠⚠ **THIS file was unaffected by that rename, and not by luck.** It resolves
 * siblings relative to `HERE`, so moving our own folder moves the anchor with it.
 * A gate that hardcoded THIS repo's name would have broken silently and no
 * sibling guard could have caught it — by construction, a sibling guard cannot
 * see its own repo. Draft found exactly that blind spot in its own tree on
 * 2026-08-26 and recorded it. **Keep resolving from `HERE`.**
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
 * ⚠ And the control the whole guard rests on, per Draft's own confession: a
 * gate that cannot SEE its sibling passes vacuously. When Draft IS present,
 * prove we are reading a real file and not an empty string.
 */
test("⚠⚠ Draft is present AND can answer for its origin/main", { skip: ABSENT }, () => {
  /**
   * ⚠⚠ A repo that cannot answer for its own `origin/main` is a gate that
   * cannot run, and that is a FAILURE rather than a skip — never fetched, a
   * different default branch, a shallow clone. Skipping on it would be a skip
   * condition that overlaps the failure condition.
   * ⚠ And the length check is the older half of the control, unchanged: a
   * comparison that reads two empty strings passes vacuously.
   */
  const src = draft("FileChooser.tsx");
  assert.ok(
    src !== null,
    `${DRAFT_REPO} is there but \`git show origin/main:src/ui/common/FileChooser.tsx\` gave nothing — ` +
      "fetch it, or check its default branch. Every gate below is comparing against nothing.",
  );
  assert.ok(
    (src ?? "").length > 1000,
    `Draft's FileChooser.tsx read as ${(src ?? "").length} chars — the ref resolves but the content is not a component`,
  );
});

test("⚠⚠ fileDialogModel.ts is BYTE-IDENTICAL to Draft's", { skip: ABSENT }, () => {
  /**
   * The model holds every rule that loses a file — "does this name already end
   * in the extension", "what does Save actually write". It was copied unchanged
   * and there is no host-specific reason for it ever to differ, so any
   * difference at all is either a fix one side has and the other does not, or a
   * divergence nobody decided on. Both are worth stopping for.
   */
  assert.equal(
    read(HERE, "fileDialogModel.ts"),
    draft("fileDialogModel.ts"),
    `the chooser's rules have drifted from Draft's — port the difference, in whichever direction it belongs\n\n${LANDING_RULE}`,
  );
});

/**
 * The three files pinned on 2026-08-26 — see the note above for why they were
 * deferred and why that reason expired. One test each rather than a loop, so a
 * failure names the file in its title without reading the message.
 */
for (const file of ["fileDialogAccept.ts", "chooserZoom.ts", "ChooserThumbnail.tsx"]) {
  test(`⚠ ${file} is BYTE-IDENTICAL to Draft's`, { skip: ABSENT }, () => {
    assert.equal(
      read(HERE, file),
      draft(file),
      `${file} has drifted from Draft's origin/main — port the difference, in whichever direction it belongs\n\n${LANDING_RULE}`,
    );
  });
}

test("⚠⚠ fileDialogRequest.ts is BYTE-IDENTICAL to Draft's — the chooser RE-CONVERGED", { skip: ABSENT }, () => {
  /**
   * ⚠⚠ **THE OLD ALARM FIRED AND THIS IS WHAT IT SAID: DRAFT TOOK THE PORT.**
   *
   * Until 2026-08-13 this test asserted that Draft did NOT have `multiple?:
   * boolean` — a record of a deliberate divergence, with the instruction that if
   * Draft ever grew it, the two files should be re-synced ON PURPOSE rather than
   * left to converge by accident. At **19:59:05** that day the session driving
   * Draft modified its `fileDialogRequest.ts` (Draft HEAD `0793219`) and the
   * assertion failed. Measured then, and again before this test was rewritten:
   *
   *  - ✅ `fileDialogRequest.ts`, `fileDialogModel.ts`, `fileDialogAccept.ts`,
   *    `chooserZoom.ts` and `ChooserThumbnail.tsx` are **all byte-identical** to
   *    Draft's. Divergences 1 (multi-select) and 2 (preview) are gone BY
   *    AGREEMENT — Draft took the modules, it did not reinvent them.
   *  - ⚠ `FileChooser.tsx` differs by ~429 lines and is expected to: that is
   *    divergence 3, the **footer layout**, which is the Editor owner's TASTE
   *    (Rename left of the name bar, format below it, Cancel/Open stacked right,
   *    read-only breadcrumbs removed) and not a fix Draft owes itself. Recorded
   *    so a future sync does not mistake a deliberate difference for drift and
   *    "restore" it.
   *
   * ⚠ So the pin gets STRONGER rather than relaxed: "Draft lacks a feature" was
   * only ever a placeholder for "these two files are the same file". The owner's call,
   * 2026-08-13.
   *
   * ⚠⚠ **This failing is still NEWS, not a bug**, and now in both directions:
   * either side editing the request module without the other is exactly what this
   * is for. Port the difference, in whichever direction it belongs.
   *
   * ⚠ `fileDialogAccept.ts`, `chooserZoom.ts` and `ChooserThumbnail.tsx` were
   * byte-identical and deliberately NOT pinned here, as new files still settling
   * on Draft's side — "pin them when they have been quiet for a while, and if
   * you do, say so here."
   *
   * ✅ **SAYING SO: PINNED 2026-08-26.** Quiet for 13 days and still
   * byte-identical to Draft's. ⚠⚠ And the noise argument had expired anyway:
   * **Sequence pins `fileDialogAccept.ts` and Draft pins all three**, so those
   * repos already alarm on them. Leaving them unpinned here did not buy quiet —
   * it just meant an edit made HERE landed green here and RED in two other
   * repos, which is the worst direction for an asymmetry to point.
   *
   * ⚠⚠ **The three repos were pinning DIFFERENT SUBSETS** — 4 in Sequence, 2
   * here, 5 in Draft — so "the library is byte-identical" was not true in one
   * direction. Found by the Sequence session. This closes the gap from this
   * side; the sets are worth keeping equal deliberately rather than by accident.
   *
   * ⚠ `FileChooser.tsx` stays UNPINNED and that is not an oversight: it differs
   * from Draft's by ~429 lines, which is divergence 3, the footer layout, and is
   * this owner's TASTE rather than drift.
   */
  assert.equal(
    read(HERE, "fileDialogRequest.ts"),
    draft("fileDialogRequest.ts"),
    `the chooser's request module has drifted from Draft's origin/main — port the difference, in whichever direction it belongs\n\n${LANDING_RULE}`,
  );

  // Non-vacuous, and the reason this is not just the test above with a new path:
  // multi-select is the feature that made the two files diverge in the first
  // place, and a re-sync that dropped it would satisfy byte-identity perfectly.
  assert.match(
    read(HERE, "fileDialogRequest.ts"),
    /multiple\?: boolean/,
    "multi-select has gone missing from BOTH copies — identical is not the same as correct",
  );
});
