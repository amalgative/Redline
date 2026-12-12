/**
 * PROBE — do the canvas and the bake draw in the same PLACE, at the same SIZE?
 *
 * `probe-matrix.ts` answers "did this path READ the property". It cannot answer
 * "did the two paths agree on the ANSWER", and its own README names that as the
 * deepest remaining gap. Placement is the family that has bitten twice — a
 * stamp label that moved on commit, and a rotated redaction that covered the
 * wrong content — so this compares the BOUNDING BOX of everything each side
 * draws, in canonical PDF points.
 *
 * ⚠ A box is a crude oracle and a decisive one: it needs no per-op pairing, and
 * a shape drawn in the wrong place or at the wrong size cannot hide from it.
 * What it CANNOT see is a shape that is wrong INSIDE a correct box.
 *
 * ⚠⚠ **Some differences here are DELIBERATE and are listed as expected**, not
 * silently tolerated — the arrowhead's screen-pixel floor, the note's ruling
 * lines, the measurement label chip the bake does not draw at all. An audit that
 * hid its own known exceptions would be reporting a clean sheet it had not
 * earned.
 */
import { PDFDocument } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { exportAnnotatedPdf } from "../../src/engine/export/exportPdf.ts";
import type { Markup } from "../../src/engine/scene/markup.ts";
import { drawBox, PAGE_H } from "./probe-canvas.ts";

const d0 = await PDFDocument.create();
d0.addPage([400, PAGE_H]);
const bb = await d0.save();
const BLANK = bb.buffer.slice(bb.byteOffset, bb.byteOffset + bb.byteLength) as ArrayBuffer;

const OP: Record<number, string> = Object.fromEntries(
  Object.entries(pdfjs.OPS).map(([k, v]) => [v as number, k]),
);

type Box = { minX: number; minY: number; maxX: number; maxY: number };

/**
 * pdf.js 6's `DrawOPS` command stream → the points it addresses.
 *
 * ⚠ Arities are `makePathFromDrawOPS`'s, not inferred from a sample: a shape
 * whose every `closePath` happens to be terminal reproduces correctly under
 * several WRONG arities, so a sample cannot distinguish them. An unrecognised
 * command STOPS the walk rather than guessing its width — a desynced stream
 * still yields a plausible box, which is the failure that cannot be seen.
 */
const DRAW_ARITY: Record<number, number> = { 0: 2, 1: 2, 2: 6, 3: 4, 4: 0 };

function drawOpsPoints(seg: ArrayLike<number>): [number, number][] {
  const pts: [number, number][] = [];
  for (let i = 0; i < seg.length; ) {
    const arity = DRAW_ARITY[seg[i++]];
    if (arity === undefined) break;
    for (let k = 0; k + 1 < arity; k += 2) pts.push([seg[i + k], seg[i + k + 1]]);
    i += arity;
  }
  return pts;
}

/** The bake's bounding box, in canonical points, from the page operator list. */
async function bakeBox(m: Markup): Promise<{ box: Box | null; decoded: number }> {
  /**
   * ⚠⚠ THE OPTIONS OBJECT, NOT NINETEEN POSITIONAL ARGUMENTS.
   * `exportAnnotatedPdf` used to take them positionally and this call still
   * passed them that way long after the signature changed — so `"content"`
   * arrived as nothing, the export fell back to its `"annotations"` default,
   * the page content came back EMPTY, and the probe measured the appearance
   * stream's own box instead. Every one of the ten types then reported a
   * uniform Δ49pt against a bake anchored at [1,1]: a confident, completely
   * wrong table, printed for as long as it took anyone to run it again.
   *
   * ⚠ TypeScript could not catch it. The extra arguments are simply ignored,
   * and the third — `[]` where an `ExportOptions` belongs — is assignable.
   * This is the README's own warning about `probe-bake.ts` ("a half-maintained
   * tool that prints confident output is worse than no tool") arriving in the
   * one probe that survived it.
   */
  const out = await exportAnnotatedPdf(BLANK.slice(0), [m], { markupOutput: "content" });
  const doc = await pdfjs.getDocument({ data: out.slice() }).promise;
  const page = await doc.getPage(1);
  const list = await page.getOperatorList();
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  let decoded = 0;
  // ⚠ pdf.js applies the page's own transform, so coordinates arrive in a
  // y-DOWN device space of the same size. Flip back the same way the canvas
  // side does, or every box is mirrored and everything looks broken.
  // ⚠⚠ Transforms COMPOSE and are scoped by save/restore. pdf-lib wraps every
  // primitive in `q … Q` and emits several `cm`s inside — taking only the last
  // one seen put every box-shaped type in the wrong place, which read as four
  // broken types.
  const mul = (a: number[], b: number[]): number[] => [
    b[0] * a[0] + b[1] * a[2], b[0] * a[1] + b[1] * a[3],
    b[2] * a[0] + b[3] * a[2], b[2] * a[1] + b[3] * a[3],
    b[4] * a[0] + b[5] * a[2] + a[4], b[4] * a[1] + b[5] * a[3] + a[5],
  ];
  let tf: number[] = [1, 0, 0, 1, 0, 0];
  const stack: number[][] = [];
  const apply = (x: number, y: number) => ({
    x: tf[0] * x + tf[2] * y + tf[4],
    y: tf[1] * x + tf[3] * y + tf[5],
  });
  for (let i = 0; i < list.fnArray.length; i++) {
    const n = OP[list.fnArray[i]];
    const a = list.argsArray[i] as unknown;
    if (n === "save") { stack.push(tf.slice()); continue; }
    if (n === "restore") { tf = stack.pop() ?? tf; continue; }
    if (n === "transform" && Array.isArray(a)) tf = mul(tf, a as number[]);
    if (n !== "constructPath" && n !== "setTextMatrix") continue;
    /**
     * ⚠⚠⚠ **pdf.js 6 MOVED THIS LAYOUT, AND THE OLD READER FAILED OPEN.**
     *
     * On 4.10.38 `constructPath`'s args were `[opCodes, coords, minMax]`, with
     * `coords` a FLAT ARRAY OF NUMBERS. On 6.3.289 they are
     * `[paintOp, segments, minMax]`, where `paintOp` is a NUMBER and `segments`
     * is an array of **Float32Array**s — each one an INTERLEAVED command stream
     * (`cmd, …coords, cmd, …coords`).
     *
     * ⚠⚠ **The old guard was `Array.isArray(a[1])`, and that is STILL TRUE on
     * 6** — `a[1]` is an array, of one Float32Array. Its element is an OBJECT,
     * so `typeof v === "number"` matched nothing, `nums` stayed empty, and
     * `bakeBox` returned `null` for EVERY type. The probe printed ten
     * `MISSING bake=false` rows and **exited 0**, so nothing noticed — from the
     * merge of pdf.js 6 until it was next RUN. *A guard that passes while
     * collecting nothing is indistinguishable from a clean run, and reading the
     * file never showed it; running it did.*
     *
     * ⚠ The commands are pdf.js's own `DrawOPS`, **not** the `OPS` values used
     * elsewhere in this file — `moveTo` is 0 here and 13 there. Arities are
     * taken from `makePathFromDrawOPS` in `pdfjs-dist`: moveTo 2, lineTo 2,
     * curveTo 6, quadraticCurveTo 4, closePath 0. Guessing any of them desyncs
     * the whole stream after the first curve, and a desynced stream still
     * produces a plausible box.
     */
    const pts: [number, number][] = [];
    if (n === "setTextMatrix" && Array.isArray(a)) {
      pts.push([Number(a[4]), Number(a[5])]);
    } else if (n === "constructPath" && Array.isArray(a) && Array.isArray(a[1])) {
      for (const seg of a[1] as unknown[]) {
        if (!seg || typeof (seg as ArrayLike<number>).length !== "number") continue;
        pts.push(...drawOpsPoints(seg as ArrayLike<number>));
      }
    }
    decoded += pts.length;
    for (const [px, py] of pts) {
      const p = n === "setTextMatrix" ? { x: px, y: py } : apply(px, py);
      if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
      minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
      minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
    }
  }
  await doc.loadingTask.destroy();
  return { box: Number.isFinite(minX) ? { minX, minY, maxX, maxY } : null, decoded };
}

const STYLE = {
  strokeColor: "#000000", strokeWidth: 2, strokeOpacity: 1,
  fillColor: null as string | null, fillOpacity: 1, lineStyle: "solid",
  author: "p", createdAt: 0, subject: "p",
};

const SHAPES: Record<string, Record<string, unknown>> = {
  rectangle: { type: "rectangle", x: 50, y: 50, width: 120, height: 80 },
  ellipse: { type: "ellipse", cx: 120, cy: 120, rx: 60, ry: 40, angle: 0 },
  line: { type: "line", x1: 50, y1: 50, x2: 200, y2: 160 },
  polyline: { type: "polyline", points: [{ x: 50, y: 50 }, { x: 120, y: 130 }, { x: 200, y: 60 }] },
  polygon: { type: "polygon", points: [{ x: 50, y: 50 }, { x: 160, y: 60 }, { x: 120, y: 160 }] },
  pen: { type: "pen", points: [{ x: 50, y: 50 }, { x: 90, y: 90 }, { x: 140, y: 70 }] },
  highlight: { type: "highlight", x: 50, y: 50, width: 120, height: 80 },
  redaction: { type: "redaction", x: 50, y: 50, width: 120, height: 80 },
  area: { type: "area", points: [{ x: 50, y: 50 }, { x: 190, y: 60 }, { x: 150, y: 190 }] },
  polylength: { type: "polylength", points: [{ x: 50, y: 50 }, { x: 120, y: 130 }, { x: 200, y: 60 }], closed: false },
};

/** Differences that are DELIBERATE, with the reason. Anything not here is news. */
const EXPECTED: Record<string, string> = {};

const TOL = 1.5; // canonical points — a stroke-width's worth of slack
const rows: string[] = [];
/**
 * ⚠⚠ **THE HEALTH SIGNAL IS SEPARATE FROM THE VERDICT, AND THAT IS THE POINT.**
 *
 * Two different things would otherwise share one exit code:
 *   (a) the probe COULD NOT MEASURE — zero coordinates decoded, because the
 *       operator layout moved underneath it. The instrument is blind.
 *   (b) the probe MEASURED and the two sides DISAGREE. That is a product
 *       finding about the bake, not a fault in this file.
 *
 * Only (a) fails. A gate on (b) would have read the pdf.js 6 breakage — ten
 * types, zero coordinates, ten `MISSING` rows — as **ten passes**, because a
 * probe that sees nothing reports no divergences. And a gate that goes red on a
 * real product finding nobody can clear today gets switched off, which is how
 * these tools came to be run by nothing in the first place.
 */
/**
 * ⚠⚠ **A BASELINE, BECAUSE "SAW SOMETHING" IS TOO WEAK A HEALTH TEST.**
 *
 * Measured 2026-09-07 on `main`, Node 26.8.1, pdf.js 6.3.289: **67**.
 *
 * A per-type `decoded === 0` check catches the layout moving WHOLESALE, which
 * is what happened at 4.10.38 → 6.3.289. It does NOT catch a partial misread.
 * Measured, not assumed: setting `curveTo`'s arity to 2 desyncs the stream and
 * drops this total to **56** while every type still decodes something — the
 * probe then reports a Δ120pt divergence on `ellipse` and, without this line,
 * **exits 0**, because a divergence is a finding rather than a fault.
 *
 * ▶ So the number itself is the instrument. A DROP means the reader lost sight
 * of geometry it used to resolve. GROWTH is fine — raise this and say why.
 */
const DECODED_BASELINE = 67;

const blind: string[] = [];
let totalDecoded = 0;
for (const [name, geo] of Object.entries(SHAPES)) {
  const m = { id: "m", page: 0, layerId: null, ...STYLE, ...geo } as unknown as Markup;
  const c = drawBox(m);
  const { box: b, decoded } = await bakeBox(m);
  totalDecoded += decoded;
  if (decoded === 0) blind.push(`${name}: bake decoded 0 path coordinates`);
  else if (!c) blind.push(`${name}: the CANVAS side drew no box`);
  if (!c || !b) { rows.push(`${name.padEnd(11)} MISSING  canvas=${!!c} bake=${!!b}`); continue; }
  const d = {
    minX: b.minX - c.minX, minY: b.minY - c.minY,
    maxX: b.maxX - c.maxX, maxY: b.maxY - c.maxY,
  };
  const worst = Math.max(...Object.values(d).map(Math.abs));
  if (worst <= TOL) continue;
  rows.push(
    `${name.padEnd(11)} Δ${worst.toFixed(2)}pt  ` +
    `canvas[${c.minX.toFixed(1)},${c.minY.toFixed(1)} → ${c.maxX.toFixed(1)},${c.maxY.toFixed(1)}]  ` +
    `bake[${b.minX.toFixed(1)},${b.minY.toFixed(1)} → ${b.maxX.toFixed(1)},${b.maxY.toFixed(1)}]` +
    (EXPECTED[name] ? `  — EXPECTED: ${EXPECTED[name]}` : ""),
  );
}

console.log(`=== canvas vs bake BOUNDING BOX, canonical points (tolerance ${TOL}pt) ===`);
console.log(rows.length ? rows.join("\n") : "no type differs by more than the tolerance");
console.log(
  `\nhealth: ${Object.keys(SHAPES).length} types swept, ${totalDecoded} path coordinates decoded ` +
    `from the bake; ${rows.length} type(s) differ by more than ${TOL}pt.`,
);

// ⚠ The DIVERGENCE count above is a finding and deliberately does NOT fail —
// see the note beside `blind`. Only blindness fails.
if (totalDecoded < DECODED_BASELINE) {
  blind.push(
    `decoded ${totalDecoded} path coordinates, baseline ${DECODED_BASELINE} — ` +
      "the reader lost sight of geometry it used to resolve (a partial misread, " +
      "not a total one: check DRAW_ARITY against `makePathFromDrawOPS`)",
  );
}

if (blind.length) {
  console.log(
    "\n⛔ NOT TRUSTWORTHY — this probe could not SEE the thing it reports on:\n  " +
      blind.join("\n  ") +
      "\n\n▶ Nothing above this line is evidence. The usual cause is a pdf.js\n" +
      "  operator-layout change: `constructPath` args moved once already, at\n" +
      "  4.10.38 → 6.3.289, and the reader failed OPEN rather than loudly.",
  );
  process.exit(1);
}
