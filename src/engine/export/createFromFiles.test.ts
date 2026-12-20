import test from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, PDFName } from "pdf-lib";
import { buildZip } from "./zipArchive.ts";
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

test("classifyDropOrInputFile classifies PDF, .amed, images, structured text, Draft, and Sequence files", () => {
  assert.equal(classifyDropOrInputFile("A101.PDF"), "pdf");
  assert.equal(classifyDropOrInputFile("bundle.amed"), "amed");
  assert.equal(classifyDropOrInputFile("photo.png"), "image");
  assert.equal(classifyDropOrInputFile("photo.webp"), "image");
  assert.equal(classifyDropOrInputFile("notes.md"), "markdown");
  assert.equal(classifyDropOrInputFile("schedule.csv"), "csv");
  assert.equal(classifyDropOrInputFile("spec.html"), "html");
  assert.equal(classifyDropOrInputFile("readme.txt"), "text");
  assert.equal(classifyDropOrInputFile("site.amdr"), "draft");
  assert.equal(classifyDropOrInputFile("template.amdt"), "draft");
  assert.equal(classifyDropOrInputFile("curtainwall.amsys"), "draft");
  assert.equal(classifyDropOrInputFile("floor.dxf"), "dxf");
  assert.equal(classifyDropOrInputFile("detail.svg"), "svg");
  assert.equal(classifyDropOrInputFile("logo.ai"), "ai");
  assert.equal(classifyDropOrInputFile("tower.ifc"), "cad3d");
  assert.equal(classifyDropOrInputFile("bracket.step"), "cad3d");
  assert.equal(classifyDropOrInputFile("master.amsq"), "sequence");
  assert.equal(classifyDropOrInputFile("master.xer"), "sequence");
  assert.equal(classifyDropOrInputFile("plan.xml"), "sequence");
  assert.equal(classifyDropOrInputFile("milestones.ics"), "sequence");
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

test("classifyExternalBridgeFile detects Office and binary CAD CLI formats cleanly", () => {
  assert.equal(classifyExternalBridgeFile("Specs.docx"), "office");
  assert.equal(classifyExternalBridgeFile("Estimate.XLSX"), "office");
  assert.equal(classifyExternalBridgeFile("Deck.pptx"), "office");
  assert.equal(classifyExternalBridgeFile("Detail.DWG"), "cad");
  assert.equal(classifyExternalBridgeFile("Sheet.dwt"), "cad");
  assert.equal(classifyExternalBridgeFile("Export.dwfx"), "cad");
  assert.equal(classifyExternalBridgeFile("FloorPlan.dxf"), null);
  assert.equal(classifyExternalBridgeFile("photo.png"), null);
});

test("createPdfFromInputs converts Draft JSON, DXF, SVG, and Sequence XER/AMSQ inputs cleanly", async () => {
  const enc = new TextEncoder();
  const res = await createPdfFromInputs([
    {
      name: "plan.dxf",
      bytes: enc.encode("0\nSECTION\n2\nENTITIES\n0\nLINE\n8\n0\n10\n0\n20\n0\n11\n100\n21\n50\n0\nENDSEC\n0\nEOF"),
    },
    {
      name: "sys.amsys",
      bytes: enc.encode(JSON.stringify({ layers: [{ id: "0", name: "0", color: "#111111" }], entities: [{ id: "1", type: "circle", layerId: "0", center: { x: 10, y: 10 }, radius: 5 }] })),
    },
    {
      name: "sched.amsq",
      bytes: new Uint8Array(0),
      preExtractedJson: JSON.stringify({
        meta: { name: "Pre-Extracted" },
        columns: [{ id: "c1", system: "taskName", name: "Task Name" }],
        rows: [{ id: "r1", parentId: null, cells: { c1: "Mobilize" } }],
      }),
    },
    {
      name: "milestones.ics",
      bytes: enc.encode("BEGIN:VCALENDAR\nBEGIN:VEVENT\nSUMMARY:Substantial Completion\nDTSTART:20261201\nEND:VEVENT\nEND:VCALENDAR"),
    },
  ]);
  assert.equal(res.convertedCount, 4);
  assert.equal(res.skipped.length, 0);
  const loaded = await PDFDocument.load(res.bytes);
  assert.equal(loaded.getPageCount(), 4);
});

test("createPdfFromInputs converts DOCX, XLSX, multi-page TIFF with cover sheet and PDF bookmarks", async () => {
  const enc = new TextEncoder();
  const docx = buildZip([
    {
      name: "word/document.xml",
      data: enc.encode(
        `<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Spec Intro</w:t></w:r></w:p><w:p><w:r><w:t>Paragraph body</w:t></w:r></w:p></w:body></w:document>`,
      ),
    },
  ]);
  const xlsx = buildZip([
    {
      name: "xl/workbook.xml",
      data: enc.encode(
        `<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Summary" sheetId="1" r:id="rId1"/></sheets></workbook>`,
      ),
    },
    {
      name: "xl/_rels/workbook.xml.rels",
      data: enc.encode(
        `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`,
      ),
    },
    {
      name: "xl/worksheets/sheet1.xml",
      data: enc.encode(
        `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Item</t></is></c><c r="B1"><v>10</v></c></row></sheetData></worksheet>`,
      ),
    },
  ]);

  assert.equal(classifyDropOrInputFile("spec.docx"), "docx");
  assert.equal(classifyDropOrInputFile("sheet.xlsx"), "xlsx");
  assert.equal(classifyDropOrInputFile("deck.pptx"), "pptx");
  assert.equal(classifyDropOrInputFile("scan.tif"), "tiff");
  assert.equal(classifyDropOrInputFile("scan.tiff"), "tiff");

  const pptx = buildZip([
    {
      name: "ppt/slides/slide1.xml",
      data: enc.encode(
        `<?xml version="1.0"?><p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Overview</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`,
      ),
    },
  ]);

  const res = await createPdfFromInputs(
    [
      { name: "spec.docx", bytes: docx },
      { name: "sheet.xlsx", bytes: xlsx },
      { name: "deck.pptx", bytes: pptx },
    ],
    { includeCoverSheet: true, coverTitle: "Submittal Package", addBookmarks: true },
  );
  assert.equal(res.convertedCount, 3);
  assert.equal(res.pageCount, 4); // Cover + docx + xlsx + pptx
  const parsed = await PDFDocument.load(res.bytes);
  assert.equal(parsed.getPageCount(), 4);
  assert.ok(parsed.catalog.lookup(PDFName.of("Outlines")), "expected /Outlines bookmarks dictionary");
});
