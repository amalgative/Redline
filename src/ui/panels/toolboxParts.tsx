import { useEffect, useId, useRef } from "react";
import type { CustomTool } from "../../engine/settings/schema";
import type { BaseTool } from "../../engine/toolbox/toolbox";
import type { Markup } from "../../engine/scene/markup";
import { groupBounds } from "../../engine/scene/align";
import { cloudPolyline } from "../../engine/render/cloud";
import { namedDash } from "../../engine/render/dash";
import { hatchGeometry, HATCHABLE, type HatchId } from "../../engine/scene/hatch";
import { drawMarkup } from "../../engine/render/MarkupRenderer";
import { drawSymbolCanvas, getSymbol, SYMBOL_INK } from "../../engine/symbols/symbols";
import { previewStampLabel } from "../../engine/symbols/stampVars";

/**
 * Shared swatch renderers for the Takeoff Hanger + Stamp Collection panels — a
 * small SVG preview of a tool's shape/appearance, and a canvas preview of a
 * library symbol glyph (shares the viewport draw path). Kept here so both panels
 * render identical previews.
 */

/**
 * What the two panels' delete confirmations promise about undo.
 *
 * ⚠⚠ **It used to read "This cannot be undone." and that sentence is now
 * false** — settings edits have their own stack (the owner's ruling, 2026-08-14). A
 * confirmation that overstates the damage is not the safe side of the trade: it
 * teaches a user that a recoverable action is not, and this repo's whole
 * problem is text that disagrees with the code behind it. Both panels read this
 * one constant so they cannot drift apart again.
 */
export const UNDO_HINT = `Undo with ${
  typeof navigator !== "undefined" && navigator.platform.toLowerCase().includes("mac") ? "⌘" : "Ctrl"
}+Z`;

/** A small SVG preview of a tool's shape + appearance. */
export function ToolSwatch({ tool, size }: { tool: CustomTool; size: number }) {
  const patUid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const st = tool.style ?? {};
  const stroke = st.noStroke ? "none" : (st.strokeColor ?? "#888");
  const fill = st.fillColor ?? "none";
  const w = Math.max(1, Math.min(4, st.strokeWidth ?? 1.5));
  const rawDash =
    st.dashArray?.length
      ? st.dashArray
      : st.lineStyle
        ? namedDash(st.lineStyle, Math.max(0.35, Math.min(1, size / 48)))
        : undefined;
  const dash = rawDash?.length ? rawDash.map((n) => Math.max(1, Number(n.toFixed(1)))).join(" ") : undefined;
  const so = st.strokeOpacity ?? 1;
  const fo = st.fillOpacity ?? (fill === "none" ? 1 : 0.25);
  const s = size;
  const p = Math.max(3, s * 0.16); // inset
  const isHatchable = (HATCHABLE as readonly string[]).includes(tool.baseTool);
  const hatchId = isHatchable ? (st.hatch as HatchId | undefined) : undefined;
  const hatchGeom = hatchId ? hatchGeometry(hatchId) : null;
  const hatchColor = st.strokeColor ?? st.fillColor ?? "#888";
  const hatchCellPx = Math.max(5, Math.min(18, Math.round(s * 0.22 * (st.hatchScale ?? 1))));
  const patId = `hatch-${patUid}`;
  const common = { stroke, strokeWidth: w, strokeOpacity: so, fill, fillOpacity: fo, strokeDasharray: dash } as const;

  // A cloud line style is a scalloped outline, not a dash pattern, so the swatch
  // has to trace it the same way the canvas and the exporter do. Bump radius is
  // a fraction of the swatch so a 16px chip still reads as a cloud.
  const isCloud = st.lineStyle === "cloud";
  const cloudEl = (pts: { x: number; y: number }[], closed: boolean) => {
    const poly = cloudPolyline(pts, closed, Math.max(2, s * 0.11));
    if (!poly.length) return null;
    const d = poly.map((q, i) => `${i ? "L" : "M"} ${q.x.toFixed(2)} ${q.y.toFixed(2)}`).join(" ");
    return <path d={closed ? `${d} Z` : d} {...common} fill={closed ? fill : "none"} strokeDasharray={undefined} />;
  };
  /** An ellipse sampled to a polygon so it can be clouded like the other shapes. */
  const ellipsePts = (rx: number, ry: number, n = 16) =>
    Array.from({ length: n }, (_, i) => {
      const a = (i / n) * Math.PI * 2;
      return { x: s / 2 + rx * Math.cos(a), y: s / 2 + ry * Math.sin(a) };
    });

  const shape = (base: BaseTool) => {
    if (isCloud) {
      switch (base) {
        case "ellipse":
          return cloudEl(ellipsePts(s / 2 - p, s / 2 - p * 1.3), true);
        case "polyline":
        case "multilength":
        case "perimeter":
          return cloudEl(
            [{ x: p, y: s - p }, { x: s * 0.4, y: p * 1.6 }, { x: s * 0.62, y: s - p * 1.6 }, { x: s - p, y: p }],
            false,
          );
        case "polygon":
        case "area":
          return cloudEl(
            [{ x: s / 2, y: p }, { x: s - p, y: s * 0.62 }, { x: s * 0.72, y: s - p }, { x: s * 0.28, y: s - p }, { x: p, y: s * 0.62 }],
            true,
          );
        case "rectangle":
          return cloudEl(
            [{ x: p, y: p * 1.2 }, { x: s - p, y: p * 1.2 }, { x: s - p, y: s - p * 1.2 }, { x: p, y: s - p * 1.2 }],
            true,
          );
        // Other base tools have no closed outline to scallop — fall through to
        // the plain shape rather than inventing one.
      }
    }
    switch (base) {
      case "ellipse":
        return <ellipse cx={s / 2} cy={s / 2} rx={s / 2 - p} ry={s / 2 - p * 1.3} {...common} />;
      case "line":
        return <line x1={p} y1={s - p} x2={s - p} y2={p} {...common} fill="none" />;
      case "length":
        return (
          <g>
            <line x1={p} y1={s - p} x2={s - p} y2={p} {...common} fill="none" />
            <line x1={p - 1.5} y1={s - p - 1.5} x2={p + 1.5} y2={s - p + 1.5} stroke={stroke} strokeWidth={1.2} strokeOpacity={so} />
            <line x1={s - p - 1.5} y1={p - 1.5} x2={s - p + 1.5} y2={p + 1.5} stroke={stroke} strokeWidth={1.2} strokeOpacity={so} />
          </g>
        );
      case "count":
        // A count marker: a ring with a centre dot (one placed per click).
        return (
          <g>
            <circle cx={s / 2} cy={s / 2} r={s / 2 - p} {...common} fill="none" />
            <circle cx={s / 2} cy={s / 2} r={Math.max(1, s * 0.09)} fill={stroke} stroke="none" fillOpacity={so} />
          </g>
        );
      case "arrow":
        return (
          <g>
            <line x1={p} y1={s - p} x2={s - p} y2={p} {...common} fill="none" />
            <path d={`M ${s - p} ${p} l -${s * 0.22} ${s * 0.04} l ${s * 0.06} ${s * 0.14} z`} fill={stroke} stroke="none" fillOpacity={so} />
          </g>
        );
      case "polyline":
        return <polyline points={`${p},${s - p} ${s * 0.4},${p * 1.6} ${s * 0.62},${s - p * 1.6} ${s - p},${p}`} {...common} fill="none" />;
      case "multilength":
      case "perimeter":
        return (
          <g>
            <polyline points={`${p},${s - p} ${s * 0.4},${p * 1.6} ${s * 0.62},${s - p * 1.6} ${s - p},${p}`} {...common} fill="none" />
            <circle cx={s * 0.4} cy={p * 1.6} r={Math.max(1.2, s * 0.06)} fill={stroke} stroke="none" fillOpacity={so} />
            <circle cx={s * 0.62} cy={s - p * 1.6} r={Math.max(1.2, s * 0.06)} fill={stroke} stroke="none" fillOpacity={so} />
          </g>
        );
      case "polygon":
        return <polygon points={`${s / 2},${p} ${s - p},${s * 0.62} ${s * 0.72},${s - p} ${s * 0.28},${s - p} ${p},${s * 0.62}`} {...common} />;
      case "area":
        return (
          <g>
            <polygon points={`${s / 2},${p} ${s - p},${s * 0.62} ${s * 0.72},${s - p} ${s * 0.28},${s - p} ${p},${s * 0.62}`} {...common} />
            <line x1={s * 0.34} y1={s * 0.65} x2={s * 0.66} y2={s * 0.38} stroke={stroke} strokeWidth={1} strokeOpacity={so} />
          </g>
        );
      case "text":
        return (
          <text x={s / 2} y={s * 0.7} textAnchor="middle" fontSize={s * 0.62} fontWeight={700} fill={st.strokeColor ?? "#888"} fillOpacity={so}>
            T
          </text>
        );
      case "rectangle":
      default:
        return <rect x={p} y={p * 1.2} width={s - p * 2} height={s - p * 2.4} {...common} />;
    }
  };
  const hatchOverlay = (base: BaseTool) => {
    if (!hatchGeom) return null;
    const hf = { stroke: "none", fill: `url(#${patId})`, fillOpacity: Math.max(0.35, fo), strokeDasharray: undefined } as const;
    switch (base) {
      case "ellipse":
        return <ellipse cx={s / 2} cy={s / 2} rx={s / 2 - p} ry={s / 2 - p * 1.3} {...hf} />;
      case "polygon":
      case "area":
        return <polygon points={`${s / 2},${p} ${s - p},${s * 0.62} ${s * 0.72},${s - p} ${s * 0.28},${s - p} ${p},${s * 0.62}`} {...hf} />;
      case "rectangle":
        return <rect x={p} y={p * 1.2} width={s - p * 2} height={s - p * 2.4} {...hf} />;
      default:
        return null;
    }
  };

  return (
    <svg width={s} height={s} viewBox={`0 0 ${s} ${s}`} aria-hidden="true" className="tbx-swatch">
      {hatchGeom ? (
        <defs>
          <pattern id={patId} width={hatchCellPx} height={hatchCellPx} patternUnits="userSpaceOnUse">
            {hatchGeom.lines.map(([x1, y1, x2, y2], idx) => (
              <line
                key={idx}
                x1={x1 * hatchCellPx}
                y1={(1 - y1) * hatchCellPx}
                x2={x2 * hatchCellPx}
                y2={(1 - y2) * hatchCellPx}
                stroke={hatchColor}
                strokeWidth={Math.max(0.8, s * 0.02)}
                strokeOpacity={so}
              />
            ))}
            {(hatchGeom.dots ?? []).map(([cx, cy], idx) => (
              <circle
                key={`d-${idx}`}
                cx={cx * hatchCellPx}
                cy={(1 - cy) * hatchCellPx}
                r={Math.max(0.8, hatchCellPx * 0.12)}
                fill={hatchColor}
                fillOpacity={so}
              />
            ))}
          </pattern>
        </defs>
      ) : null}
      {shape(tool.baseTool)}
      {hatchOverlay(tool.baseTool)}
    </svg>
  );
}

/** Canvas preview of a symbol tool's glyph (shares the viewport draw path). */
export function SymbolSwatch({ tool, size, labelOverride }: { tool: CustomTool; size: number; labelOverride?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const def = tool.symbolId ? getSymbol(tool.symbolId) : undefined;
  useEffect(() => {
    const cv = ref.current;
    if (!cv || !def) return;
    const dpr = window.devicePixelRatio || 1;
    cv.width = size * dpr;
    cv.height = size * dpr;
    const ctx = cv.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size, size);
    const pad = Math.max(2, size * 0.14);
    // Neutral "ink" glyphs render in the theme text colour so they stay legible
    // on a dark panel; symbols with an explicit brand colour keep it.
    const themeText = getComputedStyle(cv).getPropertyValue("--text").trim() || "#ddd";
    const isInk = !def.color || def.color === SYMBOL_INK;
    const swatchColor = isInk ? themeText : (def.color ?? themeText);
    drawSymbolCanvas(
      ctx,
      def,
      { x: pad, y: pad, w: size - pad * 2, h: size - pad * 2 },
      { strokeColor: swatchColor, lineWidth: 1.25, label: previewStampLabel(labelOverride ?? def.defaultLabel) },
    );
  }, [def, size, labelOverride]);
  return <canvas ref={ref} width={size} height={size} style={{ width: size, height: size }} className="tbx-swatch" aria-hidden="true" />;
}

/** Canvas preview of a composite (group) stamp — its stored markups drawn fit-scaled
 *  into the swatch via the shared markup renderer. */
export function GroupSwatch({ tool, size }: { tool: CustomTool; size: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const cv = ref.current;
    if (!cv) return;
    const markups = (tool.markups ?? []) as Markup[];
    const dpr = window.devicePixelRatio || 1;
    cv.width = size * dpr;
    cv.height = size * dpr;
    const ctx = cv.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size, size);
    if (!markups.length) return;
    const b = groupBounds(markups);
    const w = Math.max(b.maxX - b.minX, 1e-6);
    const h = Math.max(b.maxY - b.minY, 1e-6);
    const pad = Math.max(2, size * 0.14);
    const inner = size - 2 * pad;
    const scale = Math.min(inner / w, inner / h);
    const drawW = w * scale;
    const drawH = h * scale;
    // Fit + centre: canonical minX → left offset, maxY (Y-up top) → top offset.
    const vp = { scale, offsetX: (size - drawW) / 2 - b.minX * scale, offsetY: (size - drawH) / 2 };
    for (const m of markups) drawMarkup(ctx, m, vp, b.maxY);
  }, [tool, size]);
  return <canvas ref={ref} width={size} height={size} style={{ width: size, height: size }} className="tbx-swatch" aria-hidden="true" />;
}

/** Swatch dispatcher: group stamps draw their markups, symbols their glyph, others their shape. */
export function AnyToolSwatch({ tool, size }: { tool: CustomTool; size: number }) {
  if (tool.baseTool === "group") return <GroupSwatch tool={tool} size={size} />;
  return tool.baseTool === "symbol" ? <SymbolSwatch tool={tool} size={size} /> : <ToolSwatch tool={tool} size={size} />;
}
