import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { amalgativeSiblings, devDir, dirAtOriginMain, fileAtOriginMain, originMainRef, siblingRepo } from "../../engine/testing/devDir.ts";
import { LANDING_RULE } from "../../engine/testing/landingRule.ts";
import { join } from "node:path";

/**
 * The plot surface is a COPY of `amalgative_draft`'s, and copies drift.
 *
 * ⚠⚠ **THIS SIDE WAS UNGATED FOR SIXTEEN DAYS AND NOTHING SAID SO.** Draft has
 * held these files byte-identical since `plotDrift.test.ts` landed there on
 * 2026-08-12 — the day the surface did — and it reads OUR copies to do it. This
 * repo had no counterpart, so the pin existed in exactly one direction: an edit
 * made HERE landed green here and RED in Draft, which is the worst direction
 * for an asymmetry to point. `chooserDrift.test.ts` makes the same argument
 * about the three files it pinned on 2026-08-26; this is that argument applied
 * to the plot half.
 *
 * ⚠⚠ **And the gap was invisible because our own prose denied it.**
 * `plotHost.ts` says *"`plotDrift` holds each of them byte-identical to
 * Redline's copy"* — true in DRAFT, where that file was written and from where
 * it was copied verbatim. Read here it names a test that did not exist. It is
 * the hazard `sourceHygiene.test.ts` records at length: **a portable file
 * describes its HOME repo's layout and is wrong about this one, and nothing
 * says so.** `plotDrift` carries no slash or extension, so that file's
 * `PATH_REF` sweep cannot see it either. ⚠ Do NOT "fix" the sentence in
 * `plotHost.ts` — it is byte-identity gated below, and editing it here is the
 * divergence this file exists to stop. It became true instead.
 *
 * ⚠⚠ **Redline imports NONE of these files** — measured 2026-08-28, every
 * importer of all fifteen is another member of the set, so they are a closed
 * island reachable from no live code here. That is WHY the gate is needed
 * rather than why it is not: `tsc` typechecks them and no test exercises them,
 * so byte-identity against Draft is the only thing that can report a change.
 *
 * ⚠ **Skipped when Draft is not beside us, by design** — the same rule
 * `chooserDrift.test.ts` follows so a bare clone stays green. ⚠ A skip is not a
 * pass. Do NOT "fix" a skip by pinning counts.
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
 * ## ⚠⚠⚠ THIS GATE WAS DARK FOR A DAY, AND IT WAS THE FOURTH COPY OF A RULE THAT GOT FIXED IN THREE
 *
 * It read `join(DEV, "Amalgative Draft", …)` — one hardcoded spelling — while
 * this workspace names the repo **`amalgative_draft`**. So `ABSENT` was true
 * with Draft sitting right beside us, and **all sixteen assertions below SKIPPED
 * while the suite counted them as an environmental quirk.** Measured 2026-09-11:
 * 21 of the Mac suite's skips had no stated cause, and 14 were this file.
 *
 * ⚠⚠ **`chooserDrift`, `portableDrift`, `licensingDrift`, `schemaVersionDrift`
 * and `collabProtocolDrift` were ALL given `siblingRepo` on 2026-09-10. This one
 * was missed.** That is CLAUDE.md's *"COUNT THE COPIES BEFORE FIXING ONE —
 * THERE ARE ALWAYS MORE THAN THE TWO YOU CAN SEE"*, arriving for the fourth
 * recorded time, and the previous three were all found the same way: when the
 * last copy broke something.
 *
 * ⚠⚠⚠ **AND `devDirUse.test.ts` COULD NOT SEE IT, WHICH IS THE REAL HOLE.** That
 * guard demands every cross-repo gate resolve `DEV` through `devDir` — and this
 * file DID. It resolved the DIRECTORY correctly and hardcoded the repo NAME, a
 * distinction the guard had no assertion about. The guard has been widened in the
 * same commit; a fix whose own guard cannot detect the next instance is half a fix.
 *
 * ## ⚠⚠⚠ AND FIXING ONLY THE NAME WOULD HAVE BEEN WORSE THAN LEAVING IT DARK
 *
 * The comparison read Draft's **WORKING TREE**. `devDir.ts` records that
 * `~/Developer/amalgative/amalgative_draft` has been measured **1715 commits
 * behind its own `origin/main`** — so a name-only fix would have woken sixteen
 * assertions straight into false DRIFT failures, whose printed instruction is
 * *"port the difference, in whichever direction it belongs"*: copying a July
 * file over a September one. **A regression manufactured by a guard.** Both
 * halves are fixed here, and only both together are an improvement.
 *
 * ⚠⚠ **Two questions, two answers, never confused** — `portableDrift`'s rule:
 * whether Draft is beside us at all is ABSENT and SKIPS, so a bare clone stays
 * green; whether a Draft that IS there can answer for its own `origin/main` is
 * UNHEALTHY and FAILS.
 */
const DRAFT_REPO = siblingRepo(DEV, ["Amalgative Draft", "amalgative_draft"]);
const ABSENT = DRAFT_REPO === null;
/** Draft's copy as SHIPPED. `null` = the repo is there and could not answer. */
const draft = (f: string) => (DRAFT_REPO ? fileAtOriginMain(DRAFT_REPO, `src/ui/common/${f}`) : null);
/** Draft's `ui/common` inventory as SHIPPED, for the same reason. */
const draftFiles = () => (DRAFT_REPO ? dirAtOriginMain(DRAFT_REPO, "src/ui/common") : null);

const read = (dir: string, f: string) => readFileSync(join(dir, f), "utf8");

/** Which Draft commit every comparison below reads, and how old that knowledge is. */
const DRAFT_REF = DRAFT_REPO ? originMainRef(DRAFT_REPO) : null;
const draftRefText = DRAFT_REF
  ? `Draft origin/main ${DRAFT_REF.sha.slice(0, 8)} (this clone last fetched it ${DRAFT_REF.fetchedAt ?? "NEVER"})`
  : "Draft origin/main — UNRESOLVED";

/**
 * ⚠⚠ **THIS GATE READS A MOVING REF — SO IT SAYS WHICH COMMIT IT READ**, on a pass as well as
 * on a failure (`devDir.ts`, `originMainRef`). 2026-10-06, the plot-presets landing: the Mac
 * was green against a Draft ref two days stale, the Linux host green against one two hours
 * NEWER than the commit the landing named, and neither run could say so — each of us had to
 * ask the other and then check by hand. A green that does not name what it compared with is
 * a claim about nobody-knows-which bytes.
 */
test("the Draft commit this gate READ is named — and it is a commit, not a guess", { skip: ABSENT }, (t) => {
  assert.ok(DRAFT_REF, "Draft is checked out here but `git rev-parse origin/main` did not answer — every comparison below is against nothing");
  assert.match(DRAFT_REF.sha, /^[0-9a-f]{40}$/);
  t.diagnostic(`plotDrift compared against ${draftRefText}`);
});

/**
 * ⚠⚠ **A SKIP MUST MEAN "BARE CLONE", NEVER "THE SIBLING GOT RENAMED"** — the
 * tell `portableDrift` and `chooserDrift` already carry, and the one this file
 * did not have. Had it been here, the day this gate went dark it would have said
 * so by name instead of being counted as an absence.
 */
test("⚠⚠ the skip means a bare clone — NOT a sibling that was renamed", () => {
  if (!ABSENT) return; // Draft is where we expect; nothing to prove.
  /* ⚠ Through the shared scan, which excludes THIS checkout — see chooserDrift. */
  const siblings = amalgativeSiblings(DEV, join(HERE, "..", "..", ".."));
  assert.equal(
    siblings.length,
    0,
    `Draft is at none of ["Amalgative Draft", "amalgative_draft"] but these Amalgative siblings exist: ` +
      `${siblings.join(", ")} — this file's byte-identity gates are SKIPPING, not passing. ` +
      "Add the new name to the list in `siblingRepo(DEV, …)`.",
  );
});

/** Every `plot*`/`Plot*` file in a `ui/common`, minus the tests. */
const plotFiles = (dir: string) =>
  (readdirSync(dir) as string[]).filter((f) => /^plot/i.test(f) && !f.includes(".test.")).sort();

/**
 * ⚠⚠ **THIS LIST ANSWERS TO THE DISK, and that is not a style preference.**
 * Draft's counterpart keeps a hand-written `SHARED` array and has been caught
 * by its own inventory test THREE times — a portable file landed, nobody added
 * the entry, and an unguarded copy looks exactly like a copy that agrees. Its
 * handoff once named FIVE files while the array held twelve.
 *
 * Deriving from the directory means a new `Plot*.tsx` is gated the moment it
 * exists, with no entry to forget. The cost is that a file added HERE and not
 * in Draft reports as missing rather than as an unknown entry — which is the
 * more useful of the two messages anyway.
 *
 * ⚠ `Fieldset.tsx` is shared for a DIFFERENT reason and cannot be derived: it
 * is not named `plot*`, it is a general control the plot groups happen to be
 * the only users of, and Draft's `SHARED` carries it for that reason. If a
 * second non-`plot*` file ever joins the surface, it belongs here beside it.
 */
const EXTRA = ["Fieldset.tsx"] as const;
const SHARED = [...plotFiles(HERE), ...EXTRA];

/**
 * ⚠ The control the whole guard rests on, per Draft's own confession and per
 * the Redline rename, whose commit message is *"an empty shell would have
 * beaten it"*: a gate that cannot SEE its sibling passes vacuously, and so does
 * one comparing two empty files. Prove we are reading a real module.
 */
test("⚠ when Draft IS present, this gate is actually reading it", { skip: ABSENT }, () => {
  const src = draft("plotDialogModel.ts");
  /* ⚠⚠ UNHEALTHY FAILS. Never fetched, a different default branch, a shallow
     clone — each leaves every comparison below reading `null`, and skipping on
     it would make the skip condition overlap the failure condition. */
  assert.ok(
    src !== null,
    `${DRAFT_REPO} is there but \`git show origin/main:src/ui/common/plotDialogModel.ts\` gave nothing — ` +
      "fetch it, or check its default branch. Every gate below is comparing against nothing.",
  );
  assert.ok(
    (src ?? "").length > 1000,
    `Draft's plotDialogModel.ts read as ${(src ?? "").length} chars — the ref resolves but the content is not a module`,
  );
});

/**
 * ⚠ The inventory is only meaningful if the directory is the one we think it
 * is. A `ui/common` that has moved, or a filter that has stopped matching,
 * yields an empty list that every assertion below then passes vacuously.
 */
test("⚠⚠ the plot inventory answers to the disk, and the disk answered", () => {
  assert.ok(
    plotFiles(HERE).length > 5,
    `only ${plotFiles(HERE).length} plot files found in ui/common — has this directory moved, or the naming changed?`,
  );
});

/**
 * ⚠⚠ **A file Draft has and we do not is the HALF-PORTED case**, and it is the
 * one Draft's gate cannot report usefully from over there: its block gates on
 * `plotDialogModel.ts`, so if that one file is present it compares the rest and
 * calls the absent ones drift. From here the distinction is cheap and it is the
 * message that names the work: port it, or record here why it does not belong.
 */
test("⚠⚠ every plot file Draft has, this repo has too", { skip: ABSENT }, () => {
  const theirs = draftFiles();
  /* ⚠ Same rule as the health check: an inventory that answered `null` is a gate
     that cannot run, not an absence. And an EMPTY list would pass this test
     vacuously — assert the size before the contents (CLAUDE.md). */
  assert.ok(theirs !== null, `could not list Draft's src/ui/common at origin/main — fetch ${DRAFT_REPO}`);
  const theirPlots = (theirs ?? []).filter((f) => /^plot/i.test(f) && !f.includes(".test."));
  assert.ok(
    theirPlots.length > 5,
    `Draft's origin/main lists only ${theirPlots.length} plot files — has the surface moved over there?`,
  );
  const missing = theirPlots.filter((f) => !existsSync(join(HERE, f)));
  assert.deepEqual(
    missing,
    [],
    `Draft has these plot files and this repo does not: ${missing.join(", ")} — port them, ` +
      "or say here why the surface is deliberately only half shared",
  );
});

/**
 * One test per file rather than a loop over one assertion, so a failure names
 * the file in its TITLE without anybody reading the message — the shape
 * `chooserDrift.test.ts` settled on for the same reason.
 *
 * ⚠⚠ **THIS FAILING IS NEWS, NOT A BUG.** There is no host-specific reason for
 * any of these to differ: the directory's whole rule is that it may not import
 * the host, so every coupling arrives as an adapter. A difference is either a
 * fix one side has and the other does not, or a divergence nobody decided on.
 * Port it in whichever direction it belongs, or record a deliberate divergence
 * here the way `chooserDrift.test.ts` records the chooser's.
 */
for (const file of SHARED) {
  test(`⚠ ${file} is BYTE-IDENTICAL to Draft's`, { skip: ABSENT }, () => {
    const theirs = draft(file);
    assert.ok(
      theirs !== null,
      `${file} is in this repo's plot surface and NOT in Draft's origin/main — the file the gate ` +
        "compares against is not shipped over there",
    );
    assert.equal(
      read(HERE, file),
      theirs,
      `${file} has drifted from Draft's origin/main — port the difference, in whichever direction it ` +
        "belongs. ⚠ Compare against the REF, not a checkout: a stale clone here has been measured 1715 " +
        `commits behind and would send the port backwards.\n▶ This run read ${draftRefText}.\n\n${LANDING_RULE}`,
    );
  });
}

/**
 * ⚠⚠ **IDENTICAL IS NOT THE SAME AS CORRECT** — `chooserDrift.test.ts` carries
 * the same closing assertion for the same reason. Every test above is satisfied
 * perfectly by two copies that were emptied in step, and a re-sync that took
 * the wrong direction wholesale is exactly the accident most likely to do it.
 *
 * The model is the file that must not drift: it holds the OUTPUT scale — the
 * number a drafter measures a print against — the fit rule, the refusals and
 * the page ranges. If those names are gone from BOTH copies, byte-identity is
 * still green and the surface is still broken.
 */
test("⚠⚠ the plot model still holds the rules it exists for", { skip: ABSENT }, () => {
  const own = read(HERE, "plotDialogModel.ts");
  for (const symbol of ["outputScaleFor", "outputScaleProblem", "plotOffsetProblem", "parsePageRange"]) {
    assert.match(
      own,
      new RegExp(`export function ${symbol}\\b`),
      `${symbol} has gone missing from the plot model — identical is not the same as correct`,
    );
  }
});
