import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSetBidSequenceRows, pushSetBidSummaryToSequence } from "./setSequencePush.ts";
import type { SetBidSummary } from "./setBidSummary.ts";

test("buildSetBidSequenceRows and pushSetBidSummaryToSequence push BOM and total rows to Sequence MCP", async () => {
  const summary: SetBidSummary = {
    setName: "Permit Bid Set",
    generatedAt: "2026-12-17",
    sheetCount: 3,
    supersededSkipped: 0,
    markupCount: 4,
    totalLength: 100,
    totalArea: 450,
    totalVolume: 200,
    totalCount: 6,
    totalEstimatedCost: 2450.5,
    sheets: [],
    subjects: [],
    assemblyBom: [
      {
        assemblyId: "concrete-slab",
        assemblyName: "Concrete Slab",
        componentId: "conc-cy",
        componentName: "Ready-Mix Concrete",
        unit: "CY",
        quantity: 12.5,
        totalCost: 2450.5,
        markupIds: ["m1"],
      },
    ],
  };

  const rows = buildSetBidSequenceRows(summary);
  assert.equal(rows.length, 2);
  assert.match(rows[0]!.title, /Concrete Slab: Ready-Mix Concrete/);
  assert.equal(rows[1]!.kind, "total");

  const calls: { url: string; body: Record<string, unknown> }[] = [];
  const fakeFetch: typeof fetch = async (input, init) => {
    calls.push({ url: String(input), body: JSON.parse(String(init?.body ?? "{}")) });
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: "1", result: { structuredContent: { rowId: "r-1" } } }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };

  const res = await pushSetBidSummaryToSequence({
    serverUrl: "https://sequence.example.com",
    token: "ams_test",
    roomId: "room-1",
    sheetId: "sheet-1",
    summary,
    fetchImpl: fakeFetch,
  });

  assert.equal(res.pushed, 2);
  assert.equal(calls.length, 2);
  assert.equal(calls[0]!.url, "https://sequence.example.com/mcp");
});
