import { test } from "node:test";
import assert from "node:assert/strict";
import { protectCopyNotice } from "./SecurityDialog.tsx";

/**
 * The Protect dialog's copy-now sentence, pinned.
 *
 * ## ⚠⚠⚠ IT WAS GUARDED BY NOTHING UNTIL NOW
 *
 * `grep -rn "stays open and unchanged" src/` returned ONE hit — the component
 * itself. The sentence carrying the owner's copy-now ruling had no test anywhere,
 * and a later tidy shortening it to *"Protect writes a new protected file."*
 * would have passed every gate this repo has.
 *
 * ## ⚠⚠ WHY THIS ONE AND NOT ONLY THE STRIP WARNING — the asymmetry
 *
 * If the strip warning weakens, a user is under-warned about something they can
 * still fix, because the original is open beside them with its markups intact.
 * **If THIS weakens, a user may believe Protect changed the document they still
 * have open — and act on that belief**, editing a file they think is protected
 * or discarding one they think is redundant.
 *
 * ⚠ Both halves are load-bearing and the second is the one that gets cut for
 * brevity: "Protect writes a new protected file" alone is TRUE and says nothing
 * about what happened to the document in front of you.
 */

test("⚠⚠⚠ the Protect notice says BOTH halves — a new file, AND the original untouched", () => {
  const s = protectCopyNotice("A-101.pdf");

  // 1 · a new file is written
  assert.match(s, /new protected file/, "it no longer says a new file is written");
  // 2 · …and the open document is unaffected. THE HALF THAT GETS CUT.
  assert.match(
    s,
    /stays open and unchanged/,
    "the sentence about the ORIGINAL is gone — a user may now believe Protect changed the open document",
  );
  // 3 · and it names the document, so "the original" is not ambiguous when
  //     several are open.
  assert.match(s, /A-101\.pdf/, "the notice does not name the document it is about");
});

test("⚠ it does not claim the open document was protected", () => {
  /**
   * ⚠ The failure mode is not only omission. A rewrite that reads "your document
   * is now protected" would be the exact belief this sentence exists to prevent,
   * and it would still contain "new protected file".
   */
  const s = protectCopyNotice("A-101.pdf");
  assert.doesNotMatch(
    s,
    /this document is now protected|your document is protected|has been protected/i,
    "the notice implies the OPEN document was protected; under copy-now it was not",
  );
});

test("⚠ the document name is interpolated, not hard-coded", () => {
  // Cheap, and it catches a refactor that drops the argument on the floor —
  // which would leave every user reading about someone else's file.
  assert.match(protectCopyNotice("B-200.pdf"), /B-200\.pdf/);
  assert.doesNotMatch(protectCopyNotice("B-200.pdf"), /A-101/);
});

/**
 * ⚠⚠ THE TRAILING-CLAUSE GUARD, and it exists because the sibling guard lacked it.
 *
 * `stripWarnStore.test.ts` banned rescue WORDS and was measured, the same day,
 * to pass `"cannot be recovered by this app, but can be retrieved later"` — a
 * string that satisfies every word check and reverses the meaning in its final
 * clause. A word list cannot decide that; a sentence count can.
 */
test("⚠⚠⚠ exactly TWO sentences — nothing may be appended that walks the claim back", () => {
  const s = protectCopyNotice("A-101.pdf");
  const sentences = s.split(/\.\s+|\.$/).filter((t) => t.trim().length > 0);
  assert.equal(
    sentences.length,
    2,
    `expected exactly two sentences, got ${sentences.length}: ${JSON.stringify(sentences)}. ` +
      "A third sentence is how a correct notice acquires a caveat that undoes it — measured on " +
      "this feature's sibling string, where a trailing clause survived every word-based check",
  );
});
