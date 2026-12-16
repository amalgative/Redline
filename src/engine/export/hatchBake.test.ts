import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, PDFDict, PDFName } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { createCanvas } from "@napi-rs/canvas";
import { exportAnnotatedPdf } from "./exportPdf.ts";
import { HATCHABLE, HATCH_IDS } from "../scene/hatch.ts";
import type { Markup } from "../scene/markup.ts";

/**
 * §"Hatch / fill patterns" — a hatched shape must export as a real, RENDERING
 * tiling pattern.
 *
 * ## ⚠⚠⚠ THE ORACLE IS PIXELS, BECAUSE STRUCTURE CANNOT TELL THE DIFFERENCE
 *
 * A structural check — *is there a `/Pattern` object with `PatternType 1`* —
 * passes just as happily for **a pattern whose cell is empty**, a cell drawn in
 * the fill colour over that same fill, a wrong `XStep` that tiles one cell into
 * the corner, or a pattern the page's Resources never name. Every one of those
 * is a shape that exports blank while the dictionary looks textbook.
 *
 * ⚠ So the claim under test is *"a reader SEES stripes"*, and the instrument is
 * pdf.js rendering to a real canvas, scanned for ink/blank transitions.
 * `deepText` and the byte scanners are the wrong oracle here for a reason worth
 * keeping: **they read page content streams, and a pattern cell is not in one.**
 *
 * ## ⚠⚠ THE CONTROLS ARE HALF THE FILE
 *
 * A transition count only means something against a shape that should have
 * NONE. The unhatched control below is what separates "the hatch rendered" from
 * "this test counts the edges of any filled rectangle".
 */

const BASE = {
  page: 0,
  layerId: null,
  strokeColor: "#000000",
  strokeWidth: 1,
  strokeOpacity: 1,
  fillColor: "#cccccc",
  fillOpacity: 1,
  lineStyle: "solid",
  author: "t",
  createdAt: 0,
};

const rect = (extra: Record<string, unknown>): Markup =>
  ({ ...BASE, id: "r", type: "rectangle", x: 40, y: 40, width: 200, height: 120, subject: "r", ...extra }) as never;

async function bake(m: Markup): Promise<Uint8Array> {
  const src = await PDFDocument.create();
  src.addPage([300, 220]);
  const sb = await src.save();
  const ab = sb.buffer.slice(sb.byteOffset, sb.byteOffset + sb.byteLength) as ArrayBuffer;
  return await exportAnnotatedPdf(ab, [m], { markupOutput: "content" });
}

/**
 * Two measurements of the same render: ink INSIDE the shape, and ink/blank
 * transitions along a horizontal scanline.
 *
 * ## ⚠⚠⚠ THE SCANLINE ALONE IS THE WRONG INSTRUMENT, and it said so
 *
 * The first version counted transitions on one horizontal line and reported
 * **`horizontal (4), dots (4)`** — two patterns "not rendering". They render
 * perfectly. A horizontal scanline runs *ALONG* horizontal stripes, so it sees
 * one long run, and it slips between sparse dots entirely.
 *
 * ▶ *An instrument aimed down the axis of the thing it is measuring reports
 * nothing and looks exactly like a defect.* The fix is an orientation-blind
 * measure: **ink area inside the shape**, which every pattern adds to whatever
 * its angle. The scanline is kept for the one claim it is genuinely good at —
 * that a diagonal renders as SEPARATE stripes rather than a solid block.
 *
 * ⚠ The fill is `#cccccc` (204) and ink is `< 160`, so an unhatched interior
 * measures ~0 rather than "all of it".
 */
const INSET = 20;
async function render(bytes: Uint8Array): Promise<{ ink: number; runs: number }> {
  const d = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  const page = await d.getPage(1);
  const vp = page.getViewport({ scale: 2 });
  const cv = createCanvas(vp.width, vp.height);
  const c2d = cv.getContext("2d");
  c2d.fillStyle = "white";
  c2d.fillRect(0, 0, vp.width, vp.height);
  await page.render({ canvas: c2d.canvas as never, canvasContext: c2d as never, viewport: vp }).promise;
  const img = c2d.getImageData(0, 0, cv.width, cv.height).data;
  await d.loadingTask.destroy();

  /* The shape is PDF x 40..240, y 40..160 on a 300×220 page at scale 2, and
     pdf.js flips y — so device x 80..480, y 120..360. Inset to keep the
     BORDER out of the count: a border is ink too, and counting it would let a
     pattern that paints nothing pass on the frame alone. */
  const x0 = 80 + INSET;
  const x1 = 480 - INSET;
  const y0 = 120 + INSET;
  const y1 = 360 - INSET;
  let ink = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      if (img[(y * cv.width + x) * 4] < 160) ink++;
    }
  }
  let runs = 0;
  let prev = false;
  const my = Math.round((y0 + y1) / 2);
  for (let x = x0; x < x1; x++) {
    const isInk = img[(my * cv.width + x) * 4] < 160;
    if (isInk !== prev) runs++;
    prev = isInk;
  }
  return { ink, runs };
}

test("⚠⚠ a hatched rectangle RENDERS as stripes, not as a flat fill", async () => {
  const hatched = await render(await bake(rect({ hatch: "diagonal" })));
  assert.ok(hatched.ink > 200, `the hatch painted almost nothing inside the shape (ink ${hatched.ink})`);
  assert.ok(
    hatched.runs >= 8,
    `a diagonal must read as SEPARATE stripes, not a block — saw ${hatched.runs} transitions`,
  );
});

test("⚠⚠ THE CONTROL — the same rectangle with no hatch renders flat", async () => {
  // Without this, the test above cannot tell a hatch from the shape's own edges.
  const plain = await render(await bake(rect({})));
  assert.equal(plain.ink, 0, `an unhatched fill should carry no ink inside it, saw ${plain.ink} px`);
});

test("⚠ every offered pattern renders — none is a name with an empty cell behind it", async () => {
  // A pattern that ships in the picker and paints nothing is the exact defect
  // shape this repo spent 2026-09-03 pulling out of the register.
  const bad: string[] = [];
  for (const id of HATCH_IDS) {
    const { ink } = await render(await bake(rect({ hatch: id })));
    if (ink < 200) bad.push(`${id} (ink ${ink})`);
  }
  assert.equal(bad.length, 0, `patterns that did not render: ${bad.join(", ")}`);
});

test("⚠ the pattern is REACHABLE — named in the page's own /Pattern resources", async () => {
  // Registering the object is not enough. A name the page does not carry
  // resolves to nothing and the fill paints NOTHING, which looks exactly like a
  // hatch the user never set.
  const out = await bake(rect({ hatch: "cross" }));
  const doc = await PDFDocument.load(out);
  const res = doc.getPage(0).node.Resources();
  const pat = res?.lookup(PDFName.of("Pattern"));
  assert.ok(pat instanceof PDFDict, "the page carries no /Pattern resource dictionary");
  const names = pat.keys().map((k) => k.asString());
  assert.ok(names.length > 0, "the /Pattern dictionary is empty");
  const first = pat.lookup(PDFName.of(names[0].replace(/^\//, "")));
  assert.ok(first instanceof PDFDict || first !== undefined, "the pattern name resolves to nothing");
});

test("⚠ an unhatched shape adds NO pattern resource — the opposite bug", async () => {
  const out = await bake(rect({}));
  const doc = await PDFDocument.load(out);
  const res = doc.getPage(0).node.Resources();
  const pat = res?.lookup(PDFName.of("Pattern"));
  const names = pat instanceof PDFDict ? pat.keys().length : 0;
  assert.equal(names, 0, "a pattern was written for a markup that asked for none");
});

test("⚠⚠ a HOLLOW markup is not hatched — there is no fill to pattern", async () => {
  // `hatch` rides on `fillColor`; hatching a hollow shape would invent ink the
  // user never asked for, and the model's comment says so.
  const { ink } = await render(await bake(rect({ fillColor: null, hatch: "diagonal" })));
  assert.equal(ink, 0, `a hollow rectangle should not be hatched, saw ${ink} ink px`);
});

/**
 * One sample per hatchable type, and a whole-page ink count so the measure does
 * not depend on the shape's box.
 *
 * ⚠⚠ **The EXPORT twin of `render/hatchCanvas.test.ts`.** Both iterate the same
 * `HATCHABLE` list, because on 2026-09-04 the export was wired for three types
 * and the canvas for one — a hatched ellipse exported patterned and rendered
 * solid, and neither instrument could see it: this file only read the PDF, and
 * that file did not exist. *Two self-consistent oracles, one blind spot each.*
 */
function shape(type: string, extra: Record<string, unknown>): Markup {
  const common = { ...BASE, id: `m-${type}`, type, subject: "s", ...extra };
  if (type === "rectangle") return { ...common, x: 40, y: 40, width: 200, height: 120 } as never;
  if (type === "ellipse") return { ...common, cx: 140, cy: 100, rx: 100, ry: 60 } as never;
  return {
    ...common,
    points: [
      { x: 40, y: 40 },
      { x: 240, y: 40 },
      { x: 240, y: 160 },
      { x: 40, y: 160 },
    ],
  } as never;
}

/** Dark pixels over the WHOLE page — shape-agnostic, unlike the boxed count. */
async function pageInk(bytes: Uint8Array): Promise<number> {
  const d = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  const page = await d.getPage(1);
  const vp = page.getViewport({ scale: 2 });
  const cv = createCanvas(vp.width, vp.height);
  const c2d = cv.getContext("2d");
  c2d.fillStyle = "white";
  c2d.fillRect(0, 0, vp.width, vp.height);
  await page.render({ canvas: c2d.canvas as never, canvasContext: c2d as never, viewport: vp }).promise;
  const img = c2d.getImageData(0, 0, cv.width, cv.height).data;
  await d.loadingTask.destroy();
  let n = 0;
  for (let i = 0; i < img.length; i += 4) if (img[i] < 160) n++;
  return n;
}

test("⚠⚠ EVERY hatchable type exports its pattern — the canvas twin's other half", async () => {
  const blind: string[] = [];
  for (const type of HATCHABLE) {
    const on = await pageInk(await bake(shape(type, { hatch: "diagonal" })));
    const off = await pageInk(await bake(shape(type, {})));
    if (on <= off) blind.push(`${type} (${off} → ${on})`);
  }
  assert.equal(blind.length, 0, `types the EXPORT does not hatch: ${blind.join(", ")}`);
});

async function renderImage(bytes: Uint8Array): Promise<{ width: number; height: number; data: Uint8ClampedArray }> {
  const d = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  const page = await d.getPage(1);
  const vp = page.getViewport({ scale: 2 });
  const cv = createCanvas(vp.width, vp.height);
  const c2d = cv.getContext("2d");
  c2d.fillStyle = "white";
  c2d.fillRect(0, 0, vp.width, vp.height);
  await page.render({ canvas: c2d.canvas as never, canvasContext: c2d as never, viewport: vp }).promise;
  const { width, height, data } = c2d.getImageData(0, 0, cv.width, cv.height);
  await d.loadingTask.destroy();
  return { width, height, data };
}

function boxStats(img: { width: number; data: Uint8ClampedArray }, x0: number, y0: number, x1: number, y1: number) {
  let ink = 0;
  let sumR = 0;
  let count = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const r = img.data[(y * img.width + x) * 4];
      if (r < 160) ink++;
      sumR += r;
      count++;
    }
  }
  return { ink, meanR: sumR / Math.max(1, count) };
}

test("area cutout punches holes cleanly out of both built-in and custom hatches", async () => {
  const cutout = [
    [
      { x: 90, y: 70 },
      { x: 190, y: 70 },
      { x: 190, y: 130 },
      { x: 90, y: 130 },
    ],
  ];
  const customHatch = {
    id: "diag-cut",
    name: "Diag45",
    families: [{ angle: 45, origin: [0, 0], delta: [0, 8], dash: [] }],
  };
  for (const extra of [{ hatch: "diagonal" }, { customHatch }]) {
    const img = await renderImage(await bake(shape("area", { ...extra, cutouts: cutout })));
    // Hole interior: PDF x 90..190, y 70..130 -> scale 2 (220 flipped): screen x 200..360, y 200..280
    const hole = boxStats(img, 200, 200, 360, 280);
    // Left ring margin: PDF x 40..90, y 40..160 -> screen x 100..160, y 140..340
    const ring = boxStats(img, 100, 140, 160, 340);
    assert.equal(hole.ink, 0, `expected 0 hatch ink inside cutout, saw ${hole.ink}`);
    assert.ok(ring.ink > 20, `expected hatch ink outside cutout, saw ${ring.ink}`);
  }
});

test("hatch PDF export honors strokeOpacity on both built-in and custom hatches", async () => {
  const customHatch = {
    id: "grid-op",
    name: "Grid",
    families: [{ angle: 0, origin: [0, 0], delta: [0, 6], dash: [] }],
  };
  const baseBox = [100, 140, 460, 340] as const;
  const plain = boxStats(await renderImage(await bake(rect({ fillColor: "#eeeeee" }))), ...baseBox);
  for (const extra of [{ hatch: "cross" }, { customHatch }]) {
    const full = boxStats(await renderImage(await bake(rect({ fillColor: "#eeeeee", strokeOpacity: 1, ...extra }))), ...baseBox);
    const faint = boxStats(await renderImage(await bake(rect({ fillColor: "#eeeeee", strokeOpacity: 0.25, ...extra }))), ...baseBox);
    assert.ok(faint.meanR > full.meanR + 2, `0.25 opacity (${faint.meanR}) should be lighter than 1.0 (${full.meanR})`);
    assert.ok(faint.meanR < plain.meanR - 1, `0.25 opacity (${faint.meanR}) should still darken fill (${plain.meanR})`);
  }
});

test("rotated rectangle customHatch rotates pattern lines with the shape", async () => {
  const horizCustom = {
    id: "h-rot",
    name: "Horiz",
    families: [{ angle: 0, origin: [0, 0], delta: [0, 8], dash: [] }],
  };
  const rotRect = {
    ...BASE,
    id: "rot-r",
    type: "rectangle",
    x: 80,
    y: 60,
    width: 140,
    height: 100,
    rotation: Math.PI / 4,
    customHatch: horizCustom,
    subject: "r",
  } as unknown as Markup;
  const bytes = await bake(rotRect);
  const img = await renderImage(bytes);
  // Sample centered 60x60 box inside the rotated 140x100 shape centered at (150, 110) -> screen (300, 220)
  const center = boxStats(img, 270, 190, 330, 250);
  assert.ok(center.ink > 60, `expected customHatch ink inside rotated shape, saw ${center.ink}`);
  // Horizontal scanline across the center must cross multiple 45-degree rotated stripes!
  let runs = 0;
  let prev = false;
  for (let x = 250; x < 350; x++) {
    const isInk = img.data[(220 * img.width + x) * 4] < 160;
    if (isInk !== prev) runs++;
    prev = isInk;
  }
  assert.ok(runs >= 4, `rotated 0-deg hatch should intersect horizontal scanline repeatedly, saw ${runs} transitions`);
});

test("built-in hatches in /AP annotations align with flattened content export at non-cell-multiple coordinates", async () => {
  const bakeMode = async (m: Markup, markupOutput: "content" | "annotations") => {
    const src = await PDFDocument.create();
    src.addPage([300, 220]);
    const sb = await src.save();
    return exportAnnotatedPdf(sb.buffer.slice(sb.byteOffset, sb.byteOffset + sb.byteLength) as ArrayBuffer, [m], { markupOutput });
  };
  for (const id of ["vertical", "horizontal", "diagonal"] as const) {
    // x: 45, y: 43 are NOT multiples of the hatch cell (6/8 pt), exposing any corner anchoring in /AP streams
    const m = rect({ x: 45, y: 43, width: 180, height: 110, hatch: id, fillColor: "#dddddd", strokeColor: "#000000" });
    const flatImg = await renderImage(await bakeMode(m, "content"));
    const annotImg = await renderImage(await bakeMode(m, "annotations"));
    // Interior sample: PDF x 55..215, y 53..143 -> screen x 110..430, y 154..334
    let mismatches = 0;
    let total = 0;
    for (let y = 160; y < 328; y++) {
      for (let x = 116; x < 424; x++) {
        total++;
        const fInk = flatImg.data[(y * flatImg.width + x) * 4] < 170;
        const aInk = annotImg.data[(y * annotImg.width + x) * 4] < 170;
        if (fInk !== aInk) mismatches++;
      }
    }
    const ratio = mismatches / Math.max(1, total);
    assert.ok(ratio < 0.01, `${id}: /AP hatch drifted from flattened page (${mismatches}/${total} pixels mismatched)`);
  }
});
