import { bakeTextBlock, hexToRgb, type TextFonts } from "./fonts";
import { customLineOf, DIRECT_LINE_STYLABLE, shortenTip, STYLABLE_CLOSED, styledLine, styledOutline } from "../../palettes/lineStylePath";
import { BlendMode, concatTransformationMatrix, popGraphicsState, pushGraphicsState, radians, type PDFImage, type PDFPage } from "pdf-lib";
import { arcPoints, arrowBranchChain, markupCenter, markupRotation, measureLabelAnchor, polyChain, rotatePoint, type Markup, type Point, COUNT_MARKER_RADIUS } from "../../scene/markup";
import { arrowHeadLength, dimDotRadius, dimTickHalfLength } from "../../scene/arrowHead";
import { cloudPolyline, cloudRadius } from "../../render/cloud";
import { effectiveDash } from "../../render/dash";
import { countGlyphSvgPath, countGlyphWidth } from "../../render/countGlyph";
import { type MeasureLabelStyle } from "../../render/measureLabel";
import { type MeasureLabelText } from "../../measure/labelText";
import {
  bakeMeasureLabelChip,
  bakeStyledLine,
  chipWidthFor,
  drawAreaMarkup,
  drawCalloutMarkup,
  drawHatchOver,
  drawLegendMarkup,
  drawLengthDimMarkup,
  drawNoteOrFlagMarkup,
  drawRedactionMarkup,
  drawSymbolMarkup,
  type PdfDrawContext,
} from "./drawMarkupHelpers";

/** Dash pattern (canonical points) baked into a PDF stroke. */
function dashFor(m: Markup): number[] | undefined {
  return effectiveDash(m);
}

/**
 * Draw one markup onto a pdf-lib page in CANONICAL coordinates (the caller
 * establishes the canonical→user matrix — see {@link drawPageMarkups}).
 *
 * Exported so the annotation appearance builder can reuse it: rule R2 of
 * docs/XFDF_CONFORMANCE.md is explicit that appearance streams must come from
 * the existing draw paths, not a second renderer.
 */
export function drawMarkup(
  page: PDFPage,
  m: Markup,
  fonts: TextFonts,
  images?: Map<string, PDFImage>,
  /** Resolves an ATTACHED callout leader's target, so a baked leader ends where
   *  the canvas draws it rather than at a stored point. */
  resolveMarkup?: (id: string) => Markup | undefined,
  /**
   * The measurement's dimension label, when the caller wants it baked.
   *
   * ⚠⚠ **Undefined is the ANSWER for an ordinary export, not a missing
   * argument.** Saving a round-trip PDF deliberately leaves the number out: the
   * markup rides in the embedded JSON and stays live, so a stale figure in the
   * page would contradict a mark the reader can still recalibrate. A FLATTEN has
   * no such second copy — the mark is gone afterwards and the ink is the only
   * record — which is why the caller decides and this function does not.
   */
  labels?: MeasureLabelText,
  /** World-space origin shift (for /AP appearance Form XObjects so tiling patterns stay page-aligned). */
  hatchOrigin?: Point,
): void {
  if ((m as { customLine?: unknown }).customLine !== undefined && DIRECT_LINE_STYLABLE.has(m.type)) {
    const styled = styledOutline(m);
    if (styled) {
      if (STYLABLE_CLOSED.has(m.type)) drawMarkup(page, { ...m, noStroke: true, customLine: undefined } as Markup, fonts, images, resolveMarkup, labels, hatchOrigin);
      bakeStyledLine(page, styled, m);
      if (m.measureAs && labels?.value) {
        const la = measureLabelAnchor(m);
        if (la) bakeMeasureLabelChip(page, m, fonts, (p) => p, 0, la, labels.value);
      }
      return;
    }
  }
  const stroke = hexToRgb(m.strokeColor);
  const sw = m.strokeWidth;
  const so = m.strokeOpacity;
  const fill = m.fillColor ? hexToRgb(m.fillColor) : undefined;
  const fo = m.fillColor ? m.fillOpacity : undefined;

  const dash = dashFor(m);
  const blend = m.blend === "multiply" ? { blendMode: BlendMode.Multiply } : {};
  const lineDash = dash ? { dashArray: dash, ...blend } : { ...blend };
  const borderProps = m.noStroke
    ? { ...blend }
    : { borderColor: stroke, borderWidth: sw, borderOpacity: so, ...(dash ? { borderDashArray: dash } : {}), ...blend };

  // ── Display rotation ────────────────────────────────────────────────────────
  const rot = markupRotation(m);
  const ctr = rot ? markupCenter(m) : null;
  const P = (p: Point): Point => (ctr ? rotatePoint(p, ctr, rot) : p);
  const spin = rot ? { rotate: radians(rot) } : {};

  /** Stroke a revision-cloud outline through the shared canvas geometry. */
  const strokeCloud = (pts: Point[], closed: boolean): void => {
    const poly = cloudPolyline(pts.map(P), closed, cloudRadius(m.dashScale), closed ? 1 : -1);
    for (let i = 0; i + 1 < poly.length; i++) {
      page.drawLine({ start: poly[i], end: poly[i + 1], thickness: sw, color: stroke, opacity: so });
    }
  };
  const isCloud = m.lineStyle === "cloud";
  const boxCorners = (x: number, y: number, w: number, h: number): Point[] => [
    { x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h },
  ];

  const hatchOver = (outline: Point[], holes?: Point[][]): void =>
    drawHatchOver(page, m, stroke, outline, { holes, rot, ctr, origin: hatchOrigin });
  const customStyle = customLineOf(m as { customLine?: unknown });
  const hasCustomLine = (rawPts: readonly Point[], closed: boolean): boolean =>
    !!customStyle && rawPts.length >= 2 && styledLine(customStyle, rawPts, closed, sw > 0 ? sw : 1) !== null;
  const bakeCustomPath = (rawPts: readonly Point[], closed: boolean): boolean => {
    if (!customStyle || rawPts.length < 2) return false;
    const st = styledLine(customStyle, rawPts.map(P), closed, sw > 0 ? sw : 1);
    if (!st) return false;
    bakeStyledLine(page, st, m);
    return true;
  };
  const labelChipW = (value: string | undefined): number => chipWidthFor(m, fonts, value);
  const bakeLabel = (anchor: Point, value: string, extra?: Partial<MeasureLabelStyle>): void =>
    bakeMeasureLabelChip(page, m, fonts, P, rot, anchor, value, extra);

  const ctx: PdfDrawContext = {
    page, m, fonts, stroke, fill, sw, so, fo, blend, lineDash, borderProps,
    P, rot, spin, isCloud, boxCorners, strokeCloud, hatchOver, hasCustomLine, bakeCustomPath,
    labelChipW, bakeLabel, labels, resolveMarkup,
  };

  switch (m.type) {
    case "rectangle": {
      const bl = P({ x: m.x, y: m.y });
      page.drawRectangle({
        x: bl.x, y: bl.y, width: m.width, height: m.height, ...spin,
        color: fill, opacity: fo, ...(isCloud ? {} : borderProps),
      });
      hatchOver(
        [
          { x: m.x, y: m.y },
          { x: m.x + m.width, y: m.y },
          { x: m.x + m.width, y: m.y + m.height },
          { x: m.x, y: m.y + m.height },
        ].map(P),
      );
      if (isCloud && !m.noStroke) strokeCloud(boxCorners(m.x, m.y, m.width, m.height), true);
      break;
    }
    case "ellipse": {
      page.drawEllipse({
        x: m.cx, y: m.cy, xScale: Math.abs(m.rx), yScale: Math.abs(m.ry),
        ...(m.angle ? { rotate: radians(m.angle) } : {}),
        color: fill, opacity: fo, ...borderProps,
      });
      const N = 48;
      const pts: Point[] = [];
      for (let i = 0; i < N; i++) {
        const t = (i / N) * Math.PI * 2;
        const ex = Math.abs(m.rx) * Math.cos(t);
        const ey = Math.abs(m.ry) * Math.sin(t);
        pts.push({ x: m.cx + ex, y: m.cy + ey });
      }
      hatchOver(pts.map(P));
      break;
    }
    case "highlight": {
      const bl = P({ x: m.x, y: m.y });
      const isWash = (m.textStyle ?? "highlight") === "highlight";
      page.drawRectangle({
        x: bl.x, y: bl.y, width: m.width, height: m.height, ...spin,
        color: fill ?? hexToRgb("#ffff00"), opacity: m.fillOpacity,
        ...(isWash ? { blendMode: BlendMode.Multiply } : {}),
        ...(m.noStroke || isCloud ? {} : borderProps),
      });
      if (isCloud && !m.noStroke) strokeCloud(boxCorners(m.x, m.y, m.width, m.height), true);
      break;
    }
    case "legend": {
      drawLegendMarkup(ctx);
      break;
    }
    case "image": {
      const img = images?.get(m.src);
      const bl = P({ x: m.x, y: m.y });
      if (img) page.drawImage(img, { x: bl.x, y: bl.y, width: m.width, height: m.height, opacity: m.strokeOpacity, ...spin });
      break;
    }
    case "redaction": {
      drawRedactionMarkup(ctx);
      break;
    }
    case "note":
    case "flag": {
      drawNoteOrFlagMarkup(ctx);
      break;
    }
    case "symbol": {
      drawSymbolMarkup(ctx);
      break;
    }
    case "line":
    case "length": {
      const a = { x: m.x1, y: m.y1 };
      const b = { x: m.x2, y: m.y2 };
      const gapOn =
        !!m.labelGap && !!labels?.value && (m.labelPos ?? "on") === "on" && !(m.labelDx || m.labelDy);
      const dl = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      const half = labelChipW(labels?.value) / 2 + 4;
      const g1 = dl / 2 - half;
      const g2 = dl / 2 + half;
      const along = (d: number): Point => ({
        x: a.x + ((b.x - a.x) / dl) * d,
        y: a.y + ((b.y - a.y) / dl) * d,
      });
      const seg = (from: Point, to: Point) => {
        if (!bakeCustomPath([from, to], false)) {
          page.drawLine({ start: P(from), end: P(to), thickness: sw, color: stroke, opacity: so, ...lineDash });
        }
      };
      if (gapOn && (!customStyle || hasCustomLine([a, b], false))) {
        if (g1 > 0) seg(a, along(g1));
        if (g2 < dl) seg(along(g2), b);
      } else {
        seg(a, b);
      }
      if (m.type === "length") {
        const tickAng = Math.atan2(b.y - a.y, b.x - a.x);
        const style = m.tickStyle ?? "tick";
        if (style !== "none") {
          const tickHalf = dimTickHalfLength(sw);
          const tx = Math.cos(tickAng + Math.PI / 2);
          const ty = Math.sin(tickAng + Math.PI / 2);
          for (const p of [a, b]) {
            if (style === "dot") {
              page.drawCircle({
                x: P(p).x, y: P(p).y, size: dimDotRadius(sw),
                color: stroke, opacity: so, borderWidth: 0,
              });
            } else {
              page.drawLine({
                start: P({ x: p.x - tx * tickHalf, y: p.y - ty * tickHalf }),
                end: P({ x: p.x + tx * tickHalf, y: p.y + ty * tickHalf }),
                thickness: sw, color: stroke, opacity: so,
              });
            }
          }
        }
      }
      if (labels?.value && !m.measureAs) {
        const ang = Math.atan2(b.y - a.y, b.x - a.x);
        bakeLabel(measureLabelAnchor(m)!, labels.value, {
          pos: m.labelDx || m.labelDy ? "on" : m.labelPos,
          perp: { x: Math.cos(ang + Math.PI / 2), y: Math.sin(ang + Math.PI / 2) },
          rotate: m.labelRotate ? ang : undefined,
        });
      }
      break;
    }
    case "arrow": {
      const head = arrowHeadLength(sw);
      const style = m.arrowHead ?? "arrow";
      const shortEnd = style === "arrow" || style === "open";
      const drawChain = (raw: { x: number; y: number }[]) => {
        if (raw.length < 2) return;
        const tip = raw[raw.length - 1];
        const prev = raw[raw.length - 2];
        const angRaw = Math.atan2(tip.y - prev.y, tip.x - prev.x);
        const endRaw = shortEnd
          ? { x: tip.x - Math.cos(angRaw) * head * 0.8, y: tip.y - Math.sin(angRaw) * head * 0.8 }
          : tip;
        const customOk = bakeCustomPath(shortenTip(raw, shortEnd ? head * 0.8 : 0), false);
        const chain = raw.map(P);
        const cTip = chain[chain.length - 1];
        const cPrev = chain[chain.length - 2];
        const ang = Math.atan2(cTip.y - cPrev.y, cTip.x - cPrev.x);
        if (!customOk) {
          const end = P(endRaw);
          for (let i = 0; i + 1 < chain.length; i++) {
            const last = i + 2 === chain.length;
            page.drawLine({
              start: chain[i], end: last ? end : chain[i + 1],
              thickness: sw, color: stroke, opacity: so, ...lineDash,
            });
          }
        }
        const lx = cTip.x - Math.cos(ang - Math.PI / 6) * head;
        const ly = cTip.y - Math.sin(ang - Math.PI / 6) * head;
        const rx = cTip.x - Math.cos(ang + Math.PI / 6) * head;
        const ry = cTip.y - Math.sin(ang + Math.PI / 6) * head;
        if (style === "arrow") {
          const d = `M 0 0 L ${lx - cTip.x} ${-(ly - cTip.y)} L ${rx - cTip.x} ${-(ry - cTip.y)} Z`;
          page.drawSvgPath(d, { x: cTip.x, y: cTip.y, color: stroke, opacity: so, borderWidth: 0 });
        } else if (style === "open") {
          page.drawLine({ start: { x: lx, y: ly }, end: cTip, thickness: sw, color: stroke, opacity: so });
          page.drawLine({ start: cTip, end: { x: rx, y: ry }, thickness: sw, color: stroke, opacity: so });
        } else if (style === "dot") {
          page.drawCircle({ x: cTip.x, y: cTip.y, size: head * 0.4, color: stroke, opacity: so, borderWidth: 0 });
        } else if (style === "bar") {
          const px = Math.cos(ang + Math.PI / 2) * head * 0.5;
          const py = Math.sin(ang + Math.PI / 2) * head * 0.5;
          page.drawLine({
            start: { x: cTip.x - px, y: cTip.y - py }, end: { x: cTip.x + px, y: cTip.y + py },
            thickness: sw, color: stroke, opacity: so,
          });
        }
      };
      drawChain([{ x: m.x1, y: m.y1 }, ...(m.waypoints ?? []), { x: m.x2, y: m.y2 }]);
      (m.branches ?? []).forEach((br, bi) => {
        if (br.length) drawChain(arrowBranchChain(m, bi));
      });
      break;
    }
    case "polyline":
    case "pen": {
      if (isCloud) {
        strokeCloud(polyChain(m), false);
        break;
      }
      const pts = polyChain(m).map(P);
      for (let i = 0; i + 1 < pts.length; i++) {
        page.drawLine({ start: pts[i], end: pts[i + 1], thickness: sw, color: stroke, opacity: so, ...lineDash });
      }
      break;
    }
    case "arc": {
      const pts = arcPoints(m).map(P);
      for (let i = 0; i + 1 < pts.length; i++) {
        page.drawLine({ start: pts[i], end: pts[i + 1], thickness: sw, color: stroke, opacity: so, ...lineDash });
      }
      break;
    }
    case "polylength": {
      const closed = !!m.closed && m.points.length > 2;
      const raw = closed ? [...m.points, m.points[0]] : m.points;
      if (!bakeCustomPath(m.points, closed)) {
        const pts = raw.map(P);
        for (let i = 0; i + 1 < pts.length; i++) {
          page.drawLine({ start: pts[i], end: pts[i + 1], thickness: sw, color: stroke, opacity: so, ...lineDash });
        }
      }
      for (let i = 0; labels?.segments && i + 1 < raw.length; i++) {
        const lbl = labels.segments[i];
        if (!lbl) continue;
        const pa = raw[i];
        const pb = raw[i + 1];
        const ang = Math.atan2(pb.y - pa.y, pb.x - pa.x);
        bakeLabel({ x: (pa.x + pb.x) / 2, y: (pa.y + pb.y) / 2 }, lbl, {
          pos: m.labelPos ?? "above",
          perp: { x: Math.cos(ang + Math.PI / 2), y: Math.sin(ang + Math.PI / 2) },
          rotate: m.labelRotate ? ang : undefined,
        });
      }
      if (labels?.value && !m.measureAs) bakeLabel(measureLabelAnchor(m)!, labels.value);
      break;
    }
    case "area": {
      drawAreaMarkup(ctx);
      break;
    }
    case "count": {
      if (rot) {
        const cos = Math.cos(rot);
        const sin = Math.sin(rot);
        page.pushOperators(
          pushGraphicsState(),
          concatTransformationMatrix(
            cos,
            sin,
            -sin,
            cos,
            m.x - m.x * cos + m.y * sin,
            m.y - m.x * sin - m.y * cos,
          ),
        );
      }
      if (m.countStyle && m.countStyle !== "dot") {
        page.drawSvgPath(countGlyphSvgPath(m.countStyle, COUNT_MARKER_RADIUS), {
          x: m.x, y: m.y,
          borderColor: stroke,
          borderWidth: countGlyphWidth(m.strokeWidth),
          borderOpacity: so,
          color: undefined,
        });
      } else {
        page.drawCircle({ x: m.x, y: m.y, size: COUNT_MARKER_RADIUS, color: stroke, opacity: so });
      }
      if (rot) page.pushOperators(popGraphicsState());
      break;
    }
    case "lengthdim": {
      const head = arrowHeadLength(sw);
      drawLengthDimMarkup(ctx, head);
      break;
    }
    case "polygon": {
      if (isCloud) {
        strokeCloud(polyChain(m), true);
        break;
      }
      const pts = polyChain(m).map(P);
      if (fill && pts.length >= 3) {
        const [p0] = pts;
        const d = `M 0 0 ` + pts.slice(1).map((q) => `L ${q.x - p0.x} ${-(q.y - p0.y)}`).join(" ") + " Z";
        page.drawSvgPath(d, { x: p0.x, y: p0.y, color: fill, opacity: m.fillOpacity, borderWidth: 0 });
        hatchOver(pts);
      }
      if (!m.noStroke) {
        for (let i = 0; i < pts.length; i++) {
          page.drawLine({ start: pts[i], end: pts[(i + 1) % pts.length], thickness: sw, color: stroke, opacity: so, ...lineDash });
        }
      }
      break;
    }
    case "text": {
      const tbl = P({ x: m.x, y: m.y });
      const boxed = m.boxed && !m.noStroke && m.strokeWidth > 0;
      if (m.fillColor || (boxed && !isCloud)) {
        page.drawRectangle({
          x: tbl.x, y: tbl.y, width: m.width, height: m.height, ...spin,
          ...(m.fillColor ? { color: fill, opacity: fo } : { opacity: 0 }),
          ...(boxed && !isCloud ? borderProps : {}),
        });
      }
      if (boxed && isCloud) strokeCloud(boxCorners(m.x, m.y, m.width, m.height), true);
      bakeTextBlock(page, m, fonts, P, spin);
      break;
    }
    case "callout": {
      const head = arrowHeadLength(sw);
      drawCalloutMarkup(ctx, head);
      break;
    }
  }

  if (m.measureAs && labels?.value) {
    const la = measureLabelAnchor(m);
    if (la) bakeLabel(la, labels.value);
  }
}
