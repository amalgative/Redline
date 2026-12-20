import { namedDash } from "../../../engine/render/dash";
import { lineStylePreview, type CustomLineStyle } from "../../../engine/palettes/lineStyleSets";
import { hatchGeometry, type HatchId } from "../../../engine/scene/hatch";
import { patternSegments, type CustomHatchPattern } from "../../../engine/palettes/hatchSets";
import type { LineStyle } from "../../../engine/scene/markup";

/** Compact SVG swatch for a built-in or custom line style inside `<Select>` labels. */
export function LineStyleSwatch({
  lineStyle,
  customLine,
}: {
  lineStyle?: LineStyle;
  customLine?: CustomLineStyle;
}) {
  const W = 28;
  const H = 10;
  if (customLine) {
    const { strokes } = lineStylePreview(customLine, W, 16);
    return (
      <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} aria-hidden="true" style={{ flexShrink: 0, display: "block" }}>
        {strokes.map((s, i) => (
          <line
            key={i}
            x1={1}
            y1={H / 2 + s.offset}
            x2={W - 1}
            y2={H / 2 + s.offset}
            stroke="currentColor"
            strokeWidth={Math.max(1, Math.min(2.5, s.width || 1.5))}
            strokeDasharray={s.dash.length ? s.dash.map((d) => Math.max(0.8, d * 0.6)).join(" ") : undefined}
          />
        ))}
      </svg>
    );
  }
  const dash = lineStyle ? namedDash(lineStyle) : null;
  const dashAttr = dash && dash.length > 0 ? dash.map((d) => Math.max(1, d * 0.6)).join(" ") : undefined;
  return (
    <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} aria-hidden="true" style={{ flexShrink: 0, display: "block" }}>
      <line
        x1={1}
        y1={H / 2}
        x2={W - 1}
        y2={H / 2}
        stroke="currentColor"
        strokeWidth={1.5}
        strokeDasharray={dashAttr}
      />
    </svg>
  );
}

/** Compact SVG swatch for a built-in or custom hatch pattern inside `<Select>` labels. */
export function HatchPatternSwatch({
  hatch,
  customHatch,
}: {
  hatch?: HatchId;
  customHatch?: CustomHatchPattern;
}) {
  const S = 14;
  if (customHatch) {
    const { lines } = patternSegments(customHatch, S, 48);
    return (
      <svg width={S} height={S} viewBox={`0 0 ${S} ${S}`} aria-hidden="true" style={{ flexShrink: 0, display: "block", border: "1px solid var(--border)" }}>
        {lines.map(([x1, y1, x2, y2], i) => (
          <line
            key={i}
            x1={x1}
            y1={S - y1}
            x2={x2}
            y2={S - y2}
            stroke="currentColor"
            strokeWidth={0.9}
          />
        ))}
      </svg>
    );
  }
  if (!hatch) {
    return (
      <svg width={S} height={S} viewBox={`0 0 ${S} ${S}`} aria-hidden="true" style={{ flexShrink: 0, display: "block", border: "1px solid var(--border)" }} />
    );
  }
  const geom = hatchGeometry(hatch);
  return (
    <svg width={S} height={S} viewBox={`0 0 ${S} ${S}`} aria-hidden="true" style={{ flexShrink: 0, display: "block", border: "1px solid var(--border)" }}>
      {geom.lines.map(([x1, y1, x2, y2], i) => (
        <line
          key={i}
          x1={x1 * S}
          y1={(1 - y1) * S}
          x2={x2 * S}
          y2={(1 - y2) * S}
          stroke="currentColor"
          strokeWidth={0.9}
        />
      ))}
    </svg>
  );
}
