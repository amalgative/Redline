import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, StandardFonts } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { exportAnnotatedPdf } from "../export/exportPdf.ts";
import { deepText } from "../testing/deepText.ts";
import { DEFAULT_WATERMARK, type WatermarkConfig } from "./watermark.ts";

/**
 * The watermark reaching the EXPORTED FILE.
 *
 * ## ⚠⚠ THE ORACLE IS THE ARTEFACT, NOT THE PAPERWORK
 *
 * "The export ran without throwing" would pass with the draw deleted. So every
 * assertion below reads the mark back out of the produced bytes, and the
 * placement tests check WHERE it landed — a watermark stamped off the sheet is
 * as absent as one never drawn, and only a position check can tell them apart.
 *
 * ## ⚠ TWO INSTRUMENTS, POINTED DIFFERENTLY — on purpose
 *
 * · **pdf.js `getTextContent`** reads the LIVE page content. It proves the mark
 *   is on the page a reader will see, and hands back the text matrix, so
 *   position and rotation are measurable rather than assumed.
 * · **`deepText`** reads every stream and dictionary in the file, orphans
 *   included. It proves the bytes are there at all.
 *
 * They fail differently: pdf.js would miss a mark left in an unreferenced
 * object, and `deepText` would report a mark drawn a mile off the page as
 * present. Neither alone answers "is it on the page".
 */

/**
 * ⚠ Helvetica's cap-to-size ratio, near enough. This is a TOLERANCE-scale
 * check — the naive placement misses by ~140pt on this sheet — so a few points
 * of glyph-height error cannot flip the verdict either way.
 */
const GLYPH_HEIGHT_RATIO = 0.7;

/** Rough advance width for the standard font, good to a few percent. */
const font_widthOf = (s: string, size: number) => s.length * size * 0.6;

const PAGE_W = 612;
const PAGE_H = 792;

async function blank(pages = 1): Promise<ArrayBuffer> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) doc.addPage([PAGE_W, PAGE_H]);
  const u8 = await doc.save();
  return u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength) as ArrayBuffer;
}

const mark = (over: Partial<WatermarkConfig> = {}): WatermarkConfig => ({
  ...DEFAULT_WATERMARK,
  text: "DRAFT",
  ...over,
});

/** Live text runs on a page of the exported file, with their text matrices. */
async function runsOn(bytes: Uint8Array, pageIndex = 0) {
  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  const page = await doc.getPage(pageIndex + 1);
  const tc = await page.getTextContent();
  const runs = (tc.items as unknown as { str?: string; transform?: number[] }[])
    .filter((i) => typeof i.str === "string" && Array.isArray(i.transform))
    .map((i) => ({ str: i.str as string, transform: i.transform as number[] }));
  await doc.loadingTask.destroy();
  return runs;
}

/* ── it reaches the file at all ───────────────────────────────────────────── */

test("⚠⚠ the watermark is in the EXPORTED bytes, and pdf.js sees it as live page text", async () => {
  const out = await exportAnnotatedPdf(await blank(), [], { watermark: mark() });

  const inBytes = await deepText(out);
  assert.match(inBytes, /DRAFT/, "the mark is not in the file's bytes at all");

  const runs = await runsOn(out);
  assert.ok(
    runs.some((r) => r.str.includes("DRAFT")),
    `pdf.js sees no DRAFT in the live page content: ${JSON.stringify(runs.map((r) => r.str))}`,
  );
});

test("⚠ THE CONTROL: no watermark configured, no mark in the file", async () => {
  /**
   * ⚠ Without this, every test above passes against an export that stamps DRAFT
   * unconditionally — and the feature would be a defect rather than a feature.
   */
  const out = await exportAnnotatedPdf(await blank(), []);
  assert.doesNotMatch(await deepText(out), /DRAFT/);
  assert.equal((await runsOn(out)).some((r) => r.str.includes("DRAFT")), false);
});

test("⚠ empty text is not drawn — an empty Tj must not reach the stream", async () => {
  const out = await exportAnnotatedPdf(await blank(), [], { watermark: mark({ text: "   " }) });
  assert.equal((await runsOn(out)).some((r) => r.str.trim().length > 0), false);
});

/* ── WHERE it landed — the half a presence check cannot see ───────────────── */

test("⚠⚠⚠ the mark is CENTRED on the sheet — a presence check cannot tell centred from off-page", async () => {
  const out = await exportAnnotatedPdf(await blank(), [], { watermark: mark({ rotation: 0 }) });
  const run = (await runsOn(out)).find((r) => r.str.includes("DRAFT"));
  assert.ok(run, "no DRAFT run");

  /**
   * pdf.js hands back `[a, b, c, d, e, f]`; `e, f` are the run's origin in page
   * space. The origin is the BASELINE START, so it sits left of and below the
   * centre by half the string — which is exactly what `watermarkOrigin` computed
   * and what makes the centre land right.
   */
  const [, , , , x, y] = run!.transform;
  assert.ok(x > 0 && x < PAGE_W, `x off the sheet: ${x}`);
  assert.ok(y > 0 && y < PAGE_H, `y off the sheet: ${y}`);
  // The baseline origin of a centred horizontal string sits below the midpoint
  // by half the glyph height, and left of it by half the width.
  assert.ok(x < PAGE_W / 2, `origin should be left of centre, got ${x}`);
  assert.ok(Math.abs(y - PAGE_H / 2) < PAGE_H / 4, `y should be near mid-page, got ${y}`);
});

test("⚠⚠ a 45° mark is actually ROTATED in the output, not just placed differently", async () => {
  /**
   * The rotation could be dropped on the floor between the config and the
   * content stream and every position assertion above would still pass. The text
   * matrix is where it becomes visible: an unrotated run has `b === 0`.
   */
  const out = await exportAnnotatedPdf(await blank(), [], { watermark: mark({ rotation: 45 }) });
  const run = (await runsOn(out)).find((r) => r.str.includes("DRAFT"));
  assert.ok(run, "no DRAFT run");
  const [a, b] = run!.transform;
  assert.ok(Math.abs(b) > 1, `the run is not rotated — b = ${b}`);
  assert.ok(Math.abs(a - b) < 1e-3, `45° should give equal a and b, got a=${a} b=${b}`);
});

test("⚠ the CONTROL for rotation: 0° really does come back unrotated", async () => {
  const out = await exportAnnotatedPdf(await blank(), [], { watermark: mark({ rotation: 0 }) });
  const run = (await runsOn(out)).find((r) => r.str.includes("DRAFT"));
  const [, b] = run!.transform;
  assert.ok(Math.abs(b) < 1e-6, `0° should be unrotated, got b = ${b}`);
});

test("⚠⚠⚠ a 45° mark is centred TOO — the 0° check above cannot see a geometry regression", async () => {
  /**
   * ⚠⚠ **FOUND BY PREDICTING A MUTATION'S BLAST RADIUS BEFORE RUNNING IT.**
   * The centring test above uses `rotation: 0`, and at 0° the NAIVE placement
   * (`x = cx - w/2`) is correct. So replacing `watermarkOrigin` with the naive
   * version killed four geometry tests and **nothing in this file** — this
   * suite could not see a geometry regression at all, because its only position
   * assertion was at the one angle where the bug does not show.
   *
   * ▶ The export oracle had the same blind spot as the defect. This closes it at
   * the angle the feature actually ships at.
   */
  const out = await exportAnnotatedPdf(await blank(), [], { watermark: mark({ rotation: 45 }) });
  const run = (await runsOn(out)).find((r) => r.str.includes("DRAFT"));
  assert.ok(run, "no DRAFT run");
  const [a, b, , , x, y] = run!.transform;

  /**
   * Rebuild the centre from what pdf.js reports, independently of the
   * implementation: the glyph scale is |(a, b)|, the baseline direction is
   * (a, b) normalised, and the perpendicular is (-sin, cos).
   */
  const scale = Math.hypot(a, b);
  const cos = a / scale;
  const sin = b / scale;
  const w = font_widthOf(run!.str, scale);
  const h = scale * GLYPH_HEIGHT_RATIO;
  const cx = x + (w / 2) * cos - (h / 2) * sin;
  const cy = y + (w / 2) * sin + (h / 2) * cos;

  // Generous: the point is off-page-by-140pt, not sub-point precision.
  assert.ok(Math.abs(cx - PAGE_W / 2) < 60, `x centre off by ${(cx - PAGE_W / 2).toFixed(1)}pt`);
  assert.ok(Math.abs(cy - PAGE_H / 2) < 60, `y centre off by ${(cy - PAGE_H / 2).toFixed(1)}pt`);
});

/* ── the page range ───────────────────────────────────────────────────────── */

test("⚠⚠ a page range marks the pages it names and LEAVES THE OTHERS ALONE", async () => {
  /**
   * ⚠ The second half is the one that catches a range ignored entirely — a
   * watermark on every page passes "page 0 has it" perfectly.
   */
  const out = await exportAnnotatedPdf(await blank(2), [], { watermark: mark({ pages: [0] }) });
  assert.ok((await runsOn(out, 0)).some((r) => r.str.includes("DRAFT")), "page 0 should be marked");
  assert.equal(
    (await runsOn(out, 1)).some((r) => r.str.includes("DRAFT")),
    false,
    "page 1 was marked and should not have been",
  );
});

test("⚠ no range means EVERY page", async () => {
  const out = await exportAnnotatedPdf(await blank(2), [], { watermark: mark() });
  for (const i of [0, 1]) {
    assert.ok((await runsOn(out, i)).some((r) => r.str.includes("DRAFT")), `page ${i} unmarked`);
  }
});

/* ── behind: the mark UNDER the page's own content ────────────────────────── */

/**
 * A page with its own text, so "under" has something to be under.
 *
 * ⚠⚠ **A blank page cannot test z-order at all.** With nothing else on the sheet
 * the mark is both first and last, and every ordering assertion below passes
 * against an implementation that ignores `behind` entirely. The page content is
 * the control surface, not scenery.
 */
async function pageWithText(text = "PAGECONTENT"): Promise<ArrayBuffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  doc.addPage([PAGE_W, PAGE_H]).drawText(text, { x: 40, y: 400, size: 14, font });
  const u8 = await doc.save();
  return u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength) as ArrayBuffer;
}

test("⚠⚠⚠ `behind` puts the mark BEFORE the page's own content — which is what UNDER means", async () => {
  /**
   * ⚠⚠ **THE ORACLE IS RUN ORDER, NOT PRESENCE.** A background that rendered
   * OVER the page is present, live, centred and rotated — it passes every check
   * in this file above this line. In a content stream drawing order IS z-order
   * (§7.8.2 concatenates `/Contents` entries in array order), so the only thing
   * that distinguishes under from over is which is drawn first.
   */
  const out = await exportAnnotatedPdf(await pageWithText(), [], {
    watermark: mark({ behind: true }),
  });
  const strs = (await runsOn(out)).map((r) => r.str);
  const mk = strs.findIndex((t) => t.includes("DRAFT"));
  const pg = strs.findIndex((t) => t.includes("PAGECONTENT"));
  assert.ok(mk >= 0, `no mark in the output: ${JSON.stringify(strs)}`);
  assert.ok(pg >= 0, `the page lost its own content: ${JSON.stringify(strs)}`);
  assert.ok(mk < pg, `the mark is drawn AFTER the page content — that is OVER, not under: ${JSON.stringify(strs)}`);
});

test("⚠⚠ THE CONTROL: without `behind`, the mark comes AFTER — the two orders are distinguishable", async () => {
  /**
   * ⚠ Without this, the test above passes against a build that puts EVERYTHING
   * before the page content, or one where pdf.js happens to report text in an
   * order unrelated to the stream. It proves the oracle can produce both answers.
   */
  const out = await exportAnnotatedPdf(await pageWithText(), [], { watermark: mark() });
  const strs = (await runsOn(out)).map((r) => r.str);
  const mk = strs.findIndex((t) => t.includes("DRAFT"));
  const pg = strs.findIndex((t) => t.includes("PAGECONTENT"));
  assert.ok(mk > pg, `over-page mark should come after the content: ${JSON.stringify(strs)}`);
});

test("⚠ `behind` keeps the page's own content intact — a background must not eat the sheet", async () => {
  /**
   * The failure this guards: prepending to `/Contents` by REPLACING the array
   * rather than extending it. The mark would be perfectly placed and the drawing
   * would be gone — and the "is the mark under" check above would still pass.
   */
  const out = await exportAnnotatedPdf(await pageWithText("KEEPME"), [], {
    watermark: mark({ behind: true }),
  });
  assert.ok((await runsOn(out)).some((r) => r.str.includes("KEEPME")), "the page's own text was lost");
});

test("⚠ a behind mark is still centred and rotated — the geometry is shared, not re-derived", async () => {
  const out = await exportAnnotatedPdf(await pageWithText(), [], {
    watermark: mark({ behind: true, rotation: 45 }),
  });
  const run = (await runsOn(out)).find((r) => r.str.includes("DRAFT"));
  assert.ok(run, "no mark");
  const [a, b] = run!.transform;
  assert.ok(Math.abs(b) > 1, `the behind mark is not rotated — b = ${b}`);
  assert.ok(Math.abs(a - b) < 1e-3, `45° should give equal a and b, got a=${a} b=${b}`);
});

test("⚠ behind honours the page range, and leaves the others alone", async () => {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const t of ["P0", "P1"]) doc.addPage([PAGE_W, PAGE_H]).drawText(t, { x: 40, y: 400, size: 14, font });
  const u8 = await doc.save();
  const src = u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength) as ArrayBuffer;

  const out = await exportAnnotatedPdf(src, [], { watermark: mark({ behind: true, pages: [0] }) });
  assert.ok((await runsOn(out, 0)).some((r) => r.str.includes("DRAFT")), "page 0 unmarked");
  assert.equal((await runsOn(out, 1)).some((r) => r.str.includes("DRAFT")), false, "page 1 was marked");
});
