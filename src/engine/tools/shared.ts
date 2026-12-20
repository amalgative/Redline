import type { Markup } from "../scene/markup";
import { newId } from "../scene/markup";
import { translateMarkup } from "../scene/transform";
import { resolveToolStyle } from "../settings/schema";
import type { CustomTool } from "../settings/schema";
import { groupBounds } from "../scene/align";
import { useSettingsStore } from "../../state/settingsStore";
import { useCalibrationStore } from "../../state/calibrationStore";
import { useSceneStore } from "../../state/sceneStore";
import { getSymbol, symbolSize, SYMBOLS } from "../symbols/symbols";
import { hasStampTokens, substituteStampTokens, type StampFieldValues } from "../symbols/stampVars";
import { measureAnchor, measurementLabel } from "../measure/measurement";
import type { Point, ToolContext } from "./Tool";
import { currentAuthor } from "../../state/authorStore";

/** Live dimension label for a measurement markup being drawn (ghost preview). */
export function ghostMeasureLabel(m: Markup, ctx: ToolContext): string | undefined {
  const anchor = measureAnchor(m);
  if (!anchor) return undefined;
  const cal = useCalibrationStore.getState().resolve(ctx.docId, ctx.page, anchor);
  const units = useSettingsStore.getState().settings.units;
  return measurementLabel(m, cal, units) ?? undefined;
}

export const dist = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

/**
 * §138 — the direction a gesture currently points: degrees CCW from +x in
 * canonical (Y-up) space, from the anchor toward the live cursor.
 *
 * ⚠⚠ **`null` IS NOT ZERO, AND THAT IS THE WHOLE POINT.** A typed distance with
 * no angle follows this direction, and a missing one silently defaulting to 0°
 * draws DUE EAST — a line of exactly the length asked for, pointing somewhere
 * nobody chose. `precisionInput.test.ts` already refuses `@abc` for that reason
 * ("must not become 0° — that draws due east"); this is the same hazard reached
 * from the other side, so the absence is reported and `projectNextPoint`
 * refuses.
 */
export function directionDeg(from: Point | null, to: Point | null): number | null {
  if (!from || !to) return null;
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  if (Math.hypot(dx, dy) < 1e-9) return null;
  return (Math.atan2(dy, dx) * 180) / Math.PI;
}

/** #rgb / #rrggbb → an rgba() string at the given alpha (for translucent fills). */
export function hexToRgba(hex: string, alpha: number): string {
  let h = hex.replace("#", "");
  if (h.length === 3) h = h.split("").map((c) => c + c).join("");
  const n = parseInt(h, 16);
  if (h.length !== 6 || Number.isNaN(n)) return `rgba(0,162,255,${alpha})`;
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
}

/** Common metadata + style (from the user's settings template) for a new markup. */
export function common(ctx: ToolContext, subject: string, tool: string) {
  const settings = useSettingsStore.getState().settings;
  // A Takeoff Tools measurement preset overrides the default subject (and label)
  // so an estimator's runs land pre-tagged. Only applies to the tool it targets.
  const tk = useSceneStore.getState().activeTakeoff;
  const takeoff = tk && tk.tool === tool ? tk : null;
  // A Subject/Name pre-set in the Properties panel (before drawing) names the
  // run; a takeoff preset's subject wins over it.
  const ps = useSceneStore.getState().pendingSubject;
  const pending = ps && ps.tool === tool ? ps.text.trim() : "";
  return {
    id: newId(),
    page: ctx.page,
    layerId: ctx.activeLayerId,
    ...resolveToolStyle(settings, tool),
    author: currentAuthor(),
    createdAt: Date.now(),
    subject: takeoff?.subject ?? (pending || subject),
    ...(takeoff?.label ? { label: takeoff.label } : {}),
    ...(takeoff?.depth != null ? { depth: takeoff.depth } : {}),
    ...(takeoff?.customDefaults && Object.keys(takeoff.customDefaults).length
      ? { custom: { ...takeoff.customDefaults } }
      : {}),
    ...(takeoff?.assemblyId ? { assemblyId: takeoff.assemblyId } : {}),
  };
}

export type MakeMarkup = (a: Point, b: Point, ctx: ToolContext) => Markup | null;

export function rectMarkup(a: Point, b: Point, ctx: ToolContext): Markup | null {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  const width = Math.abs(b.x - a.x);
  const height = Math.abs(b.y - a.y);
  if (width < 1 && height < 1) return null;
  return { ...common(ctx, "Rectangle", "rectangle"), type: "rectangle", x, y, width, height };
}

export function ellipseMarkup(a: Point, b: Point, ctx: ToolContext): Markup | null {
  const rx = Math.abs(b.x - a.x) / 2;
  const ry = Math.abs(b.y - a.y) / 2;
  if (rx < 0.5 && ry < 0.5) return null;
  const cx = (a.x + b.x) / 2;
  const cy = (a.y + b.y) / 2;
  return { ...common(ctx, "Ellipse", "ellipse"), type: "ellipse", cx, cy, rx, ry, angle: 0 };
}

export function lineMarkup(a: Point, b: Point, ctx: ToolContext): Markup | null {
  if (dist(a, b) < 1) return null;
  return { ...common(ctx, "Line", "line"), type: "line", x1: a.x, y1: a.y, x2: b.x, y2: b.y };
}

export function lengthMarkup(a: Point, b: Point, ctx: ToolContext): Markup | null {
  if (dist(a, b) < 1) return null;
  return { ...common(ctx, SUBJECT.length, "length"), type: "length", x1: a.x, y1: a.y, x2: b.x, y2: b.y };
}

export const DRAG_PX = 3; // movement (screen px) that distinguishes a drag from a click

/**
 * The eraser nib, in SCREEN pixels.
 *
 * ⚠ Screen, then divided by the zoom — like {@link PEN_MIN_DIST}. A canonical
 * radius would be a hairline zoomed in and swallow the sheet zoomed out, so the
 * tool would need re-learning at every scale.
 */
export const ERASER_RADIUS_PX = 10;

export const POLY_SNAP_PX = 8;

/**
 * Default Subject per tool, matching Bluebeam Revu's names.
 *
 * **Subject is not a label — it is the grouping key.** The Markups List rolls
 * takeoff totals up by Subject, so if our Length measurements said "Length" and
 * Revu's said "Length Measurement", a sheet containing both would show two
 * groups and split the total. Matching the names is what lets a drawing marked
 * up in Revu and finished here add up to one number.
 *
 * Only NEW markups get these; existing ones keep whatever Subject they were
 * saved with, because Subject is user-editable data and rewriting it would
 * silently regroup someone's finished takeoff.
 */
export const SUBJECT = {
  length: "Length Measurement",
  polylength: "Polylength Measurement",
  perimeter: "Perimeter",
  area: "Area Measurement",
  count: "Count Measurement",
  polyline: "PolyLine",
  text: "Text Box",
} as const;

/** Build a Redaction MARK from a dragged box. Opaque black by default so it
 *  visibly covers, with the warning border supplied by the renderer. */
export function redactionMarkup(a: Point, b: Point, ctx: ToolContext): Markup | null {
  const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
  const width = Math.abs(b.x - a.x), height = Math.abs(b.y - a.y);
  if (width < 2 || height < 2) return null;
  return {
    ...common(ctx, "Redaction", "redaction"),
    type: "redaction",
    x, y, width, height,
    fillColor: "#000000",
    strokeColor: "#ff3b30",
  } as Markup;
}

/** Build a Symbol markup from a placement box (down→up). A near-zero drag drops
 *  the symbol at its default size centred on the click; a real drag sizes it. */
export function symbolMarkup(a: Point, b: Point, ctx: ToolContext): Markup | null {
  // Fall back to the first library symbol so the Stamp tool is never a dead click
  // before anything has been picked from the Toolbox.
  const id = useSceneStore.getState().activeSymbolId;
  const def = (id ? getSymbol(id) : null) ?? SYMBOLS[0];
  if (!def) return null;
  const dw = Math.abs(b.x - a.x);
  const dh = Math.abs(b.y - a.y);
  const s = symbolSize(def);
  let x: number, y: number, width: number, height: number;
  if (dw > 4 || dh > 4) {
    // Keep the symbol's aspect ratio: grow its natural box to cover the drag,
    // anchored at the down point.
    const scale = Math.max(dw / s.w, dh / s.h, 0.2);
    width = s.w * scale;
    height = s.h * scale;
    x = b.x >= a.x ? a.x : a.x - width;
    y = b.y >= a.y ? a.y : a.y - height;
  } else {
    width = s.w;
    height = s.h;
    x = a.x - width / 2;
    y = a.y - height / 2;
  }
  // Editable / dynamic stamps use any pending panel label (with token expansion
  // on {date}/{user}/{bates}/…); Bates/counters are peeked here and advanced on commit.
  const state = useSceneStore.getState();
  let label = def.hasLabel
    ? (state.activeSymbolLabel !== null && state.activeSymbolId === def.id
        ? state.activeSymbolLabel
        : def.defaultLabel)
    : undefined;
  if (label && hasStampTokens(label)) {
    label = substituteStampTokens(label, { docId: ctx.docId, page: ctx.page });
  }
  return {
    ...common(ctx, def.name, "symbol"),
    type: "symbol",
    symbolId: def.id,
    x, y, width, height,
    label,
  };
}

/** Build a composite stamp's markups placed (centred) at `at`: copies of the
 *  stored group with a fresh shared groupId + new ids, on the current page/layer,
 *  with any dynamic text tokens resolved. */
export function groupStampMarkups(
  ctx: ToolContext,
  at: Point,
  tool: CustomTool,
  fieldValues?: StampFieldValues,
): Markup[] {
  const stored = (tool.markups ?? []) as Markup[];
  if (!stored.length) return [];
  const b = groupBounds(stored);
  const w = b.maxX - b.minX;
  const h = b.maxY - b.minY;
  const gid = newId();
  // Stored markups have their min-corner near the origin; centre the group on the click.
  const dx = at.x - w / 2 - b.minX;
  const dy = at.y - h / 2 - b.minY;
  return stored.map((m) => {
    const mk = {
      ...translateMarkup(m, dx, dy),
      id: newId(),
      groupId: gid,
      page: ctx.page,
      layerId: ctx.activeLayerId,
      createdAt: Date.now(),
    } as Markup & { content?: string };
    if ((mk.type === "text" || mk.type === "callout") && hasStampTokens(mk.content)) {
      mk.content = substituteStampTokens(mk.content!, { docId: ctx.docId, page: ctx.page }, undefined, fieldValues);
    }
    return mk;
  });
}
