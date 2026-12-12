import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createCanvas } from "@napi-rs/canvas";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { PDFDocument } from "pdf-lib";
import { exportAnnotatedPdf } from "./exportPdf.ts";
import { drawMarkup } from "../render/MarkupRenderer.ts";
import { calloutDrawsBorder, calloutDrawsLeaders, type CalloutMarkup, type Markup } from "../scene/markup.ts";
import { calloutBorderOff, markupsFromAnnots, type RawAnnot } from "../import/pdfAnnotImport.ts";
import { enrichAnnot, readAnnotDicts } from "../import/annotDicts.ts";
import { EMPTY_DOC_FLAGS } from "../flags/flags.ts";

/**
 * **A callout's outline, its leader and its fill are three decisions, and width
 * 0 is "no line".** Owner, 2026-09-28, after the fill was reported missing on a
 * callout with its border off.
 *
 * ⚠⚠ **The fill was never coupled to the border** — measured 2026-09-27 on the
 * canvas and in both export modes: it was a white fill on white paper with no
 * outline to show its edge. What WAS wrong is that width 0 drew a HAIRLINE: the
 * canvas clamps every line to ≥ 0.5 px, and a PDF `0 w` is the thinnest line the
 * device can make. `Feature_list.md` §1783: *"A setting of 0 effectively renders
 * the line invisible."* So these assertions pin all three, on all three paths —
 * the canvas, the bake (`content`) and the annotation appearance
 * (`annotations`, the DEFAULT save) — because a rule fixed on one path and not
 * the others is how a saved file stops matching the screen.
 *
 * ⚠ Colours are the oracle, not coverage: outline RED, leader BLUE, fill GREEN,
 * so "no outline" cannot be satisfied by a fill that happens to cover the edge,
 * and "fill kept" cannot be satisfied by an outline.
 */

const require = createRequire(import.meta.url);
const PAGE = 400;
/** The frame, in canonical points (y up). */
const BOX = { x: 150, y: 200, w: 160, h: 60 };
/** The leader's tip, well clear of the box so leader ink is unambiguous. */
const TIP = { x: 40, y: 80 };

const CALLOUT = {
  id: "c", page: 0, layerId: null, author: "t", createdAt: 0, subject: "Callout",
  type: "callout",
  strokeColor: "#ff0000", strokeWidth: 3, strokeOpacity: 1,
  leaderColor: "#0000ff", leaderEnd: "none",
  fillColor: "#00ff00", fillOpacity: 1,
  lineStyle: "solid", dashScale: 1, noStroke: false,
  x: BOX.x, y: BOX.y, width: BOX.w, height: BOX.h,
  content: "", fontFamily: "Helvetica", fontSize: 12, textColor: "#111111",
  bold: false, italic: false, underline: false, align: "center", lineHeight: 1.2,
  leaders: [[{ page: 0, x: TIP.x, y: TIP.y }]],
} as unknown as CalloutMarkup;

const red = (d: ArrayLike<number>, i: number) => d[i] > 150 && d[i + 1] < 110 && d[i + 2] < 110 && d[i + 3] > 40;
const blue = (d: ArrayLike<number>, i: number) => d[i + 2] > 150 && d[i] < 110 && d[i + 1] < 110 && d[i + 3] > 40;
const green = (d: ArrayLike<number>, i: number) => d[i + 1] > 150 && d[i] < 110 && d[i + 2] < 110 && d[i + 3] > 40;

interface Ink { ring: number; leader: number; fillPct: number }

/**
 * Count, in a PAGE×PAGE top-down raster at scale 1: red in a band straddling
 * the frame's edge, blue in the leader's corridor (outside the box), and the
 * share of the box interior that is green.
 */
function measure(d: ArrayLike<number>): Ink {
  const top = PAGE - (BOX.y + BOX.h), bottom = PAGE - BOX.y, left = BOX.x, right = BOX.x + BOX.w;
  let ring = 0, leader = 0, fill = 0, inner = 0;
  for (let y = 0; y < PAGE; y++) {
    for (let x = 0; x < PAGE; x++) {
      const i = (y * PAGE + x) * 4;
      const inOuter = x >= left - 4 && x <= right + 4 && y >= top - 4 && y <= bottom + 4;
      const inInner = x >= left + 4 && x <= right - 4 && y >= top + 4 && y <= bottom - 4;
      if (inOuter && !inInner && red(d, i)) ring++;
      if (inInner) { inner++; if (green(d, i)) fill++; }
      if (!inOuter && x <= left && y >= top && blue(d, i)) leader++;
    }
  }
  return { ring, leader, fillPct: inner ? fill / inner : 0 };
}

function onCanvas(m: Markup): Ink {
  const canvas = createCanvas(PAGE, PAGE);
  const ctx = canvas.getContext("2d") as unknown as CanvasRenderingContext2D;
  drawMarkup(ctx, m, { offsetX: 0, offsetY: 0, scale: 1 }, PAGE);
  const g = ctx as unknown as { getImageData(a: number, b: number, c: number, d: number): { data: Uint8ClampedArray } };
  return measure(g.getImageData(0, 0, PAGE, PAGE).data);
}

async function blankPdf(): Promise<ArrayBuffer> {
  const doc = await PDFDocument.create();
  doc.addPage([PAGE, PAGE]);
  const b = await doc.save();
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
}

async function exported(m: Markup, mode: "annotations" | "content"): Promise<Uint8Array> {
  return exportAnnotatedPdf(await blankPdf(), [m], {
    flags: EMPTY_DOC_FLAGS, links: { places: [], hyperlinks: [] }, spaces: { spaces: [] }, markupOutput: mode,
  });
}

async function inPdf(m: Markup, mode: "annotations" | "content"): Promise<Ink> {
  const bytes = await exported(m, mode);
  const doc = await pdfjs.getDocument({
    data: bytes.slice(),
    standardFontDataUrl: require.resolve("pdfjs-dist/package.json").replace("package.json", "standard_fonts/"),
  }).promise;
  const page = await doc.getPage(1);
  const vp = page.getViewport({ scale: 1 });
  const canvas = createCanvas(PAGE, PAGE);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, PAGE, PAGE);
  // ⚠ `print` intent: the state a saved drawing is judged in (`bakeParity`).
  await page.render({ canvas: ctx.canvas as never, canvasContext: ctx as never, viewport: vp, intent: "print" }).promise;
  const data = ctx.getImageData(0, 0, PAGE, PAGE).data;
  await doc.loadingTask.destroy();
  return measure(data);
}

const PATHS: [string, (m: Markup) => Promise<Ink>][] = [
  ["canvas", async (m) => onCanvas(m)],
  ["bake (content)", (m) => inPdf(m, "content")],
  ["annotation appearance", (m) => inPdf(m, "annotations")],
];

test("the predicates: width 0 is no outline and no leader; noStroke is no outline and KEEPS the leader", () => {
  const at = (p: Partial<CalloutMarkup>) => ({ ...CALLOUT, ...p }) as CalloutMarkup;
  assert.deepEqual([calloutDrawsBorder(at({})), calloutDrawsLeaders(at({}))], [true, true]);
  assert.deepEqual([calloutDrawsBorder(at({ strokeWidth: 0 })), calloutDrawsLeaders(at({ strokeWidth: 0 }))], [false, false]);
  assert.deepEqual([calloutDrawsBorder(at({ noStroke: true })), calloutDrawsLeaders(at({ noStroke: true }))], [false, true]);
  assert.deepEqual([calloutDrawsBorder(at({ strokeWidth: -1 })), calloutDrawsLeaders(at({ strokeWidth: -1 }))], [false, false]);
});

for (const [name, run] of PATHS) {
  test(`${name}: the CONTROL — width 3 draws the outline, the leader and the fill`, async () => {
    const ink = await run(CALLOUT);
    // ⚠ Anti-vacuity: every "0 red / 0 blue" below means something only because
    // this same measurement finds plenty of both when they are drawn.
    assert.ok(ink.ring > 200, `outline ink at the frame's edge (${ink.ring})`);
    assert.ok(ink.leader > 50, `leader ink in its corridor (${ink.leader})`);
    assert.ok(ink.fillPct > 0.9, `the fill paints the box (${ink.fillPct.toFixed(3)})`);
  });

  test(`${name}: WIDTH 0 draws no outline and no leader — and the fill stays`, async () => {
    const ink = await run({ ...CALLOUT, strokeWidth: 0 } as Markup);
    assert.equal(ink.ring, 0, `no outline at width 0 — a hairline here is the defect (${ink.ring} px)`);
    assert.equal(ink.leader, 0, `no leader at width 0 (${ink.leader} px)`);
    assert.ok(ink.fillPct > 0.9, `⚠ the fill is independent of the outline (${ink.fillPct.toFixed(3)})`);
  });

  test(`${name}: outline OFF keeps the leader and the fill`, async () => {
    const ink = await run({ ...CALLOUT, noStroke: true } as Markup);
    assert.equal(ink.ring, 0, `no outline when it is switched off (${ink.ring} px)`);
    assert.ok(ink.leader > 50, `…but the leader is still drawn (${ink.leader})`);
    assert.ok(ink.fillPct > 0.9, `…and so is the fill (${ink.fillPct.toFixed(3)})`);
  });
}

test("import: a callout's /BS /W 0 is outline OFF, explicitly — not an outline of width 0", () => {
  assert.deepEqual(calloutBorderOff({ borderStyle: { width: 0 } } as unknown as RawAnnot), { noStroke: true, strokeWidth: 2 });
  assert.deepEqual(calloutBorderOff({ borderWidth: 0 } as unknown as RawAnnot), { noStroke: true, strokeWidth: 2 });
  // A real width is a real outline.
  assert.deepEqual(calloutBorderOff({ borderStyle: { width: 1.5 } } as unknown as RawAnnot), {});
  // No /BS at all says nothing about the outline.
  assert.deepEqual(calloutBorderOff({} as unknown as RawAnnot), {});
  // ⚠ Revu's Cloud+ writes /W 0 and draws its scallops from the /AP — not "off".
  assert.deepEqual(calloutBorderOff({ borderStyle: { width: 0 }, cloud: true } as unknown as RawAnnot), {});
});

async function reimport(bytes: Uint8Array): Promise<Markup[]> {
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  const dicts = await readAnnotDicts(ab).catch(() => new Map());
  const page = await doc.getPage(1);
  const raw = await page.getAnnotations({ intent: "display" });
  const view = page.view as number[];
  const annots = raw.map((a: Record<string, unknown>) => enrichAnnot(a, a.id ? dicts.get(a.id as string) : undefined));
  let n = 0;
  const { markups } = markupsFromAnnots(annots as never, 0, {
    geometry: { box: { x0: view[0], y0: view[1], x1: view[2], y1: view[3] }, rotate: 0 },
    newId: () => `m${n++}`,
    layerId: null,
  });
  await doc.loadingTask.destroy();
  return markups;
}

test("round trip: an outline-off callout comes back outline-OFF with a drawn leader, not as width 0", async () => {
  /**
   * ⚠ Measured before the fix: `noStroke` came back UNSET and `strokeWidth` 0,
   * so "outline off" re-opened as "outline of width 0" — a hairline box then,
   * and with width 0 now meaning no line, a callout that would lose its LEADER.
   */
  const back = await reimport(await exported({ ...CALLOUT, noStroke: true } as Markup, "annotations"));
  assert.equal(back.length, 1, `one markup re-imported (${back.length})`);
  const c = back[0] as CalloutMarkup;
  assert.equal(c.type, "callout");
  assert.equal(c.noStroke, true, "the outline is OFF, explicitly");
  assert.ok(c.strokeWidth > 0, `the leader has a width to be drawn at (${c.strokeWidth})`);
  assert.equal(c.fillColor, "#00ff00", "the fill survived");
  // ✅ `leaderColor` rides as `/AmedLeaderColor` since 2026-10-02, so the re-imported
  // callout is rendered AS IT CAME BACK. ⚠ This used to re-apply the blue by hand, because
  // the leader returned in the outline's red and was then counted as outline where it
  // meets the frame — the workaround hid the very loss `calloutLeaderRoundTrip.test.ts`
  // now pins.
  assert.equal(c.leaderColor, "#0000ff", "the leader came back in its own colour");
  assert.equal(c.strokeWidth, 3, "…and at the width it was drawn at, not the default 2");
  const ink = onCanvas(c as Markup);
  assert.equal(ink.ring, 0, `…and it re-renders with no outline (${ink.ring})`);
  assert.ok(ink.leader > 50, `…with its leader (${ink.leader})`);
  assert.ok(ink.fillPct > 0.9, `…and its fill (${ink.fillPct.toFixed(3)})`);
});

test("round trip: an OUTLINED callout keeps its outline width", async () => {
  const back = (await reimport(await exported(CALLOUT, "annotations")))[0] as CalloutMarkup;
  assert.equal(back?.noStroke ?? false, false, "a drawn outline does not come back switched off");
  assert.equal(back?.strokeWidth, 3);
});
