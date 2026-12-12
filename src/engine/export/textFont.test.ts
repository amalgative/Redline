import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, StandardFonts } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { exportAnnotatedPdf, standardFontFor } from "./exportPdf.ts";
import type { Markup } from "../scene/markup.ts";

/**
 * A baked text box must use the FAMILY and the ITALIC flag the canvas uses.
 *
 * ⚠⚠ It did not, and the root cause was visible in a type: `BakedTextBox`
 * carried `bold` and not `italic` or `fontFamily`, and `bakeTextBlock` picked
 * `m.bold ? fontBold : font` — two Helvetica variants. So an italic Courier
 * note drew italic Courier on screen and baked upright Helvetica.
 *
 * ⚠ Found by the canvas-vs-bake sweep in `tools/bake-audit`, which reported
 * `italic` and `fontFamily` as canvas-only for both `text` and `callout`, and
 * confirmed by grep before any code was touched: neither name occurred anywhere
 * in `exportPdf.ts`. The sweep's own README records four probe bugs that
 * produced equally confident findings, which is why the grep came first.
 *
 * ⚠ The oracle is **pdf.js**, deliberately not the pdf-lib writer that produced
 * the file — reading a font back with the library that embedded it would agree
 * with itself whatever was emitted. `textBake.test.ts` makes the same choice
 * for the same reason.
 */

const TEXT = {
  content: "Handgloves",
  fontSize: 18, textColor: "#000000", lineHeight: 1.2,
  bold: false, italic: false, underline: false, align: "left" as const,
  strokeColor: "#000000", strokeWidth: 1, strokeOpacity: 1,
  fillColor: null, fillOpacity: 1, lineStyle: "solid" as const,
  author: "t", createdAt: 0, subject: "t",
};

function mk(extra: Record<string, unknown> = {}, type: "text" | "callout" = "text"): Markup {
  return {
    id: "t", page: 0, layerId: null, type,
    x: 40, y: 40, width: 220, height: 60,
    fontFamily: "Helvetica",
    ...(type === "callout" ? { leaders: [[{ x: 300, y: 220 }]] } : {}),
    ...TEXT, ...extra,
  } as unknown as Markup;
}

async function blank(): Promise<ArrayBuffer> {
  const d = await PDFDocument.create();
  d.addPage([400, 300]);
  const b = await d.save();
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
}

/** The BaseFont names pdf.js reports for the glyphs actually drawn. */
async function fontsUsed(m: Markup, mode: "content" | "annotations" = "content"): Promise<string[]> {
  const out = await exportAnnotatedPdf(await blank(), [m], { markupOutput: mode });
  const doc = await pdfjs.getDocument({ data: out.slice() }).promise;
  const page = await doc.getPage(1);
  const tc = await page.getTextContent();
  const names = new Set<string>();
  for (const [, style] of Object.entries(tc.styles as Record<string, { fontFamily: string }>)) {
    if (style?.fontFamily) names.add(style.fontFamily);
  }
  // `styles` reports a generic family; the commonName on the operator-list font
  // object is the embedded BaseFont, which is what actually identifies it.
  const ops = await page.getOperatorList();
  for (let i = 0; i < ops.fnArray.length; i++) {
    const a = ops.argsArray[i] as unknown;
    if (Array.isArray(a) && typeof a[0] === "string" && /^g_d\d+_f/.test(a[0])) {
      const f = (page as unknown as { commonObjs: { get(k: string): { name?: string } } }).commonObjs.get(a[0]);
      if (f?.name) names.add(f.name);
    }
  }
  await doc.loadingTask.destroy();
  return [...names];
}

const joined = (xs: string[]) => xs.join(" ");

test("⚠ the fixture is not vacuous — the default really is Helvetica", async () => {
  // If this stopped reporting a font at all, every assertion below would pass
  // against an empty set.
  const used = await fontsUsed(mk());
  assert.ok(used.length > 0, "pdf.js reported no font for a text box that draws glyphs");
  assert.match(joined(used), /Helvetica/i);
});

test("⚠⚠ italic reaches the page (it did not before 2026-07-30)", async () => {
  const used = await fontsUsed(mk({ italic: true }));
  assert.match(joined(used), /Oblique|Italic/i, `italic baked as ${joined(used)}`);
});

test("⚠⚠ fontFamily reaches the page — Courier bakes as Courier", async () => {
  const used = await fontsUsed(mk({ fontFamily: "Courier" }));
  assert.match(joined(used), /Courier/i, `Courier baked as ${joined(used)}`);
});

test("bold + italic together pick the bold-italic face, not one or the other", async () => {
  const used = await fontsUsed(mk({ bold: true, italic: true, fontFamily: "Times" }));
  assert.match(joined(used), /Times/i, `family lost: ${joined(used)}`);
  assert.match(joined(used), /Bold/i, `bold lost: ${joined(used)}`);
  assert.match(joined(used), /Italic|Oblique/i, `italic lost: ${joined(used)}`);
});

test("⚠ a CALLOUT honours them too — it shares one baker, and once had its own broken copy", async () => {
  // `bakeTextBlock` exists because Text and Callout each had a copy and both
  // were wrong. A fix that reached only Text would recreate exactly that.
  const used = await fontsUsed(mk({ italic: true, fontFamily: "Courier" }, "callout"));
  assert.match(joined(used), /Courier/i, `callout family lost: ${joined(used)}`);
  assert.match(joined(used), /Oblique|Italic/i, `callout italic lost: ${joined(used)}`);
});

test("⚠⚠ the ANNOTATIONS path honours them too — /AP and a flatten must not disagree", async () => {
  // `buildAppearance` calls the same `drawMarkup`. If only the content path
  // were fixed, the same markup would be italic when flattened and upright in
  // its appearance stream — a divergence inside the export itself.
  const used = await fontsUsed(mk({ italic: true, fontFamily: "Courier" }), "annotations");
  assert.match(joined(used), /Courier/i, `annotation family lost: ${joined(used)}`);
  assert.match(joined(used), /Oblique|Italic/i, `annotation italic lost: ${joined(used)}`);
});

test("⚠ an unknown family degrades to Helvetica rather than failing the save", () => {
  // `settings.fontFamily` is a free `z.string()`, so anything can arrive. The
  // StandardFonts are all that is available without shipping font files, so an
  // unmappable family must still produce legible ink.
  assert.equal(standardFontFor("Wingdings 3", false, false), StandardFonts.Helvetica);
  assert.equal(standardFontFor("", true, true), StandardFonts.HelveticaBoldOblique);
});

test("⚠ a CSS font STACK maps on a substring — the canvas is handed it verbatim", () => {
  // The canvas builds `${px} ${fontFamily}` as a CSS font string, so it honours
  // whatever the OS resolves from a stack. Matching on equality would send
  // `"Courier New, monospace"` to Helvetica while the screen showed a monospace
  // face — the exact divergence this whole change is about.
  assert.equal(standardFontFor("Courier New, monospace", false, false), StandardFonts.Courier);
  assert.equal(standardFontFor("Georgia, serif", false, false), StandardFonts.TimesRoman);
  assert.equal(standardFontFor("Arial, sans-serif", false, false), StandardFonts.Helvetica);
});

/**
 * ⚠⚠ **NOT TESTED, and deliberately not faked: that only the variants a
 * document uses get embedded.**
 *
 * The obvious probe — counting `/BaseFont` in the saved bytes — reports **0**
 * even for a font that is demonstrably drawn with, so it measures nothing. It
 * was written, it passed, and a mutant that embedded all twelve up front
 * survived it. Rather than keep a test that cannot fail, the gap is named here:
 * `embedTextFonts`'s scan is justified by avoiding twelve `embedFont` calls per
 * export, and whether that changes the OUTPUT has not been measured.
 */
