import { test } from "node:test";
import assert from "node:assert/strict";
import {
  applyQuantityLinksToXlsx,
  buildLinkedTemplateXlsx,
  computeQuantityValue,
  inspectXlsxSheets,
  type QuantityBinding,
  type QuantitySourceDoc,
} from "./quantityLink.ts";
import { readZip } from "./zipArchive.ts";
import type { CountMarkup, Markup } from "../scene/markup.ts";
import type { DocCalibration } from "../measure/calibration.ts";

function sampleSources(): QuantitySourceDoc[] {
  const cal: DocCalibration = {
    default: { scaleX: 1 / 72, scaleY: 1 / 72, isAnisotropic: false, unit: "foot" },
    pages: {},
    regions: [],
  };
  const spaces = [
    {
      id: "sp-1",
      page: 0,
      name: "Kitchen",
      color: "#2b7de9",
      points: [{ x: 0, y: 0 }, { x: 400, y: 0 }, { x: 400, y: 400 }, { x: 0, y: 400 }],
    },
  ];
  const m1: CountMarkup = {
    id: "m1",
    type: "count",
    page: 0,
    layerId: null,
    author: "Alice",
    createdAt: 1,
    subject: "LED Fixture",
    strokeColor: "#e53935",
    strokeWidth: 2,
    strokeOpacity: 1,
    fillColor: "#e53935",
    fillOpacity: 1,
    lineStyle: "solid",
    x: 100,
    y: 100,
  };
  const m2: Markup = {
    id: "m2",
    type: "area",
    page: 0,
    layerId: null,
    author: "Alice",
    createdAt: 2,
    subject: "Concrete Slab",
    strokeColor: "#1e88e5",
    strokeWidth: 2,
    strokeOpacity: 1,
    fillColor: "#1e88e5",
    fillOpacity: 0.25,
    lineStyle: "solid",
    points: [{ x: 100, y: 100 }, { x: 244, y: 100 }, { x: 244, y: 244 }, { x: 100, y: 244 }],
    depth: 0.5,
  };
  return [
    { docName: "E-101.pdf", markups: [m1, m2], calibration: cal, spaces },
    { docName: "E-102.pdf", markups: [{ ...m1, id: "m3", x: 600, y: 600 }], calibration: cal, spaces: [] },
  ];
}

test("computeQuantityValue aggregates count, area, and depth volume across docs and space filters", () => {
  const sources = sampleSources();
  assert.equal(
    computeQuantityValue({ id: "1", sheetName: "Estimate", cellRef: "C2", subject: "LED Fixture", metric: "count" }, sources),
    2,
  );
  assert.equal(
    computeQuantityValue({ id: "2", sheetName: "Estimate", cellRef: "C3", subject: "LED Fixture", space: "Kitchen", metric: "count" }, sources),
    1,
  );
  assert.equal(
    computeQuantityValue({ id: "3", sheetName: "Estimate", cellRef: "C4", subject: "Concrete Slab", metric: "area" }, sources),
    4,
  );
  assert.equal(
    computeQuantityValue({ id: "4", sheetName: "Estimate", cellRef: "C5", subject: "Concrete Slab", metric: "volume" }, sources),
    2,
  );
});

test("buildLinkedTemplateXlsx + inspectXlsxSheets + applyQuantityLinksToXlsx preserve formulas and styles", async () => {
  const sources = sampleSources();
  const bindings: QuantityBinding[] = [
    { id: "b1", sheetName: "Estimate", cellRef: "B2", subject: "LED Fixture", metric: "count" },
    { id: "b2", sheetName: "Estimate", cellRef: "B3", subject: "Concrete Slab", metric: "area" },
    { id: "b3", sheetName: "NoSuchSheet", cellRef: "B4", subject: "LED Fixture", metric: "count" },
  ];
  const initial = buildLinkedTemplateXlsx(bindings.slice(0, 2), sources);
  const sheetNames = await inspectXlsxSheets(initial);
  assert.deepEqual(sheetNames, ["Estimate", "Redline Links"]);

  // Inject an existing styled formula cell into sheet1 to verify it survives patching untouched.
  const origMap = await readZip(initial);
  const s1Xml = new TextDecoder().decode(origMap.get("xl/worksheets/sheet1.xml")!);
  const styledS1 = s1Xml.replace(
    "<row r=\"2\">",
    "<row r=\"2\"><c r=\"C2\" s=\"1\"><f>B2*25</f></c>",
  );
  // Also replace B2 with styled old value to ensure s="1" is preserved when updated.
  const styledS1b = styledS1.replace('<c r="B2" t="n"><v>2</v></c>', '<c r="B2" s="1" t="n"><v>999</v></c>');
  origMap.set("xl/worksheets/sheet1.xml", new TextEncoder().encode(styledS1b));
  const { buildZip } = await import("./zipArchive.ts");
  const patchedInput = buildZip([...origMap.entries()].map(([name, data]) => ({ name, data })));

  const res = await applyQuantityLinksToXlsx(patchedInput, bindings, sources);
  assert.equal(res.updated, 2);
  assert.deepEqual(res.missingSheets, ["NoSuchSheet"]);

  const outZip = await readZip(res.bytes);
  const outS1 = new TextDecoder().decode(outZip.get("xl/worksheets/sheet1.xml")!);
  const outWb = new TextDecoder().decode(outZip.get("xl/workbook.xml")!);
  assert.match(outS1, /<c r="B2" s="1" t="n"><v>2<\/v><\/c>/);
  assert.match(outS1, /<c r="C2" s="1"><f>B2\*25<\/f><\/c>/);
  assert.match(outWb, /fullCalcOnLoad="1"/);
});

test("QuantityBinding preserves optional persisted Sequence row and column identifiers", () => {
  const b: QuantityBinding = {
    id: "seq-1",
    sheetName: "Takeoff",
    cellRef: "B2",
    subject: "LED Fixture",
    metric: "count",
    sequenceRowId: "row-42",
    sequenceColumnId: "col-qty",
  };
  const roundTripped = JSON.parse(JSON.stringify(b)) as QuantityBinding;
  assert.equal(roundTripped.sequenceRowId, "row-42");
  assert.equal(roundTripped.sequenceColumnId, "col-qty");
});

test("computeQuantityValue supports wallArea, custom formula column rollups, and wastePct multipliers", async () => {
  const { ESTIMATING_COL_IDS, ESTIMATING_COLUMN_PRESETS } = await import("../scene/estimating.ts");
  const markups: Markup[] = [
    {
      id: "m_wall",
      type: "length",
      page: 0,
      layerId: null,
      author: "Est",
      createdAt: 1,
      subject: "Partition Wall",
      strokeColor: "#1e88e5",
      strokeWidth: 2,
      strokeOpacity: 1,
      fillColor: null,
      fillOpacity: 1,
      lineStyle: "solid",
      x1: 0,
      y1: 0,
      x2: 720,
      y2: 0, // 10 ft at 72 pt/ft
      depth: 9, // wallArea = 90 ft2
      custom: {
        [ESTIMATING_COL_IDS.unitCost]: "5",
        [ESTIMATING_COL_IDS.wastePct]: "0",
      },
    },
  ];
  const sources: QuantitySourceDoc[] = [
    {
      docName: "A-101.pdf",
      markups,
      calibration: { default: { scaleX: 1 / 72, scaleY: 1 / 72, isAnisotropic: false, unit: "foot" }, pages: {}, regions: [] },
      customColumns: ESTIMATING_COLUMN_PRESETS,
    },
  ];

  assert.equal(
    computeQuantityValue({ id: "b1", sheetName: "S", cellRef: "B2", subject: "Partition Wall", metric: "wallArea" }, sources),
    90,
  );
  assert.equal(
    computeQuantityValue({ id: "b2", sheetName: "S", cellRef: "B3", subject: "Partition Wall", metric: "length", wastePct: 10 }, sources),
    11,
  );
  assert.equal(
    computeQuantityValue(
      {
        id: "b3",
        sheetName: "S",
        cellRef: "B4",
        subject: "Partition Wall",
        metric: "custom",
        customColumnId: ESTIMATING_COL_IDS.materialCost,
      },
      sources,
    ),
    50,
  );
});
