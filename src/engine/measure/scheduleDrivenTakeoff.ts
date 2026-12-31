import { newId, type AreaMarkup, type Markup, type Point, type PolylengthMarkup } from "../scene/markup";
import { pointInPolygon, type Space } from "../spaces/spaces";
import { resolveCalibration, type DocCalibration } from "./calibration";
import { setDepth } from "./riseDrop";
import { bindBuiltinAssemblies } from "./autoAssemblyBinder";

export interface ScheduleTextRun {
  str: string;
  x: number;
  y: number;
  width?: number;
  height?: number;
}

export interface ParsedRoomFinishRow {
  roomNo: string;
  roomName: string;
  floorFinish: string;
  baseFinish: string;
  wallFinish: string;
  ceilingFinish: string;
  ceilingHeightFt: number;
}

export interface ParsedOpeningRow {
  mark: string;
  kind: "door" | "window";
  widthFt: number;
  heightFt: number;
  areaSqFt: number;
}

export interface ScheduleDrivenRoomSummary {
  spaceId: string;
  spaceName: string;
  floorFinish: string;
  baseFinish: string;
  wallFinish: string;
  ceilingFinish: string;
  ceilingHeightFt: number;
  deductedOpeningSqFt: number;
  markupsCreated: number;
}

export interface ScheduleDrivenTakeoffResult {
  parsedRooms: ParsedRoomFinishRow[];
  parsedOpenings: ParsedOpeningRow[];
  matchedRooms: ScheduleDrivenRoomSummary[];
  markups: (AreaMarkup | PolylengthMarkup)[];
  totalDeductedOpeningSqFt: number;
}

const FLOOR_CODE_RX =
  /\b(CPT-\d+|LVT-\d+|VCT-\d+|CT-\d+|POR-\d+|WD-\d+|EPX-\d+|CONC-\d+|PCONC(?:-\d+)?|SCONC(?:-\d+)?|RF-\d+|WOM(?:-\d+)?|SDT-\d+|SVT-\d+|TER-\d+|LIN-\d+|RUB-\d+|CARPET|TILE|VINYL)\b/i;
const BASE_CODE_RX = /\b(RB-\d+|WB-\d+|CB-\d+|VB-\d+|BASE)\b/i;
const BASE_CELL_CODE_RX = /^(RB-\d+|WB-\d+|CB-\d+|VB-\d+|CT-\d+|PT-\d+|BASE)$/i;
const WALL_CODE_RX = /\b(PT-\d+(?:\/[A-Z]+-\d+)?|P-\d+|GWB|WC-\d+|FRP-\d+|CT-\d+|WP-\d+|TILE|PAINT)\b/i;
const CEIL_CODE_RX = /\b(ACT-\d+|GWB-C|EXP|OPEN|GYP\s*CLG|ACT)\b/i;
const ROOM_NO_CELL_RX = /^([A-Z]?\d{2,4}(?:\.\d+)?[A-Z]?)$/i;
const CSI_MASTERFORMAT_RX = /\b\d{2}\s+\d{2}\s+\d{2}\b/;
const HEIGHT_RX = /\b(\d{1,2})\s*'\s*-?\s*(\d{1,2})?\s*"?|\b(\d+(?:\.\d+)?)\s*(?:ft|')\b/i;
const OPENING_DIM_RX = /\b(\d)'\s*-?\s*(\d{1,2})?"?\s*[x×]\s*(\d)'\s*-?\s*(\d{1,2})?"?/i;
const FOUR_DIGIT_DOOR_RX = /\b([2-6])(0|6)([6-9])(0|6|8)\b/;

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function parseHeightFt(text: string): number {
  const m = HEIGHT_RX.exec(text);
  if (!m) return 9;
  if (m[1]) {
    const ft = Number(m[1]);
    const inch = m[2] ? Number(m[2]) : 0;
    if (Number.isFinite(ft) && ft >= 6 && ft <= 30) {
      return round2(ft + (Number.isFinite(inch) ? inch / 12 : 0));
    }
  }
  if (m[3]) {
    const ft = Number(m[3]);
    if (Number.isFinite(ft) && ft >= 6 && ft <= 30) return round2(ft);
  }
  return 9;
}

function clusterTextRows(runs: readonly ScheduleTextRun[], yTol = 6): string[] {
  const sorted = [...runs].sort((a, b) => b.y - a.y || a.x - b.x);
  const rows: { y: number; parts: ScheduleTextRun[] }[] = [];
  for (const r of sorted) {
    if (!r.str.trim()) continue;
    const hit = rows.find((row) => Math.abs(row.y - r.y) <= yTol);
    if (hit) hit.parts.push(r);
    else rows.push({ y: r.y, parts: [r] });
  }
  return rows.map((row) =>
    row.parts
      .sort((a, b) => a.x - b.x)
      .map((p) => p.str.trim())
      .join(" | "),
  );
}

function parseFinishRowsFromLines(lines: readonly string[]): ParsedRoomFinishRow[] {
  const out: ParsedRoomFinishRow[] = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || /\b(ROOM\s*FINISH\s*SCHEDULE|FLOOR\s*\|\s*BASE)\b/i.test(line)) continue;

    if (CSI_MASTERFORMAT_RX.test(line)) continue;

    const cells = line.split(/\s*\|\s*|\t+|,/).map((c) => c.trim()).filter(Boolean);
    // Strip leading sheet-border zone letter (e.g. "E | 183.2 | PRE-K TOILET | ...")
    if (cells.length >= 4 && /^[A-Z]$/.test(cells[0]!) && ROOM_NO_CELL_RX.test(cells[1]!)) {
      cells.shift();
    }
    const firstCell = cells[0] ?? "";

    const isExactRoomNo = ROOM_NO_CELL_RX.test(firstCell) && !/^0\d$/.test(firstCell);
    const roomNoMatch = isExactRoomNo
      ? ROOM_NO_CELL_RX.exec(firstCell)
      : /^([A-Z]?\d{2,4}(?:\.\d+)?[A-Z]?)\s+[A-Z]/i.exec(firstCell);
    const roomNo = roomNoMatch ? roomNoMatch[1]! : "";
    const roomName = roomNo
      ? (isExactRoomNo && cells[1] && !FLOOR_CODE_RX.test(cells[1])
          ? cells[1]
          : firstCell.slice(roomNo.length).trim())
      : firstCell;
    if (isExactRoomNo && /^\d+$/.test(roomName)) continue;

    let floorFinish = "";
    let baseFinish = "";
    let wallFinish = "";
    let ceilingFinish = "";

    // Positional column hints for standard multi-column schedules: Room # | Room Name | Floor | Base | Wall...
    if (isExactRoomNo && cells.length >= 4 && !FLOOR_CODE_RX.test(cells[1]!)) {
      const fCell = cells[2] ?? "";
      const bCell = cells[3] ?? "";
      const restCells = cells.slice(4).join(" | ");
      floorFinish = FLOOR_CODE_RX.exec(fCell)?.[1]?.toUpperCase() ?? "";
      baseFinish = BASE_CELL_CODE_RX.exec(bCell)?.[1]?.toUpperCase() ?? BASE_CODE_RX.exec(bCell)?.[1]?.toUpperCase() ?? "";
      wallFinish = WALL_CODE_RX.exec(restCells)?.[1]?.toUpperCase() ?? "";
      ceilingFinish = CEIL_CODE_RX.exec(restCells)?.[1]?.toUpperCase() ?? "";
    }

    if (!floorFinish) floorFinish = FLOOR_CODE_RX.exec(line)?.[1]?.toUpperCase() ?? "";
    if (!baseFinish) baseFinish = BASE_CODE_RX.exec(line)?.[1]?.toUpperCase() ?? "";
    if (!wallFinish) wallFinish = WALL_CODE_RX.exec(line)?.[1]?.toUpperCase() ?? "";
    if (!ceilingFinish) ceilingFinish = CEIL_CODE_RX.exec(line)?.[1]?.toUpperCase() ?? "";

    const distinctMatches = new Set(
      [floorFinish, baseFinish, wallFinish, ceilingFinish].filter(Boolean),
    );
    if (!roomNo && distinctMatches.size < 2) continue;
    if (distinctMatches.size === 0) continue;

    out.push({
      roomNo,
      roomName: roomName || roomNo || "Room",
      floorFinish,
      baseFinish,
      wallFinish,
      ceilingFinish,
      ceilingHeightFt: parseHeightFt(line),
    });
  }
  return out;
}

function parseOpeningRowsFromLines(lines: readonly string[]): ParsedOpeningRow[] {
  const out: ParsedOpeningRow[] = [];
  const seen = new Set<string>();
  for (const line of lines) {
    const dimM = OPENING_DIM_RX.exec(line);
    const fourM = !dimM ? FOUR_DIGIT_DOOR_RX.exec(line) : null;
    if (!dimM && !fourM) continue;

    let widthFt = 3;
    let heightFt = 7;
    if (dimM) {
      widthFt = Number(dimM[1]) + (dimM[2] ? Number(dimM[2]) / 12 : 0);
      heightFt = Number(dimM[3]) + (dimM[4] ? Number(dimM[4]) / 12 : 0);
    } else if (fourM) {
      widthFt = Number(fourM[1]) + Number(fourM[2]) / 12;
      heightFt = Number(fourM[3]) + Number(fourM[4]) / 12;
    }

    const markM = /\b((?:D|DR|W|WIN)?-?\d{1,4}[A-Z]?|[A-Z]\d{1,3})\b/i.exec(line);
    const mark = (markM?.[1] ?? `OP-${out.length + 1}`).toUpperCase();
    if (seen.has(mark)) continue;
    seen.add(mark);

    const isWindow = /\b(W\d|WIN|WINDOW|GLAZ|STOREFRONT)\b/i.test(line);
    out.push({
      mark,
      kind: isWindow ? "window" : "door",
      widthFt: round2(widthFt),
      heightFt: round2(heightFt),
      areaSqFt: round2(widthFt * heightFt),
    });
  }
  return out;
}

function pointToSegmentDist(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 < 1e-9) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

function nearSpaceBoundary(pt: Point, poly: readonly Point[], tolPt: number): boolean {
  if (pointInPolygon(pt, poly)) return true;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!;
    const b = poly[(i + 1) % poly.length]!;
    if (pointToSegmentDist(pt, a, b) <= tolPt) return true;
  }
  return false;
}

function perimeterFtOf(poly: readonly Point[], cal: DocCalibration | null, page: number): number {
  let lenPt = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!;
    const b = poly[(i + 1) % poly.length]!;
    lenPt += Math.hypot(b.x - a.x, b.y - a.y);
  }
  const r = cal ? resolveCalibration(cal, page) : null;
  if (r && r.scaleX > 0) return lenPt * r.scaleX;
  return lenPt / 12;
}

/**
 * Parse on-sheet Room Finish and Door/Window schedules, match rooms to `Space`
 * polygons on `page`, deduct scheduled opening areas from wall paint/GWB height,
 * and emit non-duplicate Floor, Ceiling, Baseboard, and Wall Finish takeoffs.
 */
export function generateScheduleDrivenRoomTakeoffs(opts: {
  spaces: readonly Space[];
  existingMarkups: readonly Markup[];
  textRuns: readonly ScheduleTextRun[];
  page: number;
  calibration: DocCalibration | null;
  author: string;
  layerId?: string | null;
}): ScheduleDrivenTakeoffResult {
  const pageSpaces = opts.spaces.filter((s) => s.page === opts.page && s.points.length >= 3);
  const clusteredLines = clusterTextRows(opts.textRuns);
  const parsedRooms = parseFinishRowsFromLines(clusteredLines);
  const parsedOpenings = parseOpeningRowsFromLines(clusteredLines);

  const openingsByMark = new Map(parsedOpenings.map((o) => [o.mark.toUpperCase(), o]));
  const existingKeys = new Set<string>();
  for (const m of opts.existingMarkups) {
    if (m.custom?.scheduleRoomId && m.custom?.finishRole) {
      existingKeys.add(`${m.custom.scheduleRoomId}::${m.custom.finishRole}`);
    }
  }

  const matchedRooms: ScheduleDrivenRoomSummary[] = [];
  const markups: (AreaMarkup | PolylengthMarkup)[] = [];
  let totalDeductedOpeningSqFt = 0;
  const now = Date.now();

  const hasNumberedRows = parsedRooms.some((r) => Boolean(r.roomNo));

  for (const sp of pageSpaces) {
    const spNorm = sp.name.trim().toLowerCase();
    const spNum = /\b([a-z]?\d{2,4}(?:\.\d+)?[a-z]?)\b/i.exec(sp.name)?.[1]?.toLowerCase() ?? "";

    // 1. Match from parsed Room Finish Schedule rows (exact room number first when available)
    let finish =
      (spNum
        ? parsedRooms.find((r) => r.roomNo && r.roomNo.toLowerCase() === spNum)
        : undefined) ??
      (!spNum || !hasNumberedRows
        ? parsedRooms.find((r) => {
            const rn = r.roomName.trim().toLowerCase();
            return Boolean(rn && (spNorm.includes(rn) || rn.includes(spNorm)));
          })
        : undefined);

    // 2. Fallback: scan finish callout tags placed directly inside the room Space
    if (!finish) {
      const insideText = opts.textRuns
        .filter((tr) => pointInPolygon({ x: tr.x + (tr.width ?? 0) / 2, y: tr.y + (tr.height ?? 0) / 2 }, sp.points))
        .map((tr) => tr.str)
        .join(" ");
      const fl = FLOOR_CODE_RX.exec(insideText)?.[1]?.toUpperCase() ?? "";
      const bs = BASE_CODE_RX.exec(insideText)?.[1]?.toUpperCase() ?? "";
      const wl = WALL_CODE_RX.exec(insideText)?.[1]?.toUpperCase() ?? "";
      const cl = CEIL_CODE_RX.exec(insideText)?.[1]?.toUpperCase() ?? "";
      if (fl || bs || wl || cl) {
        finish = {
          roomNo: spNum,
          roomName: sp.name,
          floorFinish: fl,
          baseFinish: bs,
          wallFinish: wl,
          ceilingFinish: cl,
          ceilingHeightFt: parseHeightFt(insideText),
        };
      }
    }

    if (!finish) continue;

    // 3. Find scheduled Door/Window tags near this Space's perimeter to deduct opening SF
    let deductedSqFt = 0;
    const deductedMarks = new Set<string>();
    if (openingsByMark.size > 0) {
      for (const tr of opts.textRuns) {
        const pt = { x: tr.x + (tr.width ?? 0) / 2, y: tr.y + (tr.height ?? 0) / 2 };
        if (!nearSpaceBoundary(pt, sp.points, 20)) continue;
        const tokens = tr.str.toUpperCase().match(/\b(?:D|DR|W|WIN)?-?\d{1,4}[A-Z]?\b/g) ?? [];
        for (const tok of tokens) {
          if (deductedMarks.has(tok)) continue;
          const opening = openingsByMark.get(tok);
          if (opening) {
            deductedMarks.add(tok);
            deductedSqFt = round2(deductedSqFt + opening.areaSqFt);
          }
        }
      }
    }
    totalDeductedOpeningSqFt = round2(totalDeductedOpeningSqFt + deductedSqFt);

    let createdForRoom = 0;
    const pts = sp.points.map((p) => ({ x: p.x, y: p.y }));

    if (finish.floorFinish && !existingKeys.has(`${sp.id}::floor`)) {
      markups.push({
        id: newId(),
        type: "area",
        page: opts.page,
        layerId: opts.layerId ?? null,
        author: opts.author,
        createdAt: now,
        strokeColor: "#0d9488",
        strokeWidth: 1.5,
        strokeOpacity: 1,
        fillColor: "#0d9488",
        fillOpacity: 0.14,
        lineStyle: "solid",
        points: pts,
        subject: `Floor Finish — ${finish.floorFinish}`,
        comments: `Room ${sp.name} floor finish (${finish.floorFinish})`,
        custom: {
          csiDivision: "09",
          scheduleRoomId: sp.id,
          finishRole: "floor",
          finishCode: finish.floorFinish,
        },
      });
      createdForRoom++;
    }

    if (finish.ceilingFinish && !existingKeys.has(`${sp.id}::ceiling`)) {
      const isAct = /ACT/i.test(finish.ceilingFinish);
      markups.push({
        id: newId(),
        type: "area",
        page: opts.page,
        layerId: opts.layerId ?? null,
        author: opts.author,
        createdAt: now,
        strokeColor: "#6366f1",
        strokeWidth: 1.5,
        strokeOpacity: 1,
        fillColor: "#6366f1",
        fillOpacity: 0.1,
        lineStyle: "dashed",
        points: pts,
        subject: `Ceiling Finish — ${finish.ceilingFinish}`,
        comments: `Room ${sp.name} ceiling (${finish.ceilingFinish} @ ${finish.ceilingHeightFt}')`,
        ...(isAct ? { assemblyId: "act-ceiling" } : {}),
        custom: {
          csiDivision: "09",
          scheduleRoomId: sp.id,
          finishRole: "ceiling",
          finishCode: finish.ceilingFinish,
          ceilingHeightFt: String(finish.ceilingHeightFt),
        },
      });
      createdForRoom++;
    }

    if (finish.baseFinish && !existingKeys.has(`${sp.id}::base`)) {
      markups.push({
        id: newId(),
        type: "polylength",
        page: opts.page,
        layerId: opts.layerId ?? null,
        author: opts.author,
        createdAt: now,
        strokeColor: "#d97706",
        strokeWidth: 2,
        strokeOpacity: 1,
        fillColor: null,
        fillOpacity: 0,
        lineStyle: "solid",
        closed: true,
        points: pts,
        subject: `Wall Base — ${finish.baseFinish}`,
        comments: `Room ${sp.name} baseboard (${finish.baseFinish})`,
        custom: {
          csiDivision: "09",
          scheduleRoomId: sp.id,
          finishRole: "base",
          finishCode: finish.baseFinish,
        },
      });
      createdForRoom++;
    }

    if (finish.wallFinish && !existingKeys.has(`${sp.id}::wall`)) {
      const perimFt = Math.max(1, perimeterFtOf(sp.points, opts.calibration, opts.page));
      const effectiveWallHeight = round2(
        Math.max(1, finish.ceilingHeightFt - deductedSqFt / perimFt),
      );
      markups.push({
        id: newId(),
        type: "polylength",
        page: opts.page,
        layerId: opts.layerId ?? null,
        author: opts.author,
        createdAt: now,
        strokeColor: "#2563eb",
        strokeWidth: 2,
        strokeOpacity: 1,
        fillColor: null,
        fillOpacity: 0,
        lineStyle: "solid",
        closed: true,
        points: pts,
        ...setDepth(effectiveWallHeight),
        subject: `Wall Finish — ${finish.wallFinish}`,
        comments: `Room ${sp.name} wall finish (${finish.wallFinish}, clg ${finish.ceilingHeightFt}', deducted ${deductedSqFt} SF openings)`,
        custom: {
          csiDivision: "09",
          scheduleRoomId: sp.id,
          finishRole: "wall",
          finishCode: finish.wallFinish,
          ceilingHeightFt: String(finish.ceilingHeightFt),
          deductedOpeningSqFt: String(deductedSqFt),
        },
      });
      createdForRoom++;
    }

    matchedRooms.push({
      spaceId: sp.id,
      spaceName: sp.name,
      floorFinish: finish.floorFinish,
      baseFinish: finish.baseFinish,
      wallFinish: finish.wallFinish,
      ceilingFinish: finish.ceilingFinish,
      ceilingHeightFt: finish.ceilingHeightFt,
      deductedOpeningSqFt: deductedSqFt,
      markupsCreated: createdForRoom,
    });
  }

  return {
    parsedRooms,
    parsedOpenings,
    matchedRooms,
    markups: bindBuiltinAssemblies(markups),
    totalDeductedOpeningSqFt,
  };
}

/** Format Schedule-Driven Room Finish takeoff results into compact Markdown. */
export function formatScheduleTakeoffMarkdown(res: ScheduleDrivenTakeoffResult): string {
  if (res.matchedRooms.length === 0) {
    return "No Room Finish Schedule rows matched Spaces on this sheet. Run **Scan Floor Plan Rooms** first to create Spaces.";
  }
  const lines = [
    `**Schedule-Driven Finish Takeoff** (${res.matchedRooms.length} room${res.matchedRooms.length === 1 ? "" : "s"}, ${res.markups.length} markups, -${res.totalDeductedOpeningSqFt.toFixed(1)} SF openings)`,
    "",
    "| Room | Floor | Base | Wall | Ceiling | Deducted |",
    "|---|---|---|---|---|---:|",
  ];
  for (const r of res.matchedRooms.slice(0, 12)) {
    lines.push(
      `| ${r.spaceName} | ${r.floorFinish || "—"} | ${r.baseFinish || "—"} | ${r.wallFinish || "—"} | ${r.ceilingFinish || "—"} | ${r.deductedOpeningSqFt.toFixed(0)} SF |`,
    );
  }
  return lines.join("\n");
}
