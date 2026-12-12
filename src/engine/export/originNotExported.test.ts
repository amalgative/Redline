import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFArray, PDFDict, PDFDocument, PDFName } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { exportAnnotatedPdf } from "./exportPdf.ts";
import type { DocCalibration } from "../measure/calibration.ts";
import type { Markup } from "../scene/markup.ts";
import type { Units } from "../settings/schema.ts";

/**
 * `spec.md` §43.1.1 — an origin is NEVER printed, exported or flattened.
 *
 * ⚠ What "never exported" means, precisely: the origin's MARKER and its coordinates
 * must not appear in what a reader of the exported PDF sees — the page's drawing, its
 * text, its annotations, or the `/Measure` dictionaries written from the calibration.
 * The document's own saved record DOES carry origins, and must: that is how an origin
 * survives save and reopen (`originStorage.test.ts`).
 *
 * ▶ The oracle is a comparison: the SAME markup exported with the SAME scales, once
 * with origins and once without, must produce the same page — operator for operator,
 * glyph for glyph, annotation dictionary for annotation dictionary.
 */

/** 1 pt = 0.1 ft, so a 100 pt line measures 10 feet. */
const CAL: DocCalibration = {
  regions: [],
  pages: {},
  default: { scaleX: 0.1, scaleY: 0.1, isAnisotropic: false, unit: "foot" },
};
const REGION_RECT = { minX: 50, minY: 100, maxX: 250, maxY: 200 };
const WITH_ORIGINS: DocCalibration = {
  ...CAL,
  origins: { 0: { point: { x: 120, y: 140 }, angleDeg: 30 } },
  regions: [{ id: "r", page: 0, rect: REGION_RECT, calibration: CAL.default!, origin: { point: { x: 60, y: 110 }, angleDeg: 0 } }],
};
const WITHOUT_ORIGINS: DocCalibration = {
  ...CAL,
  regions: [{ id: "r", page: 0, rect: REGION_RECT, calibration: CAL.default! }],
};

/* ⚠ Without units the flattened label is not baked at all, and the text comparison
   below would compare two empty strings — the size check caught that on the first run. */
const UNITS: Units = {
  system: "imperial", imperialUnit: "feet-inches", metricUnit: "millimeter",
  fractionalPrecision: 16, decimalPlaces: 2, showUnits: true,
};

const length = (): Markup =>
  ({
    page: 0, layerId: null, strokeColor: "#e53935", strokeWidth: 2, strokeOpacity: 1,
    fillColor: null, fillOpacity: 1, lineStyle: "solid", author: "t", createdAt: 0,
    id: "L", type: "length", subject: "Length", x1: 100, y1: 150, x2: 200, y2: 150,
  }) as unknown as Markup;

async function blank(): Promise<ArrayBuffer> {
  const d = await PDFDocument.create();
  d.addPage([400, 300]);
  const b = await d.save();
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
}

/** What a reader of page 1 sees: its drawing operators, its text, and its annotations. */
async function pageAsRead(calibration: DocCalibration, markupOutput: "content" | "annotations") {
  const out = await exportAnnotatedPdf(await blank(), [length()], { markupOutput, calibration, units: UNITS });
  const doc = await pdfjs.getDocument({ data: out.slice() }).promise;
  const page = await doc.getPage(1);
  const ops = await page.getOperatorList();
  const text = ((await page.getTextContent()).items as { str: string }[]).map((i) => i.str).join("|");
  await doc.loadingTask.destroy();

  const lib = await PDFDocument.load(out);
  const annots = lib.getPage(0).node.lookup(PDFName.of("Annots"));
  const annotDicts =
    annots instanceof PDFArray
      ? annots.asArray().map((ref) => {
          const dict = lib.context.lookup(ref);
          return dict instanceof PDFDict ? describe(dict, lib, 0) : String(dict);
        })
      : [];
  /* ⚠ pdf.js names each loaded font `g_d<N>_f<M>`, where N counts documents loaded in
     this process — so two exports of the SAME input differ there. Measured: the only
     divergence, identical in a with-vs-without run and a same-input control run. */
  const args = JSON.stringify(ops.argsArray).replace(/g_d\d+_/g, "g_dN_");
  return { fns: ops.fnArray.join(","), args, text, annotDicts, textLen: text.length };
}

/**
 * An annotation dictionary as text, with indirect objects FOLLOWED (so a /Measure
 * written into a referenced dictionary is compared too) and dates dropped (they
 * differ between any two exports and say nothing about origins).
 */
function describe(dict: PDFDict, lib: PDFDocument, depth: number): string {
  const parts: string[] = [];
  for (const [k, v] of dict.entries()) {
    const key = k.toString();
    if (key === "/M" || key === "/CreationDate" || key === "/P" || key === "/Parent" || key === "/Popup") continue;
    const resolved = lib.context.lookup(v);
    parts.push(`${key}=${resolved instanceof PDFDict && depth < 4 ? `{${describe(resolved, lib, depth + 1)}}` : String(resolved)}`);
  }
  return parts.sort().join(" ");
}

for (const markupOutput of ["content", "annotations"] as const) {
  test(`⚠⚠ an exported page is IDENTICAL with or without origins — ${markupOutput}`, async () => {
    const without = await pageAsRead(WITHOUT_ORIGINS, markupOutput);
    const withO = await pageAsRead(WITH_ORIGINS, markupOutput);
    /* ⚠ CONTROL: the same input exported twice must compare equal, or a difference below
       would be harness noise read as leakage (as the per-load font names first were). */
    const again = await pageAsRead(WITHOUT_ORIGINS, markupOutput);
    assert.equal(again.args, without.args, "CONTROL — the same input exported twice compares equal");
    assert.deepEqual(again.annotDicts, without.annotDicts, "CONTROL — annotation dictionaries of identical exports compare equal");

    // ⚠ Size first: an empty page would compare equal to an empty page.
    assert.ok(without.fns.split(",").length > 3, `the export drew something (${without.fns.slice(0, 40)})`);
    if (markupOutput === "annotations") assert.ok(without.annotDicts.length >= 1, "the Length was exported as an annotation");
    else assert.ok(/10'-0"/.test(without.text), `the flattened Length carries its label, 10'-0" (${JSON.stringify(without.text)})`);

    assert.equal(withO.fns, without.fns, "the page's drawing operators changed when origins were added");
    assert.equal(withO.args, without.args, "the page's drawing arguments changed when origins were added");
    assert.equal(withO.text, without.text, "the page's text changed when origins were added");
    assert.deepEqual(withO.annotDicts, without.annotDicts, "an annotation dictionary changed when origins were added");
  });
}
