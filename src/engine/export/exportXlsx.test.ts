import { test } from "node:test";
import assert from "node:assert/strict";
import { buildMarkupsXlsx } from "./exportXlsx.ts";
import { readZip } from "./zipArchive.ts";
import type { Markup } from "../scene/markup.ts";
import type { DocCalibration } from "../measure/calibration.ts";
import type { Space } from "../spaces/spaces.ts";

test("buildMarkupsXlsx emits valid multi-sheet OOXML workbook with measurements, spaces, and =SUM formulas", async () => {
  const cal: DocCalibration = {
    default: { scaleX: 1 / 72, scaleY: 1 / 72, isAnisotropic: false, unit: "foot" },
    pages: {},
    regions: [],
  };
  const spaces: Space[] = [
    {
      id: "sp-1",
      page: 0,
      name: "Room 101",
      color: "#2b7de9",
      points: [{ x: 0, y: 0 }, { x: 500, y: 0 }, { x: 500, y: 500 }, { x: 0, y: 500 }],
    },
  ];
  const markups: Markup[] = [
    {
      id: "m-len",
      type: "length",
      page: 0,
      layerId: null,
      author: "Alice",
      createdAt: Date.UTC(2026, 11, 16, 10, 0),
      subject: "Wall Run",
      strokeColor: "#e53935",
      strokeWidth: 2,
      strokeOpacity: 1,
      fillColor: null,
      fillOpacity: 1,
      lineStyle: "solid",
      x1: 72,
      y1: 72,
      x2: 216,
      y2: 72,
      comments: "North wall & door <main>",
    },
    {
      id: "m-area",
      type: "area",
      page: 0,
      layerId: null,
      author: "Alice",
      createdAt: Date.UTC(2026, 11, 16, 10, 5),
      subject: "Slab",
      strokeColor: "#1e88e5",
      strokeWidth: 2,
      strokeOpacity: 1,
      fillColor: "#1e88e5",
      fillOpacity: 0.25,
      lineStyle: "solid",
      points: [{ x: 100, y: 100 }, { x: 244, y: 100 }, { x: 244, y: 244 }, { x: 100, y: 244 }],
      depth: 0.5,
    },
    {
      id: "m-cnt",
      type: "count",
      page: 0,
      layerId: null,
      author: "Bob",
      createdAt: Date.UTC(2026, 11, 16, 10, 10),
      subject: "Duplex Receptacle",
      strokeColor: "#43a047",
      strokeWidth: 2,
      strokeOpacity: 1,
      fillColor: "#43a047",
      fillOpacity: 1,
      lineStyle: "solid",
      x: 150,
      y: 150,
    },
  ];

  const bytes = buildMarkupsXlsx({ markups, calibration: cal, spaces, title: "Plan Set" });
  const zip = await readZip(bytes);

  assert.ok(zip.has("[Content_Types].xml"));
  assert.ok(zip.has("xl/workbook.xml"));
  assert.ok(zip.has("xl/worksheets/sheet1.xml"));
  assert.ok(zip.has("xl/worksheets/sheet2.xml"));

  const dec = new TextDecoder();
  const sheet1 = dec.decode(zip.get("xl/worksheets/sheet1.xml")!);
  const sheet2 = dec.decode(zip.get("xl/worksheets/sheet2.xml")!);

  assert.match(sheet1, /Room 101/);
  assert.match(sheet1, /North wall &amp; door &lt;main&gt;/);
  // 144 pt at 72 px/ft = 2 ft
  assert.match(sheet1, /<v>2<\/v>/);
  // 144x144 pt = 2x2 ft = 4 ft2, depth 0.5 => volume 2 ft3
  assert.match(sheet1, /<v>4<\/v>/);

  assert.match(sheet2, /Takeoff Summary|Wall Run/);
  assert.match(sheet2, /<f>SUM\(C2:C4\)<\/f>/);
  assert.match(sheet2, /<f>SUM\(D2:D4\)<\/f>/);
  assert.match(sheet2, /<f>SUM\(E2:E4\)<\/f>/);
  assert.match(sheet2, /<f>SUM\(F2:F4\)<\/f>/);
  assert.match(sheet2, /<f>SUM\(G2:G4\)<\/f>/);
});

test("buildMarkupsXlsx exports typed and formula custom columns with live cell formulas and totals", async () => {
  const cal: DocCalibration = {
    default: { scaleX: 1 / 72, scaleY: 1 / 72, isAnisotropic: false, unit: "foot" },
    pages: {},
    regions: [],
  };
  const customColumns = [
    { id: "c_unit", name: "Unit Cost", type: "number" as const, decimals: 2, currency: "$", includeInTotal: false },
    { id: "c_ext", name: "Extended", type: "formula" as const, formula: "Length * [Unit Cost]", decimals: 2, currency: "$", includeInTotal: true },
  ];
  const markups: Markup[] = [
    {
      id: "m1",
      type: "length",
      page: 0,
      layerId: null,
      author: "Alice",
      createdAt: Date.UTC(2026, 11, 16, 10, 0),
      subject: "Run",
      strokeColor: "#e53935",
      strokeWidth: 2,
      strokeOpacity: 1,
      fillColor: null,
      fillOpacity: 1,
      lineStyle: "solid",
      x1: 0,
      y1: 0,
      x2: 144,
      y2: 0, // 2 ft
      custom: { c_unit: "15" },
    },
  ];
  const bytes = buildMarkupsXlsx({ markups, calibration: cal, customColumns, title: "Cost Sheet" });
  const zip = await readZip(bytes);
  const dec = new TextDecoder();
  const sheet1 = dec.decode(zip.get("xl/worksheets/sheet1.xml")!);
  const sheet2 = dec.decode(zip.get("xl/worksheets/sheet2.xml")!);
  assert.match(sheet1, /Unit Cost/);
  assert.match(sheet1, /Extended/);
  assert.match(sheet1, /Cost Code/);
  assert.match(sheet1, /<f>\(N\(K2\)\*N\(R2\)\)<\/f><v>30<\/v>/);
  assert.match(sheet2, /<f>SUM\(I2:I2\)<\/f><v>30<\/v>/);
});

test("buildMarkupsXlsx adjusts formula column letters when subset columns are selected and honors groupBy + estimating overhead", async () => {
  const { ESTIMATING_COL_IDS, ESTIMATING_COLUMN_PRESETS } = await import("../scene/estimating.ts");
  const cal: DocCalibration = {
    default: { scaleX: 1 / 72, scaleY: 1 / 72, isAnisotropic: false, unit: "foot" },
    pages: {},
    regions: [],
  };
  const spaces: Space[] = [
    {
      id: "sp-1",
      page: 0,
      name: "Mechanical Room",
      color: "#2b7de9",
      points: [{ x: 0, y: 0 }, { x: 400, y: 0 }, { x: 400, y: 400 }, { x: 0, y: 400 }],
    },
  ];
  const markups: Markup[] = [
    {
      id: "m1",
      type: "length",
      page: 0,
      layerId: null,
      author: "Alice",
      createdAt: Date.UTC(2026, 11, 16, 10, 0),
      subject: "Pipe",
      strokeColor: "#e53935",
      strokeWidth: 2,
      strokeOpacity: 1,
      fillColor: null,
      fillOpacity: 1,
      lineStyle: "solid",
      x1: 0,
      y1: 0,
      x2: 144,
      y2: 0, // 2 ft
      custom: {
        [ESTIMATING_COL_IDS.unitCost]: "10",
        [ESTIMATING_COL_IDS.wastePct]: "10",
        [ESTIMATING_COL_IDS.laborHrs]: "0.5",
        [ESTIMATING_COL_IDS.laborRate]: "100",
      },
    },
  ];

  // Filter to only subject (2 cols: Subject, Label) + measurement (5 cols: Length..Unit) => Length is col C (idx 2), Unit Cost is col H (idx 7).
  const bytes = buildMarkupsXlsx({
    markups,
    calibration: cal,
    spaces,
    customColumns: ESTIMATING_COLUMN_PRESETS,
    columns: ["subject", "measurement"],
    groupBy: "space",
    estimating: { overheadPct: 10, profitPct: 5, taxPct: 8 },
  });
  const zip = await readZip(bytes);
  const dec = new TextDecoder();
  const sheet1 = dec.decode(zip.get("xl/worksheets/sheet1.xml")!);
  const sheet2 = dec.decode(zip.get("xl/worksheets/sheet2.xml")!);
  const styles = dec.decode(zip.get("xl/styles.xml")!);

  assert.match(styles, /formatCode="\$#,##0\.00"/);
  assert.match(sheet1, /N\(C2\)/);
  assert.match(sheet2, /Mechanical Room/);
  assert.match(sheet2, /Overhead \(10%\)/);
  assert.match(sheet2, /Profit \(5%\)/);
  assert.match(sheet2, /Material Tax \(8%\)/);
  assert.match(sheet2, /Grand Total/);
  assert.match(sheet1, /state="frozen"/);
  assert.match(sheet1, /<autoFilter ref="A1:/);
  assert.ok(zip.has("docProps/core.xml"));
});

test("buildMarkupsXlsx appends extracted PDF schedule tabs via extraScheduleSheets", async () => {
  const bytes = buildMarkupsXlsx({
    markups: [],
    title: "Door Takeoff",
    extraScheduleSheets: [
      {
        name: "Door Schedule",
        headers: ["Mark", "Width", "Height"],
        rows: [["D-101", "3'-0\"", "7'-0\""]],
      },
    ],
  });
  const zip = await readZip(bytes);
  const dec = new TextDecoder();
  const wb = dec.decode(zip.get("xl/workbook.xml")!);
  assert.match(wb, /sheet name="Door Schedule"/);
  assert.ok(zip.has("xl/worksheets/sheet3.xml"));
  const s3 = dec.decode(zip.get("xl/worksheets/sheet3.xml")!);
  assert.match(s3, /D-101/);
  assert.match(s3, /state="frozen"/);
});
