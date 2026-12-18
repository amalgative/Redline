import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildMarkupsFromSchedule,
  extractSchedulesFromPage,
  scheduleToCsv,
  scheduleToTsv,
} from "./extractSchedules";
import { buildTablesXlsx } from "../export/exportXlsx";
import type { TextRun } from "../render/PdfRenderer";

function unzipEntries(bytes: Uint8Array): Map<string, string> {
  const dec = new TextDecoder();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = new Map<string, string>();
  let pos = 0;
  while (pos + 30 <= bytes.length) {
    const sig = view.getUint32(pos, true);
    if (sig !== 0x04034b50) break;
    const compSize = view.getUint32(pos + 18, true);
    const nameLen = view.getUint16(pos + 26, true);
    const extraLen = view.getUint16(pos + 28, true);
    const nameStart = pos + 30;
    const dataStart = nameStart + nameLen + extraLen;
    const name = dec.decode(bytes.subarray(nameStart, nameStart + nameLen));
    const data = dec.decode(bytes.subarray(dataStart, dataStart + compSize));
    out.set(name, data);
    pos = dataStart + compSize;
  }
  return out;
}

describe("extractSchedulesFromPage", () => {
  it("extracts a ruled vector grid schedule and detects the title above it", () => {
    const subpaths = [
      // Horizontal lines (y = 500 top down to 420, every 20pt)
      { minX: 100, maxX: 460, minY: 500, maxY: 500 },
      { minX: 100, maxX: 460, minY: 480, maxY: 480 },
      { minX: 100, maxX: 460, minY: 460, maxY: 460 },
      { minX: 100, maxX: 460, minY: 440, maxY: 440 },
      // Vertical lines (x = 100, 180, 320, 460)
      { minX: 100, maxX: 100, minY: 440, maxY: 500 },
      { minX: 180, maxX: 180, minY: 440, maxY: 500 },
      { minX: 320, maxX: 320, minY: 440, maxY: 500 },
      { minX: 460, maxX: 460, minY: 440, maxY: 500 },
    ];
    const runs: TextRun[] = [
      { str: "DOOR SCHEDULE", x: 102, y: 512, width: 110, height: 12 },
      // Header row (y between 480 and 500)
      { str: "MARK", x: 110, y: 486, width: 32, height: 10 },
      { str: "SIZE", x: 190, y: 486, width: 28, height: 10 },
      { str: "MATERIAL", x: 330, y: 486, width: 55, height: 10 },
      // Row 1 (y between 460 and 480)
      { str: "0101", x: 110, y: 466, width: 24, height: 10 },
      { str: "3'-0\" x 7'-0\"", x: 190, y: 466, width: 65, height: 10 },
      { str: "HM", x: 330, y: 466, width: 20, height: 10 },
      // Row 2 (y between 440 and 460)
      { str: "D-102", x: 110, y: 446, width: 30, height: 10 },
      { str: "3'-6\" x 7'-0\"", x: 190, y: 446, width: 65, height: 10 },
      { str: "WOOD", x: 330, y: 446, width: 35, height: 10 },
    ];

    const schedules = extractSchedulesFromPage(runs, subpaths, 0, { pageLabel: "A-101" });
    assert.equal(schedules.length, 1);
    const s = schedules[0]!;
    assert.equal(s.source, "grid");
    assert.equal(s.title, "DOOR SCHEDULE");
    assert.equal(s.pageLabel, "A-101");
    assert.deepEqual(s.headers, ["MARK", "SIZE", "MATERIAL"]);
    assert.deepEqual(s.rows, [
      ["0101", "3'-0\" x 7'-0\"", "HM"],
      ["D-102", "3'-6\" x 7'-0\"", "WOOD"],
    ]);
  });

  it("falls back to column-aligned text tables when ruling lines are absent", () => {
    const runs: TextRun[] = [
      { str: "EQUIPMENT SCHEDULE", x: 80, y: 625, width: 130, height: 11 },
      { str: "TAG", x: 80, y: 600, width: 22, height: 10 },
      { str: "CFM", x: 200, y: 600, width: 24, height: 10 },
      { str: "NOTES", x: 320, y: 600, width: 36, height: 10 },
      { str: "AHU-1", x: 80, y: 582, width: 32, height: 10 },
      { str: "2400", x: 200, y: 582, width: 26, height: 10 },
      { str: "Rooftop, West", x: 320, y: 582, width: 70, height: 10 },
      { str: "EF-1", x: 80, y: 564, width: 24, height: 10 },
      { str: "450", x: 200, y: 564, width: 20, height: 10 },
      { str: "Toilet Exhaust", x: 320, y: 564, width: 75, height: 10 },
    ];

    const schedules = extractSchedulesFromPage(runs, [], 2);
    assert.equal(schedules.length, 1);
    const s = schedules[0]!;
    assert.equal(s.source, "aligned");
    assert.equal(s.title, "EQUIPMENT SCHEDULE");
    assert.deepEqual(s.headers, ["TAG", "CFM", "NOTES"]);
    assert.deepEqual(s.rows, [
      ["AHU-1", "2400", "Rooftop, West"],
      ["EF-1", "450", "Toilet Exhaust"],
    ]);
  });

  it("formats CSV (RFC 4180 quotes) and TSV cleanly", () => {
    const csv = scheduleToCsv({
      headers: ["Tag", "Description"],
      rows: [["A1", '3\'-0", "Fire" Rated']],
    });
    assert.equal(csv, 'Tag,Description\r\nA1,"3\'-0"", ""Fire"" Rated"\r\n');
    const tsv = scheduleToTsv({
      headers: ["Tag", "Desc"],
      rows: [["A1", "Line\nBreak"]],
    });
    assert.equal(tsv, "Tag\tDesc\nA1\tLine Break");
  });

  it("builds a valid multi-sheet OOXML .xlsx workbook preserving leading-zero strings", () => {
    const bytes = buildTablesXlsx([
      {
        name: "Door: Schedule / A1",
        headers: ["Mark", "Qty", "Area"],
        rows: [
          ["0101", 2, 21.5],
          ["0102", 4, 24],
        ],
      },
      {
        name: "Door: Schedule / A1",
        headers: ["Tag", "Count"],
        rows: [["VAV-1", 6]],
      },
    ]);
    const files = unzipEntries(bytes);
    const workbook = files.get("xl/workbook.xml") ?? "";
    const sheet1 = files.get("xl/worksheets/sheet1.xml") ?? "";
    assert.ok(files.has("xl/worksheets/sheet2.xml"));
    assert.ok(workbook.includes("Door Schedule A1"));
    assert.ok(workbook.includes("Door Schedule A1 (2)"));
    assert.ok(sheet1.includes(">0101<"));
    assert.ok(sheet1.includes('<v>21.5</v>'));
  });

  it("merges wrapped multi-line continuation rows, crops by region, and builds takeoff CountMarkups", () => {
    const runs: TextRun[] = [
      // Distractor text outside region
      { str: "NOTES", x: 500, y: 600, width: 40, height: 10 },
      { str: "REV 1", x: 500, y: 584, width: 40, height: 10 },
      // Schedule with a wrapped description line
      { str: "TAG", x: 60, y: 500, width: 25, height: 10 },
      { str: "DESCRIPTION", x: 160, y: 500, width: 80, height: 10 },
      { str: "HP-1", x: 60, y: 482, width: 28, height: 10 },
      { str: "Heat Pump", x: 160, y: 482, width: 60, height: 10 },
      { str: "Roof North", x: 160, y: 468, width: 55, height: 10 }, // wrapped continuation
      { str: "HP-2", x: 60, y: 448, width: 28, height: 10 },
      { str: "Chiller Unit", x: 160, y: 448, width: 65, height: 10 },
    ];
    const extracted = extractSchedulesFromPage(runs, [], 0, {
      region: { minX: 40, minY: 420, maxX: 300, maxY: 540 },
    });
    assert.equal(extracted.length, 1);
    assert.deepEqual(extracted[0]!.headers, ["TAG", "DESCRIPTION"]);
    assert.deepEqual(extracted[0]!.rows, [
      ["HP-1", "Heat Pump Roof North"],
      ["HP-2", "Chiller Unit"],
    ]);

    const markups = buildMarkupsFromSchedule(extracted[0]!, {
      page: 0,
      layerId: "layer-1",
      author: "Estimator",
    });
    assert.equal(markups.length, 2);
    assert.equal(markups[0]!.type, "count");
    assert.match(markups[0]!.subject, /HP-1/);
    assert.match(markups[0]!.comments ?? "", /Heat Pump Roof North/);
  });
});
