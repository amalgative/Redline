import test from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import {
  parseAsciiDxf,
  parseDraftDto,
  renderAiToPdf,
  renderCad3dSheetToPdf,
  renderDraftDtoToPdf,
  renderDxfToPdf,
  renderSvgToPdf,
} from "./draftConvert.ts";

test("parseDraftDto & renderDraftDtoToPdf convert Draft .amdr and .amsys DTOs into scaled PDFs with parameter sheet", async () => {
  const json = JSON.stringify({
    format: "amdr-sqlite",
    name: "bracket.amsys",
    document: {
      system: {
        meta: { name: "Cantilever Bracket" },
        parameters: [
          { name: "span", kind: "length", default: 1200, formula: "bay / 2" },
          { name: "thickness", kind: "length", default: 12 },
        ],
      },
    },
    layers: [
      { id: "l-0", name: "Outline", color: "#d8dce3", on: true, frozen: false, plot: true },
      { id: "l-hid", name: "Hidden", color: "#ff0000", on: false, frozen: false, plot: true },
    ],
    entities: [
      { id: "e1", type: "line", layerId: "l-0", a: { x: 0, y: 0 }, b: { x: 100, y: 0 } },
      { id: "e2", type: "circle", layerId: "l-0", center: { x: 50, y: 50 }, radius: 15 },
      { id: "e3", type: "arc", layerId: "l-0", center: { x: 50, y: 50 }, radius: 25, startAngle: 0, endAngle: Math.PI },
      { id: "e4", type: "polyline", layerId: "l-0", vertices: [{ x: 0, y: 0 }, { x: 100, y: 100 }], closed: true },
      { id: "e5", type: "text", layerId: "l-0", at: { x: 10, y: 80 }, content: "SEC A-A", height: 10 },
      { id: "e6", type: "line", layerId: "l-hid", a: { x: 0, y: 0 }, b: { x: 50, y: 50 } },
    ],
  });

  const model = parseDraftDto(json, "bracket.amsys");
  assert.equal(model.layers.length, 2);
  assert.equal(model.entities.length, 6);
  assert.equal(model.parameters.length, 2);

  const bytes = await renderDraftDtoToPdf(model);
  const doc = await PDFDocument.load(bytes);
  assert.equal(doc.getPageCount(), 2, "1 geometry sheet + 1 .amsys parameter summary page");
});

test("parseAsciiDxf & renderDxfToPdf convert ASCII DXF entities into vector PDF and return null for binary DXF", async () => {
  const enc = new TextEncoder();
  const dxf = [
    "0", "SECTION",
    "2", "ENTITIES",
    "0", "LINE", "8", "WALLS", "10", "0", "20", "0", "11", "200", "21", "0",
    "0", "CIRCLE", "8", "FIXT", "10", "100", "20", "60", "40", "20",
    "0", "LWPOLYLINE", "8", "WALLS", "70", "1", "10", "10", "20", "10", "10", "190", "20", "10", "10", "190", "20", "90",
    "0", "TEXT", "8", "ANNO", "10", "20", "20", "40", "40", "8", "1", "ROOM 101",
    "0", "ENDSEC",
    "0", "EOF",
  ].join("\n");

  const model = parseAsciiDxf(enc.encode(dxf), "floor.dxf");
  assert.ok(model);
  assert.equal(model.entities.length, 4);
  const pdf = await renderDxfToPdf(enc.encode(dxf), "floor.dxf");
  assert.ok(pdf);
  const doc = await PDFDocument.load(pdf);
  assert.equal(doc.getPageCount(), 1);

  const binHdr = Uint8Array.from([
    0x41, 0x75, 0x74, 0x6f, 0x43, 0x41, 0x44, 0x20, 0x42, 0x69, 0x6e, 0x61, 0x72, 0x79, 0x20, 0x44, 0x58, 0x46, 0x0d, 0x0a,
  ]);
  assert.equal(await renderDxfToPdf(binHdr, "binary.dxf"), null);
});

test("renderSvgToPdf and renderAiToPdf handle vector SVG and PDF-compatible .ai streams", async () => {
  const enc = new TextEncoder();
  const svg = `<svg viewBox="0 0 200 100"><rect x="10" y="10" width="80" height="40" stroke="#c62828"/><circle cx="140" cy="50" r="20" stroke="#111111"/><text x="20" y="80">DETAIL</text></svg>`;
  const svgPdf = await renderSvgToPdf(enc.encode(svg), "detail.svg");
  assert.equal((await PDFDocument.load(svgPdf)).getPageCount(), 1);

  const sampleDoc = await PDFDocument.create();
  sampleDoc.addPage([300, 200]);
  const aiBytes = await sampleDoc.save();
  const aiOut = await renderAiToPdf(aiBytes, "logo.ai");
  assert.equal((await PDFDocument.load(aiOut)).getPageCount(), 1);
});

test("renderCad3dSheetToPdf converts STL mesh projections and IFC/STEP BIM summaries to PDF", async () => {
  const enc = new TextEncoder();
  const stl = [
    "solid wedge",
    "facet normal 0 0 1",
    "outer loop",
    "vertex 0 0 0",
    "vertex 10 0 0",
    "vertex 0 10 5",
    "endloop",
    "endfacet",
    "endsolid wedge",
  ].join("\n");
  const stlPdf = await renderCad3dSheetToPdf(enc.encode(stl), "stl", "wedge.stl");
  assert.equal((await PDFDocument.load(stlPdf)).getPageCount(), 1);

  const ifc = "HEADER;FILE_SCHEMA(('IFC4'));ENDSEC;DATA;#1=IFCPROJECT('a',$,'Tower');#2=IFCWALL('b',$,'W1');#3=IFCWALL('c',$,'W2');ENDSEC;";
  const ifcPdf = await renderCad3dSheetToPdf(enc.encode(ifc), "ifc", "tower.ifc");
  assert.equal((await PDFDocument.load(ifcPdf)).getPageCount(), 1);

  const step = "HEADER;FILE_DESCRIPTION(('Assembly'),'2;1');FILE_SCHEMA(('AP214'));ENDSEC;DATA;#1=PRODUCT('P1','Frame');ENDSEC;";
  const stepPdf = await renderCad3dSheetToPdf(enc.encode(step), "step", "frame.step");
  assert.equal((await PDFDocument.load(stepPdf)).getPageCount(), 1);
});

test("parseDraftDto & renderDraftDtoToPdf tolerate Draft 1a65b18c optional studios payload in .amdr", async () => {
  const json = JSON.stringify({
    format: "amdr-sqlite",
    name: "studios-plan.amdr",
    document: {
      studios: {
        mep: { runs: [] },
        coordination: { statuses: {} },
      },
      layers: [{ id: "0", name: "Walls", color: "#111827", on: true }],
      entities: [
        { id: "l1", type: "line", layerId: "0", a: { x: 0, y: 0 }, b: { x: 100, y: 0 } },
      ],
    },
  });
  const model = parseDraftDto(json, "studios-plan.amdr");
  assert.equal(model.entities.length, 1);
  const pdfBytes = await renderDraftDtoToPdf(model);
  const pdf = await PDFDocument.load(pdfBytes);
  assert.equal(pdf.getPageCount(), 1);
});
