import { cssFontFamily } from "../../engine/fonts/cssFamily";
import {
  lineFontSize, measureRuns, resolvedRunsOf, resolveSpanStyle, wrapSpans,
  type ResolvedTextStyle, type TextSpan,
} from "../../engine/scene/textSpan";
import type { ToolId } from "../../state/sceneStore";

export const HIT_TOL_PX = 6;
/** Per-click zoom factor for the Zoom tool (Alt-click zooms out by 1/step). */
export const ZOOM_TOOL_STEP = 1.4;

// Sharp re-render (deblur): after a zoom/pan settles, re-rasterize the VISIBLE
// slice of the page at ~vp.scale × devicePixelRatio instead of upscaling the
// 72-DPI bitmap. Because only the visible slice is rendered, cost stays bounded
// by the viewport size at any zoom on any sheet size.
export const SHARP_DEBOUNCE_MS = 140; // wait for the gesture to settle before re-rendering
// Region pixel count is inherently ~viewport-sized (the slice shrinks in points
// as zoom grows), so this cap only guards pathological zoom, not normal memory.
export const MAX_RENDER_SCALE = 96; // device-px/point ceiling (~4800% stays pixel-perfect)
export const SHARP_TOLERANCE = 0.2; // skip a re-render when within 20% of the target density
// Render this multiple of the visible rect so panning stays covered without a new
// render (cheap: heavy-sheet render cost is op-bound, not pixel-bound), capped so
// the region raster's larger side stays within MAX_REGION_DIM device px.
/**
 * How much PAPER, in points, to rasterize beyond the visible window in a
 * continuous column. Roughly a third of a letter sheet: enough that an ordinary
 * scroll meets a page that is already drawn, small enough that a 300-page set
 * never has more than a few rasters live.
 */
export const OVERSCAN_PT = 260;
export const REGION_MARGIN = 2;
export const MAX_REGION_DIM = 4096;

/** On-canvas usage hints for multi-step tools whose gesture isn't obvious —
 *  shown as a subtle banner while the tool is active (before the editor opens). */
export const TOOL_HINTS: Record<string, string> = {
  callout: "Click the arrow target · click to add bends · double-click or Enter to place the text box",
  arrow: "Click the arrowhead target · click to add bends · double-click or Enter for the tail · or drag from the head",
  zoom: "Click to zoom in · Hold Alt, Ctrl, or Shift to zoom out · drag a box to zoom",
  // §45.2 — three gestures, none of them guessable.
  editparagraph: "Click a line of the drawing's text to pick its paragraph · Shift-click adds or removes a line · click the paragraph again, or press Enter, to edit it",
  editimage: "Click an embedded image to select · drag to move or resize · use Replace… or right-click to swap · Delete removes · Esc finishes",
  formfield: "Drag a box to place the form field · Esc to cancel",
  airegion: "Drag a rectangle on the sheet to crop a high-DPI region for AI · Esc to cancel",
};

/**
 * §138 — the hint that makes Sketch to Scale FINDABLE.
 *
 * ⚠⚠⚠ **THE FEATURE SHIPPED WITH NO SURFACE AT ALL**, and the Command Register
 * is what said so: it reported Sketch to Scale **Absent** on the day it shipped,
 * correctly by its own definition — *"nothing in the product refers to it at
 * all"*. No menu item, no registry action, no tool row, only a keystroke. A user
 * who had not read the handoff could not find it.
 *
 * ⚠ Shown for **every tool that offers the seam**, derived from
 * `precisionCommit` rather than from a list of ids — the same rule the feature
 * itself follows, so a tool that gains precision input gains the hint with it
 * and nothing has to be remembered.
 */
export const PRECISION_HINT = `Type a length while drawing to place it exactly — 12'-6", 400mm, @45`;

/** Shorten a picked phrase for a menu label, on a word boundary where possible. */
export function ellipsize(s: string, max = 32): string {
  if (s.length <= max) return s;
  const cut = s.slice(0, max);
  const sp = cut.lastIndexOf(" ");
  return `${(sp > max * 0.6 ? cut.slice(0, sp) : cut).trimEnd()}…`;
}

/** Navigation tools drive the viewport (pan/zoom) or a DOM overlay (textselect)
 *  rather than mutating the scene, so the canvas pointer handlers skip the
 *  markup tool registry for them. */
type NavTool = "pan" | "zoom" | "textselect";
export const isNavTool = (t: ToolId): t is NavTool =>
  t === "pan" || t === "zoom" || t === "textselect";

/**
 * A text drag whose press found NO run near enough to anchor on (see
 * `textCaretAt`). It is still the app's drag — the browser must not extend a
 * selection from where it was pressed, because between runs that position is a
 * DOM index (`textCaretSnap.ts`) — and it anchors on the first run the pointer
 * reaches.
 */
export const TEXT_DRAG_PENDING = { pending: true } as const;
export type TextDragAnchor = { node: Node; offset: number } | typeof TEXT_DRAG_PENDING;

/** Whether a zoom-out modifier key is held (includes Shift for Linux WMs that capture Alt). */
export const isZoomOutModifier = (e: {
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
}): boolean => e.altKey || e.ctrlKey || e.metaKey || e.shiftKey;

/** Compute zoom multiplier for a Zoom-tool drag rectangle. */
export const computeZoomBoxFactor = (
  boxW: number,
  boxH: number,
  contW: number,
  contH: number,
  zoomOut: boolean,
): number => {
  if (!zoomOut) return Math.min(contW / Math.max(1, boxW), contH / Math.max(1, boxH));
  return Math.min(1 / ZOOM_TOOL_STEP, Math.max(boxW / Math.max(1, contW), boxH / Math.max(1, contH)));
};

/** CSS cursor for the active tool over the page (nav tools get affordances). */
export const cursorForTool = (t: ToolId, isTextMark: (tool: string) => boolean, zoomOut = false): string =>
  t === "pan"
    ? "grab"
    : t === "zoom"
      ? zoomOut
        ? "zoom-out"
        : "zoom-in"
      : t === "textselect" || isTextMark(t)
        ? "text"
        : t === "labelregion" || t === "titleblockregion" || t === "scheduleregion" || t === "airegion" || t === "regionscale" || t === "setscale" || t === "formfield"
          ? "crosshair"
          : "default";

/** Callout editing box width (screen px) that HUGS the typed text up to a wrap
 *  cap — so the live box matches the committed fit-to-text box. */
export function calloutHugWidthPx(
  content: string,
  fontPx: number,
  s: { italic: boolean; bold: boolean; fontFamily: string; lineHeight: number },
  capPx: number,
  scale: number,
): number {
  const nat = measureTextBox(content || " ", fontPx / scale, s, capPx / scale);
  // A few px of slack so a line that fits at the cap isn't wrapped early by
  // sub-pixel rounding between canvas measurement and the textarea's own layout.
  return Math.min(capPx, nat.width * scale + 4);
}

/** Fit a text box (canonical width/height) to typed content, WRAPPING at
 *  `maxWidthPt` — shared by the Text and Callout commit paths so both size their
 *  boxes identically to what the editor showed. Short content hugs its natural
 *  width; content that overflows `maxWidthPt` wraps and the box grows taller.
 *
 *  ⚠⚠ **PER-RUN AWARE since `engine/scene/textSpan.ts`.** Measuring a box whose
 *  runs are not all one size at the BOX's font under-sizes it and the tall run is
 *  clipped — the same defect `export/textLayout.ts` exists to prevent, on the
 *  other side of the seam. ⚠ With no `spans` every run resolves to the box style
 *  and this measures exactly what it always did. */
export function measureTextBox(
  content: string,
  fontPt: number,
  s: {
    italic: boolean; bold: boolean; fontFamily: string; lineHeight: number;
    textColor?: string; underline?: boolean; spans?: TextSpan[];
  },
  maxWidthPt: number,
): { width: number; height: number } {
  const pad = 4;
  const meas = document.createElement("canvas").getContext("2d");
  const paras = content.split("\n");
  if (!meas) return { width: maxWidthPt, height: paras.length * fontPt * s.lineHeight + pad };
  const box = {
    content,
    fontFamily: s.fontFamily,
    fontSize: fontPt,
    bold: s.bold,
    italic: s.italic,
    underline: s.underline ?? false,
    textColor: s.textColor,
    spans: s.spans,
  };
  const measure = (t: string, st: ResolvedTextStyle): number => {
    meas.font = `${st.italic ? "italic " : ""}${st.bold ? "bold " : ""}${st.fontSize}px ${cssFontFamily(st.fontFamily)}`;
    return meas.measureText(t).width;
  };
  const blank = resolveSpanStyle(box);
  const inner = Math.max(1, maxWidthPt - pad);
  const wrapped = wrapSpans(resolvedRunsOf(box), measure, inner);
  // No paragraph needed wrapping → hug the widest line; else use the full width.
  const wrappedMore = wrapped.length > paras.length;
  let maxW = 20;
  for (const ln of wrapped) {
    // ⚠ A blank line still measures a space, as it always has — dropping it to
    // zero would let an empty first paragraph shrink the box.
    maxW = Math.max(maxW, ln.runs.length ? measureRuns(ln.runs, measure) : measure(" ", blank));
  }
  const width = wrappedMore ? maxWidthPt : Math.min(maxWidthPt, maxW + pad);
  // ⚠ Summed per line, not `wrapped.length * fontPt * lineHeight`: a line
  // carrying a bigger run is taller. Identical when nothing overrides the size.
  const height =
    wrapped.reduce((h, ln) => h + lineFontSize(ln, fontPt) * s.lineHeight, 0) + pad;
  return { width, height };
}
