import { PDFDocument, StandardFonts, rgb, type PDFPage, type PDFFont } from "pdf-lib";
import { exportAnnotatedPdf } from "../export/exportPdf";
import type { ScaleCalibration } from "../measure/calibration";
import { newId, type CalloutMarkup, type FlagMarkup, type LengthMarkup, type Markup, type NoteMarkup } from "../scene/markup";
import { SPACE_COLORS, type DocSpaces } from "../spaces/spaces";
import type { OutlineNode } from "../render/PdfRenderer";

export const SAMPLE_DRAWING_NAME = "Amalgative Sample — Commercial Renovation.pdf";

const SHEET_W = 1224; // 17 in landscape tabloid
const SHEET_H = 792;  // 11 in

function drawSheetChrome(
  page: PDFPage,
  font: PDFFont,
  bold: PDFFont,
  sheetNumber: string,
  sheetTitle: string,
  scaleLabel: string,
): void {
  const border = rgb(0.18, 0.22, 0.28);
  const gridColor = rgb(0.75, 0.80, 0.86);
  const ink = rgb(0.12, 0.14, 0.18);
  const muted = rgb(0.40, 0.45, 0.52);

  // Outer drawing border + title strip on right
  page.drawRectangle({ x: 36, y: 36, width: SHEET_W - 72, height: SHEET_H - 72, borderColor: border, borderWidth: 1.8 });
  page.drawRectangle({ x: SHEET_W - 196, y: 36, width: 160, height: SHEET_H - 72, borderColor: border, borderWidth: 1.2 });
  page.drawLine({ start: { x: SHEET_W - 196, y: 210 }, end: { x: SHEET_W - 36, y: 210 }, thickness: 1.0, color: border });
  page.drawLine({ start: { x: SHEET_W - 196, y: 120 }, end: { x: SHEET_W - 36, y: 120 }, thickness: 1.0, color: border });

  page.drawText("AMALGATIVE SAMPLE", { x: SHEET_W - 184, y: 230, size: 10, font: bold, color: ink });
  page.drawText("COMMERCIAL RENOVATION", { x: SHEET_W - 184, y: 216, size: 8, font, color: muted });
  page.drawText(sheetTitle, { x: SHEET_W - 184, y: 168, size: 10, font: bold, color: ink });
  page.drawText(`SCALE: ${scaleLabel}`, { x: SHEET_W - 184, y: 140, size: 8.5, font, color: muted });
  page.drawText(sheetNumber, { x: SHEET_W - 184, y: 74, size: 22, font: bold, color: ink });

  // Structural column grid (A-D horizontal, 1-3 vertical)
  const xs = [160, 420, 680, 940];
  const xLabels = ["A", "B", "C", "D"];
  xs.forEach((gx, i) => {
    page.drawLine({ start: { x: gx, y: 90 }, end: { x: gx, y: SHEET_H - 96 }, thickness: 0.6, color: gridColor, dashArray: [6, 4] });
    page.drawCircle({ x: gx, y: SHEET_H - 72, size: 12, borderColor: border, borderWidth: 1 });
    page.drawText(xLabels[i]!, { x: gx - 3.5, y: SHEET_H - 75.5, size: 9, font: bold, color: ink });
  });
  const ys = [170, 400, 630];
  ys.forEach((gy, i) => {
    page.drawLine({ start: { x: 86, y: gy }, end: { x: 990, y: gy }, thickness: 0.6, color: gridColor, dashArray: [6, 4] });
    page.drawCircle({ x: 64, y: gy, size: 12, borderColor: border, borderWidth: 1 });
    page.drawText(String(3 - i), { x: 61, y: gy - 3.5, size: 9, font: bold, color: ink });
  });
}

function drawArchitecturalSheet(page: PDFPage, font: PDFFont, bold: PDFFont): void {
  drawSheetChrome(page, font, bold, "A-101", "LEVEL 1 FLOOR PLAN", `1/4" = 1'-0"`);
  const wall = rgb(0.14, 0.16, 0.20);
  const fixture = rgb(0.32, 0.38, 0.46);
  const ink = rgb(0.12, 0.14, 0.18);

  // Exterior shell: (160..940) x (170..630) -> 780 x 460 pt
  page.drawRectangle({ x: 160, y: 170, width: 780, height: 460, borderColor: wall, borderWidth: 4 });
  // Interior partitions
  page.drawLine({ start: { x: 420, y: 170 }, end: { x: 420, y: 630 }, thickness: 2.5, color: wall });
  page.drawLine({ start: { x: 160, y: 400 }, end: { x: 420, y: 400 }, thickness: 2.5, color: wall });
  page.drawLine({ start: { x: 680, y: 400 }, end: { x: 940, y: 400 }, thickness: 2.5, color: wall });
  page.drawLine({ start: { x: 680, y: 400 }, end: { x: 680, y: 630 }, thickness: 2.5, color: wall });

  // Conference table + chairs
  page.drawRectangle({ x: 225, y: 480, width: 130, height: 70, borderColor: fixture, borderWidth: 1.2 });
  // Open office workstations
  for (let col = 0; col < 2; col += 1) {
    for (let row = 0; row < 2; row += 1) {
      page.drawRectangle({
        x: 475 + col * 110,
        y: 230 + row * 120,
        width: 72,
        height: 44,
        borderColor: fixture,
        borderWidth: 1,
      });
    }
  }

  // Room labels
  page.drawText("CONFERENCE 101", { x: 245, y: 512, size: 10, font: bold, color: ink });
  page.drawText("LOBBY 100", { x: 255, y: 285, size: 10, font: bold, color: ink });
  page.drawText("OPEN OFFICE 102", { x: 500, y: 505, size: 10, font: bold, color: ink });
  page.drawText("MECHANICAL 103", { x: 755, y: 505, size: 10, font: bold, color: ink });

  // Scale bar (0' .. 16' at 1/4" = 1'-0" -> 18 pt per foot)
  page.drawText(`GRAPHIC SCALE 1/4" = 1'-0"`, { x: 160, y: 120, size: 8.5, font: bold, color: ink });
  page.drawRectangle({ x: 160, y: 102, width: 144, height: 8, borderColor: wall, borderWidth: 1 });
  page.drawRectangle({ x: 160, y: 102, width: 72, height: 8, color: wall });
  page.drawText("0'", { x: 158, y: 90, size: 7.5, font, color: ink });
  page.drawText("4'", { x: 230, y: 90, size: 7.5, font, color: ink });
  page.drawText("8'", { x: 300, y: 90, size: 7.5, font, color: ink });
}

function drawMechanicalSheet(page: PDFPage, font: PDFFont, bold: PDFFont): void {
  drawSheetChrome(page, font, bold, "M-101", "LEVEL 1 MECHANICAL PLAN", `1/4" = 1'-0"`);
  const wall = rgb(0.55, 0.58, 0.62);
  const supply = rgb(0.08, 0.42, 0.78);
  const ret = rgb(0.75, 0.25, 0.20);
  const ink = rgb(0.12, 0.14, 0.18);

  // Underlay plan shell (dimmed)
  page.drawRectangle({ x: 160, y: 170, width: 780, height: 460, borderColor: wall, borderWidth: 2 });
  page.drawLine({ start: { x: 680, y: 400 }, end: { x: 940, y: 400 }, thickness: 1.5, color: wall });
  page.drawLine({ start: { x: 680, y: 400 }, end: { x: 680, y: 630 }, thickness: 1.5, color: wall });

  // AHU-1 in Mechanical 103
  page.drawRectangle({ x: 740, y: 470, width: 130, height: 90, borderColor: supply, borderWidth: 2 });
  page.drawText("AHU-1 (4,200 CFM)", { x: 752, y: 512, size: 9.5, font: bold, color: supply });

  // Main supply trunk
  page.drawRectangle({ x: 250, y: 510, width: 490, height: 22, borderColor: supply, borderWidth: 1.6 });
  page.drawLine({ start: { x: 540, y: 270 }, end: { x: 540, y: 510 }, thickness: 2, color: supply });
  // Return trunk
  page.drawRectangle({ x: 310, y: 255, width: 440, height: 18, borderColor: ret, borderWidth: 1.4, borderDashArray: [4, 3] });

  // VAV boxes
  page.drawRectangle({ x: 255, y: 500, width: 42, height: 42, borderColor: ink, borderWidth: 1.2 });
  page.drawText("VAV-1", { x: 261, y: 548, size: 8, font: bold, color: ink });
  page.drawRectangle({ x: 519, y: 310, width: 42, height: 42, borderColor: ink, borderWidth: 1.2 });
  page.drawText("VAV-2", { x: 525, y: 358, size: 8, font: bold, color: ink });
}

/**
 * Generate a calibrated 2-sheet commercial renovation sample PDF complete with
 * architectural/MEP geometry, bookmarks, spaces, and starter redline markups.
 */
export async function buildSampleDrawingPdf(): Promise<ArrayBuffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);

  const p1 = doc.addPage([SHEET_W, SHEET_H]);
  drawArchitecturalSheet(p1, font, bold);

  const p2 = doc.addPage([SHEET_W, SHEET_H]);
  drawMechanicalSheet(p2, font, bold);

  // Quarter-inch architectural scale: 1/4" paper = 1'-0" model -> scale = 1/48
  const sheetsMeta = [
    { page: 1, name: "A-101 Level 1 Floor Plan", paper: "ANSI-B", widthIn: 17, heightIn: 11, scale: 1 / 48 },
    { page: 2, name: "M-101 Level 1 Mechanical Plan", paper: "ANSI-B", widthIn: 17, heightIn: 11, scale: 1 / 48 },
  ];
  doc.setTitle("Amalgative Sample — Commercial Renovation");
  doc.setAuthor("Amalgative Engineering");
  doc.setCreator("Amalgative Redline Sample Generator");
  doc.setKeywords([
    "amalgative:draft-meta=v1",
    "amalgative:units=inches",
    `amalgative:sheets=${encodeURIComponent(JSON.stringify(sheetsMeta))}`,
  ]);

  const rawBytes = await doc.save();
  const rawBuffer = rawBytes.slice().buffer as ArrayBuffer;

  const scaleOneQuarter: ScaleCalibration = {
    name: `1/4" = 1'-0"`,
    scaleX: 1 / 18, // 18 PDF points = 0.25 in = 1 ft
    scaleY: 1 / 18,
    isAnisotropic: false,
    unit: "foot",
  };

  const now = Date.now();
  const callout: CalloutMarkup = {
    id: newId(),
    type: "callout",
    page: 0,
    layerId: null,
    author: "Project Architect",
    createdAt: now,
    subject: "RFI-014 Rated Partition",
    strokeColor: "#d93025",
    fillColor: "#fff8f6",
    strokeWidth: 1.5,
    strokeOpacity: 1,
    fillOpacity: 0.92,
    lineStyle: "solid",
    x: 705,
    y: 265,
    width: 170,
    height: 44,
    content: "VERIFY 2-HR RATED WALL AT MECH 103",
    fontFamily: "Helvetica",
    fontSize: 10,
    textColor: "#d93025",
    bold: true,
    italic: false,
    underline: false,
    align: "left",
    lineHeight: 1.25,
    leaders: [[{ x: 680, y: 430 }]],
  };

  const dim: LengthMarkup = {
    id: newId(),
    type: "length",
    page: 0,
    layerId: null,
    author: "Estimator",
    createdAt: now,
    subject: "Lobby Span Check",
    strokeColor: "#1a73e8",
    fillColor: "#1a73e8",
    strokeWidth: 1.5,
    strokeOpacity: 1,
    fillOpacity: 1,
    lineStyle: "solid",
    x1: 160,
    y1: 200,
    x2: 420,
    y2: 200,
  };

  const flag: FlagMarkup = {
    id: newId(),
    type: "flag",
    page: 0,
    layerId: null,
    author: "Field Super",
    createdAt: now,
    subject: "Door Hardware Punch",
    strokeColor: "#f29900",
    fillColor: "#f29900",
    strokeWidth: 1.5,
    strokeOpacity: 1,
    fillOpacity: 1,
    lineStyle: "solid",
    x: 416,
    y: 345,
    width: 22,
    height: 14,
    label: "PUNCH-03",
  };

  const note: NoteMarkup = {
    id: newId(),
    type: "note",
    page: 1,
    layerId: null,
    author: "MEP Lead",
    createdAt: now,
    subject: "AHU-1 Clearance",
    strokeColor: "#1e8e3e",
    fillColor: "#e6f4ea",
    strokeWidth: 1.5,
    strokeOpacity: 1,
    fillOpacity: 0.9,
    lineStyle: "solid",
    x: 800,
    y: 445,
    width: 20,
    height: 20,
    content: "Confirm filter pull clearance (36 in min) per submittal M-23-04.",
  };

  const sampleMarkups: Markup[] = [callout, dim, flag, note];
  const sampleSpaces: DocSpaces = {
    spaces: [
      {
        id: newId(),
        name: "Lobby 100",
        page: 0,
        points: [
          { x: 160, y: 170 },
          { x: 420, y: 170 },
          { x: 420, y: 400 },
          { x: 160, y: 400 },
        ],
        color: SPACE_COLORS[0]!,
      },
      {
        id: newId(),
        name: "Conference 101",
        page: 0,
        points: [
          { x: 160, y: 400 },
          { x: 420, y: 400 },
          { x: 420, y: 630 },
          { x: 160, y: 630 },
        ],
        color: SPACE_COLORS[1]!,
      },
      {
        id: newId(),
        name: "Mechanical 103",
        page: 0,
        points: [
          { x: 680, y: 400 },
          { x: 940, y: 400 },
          { x: 940, y: 630 },
          { x: 680, y: 630 },
        ],
        color: SPACE_COLORS[4]!,
      },
    ],
  };

  const sampleBookmarks: OutlineNode[] = [
    { title: "A-101 Level 1 Floor Plan", pageIndex: 0, bold: true, italic: false, children: [] },
    { title: "M-101 Level 1 Mechanical Plan", pageIndex: 1, bold: true, italic: false, children: [] },
  ];

  const outBytes = await exportAnnotatedPdf(rawBuffer, sampleMarkups, {
    calibration: { regions: [], default: scaleOneQuarter, pages: {} },
    spaces: sampleSpaces,
    bookmarks: sampleBookmarks,
    pageLabels: ["A-101", "M-101"],
  });

  return outBytes.slice().buffer as ArrayBuffer;
}
