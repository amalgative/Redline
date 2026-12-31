import { docRegistry, sourceRendererFor } from "../documents/registry";
import { resolvePageEntry } from "../../state/pageModelStore";
import { toGray } from "../search/visualMatch";
import { newId, type AreaMarkup, type Markup, type Point, type PolylengthMarkup } from "../scene/markup";
import { pointInPolygon, type Space } from "../spaces/spaces";
import type { DocCalibration } from "./calibration";
import { resolveCalibration } from "./calibration";
import { computeMeasurement } from "./measurement";
import { FILL_SCALE, ringToCanonical, spaceFromFill } from "./dynamicFillRun";
import { segmentRoomsFast } from "./dynamicFillNative";
import { detectOpeningDeductionRatio, type AutoRoomSegmentOptions } from "./autoRoomSegment";
import { buildOpeningDeductionMarkers, extractRoomInteriorCutouts } from "./partitionAndCutoutTakeoff";
import { deduplicateSpaceName, suggestSpaceNameFromTextRuns } from "../ai/spaceAutoName";
import type { TextRun } from "../render/PdfRenderer";

export interface AutoRoomProposal {
  id: string;
  name: string;
  code?: string;
  page: number;
  polygon: Point[];
  areaValue: number;
  areaLabel: string;
  perimeterValue: number;
  perimeterLabel: string;
  openingGaps: number;
  deductionRatio: number;
  cutouts?: Point[][];
  selected: boolean;
}

const ROOM_PALETTE = [
  "#2563eb",
  "#059669",
  "#d97706",
  "#7c3aed",
  "#0891b2",
  "#db2777",
  "#4f46e5",
  "#0d9488",
];

function polygonPerimeterPts(poly: readonly Point[]): number {
  let sum = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!;
    const b = poly[(i + 1) % poly.length]!;
    sum += Math.hypot(b.x - a.x, b.y - a.y);
  }
  return sum;
}

function polygonAreaPts2(poly: readonly Point[]): number {
  let sum = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!;
    const b = poly[(i + 1) % poly.length]!;
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) / 2;
}

/**
 * Rasterize `page` once at `FILL_SCALE`, segment all enclosed rooms (Rust native
 * on desktop or pure-TS fallback), map rings to canonical PDF coordinates, and
 * auto-name every room from interior PDF text runs.
 */
export async function runAutoRoomTakeoff(
  docId: string,
  page: number,
  opts: {
    calibration?: DocCalibration | null;
    existingSpaces?: readonly { name: string }[];
    segmentOptions?: Partial<AutoRoomSegmentOptions>;
  } = {},
): Promise<AutoRoomProposal[]> {
  const rt = docRegistry.get(docId);
  if (!rt) return [];
  const entry = resolvePageEntry(docId, page);
  if (entry?.blank) return [];
  const renderer = (entry && sourceRendererFor(rt, entry)) || rt.renderer;
  const srcPage = entry?.sourceIndex ?? page;

  const rendered = await renderer
    .renderPage(srcPage, FILL_SCALE, 0, { cleanup: false })
    .catch(() => null);
  if (!rendered) return [];

  const w = Math.max(1, Math.round(rendered.width * FILL_SCALE));
  const h = Math.max(1, Math.round(rendered.height * FILL_SCALE));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return [];
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(rendered.bitmap, 0, 0, w, h);

  const img = ctx.getImageData(0, 0, w, h);
  const gray = toGray(img.data, w, h);
  const rooms = await segmentRoomsFast(gray, opts.segmentOptions);
  if (rooms.length === 0) return [];

  const runs: TextRun[] = renderer.getPageTextRuns
    ? await renderer.getPageTextRuns(srcPage).catch(() => [])
    : [];
  const subpaths = renderer.getPageSubpaths
    ? ((await renderer
        .getPageSubpaths(srcPage, { minX: -1e6, minY: -1e6, maxX: 1e6, maxY: 1e6 })
        .catch(() => null))?.subpaths ?? [])
    : [];

  const taken: { name: string }[] = [...(opts.existingSpaces ?? [])];
  const cal = resolveCalibration(opts.calibration ?? null, page);
  const proposals: (AutoRoomProposal & { _isNamed?: boolean })[] = [];

const GENUINE_ROOM_RX =
  /\b(office|conf(?:erence)?|lobby|corridor|hall(?:way)?|restroom|toilet|bath|mech(?:anical)?|elec(?:trical)?|janitor|storage|stor|kitchen|break|entry|vest(?:ibule)?|stair|elev(?:ator)?|lab|class(?:room)?|flex|bed(?:room)?|living|dining|garage|closet|utility|data|server|workroom)\b/i;
const TITLEBLOCK_OR_NOTES_RX =
  /\b(GENERAL\s+NOTES|FINISH\s+SCHEDULE|FOOTING\s+SCHEDULE|DOOR\s+SCHEDULE|SHEET\s+KEYNOTES|REQUIREMENTS|COPYRIGHT|ISSUE\s+DATE|PROJECT\s+NO)\b/i;

function polygonBbox(poly: readonly Point[]) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of poly) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY, bw: Math.max(0, maxX - minX), bh: Math.max(0, maxY - minY) };
}

  for (let i = 0; i < rooms.length; i++) {
    const r = rooms[i]!;
    const poly = ringToCanonical(r.polygon, rendered.height, FILL_SCALE);
    if (poly.length < 3) continue;

    // Filter out thin schedule-row banners and right-hand titleblock/notes boxes
    const bb = polygonBbox(poly);
    const aspect = Math.max(bb.bw / Math.max(1, bb.bh), bb.bh / Math.max(1, bb.bw));
    if (aspect > 10) continue;

    const suggestion = suggestSpaceNameFromTextRuns(runs, poly);
    const rawName = suggestion?.name ?? `Room ${i + 1}`;
    const isGenuineRoom = Boolean(suggestion && GENUINE_ROOM_RX.test(suggestion.name));
    if (!isGenuineRoom) {
      if (rendered.width > rendered.height * 1.15 && bb.minX >= rendered.width * 0.73) {
        continue;
      }
      const insideText = runs
        .filter((tr) => pointInPolygon({ x: tr.x + tr.width / 2, y: tr.y + tr.height / 2 }, poly))
        .map((tr) => tr.str)
        .join(" ");
      if (TITLEBLOCK_OR_NOTES_RX.test(insideText)) continue;
    }

    const name = deduplicateSpaceName(rawName, taken);
    taken.push({ name });

    const perimPts = polygonPerimeterPts(poly);
    const deductionRatio = detectOpeningDeductionRatio(r, perimPts);

    let areaValue = polygonAreaPts2(poly);
    let areaLabel = `${Math.round(areaValue)} pt²`;
    let perimeterValue = perimPts * (1 - deductionRatio);
    let perimeterLabel = `${Math.round(perimeterValue)} pt`;

    if (cal) {
      const dummyArea: AreaMarkup = {
        id: "tmp-a",
        type: "area",
        page,
        layerId: null,
        author: "",
        createdAt: 0,
        subject: name,
        strokeColor: "#2563eb",
        fillColor: "#2563eb",
        strokeWidth: 1.5,
        strokeOpacity: 1,
        fillOpacity: 0.14,
        lineStyle: "solid",
        points: poly,
      };
      const mArea = computeMeasurement(dummyArea, cal);
      if (mArea) {
        areaValue = mArea.value;
        areaLabel = `${mArea.value.toFixed(1)} sq ${cal.unit}`;
      }
      const closedPts = [...poly, poly[0]!];
      const dummyWall: PolylengthMarkup = {
        id: "tmp-w",
        type: "polylength",
        page,
        layerId: null,
        author: "",
        createdAt: 0,
        subject: `${name} — Wall`,
        strokeColor: "#059669",
        fillColor: "transparent",
        strokeWidth: 1.5,
        strokeOpacity: 1,
        fillOpacity: 0,
        lineStyle: "solid",
        closed: true,
        points: closedPts,
      };
      const mWall = computeMeasurement(dummyWall, cal);
      if (mWall) {
        perimeterValue = mWall.value * (1 - deductionRatio);
        perimeterLabel =
          deductionRatio > 0
            ? `${perimeterValue.toFixed(1)} ${cal.unit} (-${Math.round(deductionRatio * 100)}%)`
            : `${perimeterValue.toFixed(1)} ${cal.unit}`;
      }
    }

    const cutouts = subpaths.length > 0 ? extractRoomInteriorCutouts(poly, subpaths) : [];

    proposals.push({
      id: `ar-${page}-${i}-${Date.now().toString(36)}`,
      name,
      ...(suggestion?.code ? { code: suggestion.code } : {}),
      page,
      polygon: poly,
      areaValue,
      areaLabel,
      perimeterValue,
      perimeterLabel,
      openingGaps: r.openingGaps,
      deductionRatio,
      ...(cutouts.length > 0 ? { cutouts } : {}),
      selected: true,
      _isNamed: isGenuineRoom || Boolean(suggestion?.code),
    });
  }

  // When a sheet has real detected room labels/numbers, default-check only those
  // genuine rooms so unlabeled exterior pockets aren't bulk-committed by accident.
  const anyNamed = proposals.some((p) => p._isNamed);
  return proposals.map(({ _isNamed, ...rest }) => ({
    ...rest,
    selected: anyNamed ? Boolean(_isNamed) : true,
  }));
}

/**
 * Convert selected `AutoRoomProposal` items into Redline Spaces, Floor Area
 * markups, and optional Wall Perimeter polylength markups ready for one
 * undoable batch commit.
 */
export function buildAutoRoomTakeoffArtifacts(
  proposals: readonly AutoRoomProposal[],
  opts: {
    createSpaces: boolean;
    createAreas: boolean;
    createWalls: boolean;
    deductOpenings?: boolean;
    includeOpeningMarkers?: boolean;
    page: number;
    layerId: string | null;
    author: string;
  },
): { spaces: Space[]; markups: Markup[] } {
  const spaces: Space[] = [];
  const markups: Markup[] = [];
  const now = Date.now();
  let idx = 0;

  for (const p of proposals) {
    if (!p.selected || p.polygon.length < 3) continue;
    const color = ROOM_PALETTE[idx % ROOM_PALETTE.length]!;
    idx++;

    if (opts.createSpaces) {
      spaces.push(spaceFromFill(p.polygon, opts.page, p.name, color));
    }
    if (opts.createAreas) {
      const area: AreaMarkup = {
        id: newId(),
        type: "area",
        page: opts.page,
        layerId: opts.layerId,
        author: opts.author,
        createdAt: now,
        subject: `Floor Area — ${p.name}`,
        custom: { label: p.name },
        comments: `Auto-Room Takeoff (${p.areaLabel})`,
        strokeColor: color,
        fillColor: color,
        strokeWidth: 1.5,
        strokeOpacity: 0.9,
        fillOpacity: 0.14,
        lineStyle: "solid",
        points: p.polygon.map((pt) => ({ ...pt })),
        ...(p.cutouts && p.cutouts.length > 0
          ? { cutouts: p.cutouts.map((ring) => ring.map((pt) => ({ ...pt }))) }
          : {}),
      };
      markups.push(area);
    }
    if (opts.includeOpeningMarkers && p.openingGaps > 0) {
      markups.push(
        ...buildOpeningDeductionMarkers(p.polygon, Math.min(4, p.openingGaps), opts.page, p.name, {
          author: opts.author,
          layerId: opts.layerId,
        }),
      );
    }
    if (opts.createWalls) {
      const closed = [...p.polygon.map((pt) => ({ ...pt })), { ...p.polygon[0]! }];
      const note =
        opts.deductOpenings && p.openingGaps > 0
          ? `Auto-Wall Perimeter (${p.openingGaps} opening${p.openingGaps === 1 ? "" : "s"} deducted: -${Math.round(p.deductionRatio * 100)}%)`
          : `Auto-Wall Perimeter (${p.perimeterLabel})`;
      const wall: PolylengthMarkup = {
        id: newId(),
        type: "polylength",
        page: opts.page,
        layerId: opts.layerId,
        author: opts.author,
        createdAt: now,
        subject: `Wall Perimeter — ${p.name}`,
        custom: { label: `${p.name} Walls` },
        comments: note,
        strokeColor: color,
        fillColor: "transparent",
        strokeWidth: 2,
        strokeOpacity: 0.95,
        fillOpacity: 0,
        lineStyle: "solid",
        closed: true,
        points: closed,
      };
      markups.push(wall);
    }
  }

  return { spaces, markups };
}

function convexHull(pts: readonly Point[]): Point[] {
  if (pts.length <= 3) return pts.map((p) => ({ ...p }));
  const sorted = [...pts].sort((a, b) => a.x - b.x || a.y - b.y);
  const cross = (o: Point, a: Point, b: Point) =>
    (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: Point[] = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, p) <= 0) {
      lower.pop();
    }
    lower.push({ ...p });
  }
  const upper: Point[] = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i]!;
    while (upper.length >= 2 && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, p) <= 0) {
      upper.pop();
    }
    upper.push({ ...p });
  }
  lower.pop();
  upper.pop();
  return [...lower, ...upper];
}

/**
 * Merge 2 or more selected `AutoRoomProposal` items on the same page into a
 * single combined room proposal (e.g. combining L-shaped room halves or an
 * alcove into its parent room before committing).
 */
export function mergeAutoRoomProposals(
  proposals: readonly AutoRoomProposal[],
): AutoRoomProposal[] {
  const checked = proposals.filter((p) => p.selected);
  if (checked.length < 2) return [...proposals];

  const page = checked[0]!.page;
  const samePage = checked.filter((p) => p.page === page);
  if (samePage.length < 2) return [...proposals];

  const allPts: Point[] = [];
  let totalArea = 0;
  let totalPerim = 0;
  let totalGaps = 0;
  const names: string[] = [];

  for (const r of samePage) {
    for (const pt of r.polygon) allPts.push(pt);
    totalArea += r.areaValue;
    totalPerim += r.perimeterValue;
    totalGaps += r.openingGaps;
    names.push(r.name);
  }

  const hull = convexHull(allPts);
  const areaUnit = samePage[0]!.areaLabel.replace(/^[\d.,-]+\s*/, "").trim() || "sq ft";
  const perimUnit = samePage[0]!.perimeterLabel.replace(/^[\d.,-]+\s*/, "").replace(/\s*\([^)]*\)$/, "").trim() || "ft";
  const mergedName = names.length <= 2 ? names.join(" + ") : `${names[0]} + ${names.length - 1} rooms`;
  const deductionRatio = Math.min(0.35, samePage.reduce((s, r) => s + r.deductionRatio, 0) / samePage.length);

  const merged: AutoRoomProposal = {
    id: `ar-merged-${page}-${Date.now().toString(36)}`,
    name: mergedName,
    page,
    polygon: hull,
    areaValue: Number(totalArea.toFixed(2)),
    areaLabel: `${totalArea.toFixed(1)} ${areaUnit}`,
    perimeterValue: Number(totalPerim.toFixed(2)),
    perimeterLabel: `${totalPerim.toFixed(1)} ${perimUnit}`,
    openingGaps: totalGaps,
    deductionRatio,
    selected: true,
  };

  const mergedIds = new Set(samePage.map((r) => r.id));
  const out: AutoRoomProposal[] = [];
  let inserted = false;
  for (const p of proposals) {
    if (mergedIds.has(p.id)) {
      if (!inserted) {
        out.push(merged);
        inserted = true;
      }
    } else {
      out.push(p);
    }
  }
  return out;
}
