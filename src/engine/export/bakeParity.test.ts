import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createCanvas } from "@napi-rs/canvas";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { markupsFromAnnots } from "../import/pdfAnnotImport.ts";
import { enrichAnnot, readAnnotDicts } from "../import/annotDicts.ts";
import { exportAnnotatedPdf } from "./exportPdf.ts";
import { EMPTY_DOC_FLAGS } from "../flags/flags.ts";
import type { Markup } from "../scene/markup.ts";
import { fixtureAbsent, BB_TEST } from "../testing/fixtures.ts";

/** ⚠ SKIPPED, never passed, when the gitignored fixture is absent — `engine/testing/fixtures.ts`. */
const NO_BB = fixtureAbsent(BB_TEST);

/**
 * **Does the SAVED annotation look like the BAKE?** They are drawn by one
 * function, so they had better.
 *
 * ⚠⚠ **`pdfAnnots.ts`'s own header claims they cannot drift** — *"the
 * annotation, the flattened content and the on-screen canvas all come from one
 * draw path"*. The draw path is shared; the **clip** is not. An annotation's
 * appearance is a Form XObject whose `/BBox` is `markupBounds` inflated by
 * `padFor`, and a viewer clips the appearance to it. Anything drawn outside is
 * simply gone from the file.
 *
 * Rasterising the 72 real markups of `BB_test.pdf` twice — once as
 * annotations, once baked into page content — and comparing pixels found **34
 * of 72 differing**, including:
 *
 * | markup | what the saved annotation actually contained |
 * |---|---|
 * | **arrow** | a plain line. **No head at all.** |
 * | **length** | no end ticks — the defect fixed in the bake a day earlier, still here because the tick was DRAWN and then clipped |
 * | **count** | a small square: the middle 10 pt of an 18 pt disc |
 * | **revision cloud** | a ring of disconnected specks; the scallops bulge outward and every one was clipped |
 *
 * `markupOutput: "annotations"` is the DEFAULT, so that is what a saved file
 * normally contains. `cloudRevu.test.ts` measures cloud scallops against Revu's
 * bytes and `arrowHeadRevu.test.ts` measures the head at 7.8× the stroke — both
 * were measuring ink the appearance stream then threw away, because both read
 * the content stream rather than the rendered result.
 *
 * ⚠ `decorationReach` in `pdfAnnots.ts` is the fix: `padFor` now covers what a
 * markup DRAWS, not just how thick its stroke is.
 *
 * ⚠⚠ **What this file does NOT claim.** After the fix some markups still differ
 * by a few hundred antialiased pixels. That is consistent with sub-pixel
 * rasterisation — an appearance goes through a Form XObject with its own matrix,
 * the bake draws straight onto the page — but **it has not been verified**, and
 * it is recorded as untriaged rather than dressed up as noise. The ceilings
 * below pin it so a re-clip (which was 5–50× larger) fails loudly while ordinary
 * rounding does not.
 *
 * ⚠ The live count is PRINTED by the last test rather than written here. A
 * number in prose is right on the day it is typed and silently wrong after —
 * this repo has corrected four of those in a week.
 */

const require = createRequire(import.meta.url);
const SCALE = 1.5;

/** Types whose whole decoration used to be clipped away — these must be CLEAN. */
const MUST_MATCH = new Set(["arrow", "length", "polylength", "count", "polyline", "note", "flag"]);

/**
 * Measured ceilings for the rest, in differing pixels at `SCALE`.
 *
 * ⚠ A ceiling is not a pass. Every entry here is a difference nobody has
 * explained; they are bounded so a regression is visible, not blessed. The four
 * classes above were 351–1555 px before the fix, so any real re-clip clears
 * these by a wide margin.
 */
const CEILING: Record<string, number> = {
  line: 1300, rectangle: 700, text: 450, area: 400,
  callout: 350, polygon: 300, pen: 250, ellipse: 150,
};

async function importAll(bytes: Uint8Array): Promise<Markup[]> {
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  const dicts = await readAnnotDicts(ab).catch(() => new Map());
  const out: Markup[] = [];
  let n = 0;
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const raw = await page.getAnnotations({ intent: "display" });
    const view = page.view as number[];
    const annots = raw.map((a: Record<string, unknown>) =>
      enrichAnnot(a, a.id ? dicts.get(a.id as string) : undefined));
    const { markups } = markupsFromAnnots(annots as never, i - 1, {
      geometry: { box: { x0: view[0], y0: view[1], x1: view[2], y1: view[3] }, rotate: 0 },
      newId: () => `m${n++}`,
      layerId: null,
    });
    out.push(...markups);
  }
  await doc.loadingTask.destroy();
  return out;
}

interface Raster { data: Uint8ClampedArray; w: number; h: number }

async function raster(bytes: Uint8Array, pageNum: number): Promise<Raster> {
  const doc = await pdfjs.getDocument({
    data: bytes.slice(),
    standardFontDataUrl: require.resolve("pdfjs-dist/package.json").replace("package.json", "standard_fonts/"),
  }).promise;
  const page = await doc.getPage(pageNum);
  const vp = page.getViewport({ scale: SCALE });
  const canvas = createCanvas(Math.ceil(vp.width), Math.ceil(vp.height));
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  // ⚠ `print` intent, because that is the state a saved drawing is judged in —
  // and it is what makes the annotation's /F Print flag matter.
  await page.render({ canvas: ctx.canvas as never, canvasContext: ctx as never, viewport: vp, intent: "print" }).promise;
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  await doc.loadingTask.destroy();
  return { data: img.data as unknown as Uint8ClampedArray, w: canvas.width, h: canvas.height };
}

/** Pixels differing by more than a hair, to keep antialiasing from dominating. */
function differingPixels(a: Raster, b: Raster): { count: number; worst: number } {
  assert.equal(a.w, b.w, "the two renders are different sizes");
  assert.equal(a.h, b.h, "the two renders are different sizes");
  let count = 0, worst = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    const d = Math.max(
      Math.abs(a.data[i] - b.data[i]),
      Math.abs(a.data[i + 1] - b.data[i + 1]),
      Math.abs(a.data[i + 2] - b.data[i + 2]),
    );
    if (d > 24) { count++; if (d > worst) worst = d; }
  }
  return { count, worst };
}

let measured: { m: Markup; count: number; worst: number }[] | null = null;

/**
 * Every markup exported ALONE, both ways, and compared.
 *
 * ⚠ One at a time on purpose. Exporting all 72 together and diffing whole pages
 * says only "something differs somewhere"; per markup, the answer names the type
 * and the failure is actionable. It costs 72 export pairs and 144 renders, which
 * is why the result is cached across the tests below.
 */
async function measure() {
  if (measured) return measured;
  const base = new Uint8Array(readFileSync(BB_TEST));
  const markups = await importAll(base);
  const ab = () => base.buffer.slice(base.byteOffset, base.byteOffset + base.byteLength) as ArrayBuffer;
  const opts = { flags: EMPTY_DOC_FLAGS, links: { places: [], hyperlinks: [] }, spaces: { spaces: [] } };
  const out: { m: Markup; count: number; worst: number }[] = [];
  for (const m of markups) {
    const asAnnot = await exportAnnotatedPdf(ab(), [m], { ...opts, markupOutput: "annotations" });
    const asBake = await exportAnnotatedPdf(ab(), [m], { ...opts, markupOutput: "content" });
    const d = differingPixels(await raster(asAnnot, m.page + 1), await raster(asBake, m.page + 1));
    out.push({ m, ...d });
  }
  measured = out;
  return out;
}

test("⚠ the comparison is not vacuous — both paths really draw the markup", { skip: NO_BB }, async () => {
  /**
   * The failure that would make every assertion below meaningless: if one
   * export drew nothing, or both drew nothing, the rasters would match
   * perfectly and this file would report parity on an empty page.
   *
   * So: exporting a markup must CHANGE the page against a no-markup baseline,
   * on both paths.
   */
  const base = new Uint8Array(readFileSync(BB_TEST));
  const markups = await importAll(base);
  const arrow = markups.find((m) => m.type === "arrow") ?? markups[0];
  const opts = { flags: EMPTY_DOC_FLAGS, links: { places: [], hyperlinks: [] }, spaces: { spaces: [] } };
  /**
   * ⚠ On a BLANK page, not on the fixture.
   *
   * The first version of this used the fixture with no markups as the baseline
   * and reported "annotations drew nothing for an arrow" — because that baseline
   * still carries Revu's ORIGINAL arrow annotation in the same place, and our
   * redraw lands on top of it. A check whose control already contains the thing
   * it is looking for measures nothing, which is the exact fault it exists to
   * catch, one level up.
   */
  const { PDFDocument } = await import("pdf-lib");
  const blankDoc = await PDFDocument.create();
  blankDoc.addPage([800, 800]);
  const blankBytes = await blankDoc.save();
  const blank = () =>
    blankBytes.buffer.slice(blankBytes.byteOffset, blankBytes.byteOffset + blankBytes.byteLength) as ArrayBuffer;
  const onPage0 = { ...arrow, page: 0 } as Markup;
  const empty = await raster(await exportAnnotatedPdf(blank(), [], { ...opts, markupOutput: "content" }), 1);
  for (const mode of ["annotations", "content"] as const) {
    const one = await raster(await exportAnnotatedPdf(blank(), [onPage0], { ...opts, markupOutput: mode }), 1);
    assert.ok(
      differingPixels(empty, one).count > 100,
      `${mode} drew nothing for a ${arrow.type} — every parity check here would be vacuous`,
    );
  }
});

test("⚠⚠ the four clipped-away decorations are BACK — arrowhead, ticks, count disc, cloud", { skip: NO_BB }, async () => {
  /**
   * The regression that matters. Each of these was drawn and then clipped out of
   * the appearance stream entirely, so the saved file contained a headless
   * arrow, a tickless dimension, a square count and a cloud made of specks.
   */
  const bad = (await measure())
    .filter(({ m }) => MUST_MATCH.has(m.type) || m.lineStyle === "cloud")
    .filter(({ count }) => count > 40)
    .map(({ m, count, worst }) => `${m.type}${m.lineStyle === "cloud" ? "(cloud)" : ""}: ${count}px worst=${worst}`);
  assert.deepEqual(
    bad,
    [],
    `the saved annotation no longer matches the bake — decoration is being clipped again:\n  ${bad.join("\n  ")}`,
  );
});

test("⚠ …and the arrowhead case specifically, by name", { skip: NO_BB }, async () => {
  // Pinned separately because it is the one with no partial failure mode: an
  // arrow either has a head in the saved file or it is a line.
  const arrows = (await measure()).filter(({ m }) => m.type === "arrow");
  assert.ok(arrows.length >= 1, "no arrow in the fixture — this check is vacuous");
  for (const a of arrows) {
    assert.equal(a.count, 0, `a saved arrow differs from its bake by ${a.count}px — check the head`);
  }
});

test("⚠ everything else stays within its measured ceiling — bounded, not blessed", { skip: NO_BB }, async () => {
  /**
   * ⚠⚠ These are UNEXPLAINED differences, not approved ones. The likely cause
   * is sub-pixel rasterisation (a Form XObject carries its own matrix; the bake
   * draws straight onto the page), but that has not been verified and saying so
   * is the point. The ceilings are ~2× the measured values, which leaves a
   * re-clip — 5 to 50× larger — failing loudly.
   */
  const over = (await measure())
    .filter(({ m }) => CEILING[m.type] !== undefined)
    .filter(({ m, count }) => count > CEILING[m.type])
    .map(({ m, count, worst }) => `${m.type}: ${count}px (ceiling ${CEILING[m.type]}) worst=${worst}`);
  assert.deepEqual(over, [], `beyond the measured ceiling:\n  ${over.join("\n  ")}`);
});

test("⚠ every CEILING entry is still needed — a dead ceiling reads like a live one", { skip: NO_BB }, async (t) => {
  // The allow-list discipline this repo has paid for repeatedly: an entry whose
  // type no longer differs at all should be deleted, not left looking considered.
  const all = await measure();
  const dead = Object.keys(CEILING).filter(
    (t) => !all.some(({ m, count }) => m.type === t && count > 40),
  );
  assert.deepEqual(dead, [], `these types now match cleanly — delete their ceilings: ${dead.join(", ")}`);

  // The live tally, so nobody has to trust a number in a comment.
  const differing = all.filter(({ count }) => count > 40);
  t.diagnostic(`${differing.length} of ${all.length} markups still differ beyond 40px — UNTRIAGED, bounded by CEILING`);
  const byType = new Map<string, number>();
  for (const { m } of differing) byType.set(m.type, (byType.get(m.type) ?? 0) + 1);
  t.diagnostic(`  ${[...byType].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}:${v}`).join(" ")}`);
});
