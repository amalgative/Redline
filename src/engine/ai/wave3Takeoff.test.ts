import { test } from "node:test";
import assert from "node:assert/strict";
import {
  formatBatchSheetMarkdown,
  runBatchSheetPrompt,
} from "./batchSheetPrompt.ts";
import { deduplicateSpaceName, suggestSpaceNameFromTextRuns } from "./spaceAutoName.ts";
import { hasMarkdownTable, isNumericCell, parseMarkdownTableAt } from "./markdownTableCsv.ts";
import type { TextRun } from "../render/PdfRenderer.ts";

test("runBatchSheetPrompt runs sequentially, isolates errors, and honors AbortSignal", async () => {
  const sheets = [
    { docId: "d1", page: 0, sheetLabel: "A-101", text: "Plan 1" },
    { docId: "d1", page: 1, sheetLabel: "A-102", text: "Plan 2" },
    { docId: "d1", page: 2, sheetLabel: "A-103", text: "Plan 3" },
  ];
  const progress: string[] = [];
  const res = await runBatchSheetPrompt(
    sheets,
    "Check scales",
    async (s) => {
      if (s.sheetLabel === "A-102") throw new Error("timeout");
      return `OK ${s.sheetLabel}`;
    },
    { onProgress: (p) => progress.push(`${p.done}/${p.total}:${p.current}`) },
  );
  assert.equal(res.cancelled, false);
  assert.equal(res.results.length, 3);
  assert.equal(res.results[0]!.ok, true);
  assert.equal(res.results[1]!.ok, false);
  assert.equal(res.results[2]!.ok, true);
  assert.equal(progress[0], "0/3:A-101");
  assert.equal(progress[progress.length - 1], "3/3:");

  const md = formatBatchSheetMarkdown("Check scales", res.results, false);
  assert.match(md, /2 ok · 1 failed/);
  assert.match(md, /\| A-102 \| Error \| timeout \|/);

  const ac = new AbortController();
  const aborted = await runBatchSheetPrompt(
    sheets,
    "Check scales",
    async (s) => {
      ac.abort();
      return `OK ${s.sheetLabel}`;
    },
    { signal: ac.signal },
  );
  assert.equal(aborted.cancelled, true);
  assert.equal(aborted.results.length, 1);
});

test("suggestSpaceNameFromTextRuns scores room label + code inside polygon and ignores dimensions", () => {
  const poly = [
    { x: 0, y: 0 },
    { x: 200, y: 0 },
    { x: 200, y: 200 },
    { x: 0, y: 200 },
  ];
  const runs: TextRun[] = [
    { str: "12'-6\"", x: 20, y: 20, width: 40, height: 10 },
    { str: "101", x: 60, y: 80, width: 30, height: 12 },
    { str: "CONFERENCE", x: 50, y: 110, width: 90, height: 14 },
    { str: "OUTSIDE LOBBY", x: 300, y: 100, width: 90, height: 18 },
  ];
  const suggestion = suggestSpaceNameFromTextRuns(runs, poly);
  assert.ok(suggestion);
  assert.equal(suggestion.name, "101 CONFERENCE");
  assert.equal(suggestion.code, "101");
  assert.ok(suggestion.confidence >= 0.7);
  assert.ok(!suggestion.candidates.includes("OUTSIDE LOBBY"));
  assert.ok(!suggestion.candidates.includes("12'-6\""));
});

test("deduplicateSpaceName preserves unique names and suffixes case-insensitive collisions", () => {
  const existing = [{ name: "101 CONFERENCE" }, { name: "101 Conference (2)" }];
  assert.equal(deduplicateSpaceName("102 OFFICE", existing), "102 OFFICE");
  assert.equal(deduplicateSpaceName("101 conference", existing), "101 conference (3)");
});

test("parseMarkdownTableAt parses alignments, escaped pipes, ragged rows, and rejects non-tables", () => {
  const lines = [
    "Intro text",
    "| Item | Qty | Note | Status |",
    "| :--- | ---: | :---: | --- |",
    "| Door A\\|B | 12 | OK |",
    "| Window | 5 | Wait | Open | Extra |",
    "After table",
  ];
  assert.equal(parseMarkdownTableAt(lines, 0), null);
  const tbl = parseMarkdownTableAt(lines, 1);
  assert.ok(tbl);
  assert.deepEqual(tbl.headers, ["Item", "Qty", "Note", "Status"]);
  assert.deepEqual(tbl.aligns, ["left", "right", "center", "left"]);
  assert.equal(tbl.rows.length, 2);
  assert.deepEqual(tbl.rows[0], ["Door A|B", "12", "OK", ""]);
  assert.deepEqual(tbl.rows[1], ["Window", "5", "Wait", "Open"]);
  assert.equal(tbl.nextIndex, 5);
  assert.equal(hasMarkdownTable(lines.join("\n")), true);
  assert.equal(hasMarkdownTable("Just a paragraph\n| only | one row |"), false);
  assert.equal(isNumericCell("1,250.5"), true);
  assert.equal(isNumericCell("$145.00"), true);
  assert.equal(isNumericCell("10%"), true);
  assert.equal(isNumericCell("-2"), true);
  assert.equal(isNumericCell("A-102"), false);
});
