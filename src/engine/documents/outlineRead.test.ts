import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { PDFDocument, PDFDict, PDFName, PDFArray, PDFString, PDFNumber } from "pdf-lib";
import { readOutline, remapOutline } from "./outlineRead.ts";
import { bakeOutlines } from "../export/exportPdf.ts";
import { fixturePath } from "../testing/fixtures.ts";
import type { OutlineNode } from "../render/PdfRenderer.ts";

/**
 * The pdf-lib `/Outlines` reader File ▸ Combine needs (there is no renderer to
 * ask about a file that is never opened).
 *
 * ⚠⚠⚠ **TWO INSTRUMENTS, AND THE SECOND IS THE ONE THAT MATTERS.** A round trip
 * through this repo's OWN writer (`bakeOutlines`) proves the shape — and proves
 * only that two pieces of my own code agree, which is *"two instruments pointed
 * the same way"* and is exactly how a matrix-order bug survived fifteen unit
 * tests here. So every structural claim is ALSO made against a real producer's
 * outline: `FHES_Bid_Set_Drawings.pdf`, 97 entries over 86 pages, written by
 * something that is not us.
 */

const node = (p: Partial<OutlineNode> & { title: string }): OutlineNode => ({
  pageIndex: null, bold: false, italic: false, children: [], ...p,
});

async function roundTrip(tree: OutlineNode[], pages = 4): Promise<OutlineNode[]> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) doc.addPage([200, 200]);
  bakeOutlines(doc, tree);
  return readOutline(await PDFDocument.load(await doc.save()));
}

test("a flat outline survives a round trip through the app's own writer", async () => {
  const got = await roundTrip([
    node({ title: "Cover", pageIndex: 0 }),
    node({ title: "Plans", pageIndex: 2 }),
  ]);
  assert.deepEqual(got.map((n) => [n.title, n.pageIndex]), [["Cover", 0], ["Plans", 2]]);
});

test("nesting, bold and italic survive", async () => {
  const got = await roundTrip([
    node({ title: "A", pageIndex: 0, bold: true, children: [node({ title: "A.1", pageIndex: 1, italic: true })] }),
  ]);
  assert.equal(got[0].bold, true);
  assert.equal(got[0].children?.[0]?.title, "A.1");
  assert.equal(got[0].children?.[0]?.italic, true);
  assert.equal(got[0].children?.[0]?.pageIndex, 1);
});

test("⚠ a header bookmark with no destination reads back as null, not as page 0", async () => {
  const got = await roundTrip([node({ title: "Section", pageIndex: null })]);
  assert.equal(got[0].pageIndex, null, "a null destination becoming 0 sends every header bookmark to the cover");
});

test("a document with no /Outlines reads as an empty tree, not a throw", async () => {
  const doc = await PDFDocument.create();
  doc.addPage([200, 200]);
  assert.deepEqual(readOutline(await PDFDocument.load(await doc.save())), []);
});

/**
 * ⚠⚠ A NAMED destination — the form the round trip above can never produce,
 * because `bakeOutlines` writes direct arrays. A reader that handles only direct
 * arrays still returns every bookmark, each pointing at NOTHING, which looks
 * like a working outline until somebody clicks one.
 */
test("⚠⚠ a NAMED destination resolves — through /Names /Dests", async () => {
  const doc = await PDFDocument.create();
  for (let i = 0; i < 3; i++) doc.addPage([200, 200]);
  const ctx = doc.context;
  const target = doc.getPages()[2].ref;
  const destArr = ctx.obj([target, PDFName.of("XYZ"), null, null, null]);
  const namesDict = ctx.obj({ Names: ctx.obj([PDFString.of("sheet-3"), destArr]) });
  doc.catalog.set(PDFName.of("Names"), ctx.obj({ Dests: ctx.register(namesDict) }));
  const item = ctx.obj({ Title: PDFString.of("Sheet 3"), Dest: PDFString.of("sheet-3") });
  const itemRef = ctx.register(item);
  doc.catalog.set(PDFName.of("Outlines"), ctx.obj({ Type: PDFName.of("Outlines"), First: itemRef, Last: itemRef, Count: PDFNumber.of(1) }));
  const got = readOutline(await PDFDocument.load(await doc.save()));
  assert.deepEqual(got.map((n) => [n.title, n.pageIndex]), [["Sheet 3", 2]]);
});

test("⚠⚠ a /GoTo ACTION resolves too — the form with no /Dest at all", async () => {
  const doc = await PDFDocument.create();
  for (let i = 0; i < 3; i++) doc.addPage([200, 200]);
  const ctx = doc.context;
  const dest = ctx.obj([doc.getPages()[1].ref, PDFName.of("XYZ"), null, null, null]);
  const item = ctx.obj({
    Title: PDFString.of("Via action"),
    A: ctx.obj({ S: PDFName.of("GoTo"), D: dest }),
  });
  const ref = ctx.register(item);
  doc.catalog.set(PDFName.of("Outlines"), ctx.obj({ Type: PDFName.of("Outlines"), First: ref, Last: ref, Count: PDFNumber.of(1) }));
  const got = readOutline(await PDFDocument.load(await doc.save()));
  assert.deepEqual(got.map((n) => [n.title, n.pageIndex]), [["Via action", 1]]);
});

test("remapOutline re-points destinations and leaves nulls alone", () => {
  const tree = [node({ title: "A", pageIndex: 0, children: [node({ title: "A.1", pageIndex: 2 }), node({ title: "hdr" })] })];
  const got = remapOutline(tree, new Map([[0, 10], [2, 12]]));
  assert.equal(got[0].pageIndex, 10);
  assert.equal(got[0].children?.[0]?.pageIndex, 12);
  assert.equal(got[0].children?.[1]?.pageIndex, null, "a header bookmark must not acquire a destination");
  assert.equal(tree[0].pageIndex, 0, "the input was mutated");
});

/**
 * ⚠⚠⚠ THE CASE A SHIFT GETS WRONG, AND IT IS A WRONG SHEET RATHER THAN A MISSING
 * ONE. Combine takes a page RANGE per file, so pages need not land in order: ask
 * for [2, 0] and source page 2 becomes combined page 0. A constant shift sends
 * every bookmark to a plausible sheet that is not the one it names.
 */
test("⚠⚠⚠ an out-of-order page range re-points correctly, where a shift would not", () => {
  const tree = [node({ title: "Sheet C", pageIndex: 2 }), node({ title: "Sheet A", pageIndex: 0 })];
  /* source [2, 0] taken, landing at combined 5 and 6. */
  const got = remapOutline(tree, new Map([[2, 5], [0, 6]]));
  assert.deepEqual(got.map((n) => [n.title, n.pageIndex]), [["Sheet C", 5], ["Sheet A", 6]]);
});

test("⚠ a bookmark whose page was NOT included keeps its title and loses its target", () => {
  const tree = [node({ title: "Sheet B", pageIndex: 1 })];
  assert.deepEqual(remapOutline(tree, new Map([[0, 0]])), [node({ title: "Sheet B", pageIndex: null })]);
});

/* ── the real producer's outline ──────────────────────────────────────────── */

const FIXTURE = fixturePath("FHES_Bid_Set_Drawings.pdf");
const present = existsSync(FIXTURE);

/**
 * ⚠⚠⚠ **THE CONTROL THAT IS NOT MINE.** Everything above round-trips through
 * `bakeOutlines`, so it would pass just as happily if BOTH halves shared a
 * misunderstanding. This one reads 97 bookmarks a different program wrote.
 */
test("⚠⚠⚠ a REAL producer's outline — 86 pages, 97 entries", { skip: present ? false : `${FIXTURE} is not present` }, async () => {
  const doc = await PDFDocument.load(readFileSync(FIXTURE), { ignoreEncryption: true, throwOnInvalidObject: false });
  const tree = readOutline(doc);

  const flat = (ns: readonly OutlineNode[]): OutlineNode[] => ns.flatMap((n) => [n, ...flat(n.children ?? [])]);
  const all = flat(tree);
  assert.ok(all.length >= 90, `expected ~97 bookmarks, read ${all.length}`);

  /* ⚠⚠ THE ASSERTION THAT MATTERS: the destinations RESOLVED. A reader that
     understands the tree but not the destination form returns every title with
     `pageIndex: null` — a full outline that goes nowhere, and `all.length`
     alone cannot tell the two apart. */
  const resolved = all.filter((n) => n.pageIndex !== null);
  assert.ok(
    resolved.length >= all.length * 0.9,
    `only ${resolved.length}/${all.length} destinations resolved — the titles are being read and the targets are not`,
  );
  assert.ok(
    resolved.every((n) => n.pageIndex! >= 0 && n.pageIndex! < doc.getPageCount()),
    "a destination landed outside the document",
  );
  assert.ok(all.every((n) => n.title.length > 0), "a real bookmark read back with an empty title");
  assert.ok(new Set(resolved.map((n) => n.pageIndex)).size > 10, "every bookmark resolved to the SAME page — the lookup is not discriminating");
});

test("⚠ the fixture control: it really does carry an outline", { skip: present ? false : `${FIXTURE} is not present` }, async () => {
  const doc = await PDFDocument.load(readFileSync(FIXTURE), { ignoreEncryption: true, throwOnInvalidObject: false });
  const root = doc.catalog.lookupMaybe(PDFName.of("Outlines"), PDFDict);
  assert.ok(root, "the fixture has no /Outlines — the test above proves nothing about a real file");
  void PDFArray;
});
