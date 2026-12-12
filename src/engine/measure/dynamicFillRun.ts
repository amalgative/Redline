import { docRegistry, sourceRendererFor } from "../documents/registry";
import { resolvePageEntry } from "../../state/pageModelStore";
import { toGray } from "../search/visualMatch";
import { newId, type AreaMarkup, type Point } from "../scene/markup";
import {
  dynamicFill,
  type FillFailure,
  type FillOptions,
} from "./dynamicFill";
import type { Space } from "../spaces/spaces";

/**
 * Dynamic Fill — the runner (Feature_list.md §649).
 *
 * Rasterizes the page, hands the click to `dynamicFill.ts`, and maps what comes
 * back into canonical space. The decisions all live in that pure module; this
 * file only crosses the canvas boundary, as in `compare/compareRun.ts`.
 */

/** Raster scale for filling, in device px per PDF point. */
export const FILL_SCALE = 2;

/**
 * The widest gap Gap Close may be asked to seal, in POINTS.
 *
 * ⚠ Not an arbitrary slider range. Swept against a real scanned architectural
 * sheet (24×36", `/Rotate 270`, 2 px/pt): at 1pt and 2pt the enclosed regions
 * are rooms, and at 6pt the dilation merges the plan into a single 9.2M-pixel
 * blob that is still UNDER `maxFraction` — so it comes back as a confident,
 * plausible, completely wrong area rather than a `leaked` refusal. The cap is
 * where the guard stops covering for the setting.
 */
export const MAX_GAP_CLOSE_PTS = 4;

/**
 * Gap Close as shipped, in POINTS.
 *
 * ⚠ Must convert to `DEFAULT_FILL_OPTIONS.gapClose`, so introducing the control
 * changes nothing until somebody moves it. `dynamicFillRun.test.ts` pins that
 * against both the engine default and the settings default — the schema cannot
 * import this module (it would drag pdf.js into settings), so the test is what
 * keeps the two numbers married.
 */
export const DEFAULT_GAP_CLOSE_PTS = 1;

/**
 * Gap Close in points → the `gapClose`/`outset` pixels the fill engine takes.
 *
 * ⚠ The SETTING is in points and the ENGINE is in raster pixels, and they are
 * only equal when `FILL_SCALE` is 1. Storing the user's value in pixels would
 * make a saved setting mean a different physical gap the day `FILL_SCALE`
 * changes — the number would survive the change and the behaviour would not.
 */
export function gapClosePixels(pts: number): number {
  // ⚠ NaN first — Math.min/Math.max PROPAGATE it rather than clamping it, so a
  // bare min/max pair hands NaN to `dilateMask`, where the radius comparison is
  // false everywhere and the walls simply never thicken: Gap Close would read as
  // set and do nothing at all.
  if (!Number.isFinite(pts)) return gapClosePixels(DEFAULT_GAP_CLOSE_PTS);
  const clamped = Math.min(MAX_GAP_CLOSE_PTS, Math.max(0, pts));
  return Math.round(clamped * FILL_SCALE);
}

let rasterChain: Promise<unknown> = Promise.resolve();
function rasterQueue<T>(fn: () => Promise<T>): Promise<T> {
  const next = rasterChain.then(fn, fn);
  rasterChain = next.catch(() => undefined);
  return next;
}

/**
 * ⚠ Counted in VISIBLE time only. pdf.js drives `page.render()` off
 * requestAnimationFrame, which does not fire while the window is hidden, so a
 * plain wall-clock bound would report a healthy page as un-rasterizable purely
 * because nobody was looking (HANDOFF.md trap 11).
 */
const RASTER_TIMEOUT_MS = 20_000;

function timeoutWhileVisible(ms: number): Promise<null> {
  return new Promise<null>((resolve) => {
    const tick = () => {
      if (typeof document !== "undefined" && document.hidden) setTimeout(tick, ms);
      else resolve(null);
    };
    setTimeout(tick, ms);
  });
}

/**
 * Canonical (Y-up, from the CropBox) → raster pixel (Y-down from the top).
 *
 * Pure and exported so the flip is testable. plan.md §3: nothing outside the
 * mapping functions re-flips, and getting this backwards seeds the fill in the
 * mirrored position — which on a symmetric plan finds *a* room, just the wrong
 * one, and looks entirely plausible.
 */
export function canonicalToRaster(p: Point, heightPts: number, scale: number): Point {
  return { x: p.x * scale, y: (heightPts - p.y) * scale };
}

/** Raster pixel → canonical. The inverse of `canonicalToRaster`. */
export function rasterToCanonical(p: Point, heightPts: number, scale: number): Point {
  return { x: p.x / scale, y: heightPts - p.y / scale };
}

/** A whole ring, raster → canonical. */
export function ringToCanonical(
  ring: readonly Point[],
  heightPts: number,
  scale: number,
): Point[] {
  return ring.map((p) => rasterToCanonical(p, heightPts, scale));
}

export interface FillRunResult {
  /** Canonical polygon, or null when `failure` is set. */
  polygon: Point[] | null;
  failure: FillFailure | "no-document" | null;
}

/**
 * Fill from a canonical seed point on `page` of `docId`.
 *
 * ⚠ The page is rendered WITHOUT markups. Dynamic Fill works on "the content
 * layer of a drawing" (§649) — filling against your own previous fills would
 * make the second one trace the first one's outline.
 */
export async function runDynamicFill(
  docId: string,
  page: number,
  seedCanonical: Point,
  options: Partial<FillOptions> = {},
): Promise<FillRunResult> {
  const rt = docRegistry.get(docId);
  if (!rt) return { polygon: null, failure: "no-document" };
  const entry = resolvePageEntry(docId, page);
  if (entry?.blank) return { polygon: null, failure: "no-document" };
  const renderer = (entry && sourceRendererFor(rt, entry)) || rt.renderer;

  const rendered = await rasterQueue(() =>
    Promise.race([
      renderer.renderPage(entry?.sourceIndex ?? page, FILL_SCALE, 0, { cleanup: false }),
      timeoutWhileVisible(RASTER_TIMEOUT_MS),
    ]),
  ).catch(() => null);
  if (!rendered) return { polygon: null, failure: "no-document" };

  const w = Math.max(1, Math.round(rendered.width * FILL_SCALE));
  const h = Math.max(1, Math.round(rendered.height * FILL_SCALE));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return { polygon: null, failure: "no-document" };
  // Paper first: a page that paints no background would otherwise read as solid
  // ink and every fill would be "seed-on-ink".
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(rendered.bitmap, 0, 0, w, h);

  const img = ctx.getImageData(0, 0, w, h);
  const gray = toGray(img.data, w, h);
  const seed = canonicalToRaster(seedCanonical, rendered.height, FILL_SCALE);
  /**
   * ⚠⚠ THE CALLER'S PARTIAL, NOT A PRE-MERGED SET — and this line defeated two
   * fixes before anyone noticed.
   *
   * `dynamicFill` decides what an OMITTED option means: `outset` tracks
   * `gapClose` (so raising Gap Close does not under-read by the difference) and
   * carries `INK_EDGE_PX` (so the ring lands on the ink edge rather than one
   * pixel inside it). Both are keyed on `options.outset === undefined`.
   *
   * Spreading `DEFAULT_FILL_OPTIONS` in here made `outset` DEFINED at every
   * call, so neither rule ever fired through the app: raising Gap Close left
   * outset at 2, and the ink-edge correction did nothing at all. The engine's
   * own defaults are the same object, so passing the partial changes no
   * behaviour except restoring the two rules that read the absence.
   */
  const res = dynamicFill(gray, seed, options);
  if (!res.polygon) return { polygon: null, failure: res.failure };
  return { polygon: ringToCanonical(res.polygon, rendered.height, FILL_SCALE), failure: null };
}

/**
 * The Area measurement a fill produces.
 *
 * §1021-1022: "Dynamic Fills have no properties of their own. Instead, they have
 * the properties of the measurement they are used to create." So this takes the
 * caller's Area tool style verbatim and adds nothing of its own — there is no
 * such thing as a Dynamic Fill markup, only an Area that a fill drew.
 */
export function areaFromFill(
  polygon: Point[],
  ctx: {
    page: number;
    layerId: string | null;
    author: string;
    subject: string;
    style: Omit<AreaMarkup, "id" | "type" | "page" | "layerId" | "author" | "createdAt" | "subject" | "points">;
  },
): AreaMarkup {
  return {
    ...ctx.style,
    id: newId(),
    type: "area",
    page: ctx.page,
    layerId: ctx.layerId,
    author: ctx.author,
    createdAt: Date.now(),
    subject: ctx.subject,
    points: polygon,
  };
}

/** The Space a fill produces (§649 — "creates Spaces and measurement markups"). */
export function spaceFromFill(polygon: Point[], page: number, name: string, color: string): Space {
  return { id: newId(), name, page, points: polygon, color };
}
