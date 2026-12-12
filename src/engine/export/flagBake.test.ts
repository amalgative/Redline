import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { opNames } from "../testing/pdfOps.ts";
import { exportAnnotatedPdf } from "./exportPdf.ts";
import type { Markup } from "../scene/markup.ts";

/**
 * A rotated flag must bake rotated — the last case that dropped `P()`.
 *
 * ⚠ Six cases had already been fixed when this one was found; it was left until
 * last on purpose, because its `drawSvgPath` call is the region of an
 * uncommitted WIP change and a same-hunk edit risks a capture/re-apply
 * conflict. Doing it last kept that risk to one merge.
 *
 * ⚠ Compares the op ARGUMENTS, not path coordinates: pdf-lib rotates
 * `drawSvgPath` with a `cm`, so the path data is byte-identical either way and
 * the whole difference lives in the transform. Comparing coordinates out of
 * `constructPath` alone fails against a working fix — measured on the note
 * case, which is the same shape.
 */

const OP: Record<number, string> = Object.fromEntries(
  Object.entries(pdfjs.OPS).map(([k, v]) => [v as number, k]),
);

const FLAG = {
  id: "m", page: 0, layerId: null,
  strokeColor: "#c00000", strokeWidth: 2, strokeOpacity: 1,
  fillColor: "#ffdd00" as string | null, fillOpacity: 1, lineStyle: "solid",
  author: "t", createdAt: 0, subject: "Flag",
  type: "flag", x: 60, y: 60, width: 90, height: 30,
};

async function blank(): Promise<ArrayBuffer> {
  const d = await PDFDocument.create();
  d.addPage([400, 300]);
  const b = await d.save();
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
}

async function baked(extra: Record<string, unknown> = {}): Promise<{ names: string[]; args: string; textAt: string }> {
  const m = { ...FLAG, ...extra } as unknown as Markup;
  const out = await exportAnnotatedPdf(await blank(), [m], { markupOutput: "content" });
  const doc = await pdfjs.getDocument({ data: out.slice() }).promise;
  const page = await doc.getPage(1);
  const list = await page.getOperatorList();
  /* ⚠⚠ pdf.js 6 folds the PAINT OPERATOR into `constructPath`'s first argument
     instead of emitting `stroke`/`fill` as their own entries in `fnArray`.
     Reading names straight off `fnArray` therefore counts ZERO strokes and
     zero fills for a shape that draws perfectly — it reads as the feature
     being broken. `opNames` unfolds it, and behaves the same on 4.x. */
  const names: string[] = opNames(pdfjs as never, list as never);
  const args: string[] = [];
  const text: string[] = [];
  for (let i = 0; i < list.fnArray.length; i++) {
    const n = OP[list.fnArray[i]] ?? String(list.fnArray[i]);
    const a = JSON.stringify(list.argsArray[i], (_k, v) =>
      typeof v === "number" && !Number.isInteger(v) ? +v.toFixed(4) : v);
    args.push(a);
    // ⚠ The label's own placement, isolated. Comparing everything cannot tell
    // "the tab rotated and the label followed" from "the tab rotated and the
    // label stayed" — the tab moving is enough to make the whole string differ.
    if (n === "setTextMatrix") text.push(a);
  }
  await doc.loadingTask.destroy();
  return { names, args: args.join("|"), textAt: text.join("|") };
}

test("⚠ the probe is not vacuous — a flag bakes a filled tab", async () => {
  const flat = await baked();
  assert.ok(flat.names.some((n) => n === "fill" || n === "fillStroke"),
    `the flag painted nothing: ${flat.names.join(" ")}`);
});

test("⚠⚠ a rotated flag does not bake axis-aligned — the LAST case that dropped P()", async () => {
  const flat = await baked();
  const spun = await baked({ rotation: 0.5 });
  assert.ok(flat.names.includes("transform"), "no transform captured — this test is vacuous");
  assert.deepEqual(spun.names, flat.names, "the operator SHAPE should be unchanged — only the placement moves");
  assert.notEqual(spun.args, flat.args, "the flag baked in the same place rotated and not");
});

test("⚠ the LABEL rotates with its tab, not away from it", async () => {
  const flat = await baked({ label: "A7" });
  const spun = await baked({ label: "A7", rotation: 0.5 });
  assert.ok(flat.names.includes("showText") || flat.names.includes("showSpacedText"),
    "the label did not draw — this test is vacuous");
  assert.ok(flat.textAt.length > 0, "no setTextMatrix captured — this assertion is vacuous");
  assert.notEqual(spun.textAt, flat.textAt, "the label stayed put while its tab rotated");
});
