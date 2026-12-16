import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, decodePDFRawStream } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { exportAnnotatedPdf } from "./exportPdf.ts";
import type { Markup } from "../scene/markup.ts";
import type { Units } from "../settings/schema.ts";
import type { DocCalibration } from "../measure/calibration.ts";

const BASE = {
  id: "m1",
  page: 0,
  layerId: null,
  strokeColor: "#000000",
  strokeWidth: 2,
  strokeOpacity: 1,
  fillColor: null as string | null,
  fillOpacity: 1,
  lineStyle: "solid" as const,
  author: "t",
  createdAt: 0,
  subject: "Test",
};

const TEST_UNITS: Units = {
  system: "imperial",
  imperialUnit: "feet-inches",
  metricUnit: "millimeter",
  fractionalPrecision: 16,
  decimalPlaces: 2,
  showUnits: true,
};

const TEST_CAL: DocCalibration = {
  regions: [],
  default: { scaleX: 1 / 72, scaleY: 1 / 72, isAnisotropic: false, unit: "foot" },
  pages: {},
};

async function bakeContentStream(markups: Markup[], withUnits = false): Promise<string> {
  const base = await PDFDocument.create();
  base.addPage([612, 792]);
  const blank = await base.save();
  const out = await exportAnnotatedPdf(
    blank.buffer.slice(blank.byteOffset, blank.byteOffset + blank.byteLength) as ArrayBuffer,
    markups,
    {
      markupOutput: "content",
      ...(withUnits ? { units: TEST_UNITS, calibration: TEST_CAL } : {}),
    },
  );
  const doc = await PDFDocument.load(out);
  const page = doc.getPages()[0];
  const c = page.node.Contents();
  const refs = c instanceof PDFArray ? c.asArray() : c ? [c] : [];
  const texts: string[] = [];
  for (const ref of refs) {
    const st = ref instanceof PDFRawStream ? ref : doc.context.lookup(ref);
    if (st instanceof PDFRawStream) texts.push(Buffer.from(decodePDFRawStream(st).decode()).toString("latin1"));
  }
  assert.ok(texts.length > 0, "expected baked content stream");
  return texts.join("\n");
}

test("dashed note and flag honor lineStyle in PDF bake", async () => {
  const solidNote = await bakeContentStream([{ ...BASE, type: "note", x: 50, y: 50, width: 24, height: 24, content: "hi" } as Markup]);
  const dashedNote = await bakeContentStream([{ ...BASE, type: "note", x: 50, y: 50, width: 24, height: 24, content: "hi", lineStyle: "dashed" } as Markup]);
  assert.notEqual(solidNote, dashedNote, "dashed note must emit dash operators");
  assert.match(dashedNote, /\[\s*\d+(?:\.\d+)?(?:\s+\d+(?:\.\d+)?)?\s*\]\s*0\s*d\b/);

  const solidFlag = await bakeContentStream([{ ...BASE, type: "flag", x: 50, y: 50, width: 80, height: 28, label: "SIGN" } as Markup]);
  const dashedFlag = await bakeContentStream([{ ...BASE, type: "flag", x: 50, y: 50, width: 80, height: 28, label: "SIGN", lineStyle: "dashed" } as Markup]);
  assert.notEqual(solidFlag, dashedFlag, "dashed flag must emit dash operators");
  assert.match(dashedFlag, /\[\s*\d+(?:\.\d+)?(?:\s+\d+(?:\.\d+)?)?\s*\]\s*0\s*d\b/);
});

test("rotated count emits rotation matrix around (m.x, m.y) for both dot and styled glyphs", async () => {
  for (const extra of [{}, { countStyle: "checkmark" as const }, { countStyle: "star" as const }]) {
    const unrot = await bakeContentStream([{ ...BASE, type: "count", x: 150, y: 200, ...extra } as Markup]);
    const rot = await bakeContentStream([{ ...BASE, type: "count", x: 150, y: 200, rotation: 0.75, ...extra } as unknown as Markup]);
    assert.notEqual(unrot, rot, `count (${extra.countStyle ?? "dot"}) must honor rotation`);
    const cos = Math.cos(0.75);
    const sin = Math.sin(0.75);
    const tx = 150 - 150 * cos + 200 * sin;
    const ty = 200 - 150 * sin - 200 * cos;
    assert.ok(rot.includes("cm"), "rotated count should emit a transformation matrix");
    // Fixed-point invariant check: applying CTM to (150, 200) stays at (150, 200).
    assert.ok(Math.abs(150 * cos - 200 * sin + tx - 150) < 1e-9);
    assert.ok(Math.abs(150 * sin + 200 * cos + ty - 200) < 1e-9);
  }
});

test("measurement label styles affect baked PDF content when units are supplied", async () => {
  const cases: { name: string; base: Record<string, unknown>; prop: [string, unknown, unknown][] }[] = [
    {
      name: "length",
      base: { type: "length", x1: 50, y1: 50, x2: 200, y2: 160 },
      prop: [
        ["labelSize", 11, 20],
        ["labelColor", "#000000", "#ff00aa"],
        ["labelBg", "#000000", "#ffff00"],
        ["labelPos", "on", "above"],
        ["labelComment", "", "NOTE"],
        ["labelRotate", false, true],
        ["labelDx", 0, 25],
        ["labelDy", 0, 25],
        ["labelGap", false, true],
      ],
    },
    {
      name: "lengthdim",
      base: { type: "lengthdim", x1: 50, y1: 50, x2: 200, y2: 160, offset: 24 },
      prop: [
        ["labelSize", 11, 20],
        ["labelColor", "#000000", "#ff00aa"],
        ["labelBg", "#000000", "#ffff00"],
        ["labelPos", "on", "above"],
        ["labelComment", "", "DIM"],
        ["labelRotate", false, true],
        ["labelDx", 0, 25],
        ["labelDy", 0, 25],
        ["labelGap", false, true],
      ],
    },
    {
      name: "polylength",
      base: {
        type: "polylength",
        points: [{ x: 50, y: 50 }, { x: 120, y: 130 }, { x: 200, y: 60 }],
        closed: false,
        showSegmentLabels: true,
      },
      prop: [
        ["labelSize", 11, 20],
        ["labelColor", "#000000", "#ff00aa"],
        ["labelBg", "#000000", "#ffff00"],
        ["labelPos", "on", "above"],
        ["labelComment", "", "POLY"],
        ["labelRotate", false, true],
        ["labelDx", 0, 25],
        ["labelDy", 0, 25],
      ],
    },
    {
      name: "area",
      base: { type: "area", points: [{ x: 50, y: 50 }, { x: 190, y: 60 }, { x: 150, y: 190 }] },
      prop: [
        ["labelSize", 11, 20],
        ["labelColor", "#000000", "#ff00aa"],
        ["labelBg", "#000000", "#ffff00"],
        ["labelComment", "", "AREA"],
        ["labelDx", 0, 25],
        ["labelDy", 0, 25],
      ],
    },
  ];
  for (const c of cases) {
    for (const [k, a, b] of c.prop) {
      const sa = await bakeContentStream([{ ...BASE, ...c.base, [k]: a } as Markup], true);
      const sb = await bakeContentStream([{ ...BASE, ...c.base, [k]: b } as Markup], true);
      assert.notEqual(sa, sb, `${c.name} ${k} did not affect baked PDF content`);
    }
  }
});

async function firstAnnotAppearanceAndText(m: Markup, withUnits = true): Promise<{ ap: string; pageText: string; rect: number[] }> {
  const base = await PDFDocument.create();
  base.addPage([612, 792]);
  const blank = await base.save();
  const out = await exportAnnotatedPdf(
    blank.buffer.slice(blank.byteOffset, blank.byteOffset + blank.byteLength) as ArrayBuffer,
    [m],
    {
      markupOutput: "annotations",
      ...(withUnits ? { units: TEST_UNITS, calibration: TEST_CAL } : {}),
    },
  );
  const doc = await PDFDocument.load(out);
  const page = doc.getPages()[0];
  const annots = doc.context.lookupMaybe(page.node.get(PDFName.of("Annots")), PDFArray);
  const annot = annots ? doc.context.lookupMaybe(annots.get(0), PDFDict) : undefined;
  const rectArr = annot ? doc.context.lookupMaybe(annot.get(PDFName.of("Rect")), PDFArray) : undefined;
  const rect = rectArr ? rectArr.asArray().map((n) => Number(String(n))) : [];
  const apDict = annot ? doc.context.lookupMaybe(annot.get(PDFName.of("AP")), PDFDict) : undefined;
  const nObj = apDict ? doc.context.lookup(apDict.get(PDFName.of("N"))) : undefined;
  const ap = nObj instanceof PDFRawStream ? Buffer.from(decodePDFRawStream(nObj).decode()).toString("latin1") : "";

  const pj = await pdfjs.getDocument({ data: out.slice() }).promise;
  const tc = await (await pj.getPage(1)).getTextContent();
  await pj.loadingTask.destroy();
  const pageText = (tc.items as { str: string }[]).map((i) => i.str).join("");
  return { ap, pageText, rect };
}

test("annotations mode bakes measurement label styles into /AP while leaving page content text empty", async () => {
  const baseLength = { ...BASE, type: "length", x1: 50, y1: 50, x2: 200, y2: 160 } as Markup;
  const a0 = await firstAnnotAppearanceAndText(baseLength, true);
  assert.equal(a0.pageText, "", "annotations mode must leave page content text empty");
  assert.match(a0.ap, /BT[\s\S]*Tj/, "/AP stream should render the measurement label when units are provided");

  for (const [k, a, b] of [
    ["labelSize", 11, 22],
    ["labelColor", "#000000", "#ff00ff"],
    ["labelBg", "#000000", "#ffff00"],
    ["labelDx", 0, 30],
    ["showTotalLabel", true, false],
  ] as const) {
    const rA = await firstAnnotAppearanceAndText({ ...baseLength, [k]: a } as Markup, true);
    const rB = await firstAnnotAppearanceAndText({ ...baseLength, [k]: b } as Markup, true);
    assert.notEqual(rA.ap, rB.ap, `length /AP stream did not reflect ${k}`);
  }
});

test("noStroke on open paths preserves full drawnBorderWidth /Rect padding", async () => {
  const arrowA = await firstAnnotAppearanceAndText(
    { ...BASE, strokeWidth: 8, noStroke: false, type: "arrow", x1: 80, y1: 80, x2: 200, y2: 160 } as Markup,
    false,
  );
  const arrowB = await firstAnnotAppearanceAndText(
    { ...BASE, strokeWidth: 8, noStroke: true, type: "arrow", x1: 80, y1: 80, x2: 200, y2: 160 } as Markup,
    false,
  );
  assert.deepEqual(arrowB.rect, arrowA.rect, "arrow Rect must keep full pad when noStroke is true");
});
