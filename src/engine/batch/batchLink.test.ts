import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, PDFName, PDFString, PDFDict, PDFArray } from "pdf-lib";
import {
  buildSheetIndex, findSheetReferences, writeSheetLinks,
  type LinkHit, type SheetRef, type TextPiece,
} from "./batchLink.ts";

/**
 * Batch Link (§378).
 *
 * The criterion that matters on a drawing set is the sheet number: a callout
 * reading `A-501` should reach sheet A-501. The failure that matters is the
 * opposite — linking `REV.03` to nothing, or a sheet to itself.
 */

const sheet = (s: string, file: string, page = 0): SheetRef => ({ sheet: s, file, page });
const piece = (text: string, x = 10, y = 20, width = 40, height = 8): TextPiece =>
  ({ text, x, y, width, height });

const INDEX = () =>
  buildSheetIndex([sheet("A-101", "A-101.pdf"), sheet("A-501", "A-501.pdf"), sheet("S-201", "S-201.pdf")]);

/* ── the index ───────────────────────────────────────────────────────────── */

test("the index is case-insensitive and trims", () => {
  const i = buildSheetIndex([sheet(" a-101 ", "f.pdf")]);
  assert.equal(i.get("A-101")?.file, "f.pdf");
});

test("⚠ a duplicate sheet number keeps the FIRST", () => {
  // Two revisions of A-101 in one run: a link has one destination, and silently
  // picking the later file would send readers to a revision they may not mean.
  const i = buildSheetIndex([sheet("A-101", "rev-a.pdf"), sheet("A-101", "rev-b.pdf")]);
  assert.equal(i.get("A-101")?.file, "rev-a.pdf");
  assert.equal(i.size, 1);
});

test("blank sheet numbers are ignored", () => {
  assert.equal(buildSheetIndex([sheet("", "f.pdf"), sheet("  ", "g.pdf")]).size, 0);
});

/* ── matching ────────────────────────────────────────────────────────────── */

const self = { file: "A-101.pdf", sheet: "A-101" };

test("a reference to another sheet is found", () => {
  const hits = findSheetReferences([piece("A-501")], 0, INDEX(), self);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].target.file, "A-501.pdf");
});

test("callout punctuation around the number is stripped", () => {
  const hits = findSheetReferences([piece("(A-501)"), piece("S-201:")], 0, INDEX(), self);
  assert.deepEqual(hits.map((h) => h.target.sheet), ["A-501", "S-201"]);
});

test("⚠ a sheet does not link to ITSELF", () => {
  // The reference on A-101 to "A-101" is its own title block, and a link that
  // reloads the page you are on is noise.
  assert.deepEqual(findSheetReferences([piece("A-101")], 0, INDEX(), self), []);
});

test("⚠ text that is not a known sheet number is left alone", () => {
  // A drawing is full of DETAIL.A, REV.03, M2.1. Matching a SHAPE rather than
  // the group's actual numbers would put invisible clickable regions over them.
  const hits = findSheetReferences(
    [piece("DETAIL.A"), piece("REV.03"), piece("M2.1"), piece("NOTES")],
    0, INDEX(), self,
  );
  assert.deepEqual(hits, []);
});

test("⚠ only whole text pieces match, never substrings", () => {
  // A rect can only be drawn around a run we have coordinates for; linking part
  // of one would put the clickable area over the wrong characters.
  assert.deepEqual(findSheetReferences([piece("SEE A-501 FOR DETAIL")], 0, INDEX(), self), []);
});

test("a zero-size piece is skipped rather than producing an unclickable link", () => {
  assert.deepEqual(findSheetReferences([piece("A-501", 0, 0, 0, 0)], 0, INDEX(), self), []);
});

test("a reference to another PAGE of the same file still links", () => {
  const index = buildSheetIndex([sheet("A-102", "A-101.pdf", 1)]);
  const hits = findSheetReferences([piece("A-102")], 0, index, self);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].target.page, 1);
});

/* ── writing ─────────────────────────────────────────────────────────────── */

async function blank(pages = 2, withAnnot = false): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) doc.addPage([612, 792]);
  if (withAnnot) {
    const a = doc.context.obj({
      Type: "Annot", Subtype: "Square", Rect: [0, 0, 10, 10], NM: PDFString.of("theirs"),
    });
    doc.getPage(0).node.set(PDFName.of("Annots"), doc.context.obj([doc.context.register(a)]));
  }
  return doc.save();
}

const hit = (target: SheetRef): LinkHit =>
  ({ page: 0, rect: { x: 10, y: 20, width: 40, height: 8 }, target });

async function annotsOf(bytes: Uint8Array, page = 0) {
  const doc = await PDFDocument.load(bytes);
  const arr = doc.getPage(page).node.Annots();
  const out: PDFDict[] = [];
  if (arr instanceof PDFArray) {
    for (const r of arr.asArray()) {
      const d = doc.context.lookup(r);
      if (d instanceof PDFDict) out.push(d);
    }
  }
  return { doc, annots: out };
}

test("a cross-file link is written as /GoToR naming the other file", async () => {
  const { bytes, written } = await writeSheetLinks(await blank(), [hit(sheet("A-501", "A-501.pdf", 2))], "A-101.pdf");
  assert.equal(written, 1);
  const { doc, annots } = await annotsOf(bytes);
  const link = annots.find((d) => (d.get(PDFName.of("Subtype")) as PDFName)?.asString() === "/Link")!;
  const action = doc.context.lookup(link.get(PDFName.of("A"))) as PDFDict;
  assert.equal((action.get(PDFName.of("S")) as PDFName).asString(), "/GoToR");
  const spec = doc.context.lookup(action.get(PDFName.of("F"))) as PDFDict;
  assert.equal((spec.get(PDFName.of("F")) as PDFString).decodeText(), "A-501.pdf");
});

test("⚠ a link within the SAME file is /GoTo, not a remote go-to at itself", async () => {
  // A viewer following /GoToR to the document it is already showing may reopen
  // it, losing the reader's place.
  const { bytes } = await writeSheetLinks(await blank(), [hit(sheet("A-102", "A-101.pdf", 1))], "A-101.pdf");
  const { doc, annots } = await annotsOf(bytes);
  const link = annots.find((d) => (d.get(PDFName.of("Subtype")) as PDFName)?.asString() === "/Link")!;
  const action = doc.context.lookup(link.get(PDFName.of("A"))) as PDFDict;
  assert.equal((action.get(PDFName.of("S")) as PDFName).asString(), "/GoTo");
});

test("⚠ existing annotations are KEPT", async () => {
  // A tool asked to add navigation that removed someone's comments is the worst
  // class of interop bug — the rule R5 states for the PDF path.
  const { bytes } = await writeSheetLinks(await blank(2, true), [hit(sheet("A-501", "A-501.pdf"))], "A-101.pdf");
  const { annots } = await annotsOf(bytes);
  assert.equal(annots.length, 2);
  assert.ok(annots.some((d) => (d.get(PDFName.of("Subtype")) as PDFName)?.asString() === "/Square"));
});

test("no hits leaves the file byte-identical", async () => {
  const src = await blank();
  const { bytes, written } = await writeSheetLinks(src, [], "A-101.pdf");
  assert.equal(written, 0);
  assert.equal(bytes, src, "the same array is handed back, untouched");
});

test("a hit on a page that isn't there is skipped, not thrown", async () => {
  const { written } = await writeSheetLinks(
    await blank(1),
    [{ ...hit(sheet("A-501", "A-501.pdf")), page: 9 }],
    "A-101.pdf",
  );
  assert.equal(written, 0);
});

test("the link has no visible border — a drawing is dense enough", async () => {
  const { bytes } = await writeSheetLinks(await blank(), [hit(sheet("A-501", "A-501.pdf"))], "A-101.pdf");
  const { doc, annots } = await annotsOf(bytes);
  const link = annots.find((d) => (d.get(PDFName.of("Subtype")) as PDFName)?.asString() === "/Link")!;
  const border = doc.context.lookup(link.get(PDFName.of("Border"))) as PDFArray;
  assert.deepEqual(border.asArray().map((n) => Number(n.toString())), [0, 0, 0]);
});
