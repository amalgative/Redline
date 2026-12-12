import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, PDFName, PDFString } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { exportAnnotatedPdf } from "./exportPdf.ts";
import { markupsFromAnnots, type RawAnnot } from "../import/pdfAnnotImport.ts";
import { enrichAnnot, readAnnotDicts } from "../import/annotDicts.ts";
import type { Markup } from "../scene/markup.ts";
import { SELF_SOURCE, type PageEntry } from "../../state/pageModelStore.ts";

/**
 * Rule R5 — **preserve what we don't understand** — has two halves, and only one
 * of them used to hold.
 *
 * *Keep:* an annotation we can't model (a Revu stamp, a highlight, a file
 * attachment) must survive a save untouched. That already worked, but only
 * because nothing ever removed source annotations — an accident, not a decision,
 * and untested.
 *
 * *Replace:* an annotation we DID import as a markup must not ALSO stay behind,
 * or every reviewed sheet gains a duplicate of every markup on each save, and
 * again on the next. Matching is by `/NM`: same name, same annotation.
 */

/** A file as another tool leaves it: one type we model, one we don't. */
async function reviewedPdf(): Promise<ArrayBuffer> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  const ctx = doc.context;
  const mk = (o: Record<string, unknown>) =>
    ctx.register(ctx.obj({ Type: "Annot", CA: 1, F: 4, T: PDFString.of("R. Reviewer"), ...o } as never));
  page.node.set(
    PDFName.of("Annots"),
    ctx.obj([
      mk({
        Subtype: "Square", Rect: [100, 400, 260, 500], C: [1, 0, 0],
        BS: ctx.obj({ W: 2, S: "S" }), NM: PDFString.of("revu-sq"),
      }),
      // No standard mapping — this is the data R5 protects.
      mk({ Subtype: "Stamp", Rect: [300, 300, 420, 360], NM: PDFString.of("revu-stamp"), Subj: PDFString.of("APPROVED") }),
      mk({ Subtype: "FileAttachment", Rect: [500, 700, 520, 720], NM: PDFString.of("revu-file") }),
    ]),
  );
  const b = await doc.save();
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
}

/** Import exactly as the app does. */
async function importAll(bytes: ArrayBuffer) {
  const dicts = await readAnnotDicts(bytes.slice(0));
  const doc = await pdfjs.getDocument({ data: new Uint8Array(bytes.slice(0)) }).promise;
  const page = await doc.getPage(1);
  const raw = (await page.getAnnotations({ intent: "display" })) as unknown as RawAnnot[];
  const enriched = raw.map((a) => {
    const d = a.id ? dicts.get(a.id) : undefined;
    return d ? enrichAnnot(a, d) : a;
  });
  await doc.loadingTask.destroy();
  return markupsFromAnnots(enriched, 0, { newId: () => "minted", geometry: null });
}

async function annotsOf(bytes: Uint8Array) {
  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  const page = await doc.getPage(1);
  const a = await page.getAnnotations({ intent: "display" });
  await doc.loadingTask.destroy();
  return a;
}

/** /NM values in the file, read from the dictionaries. */
async function namesOf(bytes: Uint8Array): Promise<string[]> {
  const dicts = await readAnnotDicts(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
  return [...dicts.values()].map((d) => d.nm).filter((n): n is string => !!n).sort();
}

test("an imported markup REPLACES its source annotation — no duplicate", async () => {
  const src = await reviewedPdf();
  const { markups } = await importAll(src);
  assert.equal(markups.length, 1, "only the Square is modellable");

  const out = await exportAnnotatedPdf(src.slice(0), markups);
  const after = await annotsOf(out);
  const squares = after.filter((a) => a.subtype === "Square");
  assert.equal(squares.length, 1, `expected ONE square, got ${squares.length} — the reviewed markup duplicated`);
});

test("annotations we can't model survive untouched (R5)", async () => {
  const src = await reviewedPdf();
  const { markups, skipped } = await importAll(src);
  assert.deepEqual(
    skipped.map((s) => s.subtype).sort(),
    ["FileAttachment", "Stamp"],
    "both are reported as unmodellable",
  );

  const out = await exportAnnotatedPdf(src.slice(0), markups);
  const after = await annotsOf(out);
  assert.ok(after.some((a) => a.subtype === "Stamp"), "the stamp is still in the file");
  assert.ok(after.some((a) => a.subtype === "FileAttachment"), "the attachment is still in the file");

  // And they keep their identity, so a later tool still recognises them.
  const names = await namesOf(out);
  assert.ok(names.includes("revu-stamp"), "stamp kept its /NM");
  assert.ok(names.includes("revu-file"), "attachment kept its /NM");
});

test("saving repeatedly does not grow the file's annotations", async () => {
  const src = await reviewedPdf();
  const { markups } = await importAll(src);

  let bytes = await exportAnnotatedPdf(src.slice(0), markups);
  const first = (await annotsOf(bytes)).length;
  // A second and third save-cycle: this is where an append-only writer compounds.
  for (let i = 0; i < 2; i++) {
    const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    bytes = await exportAnnotatedPdf(buf, markups);
  }
  const third = (await annotsOf(bytes)).length;
  assert.equal(third, first, `annotation count grew across saves: ${first} → ${third}`);
});

test("our own markups still replace cleanly on re-save", async () => {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  const blank = (await doc.save()).buffer as ArrayBuffer;
  const m = [{
    id: "ours-1", page: 0, layerId: null, type: "rectangle", x: 10, y: 10, width: 50, height: 40,
    strokeColor: "#ff3b30", strokeWidth: 2, strokeOpacity: 1, fillColor: null, fillOpacity: 0.2,
    lineStyle: "solid", author: "dev", createdAt: 0, subject: "S",
  }] as Markup[];

  let bytes = await exportAnnotatedPdf(blank.slice(0), m);
  for (let i = 0; i < 2; i++) {
    const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    bytes = await exportAnnotatedPdf(buf, m);
  }
  assert.equal((await annotsOf(bytes)).length, 1, "one markup, one annotation, however many saves");
});

/**
 * ⚠⚠ **The `"content"` half of rule R5 — the half that did NOT hold.**
 *
 * `markupOutput: "content"` is what **Flatten** uses (`flatten/flattenRun.ts`):
 * bake the markups into the page content stream so they stop being annotations.
 * But `addMarkupAnnotations` is the ONLY code that removes a source annotation
 * whose `/NM` matches a markup we are writing — and in content mode it is
 * skipped entirely (`exportPdf.ts`, `if (markupOutput !== "content")`).
 *
 * So flattening a sheet whose markups were **imported from its own
 * annotations** draws every one of them TWICE: once baked into the content,
 * once by the original annotation, which is still there. Measured on
 * `BB_test.pdf`, where the doubling is plainly visible — the title-block
 * diamond reads "A101 A101" and three "#" bubbles read "# #". The two copies sit
 * slightly apart because Revu's appearance stream and our re-draw place the
 * glyphs differently, which is the only reason it is visible at all.
 *
 * ⚠ Every gate passed on this: the flatten reports the right count, the file is
 * valid, and the markups really are baked. Only the sheet shows it.
 *
 * ⚠ The *keep* half still applies in content mode — a Stamp we cannot model is a
 * third party's data and must survive the bake untouched, exactly as on a save.
 */

test("⚠⚠ FLATTEN removes the annotation it just baked — or the sheet shows it twice", async () => {
  const src = await reviewedPdf();
  const { markups } = await importAll(src);
  assert.equal(markups.length, 1, "only the Square is modellable");
  assert.equal(markups[0].id, "revu-sq", "the markup carries the source annotation's /NM");

  // markupOutput = "content" — exactly what flattenDocument passes.
  const out = await exportAnnotatedPdf(src.slice(0), markups, { markupOutput: "content" });

  const names = await namesOf(out);
  assert.ok(
    !names.includes("revu-sq"),
    "the baked markup's SOURCE annotation is still in the file — it draws once from the " +
      "content stream and once from the annotation, which is the doubling seen on BB_test.pdf",
  );
  const after = await annotsOf(out);
  assert.equal(
    after.filter((a) => a.subtype === "Square").length,
    0,
    "a flattened markup must not remain an annotation",
  );
});

test("⚠ flatten still KEEPS what it cannot model (R5) — the bake is not a purge", async () => {
  const src = await reviewedPdf();
  const { markups } = await importAll(src);
  const out = await exportAnnotatedPdf(src.slice(0), markups, { markupOutput: "content" });
  const names = await namesOf(out);
  // A fix that removed every annotation would pass the test above and destroy a
  // third party's data — the exact trade R5 exists to get right.
  assert.ok(names.includes("revu-stamp"), "the stamp was destroyed by the flatten");
  assert.ok(names.includes("revu-file"), "the attachment was destroyed by the flatten");
});

/**
 * ⚠⚠ **The REBUILD path needs the same prune, and nothing reached it.**
 *
 * `exportAnnotatedPdf` has two shapes: draw in place when the page model is a
 * trivial identity, and `copyPages` into a fresh document when it is not
 * (reordered, rotated, inserted, blank). Every test above takes the in-place
 * path, so the flatten prune on the rebuild branch was a line no test executed —
 * and a fix only half of the exports take is worse than none, because the bug
 * then depends on whether the user happened to rotate a page first.
 *
 * A non-zero `rotate` is the cheapest way to make the model non-trivial.
 */
const rotatedModel: PageEntry[] = [
  { id: "p0", source: SELF_SOURCE, sourceIndex: 0, rotate: 90 },
];

test("⚠⚠ FLATTEN prunes on the REBUILD path too — not only when the model is trivial", async () => {
  const src = await reviewedPdf();
  const { markups } = await importAll(src);
  const out = await exportAnnotatedPdf(src.slice(0), markups, { pageModel: rotatedModel, markupOutput: "content" });
  const names = await namesOf(out);
  assert.ok(
    !names.includes("revu-sq"),
    "the rebuilt document kept the annotation it just baked — the duplicate is back " +
      "for anyone who rotated or reordered a page before flattening",
  );
});

test("⚠ the rebuild path KEEPS unmodellable annotations too (R5)", async () => {
  const src = await reviewedPdf();
  const { markups } = await importAll(src);
  const out = await exportAnnotatedPdf(src.slice(0), markups, { pageModel: rotatedModel, markupOutput: "content" });
  const names = await namesOf(out);
  assert.ok(names.includes("revu-stamp"), "the stamp was destroyed by the rebuild flatten");
  assert.ok(names.includes("revu-file"), "the attachment was destroyed by the rebuild flatten");
});

test("⚠ the rebuild-path tests are not vacuously in-place — the model really is non-trivial", async () => {
  // Suspect the probe: if `rotatedModel` were treated as trivial, the two tests
  // above would silently re-test the in-place path and report green while the
  // rebuild branch stayed unexecuted. Rotation is observable in the output.
  const src = await reviewedPdf();
  const out = await exportAnnotatedPdf(src.slice(0), [], { pageModel: rotatedModel, markupOutput: "content" });
  const doc = await PDFDocument.load(out);
  assert.equal(doc.getPages()[0].getRotation().angle, 90, "the export did not take the rebuild path");
});
