import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { exportAnnotatedPdf } from "./exportPdf.ts";
import { drawMarkup } from "../render/MarkupRenderer.ts";
import { dimDotRadius, dimTickHalfLength } from "../scene/arrowHead.ts";
import type { Markup } from "../scene/markup.ts";

/**
 * Two canvas-vs-bake divergences on the measurement types, both found by
 * `tools/bake-audit` and both older than the arrowhead work.
 *
 * ⚠⚠ **`length tickStyle` — the bake drew NO end ticks at all.** Not only when
 * the style was changed: `tickStyle` defaults to `"tick"`, so every length
 * measurement ever saved lost its end markers while the canvas drew them.
 *
 * ⚠⚠ **`lengthdim dimEnd` — the bake always drew arrows.** The canvas offers
 * six terminators (arrow · tick · dot · tick+arrow · tick+dash · none) and both
 * are live dropdowns in `PropertiesBar`; pick `none` and the saved file still
 * had arrowheads on it.
 *
 * ⚠ These sat in the audit's output under a row the README's "converged" table
 * accounted for by NAME ONLY — it listed `lengthdim lineStyle`, and the row
 * also carried `dimEnd`. Reading the summary instead of the output is what hid
 * them; the README now lists every property per row for that reason.
 */

const OP: Record<number, string> = Object.fromEntries(
  Object.entries(pdfjs.OPS).map(([k, v]) => [v as number, k]),
);

const BASE = {
  id: "m", page: 0, layerId: null,
  strokeColor: "#ff0000", strokeWidth: 2, strokeOpacity: 1,
  fillColor: null as string | null, fillOpacity: 1, lineStyle: "solid" as const,
  author: "t", createdAt: 0, subject: "t",
};

const LENGTH = { ...BASE, type: "length", x1: 60, y1: 60, x2: 260, y2: 60 };
const LENGTHDIM = { ...BASE, type: "lengthdim", x1: 60, y1: 120, x2: 260, y2: 120, offset: 20 };

async function blank(): Promise<ArrayBuffer> {
  const d = await PDFDocument.create();
  d.addPage([400, 300]);
  const b = await d.save();
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
}

/**
 * Every operator a baked markup produces, names and arguments.
 *
 * ⚠ `markupOutput: "content"` on purpose. The default writes an annotation with
 * an appearance stream, and pdf.js does not hand an AP's operators back through
 * `getOperatorList` — the page would come back empty and every assertion below
 * would pass on nothing. The content path draws the same primitives.
 */
async function baked(m: Record<string, unknown>): Promise<{ xs: string; names: string[] }> {
  const out = await exportAnnotatedPdf(await blank(), [m as unknown as Markup], { markupOutput: "content" });
  const doc = await pdfjs.getDocument({ data: out.slice() }).promise;
  const page = await doc.getPage(1);
  const list = await page.getOperatorList();
  const names: string[] = [];
  const args: string[] = [];
  for (let i = 0; i < list.fnArray.length; i++) {
    names.push(OP[list.fnArray[i]] ?? String(list.fnArray[i]));
    args.push(JSON.stringify(list.argsArray[i], (_k, v) =>
      typeof v === "number" && !Number.isInteger(v) ? +v.toFixed(3) : v));
  }
  await doc.loadingTask.destroy();
  return { xs: args.join("|"), names };
}

/* ── the bake learns `tickStyle` ──────────────────────────────────────────── */

test("⚠ a baked length produces operators at all — else every test here is vacuous", async () => {
  const b = await baked(LENGTH);
  assert.ok(b.names.length > 3, `only ${b.names.length} ops: ${b.names.join(",")}`);
});

test("⚠⚠ tickStyle 'none' bakes LESS than the default — the bake now reads it", async () => {
  // The defect exactly: these two were byte-identical, because the bake drew
  // the line and stopped. `none` must drop geometry that `tick` adds.
  const dflt = await baked(LENGTH);
  const none = await baked({ ...LENGTH, tickStyle: "none" });
  assert.notEqual(dflt.xs, none.xs, "tickStyle changed nothing in the file");
  assert.ok(
    none.names.length < dflt.names.length,
    `'none' did not draw FEWER ops (${none.names.length} vs ${dflt.names.length})`,
  );
});

test("⚠⚠ the DEFAULT length carries ticks — this was never a corner case", async () => {
  /**
   * `tickStyle` defaults to `"tick"`, so the missing terminator hit every
   * length measurement anyone ever saved, whether or not they touched the
   * dropdown. Asserting against `none` rather than against a hardcoded op count
   * keeps this true if the line itself is ever drawn differently.
   */
  const dflt = await baked(LENGTH);
  const none = await baked({ ...LENGTH, tickStyle: "none" });
  assert.ok(dflt.names.length >= none.names.length + 2, "a default length baked no end markers");
});

test("⚠ 'dot' is a different SHAPE from 'tick', not just different numbers", async () => {
  // A dot bakes through `drawCircle` (curves); a tick through `drawLine`. If
  // both produced the same operator names, one of them is not being drawn.
  const tick = await baked({ ...LENGTH, tickStyle: "tick" });
  const dot = await baked({ ...LENGTH, tickStyle: "dot" });
  assert.notDeepEqual(dot.names, tick.names, "dot and tick baked the same operator shape");
});

/* ── the bake learns `dimEnd` ─────────────────────────────────────────────── */

test("⚠⚠ every dimEnd bakes DIFFERENTLY — the bake drew arrows for all six", async () => {
  /**
   * The strongest form of the assertion: not "none differs from arrow" but
   * that no two terminator styles collapse onto the same output. A partial fix
   * that handled `none` and left `tick` falling through to the arrow branch
   * would satisfy a weaker test.
   */
  const styles = ["arrow", "tick", "dot", "tickarrow", "tickdash", "none"] as const;
  const seen = new Map<string, string>();
  for (const end of styles) {
    const { xs } = await baked({ ...LENGTHDIM, dimEnd: end });
    const clash = [...seen].find(([, v]) => v === xs);
    assert.ok(!clash, `dimEnd '${end}' bakes identically to '${clash?.[0]}'`);
    seen.set(end, xs);
  }
});

test("⚠⚠ dimEnd 'none' really draws NOTHING at the ends", async () => {
  // `none` must be the smallest output of the six. The old bake made it the
  // same as `arrow`, which is the case a user is most likely to notice: they
  // asked for no terminator and got two.
  const none = await baked({ ...LENGTHDIM, dimEnd: "none" });
  for (const end of ["arrow", "tick", "dot", "tickarrow", "tickdash"] as const) {
    const other = await baked({ ...LENGTHDIM, dimEnd: end });
    assert.ok(other.names.length > none.names.length, `'${end}' drew no more than 'none'`);
  }
});

/* ── the sizes are canonical, and the canvas agrees ───────────────────────── */

/**
 * Records the path geometry the renderer asks for, not just its state.
 *
 * ⚠ `note.test.ts`'s recorder logs `stroke`/`fill` with the style each consumed,
 * which is what that defect needed. This one needs COORDINATES: the question is
 * whether a tick's size tracks the zoom, and that is invisible in the op names.
 */
function recordGeometry(m: Markup, scale: number): string[] {
  const log: string[] = [];
  const state: Record<string, unknown> = { font: "12px Helvetica" };
  const target: Record<string, unknown> = {
    measureText: (s: string) => ({ width: s.length * 6 }),
    setLineDash: () => {},
    getLineDash: () => [],
    canvas: { width: 800, height: 600 },
  };
  const ctx = new Proxy(target, {
    get(t, k: string) {
      if (k in t) return (t as Record<string, unknown>)[k];
      if (k in state) return state[k];
      return (...a: unknown[]) => {
        if (k === "moveTo" || k === "lineTo" || k === "arc") log.push(`${k}(${a.join(",")})`);
      };
    },
    set(_t, k: string, v) { state[k] = v; return true; },
  }) as unknown as CanvasRenderingContext2D;
  drawMarkup(ctx, m, { scale, offsetX: 0, offsetY: 0 } as never, 300);
  return log;
}

test("⚠⚠ a length's end DOT scales with the zoom — it was a fixed 3 screen px", async () => {
  /**
   * The reason the bake could not have matched the canvas even in principle. A
   * marker fixed in screen pixels is a different size ON THE SHEET at every
   * zoom, so there is no number the exporter could have written that agreed at
   * more than one. `arc`'s third argument is the radius.
   */
  const dot = { ...LENGTH, tickStyle: "dot" } as unknown as Markup;
  const r = (scale: number) => {
    const arc = recordGeometry(dot, scale).find((l) => l.startsWith("arc("));
    assert.ok(arc, `no arc recorded at scale ${scale} — the probe is vacuous`);
    return Number(arc.slice(4, -1).split(",")[2]);
  };
  const one = r(1);
  const two = r(2);
  assert.ok(Math.abs(one - dimDotRadius(2)) < 1e-6, `canvas radius ${one} is not the shared canonical one`);
  assert.ok(Math.abs(two - one * 2) < 1e-6, `radius did not double with the zoom: ${one} → ${two}`);
});

test("⚠ the canvas tick uses the SAME shared half-length the bake does", () => {
  // One definition, both paths — the property that retired the three arrowhead
  // floors. Measured off the recorded segment rather than asserted about the
  // source, so a call that was written but never reached would still fail.
  const ticked = { ...LENGTH, tickStyle: "tick" } as unknown as Markup;
  const seg = recordGeometry(ticked, 1);
  // ⚠ The LAST pair. The first moveTo/lineTo is the measurement line itself —
  // taking it measured the 200 pt line and failed against a correct fix, which
  // is the probe bug this comment exists to stop the next reader repeating.
  const moves = seg.filter((l) => l.startsWith("moveTo("));
  const lines = seg.filter((l) => l.startsWith("lineTo("));
  assert.ok(moves.length >= 3, `expected the line plus two ticks, got ${moves.length}: ${seg.join(" ")}`);
  const [mx, my] = moves[moves.length - 1].slice(7, -1).split(",").map(Number);
  const [lx, ly] = lines[lines.length - 1].slice(7, -1).split(",").map(Number);
  assert.ok(
    Math.abs(Math.hypot(lx - mx, ly - my) / 2 - dimTickHalfLength(2)) < 1e-6,
    "the canvas tick is not the shared canonical half-length",
  );
});

/* ── the regression this fix nearly WAS ───────────────────────────────────── */

test("⚠⚠ a plain `line` gets NO end ticks — the bake shares its case with `length`", async () => {
  /**
   * The first version of the fix put the tick code in the block
   * `case "line": case "length":` share, and `tickStyle` defaults to `"tick"`,
   * so every plain line markup silently gained two end ticks **in the file
   * only** — a brand-new canvas-vs-bake divergence created by the commit
   * closing two others. `tools/bake-audit` reported it as a REVERSE-direction
   * row (`line tickStyle`) on the next run.
   *
   * ⚠ The lesson is about WHEN to run the sweep: before the change tells you
   * what to fix, after it tells you what you broke. This assertion is the
   * cheap standing version of the second half.
   */
  const line = { ...BASE, type: "line", x1: 60, y1: 200, x2: 260, y2: 200 };
  const plain = await baked(line);
  const asked = await baked({ ...line, tickStyle: "tick" });
  const off = await baked({ ...line, tickStyle: "none" });
  assert.equal(plain.xs, off.xs, "a plain line drew end markers the canvas never draws");
  assert.equal(plain.xs, asked.xs, "`tickStyle` leaked onto a type that does not have it");
});
