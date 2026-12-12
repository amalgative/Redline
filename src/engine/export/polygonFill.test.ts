import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { exportAnnotatedPdf } from "./exportPdf.ts";
import type { Markup } from "../scene/markup.ts";
import { opSet } from "../testing/pdfOps.ts";

/**
 * A filled polygon must export FILLED.
 *
 * ⚠⚠ It did not. The export drew a polygon as N separate `drawLine` calls,
 * which cannot fill by construction, while the canvas has always built a closed
 * path and called `ctx.fill()`. So a polygon filled on screen saved as a bare
 * outline — the screen and the file disagreeing, which is the family this
 * codebase keeps paying for.
 *
 * ⚠ The oracle is pdf.js's OPERATOR LIST, not a screenshot: "it looks filled" is
 * exactly the judgement that missed this for as long as it existed.
 *
 * ⚠ `area` is deliberately excluded — its FILL is a live view overlay (the case
 * in `drawMarkup` says so), and a test pins that so the two do not get "made
 * consistent" by accident.
 * ⚠ Its LABEL is no longer in that category: a FLATTEN bakes the measured value
 * (`measureBake.test.ts`), because flattening destroys the live markup and the
 * ink becomes the only record of the quantity. The fill did not follow it.
 */

const TRI = [{ x: 40, y: 40 }, { x: 160, y: 40 }, { x: 100, y: 140 }];
const base = {
  page: 0, layerId: null, strokeColor: "#e53935", strokeWidth: 2, strokeOpacity: 1,
  fillColor: "#1e88e5", fillOpacity: 0.5, lineStyle: "solid", author: "t", createdAt: 0,
};

const FILL_OPS = new Set([
  "fill", "eoFill", "fillStroke", "eoFillStroke", "closeFillStroke", "closeEOFillStroke",
]);

async function opsFor(m: Markup): Promise<Set<string>> {
  const src = await PDFDocument.create();
  src.addPage([300, 200]);
  const sb = await src.save();
  const ab = sb.buffer.slice(sb.byteOffset, sb.byteOffset + sb.byteLength) as ArrayBuffer;
  const out = await exportAnnotatedPdf(ab, [m], { markupOutput: "content" });
  const d = await pdfjs.getDocument({ data: out.slice() }).promise;
  const ol = await (await d.getPage(1)).getOperatorList();
  await d.loadingTask.destroy();
  /* ⚠ pdf.js 6 hides the paint operator inside `constructPath`; `opSet`
     reports both shapes so this test asks the same question on 4 and 6. */
  return opSet(pdfjs, ol);
}
const filled = (ops: Set<string>) => [...ops].some((o) => FILL_OPS.has(o));

test("⚠⚠ a filled polygon exports with a FILL operator", async () => {
  const ops = await opsFor({ ...base, id: "p", type: "polygon", points: TRI, subject: "p" } as never);
  assert.ok(filled(ops), `no fill op in the stream: ${[...ops].join(",")}`);
});

test("⚠ …and an UNFILLED polygon still emits none", async () => {
  // Or the fix would paint a fill nobody asked for, which is the opposite bug.
  const ops = await opsFor({ ...base, fillColor: null, id: "p", type: "polygon", points: TRI, subject: "p" } as never);
  assert.ok(!filled(ops), `unexpected fill: ${[...ops].join(",")}`);
  assert.ok(ops.has("stroke") || ops.has("closeStroke"), "the outline is still drawn");
});

test("⚠ the control: rectangle and ellipse were always filled", async () => {
  // Without these, "polygon fills" could pass on an export that fills
  // everything, and the comparison that found the bug would be gone.
  for (const m of [
    { ...base, id: "r", type: "rectangle", x: 40, y: 40, width: 120, height: 100, subject: "r" },
    { ...base, id: "e", type: "ellipse", cx: 100, cy: 90, rx: 60, ry: 50, angle: 0, subject: "e" },
  ]) {
    assert.ok(filled(await opsFor(m as never)), `${m.type} lost its fill`);
  }
});

test("⚠⚠ `area` BAKES its fill now — the decision was reversed 2026-09-04", async () => {
  /**
   * ⚠⚠⚠ **This test asserted the OPPOSITE until 2026-09-04, and the reversal is
   * deliberate.** The header above recorded the exception that undid it: the
   * measured LABEL had already left the "live overlay" category, because a
   * flatten destroys the markup and the ink becomes the only record — and it
   * noted *"the fill did not follow it."*
   *
   * ▶ It follows it now (the owner, 2026-09-04). `drawMarkup` is shared by the
   * flatten path and by `buildAppearance`, so before this an area opened in
   * Revu or Acrobat was a bare outline — a takeoff region distinguishable from
   * its neighbours only in our own window, and §"Hatch / fill patterns" could
   * never reach the shape it exists for.
   *
   * ⚠ The guard is not deleted, it is INVERTED. An area that stops filling is
   * still a regression, and this is what would catch it.
   */
  const ops = await opsFor({ ...base, id: "a", type: "area", points: TRI, subject: "a" } as never);
  assert.ok(filled(ops), "area must bake a fill");
  assert.ok(ops.has("stroke") || ops.has("closeStroke"), "but its boundary prints");
});
