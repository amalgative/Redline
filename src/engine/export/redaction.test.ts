import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { opNames, rawOpNames } from "../testing/pdfOps.ts";
import { exportAnnotatedPdf } from "./exportPdf.ts";
import type { Markup } from "../scene/markup.ts";

/**
 * A rotated redaction must cover the area it covers on screen.
 *
 * ⚠⚠ **It did not, and this one is not cosmetic.** The bake's `redaction` case
 * used raw `m.x, m.y` with no `P()` and no `spin`, while the canvas applies
 * rotation as an outer transform in `drawMarkup`. So a rotated redaction was
 * drawn over the right content on screen and over the WRONG content in the
 * saved file — and the case's own comment says the box is the entire mechanism
 * by which the content is covered ("on a saved file the content is COVERED, not
 * removed").
 *
 * ⚠ `setMarkupRotation` writes `rotation` onto any markup with no type gating,
 * so this is reachable, not theoretical.
 *
 * ⚠ Found by the canvas-vs-bake sweep the first time it was run over this type:
 * `redaction` was one of four types (`image`, `redaction`, `flag`, `symbol`)
 * that `tools/bake-audit` had never covered. Their absence was NAMED in that
 * README's "not covered" list rather than quietly dropped, which is the only
 * reason it was cheap to close.
 */


async function blank(): Promise<ArrayBuffer> {
  const d = await PDFDocument.create();
  d.addPage([400, 300]);
  const b = await d.save();
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
}

const RED = {
  id: "m", page: 0, layerId: null,
  strokeColor: "#000000", strokeWidth: 1, strokeOpacity: 1,
  fillColor: null as string | null, fillOpacity: 1, lineStyle: "solid",
  author: "t", createdAt: 0, subject: "t",
  type: "redaction", x: 60, y: 60, width: 140, height: 40,
};

/** Op names, and every op argument — the transform included. */
async function baked(extra: Record<string, unknown> = {}): Promise<{ names: string[]; args: string; textAt: string }> {
  const m = { ...RED, ...extra } as unknown as Markup;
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
  for (let i = 0; i < list.fnArray.length; i++) {
    args.push(JSON.stringify(list.argsArray[i], (_k, v) =>
      typeof v === "number" && !Number.isInteger(v) ? +v.toFixed(4) : v));
  }
  await doc.loadingTask.destroy();
  // ⚠ The TEXT's own placement, isolated. Comparing everything cannot tell
  // "the box rotated and the label followed" from "the box rotated and the
  // label stayed put" — the box moving is enough to make the whole string
  // differ. The same trap cost a mutant earlier in this session, on an area's
  // cutouts.
  /* ⚠⚠ `rawOpNames`, NOT `names`. `opNames` inserts the paint op that pdf.js 6
     folds into constructPath, so it is LONGER than fnArray and `names[i]` stops
     describing `args[i]` after the first painted path — this line compared the
     wrong operator's arguments while both vacuity guards above still passed. */
  const textAt = rawOpNames(pdfjs as never, list as never)
    .map((n, i) => (n === "setTextMatrix" ? args[i] : null))
    .filter((x): x is string => x !== null)
    .join("|");
  return { names, args: args.join("|"), textAt };
}

test("⚠ the probe is not vacuous — a redaction bakes an opaque box", async () => {
  const flat = await baked();
  assert.ok(flat.names.some((n) => n === "fill" || n === "fillStroke"),
    `the redaction painted nothing: ${flat.names.join(" ")}`);
});

test("⚠⚠ a ROTATED redaction does not bake axis-aligned — it would cover the wrong content", async () => {
  // ⚠ Compares the op ARGUMENTS, not the file bytes: the export embeds the
  // markup JSON, so `rotation` moves the bytes whether or not the drawing used
  // it. That is probe bug #1 in tools/bake-audit/README.md, and a mutant caught
  // it being repeated once already this session.
  const flat = await baked();
  const spun = await baked({ rotation: 0.5 });
  assert.deepEqual(spun.names, flat.names, "the operator SHAPE should be unchanged — only the placement moves");
  assert.notEqual(spun.args, flat.args, "the redaction baked in the same place rotated and not");
});

test("⚠ the OVERLAY TEXT rotates with its box, not away from it", async () => {
  // The label is drawn separately from the rectangle, so it can be left behind
  // by a fix that only rotates the box — which would put "REDACTED" somewhere
  // other than on the black bar.
  const flat = await baked({ overlayText: "REDACTED" });
  const spun = await baked({ overlayText: "REDACTED", rotation: 0.5 });
  assert.ok(flat.names.includes("showText") || flat.names.includes("showSpacedText"),
    "the overlay text did not draw — this test is vacuous");
  assert.ok(flat.textAt.length > 0, "no setTextMatrix captured — this assertion is vacuous");
  assert.notEqual(spun.textAt, flat.textAt, "the overlay text stayed put while its box rotated");
});

/* ── the warning border is FIXED, not the user's style ───────────────────── */

test("⚠⚠ the baked warning border ignores lineStyle, width and opacity — it is a WARNING", async () => {
  /**
   * ⚠⚠ THE BAKE HONOURED ALL THREE, and that is a safety defect rather than a
   * cosmetic one. The canvas has always drawn a hatched border here on purpose:
   * a redaction only COVERS content — applying one means purging the byte
   * stream (§179) and is not built — so it must never read as a finished,
   * secure redaction. The saved file followed the user's own style instead, so
   * setting the line solid and the opacity to 0 removed the warning from the
   * FILE while the screen still showed it.
   *
   * ⚠ Found by `tools/bake-audit`'s reverse direction (the BAKE reads a
   * property the canvas ignores), which had been invisible for months behind a
   * probe calling a signature that no longer existed.
   */
  const plain = await baked();
  // A user doing their best to make the warning disappear.
  const hidden = await baked({ lineStyle: "solid", strokeWidth: 0, strokeOpacity: 0 });
  assert.equal(hidden.args, plain.args, "the user's border style changed the baked warning");

  // …and it really is dashed, or the assertion above would pass on no border.
  assert.match(plain.args, /\[6,4\]|\[\s*6\s*,\s*4\s*\]/, "no [6,4] dash in the baked ops");
});

test("⚠ the redaction BOX still follows the user's fill — only the border is fixed", async () => {
  // The guard must not overreach: a redaction's fill colour is the user's, and
  // freezing that too would be a different defect wearing the same comment.
  const black = await baked();
  const blue = await baked({ fillColor: "#0000ff" });
  assert.notEqual(blue.args, black.args, "fillColor stopped reaching the baked box");
});
