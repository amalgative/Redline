import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, PDFName, PDFArray, PDFRef, type PDFDict } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { exportAnnotatedPdf } from "../export/exportPdf.ts";
import { enrichAnnot, readAnnotDicts } from "./annotDicts.ts";
import { markupsFromAnnots } from "./pdfAnnotImport.ts";
import { claimRewrittenAnnots } from "./reimportGuard.ts";
import { newId, type Markup, type MarkupType } from "../scene/markup.ts";

/**
 * The composed claim: export real markups, have a third-party editor strip
 * `/NM` the way macOS Preview does, re-import, and assert nothing duplicates.
 *
 * ⚠ **Why the third party is simulated rather than driven.** The actual
 * Preview-rewritten file lives at the WORKSPACE ROOT
 * (`amalgative-all-tools-annotations.pdf`), outside the repo, and it is the
 * owner's working artifact — it was rewritten once already and a gate that reads
 * it would measure whatever state it happens to be in. What Preview does was
 * measured on it directly (drops `/NM` and `/CA` from the 9 annotation types it
 * can edit, leaving 7 of 20), and *that behaviour* is what is reproduced here,
 * deterministically and in-repo.
 * ⚠ The consequence, stated: this proves the guard handles `/NM` loss. It does
 * NOT prove Preview loses nothing else that matters. The manual check against
 * the real file is recorded in `HANDOFF.md`.
 */

const ALL_TYPES: MarkupType[] = [
  "arc", "area", "arrow", "callout", "count", "ellipse", "flag", "highlight",
  "image", "legend", "length", "lengthdim", "line", "note", "pen", "polygon",
  "polylength", "polyline", "rectangle", "redaction", "symbol", "text",
];

function stub(type: MarkupType): Markup {
  return {
    id: `id-${type}`, page: 0, layerId: null, type,
    x: 40, y: 40, width: 120, height: 60,
    x1: 40, y1: 40, x2: 160, y2: 100, mx: 100, my: 70,
    cx: 100, cy: 70, rx: 50, ry: 25, angle: 0,
    points: [{ x: 40, y: 40 }, { x: 160, y: 40 }, { x: 100, y: 140 }],
    content: "hello", leaders: [], fontSize: 10, lineHeight: 1.2,
    textColor: "#000000", symbolId: "north-arrow",
    strokeColor: "#e53935", strokeWidth: 2, strokeOpacity: 1,
    fillColor: null, fillOpacity: 1, lineStyle: "solid",
    author: "test", createdAt: 0, subject: type,
  } as unknown as Markup;
}

async function exported(ms: Markup[]): Promise<ArrayBuffer> {
  const src = await PDFDocument.create();
  src.addPage([600, 400]);
  const sb = await src.save();
  const blank = sb.buffer.slice(sb.byteOffset, sb.byteOffset + sb.byteLength) as ArrayBuffer;
  const out = await exportAnnotatedPdf(blank, ms, { markupOutput: "annotations" });
  return out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer;
}

/** What Preview does: rewrite annotations and drop `/NM`. `keep` survives. */
async function stripNM(ab: ArrayBuffer, keep: (subj: string) => boolean): Promise<ArrayBuffer> {
  const doc = await PDFDocument.load(ab);
  const page = doc.getPage(0);
  const raw = page.node.get(PDFName.of("Annots"));
  const arr = (raw instanceof PDFRef ? doc.context.lookup(raw) : raw) as PDFArray;
  for (let i = 0; i < arr.size(); i++) {
    const r = arr.get(i);
    const d = (r instanceof PDFRef ? doc.context.lookup(r) : r) as PDFDict;
    const subj = d.get(PDFName.of("Subj"))?.toString().replace(/^\((.*)\)$/s, "$1") ?? "";
    if (!keep(subj)) d.delete(PDFName.of("NM"));
  }
  const out = await doc.save();
  return out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer;
}

/** The production chain, as `App.tsx#importPdfAnnotations` composes it. */
async function reopen(ab: ArrayBuffer, payload: Markup[]) {
  const dicts = await readAnnotDicts(ab);
  const namesInFile = new Set<string>(
    [...dicts.values()].map((d) => d.nm).filter((n): n is string => !!n),
  );
  const doc = await pdfjs.getDocument({ data: new Uint8Array(ab).slice() }).promise;
  const rawAnnots = await (await doc.getPage(1)).getAnnotations();
  await doc.loadingTask.destroy();
  const enriched = (rawAnnots as any[]).map((a) => {
    const d = a.id ? dicts.get(a.id) : undefined;
    return d ? enrichAnnot(a, d) : a;
  });
  const res = markupsFromAnnots(enriched as never, 0, {
    geometry: null, newId, layerId: null, fallbackAuthor: "Imported",
  });
  const known = new Set(payload.map((m) => m.id));
  const rewritten = claimRewrittenAnnots(res.markups, payload, namesInFile);
  const inserted = res.markups.filter((m) => !known.has(m.id) && !rewritten.skip.has(m.id));
  return { imported: res.markups.length, inserted, reclaimed: rewritten.claimed.length, namesInFile };
}

test("⚠⚠ a third party stripping /NM no longer duplicates our markups", async () => {
  const ms = ALL_TYPES.map(stub);
  const mangled = await stripNM(await exported(ms), () => false);
  const r = await reopen(mangled, ms);
  assert.equal(r.namesInFile.size, 0, "the fixture did not actually lose its /NM");
  assert.ok(r.imported > 0, "nothing imported — the chain is broken, not passing");
  assert.deepEqual(
    r.inserted.map((m) => `${m.type}/${m.subject}`), [],
    "these would be inserted as duplicates",
  );
  assert.equal(r.reclaimed, r.imported, "every orphan should have been reclaimed");
});

test("⚠⚠ …and WITHOUT the guard the same file duplicates — or the test above proves nothing", async () => {
  // The vacuity check. If `markupsFromAnnots` happened to import nothing from
  // this fixture, the assertion above would pass on an empty list.
  const ms = ALL_TYPES.map(stub);
  const mangled = await stripNM(await exported(ms), () => false);
  const dicts = await readAnnotDicts(mangled);
  const doc = await pdfjs.getDocument({ data: new Uint8Array(mangled).slice() }).promise;
  const rawAnnots = await (await doc.getPage(1)).getAnnotations();
  await doc.loadingTask.destroy();
  const enriched = (rawAnnots as any[]).map((a) => {
    const d = a.id ? dicts.get(a.id) : undefined;
    return d ? enrichAnnot(a, d) : a;
  });
  const res = markupsFromAnnots(enriched as never, 0, {
    geometry: null, newId, layerId: null, fallbackAuthor: "Imported",
  });
  const known = new Set(ms.map((m) => m.id));
  const withoutGuard = res.markups.filter((m) => !known.has(m.id));
  assert.ok(
    withoutGuard.length >= 10,
    `only ${withoutGuard.length} duplicates without the guard — too few to be a real regression test`,
  );
});

test("⚠⚠ a reviewer's annotation with its OWN /NM still imports", async () => {
  // The failure mode that matters more than the duplicate: swallowing somebody
  // else's markup. Half the annotations keep a /NM that is NOT in our payload —
  // that is what a Revu reviewer's additions look like — and every one must land.
  const ours = ALL_TYPES.map(stub);
  const theirs = ALL_TYPES.map((t) => ({ ...stub(t), id: `reviewer-${t}` }) as Markup);
  // A file holding both, where OUR payload knows only `ours`.
  const ab = await exported([...ours, ...theirs]);
  const r = await reopen(ab, ours);
  const insertedIds = r.inserted.map((m) => m.id);
  assert.ok(insertedIds.length > 0, "nothing imported at all");
  for (const id of insertedIds) {
    assert.match(id, /^reviewer-/, `imported something that was not the reviewer's: ${id}`);
  }
  assert.equal(r.reclaimed, 0, "nothing should be reclaimed when every /NM is intact");
});
