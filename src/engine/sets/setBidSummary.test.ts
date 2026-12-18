import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import {
  buildSetBidSummaryPdf,
  buildSetBidSummaryXlsx,
  computeSetBidSummary,
} from "./setBidSummary.ts";
import { resolveAssemblies } from "../measure/assemblies.ts";
import type { DocCalibration } from "../measure/calibration.ts";
import type { AreaMarkup, PolylengthMarkup } from "../scene/markup.ts";

const FT_CAL: DocCalibration = {
  regions: [],
  default: { unit: "foot", scaleX: 1 / 72, scaleY: 1 / 72, isAnisotropic: false, name: "1\" = 12'" },
  pages: {},
};

const BASE = {
  layerId: null,
  author: "Est",
  createdAt: 1,
  strokeColor: "#00a2ff",
  strokeWidth: 2,
  strokeOpacity: 1,
  fillColor: "none",
  fillOpacity: 0,
  lineStyle: "solid" as const,
};

test("computeSetBidSummary aggregates across active sheets and excludes superseded sheets by default", async () => {
  const wall: PolylengthMarkup = {
    ...BASE,
    id: "w-101",
    type: "polylength",
    page: 0,
    subject: "Interior Wall",
    closed: false,
    points: [
      { x: 0, y: 0 },
      { x: 720, y: 0 }, // 10 ft
    ],
    depth: 10,
    assemblyId: "wall-interior-metal",
  };
  const slab: AreaMarkup = {
    ...BASE,
    id: "s-102",
    type: "area",
    page: 0,
    subject: "SOG",
    fillColor: "#22c55e",
    fillOpacity: 0.2,
    points: [
      { x: 0, y: 0 },
      { x: 720, y: 0 },
      { x: 720, y: 720 },
      { x: 0, y: 720 }, // 100 SF
    ],
    depth: 0.5,
    assemblyId: "concrete-slab",
  };

  const assemblies = resolveAssemblies();
  const summary = computeSetBidSummary({
    setName: "Permit Bid Set",
    assemblies,
    sheets: [
      { fileName: "A-101-r0.pdf", sheetLabel: "A-101", pageIndex: 0, isSuperseded: true, markups: [wall], calibration: FT_CAL },
      { fileName: "A-101-r1.pdf", sheetLabel: "A-101", pageIndex: 0, isSuperseded: false, markups: [wall], calibration: FT_CAL },
      { fileName: "S-102.pdf", sheetLabel: "S-102", pageIndex: 0, isSuperseded: false, markups: [slab], calibration: FT_CAL },
    ],
  });

  assert.equal(summary.sheetCount, 2);
  assert.equal(summary.supersededSkipped, 1);
  assert.equal(summary.markupCount, 2);
  assert.equal(summary.totalLength, 10);
  assert.equal(summary.totalArea, 100);
  assert.equal(summary.totalVolume, 50);
  assert.ok(summary.assemblyBom.length >= 2);
  assert.ok(summary.totalEstimatedCost > 0);

  const xlsx = buildSetBidSummaryXlsx(summary);
  assert.equal(xlsx[0], 0x50); // PK zip header
  assert.equal(xlsx[1], 0x4b);

  const pdfBytes = await buildSetBidSummaryPdf(summary);
  const loaded = await PDFDocument.load(pdfBytes);
  assert.equal(loaded.getPageCount(), 1);
});
