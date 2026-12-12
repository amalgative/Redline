import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import {
  STRIP_WARNING,
  askStripWarning,
  forgetStripWarning,
  needsStripWarning,
  resetStripWarningsForTest,
} from "./stripWarnStore.ts";
import { useConfirmStore } from "./confirmStore.ts";

/**
 * The strip-on-edit warning's decision, tested where it lives.
 *
 * ⚠ The logic is in a module rather than in `Viewport.tsx` for the reason
 * `confirmStore` records: this repo has no jsdom and no React testing library,
 * so anything inside a component can only be checked by scanning its source.
 */

beforeEach(() => {
  resetStripWarningsForTest();
  useConfirmStore.setState({ queue: [] });
});

/** Answer the next queued confirm, as a user clicking would. */
function answer(ok: boolean): void {
  const pending = useConfirmStore.getState().queue[0];
  assert.ok(pending, "no confirm was raised");
  // ⚠ The store became tri-state on 2026-09-08 for the close prompt. A
  // two-button confirm has no `deny`, so a user's "no" here is `cancel` —
  // which is also what a torn-down dialog resolves to, and the direction this
  // whole store exists to take.
  useConfirmStore.getState().answer(pending!.id, ok ? "confirm" : "cancel");
}

/* ── when it is owed ──────────────────────────────────────────────────────── */

test("⚠⚠ owed only when the document is ENCRYPTED — not merely open", () => {
  /**
   * ⚠ This keys off `encrypted`, never `passwordProtected`. A permissions-only
   * file is encrypted and never prompts for a password, so the older flag is
   * false for the shape this feature mostly produces — see
   * `render/encryptedFlags.test.ts`.
   */
  assert.equal(needsStripWarning("doc-1", true), true);
  assert.equal(needsStripWarning("doc-1", false), false, "a plain document owes nothing");
});

test("⚠ no document, no warning", () => {
  assert.equal(needsStripWarning(null, true), false);
});

test("⚠⚠⚠ ONCE per document, not per markup", async () => {
  /**
   * A drafter marking up a protected sheet adds fifty. A prompt on each is a
   * feature nobody keeps — they answer it reflexively within a minute, which is
   * how a real warning stops being read.
   */
  assert.equal(needsStripWarning("doc-1", true), true);
  const p = askStripWarning("doc-1");
  answer(true);
  assert.equal(await p, true);
  assert.equal(needsStripWarning("doc-1", true), false, "it asked twice");
});

test("⚠⚠ REFUSING does not re-arm it — the user has already been told", async () => {
  const p = askStripWarning("doc-1");
  answer(false);
  assert.equal(await p, false);
  assert.equal(
    needsStripWarning("doc-1", true),
    false,
    "a refusal must not turn this into the per-markup prompt it exists to avoid",
  );
});

test("⚠⚠ marked as asked BEFORE awaiting — two commits in one tick raise ONE dialog", async () => {
  /**
   * ⚠ A composite stamp or a fast double-click commits twice in the same tick.
   * If `asked` were set after the await, both would see it empty and a second
   * dialog would queue behind the first.
   */
  const a = askStripWarning("doc-1");
  const b = needsStripWarning("doc-1", true);
  assert.equal(b, false, "the second commit in the same tick still saw the warning as owed");
  assert.equal(useConfirmStore.getState().queue.length, 1, "a second dialog was queued");
  answer(true);
  await a;
});

test("⚠ two documents are asked separately", async () => {
  const p = askStripWarning("doc-1");
  answer(true);
  await p;
  assert.equal(needsStripWarning("doc-2", true), true, "doc-2 inherited doc-1's answer");
});

test("⚠ closing a document forgets it — reopening must ask again", async () => {
  const p = askStripWarning("doc-1");
  answer(true);
  await p;
  forgetStripWarning("doc-1");
  assert.equal(needsStripWarning("doc-1", true), true);
});

/* ── the wording ──────────────────────────────────────────────────────────── */

/**
 * ## ⚠⚠ KNOWN LIMITATION — THIS PINS THE WORDS, NOT THE CLAIM
 *
 * sub-1 evaluated the three assertions below against candidate rewrites rather
 * than reading them, 2026-09-07:
 *
 *   softened "may not be recoverable"                       ✅ caught
 *   second sentence dropped entirely                        ✅ caught
 *   "Restore them from a backup"                            ✅ caught
 *   "Retrieve them from the original"                       ⛔ PASSES
 *   "cannot be recovered by this app, but can be retrieved
 *    later"                                                 ⛔⛔ PASSES
 *
 * ▶ **The last row is the one that matters: a string can contain "cannot be
 * recovered" and promise recovery in the very next clause, and all three
 * assertions still pass.** The danger is a TRAILING CLAUSE, not a synonym — and
 * a banned-word list cannot see one.
 *
 * ⚠ This is a COVERAGE GAP, not a live defect: the shipped string is correct.
 * ⚠⚠ And note why a word list cannot decide it — *"retrieve them from the
 * original"* would be **TRUE** under copy-now, because the original is open
 * beside you with its markups intact. The test cannot distinguish a false
 * promise from a true one by vocabulary.
 *
 * ⛔ NOT widened tonight, deliberately. The shape of the fix is known — add
 * `retrieve`, `get .* back`, `unlock`, `recoverable` to the banned set AND
 * assert nothing follows the second sentence — and it belongs in its own commit
 * with its own mutation rather than at the end of a long session.
 */
test("⚠⚠⚠ the second sentence is what stops this reading as a recovery path", () => {
  /**
   * ⚠ Stripping cannot RECOVER anything: once encrypted we cannot read the
   * markup record at all, so a user who edits and saves gets a file containing
   * only the NEW markup. The wording must not imply rescue, and this pins both
   * halves so a later tidy cannot drop the second one for brevity.
   */
  assert.match(STRIP_WARNING, /Saving will remove this document's protection\./);
  assert.match(STRIP_WARNING, /cannot be recovered/);
  assert.doesNotMatch(
    STRIP_WARNING,
    /restore|recover the|will be kept|preserved/i,
    "the wording must not imply anything is rescued",
  );
});
