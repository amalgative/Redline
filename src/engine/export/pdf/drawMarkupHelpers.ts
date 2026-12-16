import { hexToRgb, bakeTextBlock, type TextFonts } from "./fonts";
import { validCutouts } from "../../measure/cutouts";
import { hatchCell, hatchCellStream, type HatchId } from "../../scene/hatch";
import { customHatchOf, customHatchSegments } from "../../palettes/hatchSets";
import { type StyledLine } from "../../palettes/lineStylePath";
import { areaCentroid, centroidMarkArms } from "../../measure/centroid";
import {
  BlendMode,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFOperator,
  PDFOperatorNames,
  PDFRef,
  StandardFonts,
  popGraphicsState,
  pushGraphicsState,
  radians,
  rgb,
  setGraphicsState,
  type PDFFont,
  type PDFPage,
  type RGB,
} from "pdf-lib";
import {
  calloutDrawsBorder,
  calloutDrawsLeaders,
  calloutFrameBox,
  calloutFramePoints,
  calloutLeaderChain,
  FLAG_NOTCH,
  flagLabelInside,
  flagLabelSize,
  lengthDimLabelAnchor,
  lengthDimPoints,
  measureLabelAnchor,
  rotatePoint,
  type Markup,
  type Point,
} from "../../scene/markup";
import { dimDotRadius, dimSlashHalfLength, dimTickHalfLength, dimWitnessOvershoot } from "../../scene/arrowHead";
import { DEFAULT_LABEL_SIZE, labelChipWidth, labelLines, layoutMeasureLabel, resolveLabelBg, type MeasureLabelStyle } from "../../render/measureLabel";
import { type MeasureLabelText } from "../../measure/labelText";
import { contrastText } from "../../render/smartInvert";
import { getSymbol, labelPart } from "../../symbols/symbols";
import { type Legend } from "../../measure/legend";
import { winAnsiSafe } from "../winAnsi";
import { layoutLegendInBox } from "../../measure/legendMarkup";

/** Shared per-markup drawing state passed from {@link drawMarkup} to extracted shape helpers. */
export interface PdfDrawContext {
  page: PDFPage;
  m: Markup;
  fonts: TextFonts;
  stroke: RGB;
  fill: RGB | undefined;
  sw: number;
  so: number;
  fo: number | undefined;
  blend: { blendMode?: BlendMode };
  lineDash: { dashArray?: number[]; blendMode?: BlendMode };
  borderProps: {
    borderColor?: RGB;
    borderWidth?: number;
    borderOpacity?: number;
    borderDashArray?: number[];
    blendMode?: BlendMode;
  };
  P: (p: Point) => Point;
  rot: number;
  spin: { rotate?: ReturnType<typeof radians> };
  isCloud: boolean;
  boxCorners: (x: number, y: number, w: number, h: number) => Point[];
  strokeCloud: (pts: Point[], closed: boolean) => void;
  hatchOver: (outline: Point[], holes?: Point[][]) => void;
  hasCustomLine: (rawPts: readonly Point[], closed: boolean) => boolean;
  bakeCustomPath: (rawPts: readonly Point[], closed: boolean) => boolean;
  labelChipW: (value: string | undefined) => number;
  bakeLabel: (anchor: Point, value: string, extra?: Partial<MeasureLabelStyle>) => void;
  labels?: MeasureLabelText;
  resolveMarkup?: (id: string) => Markup | undefined;
}

/**
 * Tiling patterns already written into a document, keyed by
 * `pattern:cell:colour`.
 *
 * ⚠⚠ **Per DOCUMENT, and that is not tidiness.** A `WeakMap` on the document
 * lets entries go when the document does.
 */
const hatchPatterns = new WeakMap<PDFDocument, Map<string, { name: string; ref: PDFRef }>>();
const hatchStates = new WeakMap<PDFDocument, Map<string, { name: string; ref: PDFRef }>>();

function ensureAlphaState(page: PDFPage, alpha: number): string {
  const a = Math.max(0, Math.min(1, alpha));
  const key = a.toFixed(4);
  const doc = page.doc;
  const ctx = doc.context;
  const store = hatchStates.get(doc) ?? new Map<string, { name: string; ref: PDFRef }>();
  hatchStates.set(doc, store);
  let entry = store.get(key);
  if (!entry) {
    const name = `AmdrGS${store.size}`;
    const ref = ctx.register(ctx.obj({ Type: "ExtGState", CA: a, ca: a }));
    entry = { name, ref };
    store.set(key, entry);
  }
  const res = page.node.Resources();
  if (res) {
    const existing = res.lookup(PDFName.of("ExtGState"));
    if (existing instanceof PDFDict) existing.set(PDFName.of(entry.name), entry.ref);
    else res.set(PDFName.of("ExtGState"), ctx.obj({ [entry.name]: entry.ref }));
  }
  return entry.name;
}

/** Helvetica per document, for a custom style's repeated text and legends. */
const STYLE_FONT = new WeakMap<PDFDocument, PDFFont>();
const BOLD_FONT = new WeakMap<PDFDocument, PDFFont>();

/** Helvetica (or Helvetica-Bold), embedded once per document. */
export function helveticaOf(doc: PDFDocument, bold: boolean): PDFFont {
  const cache = bold ? BOLD_FONT : STYLE_FONT;
  let f = cache.get(doc);
  if (!f) {
    f = doc.embedStandardFont(bold ? StandardFonts.HelveticaBold : StandardFonts.Helvetica);
    cache.set(doc, f);
  }
  return f;
}

/**
 * Bake a custom line style's strokes and marks (§725) through pdf-lib's own drawing calls, so
 * opacity, dash and blend behave exactly as they do for an ordinary outline.
 */
export function bakeStyledLine(page: PDFPage, g: StyledLine, m: Markup): void {
  const color = hexToRgb(m.strokeColor);
  const blend = m.blend === "multiply" ? { blendMode: BlendMode.Multiply } : {};
  const n = (v: number) => v.toFixed(3);
  for (const s of g.strokes) {
    if (s.points.length < 2) continue;
    const d = s.points.map((p, i) => `${i ? "L" : "M"} ${n(p.x)} ${n(-p.y)}`).join(" ") + (s.closed ? " Z" : "");
    page.drawSvgPath(d, {
      x: 0,
      y: 0,
      borderColor: color,
      borderWidth: s.width,
      borderOpacity: m.strokeOpacity,
      ...(s.dash.length ? { borderDashArray: s.dash } : {}),
      ...blend,
    });
  }
  for (const mk of g.marks) {
    if (mk.kind === "vector") {
      if (mk.points.length < 2) continue;
      const d = mk.points.map((p, i) => `${i ? "L" : "M"} ${n(p.x)} ${n(-p.y)}`).join(" ") + (mk.closed ? " Z" : "");
      page.drawSvgPath(d, {
        x: 0,
        y: 0,
        borderColor: color,
        borderWidth: m.strokeWidth,
        borderOpacity: m.strokeOpacity,
        ...blend,
      });
      continue;
    }
    const font = helveticaOf(page.doc, false);
    const text = winAnsiSafe(mk.text);
    if (!text) continue;
    const w = font.widthOfTextAtSize(text, mk.size);
    const c = Math.cos(mk.angle);
    const sn = Math.sin(mk.angle);
    const h = mk.size * 0.35;
    page.drawText(text, {
      x: mk.x - c * (w / 2) + sn * h,
      y: mk.y - sn * (w / 2) - c * h,
      size: mk.size,
      font,
      color,
      opacity: m.strokeOpacity,
      rotate: radians(mk.angle),
      ...blend,
    });
  }
}

/**
 * Overlay a custom or built-in tiling hatch pattern clipped by `outline` (and any `holes`).
 * Exported helper for {@link drawMarkup}.
 */
export function drawHatchOver(
  page: PDFPage,
  m: Markup,
  stroke: RGB,
  outline: Point[],
  opts?: { holes?: Point[][]; rot?: number; ctr?: Point | null; origin?: Point },
): void {
  const holes = opts?.holes ?? [];
  const rings = holes.length > 0 ? [outline, ...holes] : [outline];
  const alpha = m.strokeOpacity < 1 ? m.strokeOpacity : null;
  const appendRingOps = (ops: PDFOperator[], pts: Point[], fmt: (v: number) => string) => {
    if (pts.length < 3) return;
    ops.push(PDFOperator.of(PDFOperatorNames.MoveTo, [fmt(pts[0].x), fmt(pts[0].y)]));
    for (const q of pts.slice(1)) ops.push(PDFOperator.of(PDFOperatorNames.LineTo, [fmt(q.x), fmt(q.y)]));
    ops.push(PDFOperator.of(PDFOperatorNames.ClosePath));
  };
  const custom = customHatchOf(m);
  if (custom) {
    if (outline.length < 3) return;
    const rot = opts?.rot ?? 0;
    const ctr = opts?.ctr ?? null;
    const boxPts = rot && ctr ? outline.map((q) => rotatePoint(q, ctr, -rot)) : outline;
    const xs = boxPts.map((q) => q.x);
    const ys = boxPts.map((q) => q.y);
    const rawSegs = customHatchSegments(
      custom,
      { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) },
      m.hatchScale ?? 1,
    );
    if (!rawSegs || rawSegs.length === 0) return;
    const segs: [number, number, number, number][] = rot && ctr
      ? rawSegs.map(([x1, y1, x2, y2]) => {
          const p1 = rotatePoint({ x: x1, y: y1 }, ctr, rot);
          const p2 = rotatePoint({ x: x2, y: y2 }, ctr, rot);
          return [p1.x, p1.y, p2.x, p2.y];
        })
      : rawSegs;
    const n = (v: number) => v.toFixed(3);
    const ops: PDFOperator[] = [pushGraphicsState()];
    if (alpha !== null) ops.push(setGraphicsState(ensureAlphaState(page, alpha)));
    for (const r of rings) appendRingOps(ops, r, n);
    ops.push(
      PDFOperator.of(holes.length > 0 ? PDFOperatorNames.ClipEvenOdd : PDFOperatorNames.ClipNonZero),
      PDFOperator.of(PDFOperatorNames.EndPath),
    );
    ops.push(PDFOperator.of(PDFOperatorNames.StrokingColorRgb, [n(stroke.red), n(stroke.green), n(stroke.blue)]));
    ops.push(PDFOperator.of(PDFOperatorNames.SetLineWidth, ["0.6"]), PDFOperator.of(PDFOperatorNames.SetLineCapStyle, ["1"]));
    for (const [x1, y1, x2, y2] of segs) {
      ops.push(PDFOperator.of(PDFOperatorNames.MoveTo, [n(x1), n(y1)]), PDFOperator.of(PDFOperatorNames.LineTo, [n(x2), n(y2)]));
    }
    ops.push(PDFOperator.of(PDFOperatorNames.StrokePath), popGraphicsState());
    page.pushOperators(...ops);
    return;
  }
  if (!m.hatch || !m.fillColor || outline.length < 3) return;
  const cell = hatchCell(m.hatchScale);
  const ox = opts?.origin ? ((opts.origin.x % cell) + cell) % cell : 0;
  const oy = opts?.origin ? ((opts.origin.y % cell) + cell) % cell : 0;
  const rgbVal: [number, number, number] = [stroke.red, stroke.green, stroke.blue];
  const key = `${m.hatch}:${cell}:${ox.toFixed(3)},${oy.toFixed(3)}:${rgbVal.map((c) => c.toFixed(3)).join(",")}`;
  const doc = page.doc;
  const ctx = doc.context;
  const store = hatchPatterns.get(doc) ?? new Map<string, { name: string; ref: PDFRef }>();
  hatchPatterns.set(doc, store);
  let entry = store.get(key);
  if (!entry) {
    const name = `AmdrHatch${store.size}`;
    const ref = ctx.register(
      ctx.flateStream(hatchCellStream(m.hatch as HatchId, cell, rgbVal), {
        Type: "Pattern",
        PatternType: 1,
        PaintType: 1,
        TilingType: 1,
        BBox: [0, 0, cell, cell],
        XStep: cell,
        YStep: cell,
        ...(ox !== 0 || oy !== 0 ? { Matrix: [1, 0, 0, 1, ox, oy] } : {}),
        Resources: ctx.obj({}),
      }),
    );
    entry = { name, ref };
    store.set(key, entry);
  }
  const { name, ref } = entry;
  const res = page.node.Resources();
  if (res) {
    const existing = res.lookup(PDFName.of("Pattern"));
    if (existing instanceof PDFDict) existing.set(PDFName.of(name), ref);
    else res.set(PDFName.of("Pattern"), ctx.obj({ [name]: ref }));
  }
  const path: PDFOperator[] = [];
  for (const r of rings) appendRingOps(path, r, String);
  const ops: PDFOperator[] = [pushGraphicsState()];
  if (alpha !== null) ops.push(setGraphicsState(ensureAlphaState(page, alpha)));
  ops.push(
    ...path,
    PDFOperator.of(PDFOperatorNames.NonStrokingColorspace, ["/Pattern"]),
    PDFOperator.of(PDFOperatorNames.NonStrokingColorN, [`/${name}`]),
    PDFOperator.of(holes.length > 0 ? PDFOperatorNames.FillEvenOdd : PDFOperatorNames.FillNonZero),
    popGraphicsState(),
  );
  page.pushOperators(...ops);
}

/** Measure label chip width in bold Helvetica points (0 when no value is baked). */
export function chipWidthFor(m: Markup, fonts: TextFonts, value: string | undefined): number {
  if (!value) return 0;
  return labelChipWidth(
    labelLines(value, m.labelComment, m.labelCommentPos),
    m.labelSize ?? DEFAULT_LABEL_SIZE,
    (t, s) => fonts.bold.widthOfTextAtSize(winAnsiSafe(t), s),
  );
}

/** Bake one measurement label chip at an unrotated canonical anchor. */
export function bakeMeasureLabelChip(
  page: PDFPage,
  m: Markup,
  fonts: TextFonts,
  P: (p: Point) => Point,
  rot: number,
  anchor: Point,
  value: string,
  extra?: Partial<MeasureLabelStyle>,
): void {
  const measureLabelWidth = (t: string, s: number): number =>
    fonts.bold.widthOfTextAtSize(winAnsiSafe(t), s);
  const style: MeasureLabelStyle = {
    bg: resolveLabelBg(m.labelBg),
    size: m.labelSize,
    textColor: m.labelColor,
    bgOpacity: m.labelBgOpacity,
    comment: m.labelComment,
    commentPos: m.labelCommentPos,
    ...extra,
  };
  const box = layoutMeasureLabel(anchor, value, style, measureLabelWidth, false);
  const c = P({ x: box.cx, y: box.cy });
  const angle = box.angle + rot;
  const turn = angle ? { rotate: radians(angle) } : {};
  if (style.bg) {
    const bl = rotatePoint({ x: c.x - box.w / 2, y: c.y - box.h / 2 }, c, angle);
    page.drawRectangle({
      x: bl.x,
      y: bl.y,
      width: box.w,
      height: box.h,
      ...turn,
      color: hexToRgb(style.bg),
      opacity: style.bgOpacity ?? 1,
    });
  }
  const textColor = hexToRgb(style.textColor ?? (style.bg ? contrastText(style.bg) : "#111111"));
  box.lines.forEach((line, i) => {
    const safe = winAnsiSafe(line);
    if (!safe) return;
    const t = rotatePoint(
      {
        x: c.x - measureLabelWidth(line, box.size) / 2,
        y: c.y + box.rowOffsets[i] - box.size * 0.35,
      },
      c,
      angle,
    );
    page.drawText(safe, { x: t.x, y: t.y, ...turn, size: box.size, font: fonts.bold, color: textColor });
  });
}

/** Bake a placed quantity legend box (§141). */
export function drawLegendMarkup(c: PdfDrawContext): void {
  const m = c.m as Extract<Markup, { type: "legend" }>;
  const legend = (m as { resolvedLegend?: Legend }).resolvedLegend ?? { rows: [], hiddenRows: 0 };
  const doc = c.page.doc;
  const regular = helveticaOf(doc, false);
  const bold = helveticaOf(doc, true);
  const ops = layoutLegendInBox(
    legend,
    m.title ?? "",
    { x: m.x, y: m.y, width: m.width, height: m.height },
    (t, size) => regular.widthOfTextAtSize(winAnsiSafe(t), size),
  );
  for (const op of ops) {
    if (op.kind === "frame") {
      c.page.drawRectangle({
        x: op.x,
        y: op.y,
        width: op.width,
        height: op.height,
        color: rgb(1, 1, 1),
        opacity: 0.92,
        borderColor: c.stroke,
        borderWidth: c.sw,
        borderOpacity: c.so,
      });
    } else if (op.kind === "swatch") {
      c.page.drawRectangle({ x: op.x, y: op.y, width: op.size, height: op.size, color: hexToRgb(op.color) });
    } else {
      const text = winAnsiSafe(op.text);
      if (text) {
        c.page.drawText(text, {
          x: op.x,
          y: op.y,
          size: op.size,
          font: op.bold ? bold : regular,
          color: op.muted ? rgb(0.45, 0.45, 0.45) : rgb(0.1, 0.1, 0.1),
        });
      }
    }
  }
}

/** Bake a redaction mark (opaque fill, fixed warning border, centred overlay caption). */
export function drawRedactionMarkup(c: PdfDrawContext): void {
  const m = c.m as Extract<Markup, { type: "redaction" }>;
  const rbl = c.P({ x: m.x, y: m.y });
  c.page.drawRectangle({
    x: rbl.x,
    y: rbl.y,
    width: m.width,
    height: m.height,
    ...c.spin,
    color: c.fill ?? hexToRgb("#000000"),
    opacity: 1,
    borderColor: c.stroke,
    borderWidth: Math.max(2, c.sw),
    borderOpacity: 1,
    borderDashArray: [6, 4],
  });
  if (m.overlayText) {
    const safe = winAnsiSafe(m.overlayText);
    const size = Math.max(7, Math.min(m.height * 0.5, 14));
    if (safe) {
      const w = c.fonts.bold.widthOfTextAtSize(safe, size);
      const rt = c.P({ x: m.x + (m.width - w) / 2, y: m.y + m.height / 2 - size * 0.35 });
      c.page.drawText(safe, {
        x: rt.x,
        y: rt.y,
        ...c.spin,
        size,
        font: c.fonts.bold,
        color: hexToRgb("#ffffff"),
      });
    }
  }
}

/** Bake a sticky-note icon or notched flag tab. */
export function drawNoteOrFlagMarkup(c: PdfDrawContext): void {
  if (c.m.type === "note") {
    const m = c.m;
    const fold = Math.min(m.width, m.height) * 0.3;
    const d =
      `M 0 0 L ${m.width - fold} 0 L ${m.width} ${fold} L ${m.width} ${m.height} L 0 ${m.height} Z ` +
      `M ${m.width - fold} 0 L ${m.width - fold} ${fold} L ${m.width} ${fold}`;
    const nbl = c.P({ x: m.x, y: m.y + m.height });
    c.page.drawSvgPath(d, {
      x: nbl.x,
      y: nbl.y,
      ...c.spin,
      color: c.fill ?? hexToRgb("#ffd54a"),
      opacity: m.fillOpacity,
      borderColor: m.noStroke ? undefined : c.stroke,
      borderWidth: m.noStroke ? undefined : c.sw,
      borderOpacity: m.noStroke ? undefined : c.so,
      ...(m.noStroke || !c.lineDash.dashArray ? {} : { borderDashArray: c.lineDash.dashArray }),
      ...c.blend,
    });
    return;
  }
  const m = c.m as Extract<Markup, { type: "flag" }>;
  const notch = m.width * FLAG_NOTCH;
  const d =
    `M 0 0 L ${m.width} 0 L ${m.width - notch} ${m.height / 2} ` +
    `L ${m.width} ${m.height} L 0 ${m.height} Z`;
  const fbl = c.P({ x: m.x, y: m.y + m.height });
  c.page.drawSvgPath(d, {
    x: fbl.x,
    y: fbl.y,
    ...c.spin,
    color: c.fill ?? c.stroke,
    opacity: m.fillColor ? c.fo : c.so,
    borderColor: m.noStroke ? undefined : c.stroke,
    borderWidth: m.noStroke ? undefined : c.sw,
    borderOpacity: m.noStroke ? undefined : c.so,
    ...(m.noStroke || !c.lineDash.dashArray ? {} : { borderDashArray: c.lineDash.dashArray }),
    ...c.blend,
  });
  if (m.label) {
    const safe = winAnsiSafe(m.label);
    const size = flagLabelSize(m.height);
    if (safe) {
      const inside = flagLabelInside(m);
      const tabColor = m.fillColor ?? m.strokeColor;
      const w = c.fonts.bold.widthOfTextAtSize(safe, size);
      const bodyMid = m.x + (m.width - m.width * FLAG_NOTCH) / 2;
      const ft = c.P({
        x: inside ? bodyMid - w / 2 : m.x + m.width + 3,
        y: m.y + m.height / 2 - size * 0.35,
      });
      c.page.drawText(safe, {
        x: ft.x,
        y: ft.y,
        ...c.spin,
        size,
        font: c.fonts.bold,
        color: inside ? hexToRgb(contrastText(tabColor)) : c.stroke,
        opacity: c.so,
      });
    }
  }
}

/** Bake a vector/text engineering symbol stamp. */
export function drawSymbolMarkup(c: PdfDrawContext): void {
  const m = c.m as Extract<Markup, { type: "symbol" }>;
  const def = getSymbol(m.symbolId);
  if (!def) return;
  const w = m.width;
  const h = m.height;
  const rad = Math.min(w, h);
  const cx = (nx: number) => m.x + nx * w;
  const cy = (ny: number) => m.y + (1 - ny) * h;
  const fCol = c.fill ?? c.stroke;
  for (const op of def.ops) {
    if (op.k === "line") {
      c.page.drawLine({
        start: c.P({ x: cx(op.x1), y: cy(op.y1) }),
        end: c.P({ x: cx(op.x2), y: cy(op.y2) }),
        thickness: c.sw,
        color: c.stroke,
        opacity: c.so,
      });
    } else if (op.k === "poly") {
      const d = op.pts.map(([px, py], i) => `${i ? "L" : "M"} ${px * w} ${py * h}`).join(" ") + (op.close ? " Z" : "");
      const anchor = c.P({ x: m.x, y: m.y + h });
      c.page.drawSvgPath(d, {
        x: anchor.x,
        y: anchor.y,
        ...c.spin,
        color: op.fill ? fCol : undefined,
        opacity: op.fill ? c.fo : undefined,
        borderColor: op.noStroke ? undefined : c.stroke,
        borderWidth: op.noStroke ? undefined : c.sw,
        borderOpacity: op.noStroke ? undefined : c.so,
      });
    } else if (op.k === "circle") {
      const pt = c.P({ x: cx(op.cx), y: cy(op.cy) });
      c.page.drawCircle({
        x: pt.x,
        y: pt.y,
        size: op.r * rad,
        color: op.fill ? fCol : undefined,
        opacity: op.fill ? c.fo : undefined,
        borderColor: op.noStroke ? undefined : c.stroke,
        borderWidth: op.noStroke ? undefined : c.sw,
        borderOpacity: op.noStroke ? undefined : c.so,
      });
    } else if (op.k === "ellipse") {
      const pt = c.P({ x: cx(op.cx), y: cy(op.cy) });
      c.page.drawEllipse({
        x: pt.x,
        y: pt.y,
        xScale: op.rx * w,
        yScale: op.ry * h,
        ...c.spin,
        color: op.fill ? fCol : undefined,
        opacity: op.fill ? c.fo : undefined,
        borderColor: op.noStroke ? undefined : c.stroke,
        borderWidth: op.noStroke ? undefined : c.sw,
        borderOpacity: op.noStroke ? undefined : c.so,
      });
    } else {
      const raw = op.k === "label" ? (m.label ?? "") : op.s;
      const s = op.k === "label" && op.part !== undefined ? labelPart(raw, op.part) : raw;
      if (!s) continue;
      const f = op.bold ? c.fonts.bold : c.fonts.regular;
      const size = op.size * h;
      if (op.k === "label" && op.stack) {
        const lines = s.split(/\s*\/\s*|\n/).filter((l) => l.length);
        const lh = size * 1.15;
        const y0 = cy(op.y) + (lh * (lines.length - 1)) / 2;
        lines.forEach((ln, i) => {
          const safeLn = winAnsiSafe(ln);
          if (!safeLn) return;
          const tw = f.widthOfTextAtSize(safeLn, size);
          const t = c.P({ x: cx(op.x) - tw / 2, y: y0 - i * lh - size * 0.35 });
          c.page.drawText(safeLn, { x: t.x, y: t.y, ...c.spin, size, font: f, color: c.stroke, opacity: c.so });
        });
      } else {
        const safe = winAnsiSafe(s);
        if (!safe) continue;
        const tw = f.widthOfTextAtSize(safe, size);
        const t = c.P({ x: cx(op.x) - tw / 2, y: cy(op.y) - size * 0.35 });
        c.page.drawText(safe, { x: t.x, y: t.y, ...c.spin, size, font: f, color: c.stroke, opacity: c.so });
      }
    }
  }
}

/** Bake an area measurement (even-odd cutouts, hatch, boundary, centroid, label). */
export function drawAreaMarkup(c: PdfDrawContext): void {
  const m = c.m as Extract<Markup, { type: "area" }>;
  const apts = m.points.map(c.P);
  if (apts.length >= 3) {
    const ring = (pts: Point[]): number =>
      pts.reduce((a, q, i) => {
        const r = pts[(i + 1) % pts.length];
        return a + (q.x * r.y - r.x * q.y);
      }, 0);
    const outerSign = Math.sign(ring(apts)) || 1;
    const holes = (m.cutouts?.length ? validCutouts(m.points, m.cutouts) : []).map((h) => {
      const hp = h.map(c.P);
      return Math.sign(ring(hp)) === outerSign ? [...hp].reverse() : hp;
    });
    const [a0] = apts;
    const sub = (pts: Point[]): string =>
      `M ${pts[0].x - a0.x} ${-(pts[0].y - a0.y)} ` +
      pts.slice(1).map((q) => `L ${q.x - a0.x} ${-(q.y - a0.y)}`).join(" ") +
      " Z";
    c.page.drawSvgPath([apts, ...holes].map(sub).join(" "), {
      x: a0.x,
      y: a0.y,
      color: m.fillColor ? c.fill : c.stroke,
      opacity: m.fillColor ? m.fillOpacity : 0.15,
      borderWidth: 0,
    });
    c.hatchOver(apts, holes);
  }
  if (!m.noStroke) {
    let customDrawn = false;
    if (c.bakeCustomPath(m.points, true)) {
      customDrawn = true;
      for (const raw of m.cutouts?.length ? validCutouts(m.points, m.cutouts) : []) {
        c.bakeCustomPath(raw, true);
      }
    }
    if (!customDrawn) {
      for (let i = 0; i < apts.length; i++) {
        c.page.drawLine({
          start: apts[i],
          end: apts[(i + 1) % apts.length],
          thickness: c.sw,
          color: c.stroke,
          opacity: c.so,
          ...c.lineDash,
        });
      }
      for (const raw of m.cutouts?.length ? validCutouts(m.points, m.cutouts) : []) {
        const ring = raw.map(c.P);
        for (let i = 0; i < ring.length; i++) {
          c.page.drawLine({
            start: ring[i],
            end: ring[(i + 1) % ring.length],
            thickness: c.sw,
            color: c.stroke,
            opacity: c.so,
            ...c.lineDash,
          });
        }
      }
    }
  }
  if (c.labels?.value && !m.measureAs && m.points.length >= 3) {
    c.bakeLabel(measureLabelAnchor(m)!, c.labels.value);
  }
  if (m.showCentroid) {
    const cent = areaCentroid(m.points, m.cutouts ?? []);
    if (cent) {
      for (const [a, b] of centroidMarkArms(cent)) {
        c.page.drawLine({ start: c.P(a), end: c.P(b), thickness: c.sw, color: c.stroke, opacity: c.so });
      }
    }
  }
}

/** Bake a linear dimension (`lengthdim`) with witness overshoot, gap, and terminators. */
export function drawLengthDimMarkup(c: PdfDrawContext, head: number): void {
  const m = c.m as Extract<Markup, { type: "lengthdim" }>;
  const g = lengthDimPoints(m);
  const a = c.P(g.a);
  const b = c.P(g.b);
  const ap = c.P(g.ap);
  const bp = c.P(g.bp);
  const over = dimWitnessOvershoot(c.sw);
  const past = (from: Point, to: Point): Point => {
    const d = Math.hypot(to.x - from.x, to.y - from.y) || 1;
    return { x: to.x + ((to.x - from.x) / d) * over, y: to.y + ((to.y - from.y) / d) * over };
  };
  c.page.drawLine({ start: a, end: past(a, ap), thickness: c.sw, color: c.stroke, opacity: c.so });
  c.page.drawLine({ start: b, end: past(b, bp), thickness: c.sw, color: c.stroke, opacity: c.so });

  const dimGap =
    !!m.labelGap && !!c.labels?.value && (m.labelPos ?? "on") === "on" && !(m.labelDx || m.labelDy);
  const dl = Math.hypot(bp.x - ap.x, bp.y - ap.y) || 1;
  const halfGap = c.labelChipW(c.labels?.value) / 2 + 4;
  const atRaw = (d: number): Point => ({
    x: g.ap.x + ((g.bp.x - g.ap.x) / dl) * d,
    y: g.ap.y + ((g.bp.y - g.ap.y) / dl) * d,
  });
  const dimSeg = (rawFrom: Point, rawTo: Point) => {
    if (!c.bakeCustomPath([rawFrom, rawTo], false)) {
      c.page.drawLine({ start: c.P(rawFrom), end: c.P(rawTo), thickness: c.sw, color: c.stroke, opacity: c.so, ...c.lineDash });
    }
  };
  if (dimGap && (!c.m.customLine || c.hasCustomLine([g.ap, g.bp], false))) {
    if (dl / 2 - halfGap > 0) dimSeg(g.ap, atRaw(dl / 2 - halfGap));
    if (dl / 2 + halfGap < dl) dimSeg(atRaw(dl / 2 + halfGap), g.bp);
  } else {
    dimSeg(g.ap, g.bp);
  }

  const ang = Math.atan2(bp.y - ap.y, bp.x - ap.x);
  const arrow = (tip: { x: number; y: number }, dir: number) => {
    for (const da of [-Math.PI / 7, Math.PI / 7]) {
      c.page.drawLine({
        start: tip,
        end: { x: tip.x + Math.cos(dir + da) * head, y: tip.y + Math.sin(dir + da) * head },
        thickness: c.sw,
        color: c.stroke,
        opacity: c.so,
      });
    }
  };
  const half = dimTickHalfLength(c.sw);
  const perpTick = (p: { x: number; y: number }) => {
    const tx = Math.cos(ang + Math.PI / 2) * half;
    const ty = Math.sin(ang + Math.PI / 2) * half;
    c.page.drawLine({
      start: { x: p.x - tx, y: p.y - ty },
      end: { x: p.x + tx, y: p.y + ty },
      thickness: c.sw,
      color: c.stroke,
      opacity: c.so,
    });
  };
  const slash = (p: { x: number; y: number }) => {
    const sh = dimSlashHalfLength(c.sw);
    const sx = Math.cos(ang + Math.PI / 4) * sh;
    const sy = Math.sin(ang + Math.PI / 4) * sh;
    c.page.drawLine({
      start: { x: p.x - sx, y: p.y - sy },
      end: { x: p.x + sx, y: p.y + sy },
      thickness: c.sw,
      color: c.stroke,
      opacity: c.so,
    });
  };
  const dot = (p: { x: number; y: number }) =>
    c.page.drawCircle({ x: p.x, y: p.y, size: dimDotRadius(c.sw), color: c.stroke, opacity: c.so, borderWidth: 0 });
  const end = m.dimEnd ?? "arrow";
  const term = (p: { x: number; y: number }, dir: number) => {
    if (end === "arrow" || end === "tickarrow") arrow(p, dir);
    if (end === "tick" || end === "tickarrow") perpTick(p);
    if (end === "tickdash") slash(p);
    if (end === "dot") dot(p);
  };
  term(ap, ang);
  term(bp, ang + Math.PI);
  if (c.labels?.value && !m.measureAs) {
    const la = Math.atan2(g.bp.y - g.ap.y, g.bp.x - g.ap.x);
    c.bakeLabel(lengthDimLabelAnchor(m), c.labels.value, {
      pos: m.labelDx || m.labelDy ? "on" : m.labelPos,
      perp: { x: Math.cos(la + Math.PI / 2), y: Math.sin(la + Math.PI / 2) },
      rotate: m.labelRotate ? la : undefined,
    });
  }
}

/** Bake a callout box, its shaped/cloud border, leader chains, and rich text block. */
export function drawCalloutMarkup(c: PdfDrawContext, head: number): void {
  const m = c.m as Extract<Markup, { type: "callout" }>;
  const leaderCol = m.leaderColor ? hexToRgb(m.leaderColor) : c.stroke;
  const leaderCount = calloutDrawsLeaders(m) ? m.leaders.length : 0;
  for (let li = 0; li < leaderCount; li++) {
    const chain = calloutLeaderChain(m, li, c.resolveMarkup);
    if (chain.length < 2) continue;
    for (let i = 0; i + 1 < chain.length; i++) {
      c.page.drawLine({ start: chain[i], end: chain[i + 1], thickness: c.sw, color: leaderCol, opacity: c.so });
    }
    const end = m.leaderEnd ?? "arrow";
    if (end !== "none") {
      const tip = chain[chain.length - 1];
      const prev = chain[chain.length - 2];
      const ang = Math.atan2(tip.y - prev.y, tip.x - prev.x);
      if (end === "dot") {
        c.page.drawCircle({ x: tip.x, y: tip.y, size: head * 0.4, color: leaderCol, opacity: c.so });
      } else if (end === "bar") {
        const px = Math.cos(ang + Math.PI / 2) * head * 0.5;
        const py = Math.sin(ang + Math.PI / 2) * head * 0.5;
        c.page.drawLine({
          start: { x: tip.x - px, y: tip.y - py },
          end: { x: tip.x + px, y: tip.y + py },
          thickness: c.sw,
          color: leaderCol,
          opacity: c.so,
        });
      } else {
        for (const da of [Math.PI - Math.PI / 6, Math.PI + Math.PI / 6]) {
          c.page.drawLine({
            start: tip,
            end: { x: tip.x + Math.cos(ang + da) * head, y: tip.y + Math.sin(ang + da) * head },
            thickness: c.sw,
            color: leaderCol,
            opacity: c.so,
          });
        }
      }
    }
  }
  const fb = calloutFrameBox(m);
  const frame = calloutFramePoints(m);
  const outlined = calloutDrawsBorder(m);
  const frameBorder = outlined ? c.borderProps : { ...c.blend };
  if (frame.length === 4) {
    if (c.fill) {
      c.page.drawRectangle({ x: fb.x, y: fb.y, width: fb.width, height: fb.height, color: c.fill, opacity: c.fo });
    }
    if (outlined) {
      if (c.isCloud) c.strokeCloud(c.boxCorners(fb.x, fb.y, fb.width, fb.height), true);
      else c.page.drawRectangle({ x: fb.x, y: fb.y, width: fb.width, height: fb.height, ...frameBorder });
    }
  } else {
    const top = fb.y + fb.height;
    const anchor = c.P({ x: fb.x, y: top });
    const d = frame.map((p, i) => `${i ? "L" : "M"} ${p.x - fb.x} ${top - p.y}`).join(" ") + " Z";
    c.page.drawSvgPath(d, {
      x: anchor.x,
      y: anchor.y,
      ...c.spin,
      color: c.fill,
      opacity: c.fo,
      ...(c.isCloud ? {} : frameBorder),
    });
    if (c.isCloud && outlined) c.strokeCloud(frame, true);
  }
  bakeTextBlock(c.page, m, c.fonts, c.P, c.spin);
}
