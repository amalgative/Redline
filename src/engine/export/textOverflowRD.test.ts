import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, PDFName, PDFDict, PDFArray, PDFNumber } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { exportAnnotatedPdf } from "./exportPdf.ts";
import { markupsFromAnnots } from "../import/pdfAnnotImport.ts";
import { enrichAnnot, readAnnotDicts } from "../import/annotDicts.ts";
import type { Markup } from "../scene/markup.ts";

/**
 * **TEXT THAT OVERFLOWS ITS BOX MUST NOT BE CLIPPED OUT OF THE FILE** —
 * `HANDOFF.md` item 5, decided 2026-07-31: the box GROWS in the file, and the
 * inflation is recorded in `/RD`.
 *
 * ⚠⚠ The defect, measured before the fix: a 80×24 pt text markup holding five
 * wrapped lines exported with `/BBox [0 0 81 25]` around a 60 pt tall block, so
 * a viewer honouring the appearance drew **two lines of five**. The canvas has
 * always overflowed downward (`layoutTextBlock`'s `max(TEXT_PAD, …)` floor), so
 * this is the file catching up with the screen.
 *
 * ⚠⚠ **`/RD` is not decoration here — without it the box CREEPS.** Our own
 * importer recovers a text markup's box as `/Rect` inset by `/RD`, so an
 * inflated `/Rect` carrying no `/RD` re-imports as a bigger box, which then
 * holds the text, which the next save inflates again from the new baseline. The
 * idempotence test below is the one that would catch that, and it is the reason
 * this is a two-part fix rather than a one-line BBox change.
 *
 * ⚠ The `/RD` component order is `[left, bottom, right, top]` — insets from
 * `/Rect`'s x0/y0/x1/y1. ISO's prose names them "left, top, right, bottom",
 * which reads as the opposite; Revu's own bytes in `BB_test.pdf` settle it and
 * `pdfAnnots.ts` records the measurement.
 */

const BOX = { x: 100, y: 100, width: 80, height: 24 };
const LONG = "The quick brown fox jumps over the lazy dog and keeps on running";

function mk(extra: Record<string, unknown> = {}): Markup {
  return {
    id: "t", page: 0, layerId: null, type: "text", ...BOX,
    content: LONG, fontFamily: "Helvetica", fontSize: 10, textColor: "#000000",
    bold: false, italic: false, underline: false, align: "left", lineHeight: 1.2,
    strokeColor: "#000000", strokeWidth: 1, strokeOpacity: 1,
    fillColor: null, fillOpacity: 1, lineStyle: "solid",
    author: "t", createdAt: 0, subject: "t", ...extra,
  } as unknown as Markup;
}

async function blank(w = 400, h = 300): Promise<ArrayBuffer> {
  const d = await PDFDocument.create();
  d.addPage([w, h]);
  const b = await d.save();
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
}

interface Annot {
  rect: number[];
  rd: number[] | null;
  bbox: number[];
}

/** The first annotation's /Rect, /RD and appearance /BBox. */
async function annotOf(m: Markup, src?: ArrayBuffer): Promise<Annot> {
  const out = await exportAnnotatedPdf(src ?? (await blank()), [m], { markupOutput: "annotations" });
  return readAnnot(out);
}

function readAnnot(bytes: Uint8Array): Promise<Annot> {
  return PDFDocument.load(bytes).then((doc) => {
    const arr = doc.getPages()[0].node.lookup(PDFName.of("Annots"), PDFArray);
    const a = arr.lookup(0, PDFDict);
    const nums = (k: string): number[] | null => {
      const v = a.get(PDFName.of(k)) as PDFArray | undefined;
      return v ? v.asArray().map((n) => (n as PDFNumber).asNumber()) : null;
    };
    const form = doc.context.lookup(
      a.lookup(PDFName.of("AP"), PDFDict)!.get(PDFName.of("N")),
    ) as unknown as { dict: PDFDict };
    return {
      rect: nums("Rect")!,
      rd: nums("RD"),
      bbox: (form.dict.get(PDFName.of("BBox")) as PDFArray).asArray().map((n) => (n as PDFNumber).asNumber()),
    };
  });
}

test("⚠⚠ an overflowing text box GROWS — the appearance is no longer clipped", async () => {
  const over = await annotOf(mk());
  const fitted = await annotOf(mk({ content: "AB" }));
  const height = (r: number[]) => r[3] - r[1];
  // The whole finding in one comparison: same box, same font, more text.
  assert.ok(height(over.bbox) > height(fitted.bbox) * 2,
    `BBox did not grow: ${over.bbox} vs ${fitted.bbox}`);
  // It grew DOWNWARD, because that is the direction the canvas overflows in.
  assert.ok(over.rect[1] < fitted.rect[1], "the box grew upward, not downward");
  assert.equal(over.rect[3], fitted.rect[3], "the TOP edge must not move — the text hangs from it");
});

test("⚠⚠ /RD recovers the AUTHORED box exactly", async () => {
  const a = await annotOf(mk());
  assert.ok(a.rd, "an inflated /Rect must carry /RD, or the box it names is lost");
  const [l, b, r, t] = a.rd!;
  const box = [a.rect[0] + l, a.rect[1] + b, a.rect[2] - r, a.rect[3] - t];
  for (const [i, want] of [BOX.x, BOX.y, BOX.x + BOX.width, BOX.y + BOX.height].entries()) {
    assert.ok(Math.abs(box[i] - want) < 0.01, `component ${i}: ${box[i]} != ${want} (${box})`);
  }
});

test("⚠⚠ the box does NOT creep: export → import → export is stable", async () => {
  /**
   * The failure this guards is slow and looks like nothing: without `/RD` the
   * re-imported markup is 39 pt taller, its text then fits, and every
   * save-and-reopen cycle grows the annotation again. Nothing errors, and the
   * drift is only visible after several rounds.
   */
  const first = await exportAnnotatedPdf(await blank(), [mk()], { markupOutput: "annotations" });
  const ab = first.buffer.slice(first.byteOffset, first.byteOffset + first.byteLength) as ArrayBuffer;
  const doc = await pdfjs.getDocument({ data: first.slice() }).promise;
  const page = await doc.getPage(1);
  const raw = await page.getAnnotations({ intent: "display" });
  const view = page.view as number[];
  await doc.loadingTask.destroy();
  const dicts = await readAnnotDicts(ab).catch(() => new Map());
  const annots = raw.map((x: Record<string, unknown>) => {
    const d = x.id ? dicts.get(x.id as string) : undefined;
    return enrichAnnot(x, d);
  });
  const { markups } = markupsFromAnnots(annots as never, 0, {
    geometry: { box: { x0: view[0], y0: view[1], x1: view[2], y1: view[3] }, rotate: 0 },
    newId: () => "re",
    layerId: null,
  });
  const back = markups[0] as unknown as { x: number; y: number; width: number; height: number };
  assert.ok(Math.abs(back.height - BOX.height) < 0.01,
    `the re-imported box is ${back.height} pt, authored ${BOX.height} — it CREPT`);
  assert.ok(Math.abs(back.y - BOX.y) < 0.01, `origin moved to ${back.y}`);

  // …and the second export lands on the same /Rect as the first.
  const second = await readAnnot(
    await exportAnnotatedPdf(await blank(), [markups[0]], { markupOutput: "annotations" }),
  );
  const one = await readAnnot(first);
  for (const [i, v] of one.rect.entries()) {
    assert.ok(Math.abs(second.rect[i] - v) < 0.01, `/Rect drifted on the second pass: ${second.rect} vs ${one.rect}`);
  }
});

test("⚠⚠ text that FITS still records the PAD in /RD — the box grew 1 pt per save without it", async () => {
  /**
   * ⚠⚠ **This test used to assert `rd === null`, and that assertion was the
   * bug.** `/Rect` is inflated by `padFor(m)` on every markup, and `padFor` has
   * a FLOOR of 0.5 — so a FreeText with `/BS /W 0`, which is what Revu writes
   * for a plain text box (21 of the 23 in `BB_test.pdf`), left here with a
   * `/Rect` 0.5 pt bigger on each side and nothing recording it. The importer
   * insets by half the border width, which is 0, so the box came back **1 pt
   * wider, 1 pt taller, 0.5 pt left and down — every single save, without
   * bound.** Five cycles of the real fixture took a 36 pt box to 40.
   *
   * ⚠ The file's own header already explained exactly this ("without this the
   * box grows a little more on every save") and the writer still gated it on
   * `!fits(esc)`. The control below is what the control was always for: `/Rect`
   * is unchanged — only the honesty about it is new.
   */
  const a = await annotOf(mk({ content: "AB" }));
  assert.deepEqual(a.rd?.map((n) => +n.toFixed(2)), [0.5, 0.5, 0.5, 0.5], "the pad must be recorded, not implied");
  // Bounds ± the half-stroke pad, exactly as before — the /Rect did NOT change.
  assert.deepEqual(a.rect.map((n) => +n.toFixed(2)), [99.5, 99.5, 180.5, 124.5]);
  assert.deepEqual(a.bbox.map((n) => +n.toFixed(2)), [0, 0, 81, 25]);
  // …and the authored box is now recoverable from the pair, which is the point.
  assert.equal(+(a.rect[0] + a.rd![0]).toFixed(2), 100, "the authored left edge is not recoverable");
  assert.equal(+(a.rect[2] - a.rd![2]).toFixed(2), 180, "the authored right edge is not recoverable");
});

test("⚠ a single over-wide WORD grows the box sideways too", async () => {
  // `wrapText` never breaks inside a word, so it emits one over-wide line
  // rather than hyphenating — a real second axis, not a theoretical one.
  const a = await annotOf(mk({ content: "Supercalifragilisticexpialidocious", fontSize: 14 }));
  assert.ok(a.rect[2] > BOX.x + BOX.width + 1, `the right edge did not move: ${a.rect}`);
  assert.ok(a.rd && a.rd[2] > 1, `/RD must record the horizontal inflation: ${a.rd}`);
  // …and it is still recoverable to the authored width.
  assert.ok(Math.abs((a.rect[2] - a.rd![2]) - (BOX.x + BOX.width)) < 0.01, "the right edge is not recoverable");
});

test("⚠ a CALLOUT keeps naming its text box, inflated or not", async () => {
  // A callout's /Rect already encloses its leader, and its /RD is derived from
  // that rect — so the inflation flows through the existing branch. This pins
  // that it still names a box strictly inside /Rect rather than being replaced.
  const callout = {
    ...mk(), id: "c", type: "callout", content: LONG,
    leaders: [[{ x: 40, y: 220 }]], leaderColor: null,
  } as unknown as Markup;
  const a = await annotOf(callout);
  assert.ok(a.rd, "a callout always carries /RD");
  const [l, b, r, t] = a.rd!;
  assert.ok(l >= 0 && b >= 0 && r >= 0 && t >= 0, `insets must be non-negative: ${a.rd}`);
  const box = [a.rect[0] + l, a.rect[1] + b, a.rect[2] - r, a.rect[3] - t];
  assert.ok(Math.abs(box[0] - BOX.x) < 0.01 && Math.abs(box[2] - (BOX.x + BOX.width)) < 0.01,
    `the callout's text box is not recoverable: ${box}`);
});
