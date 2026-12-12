import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { createCanvas } from "@napi-rs/canvas";
import { renderDiff, renderMarkup } from "../testing/canvasHarness.ts";
import { exportAnnotatedPdf } from "../export/exportPdf.ts";
import { HATCHABLE } from "../scene/hatch.ts";
import type { Markup } from "../scene/markup.ts";
import { MAX_MARKUP_HATCH_SEGMENTS, customHatchOf, customHatchSegments, type CustomHatchPattern } from "../palettes/hatchSets.ts";

/**
 * §796's application clause — *"After a new hatch pattern is created, it will appear in the
 * Hatch lists"* — the half that DRAWS: a markup carrying a custom pattern's snapshot
 * (the owner's decision, 2026-10-02: copied into each markup).
 *
 * ⚠⚠ The two renderers are asked the SAME question about the SAME columns. `hatchCanvas` and
 * `hatchBake` exist because the built-in hatch once rendered on one and not the other; here
 * a pattern of vertical lines every 20 pt must ink the same PAGE columns on screen and in the
 * saved PDF, and leave the columns between them blank — which also proves both are anchored
 * to the page origin, not to the shape.
 */

/** Vertical lines (90°) every 20 pt, through the page origin. */
const COLUMNS: CustomHatchPattern = { id: "cols", name: "Columns", families: [{ angle: 90, origin: [0, 0], delta: [0, 20], dash: [] }] };

const BASE = {
  page: 0, layerId: null, strokeColor: "#000000", strokeWidth: 1, strokeOpacity: 1,
  // ⚠ The fill is pale and OPAQUE in the PDF oracle (ink is < 160, the fill is 204), so an
  // unhatched interior reads as blank there — `hatchBake.test.ts`'s arrangement.
  fillColor: "#cccccc", fillOpacity: 1, lineStyle: "solid", author: "t", createdAt: 0, subject: "s",
};
const rect = (extra: Record<string, unknown> = {}): Markup =>
  ({ ...BASE, id: "r", type: "rectangle", x: 45, y: 40, width: 190, height: 120, noStroke: true, ...extra }) as never;
function sample(type: string, extra: Record<string, unknown>): Markup {
  const common = { ...BASE, id: `m-${type}`, type, ...extra };
  if (type === "rectangle") return { ...common, x: 40, y: 40, width: 200, height: 140 } as never;
  if (type === "ellipse") return { ...common, cx: 140, cy: 110, rx: 100, ry: 70 } as never;
  return { ...common, points: [{ x: 40, y: 40 }, { x: 240, y: 40 }, { x: 240, y: 180 }, { x: 40, y: 180 }] } as never;
}

/* ── the screen ─────────────────────────────────────────────────────────── */

test("⚠⚠ EVERY hatchable type draws its custom pattern ON THE CANVAS", () => {
  const blind: string[] = [];
  for (const type of HATCHABLE) {
    const changed = renderDiff(sample(type, { customHatch: COLUMNS }), sample(type, {})).inkCount();
    if (changed <= 0) blind.push(type);
  }
  assert.deepEqual(blind, [], "types the canvas does not draw a custom hatch on");
});

test("⚠⚠⚠ on screen, the lines fall on the PAGE's 20 pt columns — and not between them", () => {
  // Fill transparent here so only the hatch inks: the canvas oracle is coverage.
  const r = renderMarkup(rect({ customHatch: COLUMNS, fillOpacity: 0 }), { width: 300, height: 220, pageHeight: 220 });
  const on = [60, 80, 100, 120, 140, 160, 180, 200, 220];
  const off = on.map((x) => x + 10);
  assert.deepEqual(on.filter((x) => !r.inkNear(x, 100, 0)), [], "a column where a line belongs is blank");
  assert.deepEqual(off.filter((x) => r.inkNear(x, 100, 1)), [], "ink between the lines");
  assert.equal(r.inkNear(30, 100, 2), false, "⚠ clipped: no line outside the shape (x 45..235)");
  assert.equal(r.inkNear(250, 100, 2), false);
});

test("⚠ a HOLLOW markup is not hatched — the custom pattern rides on the fill, as the built-in does", () => {
  const changed = renderDiff(sample("rectangle", { fillColor: null, customHatch: COLUMNS }), sample("rectangle", { fillColor: null })).inkCount();
  assert.equal(changed, 0);
});

test("⚠⚠ a MALFORMED snapshot is ignored — the markup draws its built-in hatch, never a repaired guess", () => {
  const broken = { ...COLUMNS, families: [{ angle: 90, origin: [0, 0], delta: [0, 0], dash: [] }] }; // spacing 0
  assert.equal(customHatchOf({ customHatch: broken, fillColor: "#ccc" }), null);
  const withBuiltIn = renderDiff(sample("rectangle", { customHatch: broken, hatch: "diagonal" }), sample("rectangle", { hatch: "diagonal" })).inkCount();
  assert.equal(withBuiltIn, 0, "the broken custom pattern changed nothing: the built-in drew exactly as without it");
  const wins = renderDiff(sample("rectangle", { customHatch: COLUMNS, hatch: "diagonal" }), sample("rectangle", { hatch: "diagonal" })).inkCount();
  assert.ok(wins > 0, "and a VALID custom pattern does win over the built-in name");
});

/* ── the PDF ─────────────────────────────────────────────────────────────── */

async function bake(m: Markup, markupOutput: "content" | "annotations" = "content"): Promise<Uint8Array> {
  const src = await PDFDocument.create();
  src.addPage([300, 220]);
  const sb = await src.save();
  return exportAnnotatedPdf(sb.buffer.slice(sb.byteOffset, sb.byteOffset + sb.byteLength) as ArrayBuffer, [m], { markupOutput });
}
/** pdf.js renders page 1 at scale 2; the darkness of the pixel under page point (x, y). */
async function pixels(bytes: Uint8Array): Promise<(x: number, y: number) => number> {
  const d = await pdfjs.getDocument({ data: bytes.slice(), verbosity: 0 }).promise;
  const page = await d.getPage(1);
  const vp = page.getViewport({ scale: 2 });
  const cv = createCanvas(vp.width, vp.height);
  const c2d = cv.getContext("2d");
  c2d.fillStyle = "white";
  c2d.fillRect(0, 0, vp.width, vp.height);
  await page.render({ canvas: c2d.canvas as never, canvasContext: c2d as never, viewport: vp }).promise;
  const img = c2d.getImageData(0, 0, cv.width, cv.height).data;
  await d.loadingTask.destroy();
  return (x, y) => {
    let darkest = 255;
    // ±1 device px around the point: a 0.6 pt line is ~1.2 device px wide.
    for (let dx = -1; dx <= 1; dx++) {
      const px = Math.round(x * 2) + dx;
      const py = Math.round((220 - y) * 2);
      darkest = Math.min(darkest, img[(py * cv.width + px) * 4]);
    }
    return darkest;
  };
}

test("⚠⚠⚠ in the SAVED PDF, the same 20 pt columns are inked — the export and the screen agree line for line", async () => {
  const dark = await pixels(await bake(rect({ customHatch: COLUMNS })));
  const on = [60, 80, 100, 120, 140, 160, 180, 200, 220];
  const off = on.map((x) => x + 10);
  assert.deepEqual(on.filter((x) => dark(x, 100) >= 160), [], "a column where a line belongs is not inked in the PDF");
  assert.deepEqual(off.filter((x) => dark(x, 100) < 160), [], "ink between the lines in the PDF");
  assert.ok(dark(30, 100) >= 200, "⚠ clipped to the shape in the PDF too");
});

test("⚠⚠ the DEFAULT save (markups as annotations): the appearance other PDF programs draw carries the same columns", async () => {
  /* pdf.js renders an annotation from its /AP — what Acrobat or Revu shows, not what this app
     re-imports. Measured before this test existed: the appearance is drawn by the same
     painter as the bake, so the custom hatch is in it; this keeps that true. */
  const dark = await pixels(await bake(rect({ customHatch: COLUMNS }), "annotations"));
  const on = [60, 80, 100, 120, 140, 160, 180, 200, 220];
  assert.deepEqual(on.filter((x) => dark(x, 100) >= 160), [], "a column where a line belongs is not inked in the appearance");
  assert.deepEqual(on.map((x) => x + 10).filter((x) => dark(x, 100) < 160), [], "ink between the lines in the appearance");
});

test("⚠⚠ THE CONTROL — the same rectangle with no custom hatch has no ink inside it in the PDF", async () => {
  const dark = await pixels(await bake(rect()));
  assert.deepEqual([60, 80, 100, 120].filter((x) => dark(x, 100) < 160), []);
});

test("⚠⚠ ALL OR NOTHING: a pattern too dense to finish draws NOTHING — on screen and in the PDF alike", async () => {
  const dense: CustomHatchPattern = { id: "d", name: "Dense", families: [{ angle: 0, origin: [0, 0], delta: [0, 0.001], dash: [] }] };
  assert.equal(customHatchSegments(dense, { x0: 0, y0: 0, x1: 200, y1: 120 }), null, `more than ${MAX_MARKUP_HATCH_SEGMENTS} segments is refused whole`);
  assert.equal(renderDiff(sample("rectangle", { customHatch: dense }), sample("rectangle", {})).inkCount(), 0, "screen: the fill alone, not a part-hatched shape");
  const dark = await pixels(await bake(rect({ customHatch: dense })));
  assert.deepEqual([60, 100, 140, 180].filter((x) => dark(x, 100) < 160), [], "PDF: the fill alone");
});

test("⚠ hatchScale scales the custom pattern as it scales a built-in cell", () => {
  const at2 = customHatchSegments(COLUMNS, { x0: 0, y0: 0, x1: 200, y1: 10 }, 2)!;
  const xs = at2.map(([x1]) => Math.round(x1)).sort((a, b) => a - b);
  assert.deepEqual(xs, [0, 40, 80, 120, 160, 200], "every 40 pt at scale 2");
});

test("⚠⚠ CLIPPED to the SHAPE, not its box — an ellipse leaves its bounding box's corners blank, on screen and in the PDF", async () => {
  /* ⛔ Added after a mutant that dropped the clip SURVIVED: on a rectangle the clip changes
     nothing, because the lines are only ever generated inside its bounding box. (60, 50) is
     inside this ellipse's box and outside the ellipse, ON a 20 pt column. */
  const ellipse = { ...BASE, id: "e", type: "ellipse", cx: 140, cy: 110, rx: 100, ry: 70, noStroke: true } as never as Markup;
  const hatched = { ...(ellipse as object), customHatch: COLUMNS } as never as Markup;
  const screen = renderMarkup({ ...(hatched as object), fillOpacity: 0 } as never, { width: 300, height: 220, pageHeight: 220 });
  assert.equal(screen.inkNear(60, 110, 0), true, "the control: the column IS drawn where it is inside the ellipse");
  assert.equal(screen.inkNear(60, 50, 1), false, "screen: no line in the box's corner, outside the ellipse");
  const dark = await pixels(await bake(hatched));
  assert.ok(dark(60, 110) < 160, "the control, in the PDF");
  assert.ok(dark(60, 50) >= 200, "PDF: no line in the box's corner, outside the ellipse");
});

test("⚠⚠ a snapshot arriving from a FILE is re-validated — a doctored one is dropped and the markup kept", async () => {
  /* ⛔ Added after a mutant that skipped `normalizePattern` on import SURVIVED: every
     snapshot the tests carried was valid, so trusting the JSON looked identical. */
  const { PDFArray, PDFDict, PDFName } = await import("pdf-lib");
  const { pdfText } = await import("../pdfText.ts");
  const { enrichAnnot, readAnnotDicts } = await import("../import/annotDicts.ts");
  const { markupsFromAnnots } = await import("../import/pdfAnnotImport.ts");
  const src = await PDFDocument.create();
  src.addPage([300, 220]);
  const sb = await src.save();
  const ab = sb.buffer.slice(sb.byteOffset, sb.byteOffset + sb.byteLength) as ArrayBuffer;
  const out = await exportAnnotatedPdf(ab, [rect({ customHatch: COLUMNS })], { markupOutput: "annotations" });

  const reimport = async (bytes: Uint8Array) => {
    const d = await pdfjs.getDocument({ data: bytes.slice(), verbosity: 0 }).promise;
    const dicts = await readAnnotDicts(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer).catch(() => new Map());
    const page = await d.getPage(1);
    const raw = await page.getAnnotations({ intent: "display" });
    const view = page.view as number[];
    const annots = raw.map((a: Record<string, unknown>) => enrichAnnot(a, a.id ? dicts.get(a.id as string) : undefined));
    let n = 0;
    const { markups } = markupsFromAnnots(annots as never, 0, {
      geometry: { box: { x0: view[0], y0: view[1], x1: view[2], y1: view[3] }, rotate: 0 },
      newId: () => `m${n++}`,
      layerId: null,
    });
    await d.loadingTask.destroy();
    return markups as unknown as { customHatch?: CustomHatchPattern }[];
  };
  const good = await reimport(out);
  assert.equal(good.length, 1);
  assert.deepEqual(good[0].customHatch, COLUMNS, "the control: a valid snapshot comes back whole");

  for (const doctored of [
    JSON.stringify({ ...COLUMNS, families: [{ angle: 90, origin: [0, 0], delta: [0, 0], dash: [] }] }), // spacing 0
    JSON.stringify({ ...COLUMNS, families: "not an array" }),
    "{ not json",
  ]) {
    const doc = await PDFDocument.load(out, { updateMetadata: false });
    const annot = doc.context.lookup(doc.context.lookup(doc.getPages()[0].node.get(PDFName.of("Annots")), PDFArray).get(0), PDFDict);
    assert.ok(annot.has(PDFName.of("AmedCustomHatch")), "the control: the key IS in the file to doctor");
    annot.set(PDFName.of("AmedCustomHatch"), pdfText(doctored));
    const back = await reimport(await doc.save());
    assert.equal(back.length, 1, `the markup survives a doctored snapshot: ${doctored.slice(0, 40)}`);
    assert.equal(back[0].customHatch, undefined, `…and the snapshot does not: ${doctored.slice(0, 40)}`);
  }
});
