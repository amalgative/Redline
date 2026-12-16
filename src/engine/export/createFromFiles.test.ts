import test from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import {
  classifyDropOrInputFile,
  classifyExternalBridgeFile,
  createPdfFromInputs,
  htmlToBlocks,
  markdownToBlocks,
  parseCsvRows,
} from "./createFromFiles.ts";

// 1x1 valid RGBA PNG
const TINY_PNG = Uint8Array.from(
  atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7+fX0AAAAASUVORK5CYII="),
  (c) => c.charCodeAt(0),
);

test("classifyDropOrInputFile classifies PDF, .amed, images, and structured text", () => {
  assert.equal(classifyDropOrInputFile("A101.PDF"), "pdf");
  assert.equal(classifyDropOrInputFile("bundle.amed"), "amed");
  assert.equal(classifyDropOrInputFile("photo.png"), "image");
  assert.equal(classifyDropOrInputFile("photo.webp"), "image");
  assert.equal(classifyDropOrInputFile("notes.md"), "markdown");
  assert.equal(classifyDropOrInputFile("schedule.csv"), "csv");
  assert.equal(classifyDropOrInputFile("spec.html"), "html");
  assert.equal(classifyDropOrInputFile("readme.txt"), "text");
  assert.equal(classifyDropOrInputFile("archive.zip"), null);
});

test("parseCsvRows handles quoted commas, doubled quotes, and CRLF", () => {
  const rows = parseCsvRows("\"Item, Desc\",\"Qty\",\"Note\"\r\n\"Door \"\"A\"\"\",4,Open\r\n");
  assert.deepEqual(rows, [
    ["Item, Desc", "Qty", "Note"],
    ["Door \"A\"", "4", "Open"],
  ]);
});

test("markdownToBlocks and htmlToBlocks extract headings, lists, code, and tables cleanly", () => {
  const md = markdownToBlocks("# Sheet Index\n\n- A101 Floor Plan\n\n```ts\nconst ok = true;\n```\n\n| Sheet | Name |\n|---|---|\n| A101 | Plan |");
  assert.equal(md[0]?.kind, "heading");
  assert.equal(md[1]?.kind, "list");
  assert.equal(md[2]?.kind, "code");
  assert.equal(md[3]?.kind, "table");

  const html = htmlToBlocks("<script>evil()</script><h1>Report</h1><p>Hello &amp; welcome</p><table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table>");
  assert.equal(html[0]?.kind, "heading");
  assert.equal(html[1]?.kind, "paragraph");
  assert.equal(html[2]?.kind, "table");
});

test("createPdfFromInputs converts PNG + Markdown + CSV + HTML + TXT into a multi-page PDF", async () => {
  const enc = new TextEncoder();
  const res = await createPdfFromInputs([
    { name: "site-photo.png", bytes: TINY_PNG },
    { name: "notes.md", bytes: enc.encode("# Punch List\n\n1. Check lobby door") },
    { name: "takeoff.csv", bytes: enc.encode("Tag,Count\nVAV-1,12\nVAV-2,8\n") },
    { name: "summary.html", bytes: enc.encode("<h2>Summary</h2><p>Ready for review.</p>") },
    { name: "log.txt", bytes: enc.encode("Line 1 — check α/β\nLine 2") },
  ]);
  assert.equal(res.convertedCount, 5);
  assert.equal(res.skipped.length, 0);
  assert.ok(res.pageCount >= 5);
  const parsed = await PDFDocument.load(res.bytes);
  assert.equal(parsed.getPageCount(), res.pageCount);
});

test("classifyExternalBridgeFile detects Office and CAD formats cleanly", () => {
  assert.equal(classifyExternalBridgeFile("Specs.docx"), "office");
  assert.equal(classifyExternalBridgeFile("Estimate.XLSX"), "office");
  assert.equal(classifyExternalBridgeFile("Deck.pptx"), "office");
  assert.equal(classifyExternalBridgeFile("FloorPlan.dxf"), "cad");
  assert.equal(classifyExternalBridgeFile("Detail.DWG"), "cad");
  assert.equal(classifyExternalBridgeFile("photo.png"), null);
});
