import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { opNames, pathCoords } from "../testing/pdfOps.ts";
import { exportAnnotatedPdf } from "./exportPdf.ts";
import type { Markup } from "../scene/markup.ts";

/**
 * A baked arrow must carry the terminator, the dash and the rotation the CANVAS
 * draws.
 *
 * ⚠⚠ It carried none of the three. `arrowHead` had **zero occurrences** in
 * `exportPdf.ts`; the shaft was drawn with bare `drawLine`s that passed no
 * `lineDash` while `polyline`/`pen` two cases down passed it; and `P()` — the
 * rotation the rest of the file applies — was never called. The terminator it
 * did draw was the OPEN V, so even the DEFAULT (`"arrow"`, a filled head) was
 * wrong on every arrow ever exported.
 *
 * ⚠ Found by the canvas-vs-bake sweep (`tools/bake-audit`), which reported
 * `arrowHead`, `lineStyle` and `rotation` as canvas-only for `arrow`. Re-running
 * that sweep after the fix drops the whole `arrow` row.
 *
 * ⚠ The oracle is **pdf.js's operator list**, not the pdf-lib writer that
 * produced the file — the same choice `textBake.test.ts` makes, and the tool
 * that found the polygon-fill bug a screenshot could not.
 */

const OP: Record<number, string> = Object.fromEntries(
  Object.entries(pdfjs.OPS).map(([k, v]) => [v as number, k]),
);

async function blank(): Promise<ArrayBuffer> {
  const d = await PDFDocument.create();
  d.addPage([400, 300]);
  const b = await d.save();
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
}

function mk(extra: Record<string, unknown> = {}): Markup {
  return {
    id: "m", page: 0, layerId: null,
    strokeColor: "#000000", strokeWidth: 2, strokeOpacity: 1,
    fillColor: null, fillOpacity: 1, lineStyle: "solid",
    author: "t", createdAt: 0, subject: "t",
    type: "arrow", x1: 50, y1: 50, x2: 200, y2: 160,
    ...extra,
  } as unknown as Markup;
}

interface Ops { names: string[]; dashes: unknown[][] }

async function ops(m: Markup): Promise<Ops> {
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
  const dashes: unknown[][] = [];
  for (let i = 0; i < list.fnArray.length; i++) {
    const n = OP[list.fnArray[i]] ?? String(list.fnArray[i]);
    if (n === "setDash") dashes.push(list.argsArray[i] as unknown[]);
  }
  await doc.loadingTask.destroy();
  return { names, dashes };
}

const count = (o: Ops, n: string) => o.names.filter((x) => x === n).length;

/** Every coordinate the page's paths are built from, rounded. */
async function paths(m: Markup): Promise<number[]> {
  const out = await exportAnnotatedPdf(await blank(), [m], { markupOutput: "content" });
  const doc = await pdfjs.getDocument({ data: out.slice() }).promise;
  const page = await doc.getPage(1);
  const list = await page.getOperatorList();
  const xs: number[] = [];
  for (let i = 0; i < list.fnArray.length; i++) {
    if (OP[list.fnArray[i]] !== "constructPath") continue;
    /* ⚠⚠ pdf.js 6 nests the coordinates one level deeper and interleaves them
       with per-segment opcodes, so flattening every array here collects the
       OPCODES as if they were coordinates — and under 6 it collects nothing at
       all, because `argsArray[i][1]` is an array of ARRAYS and the inner
       numbers are never reached. The failure reads "no path coordinates were
       captured — this test is vacuous", which is true of the reader, not the
       arrow. `pathCoords` returns the coordinates only, on both versions. */
    for (const n of pathCoords(list as never, i)) xs.push(+n.toFixed(3));
  }
  await doc.loadingTask.destroy();
  return xs;
}

test("⚠ the probe is not vacuous — a plain arrow really does emit stroking ops", async () => {
  // If pdf.js stopped reporting operators, every assertion below would pass
  // against an empty list.
  const o = await ops(mk());
  assert.ok(o.names.length > 4, `only ${o.names.length} operators for a drawn arrow`);
  assert.ok(count(o, "stroke") >= 1, "no stroke at all");
});

test("⚠⚠ the DEFAULT head is FILLED — the bake drew an open V for every arrow", async () => {
  // `arrowHead` absent means "arrow", which the canvas draws as a filled
  // triangle (`ctx.fill()`). The bake stroked two lines instead, so the default
  // was wrong even before anyone chose a style.
  const o = await ops(mk());
  assert.ok(count(o, "fill") >= 1, `the default head emitted no fill: ${o.names.join(" ")}`);
});

test("⚠⚠ all five head styles are distinguishable in the output", async () => {
  // The point of the bug: they were all identical. Comparing the operator
  // sequences pairwise is what says the style now reaches the page at all.
  const styles = ["arrow", "open", "dot", "bar", "none"] as const;
  const seqs = new Map<string, string>();
  for (const s of styles) seqs.set(s, (await ops(mk({ arrowHead: s }))).names.join(" "));
  for (let i = 0; i < styles.length; i++) {
    for (let j = i + 1; j < styles.length; j++) {
      assert.notEqual(
        seqs.get(styles[i]), seqs.get(styles[j]),
        `${styles[i]} and ${styles[j]} bake identically`,
      );
    }
  }
});

test("open strokes a V and fills nothing; none draws no terminator at all", async () => {
  const open = await ops(mk({ arrowHead: "open" }));
  const none = await ops(mk({ arrowHead: "none" }));
  assert.equal(count(open, "fill"), 0, "an open head should not fill");
  assert.ok(count(open, "stroke") > count(none, "stroke"),
    `open (${count(open, "stroke")}) should stroke more than none (${count(none, "stroke")})`);
});

test("dot and bar differ from each other and from none", async () => {
  const dot = await ops(mk({ arrowHead: "dot" }));
  const bar = await ops(mk({ arrowHead: "bar" }));
  assert.ok(count(dot, "fill") >= 1, "a dot head is filled on the canvas, so it must fill here");
  assert.equal(count(bar, "fill"), 0, "a bar head is a stroked line, not a fill");
});

test("⚠⚠ the SHAFT carries the dash and the HEAD does not", async () => {
  // The canvas clears the dash before drawing its terminator. A dashed
  // arrowhead is three disconnected flecks rather than a point.
  const o = await ops(mk({ lineStyle: "dashed", arrowHead: "open" }));
  const patterns = o.dashes.map((d) => JSON.stringify(d[0]));
  assert.ok(patterns.some((p) => p !== "[]"), `nothing was dashed at all: ${patterns.join(" ")}`);
  assert.ok(patterns.some((p) => p === "[]"), `the head inherited the shaft's dash: ${patterns.join(" ")}`);
});

test("⚠ a dashed arrow differs from a solid one — lineStyle reaches the shaft", async () => {
  // It did not: these were bare `drawLine`s with no dashArray, while the
  // `polyline` case two cases down passed one. A dashed arrow baked solid while
  // a dashed line did not.
  const solid = (await ops(mk({ lineStyle: "solid" }))).dashes.map((d) => JSON.stringify(d[0]));
  const dashed = (await ops(mk({ lineStyle: "dashed" }))).dashes.map((d) => JSON.stringify(d[0]));
  assert.notDeepEqual(solid, dashed, "lineStyle made no difference to the baked arrow");
});

test("⚠ a rotated arrow does not bake axis-aligned", async () => {
  // `P()` is how every other case rotates, and this one never called it.
  // `setMarkupRotation` writes `rotation` onto any markup with no type gating,
  // so a rotated arrow is a thing the model holds and the canvas honours.
  //
  // ⚠⚠ This compares the PATH COORDINATES, not the file bytes. The first
  // version compared `exportAnnotatedPdf`'s output base64 — and a mutant that
  // dropped `P()` entirely SURVIVED it, because the export embeds the markup
  // JSON as an attachment, so `rotation: 0.5` moves the bytes whether or not
  // anything drew with it. That is probe bug #1 in `tools/bake-audit/README.md`,
  // made again here by the person who wrote it down.
  const flat = await paths(mk());
  const spun = await paths(mk({ rotation: 0.5 }));
  assert.deepEqual(
    (await ops(mk({ rotation: 0.5 }))).names, (await ops(mk())).names,
    "the operator SHAPE should be unchanged — only coordinates move",
  );
  assert.ok(flat.length > 0, "no path coordinates were captured — this test is vacuous");
  assert.notDeepEqual(spun, flat, "rotation moved no geometry: P() is not being applied");
});
