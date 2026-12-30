import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildLegendToolPrompt,
  legendProposalToToolPreset,
  parseLegendToolProposals,
} from "./legendTakeoffMap.ts";
import {
  formatBidQueryMarkdown,
  parseBidQuerySpec,
  runBidQuery,
} from "./bidQueryHelper.ts";
import { markdownToCsv } from "./markdownTableCsv.ts";
import type { Markup } from "../scene/markup.ts";

test("legendTakeoffMap parses fenced JSON arrays and clamps measure types/confidence", () => {
  const prompt = buildLegendToolPrompt("DUPLEX OUTLET  E-1  120V");
  assert.match(prompt, /DUPLEX OUTLET/);
  const parsed = parseLegendToolProposals(
    "```json\n" +
      JSON.stringify([
        {
          symbolName: "Duplex Outlet",
          code: "E-1",
          description: "120V wall receptacle",
          discipline: "Electrical",
          measureType: "count",
          unit: "ea",
          confidence: 1.4,
        },
        {
          symbolName: "Partition Wall",
          measureType: "unknown_type",
          confidence: -0.2,
        },
        { code: "BAD" },
      ]) +
      "\n```",
  );
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0]!.confidence, 1);
  assert.equal(parsed[1]!.measureType, "count");
  assert.equal(parsed[1]!.confidence, 0);
  const preset = legendProposalToToolPreset(parsed[0]!);
  assert.equal(preset.tag, "E-1");
  assert.equal(preset.kind, "count");
});

test("bidQueryHelper parses groupBy/waste and computes deterministic totals and variance", () => {
  const spec = parseBidQuerySpec("Break down takeoff by page with 10% waste");
  assert.deepEqual(spec, { groupBy: "page", wastePct: 10 });

  const mk = (id: string, page: number, count: number): Markup =>
    ({ id, type: "count", page, subject: "Outlet", count }) as unknown as Markup;
  const report = runBidQuery([mk("m1", 0, 10), mk("m2", 0, 5), mk("m3", 1, 20)], spec, [
    mk("p1", 0, 10),
  ]);
  assert.equal(report.rows.length, 2);
  assert.equal(report.rows[0]!.baseQty, 15);
  assert.ok(Math.abs(report.rows[0]!.wasteQty - 1.5) < 1e-6);
  assert.ok(Math.abs(report.rows[0]!.totalQty - 16.5) < 1e-6);
  assert.ok(Math.abs((report.rows[0]!.variance ?? 0) - 5.5) < 1e-6);
  const md = formatBidQueryMarkdown(report);
  assert.match(md, /Takeoff Breakdown by page \(incl\. 10% waste\)/);
  assert.match(md, /#markup:m1/);
});

test("markdownToCsv extracts markdown tables and escapes formula injection", () => {
  const csv = markdownToCsv(
    [
      "| Item | Qty | Note |",
      "| --- | ---: | --- |",
      "| Door A | 4 | =SUM(A1:A2) |",
      '| Window "B" | 2 | Clear, tempered |',
    ].join("\n"),
  );
  const lines = csv.split("\n");
  assert.equal(lines[0], "Item,Qty,Note");
  assert.equal(lines[1], "Door A,4,'=SUM(A1:A2)");
  assert.equal(lines[2], '"Window ""B""",2,"Clear, tempered"');
});
