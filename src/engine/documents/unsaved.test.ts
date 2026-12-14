import { test } from "node:test";
import assert from "node:assert/strict";
import {
  forgetDoc,
  isPdfStale,
  isUnsaved,
  noteSaved,
  notePdfBytesMutated,
  notePdfSaved,
  resetUnsavedTracking,
  trackedDocCount,
  trackedPdfCount,
} from "./unsaved";

const ENV_A = JSON.stringify({ version: 2, markups: [] });
const ENV_B = JSON.stringify({ version: 2, markups: [{ id: "m1" }] });

test("⚠⚠ a document opened with markups already on it is NOT unsaved", () => {
  resetUnsavedTracking();
  // A sheet marked up in Revu. Treating its existing markups as unsaved work is
  // how a guard becomes a prompt on every close, which trains people past it.
  noteSaved("doc", ENV_B);
  assert.equal(isUnsaved("doc", ENV_B), false, "an untouched document is being reported as unsaved");
});

test("⚠⚠ a change after the baseline IS unsaved", () => {
  resetUnsavedTracking();
  noteSaved("doc", ENV_A);
  assert.equal(isUnsaved("doc", ENV_B), true, "a drawn markup is not being reported");
});

test("⚠ a save clears it, and only for the document that was saved", () => {
  resetUnsavedTracking();
  noteSaved("a", ENV_A);
  noteSaved("b", ENV_A);
  assert.equal(isUnsaved("a", ENV_B), true, "control: a is dirty before its save");
  noteSaved("a", ENV_B);
  assert.equal(isUnsaved("a", ENV_B), false, "a save did not clear the document it wrote");
  assert.equal(isUnsaved("b", ENV_B), true, "⚠ one document's save cleared ANOTHER document's state");
});

test("⚠⚠ an UNTRACKED document reads as unsaved — the safe direction", () => {
  resetUnsavedTracking();
  // Registration happens in finishOpen, so this means a wiring mistake. A
  // data-loss guard that skips a needed question is worse than one that asks a
  // needless one.
  assert.equal(isUnsaved("never-registered", ENV_A), true, "an untracked document is being let through silently");
});

test("⚠ a closed document is forgotten, and then reads unsaved again", () => {
  resetUnsavedTracking();
  noteSaved("doc", ENV_B);
  assert.equal(trackedDocCount(), 1);
  forgetDoc("doc");
  assert.equal(trackedDocCount(), 0, "the baseline leaked after close");
  assert.equal(isUnsaved("doc", ENV_B), true, "a forgotten document should fall back to the safe direction");
});

test("⚠ the comparison is exact — a reordered envelope is a CHANGE, not a match", () => {
  resetUnsavedTracking();
  // markupsEnvelope builds the same object literal every time, so key order is
  // stable and a byte difference is a real difference. This pins that this
  // module does no normalising of its own: the writer defines the bytes.
  noteSaved("doc", '{"a":1,"b":2}');
  assert.equal(isUnsaved("doc", '{"b":2,"a":1}'), true, "this module is normalising, which would hide a real change");
});

/* ─────────────────────────────────────────────────────────────────────────
 * ⚠⚠⚠ THE SECOND BASELINE — "saved" had two meanings and one was untracked
 *
 * Reported by the owner 2026-09-08 as two things: the app never asks to save before
 * closing, and a saved PDF did not contain his markups. **They are one thing.**
 * The autosave writes the SIDECAR and calls `noteSaved`, so `isUnsaved` goes
 * false continuously; the quit guard then has nothing to ask about, while the
 * user's own PDF still contains none of the work.
 * ───────────────────────────────────────────────────────────────────────── */

test("⚠⚠⚠ a sidecar save does NOT make the PDF current — the whole defect, in one assertion", () => {
  resetUnsavedTracking();
  noteSaved("doc", ENV_A);
  notePdfSaved("doc", ENV_A);
  // The user draws. Autosave writes the sidecar, as it does every few seconds.
  noteSaved("doc", ENV_B);

  assert.equal(isUnsaved("doc", ENV_B), false, "control: nothing is at risk — the sidecar is current");
  assert.equal(
    isPdfStale("doc", ENV_B),
    true,
    "the PDF was reported current after a SIDECAR write. That is why closing asked nothing and " +
      "the file on disk had no markups in it.",
  );
});

test("⚠⚠ and a PDF save clears the PDF baseline — only for the document that was written", () => {
  resetUnsavedTracking();
  notePdfSaved("a", ENV_A);
  notePdfSaved("b", ENV_A);
  assert.equal(isPdfStale("a", ENV_B), true, "control: a is stale before its save");
  notePdfSaved("a", ENV_B);
  assert.equal(isPdfStale("a", ENV_B), false, "a PDF save did not clear the document it wrote");
  assert.equal(isPdfStale("b", ENV_B), true, "⚠ one document's PDF save cleared ANOTHER document's state");
});

test("⚠⚠ the two baselines are INDEPENDENT in both directions", () => {
  /**
   * ⚠ The reverse of the headline case, and it has to hold too: a PDF written
   * while the sidecar write is failing must not report the work safe. Both
   * questions are asked of the same document at the same moment by different
   * callers, and either answering for the other is a data-loss bug.
   */
  resetUnsavedTracking();
  noteSaved("doc", ENV_A);
  notePdfSaved("doc", ENV_B);
  assert.equal(isUnsaved("doc", ENV_B), true, "the sidecar is behind and must say so");
  assert.equal(isPdfStale("doc", ENV_B), false, "the PDF is current and must say so");
});

test("⚠⚠ an untracked document reads PDF-STALE — the safe direction, and its cost is stated", () => {
  /**
   * ⚠ The cost of this direction is a prompt on every close if `finishOpen`
   * stops recording the PDF baseline — `cadence.ts`'s "trains people to dismiss
   * it" failure. That is why the open path records BOTH, and why this test says
   * so rather than only asserting the value.
   */
  resetUnsavedTracking();
  assert.equal(isPdfStale("never-registered", ENV_A), true);
});

test("⚠⚠ forgetDoc clears BOTH baselines — a half-forgotten document is a lie in one of two ways", () => {
  resetUnsavedTracking();
  noteSaved("doc", ENV_B);
  notePdfSaved("doc", ENV_B);
  assert.equal(trackedDocCount(), 1);
  assert.equal(trackedPdfCount(), 1);
  forgetDoc("doc");
  assert.equal(trackedDocCount(), 0, "the sidecar baseline leaked after close");
  assert.equal(trackedPdfCount(), 0, "the PDF baseline leaked after close — a reused id inherits it");
  assert.equal(isPdfStale("doc", ENV_B), true, "a forgotten document must fall back to the safe direction");
});

test("⚠⚠ notePdfBytesMutated marks the PDF stale without a markup-envelope change, and notePdfSaved clears it", () => {
  resetUnsavedTracking();
  noteSaved("doc", ENV_A);
  notePdfSaved("doc", ENV_A);
  assert.equal(isPdfStale("doc", ENV_A), false);
  notePdfBytesMutated("doc");
  assert.equal(isPdfStale("doc", ENV_A), true, "form/byte edits must make the PDF stale even with unchanged markups");
  notePdfSaved("doc", ENV_A);
  assert.equal(isPdfStale("doc", ENV_A), false, "saving the PDF clears pdfBytesDirty");
});
