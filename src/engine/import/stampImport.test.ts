import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, PDFName, PDFString } from "pdf-lib";
import {
  STAMP_RASTER_SCALE,
  attachCustomCountSymbols,
  importAppearanceAnnots,
  isAppearanceOnly,
  type PdfRasterizer,
} from "./stampImport.ts";
import type { RawAnnot } from "./pdfAnnotImport.ts";
import type { Markup } from "../scene/markup.ts";
import type { PdfBox, Quarter } from "../export/pageTransform.ts";

/**
 * Importing appearance-only annotations (Stamps, Revu "Custom" count symbols).
 *
 * ## Why the failure modes here are all silent
 *
 * Every branch in this module is a **skip**: an appearance that cannot be
 * extracted, a rasterizer that returns null, a degenerate `/Rect`. Each one
 * leaves the annotation as passthrough — still drawn by pdf.js, just not
 * selectable — which is the correct degrade and is indistinguishable from
 * "there was nothing to import". So a bug that skips everything looks exactly
 * like a file with no stamps.
 *
 * ⚠⚠ **`consumed` is the dangerous half.** The caller hides exactly those
 * pdf.js ids from the page raster. Report an id we did NOT replace and the
 * stamp vanishes from the sheet; fail to report one we DID and it draws twice,
 * once from the `/AP` and once from our bitmap. Both are silent, and the second
 * only shows as a slightly bolder stamp. So `consumed` is asserted against the
 * markups actually produced on every path, not merely counted.
 *
 * ⚠ The rasterizer is INJECTED (the module's own docstring says so), which is
 * what lets this run with no canvas and no pdf.js. `appearanceAsPdf` is not
 * injected, so the fixtures below are real PDFs carrying a real `/AP` form —
 * verified to reach it before this file was written.
 */

const RECT: [number, number, number, number] = [300, 300, 420, 360];

/** A PDF whose annotations are as named, each with a real `/AP` form. */
async function stampPdf(
  specs: { nm: string; subtype: string; rect?: [number, number, number, number]; ap?: boolean; subject?: string; title?: string }[],
): Promise<ArrayBuffer> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  const ctx = doc.context;
  const annots = specs.map((s) => {
    const dict: Record<string, unknown> = {
      Type: "Annot", Subtype: s.subtype, Rect: s.rect ?? RECT,
      NM: PDFString.of(s.nm), F: 4,
    };
    if (s.subject) dict.Subj = PDFString.of(s.subject);
    if (s.title) dict.T = PDFString.of(s.title);
    if (s.ap !== false) {
      dict.AP = ctx.obj({
        N: ctx.register(
          ctx.stream("1 0 0 RG 2 w 0 0 60 30 re S", {
            Type: "XObject", Subtype: "Form", BBox: [0, 0, 60, 30], Resources: ctx.obj({}),
          } as never),
        ),
      });
    }
    return ctx.register(ctx.obj(dict as never));
  });
  page.node.set(PDFName.of("Annots"), ctx.obj(annots));
  const b = await doc.save();
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
}

const raw = (o: Partial<RawAnnot>): RawAnnot => ({ subtype: "Stamp", ...o } as RawAnnot);

/** A rasterizer that always succeeds, recording what it was asked for. */
function okRaster(): PdfRasterizer & { calls: { w: number; h: number; scale: number }[] } {
  const calls: { w: number; h: number; scale: number }[] = [];
  const fn = (async (_pdf, w, h, scale) => {
    calls.push({ w, h, scale });
    return `data:image/png;base64,AAAA`;
  }) as PdfRasterizer & { calls: typeof calls };
  fn.calls = calls;
  return fn;
}

const nullRaster: PdfRasterizer = async () => null;
const throwRaster: PdfRasterizer = async () => {
  throw new Error("canvas exploded");
};

test("⚠ isAppearanceOnly is exactly the Stamp subtype — everything else has a model", () => {
  assert.equal(isAppearanceOnly("Stamp"), true);
  for (const s of ["Square", "Polygon", "FreeText", "FileAttachment", "Widget", "Link", "", undefined]) {
    assert.equal(isAppearanceOnly(s), false, `"${s}" must not be treated as appearance-only`);
  }
});

test("⚠⚠ a Stamp becomes an image markup at the ANNOTATION's rect, and reports its id as consumed", async () => {
  const bytes = await stampPdf([{ nm: "s1", subtype: "Stamp", subject: "APPROVED", title: "R. Reviewer" }]);
  const r = okRaster();
  const { markups, consumed } = await importAppearanceAnnots(
    bytes,
    [raw({ name: "s1", id: "pdfjs-1", rect: RECT, subject: "APPROVED", title: "R. Reviewer" })],
    3,
    r,
    {},
  );
  assert.equal(markups.length, 1);
  const m = markups[0] as Markup & { x: number; y: number; width: number; height: number; src: string };
  assert.equal(m.type, "image");
  assert.equal(m.id, "s1", "the markup must keep the annotation's /NM so export can replace it");
  assert.equal(m.page, 3);
  // ⚠ The markup occupies the annotation's /Rect — NOT the appearance BBox
  // (60×30 here), which is in the form's own coordinates. Using the BBox would
  // shrink every stamp to the wrong size at the wrong place.
  assert.deepEqual([m.x, m.y, m.width, m.height], [300, 300, 120, 60], "must use /Rect, not the appearance BBox");
  assert.equal(m.subject, "APPROVED");
  assert.equal(m.author, "R. Reviewer");
  assert.deepEqual(consumed, ["pdfjs-1"], "the caller hides exactly this id from the page raster");
  // The rasterizer is handed the APPEARANCE's size, at the module's scale.
  assert.deepEqual(r.calls, [{ w: 60, h: 30, scale: STAMP_RASTER_SCALE }]);
});

test("⚠⚠ CONSUMED tracks the markups actually produced — on every skip path", async () => {
  // Report an id we did not replace and the stamp disappears from the sheet;
  // omit one we did and it draws twice. Both silent.
  const bytes = await stampPdf([
    { nm: "good", subtype: "Stamp" },
    { nm: "noap", subtype: "Stamp", ap: false },
    { nm: "square", subtype: "Square" },
  ]);
  const annots = [
    raw({ name: "good", id: "id-good", rect: RECT }),
    raw({ name: "noap", id: "id-noap", rect: RECT }), // appearance missing → skipped
    raw({ name: "square", id: "id-square", rect: RECT, subtype: "Square" }), // not appearance-only
    raw({ name: "absent", id: "id-absent", rect: RECT }), // not in the file at all
    raw({ id: "id-nameless", rect: RECT }), // no /NM to look up
    raw({ name: "good", id: "id-norect" }), // no rect
  ];
  const { markups, consumed } = await importAppearanceAnnots(bytes, annots, 0, okRaster(), {});
  assert.deepEqual(markups.map((m) => m.id), ["good"], "only the resolvable stamp should import");
  assert.deepEqual(consumed, ["id-good"], "consumed must name exactly the replaced annotation");
  assert.equal(consumed.length, markups.length, "consumed and markups must stay in lockstep");
});

test("⚠⚠ a rasterizer that FAILS leaves the annotation alone — passthrough beats a blank box", async () => {
  const bytes = await stampPdf([{ nm: "s1", subtype: "Stamp" }]);
  const annots = [raw({ name: "s1", id: "id1", rect: RECT })];
  for (const [label, r] of [["returns null", nullRaster], ["throws", throwRaster]] as const) {
    const { markups, consumed } = await importAppearanceAnnots(bytes, annots, 0, r, {});
    assert.deepEqual(markups, [], `rasterizer that ${label} should produce no markup`);
    assert.deepEqual(consumed, [], `rasterizer that ${label} must NOT consume the id — the stamp still needs drawing`);
  }
});

test("⚠⚠ a DEGENERATE rect is refused — a zero-size image markup is unselectable and invisible", async () => {
  const bytes = await stampPdf([{ nm: "s1", subtype: "Stamp" }]);
  for (const rect of [
    [300, 300, 300, 360], // zero width
    [300, 300, 420, 300], // zero height
    [300, 300, 300.005, 360], // below the 0.01 floor
  ] as [number, number, number, number][]) {
    const { markups, consumed } = await importAppearanceAnnots(bytes, [raw({ name: "s1", id: "id1", rect })], 0, okRaster(), {});
    assert.deepEqual(markups, [], `rect ${JSON.stringify(rect)} should be refused`);
    assert.deepEqual(consumed, [], "a refused stamp must keep drawing");
  }
});

test("⚠⚠ the /Rect is mapped through the page GEOMETRY — a rotated sheet must not misplace the stamp", async () => {
  // `userToCanonical` handles a non-origin CropBox and /Rotate. Skipping it puts
  // every stamp on a cropped or rotated sheet at the wrong place, silently.
  const bytes = await stampPdf([{ nm: "s1", subtype: "Stamp" }]);
  const box: PdfBox = { x0: 100, y0: 50, x1: 712, y1: 842 };
  const annots = [raw({ name: "s1", id: "id1", rect: RECT })];

  const plain = await importAppearanceAnnots(bytes, annots, 0, okRaster(), {});
  const cropped = await importAppearanceAnnots(bytes, annots, 0, okRaster(), { geometry: { box, rotate: 0 as Quarter } });
  const p = plain.markups[0] as Markup & { x: number; y: number };
  const c = cropped.markups[0] as Markup & { x: number; y: number; width: number; height: number };
  // A CropBox origin of (100, 50) shifts canonical coordinates by exactly that.
  assert.equal(c.x, p.x - 100, "the CropBox x-origin was not applied");
  assert.equal(c.y, p.y - 50, "the CropBox y-origin was not applied");

  // Rotation must change the answer at all — and keep the box non-degenerate.
  const rotated = await importAppearanceAnnots(bytes, annots, 0, okRaster(), { geometry: { box, rotate: 90 as Quarter } });
  const r90 = rotated.markups[0] as Markup & { x: number; y: number; width: number; height: number };
  assert.notDeepEqual([r90.x, r90.y], [c.x, c.y], "a 90° page rotation left the stamp where it was");
  assert.ok(r90.width > 0.01 && r90.height > 0.01, "rotation produced a degenerate box");
  // A quarter turn swaps the extents.
  assert.equal(Math.round(r90.width), Math.round(c.height));
  assert.equal(Math.round(r90.height), Math.round(c.width));
});

test("⚠ the imported stamp carries NO stroke — our own border would not be in the original", async () => {
  const bytes = await stampPdf([{ nm: "s1", subtype: "Stamp" }]);
  const { markups } = await importAppearanceAnnots(bytes, [raw({ name: "s1", id: "id1", rect: RECT, opacity: 0.4 })], 0, okRaster(), {});
  const m = markups[0] as Markup & { noStroke: boolean; strokeWidth: number; strokeOpacity: number };
  assert.equal(m.noStroke, true, "a rasterized stamp must not gain a frame we invented");
  assert.equal(m.strokeWidth, 0);
  assert.equal(m.strokeOpacity, 0.4, "the annotation's own /CA must survive");
});

test("⚠ layerId and fallbackAuthor come from the options, and the annotation's own title wins", async () => {
  const bytes = await stampPdf([
    { nm: "titled", subtype: "Stamp", title: "Ann Author" },
    { nm: "untitled", subtype: "Stamp" },
  ]);
  const { markups } = await importAppearanceAnnots(
    bytes,
    [raw({ name: "titled", id: "a", rect: RECT, title: "Ann Author" }), raw({ name: "untitled", id: "b", rect: RECT })],
    0,
    okRaster(),
    { layerId: "layer-7", fallbackAuthor: "Imported" },
  );
  assert.equal(markups.length, 2);
  for (const m of markups) assert.equal(m.layerId, "layer-7", "every markup lands on the requested layer");
  assert.equal(markups[0].author, "Ann Author", "the annotation's own /T must win");
  assert.equal(markups[1].author, "Imported", "…and the fallback applies only when it is absent");
});

test("⚠⚠ attachCustomCountSymbols changes only the ARTWORK — a count must still count", async () => {
  const bytes = await stampPdf([{ nm: "c1", subtype: "Stamp" }]);
  const counts: Markup[] = [
    { id: "c1", type: "count", page: 0, x: 10, y: 20, width: 8, height: 8 } as unknown as Markup,
    { id: "c2", type: "count", page: 0, x: 30, y: 40, width: 8, height: 8 } as unknown as Markup,
    { id: "r1", type: "rectangle", page: 0, x: 0, y: 0, width: 5, height: 5 } as unknown as Markup,
  ];
  const annots = [
    raw({ name: "c1", countStyle: "Custom" }),
    raw({ name: "c2", countStyle: "Circle" }), // not custom — untouched
  ];
  const out = await attachCustomCountSymbols(bytes, annots, counts, okRaster());
  assert.equal(out.length, 3, "no markup may be dropped");
  const c1 = out[0] as Markup & { type: string; symbolSrc?: string; x: number };
  assert.equal(c1.type, "count", "⚠ it must remain a COUNT — the tally is the whole point");
  assert.ok(c1.symbolSrc, "the custom symbol was not attached");
  assert.equal(c1.x, 10, "geometry must be untouched");
  assert.equal((out[1] as Markup & { symbolSrc?: string }).symbolSrc, undefined, "a non-Custom count must not gain artwork");
  assert.equal((out[2] as Markup & { symbolSrc?: string }).symbolSrc, undefined, "a rectangle is not a count");
});

test('⚠ "Custom" is matched case-insensitively — Revu writes it capitalised', async () => {
  const bytes = await stampPdf([{ nm: "c1", subtype: "Stamp" }]);
  const counts: Markup[] = [{ id: "c1", type: "count", page: 0, x: 0, y: 0, width: 8, height: 8 } as unknown as Markup];
  for (const style of ["Custom", "custom", "CUSTOM"]) {
    const out = await attachCustomCountSymbols(bytes, [raw({ name: "c1", countStyle: style })], counts, okRaster());
    assert.ok((out[0] as Markup & { symbolSrc?: string }).symbolSrc, `countStyle "${style}" was not recognised`);
  }
});

test("⚠⚠ a count whose symbol cannot be rendered is returned UNCHANGED — a disc that counts beats a blank", async () => {
  const bytes = await stampPdf([{ nm: "c1", subtype: "Stamp" }]);
  const counts: Markup[] = [{ id: "c1", type: "count", page: 0, x: 10, y: 20, width: 8, height: 8 } as unknown as Markup];
  for (const [label, r] of [["null", nullRaster], ["throws", throwRaster]] as const) {
    const out = await attachCustomCountSymbols(bytes, [raw({ name: "c1", countStyle: "Custom" })], counts, r);
    assert.equal(out.length, 1, `rasterizer that ${label} dropped the markup`);
    assert.equal((out[0] as Markup & { symbolSrc?: string }).symbolSrc, undefined, "no artwork should be attached");
    assert.equal(out[0].type, "count", "it must still be a count");
  }
});

test("⚠ with no Custom counts at all, the input array is returned untouched — no needless work", async () => {
  const bytes = await stampPdf([{ nm: "c1", subtype: "Stamp" }]);
  const counts: Markup[] = [{ id: "c1", type: "count", page: 0, x: 0, y: 0, width: 8, height: 8 } as unknown as Markup];
  const r = okRaster();
  const out = await attachCustomCountSymbols(bytes, [raw({ name: "c1", countStyle: "Circle" })], counts, r);
  assert.equal(out, counts, "the very same array should come back when there is nothing to do");
  assert.deepEqual(r.calls, [], "the rasterizer must not be called at all");
});
