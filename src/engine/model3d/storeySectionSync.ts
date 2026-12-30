import type { Space } from "../spaces/spaces";
import type { BimRoomInfo } from "./roomLink";
import type { Model3DPin, Point3, SectionState } from "./section";
import { newId, type CalloutMarkup } from "../scene/markup";

export interface StoreyElevationInfo {
  id: string;
  label: string;
  elevation: number;
}

export interface StoreySectionSyncResult {
  matchedStorey: StoreyElevationInfo;
  section: SectionState;
  floorElevation: number;
  ceilingElevation: number;
}

function normToken(s: string | undefined): string {
  return (s ?? "").trim().toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

/**
 * Match a 2D Space (by explicit `bimStorey`, linked `bimRoomId`, or name/level token)
 * to the corresponding 3D BIM storey and optional room.
 */
export function match2DSpaceTo3DStorey(
  space: Pick<Space, "name" | "bimRoomId" | "bimRoomName" | "bimStorey">,
  storeys: readonly StoreyElevationInfo[],
  rooms: readonly BimRoomInfo[] = [],
): { storey: StoreyElevationInfo | null; room: BimRoomInfo | null } {
  const matchedRoom =
    (space.bimRoomId ? rooms.find((r) => r.nodeId === space.bimRoomId) : undefined) ??
    (space.bimRoomName
      ? rooms.find((r) => normToken(r.name) === normToken(space.bimRoomName))
      : undefined) ??
    rooms.find((r) => normToken(r.name) === normToken(space.name)) ??
    null;

  const targetStoreyName = space.bimStorey || matchedRoom?.storey || "";
  if (!storeys.length) return { storey: null, room: matchedRoom };

  if (targetStoreyName) {
    const tNorm = normToken(targetStoreyName);
    const exact = storeys.find((s) => normToken(s.label) === tNorm);
    if (exact) return { storey: exact, room: matchedRoom };
    const partial = storeys.find((s) => normToken(s.label).includes(tNorm) || tNorm.includes(normToken(s.label)));
    if (partial) return { storey: partial, room: matchedRoom };
  }

  // Fallback: match level digit (e.g. "Level 2" / "2F" / "Floor 2") from the Space name.
  const numMatch = /(?:level|floor|storey|story|fl|l)\s*(\d+)/i.exec(space.name);
  if (numMatch?.[1]) {
    const n = numMatch[1];
    const byNum = storeys.find((s) => new RegExp(`\\b(?:level|floor|storey|story|fl|l)?\\s*${n}\\b`, "i").test(s.label));
    if (byNum) return { storey: byNum, room: matchedRoom };
  }

  return { storey: null, room: matchedRoom };
}

/**
 * Compute a tight 6-plane Section Box (`boxEnabled: true`, sliced along Y elevation)
 * framing the requested building storey between its floor elevation and the next
 * storey's floor elevation (or `+defaultStoreyHeight` above the top storey).
 */
export function computeStoreySectionBox(
  storeys: readonly StoreyElevationInfo[],
  targetStoreyName: string,
  modelBox: { min: Point3; max: Point3 },
  currentSection: SectionState,
  opts: { defaultStoreyHeight?: number; slabMargin?: number } = {},
): StoreySectionSyncResult | null {
  if (!storeys.length || !targetStoreyName.trim()) return null;
  const sorted = [...storeys].sort((a, b) => a.elevation - b.elevation);
  const tNorm = normToken(targetStoreyName);
  let idx = sorted.findIndex((s) => normToken(s.label) === tNorm);
  if (idx < 0) {
    idx = sorted.findIndex((s) => normToken(s.label).includes(tNorm) || tNorm.includes(normToken(s.label)));
  }
  if (idx < 0) return null;

  const matched = sorted[idx]!;
  const nextStorey = sorted[idx + 1];
  const defaultH = opts.defaultStoreyHeight ?? 3.6;
  const margin = opts.slabMargin ?? 0.25;

  const floorElevation = matched.elevation - margin;
  const ceilingElevation = nextStorey ? nextStorey.elevation + margin : matched.elevation + defaultH;

  const spanY = Math.max(1e-3, modelBox.max[1] - modelBox.min[1]);
  const toPct = (y: number) => Math.max(0, Math.min(100, Math.round(((y - modelBox.min[1]) / spanY) * 100)));

  const minYPct = toPct(floorElevation);
  const maxYPct = Math.max(minYPct + 2, toPct(ceilingElevation));

  const section: SectionState = {
    ...currentSection,
    yEnabled: false,
    boxEnabled: true,
    minXPct: currentSection.minXPct ?? 0,
    maxXPct: currentSection.maxXPct ?? 100,
    minYPct,
    maxYPct: Math.min(100, maxYPct),
    minZPct: currentSection.minZPct ?? 0,
    maxZPct: currentSection.maxZPct ?? 100,
  };

  return {
    matchedStorey: matched,
    section,
    floorElevation,
    ceilingElevation,
  };
}

/**
 * Build a synchronized 2D Callout RFI markup + 3D BIM Issue Pin pair for a
 * selected 3D element so 2D drawings and 3D models stay cross-linked.
 */
export function buildLinked2D3DRfiPinPayload(opts: {
  elementId: string;
  elementName: string;
  pos3d: Point3;
  page: number;
  x2d: number;
  y2d: number;
  author: string;
  layerId?: string | null;
  storeyLabel?: string;
  notes?: string;
}): { markup: CalloutMarkup; pin: Model3DPin } {
  const now = Date.now();
  const markupId = newId();
  const pinId = `pin-rfi-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const title = `3D RFI: ${opts.elementName}`;
  const noteBody =
    opts.notes?.trim() ||
    `Verify ${opts.elementName}${opts.storeyLabel ? ` (${opts.storeyLabel})` : ""} against 2D contract drawings.`;

  const markup: CalloutMarkup = {
    id: markupId,
    type: "callout",
    page: opts.page,
    layerId: opts.layerId ?? null,
    author: opts.author,
    createdAt: now,
    strokeColor: "#dc2626",
    strokeWidth: 1.5,
    strokeOpacity: 1,
    fillColor: "#fef2f2",
    fillOpacity: 0.92,
    lineStyle: "solid",
    subject: title,
    comments: noteBody,
    status: "Open",
    bimElementId: opts.elementId,
    bimPinId: pinId,
    x: opts.x2d + 40,
    y: opts.y2d + 24,
    width: 180,
    height: 54,
    content: `${title}\n${noteBody}`,
    fontFamily: "Helvetica",
    fontSize: 10,
    textColor: "#7f1d1d",
    bold: false,
    italic: false,
    underline: false,
    align: "left",
    lineHeight: 1.25,
    leaders: [[{ x: opts.x2d + 24, y: opts.y2d + 42 }, { x: opts.x2d, y: opts.y2d }]],
    custom: {
      bimElementName: opts.elementName,
      ...(opts.storeyLabel ? { bimStorey: opts.storeyLabel } : {}),
    },
  };

  const pin: Model3DPin = {
    id: pinId,
    title,
    notes: noteBody,
    status: "open",
    pos: opts.pos3d,
    elementId: opts.elementId,
    elementName: opts.elementName,
    linkedMarkupId: markupId,
    linkedPage: opts.page,
    createdAt: now,
    author: opts.author,
  };

  return { markup, pin };
}
