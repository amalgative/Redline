import test from "node:test";
import assert from "node:assert/strict";
import { buildZip } from "./zipArchive.ts";
import { parseDocxToBlocks, parsePptxToSlides, parseXlsxToSheets } from "./officeToBlocks.ts";

const enc = new TextEncoder();

test("parseDocxToBlocks parses headings, list items, paragraphs, and tables from .docx ZIP", async () => {
  const documentXml = `<?xml version="1.0" encoding="UTF-8"?>
    <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:body>
        <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Project Spec</w:t></w:r></w:p>
        <w:p><w:r><w:t>General &amp; structural notes.</w:t></w:r></w:p>
        <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/></w:numPr></w:pPr><w:r><w:t>Verify rebar cover</w:t></w:r></w:p>
        <w:tbl>
          <w:tr>
            <w:tc><w:p><w:r><w:t>Item</w:t></w:r></w:p></w:tc>
            <w:tc><w:p><w:r><w:t>Qty</w:t></w:r></w:p></w:tc>
          </w:tr>
          <w:tr>
            <w:tc><w:p><w:r><w:t>Beam B1</w:t></w:r></w:p></w:tc>
            <w:tc><w:p><w:r><w:t>6</w:t></w:r></w:p></w:tc>
          </w:tr>
        </w:tbl>
      </w:body>
    </w:document>`;
  const zip = buildZip([{ name: "word/document.xml", data: enc.encode(documentXml) }]);
  const blocks = await parseDocxToBlocks(zip);
  assert.equal(blocks.length, 4);
  assert.deepEqual(blocks[0], { kind: "heading", level: 1, text: "Project Spec" });
  assert.deepEqual(blocks[1], { kind: "paragraph", text: "General & structural notes." });
  assert.deepEqual(blocks[2], { kind: "list", text: "• Verify rebar cover" });
  assert.deepEqual(blocks[3], {
    kind: "table",
    rows: [
      ["Item", "Qty"],
      ["Beam B1", "6"],
    ],
  });
});

test("parseXlsxToSheets resolves shared strings, inline strings, numbers, and sparse columns", async () => {
  const wbXml = `<?xml version="1.0"?>
    <workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
      <sheets><sheet name="Takeoff" sheetId="1" r:id="rId1"/></sheets>
    </workbook>`;
  const relsXml = `<?xml version="1.0"?>
    <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
      <Relationship Id="rId1" Target="worksheets/sheet1.xml"/>
    </Relationships>`;
  const ssXml = `<?xml version="1.0"?>
    <sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
      <si><t>Tag</t></si>
      <si><t>VAV-1</t></si>
    </sst>`;
  const sheetXml = `<?xml version="1.0"?>
    <worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
      <sheetData>
        <row r="1">
          <c r="A1" t="s"><v>0</v></c>
          <c r="C1" t="inlineStr"><is><t>CFM</t></is></c>
        </row>
        <row r="2">
          <c r="A2" t="s"><v>1</v></c>
          <c r="B2" t="b"><v>1</v></c>
          <c r="C2"><v>450</v></c>
        </row>
      </sheetData>
    </worksheet>`;
  const zip = buildZip([
    { name: "xl/workbook.xml", data: enc.encode(wbXml) },
    { name: "xl/_rels/workbook.xml.rels", data: enc.encode(relsXml) },
    { name: "xl/sharedStrings.xml", data: enc.encode(ssXml) },
    { name: "xl/worksheets/sheet1.xml", data: enc.encode(sheetXml) },
  ]);
  const sheets = await parseXlsxToSheets(zip);
  assert.equal(sheets.length, 1);
  assert.equal(sheets[0]!.name, "Takeoff");
  assert.deepEqual(sheets[0]!.rows, [
    ["Tag", "", "CFM"],
    ["VAV-1", "TRUE", "450"],
  ]);
});

test("parsePptxToSlides parses ordered slides, titles, bullets, and tables from .pptx ZIP", async () => {
  const presXml = `<?xml version="1.0"?>
    <p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
      <p:sldSz cx="12192000" cy="6858000"/>
      <p:sldIdLst>
        <p:sldId id="256" r:id="rId1"/>
        <p:sldId id="257" r:id="rId2"/>
      </p:sldIdLst>
    </p:presentation>`;
  const relsXml = `<?xml version="1.0"?>
    <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
      <Relationship Id="rId1" Target="slides/slide1.xml"/>
      <Relationship Id="rId2" Target="slides/slide2.xml"/>
    </Relationships>`;
  const s1Xml = `<?xml version="1.0"?>
    <p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
      <p:cSld><p:spTree>
        <p:sp><p:nvSpPr><p:nvPr><p:ph type="ctrTitle"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Kickoff Deck</a:t></a:r></a:p></p:txBody></p:sp>
        <p:sp><p:txBody><a:p><a:pPr><a:buChar char="•"/></a:pPr><a:r><a:t>Scope &amp; Schedule</a:t></a:r></a:p></p:txBody></p:sp>
      </p:spTree></p:cSld>
    </p:sld>`;
  const s2Xml = `<?xml version="1.0"?>
    <p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
      <p:cSld><p:spTree>
        <p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Milestones</a:t></a:r></a:p></p:txBody></p:sp>
        <a:tbl><a:tr><a:tc><a:txBody><a:p><a:r><a:t>Phase</a:t></a:r></a:p></a:txBody></a:tc><a:tc><a:txBody><a:p><a:r><a:t>Date</a:t></a:r></a:p></a:txBody></a:tc></a:tr></a:tbl>
      </p:spTree></p:cSld>
    </p:sld>`;
  const zip = buildZip([
    { name: "ppt/presentation.xml", data: enc.encode(presXml) },
    { name: "ppt/_rels/presentation.xml.rels", data: enc.encode(relsXml) },
    { name: "ppt/slides/slide1.xml", data: enc.encode(s1Xml) },
    { name: "ppt/slides/slide2.xml", data: enc.encode(s2Xml) },
  ]);
  const slides = await parsePptxToSlides(zip);
  assert.equal(slides.length, 2);
  assert.equal(slides[0]!.title, "Kickoff Deck");
  assert.equal(slides[0]!.widthPt, 960);
  assert.equal(slides[0]!.heightPt, 540);
  assert.deepEqual(slides[0]!.blocks[1], { kind: "list", text: "• Scope & Schedule" });
  assert.equal(slides[1]!.title, "Milestones");
  assert.deepEqual(slides[1]!.blocks[1], { kind: "table", rows: [["Phase", "Date"]] });
});
