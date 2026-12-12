import { markupBounds, type Bounds, type Markup } from "./markup";
import { scaleMarkupToBounds, translateMarkup } from "./transform";

/**
 * Markup alignment / distribution (pure geometry; canonical PDF points, Y-up).
 * Each function returns NEW markup objects (translated copies) — callers wrap the
 * before/after pair in a ModifyMarkupsCommand so it stays one undoable step.
 *
 * Alignment is relative to the ANCHOR (the first-selected markup, Bluebeam-style),
 * except `centerDoc` which centers the whole group on the page. "top"/"bottom"
 * are in Y-UP terms — top = the larger Y edge.
 */

export type AlignMode =
  | "left"
  | "right"
  | "top"
  | "bottom"
  | "centerX" // align horizontal centers (a shared vertical line) — Bluebeam "Align Center"
  | "centerY" // align vertical centers (a shared horizontal line) — Bluebeam "Align Middle"
  | "centerDoc"
  | "sizeW" // resize each non-anchor to the anchor's WIDTH (Bluebeam "Make Same Width")
  | "sizeH" // resize each non-anchor to the anchor's HEIGHT ("Make Same Height")
  | "sizeWH"; // resize each non-anchor to the anchor's width AND height ("Make Same Size")

const cx = (b: Bounds) => (b.minX + b.maxX) / 2;
const cy = (b: Bounds) => (b.minY + b.maxY) / 2;

/** Union bounds of several markups. */
export function groupBounds(markups: Markup[]): Bounds {
  const bs = markups.map(markupBounds);
  return {
    minX: Math.min(...bs.map((b) => b.minX)),
    minY: Math.min(...bs.map((b) => b.minY)),
    maxX: Math.max(...bs.map((b) => b.maxX)),
    maxY: Math.max(...bs.map((b) => b.maxY)),
  };
}

/**
 * Align each markup to the anchor (markups[0]) per `mode`. For `centerDoc`, the
 * whole group is centered on a page of size (pageW × pageH) — pass those; other
 * modes ignore them. Returns aligned copies (same order as input).
 */
export function alignMarkups(
  markups: Markup[],
  mode: AlignMode,
  pageW = 0,
  pageH = 0,
): Markup[] {
  if (markups.length < 2 && mode !== "centerDoc") return markups;
  if (markups.length === 0) return markups;

  if (mode === "centerDoc") {
    const g = groupBounds(markups);
    const dx = pageW / 2 - cx(g);
    const dy = pageH / 2 - cy(g);
    return markups.map((m) => translateMarkup(m, dx, dy));
  }

  // Size-matching: resize each non-anchor so its bounds match the anchor's
  // width/height/both (the anchor keeps its size). Position is preserved (each
  // markup scales about its own centre) — pair with an Align mode to also line up.
  if (mode === "sizeW" || mode === "sizeH" || mode === "sizeWH") {
    const a = markupBounds(markups[0]);
    const aw = a.maxX - a.minX;
    const ah = a.maxY - a.minY;
    return markups.map((m, i) => {
      if (i === 0) return m; // anchor keeps its size
      return scaleMarkupToBounds(m, {
        width: mode === "sizeH" ? undefined : aw,
        height: mode === "sizeW" ? undefined : ah,
      });
    });
  }

  const anchor = markupBounds(markups[0]);
  return markups.map((m, i) => {
    if (i === 0) return m; // anchor stays put
    const b = markupBounds(m);
    let dx = 0;
    let dy = 0;
    switch (mode) {
      case "left": dx = anchor.minX - b.minX; break;
      case "right": dx = anchor.maxX - b.maxX; break;
      case "top": dy = anchor.maxY - b.maxY; break;
      case "bottom": dy = anchor.minY - b.minY; break;
      case "centerX": dx = cx(anchor) - cx(b); break;
      case "centerY": dy = cy(anchor) - cy(b); break;
    }
    return translateMarkup(m, dx, dy);
  });
}

/**
 * Evenly space markups along an axis by their centers, keeping the two extremes
 * fixed. Needs ≥3 markups. Returns copies in the INPUT order.
 */
export function distributeMarkups(markups: Markup[], axis: "horizontal" | "vertical"): Markup[] {
  if (markups.length < 3) return markups;
  const center = axis === "horizontal" ? cx : cy;
  // Work on an index list sorted by center along the axis.
  const order = markups
    .map((m, i) => ({ i, c: center(markupBounds(m)) }))
    .sort((a, b) => a.c - b.c);
  const first = order[0].c;
  const last = order[order.length - 1].c;
  const step = (last - first) / (order.length - 1);
  const out = markups.slice();
  for (let k = 1; k < order.length - 1; k++) {
    const { i, c } = order[k];
    const delta = first + step * k - c;
    out[i] = translateMarkup(markups[i], axis === "horizontal" ? delta : 0, axis === "horizontal" ? 0 : delta);
  }
  return out;
}
