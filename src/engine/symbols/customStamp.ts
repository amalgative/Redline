import type { CustomTool } from "../settings/schema";
import type {
  EllipseMarkup,
  ImageMarkup,
  Markup,
  PolygonMarkup,
  PolyVertex,
  RectangleMarkup,
  TextMarkup,
} from "../scene/markup";
import { newId } from "../scene/markup";
import { previewStampLabel } from "./stampVars";

export type StampBorder = "single" | "double" | "none";
export type StampSize = "sm" | "md" | "lg";
export type StampShape =
  | "rectangle"
  | "square"
  | "circle"
  | "oval"
  | "triangle"
  | "diamond"
  | "hexagon"
  | "octagon"
  | "pill";

export const STAMP_SHAPES: readonly { value: StampShape; label: string }[] = [
  { value: "rectangle", label: "Rectangle" },
  { value: "square", label: "Square" },
  { value: "circle", label: "Circle" },
  { value: "oval", label: "Oval" },
  { value: "triangle", label: "Triangle" },
  { value: "diamond", label: "Diamond" },
  { value: "hexagon", label: "Hexagon" },
  { value: "octagon", label: "Octagon" },
  { value: "pill", label: "Pill / Capsule" },
];

export interface TextStampSpec {
  name: string;
  caption: string;
  body: string;
  color: string;
  border: StampBorder;
  tintedFill: boolean;
  size: StampSize;
  /** Stamp outline shape (defaults to `"rectangle"`). */
  shape?: StampShape;
  /** Explicit background fill color (`null` = transparent; `undefined` falls back to `tintedFill`). */
  fillColor?: string | null;
  /** Background fill opacity `0..1` (defaults to `1` for explicit `fillColor`, or `0.08` for legacy `tintedFill`). */
  fillOpacity?: number;
}

const SIZE_DIMS: Record<StampSize, { w: number; h: number; capPt: number; bodyPt: number }> = {
  sm: { w: 124, h: 42, capPt: 11, bodyPt: 8.5 },
  md: { w: 172, h: 54, capPt: 14, bodyPt: 10 },
  lg: { w: 224, h: 66, capPt: 17, bodyPt: 11.5 },
};

function baseFields(subject: string, strokeColor: string) {
  return {
    id: newId(),
    page: 0,
    layerId: "layer-default",
    author: "",
    createdAt: 0,
    subject,
    strokeColor,
    strokeWidth: 2,
    strokeOpacity: 1,
    fillColor: null as string | null,
    fillOpacity: 1,
    lineStyle: "solid" as const,
  };
}

interface TextBox {
  tx: number;
  ty: number;
  tw: number;
  th: number;
}

interface BuiltShapeGeometry {
  outer: Markup;
  inner?: Markup;
  textBox: TextBox;
}

function pillPoints(w: number, h: number, inset: number): PolyVertex[] {
  const iw = Math.max(8, w - inset * 2);
  const ih = Math.max(8, h - inset * 2);
  const r = Math.min(iw * 0.49, ih * 0.5);
  const xL = inset + r;
  const xR = inset + iw - r;
  const cy = inset + ih * 0.5;
  const pts: PolyVertex[] = [];
  const steps = 12;
  for (let i = 0; i <= steps; i++) {
    const a = -Math.PI / 2 + (Math.PI * i) / steps;
    pts.push({ x: Number((xR + Math.cos(a) * r).toFixed(2)), y: Number((cy + Math.sin(a) * r).toFixed(2)) });
  }
  for (let i = 0; i <= steps; i++) {
    const a = Math.PI / 2 + (Math.PI * i) / steps;
    pts.push({ x: Number((xL + Math.cos(a) * r).toFixed(2)), y: Number((cy + Math.sin(a) * r).toFixed(2)) });
  }
  return pts;
}

function scaleVertices(
  pts: readonly PolyVertex[],
  cx: number,
  cy: number,
  kx: number,
  ky: number,
): PolyVertex[] {
  return pts.map((p) => ({
    x: Number((cx + (p.x - cx) * kx).toFixed(2)),
    y: Number((cy + (p.y - cy) * ky).toFixed(2)),
  }));
}

function buildShapeGeometry(opts: {
  shape: StampShape;
  subject: string;
  strokeColor: string;
  border: StampBorder;
  fillColor: string | null;
  fillOpacity: number;
  dims: { w: number; h: number; capPt: number; bodyPt: number };
  hasTwoLines: boolean;
  expandedLongest: number;
}): BuiltShapeGeometry {
  const { shape, subject, strokeColor, border, fillColor, fillOpacity, dims, hasTwoLines, expandedLongest } = opts;
  const strokeWidth = border === "none" ? 0 : 2;
  const noStroke = border === "none";
  const padYBase = border === "double" ? 6 : 4;
  const textPx = expandedLongest * dims.capPt * 0.65;

  const makeRect = (
    x: number,
    y: number,
    w: number,
    h: number,
    sw: number,
    ns: boolean,
    fc: string | null,
    fo: number,
  ): RectangleMarkup => ({
    ...baseFields(subject, strokeColor),
    type: "rectangle",
    x,
    y,
    width: w,
    height: h,
    strokeWidth: sw,
    noStroke: ns,
    fillColor: fc,
    fillOpacity: fo,
  });

  const makeEllipse = (
    cx: number,
    cy: number,
    rx: number,
    ry: number,
    sw: number,
    ns: boolean,
    fc: string | null,
    fo: number,
  ): EllipseMarkup => ({
    ...baseFields(subject, strokeColor),
    type: "ellipse",
    cx,
    cy,
    rx,
    ry,
    angle: 0,
    strokeWidth: sw,
    noStroke: ns,
    fillColor: fc,
    fillOpacity: fo,
  });

  const makePolygon = (
    points: PolyVertex[],
    sw: number,
    ns: boolean,
    fc: string | null,
    fo: number,
  ): PolygonMarkup => ({
    ...baseFields(subject, strokeColor),
    type: "polygon",
    points,
    strokeWidth: sw,
    noStroke: ns,
    fillColor: fc,
    fillOpacity: fo,
  });

  switch (shape) {
    case "square": {
      const s = Math.max(Math.round(dims.h * 1.45), Math.min(220, Math.round(textPx + 24)));
      const inset = 4;
      const pad = Math.max(6, padYBase + 2);
      return {
        outer: makeRect(0, 0, s, s, strokeWidth, noStroke, fillColor, fillOpacity),
        ...(border === "double"
          ? { inner: makeRect(inset, inset, Math.max(8, s - inset * 2), Math.max(8, s - inset * 2), 1, false, null, 0) }
          : {}),
        textBox: { tx: pad, ty: pad, tw: s - pad * 2, th: s - pad * 2 },
      };
    }

    case "circle": {
      const d = Math.max(Math.round(dims.h * 1.55), Math.min(240, Math.round(textPx * 1.18 + 26)));
      const r = d / 2;
      const inset = 4;
      const padX = Math.round(d * 0.14);
      const padY = Math.round(d * 0.22);
      return {
        outer: makeEllipse(r, r, r, r, strokeWidth, noStroke, fillColor, fillOpacity),
        ...(border === "double"
          ? { inner: makeEllipse(r, r, Math.max(4, r - inset), Math.max(4, r - inset), 1, false, null, 0) }
          : {}),
        textBox: { tx: padX, ty: padY, tw: d - padX * 2, th: d - padY * 2 },
      };
    }

    case "oval": {
      const w = Math.max(Math.round(dims.w * 1.12), Math.min(340, Math.round(textPx * 1.2 + 36)));
      const h = Math.round(dims.h * 1.25);
      const inset = 4;
      const padX = Math.round(w * 0.15);
      const padY = Math.round(h * 0.18);
      return {
        outer: makeEllipse(w / 2, h / 2, w / 2, h / 2, strokeWidth, noStroke, fillColor, fillOpacity),
        ...(border === "double"
          ? { inner: makeEllipse(w / 2, h / 2, Math.max(6, w / 2 - inset), Math.max(4, h / 2 - inset), 1, false, null, 0) }
          : {}),
        textBox: { tx: padX, ty: padY, tw: w - padX * 2, th: h - padY * 2 },
      };
    }

    case "triangle": {
      const w = Math.max(Math.round(dims.h * 1.85), Math.min(260, Math.round(textPx * 1.55 + 34)));
      const h = Math.round(w * 0.866);
      const pts: PolyVertex[] = [
        { x: w / 2, y: h },
        { x: w, y: 0 },
        { x: 0, y: 0 },
      ];
      const k = Math.max(0.55, 1 - 12 / Math.max(18, h));
      return {
        outer: makePolygon(pts, strokeWidth, noStroke, fillColor, fillOpacity),
        ...(border === "double"
          ? { inner: makePolygon(scaleVertices(pts, w / 2, h / 3, k, k), 1, false, null, 0) }
          : {}),
        textBox: {
          tx: Math.round(w * 0.22),
          ty: Math.round(h * 0.08),
          tw: Math.round(w * 0.56),
          th: Math.round(h * 0.44),
        },
      };
    }

    case "diamond": {
      const w = Math.max(dims.w, Math.min(280, Math.round(textPx * 1.45 + 34)));
      const h = Math.max(Math.round(dims.h * 1.65), Math.round(w * 0.72));
      const pts: PolyVertex[] = [
        { x: w / 2, y: h },
        { x: w, y: h / 2 },
        { x: w / 2, y: 0 },
        { x: 0, y: h / 2 },
      ];
      const kx = Math.max(0.55, 1 - 11 / Math.max(24, w));
      const ky = Math.max(0.55, 1 - 11 / Math.max(24, h));
      return {
        outer: makePolygon(pts, strokeWidth, noStroke, fillColor, fillOpacity),
        ...(border === "double"
          ? { inner: makePolygon(scaleVertices(pts, w / 2, h / 2, kx, ky), 1, false, null, 0) }
          : {}),
        textBox: {
          tx: Math.round(w * 0.23),
          ty: Math.round(h * 0.24),
          tw: Math.round(w * 0.54),
          th: Math.round(h * 0.52),
        },
      };
    }

    case "hexagon": {
      const w = Math.max(Math.round(dims.w * 1.05), Math.min(320, Math.round(textPx * 1.2 + 40)));
      const h = Math.round(dims.h * 1.22);
      const dx = Math.round(Math.min(w * 0.22, h * 0.45));
      const pts: PolyVertex[] = [
        { x: dx, y: h },
        { x: w - dx, y: h },
        { x: w, y: h / 2 },
        { x: w - dx, y: 0 },
        { x: dx, y: 0 },
        { x: 0, y: h / 2 },
      ];
      const kx = Math.max(0.6, 1 - 9 / Math.max(24, w));
      const ky = Math.max(0.6, 1 - 8 / Math.max(24, h));
      return {
        outer: makePolygon(pts, strokeWidth, noStroke, fillColor, fillOpacity),
        ...(border === "double"
          ? { inner: makePolygon(scaleVertices(pts, w / 2, h / 2, kx, ky), 1, false, null, 0) }
          : {}),
        textBox: {
          tx: dx + 4,
          ty: 6,
          tw: Math.max(16, w - (dx + 4) * 2),
          th: Math.max(12, h - 12),
        },
      };
    }

    case "octagon": {
      const w = Math.max(Math.round(dims.w * 0.95), Math.min(280, Math.round(textPx * 1.15 + 34)));
      const h = Math.max(Math.round(dims.h * 1.45), Math.round(w * 0.65));
      const c = Math.round(Math.min(w, h) * 0.27);
      const pts: PolyVertex[] = [
        { x: c, y: h },
        { x: w - c, y: h },
        { x: w, y: h - c },
        { x: w, y: c },
        { x: w - c, y: 0 },
        { x: c, y: 0 },
        { x: 0, y: c },
        { x: 0, y: h - c },
      ];
      const kx = Math.max(0.6, 1 - 8 / Math.max(24, w));
      const ky = Math.max(0.6, 1 - 8 / Math.max(24, h));
      return {
        outer: makePolygon(pts, strokeWidth, noStroke, fillColor, fillOpacity),
        ...(border === "double"
          ? { inner: makePolygon(scaleVertices(pts, w / 2, h / 2, kx, ky), 1, false, null, 0) }
          : {}),
        textBox: {
          tx: Math.round(c * 0.7),
          ty: Math.round(c * 0.45),
          tw: Math.max(16, w - Math.round(c * 1.4)),
          th: Math.max(12, h - Math.round(c * 0.9)),
        },
      };
    }

    case "pill": {
      const h = hasTwoLines ? dims.h : Math.round(dims.h * 0.85);
      const r = h / 2;
      const w = Math.max(dims.w, Math.min(340, Math.round(textPx + h + 16)));
      return {
        outer: makePolygon(pillPoints(w, h, 0), strokeWidth, noStroke, fillColor, fillOpacity),
        ...(border === "double"
          ? { inner: makePolygon(pillPoints(w, h, 4), 1, false, null, 0) }
          : {}),
        textBox: {
          tx: Math.max(8, Math.round(r * 0.65)),
          ty: padYBase,
          tw: Math.max(16, w - Math.max(16, Math.round(r * 1.3))),
          th: Math.max(12, h - padYBase * 2),
        },
      };
    }

    case "rectangle":
    default: {
      const w = Math.max(dims.w, Math.min(340, Math.round(textPx + 28)));
      const h = hasTwoLines ? dims.h : Math.round(dims.h * 0.8);
      const inset = 4;
      const padY = hasTwoLines ? padYBase : 4;
      return {
        outer: makeRect(0, 0, w, h, strokeWidth, noStroke, fillColor, fillOpacity),
        ...(border === "double"
          ? { inner: makeRect(inset, inset, Math.max(8, w - inset * 2), Math.max(8, h - inset * 2), 1, false, null, 0) }
          : {}),
        textBox: { tx: 6, ty: padY, tw: Math.max(12, w - 12), th: Math.max(12, h - padY * 2) },
      };
    }
  }
}

/**
 * Build a composite-stamp `CustomTool` (`baseTool: "group"`) with configurable
 * shape (`rectangle`, `square`, `circle`, `oval`, `triangle`, `diamond`, `hexagon`,
 * `octagon`, `pill`), border (`single` / `double` / `none`), custom fill color &
 * opacity, bold caption, and optional dynamic body line (retaining `{date}`,
 * `{user}`, `{sheet}`, `{count}`, `{alpha}`, etc. so `groupStampMarkups` expands
 * them cleanly on every placement).
 */
export function buildTextStampTool(spec: TextStampSpec): CustomTool {
  const caption = spec.caption.trim();
  const body = spec.body.trim();
  const name = spec.name.trim() || caption || body || "Custom Stamp";
  const dims = SIZE_DIMS[spec.size];
  const shape = spec.shape ?? "rectangle";

  const expandedLongest = Math.max(
    caption.length,
    (previewStampLabel(body) ?? body).length * 0.72,
  );
  const subject = caption || name;

  const resolvedFillColor =
    spec.fillColor !== undefined ? spec.fillColor : spec.tintedFill ? spec.color : null;
  const resolvedFillOpacity = resolvedFillColor
    ? Math.max(0, Math.min(1, spec.fillOpacity ?? (spec.fillColor !== undefined ? 1 : 0.08)))
    : 0;

  const geom = buildShapeGeometry({
    shape,
    subject,
    strokeColor: spec.color,
    border: spec.border,
    fillColor: resolvedFillColor,
    fillOpacity: resolvedFillOpacity,
    dims,
    hasTwoLines: Boolean(caption && body),
    expandedLongest,
  });

  const markups: Markup[] = [geom.outer];
  if (geom.inner) markups.push(geom.inner);

  const makeText = (
    content: string,
    y: number,
    height: number,
    fontSize: number,
    bold: boolean,
  ): TextMarkup => ({
    ...baseFields(subject, spec.color),
    type: "text",
    strokeWidth: 0,
    noStroke: true,
    fillColor: null,
    fillOpacity: 0,
    x: geom.textBox.tx,
    y,
    width: Math.max(12, geom.textBox.tw),
    height,
    content,
    fontFamily: "Helvetica",
    fontSize,
    textColor: spec.color,
    bold,
    italic: false,
    underline: false,
    align: "center",
    vAlign: "middle",
    autoSize: false,
    lineHeight: 1.15,
  });

  if (caption && body) {
    const capH = Math.round(geom.textBox.th * 0.56);
    const bodyH = Math.max(8, geom.textBox.th - capH);
    // Canonical Y-up: caption sits on the upper half, body on the lower half.
    markups.push(makeText(caption, geom.textBox.ty + bodyH, capH, dims.capPt, true));
    markups.push(makeText(body, geom.textBox.ty, bodyH, dims.bodyPt, false));
  } else {
    const text = caption || body || "STAMP";
    markups.push(makeText(text, geom.textBox.ty, geom.textBox.th, dims.capPt, true));
  }

  return {
    id: newId(),
    name,
    baseTool: "group",
    style: { strokeColor: spec.color },
    markups,
  };
}

/**
 * Resolve dynamic `{tokens}` inside a preview copy of a composite stamp so
 * `GroupSwatch` displays concrete preview text without mutating the template.
 */
export function resolveStampPreviewTool(tool: CustomTool): CustomTool {
  if (!tool.markups?.length) return tool;
  return {
    ...tool,
    markups: tool.markups.map((raw) => {
      const m = raw as Markup & { content?: string };
      if ((m.type === "text" || m.type === "callout") && typeof m.content === "string") {
        return { ...m, content: previewStampLabel(m.content) ?? m.content };
      }
      return m;
    }),
  };
}

/**
 * Build a composite stamp `CustomTool` wrapping a rasterized PNG/JPEG artwork
 * (imported logo, seal, or rendered PDF page).
 */
export function buildImageStampTool(args: {
  name: string;
  src: string;
  naturalWidth: number;
  naturalHeight: number;
  placedWidthPt: number;
}): CustomTool {
  const nw = Math.max(1, args.naturalWidth);
  const nh = Math.max(1, args.naturalHeight);
  const width = Math.max(24, Math.min(400, Math.round(args.placedWidthPt)));
  const height = Math.max(16, Math.round((width * nh) / nw));
  const name = args.name.trim() || "Image Stamp";

  const img: ImageMarkup = {
    ...baseFields(name, "#1a1a1a"),
    type: "image",
    src: args.src,
    x: 0,
    y: 0,
    width,
    height,
  };

  return {
    id: newId(),
    name,
    baseTool: "group",
    style: {},
    markups: [img],
  };
}
