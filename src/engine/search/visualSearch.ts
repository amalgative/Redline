import { docRegistry, sourceRendererFor } from "../documents/registry";
import { resolvePageEntry } from "../../state/pageModelStore";
import {
  dominantColor,
  rejectNegativeMatches,
  tileGridForImage,
  toColorMask,
  toGray,
  type ColorFilter,
  type Gray,
  type Match,
} from "./visualMatch";
import { matchTemplateAsync, terminateMatchWorker } from "./matchWorker";
import { drawMarkup } from "../render/MarkupRenderer";
import { subpathsOutside } from "../geometry/contentPoints";
import { eraseSubpaths } from "./limitSelection";
import type { PdfRenderer } from "../render/PdfRenderer";
import { sceneOf, useSceneStore } from "../../state/sceneStore";
import type { SearchRect } from "./textSearch";

/**
 * Visual search runner (Feature_list.md §1376-1400) — rasterize, match, map back
 * to canonical space.
 *
 * The matching maths lives in `visualMatch.ts` and is pure; this is the part
 * that has to touch a canvas, so it stays thin and holds no cleverness.
 *
 * ## Working resolution
 *
 * Matching runs at a fixed raster scale rather than the viewport's zoom, so a
 * result doesn't depend on how far the user happened to be zoomed in when they
 * picked the symbol. 2 px/pt is enough to separate the symbols on a drawing
 * without making a 36×24" sheet unworkably large.
 */

/**
 * Serializes our rasterization.
 *
 * pdf.js will not render the same page twice concurrently, and the viewport is
 * already rendering the page a search usually starts from. Overlapping calls
 * hang rather than error, so every raster this module takes goes through one
 * queue — and each one opts out of `page.cleanup()` for the same reason.
 */
let rasterChain: Promise<unknown> = Promise.resolve();
function rasterQueue<T>(fn: () => Promise<T>): Promise<T> {
  const next = rasterChain.then(fn, fn);
  // Keep the chain alive even when a link rejects.
  rasterChain = next.catch(() => undefined);
  return next;
}

/** Raster scale for matching, in device px per PDF point. */
export const MATCH_SCALE = 2;

export interface VisualHit {
  id: string;
  docId: string;
  /** 0-based logical page. */
  page: number;
  /** Canonical rect (PDF points, Y-up) of the match. */
  bounds: SearchRect;
  /** ZNCC score, for ordering and for the results list. */
  score: number;
  /** Rotation the template matched at (§1391). */
  rotation: number;
  /** A small preview of the match and its surroundings (§1398), as a data URL. */
  thumbnail: string | null;
  /** Set when matched from a multi-symbol count template entry. */
  symbolId?: string;
}

export interface VisualRun {
  cancel: () => void;
}

export interface VisualSearchTarget {
  docId: string;
  pages: readonly number[];
}

export interface VisualSearchOptions {
  /** Presented as "Accuracy": how closely a candidate must match. */
  sensitivity: number;
  rotations: boolean;
  /** Include this document's markups in the searched image, so a symbol you
   *  drew is findable the same way one in the PDF is. */
  searchMarkups?: boolean;
  /** Match on colour rather than lightness (§1394). */
  color?: ColorFilter | null;
  /**
   * §1394 — "filters out vector objects that extend out of the selection
   * rectangle". Erases the intruders from the TEMPLATE before matching.
   */
  limitBySelection?: boolean;
  /** Optional negative example patches to reject false-positive lookalikes. */
  negatives?: readonly Gray[];
}

/**
 * §1394 — how far to erase either side of an intruding line, in raster pixels.
 *
 * ⚠ Must exceed the drawn line's own half-width or a hairline survives, and a
 * fragment is worse than the whole line: it still breaks the match, but no
 * longer looks like the thing you meant to remove. At MATCH_SCALE (2 px/pt) this
 * is 1pt either side, which covers ordinary drawing weights without eating into
 * a symbol that merely sits near the intruder.
 */
const ERASE_RADIUS_PX = 2;

/** What Limit by Selection actually did, so the panel can say so. */
export interface LimitBySelectionResult {
  /** False when the page carries no vector content at all — §1394's "On a
   *  vector PDF". A scan has nothing to filter, and saying nothing would look
   *  like the option had worked. */
  vector: boolean;
  /** How many objects were erased from the template. */
  erased: number;
}

/** Render a logical page to grayscale at MATCH_SCALE, plus its point size. */
async function rasterPage(
  docId: string,
  page: number,
  opts: { searchMarkups?: boolean; color?: ColorFilter | null } = {},
): Promise<{
  gray: Gray;
  rgba: Uint8ClampedArray;
  widthPts: number;
  heightPts: number;
  bitmap: CanvasImageSource;
} | null> {
  const rt = docRegistry.get(docId);
  if (!rt) return null;
  const entry = resolvePageEntry(docId, page);
  if (entry?.blank) return null;
  const renderer = (entry && sourceRendererFor(rt, entry)) || rt.renderer;
  // cleanup:false — the source page is usually the one the viewport is showing,
  // and pdf.js cleanup() during a pending render wedges that page for good.
  const rendered = await rasterQueue(() =>
    renderer.renderPage(entry?.sourceIndex ?? page, MATCH_SCALE, 0, { cleanup: false }),
  );
  const w = Math.max(1, Math.round(rendered.width * MATCH_SCALE));
  const h = Math.max(1, Math.round(rendered.height * MATCH_SCALE));

  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(rendered.bitmap, 0, 0, w, h);

  // Markups are drawn INTO the searched raster rather than matched separately,
  // so one code path handles "a symbol in the PDF" and "a symbol we drew" — and
  // the thumbnail then shows what was actually matched.
  if (opts.searchMarkups) {
    const scene = sceneOf(useSceneStore.getState(), docId);
    const vp = { scale: MATCH_SCALE, tx: 0, ty: 0, rotation: 0 } as never;
    for (const m of scene.markups) {
      if (m.page !== page) continue;
      try {
        drawMarkup(ctx, m, vp, rendered.height);
      } catch {
        // One unrenderable markup must not abort the search.
      }
    }
  }

  const img = ctx.getImageData(0, 0, w, h);
  return {
    gray: opts.color ? toColorMask(img.data, w, h, opts.color) : toGray(img.data, w, h),
    rgba: img.data,
    widthPts: rendered.width,
    heightPts: rendered.height,
    bitmap: canvas,
  };
}

/**
 * The renderer that actually holds a logical page, and its index within it.
 *
 * ⚠ Same resolution `rasterPage` does. A page can be borrowed from another
 * document (inserted pages keep their source renderer), so `page` is not
 * necessarily an index into `rt.renderer` — reading subpaths from the wrong
 * renderer returns another sheet's geometry, which erases confidently in the
 * wrong places.
 */
function sourceOf(
  docId: string,
  page: number,
): { renderer: PdfRenderer; index: number } | null {
  const rt = docRegistry.get(docId);
  if (!rt) return null;
  const entry = resolvePageEntry(docId, page);
  if (entry?.blank) return null;
  return {
    renderer: (entry && sourceRendererFor(rt, entry)) || rt.renderer,
    index: entry?.sourceIndex ?? page,
  };
}

/** Crop a Gray to a pixel rect. */
function crop(img: Gray, x: number, y: number, w: number, h: number): Gray {
  const width = Math.max(1, Math.min(w, img.width - x));
  const height = Math.max(1, Math.min(h, img.height - y));
  const data = new Float32Array(width * height);
  for (let j = 0; j < height; j++) {
    for (let i = 0; i < width; i++) data[j * width + i] = img.data[(y + j) * img.width + (x + i)];
  }
  return { data, width, height };
}

/**
 * A raster match → canonical rect.
 *
 * The raster is Y-DOWN from the top-left; canonical space is Y-UP from the
 * bottom-left. Getting this backwards puts every result mirrored about the page
 * centre, which looks plausible on a symmetric sheet — hence doing it in exactly
 * one place.
 */
function toCanonical(m: Match, heightPts: number): SearchRect {
  const minX = m.x / MATCH_SCALE;
  const maxX = (m.x + m.width) / MATCH_SCALE;
  const maxY = heightPts - m.y / MATCH_SCALE;
  const minY = heightPts - (m.y + m.height) / MATCH_SCALE;
  return { minX, minY, maxX, maxY };
}

/** A cropped preview of a match plus context around it (§1398). */
function thumbnailOf(
  bitmap: CanvasImageSource,
  m: Match,
  pad = 8,
): string | null {
  const canvas = document.createElement("canvas");
  const w = m.width + pad * 2;
  const h = m.height + pad * 2;
  canvas.width = Math.max(1, w);
  canvas.height = Math.max(1, h);
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  try {
    ctx.drawImage(bitmap, m.x - pad, m.y - pad, w, h, 0, 0, w, h);
    return canvas.toDataURL("image/png");
  } catch {
    return null;
  }
}

/**
 * Run a visual search for the symbol in `region` (canonical rect on `sourcePage` of `docId`)
 * across `pages` of one document OR `targets` across multiple open documents / Sets.
 *
 * Chunked page-by-page with a cancel flag, exactly like the text runner, so a
 * long search can be abandoned and the UI never blocks for the whole sheet set.
 */
export function runVisualSearch(
  docId: string,
  sourcePage: number,
  region: SearchRect,
  pagesOrTargets: number[] | readonly VisualSearchTarget[],
  opts: VisualSearchOptions,
  cb: {
    onHits: (hits: VisualHit[]) => void;
    onProgress: (done: number, total: number) => void;
    onDone: (cancelled: boolean) => void;
    /** §1394 — what Limit by Selection did, so the panel can report a page with
     *  no vector content instead of implying the option had an effect. */
    onLimit?: (r: LimitBySelectionResult) => void;
  },
): VisualRun {
  let cancelled = false;
  const targetList: VisualSearchTarget[] =
    pagesOrTargets.length > 0 && typeof pagesOrTargets[0] === "number"
      ? [{ docId, pages: pagesOrTargets as number[] }]
      : (pagesOrTargets as readonly VisualSearchTarget[]).filter((t) => t.pages.length > 0);
  const totalPages = targetList.reduce((n, t) => n + t.pages.length, 0);

  void (async () => {
    const rasterOpts = { searchMarkups: opts.searchMarkups, color: opts.color };
    const src = await rasterPage(docId, sourcePage, rasterOpts);
    if (!src || cancelled) {
      cb.onDone(cancelled);
      return;
    }

    // The picked region, in raster pixels of the source page.
    const tx = Math.round(region.minX * MATCH_SCALE);
    const ty = Math.round((src.heightPts - region.maxY) * MATCH_SCALE);
    const tw = Math.round((region.maxX - region.minX) * MATCH_SCALE);
    const th = Math.round((region.maxY - region.minY) * MATCH_SCALE);
    if (tw < 3 || th < 3) {
      cb.onDone(false);
      return;
    }
    const template = crop(src.gray, tx, ty, tw, th);

    // §1394 — paint the intruders back to paper, on the TEMPLATE ONLY.
    // ⚠ Not on `src.gray`: when `page === sourcePage` the loop below reuses this
    // very object as the searched raster, so erasing there would clean the
    // source page too. Its own instance would then match a cleaned template
    // while every instance on every other page still carried its walls.
    if (opts.limitBySelection) {
      const source = sourceOf(docId, sourcePage);
      const subpaths = source?.renderer.getPageSubpaths
        ? (await source.renderer.getPageSubpaths(source.index, region)).subpaths
        : [];
      const intruders = subpathsOutside(subpaths, region).filter((s) => s.points?.length);
      eraseSubpaths(template, intruders, {
        scale: MATCH_SCALE,
        heightPts: src.heightPts,
        radius: ERASE_RADIUS_PX,
        // The template's top-left within the full-page raster — without this the
        // strokes are written at full-page coordinates and miss the crop.
        originX: tx,
        originY: ty,
      });
      cb.onLimit?.({ vector: subpaths.length > 0, erased: intruders.length });
    }

    let done = 0;
    for (const target of targetList) {
      if (cancelled) break;
      for (const page of target.pages) {
        if (cancelled) break;
        const reuseSource = target.docId === docId && page === sourcePage;
        const raster = reuseSource ? src : await rasterPage(target.docId, page, rasterOpts);
        if (cancelled) break;
        if (raster) {
          // Off the main thread: transfer a copy when reusing `src` so the worker
          // transfer never detaches `src.gray.data` across visits.
          const grayArg: Gray = reuseSource
            ? { width: raster.gray.width, height: raster.gray.height, data: raster.gray.data.slice() }
            : raster.gray;
          const matches = await matchTemplateAsync(grayArg, template, {
            sensitivity: opts.sensitivity,
            rotations: opts.rotations,
          });
          if (cancelled) break;
          const rawHits = matches.map((m, i) => ({
            id: `v-${target.docId}-${page}-${i}-${Math.round(m.x)}-${Math.round(m.y)}`,
            docId: target.docId,
            page,
            bounds: toCanonical(m, raster.heightPts),
            score: m.score,
            rotation: m.rotation,
            thumbnail: thumbnailOf(raster.bitmap, m),
            ...(opts.negatives?.length ? { patch: crop(raster.gray, m.x, m.y, m.width, m.height) } : {}),
          }));
          const filtered = opts.negatives?.length
            ? rejectNegativeMatches(rawHits, opts.negatives).kept
            : rawHits;
          const hits: VisualHit[] = filtered.map(({ patch: _drop, ...rest }) => rest);
          if (hits.length && !cancelled) cb.onHits(hits);
        }
        done++;
        cb.onProgress(done, totalPages);
        // Yield so the UI can paint between pages.
        await new Promise((r) => setTimeout(r, 0));
      }
    }
    cb.onDone(cancelled);
  })();

  return {
    cancel: () => {
      cancelled = true;
      // The flag alone only takes effect BETWEEN pages, and one page of a
      // full-size sheet is seconds of uninterruptible correlation. Killing the
      // worker stops it now, which is what Cancel has to mean.
      terminateMatchWorker();
    },
  };
}

/**
 * Capture a portable grayscale template patch + PNG thumbnail from a selected region
 * (honouring `searchMarkups` and `limitBySelection` intruder cleanup) for saving in a template.
 */
export async function captureVisualTemplatePatch(
  docId: string,
  sourcePage: number,
  region: SearchRect,
  opts: Pick<VisualSearchOptions, "searchMarkups" | "color" | "limitBySelection"> = {},
): Promise<{ gray: Gray; previewDataUrl: string | null } | null> {
  const src = await rasterPage(docId, sourcePage, { searchMarkups: opts.searchMarkups, color: opts.color });
  if (!src) return null;
  const tx = Math.round(region.minX * MATCH_SCALE);
  const ty = Math.round((src.heightPts - region.maxY) * MATCH_SCALE);
  const tw = Math.round((region.maxX - region.minX) * MATCH_SCALE);
  const th = Math.round((region.maxY - region.minY) * MATCH_SCALE);
  if (tw < 3 || th < 3) return null;
  const template = crop(src.gray, tx, ty, tw, th);
  if (opts.limitBySelection) {
    const source = sourceOf(docId, sourcePage);
    const subpaths = source?.renderer.getPageSubpaths
      ? (await source.renderer.getPageSubpaths(source.index, region)).subpaths
      : [];
    const intruders = subpathsOutside(subpaths, region).filter((s) => s.points?.length);
    eraseSubpaths(template, intruders, {
      scale: MATCH_SCALE,
      heightPts: src.heightPts,
      radius: ERASE_RADIUS_PX,
      originX: tx,
      originY: ty,
    });
  }
  const previewDataUrl = await templatePreview(docId, sourcePage, region, opts);
  return { gray: template, previewDataUrl };
}

function cropGray(src: Gray, x: number, y: number, w: number, h: number): Gray {
  const data = new Float32Array(w * h);
  for (let row = 0; row < h; row++) {
    const start = (y + row) * src.width + x;
    data.set(src.data.subarray(start, start + w), row * w);
  }
  return { width: w, height: h, data };
}

function dedupeTileMatches(matches: Match[]): Match[] {
  const sorted = [...matches].sort((a, b) => b.score - a.score);
  const kept: Match[] = [];
  for (const m of sorted) {
    const cx = m.x + m.width / 2;
    const cy = m.y + m.height / 2;
    const thresh = Math.min(m.width, m.height) * 0.5;
    if (kept.some((k) => Math.hypot(k.x + k.width / 2 - cx, k.y + k.height / 2 - cy) < thresh)) {
      continue;
    }
    kept.push(m);
  }
  return kept;
}

/**
 * Single-pass multi-symbol visual search: rasterizes each page ONCE and runs correlation
 * against each symbol patch, tagging emitted hits with `symbolId`.
 */
export function runMultiSymbolVisualSearch(
  docIdOrTargets: string | readonly VisualSearchTarget[],
  symbols: readonly { id: string; gray: Gray }[],
  pages: number[],
  opts: Pick<VisualSearchOptions, "sensitivity" | "rotations" | "searchMarkups" | "color" | "negatives">,
  cb: {
    onHits: (hits: VisualHit[]) => void;
    onProgress: (done: number, total: number) => void;
    onDone: (cancelled: boolean) => void;
  },
): VisualRun {
  let cancelled = false;
  const targetList: VisualSearchTarget[] =
    typeof docIdOrTargets === "string"
      ? [{ docId: docIdOrTargets, pages }]
      : docIdOrTargets.filter((t) => t.pages.length > 0);
  const totalPages = targetList.reduce((n, t) => n + t.pages.length, 0);

  void (async () => {
    let done = 0;
    for (const target of targetList) {
      if (cancelled) break;
      for (const page of target.pages) {
        if (cancelled) break;
        const raster = await rasterPage(target.docId, page, { searchMarkups: opts.searchMarkups, color: opts.color });
        if (cancelled) break;
        if (raster) {
          // Desktop fast-path: single native Rust multi-template batch call sharing
          // the page's coarse pyramid across all symbols in parallel.
          let nativeBatch: Match[][] | null = null;
          if (symbols.length > 1 && raster.gray.width <= 4096 && raster.gray.height <= 4096) {
            try {
              const { tryNativeMatchTemplatesBatch } = await import("./visualMatchNative");
              nativeBatch = await tryNativeMatchTemplatesBatch(
                raster.gray,
                symbols.map((s) => s.gray),
                { sensitivity: opts.sensitivity, rotations: opts.rotations },
              );
            } catch {
              nativeBatch = null;
            }
          }
          for (let symIdx = 0; symIdx < symbols.length; symIdx++) {
            const sym = symbols[symIdx]!;
            if (cancelled) break;
            let matches: Match[] = [];
            if (nativeBatch && nativeBatch[symIdx]) {
              matches = nativeBatch[symIdx]!;
            } else if (raster.gray.width > 2048 || raster.gray.height > 2048) {
              const overlap = Math.max(sym.gray.width, sym.gray.height) + 24;
              const tiles = tileGridForImage(raster.gray.width, raster.gray.height, 1536, overlap);
              const collected: Match[] = [];
              for (const tile of tiles) {
                if (cancelled) break;
                const sub = cropGray(raster.gray, tile.x, tile.y, tile.w, tile.h);
                const tileHits = await matchTemplateAsync(sub, sym.gray, {
                  sensitivity: opts.sensitivity,
                  rotations: opts.rotations,
                });
                for (const m of tileHits) {
                  collected.push({ ...m, x: m.x + tile.x, y: m.y + tile.y });
                }
                await new Promise((r) => setTimeout(r, 0));
              }
              matches = dedupeTileMatches(collected);
            } else {
              // Copy grayscale data per symbol because matchTemplateAsync transfers the buffer.
              const grayCopy: Gray = {
                width: raster.gray.width,
                height: raster.gray.height,
                data: raster.gray.data.slice(),
              };
              matches = await matchTemplateAsync(grayCopy, sym.gray, {
                sensitivity: opts.sensitivity,
                rotations: opts.rotations,
              });
            }
            if (cancelled) break;
            if (matches.length) {
              const rawHits = matches.map((m, i) => ({
                id: `vs-${sym.id}-${target.docId}-${page}-${i}-${Math.round(m.x)}-${Math.round(m.y)}`,
                docId: target.docId,
                page,
                bounds: toCanonical(m, raster.heightPts),
                score: m.score,
                rotation: m.rotation,
                thumbnail: thumbnailOf(raster.bitmap, m),
                symbolId: sym.id,
                ...(opts.negatives?.length ? { patch: crop(raster.gray, m.x, m.y, m.width, m.height) } : {}),
              }));
              const filtered = opts.negatives?.length
                ? rejectNegativeMatches(rawHits, opts.negatives).kept
                : rawHits;
              const hits: VisualHit[] = filtered.map(({ patch: _drop, ...rest }) => rest);
              if (hits.length) cb.onHits(hits);
            }
          }
        }
        done++;
        cb.onProgress(done, totalPages);
        await new Promise((r) => setTimeout(r, 0));
      }
    }
    cb.onDone(cancelled);
  })();
  return {
    cancel: () => {
      cancelled = true;
      terminateMatchWorker();
    },
  };
}

/**
 * A preview of the picked region, for the panel to show what will be searched
 * for (§1376). Rendered from the same raster the matcher sees — including
 * markups and any colour filter — so the preview can't flatter the search.
 */
export async function templatePreview(
  docId: string,
  page: number,
  region: SearchRect,
  opts: { searchMarkups?: boolean; color?: ColorFilter | null } = {},
): Promise<string | null> {
  const src = await rasterPage(docId, page, { searchMarkups: opts.searchMarkups });
  if (!src) return null;
  const x = Math.round(region.minX * MATCH_SCALE);
  const y = Math.round((src.heightPts - region.maxY) * MATCH_SCALE);
  const w = Math.round((region.maxX - region.minX) * MATCH_SCALE);
  const h = Math.round((region.maxY - region.minY) * MATCH_SCALE);
  if (w < 1 || h < 1) return null;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, w, h);
  try {
    ctx.drawImage(src.bitmap, x, y, w, h, 0, 0, w, h);
    return canvas.toDataURL("image/png");
  } catch {
    return null;
  }
}

/**
 * The colour to seed "Adjust Colors" with — the most saturated ink in the picked
 * region, so the default already does something sensible rather than making the
 * user hunt for the symbol's colour.
 */
export async function suggestColor(
  docId: string,
  page: number,
  region: SearchRect,
  opts: { searchMarkups?: boolean } = {},
): Promise<ColorFilter | null> {
  const src = await rasterPage(docId, page, { searchMarkups: opts.searchMarkups });
  if (!src) return null;
  const x = Math.max(0, Math.round(region.minX * MATCH_SCALE));
  const y = Math.max(0, Math.round((src.heightPts - region.maxY) * MATCH_SCALE));
  const w = Math.max(1, Math.round((region.maxX - region.minX) * MATCH_SCALE));
  const h = Math.max(1, Math.round((region.maxY - region.minY) * MATCH_SCALE));
  const fullW = Math.round(src.widthPts * MATCH_SCALE);
  // Crop the region's pixels out of the full-page RGBA.
  const sub = new Uint8ClampedArray(w * h * 4);
  for (let j = 0; j < h; j++) {
    const from = ((y + j) * fullW + x) * 4;
    sub.set(src.rgba.subarray(from, from + w * 4), j * w * 4);
  }
  return dominantColor(sub, w, h);
}
