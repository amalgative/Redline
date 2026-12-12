import { createCanvas } from "@napi-rs/canvas";
import { drawMarkup, type DrawMarkupOpts } from "../render/MarkupRenderer";
import type { ViewportState } from "../viewport/ViewportTransform";
import { pdfToScreen } from "../viewport/ViewportTransform";
import type { Markup } from "../scene/markup";

/**
 * Drive `MarkupRenderer` on a REAL 2D context, in an ordinary unit test.
 *
 * ## Why this can exist at all
 *
 * `drawMarkup` takes a plain `CanvasRenderingContext2D` and uses **no browser
 * globals** — no `document`, no `window`, no `new Image()`; the only DOM-ish
 * call in the whole module is `ctx.drawImage`, which `@napi-rs/canvas`
 * implements. So the on-screen renderer is testable head-lessly, and always was.
 *
 * ## Why it is worth having
 *
 * Until now the ONLY way to see what this app renders was a canvas probe: the
 * dev build opens on a Beta Licence agreement, `drive.mjs` clicks through it,
 * and the suite takes 25-30 minutes. That is the right instrument for "does the
 * app work end to end" and much too heavy for "does this shape land on that
 * point". Every render change that was not worth a probe therefore shipped on
 * *typechecks*, which is not evidence about pixels at all — §978's centroid
 * mark shipped exactly that way, and this file is what closed it.
 *
 * ⚠⚠ **This is NOT a replacement for the probes, and must not be described as
 * one.** It renders one markup through one function. It cannot see the things
 * that have actually bitten this codebase hardest: a layer at the wrong
 * z-index so the pointer never reaches it (rule 22), an aid layer that only
 * repaints on hover (F2), a panel that is not on screen (rule 75). *A test that
 * calls the draw function proves the draw function draws.* Ask what a passing
 * run would still allow to be broken.
 */
export interface RenderedMarkup {
  /** Is any pixel within `r` of this CANONICAL point inked? */
  inkNear(x: number, y: number, r?: number): boolean;
  /** Inked pixels in the whole canvas — a vacuity check for any assertion. */
  inkCount(): number;
  /** Is this exact CANVAS pixel inked? For sweeping the whole raster. */
  inkAtPixel(px: number, py: number): boolean;
  /** The canonical point mapped into canvas pixels, for failure messages. */
  at(x: number, y: number): { x: number; y: number };
}

export interface RenderOpts {
  width?: number;
  height?: number;
  /** Page height in points — `pdfToScreen` flips Y about it. */
  pageHeight?: number;
  vp?: ViewportState;
  draw?: DrawMarkupOpts;
  /**
   * Alpha above which a pixel counts as inked. ⚠ Deliberately low: an area's
   * fill is drawn at `globalAlpha` 0.15, so a threshold set by eye for strokes
   * would call a filled interior blank and quietly change what every "no ink
   * here" assertion means.
   */
  alphaFloor?: number;
}

interface Raster {
  /** Full RGBA — `renderDiff` needs colour, not just coverage. See below. */
  rgba: Uint8ClampedArray;
  alpha: Uint8ClampedArray;
  width: number;
  height: number;
  floor: number;
  at(x: number, y: number): { x: number; y: number };
}

function rasterize(m: Markup, o: RenderOpts): Raster {
  const width = o.width ?? 400;
  const height = o.height ?? 300;
  const pageHeight = o.pageHeight ?? height;
  const vp = o.vp ?? { offsetX: 0, offsetY: 0, scale: 1 };

  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d") as unknown as CanvasRenderingContext2D;
  drawMarkup(ctx, m, vp, pageHeight, o.draw);

  const data = (ctx as unknown as { getImageData(a: number, b: number, c: number, d: number): { data: Uint8ClampedArray } })
    .getImageData(0, 0, width, height).data;
  const alpha = new Uint8ClampedArray(width * height);
  for (let i = 0; i < alpha.length; i++) alpha[i] = data[i * 4 + 3];

  return {
    rgba: data, alpha, width, height,
    floor: o.alphaFloor ?? 8,
    at(x, y) {
      const s = pdfToScreen(vp, pageHeight, x, y);
      return { x: Math.round(s.x), y: Math.round(s.y) };
    },
  };
}

function view(r: Raster, inked: (i: number) => boolean): RenderedMarkup {
  const idx = (px: number, py: number) =>
    px < 0 || py < 0 || px >= r.width || py >= r.height ? -1 : py * r.width + px;
  return {
    at: r.at,
    inkNear(x, y, rad = 2) {
      const s = r.at(x, y);
      for (let dy = -rad; dy <= rad; dy++) {
        for (let dx = -rad; dx <= rad; dx++) {
          const i = idx(s.x + dx, s.y + dy);
          if (i >= 0 && inked(i)) return true;
        }
      }
      return false;
    },
    inkCount() {
      let n = 0;
      for (let i = 0; i < r.alpha.length; i++) if (inked(i)) n++;
      return n;
    },
    inkAtPixel(px, py) {
      const i = idx(px, py);
      return i >= 0 && inked(i);
    },
  };
}

export function renderMarkup(m: Markup, o: RenderOpts = {}): RenderedMarkup {
  const r = rasterize(m, o);
  return view(r, (i) => r.alpha[i] >= r.floor);
}

/**
 * The ink one markup has and another does not — render twice and diff.
 *
 * ⚠⚠ **Needed because an area is ALWAYS filled.** `MarkupRenderer` shades an
 * area at `globalAlpha` 0.15 even with no fill colour set, so on any shape whose
 * centre lies inside it, *"is there ink at this point"* is answered by the fill
 * long before anything else is drawn. A test asking "the mark is no longer HERE
 * and is now THERE" cannot be written against a single render at all — it reads
 * the fill both times and fails while the feature is correct.
 *
 * ⚠ The same trick as `export/centroidBake.test.ts`, for the same reason: when
 * the thing you are looking for has no distinguishing mark in the output,
 * isolate it by differencing two runs that differ only in it.
 */
export function renderDiff(on: Markup, off: Markup, o: RenderOpts = {}): RenderedMarkup {
  const a = rasterize(on, o);
  const b = rasterize(off, o);
  /**
   * ⚠⚠ **Compares COLOUR, not coverage, and that distinction is not academic.**
   * The first version asked for pixels inked in `on` and blank in `off`. A mark
   * drawn INSIDE a filled area is inked in both — the fill got there first — so
   * the difference came back **0 px** while the feature was working perfectly,
   * which reads exactly like nothing being drawn. Any channel differing is the
   * change; a stroke over a 15%-alpha wash moves the colour even where it
   * cannot move the coverage.
   */
  const changed = (i: number) => {
    const p = i * 4;
    return (
      Math.abs(a.rgba[p] - b.rgba[p]) > 2 ||
      Math.abs(a.rgba[p + 1] - b.rgba[p + 1]) > 2 ||
      Math.abs(a.rgba[p + 2] - b.rgba[p + 2]) > 2 ||
      Math.abs(a.rgba[p + 3] - b.rgba[p + 3]) > 2
    );
  };
  return view(a, changed);
}
