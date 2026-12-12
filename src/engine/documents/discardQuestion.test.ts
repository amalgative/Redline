import { test } from "node:test";
import assert from "node:assert/strict";
import { discardQuestion, type StrandedDoc } from "./discardQuestion";

/**
 * ⚠⚠ **The defect this file exists for was a TRUE sentence and a FALSE one about
 * the SAME DOCUMENT, seconds apart.** Driven 2026-08-28 in the release AppImage
 * against a PDF in a read-only directory, so its `.amed` sidecar could not be
 * created and every write threw:
 *
 *     tab ✕ : "failcase.pdf" … — writing them just now failed.
 *     window ✕: "failcase.pdf" … and no file to save them to.
 *
 * `flushSavable` returned `{ name }` and dropped the reason, so the quit guard
 * had nothing left to distinguish with and hard-coded "no file to save them to".
 *
 * ⚠ These tests pin the WORDS, not just the branching, because the words are the
 * whole deliverable — the two sentences prescribe different remedies (Save As
 * versus fix the permission), and a guard that names the wrong one is a guard
 * that sends its reader the wrong way while looking like it worked.
 */

const nowhere = (name: string): StrandedDoc => ({ name, writeFailed: false });
const failed = (name: string): StrandedDoc => ({ name, writeFailed: true });

test("⚠⚠ a document that never had a sidecar is told it has NOWHERE to save", () => {
  assert.equal(
    discardQuestion([nowhere("Untitled.pdf")], "close"),
    '"Untitled.pdf" has markups that have not been saved and no file to save them to. ' +
      "Closing it will discard them.",
  );
});

test("⚠⚠ a document whose write FAILED is told the WRITE failed, not that it has nowhere", () => {
  const q = discardQuestion([failed("failcase.pdf")], "close");
  assert.equal(
    q,
    '"failcase.pdf" has markups that have not been saved — writing them just now failed. ' +
      "Closing it will discard them.",
  );
  assert.ok(
    !q.includes("no file to save them to"),
    "a document WITH a sidecar is being told it has nowhere to save — this is the driven defect, " +
      `verbatim: ${q}`,
  );
});

test("⚠⚠ the QUIT gesture says the same two things — this is the half that lied", () => {
  assert.equal(
    discardQuestion([failed("failcase.pdf")], "quit"),
    '"failcase.pdf" has markups that have not been saved — writing them just now failed. ' +
      "Quitting will discard them.",
  );
  assert.equal(
    discardQuestion([nowhere("Untitled.pdf")], "quit"),
    '"Untitled.pdf" has markups that have not been saved and no file to save them to. ' +
      "Quitting will discard them.",
  );
});

test("⚠ the two gestures differ ONLY in the closing sentence", () => {
  const docs = [failed("a.pdf")];
  const close = discardQuestion(docs, "close");
  const quit = discardQuestion(docs, "quit");
  assert.notEqual(close, quit, "the gesture is not reaching the sentence at all");
  assert.equal(
    close.replace("Closing it will discard them.", ""),
    quit.replace("Quitting will discard them.", ""),
    "the two gestures have drifted apart in the part that describes the DOCUMENTS, which is " +
      "exactly the drift this module was written to end",
  );
});

test("⚠⚠ a MIXED list gives each group its own clause — one sentence would be wrong about one of them", () => {
  const q = discardQuestion([nowhere("Untitled.pdf"), failed("failcase.pdf")], "quit");
  assert.equal(
    q,
    '"Untitled.pdf" has markups that have not been saved and no file to save them to. ' +
      '"failcase.pdf" has markups that have not been saved — writing them just now failed. ' +
      "Quitting will discard them.",
  );
});

test("⚠ plural agrees WITHIN each group, not across the whole list", () => {
  const q = discardQuestion([nowhere("a.pdf"), nowhere("b.pdf"), failed("c.pdf")], "quit");
  assert.match(q, /"a\.pdf", "b\.pdf" have markups/, "the plural group is not reading as plural");
  assert.match(
    q,
    /"c\.pdf" has markups/,
    "a group of ONE is being made plural because the OTHER group has two — the count is being " +
      "taken from the whole list instead of the clause it belongs to",
  );
});

test("⚠ every stranded document is named, in the order it was given", () => {
  const q = discardQuestion([failed("z.pdf"), failed("a.pdf")], "quit");
  assert.ok(q.indexOf('"z.pdf"') < q.indexOf('"a.pdf"'), "the list is being reordered");
  assert.match(q, /"z\.pdf", "a\.pdf" have/, "the names are not being joined into one clause");
});

test("⚠ a name is QUOTED, so a document called `and` cannot read as part of the sentence", () => {
  assert.match(discardQuestion([nowhere("and")], "quit"), /^"and" has/);
});

/**
 * ⚠ Deliberately total rather than throwing. The quit caller has already called
 * `event.preventDefault()` by the time it composes this, and a throw there leaves
 * a window that cannot be closed — the `destroy()` trap, which cost this project
 * a session. Both callers check `length` first; this pins what happens if one
 * ever stops.
 */
test("⚠ nothing stranded composes NO question, not a dangling `Quitting will discard them.`", () => {
  assert.equal(discardQuestion([], "quit"), "");
  assert.equal(discardQuestion([], "close"), "");
});

test("⚠ the updater's restart asks in its own words — installing an update exits the app", () => {
  const q = discardQuestion([{ name: "sheet.pdf", writeFailed: false }], "restart");
  assert.match(q, /Restarting to update will discard them\.$/, q);
  assert.doesNotMatch(q, /Quitting|Closing/, q);
});
