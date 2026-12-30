import { test } from "node:test";
import assert from "node:assert/strict";
import {
  analyzeRevisionTakeoffImpact,
  buildChangeOrderNarrativePrompt,
  formatRevisionImpactMarkdown,
} from "./revisionTakeoffImpact.ts";
import {
  buildLegendAutoCountQueue,
  filterLegendHitsWithVisionDecisions,
} from "./legendAutoCountLoop.ts";
import { BUILTIN_TAKEOFF_ASSEMBLIES } from "../measure/assemblies.ts";
import { COMPARE_SUBJECT } from "../compare/compareMarkups.ts";
import type { Markup } from "../scene/markup.ts";
import type { VisualHit } from "../search/visualSearch.ts";

const base = {
  layerId: null,
  author: "test",
  createdAt: 1,
  strokeWidth: 2,
  strokeOpacity: 1,
  fillOpacity: 1,
  lineStyle: "solid" as const,
  strokeColor: "#1e88e5",
  fillColor: "#1e88e5",
};

test("analyzeRevisionTakeoffImpact intersects compare/addendum clouds and computes quantity & cost deltas", () => {
  const prevMarkups = [
    { ...base, id: "p-d1", page: 0, type: "count", subject: "D-1", x: 100, y: 100, count: 1, assemblyId: "wall-interior-metal" },
  ] as unknown as Markup[];
  const curMarkups = [
    // Compare diff cloud overlapping D-1 & Wall
    { ...base, id: "cld-1", page: 0, type: "rectangle", lineStyle: "cloud", subject: COMPARE_SUBJECT.changed, x: 80, y: 80, width: 80, height: 80 },
    // Manual addendum cloud
    { ...base, id: "cld-2", page: 0, type: "rectangle", lineStyle: "cloud", subject: "Addendum 2", x: 300, y: 300, width: 40, height: 40 },
    // Takeoffs: 2 inside cld-1, 1 untouched far away
    { ...base, id: "m-d1", page: 0, type: "count", subject: "D-1", x: 100, y: 100, count: 1, assemblyId: "wall-interior-metal" },
    { ...base, id: "m-d2", page: 0, type: "count", subject: "D-1", x: 120, y: 120, count: 1, assemblyId: "wall-interior-metal" },
    { ...base, id: "m-far", page: 0, type: "count", subject: "W-1", x: 500, y: 500, count: 1 },
  ] as unknown as Markup[];

  const report = analyzeRevisionTakeoffImpact({
    markups: curMarkups,
    calibration: null,
    assemblies: BUILTIN_TAKEOFF_ASSEMBLIES,
    otherDocMarkups: prevMarkups,
    otherDocLabel: "Rev 1",
    sheetLabels: { 0: "A-101" },
  });

  assert.equal(report.diffCloudCount, 2);
  assert.equal(report.impactedMarkups.length, 2);
  assert.equal(report.untouchedCount, 1);
  assert.equal(report.baselineLabel, "Rev 1");
  assert.ok(report.quantityDeltas.some((d) => d.subject === "D-1" && d.status === "increased"));
  assert.ok(report.costDelta !== null && report.costDelta >= 0);

  const md = formatRevisionImpactMarkdown(report);
  assert.match(md, /\| Takeoff \| Sheet \| Type \| Change \| Ref \|/);
  assert.match(md, /#markup:m-d1/);
  assert.match(md, /Quantity Deltas \(Rev 1\)/);

  const prompt = buildChangeOrderNarrativePrompt(report);
  assert.match(prompt, /Change-Order \/ Addendum Scope Impact Summary/);
  assert.match(prompt, /#markup:m-d1/);
});

test("buildLegendAutoCountQueue deduplicates count items and filterLegendHitsWithVisionDecisions enforces confidence tiers", () => {
  const queue = buildLegendAutoCountQueue([
    { symbolName: "Duplex Outlet", code: "E-1", description: "", discipline: "Electrical", measureType: "count", unit: "ea", confidence: 0.9 },
    { symbolName: "duplex outlet", code: "E-1", description: "", discipline: "Electrical", measureType: "count", unit: "ea", confidence: 0.9 },
    { symbolName: "Wall Run", code: "W-1", description: "", discipline: "Architectural", measureType: "length", unit: "LF", confidence: 0.8 },
    { symbolName: "Exit Sign", code: "E-9", description: "", discipline: "Fire Protection", measureType: "count", unit: "ea", confidence: 0.85 },
  ]);
  assert.equal(queue.length, 2);
  assert.equal(queue[0]!.symbolName, "Duplex Outlet");
  assert.equal(queue[0]!.color, "#f59e0b");
  assert.equal(queue[1]!.color, "#ef4444");

  const hits = [
    { id: "h-hi", docId: "d1", page: 0, score: 0.92, rotation: 0, bounds: { minX: 0, minY: 0, maxX: 10, maxY: 10 } },
    { id: "h-med-keep", docId: "d1", page: 0, score: 0.75, rotation: 0, bounds: { minX: 20, minY: 0, maxX: 30, maxY: 10 } },
    { id: "h-med-rej", docId: "d1", page: 0, score: 0.72, rotation: 0, bounds: { minX: 40, minY: 0, maxX: 50, maxY: 10 } },
    { id: "h-lo-drop", docId: "d1", page: 0, score: 0.55, rotation: 0, bounds: { minX: 60, minY: 0, maxX: 70, maxY: 10 } },
    { id: "h-lo-ok", docId: "d1", page: 0, score: 0.58, rotation: 0, bounds: { minX: 80, minY: 0, maxX: 90, maxY: 10 } },
  ] as VisualHit[];

  const res = filterLegendHitsWithVisionDecisions(
    hits,
    new Map([
      ["h-med-rej", false],
      ["h-lo-ok", true],
    ]),
  );
  assert.deepEqual(
    res.kept.map((h) => h.id),
    ["h-hi", "h-med-keep", "h-lo-ok"],
  );
  assert.equal(res.highCount, 1);
  assert.equal(res.mediumCount, 2);
  assert.equal(res.rejectedCount, 2);
});
