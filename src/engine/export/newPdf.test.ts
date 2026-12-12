import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import { PAGE_TEMPLATES, createBlankPdf, orientedSize, type Orientation } from "./newPdf.ts";

/**
 * Blank-PDF creation — **each template's LABEL checked against its numbers.**
 *
 * The same oracle `scalePresets.test.ts` uses, and available for the same
 * reason: every template states its size twice, once as prose a draughtsman
 * reads (`ARCH D — 24 × 36"`) and once in points. Those are independent, so a
 * transposed digit in either shows up. A table of expected widths would have
 * been copied out of the module and would agree with any typo in it.
 *
 * ⚠ Sheet size is not cosmetic here. `createBlankPdf`'s output is opened by the
 * ordinary `openBytes` path, so the page box it writes becomes the canonical
 * space every later measurement, markup coordinate and print tiling is computed
 * against. An ARCH D that is silently 24 × 34 makes every takeoff on that sheet
 * wrong in a way nothing downstream can detect.
 */

const IN = 72;
const MM = 72 / 25.4;

/** Inches or millimetres from a template label: `8.5 × 11"`, `210 × 297 mm`. */
function labelSize(label: string): { w: number; h: number; unit: "in" | "mm" } | null {
  const inch = /([\d.]+)\s*×\s*([\d.]+)"/.exec(label);
  if (inch) return { w: Number(inch[1]), h: Number(inch[2]), unit: "in" };
  const mm = /([\d.]+)\s*×\s*([\d.]+)\s*mm/.exec(label);
  if (mm) return { w: Number(mm[1]), h: Number(mm[2]), unit: "mm" };
  return null;
}

const near = (a: number, b: number, msg: string) =>
  assert.ok(Math.abs(a - b) < 1e-6, `${msg}: got ${a}, want ${b}`);

test("⚠⚠ EVERY template's dimensions match the size printed in its own label", () => {
  let checked = 0;
  for (const t of PAGE_TEMPLATES) {
    const parsed = labelSize(t.label);
    assert.ok(parsed, `unparseable template label: "${t.label}"`);
    const k = parsed.unit === "in" ? IN : MM;
    near(t.width, parsed.w * k, `${t.id} width (label says ${parsed.w}${parsed.unit})`);
    near(t.height, parsed.h * k, `${t.id} height (label says ${parsed.h}${parsed.unit})`);
    checked++;
  }
  // Suspect the probe: a parser matching nothing would make this vacuous.
  assert.equal(checked, PAGE_TEMPLATES.length, `only parsed ${checked}/${PAGE_TEMPLATES.length} labels`);
  assert.ok(PAGE_TEMPLATES.length >= 12, `only ${PAGE_TEMPLATES.length} templates`);
});

test("⚠⚠ every template is stored PORTRAIT — orientedSize relies on it", () => {
  // The module's own contract, in `newPdf.ts`'s header — "Templates store their PORTRAIT
  // dimensions (width ≤ height); orientation swaps them." A template entered landscape would
  // come out of `orientedSize` rotated the wrong way for both orientations.
  for (const t of PAGE_TEMPLATES) {
    assert.ok(t.width <= t.height, `${t.id} is stored landscape (${t.width} × ${t.height})`);
    assert.ok(t.width > 0 && Number.isFinite(t.width), `${t.id} has a bad width`);
    assert.ok(t.height > 0 && Number.isFinite(t.height), `${t.id} has a bad height`);
  }
});

test("⚠ template ids and labels are unique — a duplicate id makes one unreachable", () => {
  const ids = PAGE_TEMPLATES.map((t) => t.id);
  const labels = PAGE_TEMPLATES.map((t) => t.label);
  assert.equal(new Set(ids).size, ids.length, "duplicate template id");
  assert.equal(new Set(labels).size, labels.length, "duplicate template label");
});

test("⚠⚠ orientedSize SWEEP: portrait keeps w ≤ h, landscape is exactly the swap", () => {
  for (const t of PAGE_TEMPLATES) {
    const p = orientedSize(t, "portrait");
    const l = orientedSize(t, "landscape");
    assert.ok(p.width <= p.height, `${t.id} portrait came out landscape`);
    assert.ok(l.width >= l.height, `${t.id} landscape came out portrait`);
    // The two must be each other transposed — not independently computed.
    near(l.width, p.height, `${t.id} landscape width should be portrait height`);
    near(l.height, p.width, `${t.id} landscape height should be portrait width`);
    // And the AREA is preserved: rotating a sheet cannot resize it.
    near(p.width * p.height, l.width * l.height, `${t.id} changed area under rotation`);
  }
});

test("⚠ orientedSize NORMALISES — a template handed in landscape still orients correctly", () => {
  // It takes min/max rather than trusting the field order, which is what makes
  // the portrait invariant above a check rather than a load-bearing assumption.
  const flipped = { id: "x", label: "x", width: 1000, height: 500 };
  assert.deepEqual(orientedSize(flipped, "portrait"), { width: 500, height: 1000 });
  assert.deepEqual(orientedSize(flipped, "landscape"), { width: 1000, height: 500 });
});

test("⚠⚠ createBlankPdf writes the size it was given — read back through pdf-lib", async () => {
  // Round-trip rather than trusting the call: the page box is what every later
  // measurement is computed against.
  /**
   * ⚠ Selected by ID, not by INDEX. This read `PAGE_TEMPLATES[0]`, `[8]` and
   * `[3]`, and when the list was unified with print's `MEDIA` (adding A1/A0
   * above ARCH) index 8 stopped being ARCH D and became ARCH C. The test would
   * have gone on passing while quietly exercising a different sheet — a check
   * that still runs but no longer measures what it was written to measure.
   */
  const pick = ["letter", "arch-d", "a4"].map((id) => {
    const t = PAGE_TEMPLATES.find((x) => x.id === id);
    assert.ok(t, `template "${id}" is missing from PAGE_TEMPLATES`);
    return t;
  });
  for (const t of pick) {
    for (const o of ["portrait", "landscape"] as Orientation[]) {
      const { width, height } = orientedSize(t, o);
      const bytes = await createBlankPdf({ width, height, pageCount: 2 });
      const doc = await PDFDocument.load(bytes);
      assert.equal(doc.getPageCount(), 2, `${t.id}/${o} page count`);
      for (const page of doc.getPages()) {
        const s = page.getSize();
        near(s.width, width, `${t.id}/${o} width survived the round trip`);
        near(s.height, height, `${t.id}/${o} height survived the round trip`);
      }
    }
  }
});

test("⚠ a fractional page count FLOORS — 2.9 pages is 2, never 3 and never a throw", async () => {
  for (const [asked, want] of [[1, 1], [2.9, 2], [5, 5], [7.0001, 7]] as const) {
    const bytes = await createBlankPdf({ width: 200, height: 300, pageCount: asked });
    const doc = await PDFDocument.load(bytes);
    assert.equal(doc.getPageCount(), want, `pageCount ${asked} should produce ${want} pages`);
  }
});

/**
 * ⚠⚠ **A DELIBERATE GAP, recorded rather than faked.**
 *
 * `createBlankPdf` clamps `pageCount` to at least 1 (`Math.max(1, …)`), and
 * **this harness cannot verify that clamp.** Measured 2026-08-05: build a
 * document with zero pages, save it, and `PDFDocument.load(...).getPageCount()`
 * returns **1** — pdf-lib materialises a page on load. Deleting the clamp
 * therefore leaves every assertion in this file green.
 *
 * That was found by mutation-testing this file, not by reading it: the first
 * version of the test above asserted `0 → 1 page` and passed with the clamp
 * removed. It was measuring pdf-lib's normalisation, not the module's guard —
 * a vacuous assertion that looked like coverage.
 *
 * The clamp is still worth keeping: pdf-lib papering over a 0-page document
 * says nothing about Acrobat or Revu, which are the readers that matter, and a
 * page tree with `/Count 0` is what they would be handed. Verifying it needs a
 * second PDF parser — the raw bytes are no help, because pdf-lib writes object
 * streams by default and `/Count` is inside the compressed stream.
 *
 * The test below pins what IS observable — that a non-positive count does not
 * throw and still yields a usable document — so the guard is not completely
 * unwatched, and says plainly that the clamp itself is not.
 */
test("⚠ a non-positive page count still yields a loadable document (the clamp itself is UNVERIFIABLE here)", async () => {
  for (const asked of [0, -3, Number.NaN]) {
    const bytes = await createBlankPdf({ width: 200, height: 300, pageCount: asked });
    await assert.doesNotReject(() => PDFDocument.load(bytes), `pageCount ${asked} produced an unloadable PDF`);
  }
  // ⚠ Do NOT add `assert.equal(getPageCount(), 1)` here. It passes with the
  // clamp deleted — see the note above.
});

test("⚠ the bytes are a real, loadable PDF — not merely a non-empty buffer", async () => {
  const bytes = await createBlankPdf({ width: 612, height: 792, pageCount: 1 });
  assert.ok(bytes.byteLength > 100, `suspiciously small: ${bytes.byteLength} bytes`);
  assert.equal(new TextDecoder().decode(bytes.slice(0, 5)), "%PDF-", "missing the PDF header");
  await assert.doesNotReject(() => PDFDocument.load(bytes), "the output does not parse as a PDF");
});
