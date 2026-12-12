import test from "node:test";
import assert from "node:assert/strict";
import { uniqueDocumentName } from "./uniqueName.ts";

test("an unused name is returned untouched — the common case must not grow a suffix", () => {
  assert.equal(uniqueDocumentName("Untitled.pdf", []), "Untitled.pdf");
  assert.equal(uniqueDocumentName("Untitled.pdf", ["sample.pdf"]), "Untitled.pdf");
});

test("⚠⚠ the SECOND New PDF is distinguishable — the defect the quit guard exposed", () => {
  const taken = ["Untitled.pdf"];
  assert.equal(uniqueDocumentName("Untitled.pdf", taken), "Untitled-2.pdf");
});

test("⚠ it keeps counting past the second, and never re-issues a taken name", () => {
  const open: string[] = [];
  for (let i = 0; i < 5; i++) open.push(uniqueDocumentName("Untitled.pdf", open));
  assert.deepEqual(open, ["Untitled.pdf", "Untitled-2.pdf", "Untitled-3.pdf", "Untitled-4.pdf", "Untitled-5.pdf"]);
  assert.equal(new Set(open).size, open.length, "a name was issued twice");
});

/**
 * ⚠⚠ **THE MUTANT THIS EXISTS FOR.** Appending to the END of the string instead
 * of the stem yields `Untitled.pdf-2`, which still passes "the two names differ"
 * — and then `App.tsx`'s `.replace(/\.pdf$/i, "")` fails to strip it, so the
 * suffix lands in the file the user saves. Asserting the EXTENSION is what makes
 * the difference between the two implementations visible.
 */
test("⚠⚠ the suffix goes on the stem, so the name still ends in its extension", () => {
  const got = uniqueDocumentName("Untitled.pdf", ["Untitled.pdf"]);
  assert.ok(got.endsWith(".pdf"), `extension lost: ${got}`);
  assert.equal(got.replace(/\.pdf$/i, ""), "Untitled-2", "the stem is what carries the suffix");
});

test("⚠ a name with dots inside it only splits at the LAST one", () => {
  assert.equal(
    uniqueDocumentName("2016.01.14 charles drive.pdf", ["2016.01.14 charles drive.pdf"]),
    "2016.01.14 charles drive-2.pdf",
  );
});

test("⚠ a dotless name still dedupes, with no extension invented", () => {
  assert.equal(uniqueDocumentName("Untitled", ["Untitled"]), "Untitled-2");
});

test("⚠ a leading dot is the whole name, not an extension", () => {
  assert.equal(uniqueDocumentName(".profile", [".profile"]), ".profile-2");
});

/**
 * ⚠ The skip case: `Untitled-2.pdf` already open (the user closed the first and
 * made two more). Returning `Untitled-2.pdf` again would collide, which is the
 * whole failure being fixed.
 */
test("⚠ it steps over a suffix that is already taken", () => {
  assert.equal(
    uniqueDocumentName("Untitled.pdf", ["Untitled.pdf", "Untitled-2.pdf", "Untitled-3.pdf"]),
    "Untitled-4.pdf",
  );
});
