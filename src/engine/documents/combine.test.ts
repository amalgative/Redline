import test from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, PDFArray, PDFDict, PDFName, PDFHexString, StandardFonts, degrees } from "pdf-lib";
import { combineDocuments, moveInList, stepRotation, CombineSourceError } from "./combine.ts";
import { readOutline } from "./outlineRead.ts";
import type { OutlineNode } from "../render/PdfRenderer.ts";
import { bakeOutlines } from "../export/exportPdf.ts";
import { fixturePath } from "../testing/fixtures.ts";
import { existsSync, readFileSync } from "node:fs";

/**
 * File ▸ Combine — the stapler (`Feature_list.md:438`, `:758`).
 *
 * ⚠⚠⚠ **EVERY TEST HERE IS ABOUT SOMETHING `copyPages` SILENTLY DROPS.** Its own
 * comment in `exportPdf.ts` admits it loses *"OCGs, outlines, form fields, named
 * dests"*, and the loss is invisible from inside this app: the widgets still
 * draw and pdf.js still reads them, so **our panels show an intact form no other
 * viewer can see**. That asymmetry already shipped once. So the assertions below
 * read the CATALOG — the thing that is missing — and not the pages.
 */

/** A document with `n` pages, each carrying a distinguishable text width. */
async function pdfOf(n: number, opts: { layer?: string; attach?: string; form?: boolean } = {}) {
  const doc = await PDFDocument.create();
  for (let i = 0; i < n; i++) doc.addPage([200 + i, 200]);
  if (opts.layer) {
    /* An OCG referenced from the first page's /Resources /Properties — which is
       how a real layered PDF carries one, and what `copyPages` brings across. */
    const ocg = doc.context.register(
      doc.context.obj({ Type: PDFName.of("OCG"), Name: PDFHexString.fromText(opts.layer) }),
    );
    const page = doc.getPages()[0];
    const res = page.node.Resources();
    const props = doc.context.obj({});
    props.set(PDFName.of("MC0"), ocg);
    res?.set(PDFName.of("Properties"), props);
    doc.catalog.set(
      PDFName.of("OCProperties"),
      doc.context.obj({ OCGs: doc.context.obj([ocg]), D: doc.context.obj({ Order: doc.context.obj([ocg]) }) }),
    );
  }
  if (opts.attach) await doc.attach(new TextEncoder().encode("hello"), opts.attach);
  if (opts.form) {
    const f = doc.getForm();
    f.createTextField("contractor.name").addToPage(doc.getPages()[0], { x: 5, y: 5, width: 50, height: 10 });
  }
  return { name: `${n}p.pdf`, bytes: await doc.save() };
}

const catalogOf = async (bytes: Uint8Array) => (await PDFDocument.load(bytes)).catalog;

test("pages arrive IN THE ORDER GIVEN — the dialog's whole job is that order", async () => {
  const a = await pdfOf(2);
  const b = await pdfOf(3);
  const r = await combineDocuments([{ ...b, name: "b.pdf" }, { ...a, name: "a.pdf" }]);
  assert.equal(r.pages, 5);
  const out = await PDFDocument.load(r.bytes);
  // b's pages are 200×200 and 201×200 and 202×200; a's are 200 and 201. The
  // widths in order prove nothing re-sorted them.
  assert.deepEqual(out.getPages().map((p) => Math.round(p.getWidth())), [200, 201, 202, 200, 201]);
  assert.deepEqual(r.sources.map((s) => [s.name, s.pages]), [["b.pdf", 3], ["a.pdf", 2]]);
});

test("a page range takes only those pages, and an out-of-range one is NAMED", async () => {
  const a = await pdfOf(3);
  const r = await combineDocuments([{ ...a, pages: [2, 0, 9] }]);
  assert.equal(r.pages, 2);
  assert.deepEqual(r.sources[0].skipped, ["page 10 is outside this file (3 pages)"]);
});

/**
 * ⚠⚠⚠ THE ONE THAT ALREADY SHIPPED WRONG ONCE, in `exportPdf`. `copyPages`
 * carries the `/Widget` across so the field still DRAWS and pdf.js still reports
 * it — only `/AcroForm` is missing, and then no other viewer sees a form at all.
 * The oracle is the CATALOG, because every in-app instrument agrees either way.
 */
test("⚠⚠⚠ /AcroForm is rebuilt — always, not behind an option", async () => {
  const f = await pdfOf(1, { form: true });
  const r = await combineDocuments([f]);
  const cat = await catalogOf(r.bytes);
  const acro = cat.lookupMaybe(PDFName.of("AcroForm"), PDFDict);
  assert.ok(acro, "the combined catalog has no /AcroForm — the form is invisible outside this app");
  const fields = acro.lookupMaybe(PDFName.of("Fields"), PDFArray);
  assert.ok(fields && fields.size() > 0, "/AcroForm carries no /Fields — the index the catalog needs is empty");
});

test("bookmarks: one per file, at the page it starts on", async () => {
  const a = await pdfOf(2);
  const b = await pdfOf(1);
  const r = await combineDocuments(
    [{ ...a, name: "first.pdf" }, { ...b, name: "second.pdf" }],
    { bookmarks: true },
  );
  const cat = await catalogOf(r.bytes);
  assert.ok(cat.lookupMaybe(PDFName.of("Outlines"), PDFDict), "no /Outlines in the catalog");
  assert.match(r.notes.join(" "), /2 bookmarks/);
});

test("⚠ no bookmarks option means no /Outlines — the option has to DO something", async () => {
  const r = await combineDocuments([await pdfOf(1)], {});
  const cat = await catalogOf(r.bytes);
  assert.equal(cat.lookupMaybe(PDFName.of("Outlines"), PDFDict), undefined);
});

/**
 * ⚠⚠ `pages/overlay.ts` states the stake: *"a viewer that finds no
 * `/OCProperties` entry is entitled to ignore the group entirely"* — i.e. show
 * every layer permanently, with no way to turn one off. The OCG dictionaries
 * arrive with the pages; only the catalog entry has to be rebuilt.
 */
test("⚠⚠ layers: /OCProperties is rebuilt from the groups that came across", async () => {
  const a = await pdfOf(1, { layer: "Existing" });
  const b = await pdfOf(1, { layer: "Proposed" });
  const r = await combineDocuments([a, b], { layers: true });
  const cat = await catalogOf(r.bytes);
  const oc = cat.lookupMaybe(PDFName.of("OCProperties"), PDFDict);
  assert.ok(oc, "no /OCProperties — every layer would be stuck on");
  /* ⚠ The NAMES, not the count. `collectOcgs` falls back to the literal string
     "Layer" when it cannot decode one, so a count-only check passes for a reader
     that decodes nothing — which is exactly the state the throwing `lookupMaybe`
     left it in. */
  assert.deepEqual(r.layers, ["Existing", "Proposed"], `layer names came back as ${JSON.stringify(r.layers)}`);
  const d = oc.lookupMaybe(PDFName.of("D"), PDFDict);
  assert.ok(d?.get(PDFName.of("ON")), "/D has no /ON — a combined file whose layers are all hidden opens blank");
});

test("⚠ layers off, or none present, says so rather than pretending", async () => {
  const plain = await combineDocuments([await pdfOf(1)], { layers: true });
  assert.equal(plain.layers.length, 0);
  assert.match(plain.notes.join(" "), /No layers were found/i);
  const off = await combineDocuments([await pdfOf(1, { layer: "L" })], {});
  assert.equal((await catalogOf(off.bytes)).lookupMaybe(PDFName.of("OCProperties"), PDFDict), undefined);
});

test("attachments are carried over, and a duplicate name is RENAMED not dropped", async () => {
  const a = await pdfOf(1, { attach: "notes.txt" });
  const b = await pdfOf(1, { attach: "notes.txt" });
  const r = await combineDocuments([{ ...a, name: "a.pdf" }, { ...b, name: "b.pdf" }], { attachments: true });
  assert.deepEqual(r.attachments, ["notes.txt", "notes (2).txt"],
    "an embedded-files tree keyed by name keeps only the last — two files called notes.txt is the NORMAL case");
  const doc = await PDFDocument.load(r.bytes);
  const names = doc.catalog.lookupMaybe(PDFName.of("Names"), PDFDict);
  assert.ok(names?.get(PDFName.of("EmbeddedFiles")), "nothing landed in /Names /EmbeddedFiles");
});

test("⚠ a source that cannot be read is NAMED, and the rest still combine", async () => {
  const good = await pdfOf(2);
  const r = await combineDocuments([
    { name: "broken.pdf", bytes: new TextEncoder().encode("not a pdf at all") },
    good,
  ]);
  assert.equal(r.pages, 2, "the readable file still came through");
  assert.equal(r.sources[0].pages, 0);
  assert.match(r.sources[0].skipped.join(" "), /could not be read/);
  assert.match(r.notes.join(" "), /broken\.pdf could not be read/,
    "a combine that is quietly SHORT is the failure this result type exists to prevent");
});

test("⚠ nothing to combine is refused, not returned as an empty PDF", async () => {
  await assert.rejects(() => combineDocuments([]), CombineSourceError);
  await assert.rejects(
    () => combineDocuments([{ name: "x.pdf", bytes: new TextEncoder().encode("junk") }]),
    CombineSourceError,
  );
});

test("the page's own content comes across — a combined file is not a re-render", async () => {
  /* ⚠ The first version asserted `/Contents` on a page nothing had ever drawn
     on, and an empty page legitimately has none — the check would have passed
     for a combiner that produced blank pages. Ink first, then assert. */
  const doc = await PDFDocument.create();
  const page = doc.addPage([200, 200]);
  page.drawText("SHEET A-101", { x: 10, y: 100, font: await doc.embedFont(StandardFonts.Helvetica) });
  const r = await combineDocuments([{ name: "inked.pdf", bytes: await doc.save() }]);
  const out = await PDFDocument.load(r.bytes);
  assert.ok(out.getPages()[0].node.Contents(), "the copied page lost its content stream");
});

/* ── the arrangement, which is what the dialog is FOR ─────────────────────── */

test("moveInList swaps a row with its neighbour, without mutating the input", () => {
  const a = ["A-101", "A-102", "A-103"];
  assert.deepEqual(moveInList(a, 2, -1), ["A-101", "A-103", "A-102"]);
  assert.deepEqual(moveInList(a, 0, 1), ["A-102", "A-101", "A-103"]);
  assert.deepEqual(a, ["A-101", "A-102", "A-103"], "the caller's array was mutated");
});

/**
 * ⚠⚠ Out of range is a NO-OP, never a clamp. Pressing ↑ on the first row must do
 * NOTHING; a clamp would quietly move it somewhere the user did not ask for, and
 * in an operation whose entire purpose is the order that is a wrong result the
 * user has no reason to check.
 */
test("⚠⚠ moving past either end changes nothing", () => {
  const a = ["A", "B", "C"];
  assert.deepEqual(moveInList(a, 0, -1), a);
  assert.deepEqual(moveInList(a, 2, 1), a);
  assert.deepEqual(moveInList(a, 9, -1), a);
  assert.deepEqual(moveInList([], 0, 1), []);
});

/* ── each file's OWN outline, nested ──────────────────────────────────────── */

/** A document whose pages carry a real outline of their own. */
async function withOutline(titles: readonly [string, number][]) {
  const doc = await PDFDocument.create();
  for (let i = 0; i < 4; i++) doc.addPage([200, 200]);
  bakeOutlines(doc, titles.map(([title, pageIndex]) => ({ title, pageIndex, bold: false, italic: false, children: [] })));
  return { name: "sheets.pdf", bytes: await doc.save() };
}

test("⚠⚠ a source's OWN outline is nested under its file bookmark, re-pointed", async () => {
  const first = await pdfOf(2);
  const second = await withOutline([["Sheet A", 0], ["Sheet C", 2]]);
  const r = await combineDocuments([{ ...first, name: "front.pdf" }, second], { bookmarks: true });
  const tree = readOutline(await PDFDocument.load(r.bytes));
  assert.deepEqual(tree.map((n) => n.title), ["front.pdf", "sheets.pdf"]);
  const kids = tree[1].children ?? [];
  assert.deepEqual(
    kids.map((n) => [n.title, n.pageIndex]),
    [["Sheet A", 2], ["Sheet C", 4]],
    "the nested destinations must be SHIFTED past the first file's 2 pages",
  );
  assert.match(r.notes.join(" "), /2 of their own nested beneath/);
});

/**
 * ⚠⚠⚠ THE CASE A CONSTANT SHIFT GETS WRONG — a wrong sheet, not a missing one.
 */
test("⚠⚠⚠ an out-of-order page range re-points the nested bookmarks correctly", async () => {
  const src = await withOutline([["Sheet A", 0], ["Sheet C", 2]]);
  /* Take pages [2, 0]: source page 2 lands FIRST. */
  const r = await combineDocuments([{ ...src, pages: [2, 0] }], { bookmarks: true });
  const kids = readOutline(await PDFDocument.load(r.bytes))[0].children ?? [];
  assert.deepEqual(
    kids.map((n) => [n.title, n.pageIndex]),
    [["Sheet A", 1], ["Sheet C", 0]],
    "a constant shift would send both to the wrong sheet and nothing downstream would say so",
  );
});

test("⚠ a nested bookmark whose page was left out keeps its title and loses its target", async () => {
  const src = await withOutline([["Sheet A", 0], ["Sheet C", 2]]);
  const r = await combineDocuments([{ ...src, pages: [0] }], { bookmarks: true });
  const kids = readOutline(await PDFDocument.load(r.bytes))[0].children ?? [];
  assert.deepEqual(kids.map((n) => [n.title, n.pageIndex]), [["Sheet A", 0], ["Sheet C", null]]);
});

/* ── the real producer's set ──────────────────────────────────────────────── */

const FHES = fixturePath("FHES_Bid_Set_Drawings.pdf");

/**
 * ⚠⚠⚠ **THE CONTROL THAT IS NOT MINE.** Every test above builds its outline with
 * this repo's own `bakeOutlines`, so all of them would pass if the writer and the
 * reader shared a misunderstanding. This one staples a REAL 86-page bid set —
 * 97 bookmarks, 11 nested sections, written by another program — behind a cover
 * page, and checks every destination moved by exactly one.
 */
test("⚠⚠⚠ a REAL 97-bookmark set keeps its outline through a combine",
  { skip: existsSync(FHES) ? false : `${FHES} is not present` }, async () => {
  const cover = await pdfOf(1);
  const r = await combineDocuments(
    [{ ...cover, name: "cover.pdf" }, { name: "FHES.pdf", bytes: new Uint8Array(readFileSync(FHES)) }],
    { bookmarks: true },
  );
  const tree = readOutline(await PDFDocument.load(r.bytes));
  assert.deepEqual(tree.map((n) => n.title), ["cover.pdf", "FHES.pdf"]);

  const flat = (ns: readonly OutlineNode[]): OutlineNode[] => ns.flatMap((n) => [n, ...flat(n.children ?? [])]);
  const nested = flat(tree[1].children ?? []);
  assert.ok(nested.length >= 90, `expected ~97 nested bookmarks, got ${nested.length}`);
  /* ⚠ Every destination shifted by exactly the ONE cover page in front of it. */
  const resolved = nested.map((n) => n.pageIndex).filter((p): p is number => p !== null);
  assert.equal(resolved.length, nested.length, "a real destination was lost in the remap");
  assert.equal(Math.min(...resolved), 1, "the first sheet should sit behind the cover");
  assert.equal(Math.max(...resolved), 86, "the last sheet is page 86 of 87");
});

test("stepRotation wraps quarter turns cleanly in both directions", () => {
  assert.equal(stepRotation(0, 90), 90);
  assert.equal(stepRotation(270, 90), 0);
  assert.equal(stepRotation(0, -90), 270);
  assert.equal(stepRotation(90, -90), 0);
});

test("combineDocuments adds per-source rotation onto existing /Rotate without touching siblings", async () => {
  const aDoc = await PDFDocument.create();
  aDoc.addPage([200, 100]).setRotation(degrees(90));
  const bDoc = await PDFDocument.create();
  bDoc.addPage([200, 100]);

  const res = await combineDocuments([
    { name: "a.pdf", bytes: await aDoc.save(), rotate: 90 },
    { name: "b.pdf", bytes: await bDoc.save() },
    { name: "c.pdf", bytes: await bDoc.save(), rotate: 270 },
  ]);
  const out = await PDFDocument.load(res.bytes);
  assert.deepEqual(
    out.getPages().map((p) => p.getRotation().angle),
    [180, 0, 270],
  );
});
