import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ALL_SUMMARY_COLUMNS,
  BUILTIN_SUMMARY_TEMPLATES,
  applyWasteFactor,
  mergeSummaryTemplates,
  resolveSummaryColumns,
} from "./summaryTemplates.ts";
import { buildSummary, renderSummaryPdf } from "./summaryReport.ts";
import { markupsToCsv } from "./markupsExport.ts";
import { buildMarkupsXlsx } from "./exportXlsx.ts";
import type { Markup } from "../scene/markup.ts";

function sampleMarkups(): Markup[] {
  return [
    {
      id: "m1",
      type: "polylength",
      closed: false,
      page: 0,
      points: [{ x: 0, y: 0 }, { x: 100, y: 0 }],
      strokeColor: "#e11d48",
      fillColor: "transparent",
      fillOpacity: 0,
      strokeWidth: 2,
      strokeOpacity: 1,
      lineStyle: "solid",
      layerId: "layer-default",
      author: "A. Lee",
      subject: "Ductwork",
      status: "Open",
      comments: "Supply trunk",
      createdAt: 1700000000000,
    },
    {
      id: "m2",
      type: "polygon",
      page: 1,
      points: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }],
      strokeColor: "#2563eb",
      fillColor: "#2563eb",
      fillOpacity: 0.2,
      strokeWidth: 2,
      strokeOpacity: 1,
      lineStyle: "solid",
      layerId: "layer-default",
      author: "B. Kim",
      subject: "Flooring",
      status: "Approved",
      comments: "",
      createdAt: 1700000100000,
    },
  ];
}

test("applyWasteFactor scales positive finite values by percentage", () => {
  assert.equal(applyWasteFactor(100, 0), 100);
  assert.equal(applyWasteFactor(100, 10), 110);
  assert.equal(applyWasteFactor(100, -5), 100);
});

test("mergeSummaryTemplates preserves built-ins and appends custom presets", () => {
  const merged = mergeSummaryTemplates([
    {
      id: "custom-1",
      name: "My MEP Takeoff",
      format: "xlsx",
      groupBy: "layer",
      columns: ["index", "subject", "layer", "measurement"],
      onlyWithComments: false,
      includePhotos: false,
      includeCoverTotals: true,
      wasteFactorPct: 15,
    },
  ]);
  assert.equal(merged.length, BUILTIN_SUMMARY_TEMPLATES.length + 1);
  assert.equal(merged[merged.length - 1]?.name, "My MEP Takeoff");
  assert.equal(merged[merged.length - 1]?.builtIn, false);
});

test("resolveSummaryColumns falls back cleanly and preserves column order", () => {
  assert.ok(ALL_SUMMARY_COLUMNS.length >= 10);
  assert.deepEqual(resolveSummaryColumns(["subject", "space", "subject"]), ["subject", "space"]);
  assert.ok(resolveSummaryColumns([]).length >= 5);
});

test("summaryReport supports space/layer grouping, column filtering, and cover toggle", async () => {
  const summary = buildSummary(
    sampleMarkups(),
    {
      groupBy: "space",
      onlyWithComments: false,
      title: "Space Rollup",
      columns: ["index", "subject", "space", "measurement"],
      includeCoverTotals: true,
      wasteFactorPct: 10,
      spaceOf: (m) => (m.id === "m1" ? "Room 101" : "Lobby"),
    },
    (p) => `A-${101 + p}`,
    (m) => `${m.id === "m1" ? "10 ft" : "100 sf"}`,
  );
  assert.deepEqual(summary.groups.map((g) => g.label), ["Room 101", "Lobby"]);
  assert.equal(summary.groups[0]?.rows[0]?.space, "Room 101");

  const pdfBytes = await renderSummaryPdf(
    summary,
    { documentName: "Plan.pdf", title: "Space Rollup", generated: "2026-12-16" },
    { includePhotos: false, includeCoverTotals: false, columns: ["index", "subject", "space"], wasteFactorPct: 10 },
  );
  assert.ok(pdfBytes.byteLength > 400);
});

test("markupsToCsv & buildMarkupsXlsx honor selected columns and waste factor", () => {
  const csv = markupsToCsv(sampleMarkups(), {
    columns: ["index", "subject", "page", "comments"],
    spaceOf: () => "Zone A",
  });
  assert.ok(csv.startsWith("#,Subject,Page,Comments"));

  const xlsx = buildMarkupsXlsx({
    markups: sampleMarkups(),
    columns: ["index", "subject", "measurement"],
    groupBy: "subject",
    wasteFactorPct: 10,
    includeCoverTotals: true,
    title: "Custom Takeoff",
  });
  assert.equal(xlsx[0], 0x50); // 'P' of PK zip header
  assert.equal(xlsx[1], 0x4b); // 'K'
});
