import { test } from "node:test";
import { DEFAULT_REVISION_OPTIONS } from "./revisions.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PDFDocument } from "pdf-lib";
import { collateSet, describeCollation, patchContentless } from "./printSet.ts";
import { DEFAULT_SET_OPTIONS, type PdfSet, type SetEntry } from "./sets.ts";
import { fixtureAbsent, BB_TEST } from "../testing/fixtures.ts";

/** ⚠ SKIPPED, never passed, when the gitignored fixture is absent — `engine/testing/fixtures.ts`. */
const NO_BB = fixtureAbsent(BB_TEST);

/**
 * Print Set (§1194).
 *
 * ⚠ §1194 is one sentence pointing at a *"Printing a Set"* section that **does
 * not exist in `Feature_list.md`**. So the behaviour below is derived from what
 * a Set is, and the derivations are stated rather than assumed — which is also
 * why they are tested rather than trusted.
 *
 * ⚠⚠ **THE HEADLINE DECISION INVERTS THE DRAWING LOG'S, ON PURPOSE.**
 * `drawingLogRows` defaults `includeSuperseded` to TRUE: a log documents *what
 * exists*, and one that dropped superseded sheets would answer "what is
 * current" while looking like it answered "what exists". A PRINTED SET IS NOT A
 * RECORD, IT IS AN INSTRUCTION — it is what somebody builds from, and a
 * superseded sheet stapled next to the revision replacing it is a site error.
 * Paper carries no revision filter to switch back on. Same field name, opposite
 * default, and neither module can infer the other's reason.
 */

const entry = (fileName: string, pageLabel: string, pageIndex = 0): SetEntry => ({
  docId: null, path: `/set/${fileName}`, fileName, pageIndex, pageLabel,
});

function setOf(entries: SetEntry[], revisions = DEFAULT_SET_OPTIONS.revisions): PdfSet {
  return {
    id: "s", name: "Test Set", path: null, entries,
    options: { ...DEFAULT_SET_OPTIONS, sortBy: "manual", revisions },
  };
}

/** A distinct PDF per file, so the collated order is checkable by page size. */
async function pdfWith(pages: number, widthBase: number): Promise<Uint8Array> {
  const d = await PDFDocument.create();
  for (let i = 0; i < pages; i++) {
    d.addPage([widthBase + i, 500]).drawRectangle({ x: 5, y: 5, width: 10, height: 10 });
  }
  return d.save();
}

async function widthsOf(bytes: Uint8Array): Promise<number[]> {
  const d = await PDFDocument.load(bytes);
  return d.getPages().map((p) => Math.round(p.getWidth()));
}

test("⚠⚠ the Set collates into ONE document, in SET order across files", async () => {
  /**
   * The point of "print the Set" rather than "print these files": a Set's order
   * interleaves sheets from several PDFs, and printing file by file would group
   * them by source — not the order anyone asked for, and not the order the
   * sheets are read in.
   */
  const a = await pdfWith(1, 100);
  const b = await pdfWith(1, 200);
  const set = setOf([entry("a.pdf", "A-101"), entry("b.pdf", "A-102"), entry("a.pdf", "A-103")]);
  // Three entries, two files, and the third comes from the FIRST file again.
  set.entries[2] = { ...set.entries[2], fileName: "a.pdf", path: "/set/a.pdf" };

  const r = await collateSet(set, async (e) => (e.fileName === "a.pdf" ? a : b));
  assert.equal(r.printed.length, 3);
  assert.deepEqual(await widthsOf(r.bytes), [100, 200, 100], "interleaved, not grouped by file");
});

test("⚠⚠ SUPERSEDED sheets are EXCLUDED by default — the opposite of the drawing log", async () => {
  const bytes = await pdfWith(1, 100);
  // Two revisions of the same sheet; the wildcard filter makes B supersede A.
  const set = setOf(
    [entry("A-101-RevA.pdf", "A-101"), entry("A-101-RevB.pdf", "A-101")],
    { ...DEFAULT_REVISION_OPTIONS, filter: "wildcard", wildcard: "*-Rev*" },
  );
  const r = await collateSet(set, async () => bytes);
  assert.equal(r.printed.length, 1, "only the current revision prints");
  assert.equal(r.printed[0].fileName, "A-101-RevB.pdf");
  assert.deepEqual(r.skipped.map((s) => s.reason), ["superseded"]);
});

test("⚠ …and asking for them puts them back", async () => {
  // The control. Without it "superseded are excluded" could pass on a collator
  // that dropped them unconditionally, and the option would be decoration.
  const bytes = await pdfWith(1, 100);
  const set = setOf(
    [entry("A-101-RevA.pdf", "A-101"), entry("A-101-RevB.pdf", "A-101")],
    { ...DEFAULT_REVISION_OPTIONS, filter: "wildcard", wildcard: "*-Rev*" },
  );
  const r = await collateSet(set, async () => bytes, { includeSuperseded: true });
  assert.equal(r.printed.length, 2);
  assert.deepEqual(r.skipped, []);
});

test("⚠⚠ a dropped sheet is always REPORTED, superseded ones included", async () => {
  /**
   * A printed set is checked by counting sheets against the index. A stack that
   * is quietly two short is a stack somebody builds from believing it is
   * complete — so even the exclusion the user chose by default gets a row.
   */
  const bytes = await pdfWith(1, 100);
  const set = setOf(
    [entry("A-101-RevA.pdf", "A-101"), entry("A-101-RevB.pdf", "A-101"), entry("gone.pdf", "A-102")],
    { ...DEFAULT_REVISION_OPTIONS, filter: "wildcard", wildcard: "*-Rev*" },
  );
  const r = await collateSet(set, async (e) => (e.fileName === "gone.pdf" ? null : bytes));
  assert.equal(r.printed.length, 1);
  assert.deepEqual(r.skipped.map((s) => [s.label, s.reason]).sort(),
    [["A-101", "superseded"], ["A-102", "unreadable"]]);
  assert.equal(describeCollation(r), "1 of 3 sheets · 1 superseded · 1 unreadable");
});

test("⚠ an unreadable FILE is reported per SHEET — the index lists sheets", async () => {
  // "A-203 is missing" is actionable; "one file failed" is not, and a file in a
  // set contributes many sheets.
  const set = setOf([entry("bad.pdf", "A-201"), entry("bad.pdf", "A-202", 1)]);
  const r = await collateSet(set, async () => new Uint8Array([1, 2, 3]));
  assert.equal(r.printed.length, 0);
  assert.deepEqual(r.skipped.map((s) => s.label), ["A-201", "A-202"]);
});

test("⚠ a page index past the end of its file is reported, not thrown", async () => {
  // A Set survives restarts by path, so the file it points at can have been
  // replaced with a shorter one since.
  const set = setOf([entry("short.pdf", "A-301", 5)]);
  const r = await collateSet(set, async () => await pdfWith(2, 100));
  assert.deepEqual(r.skipped.map((s) => s.reason), ["missing-page"]);
  assert.equal(r.bytes.length, 0, "nothing printable yields no document");
});

test("⚠ each source file is READ ONCE however many sheets it contributes", async () => {
  // A discipline PDF is routinely 60 MB; re-reading it per sheet turns a
  // 90-sheet print into 90 loads of the same bytes.
  const bytes = await pdfWith(3, 100);
  let reads = 0;
  const set = setOf([entry("a.pdf", "A-1", 0), entry("a.pdf", "A-2", 1), entry("a.pdf", "A-3", 2)]);
  const r = await collateSet(set, async () => { reads++; return bytes; });
  assert.equal(r.printed.length, 3);
  assert.equal(reads, 1, `read the same file ${reads} times`);
});

test("⚠ the SET's sort order wins, not the array order", async () => {
  // The panel shows `sortSetEntries`; a printed stack that disagreed with the
  // panel would be right about nothing anybody could check.
  const set: PdfSet = {
    id: "s", name: "S", path: null,
    entries: [entry("c.pdf", "A-103"), entry("a.pdf", "A-101"), entry("b.pdf", "A-102")],
    options: { ...DEFAULT_SET_OPTIONS, sortBy: "fileNameThenLabel" },
  };
  const widths: Record<string, number> = { "a.pdf": 100, "b.pdf": 200, "c.pdf": 300 };
  const r = await collateSet(set, async (e) => await pdfWith(1, widths[e.fileName]));
  assert.deepEqual(await widthsOf(r.bytes), [100, 200, 300], "sorted by file name, not as stored");
});

test("⚠ the REAL Revu fixture collates — it is contentless on every page", { skip: NO_BB }, async () => {
  // pdf-lib refuses to copy a page with no /Contents and fails the DOCUMENT.
  // `patchContentless` is the same guard `compose.ts` carries.
  const raw = new Uint8Array(readFileSync(BB_TEST));
  const set = setOf([entry("BB_test.pdf", "A-1", 0), entry("BB_test.pdf", "A-2", 2)]);
  const r = await collateSet(set, async () => await patchContentless(raw));
  assert.equal(r.printed.length, 2, JSON.stringify(r.skipped));
  assert.deepEqual(r.skipped, []);
});
