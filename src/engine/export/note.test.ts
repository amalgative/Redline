import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { exportAnnotatedPdf } from "./exportPdf.ts";
import { drawMarkup } from "../render/MarkupRenderer.ts";
import type { Markup } from "../scene/markup.ts";

/**
 * The last two rows of the canvas-vs-bake sweep, one in each direction.
 *
 * ⚠⚠ **`note` dropped `rotation` in the BAKE** — the last case that never
 * called `P()`. And **the CANVAS ignored `strokeColor` on a note**: its case
 * called `ctx.stroke()` without ever assigning a `strokeStyle`, so the outline
 * drew in the canvas default (black) whatever colour the user chose, while the
 * export honoured it via `borderColor`. That is the sweep's *reverse* direction
 * — "the bake reads it and the canvas does not" — and here the bake was right.
 *
 * ⚠ The canvas half is tested with a RECORDING 2D context rather than a source
 * scan. This repo has no jsdom, and the established fallback is to scan the
 * source — but a scan asserts that a line was written, not that it takes
 * effect. Recording what the renderer actually asks the context to do is
 * strictly stronger, and the recorder is ~20 lines.
 */

const OP: Record<number, string> = Object.fromEntries(
  Object.entries(pdfjs.OPS).map(([k, v]) => [v as number, k]),
);

const NOTE = {
  id: "m", page: 0, layerId: null,
  strokeColor: "#ff0000", strokeWidth: 2, strokeOpacity: 1,
  fillColor: null as string | null, fillOpacity: 1, lineStyle: "solid",
  author: "t", createdAt: 0, subject: "t",
  type: "note", x: 80, y: 80, width: 40, height: 40, content: "body",
};

async function blank(): Promise<ArrayBuffer> {
  const d = await PDFDocument.create();
  d.addPage([400, 300]);
  const b = await d.save();
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
}

/**
 * The op NAMES and the full op ARGUMENTS of a baked note.
 *
 * ⚠ Collecting coordinates only out of `constructPath` was not enough here and
 * the first version of this test failed against a working fix: pdf-lib rotates
 * `drawSvgPath` with a `cm`, so the note's path data is byte-identical either
 * way and **the whole difference lives in the transform**. Comparing the
 * arguments wholesale is what makes the assertion match the mechanism.
 */
async function baked(extra: Record<string, unknown> = {}): Promise<{ xs: string; names: string[] }> {
  const m = { ...NOTE, ...extra } as unknown as Markup;
  const out = await exportAnnotatedPdf(await blank(), [m], { markupOutput: "content" });
  const doc = await pdfjs.getDocument({ data: out.slice() }).promise;
  const page = await doc.getPage(1);
  const list = await page.getOperatorList();
  const names: string[] = [];
  const args: string[] = [];
  for (let i = 0; i < list.fnArray.length; i++) {
    names.push(OP[list.fnArray[i]] ?? String(list.fnArray[i]));
    args.push(JSON.stringify(list.argsArray[i], (_k, v) =>
      typeof v === "number" && !Number.isInteger(v) ? +v.toFixed(4) : v));
  }
  await doc.loadingTask.destroy();
  return { xs: args.join("|"), names };
}

test("⚠⚠ a rotated note does not bake axis-aligned — the last case that dropped P()", async () => {
  const flat = await baked();
  const spun = await baked({ rotation: 0.5 });
  assert.ok(flat.names.includes("transform"), "no transform captured — this test is vacuous");
  assert.deepEqual(spun.names, flat.names, "the operator SHAPE should be unchanged — only the transform moves");
  assert.notEqual(spun.xs, flat.xs, "the note baked identically rotated and not");
});

// ── The canvas half ──────────────────────────────────────────────────────

/** Records what the renderer asks a 2D context to do, with the state each
 *  drawing op CONSUMES — the same discipline `tools/bake-audit` settled on
 *  after recording bare assignments produced four false findings. */
function record(m: Markup): string[] {
  const log: string[] = [];
  const state: Record<string, unknown> = { font: "12px Helvetica" };
  const target: Record<string, unknown> = {
    measureText: (s: string) => ({ width: s.length * 6 }),
    setLineDash: (d: number[]) => { state.__dash = d; },
    getLineDash: () => state.__dash ?? [],
    canvas: { width: 800, height: 600 },
  };
  const ctx = new Proxy(target, {
    get(t, k: string) {
      if (k in t) return (t as Record<string, unknown>)[k];
      if (k in state) return state[k];
      return () => {
        if (k === "stroke") log.push(`stroke{strokeStyle=${String(state.strokeStyle)}}`);
        else if (k === "fill") log.push(`fill{fillStyle=${String(state.fillStyle)}}`);
      };
    },
    set(_t, k: string, v) { state[k] = v; return true; },
  }) as unknown as CanvasRenderingContext2D;
  drawMarkup(ctx, m, { scale: 1, offsetX: 0, offsetY: 0 } as never, 300);
  return log;
}

test("⚠ the recorder sees the note stroke at all — else the assertion below is vacuous", () => {
  const log = record(NOTE as unknown as Markup);
  assert.ok(log.some((l) => l.startsWith("stroke")), `the note drew no stroke: ${log.join(" ")}`);
});

test("⚠⚠ a note's outline uses ITS OWN strokeColor on the canvas, not the default", () => {
  // The case called `ctx.stroke()` without ever assigning a `strokeStyle`, so
  // every note outlined in black however it was styled — while the export
  // honoured the colour. The sweep found it in its reverse direction.
  const red = record(NOTE as unknown as Markup);
  const blue = record({ ...NOTE, strokeColor: "#0000ff" } as unknown as Markup);
  assert.ok(red.some((l) => l.includes("#ff0000")), `the outline was not red: ${red.join(" ")}`);
  assert.notDeepEqual(blue, red, "changing strokeColor changed nothing the canvas draws");
});
