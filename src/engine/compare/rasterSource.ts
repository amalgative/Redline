import { docRegistry, sourceRendererFor } from "../documents/registry";
import { resolvePageEntry } from "../../state/pageModelStore";
import { PdfJsRenderer } from "../render/PdfJsRenderer";
import { toGray, type Gray } from "../search/visualMatch";

/**
 * Where a comparison gets its pixels from (§275, §380).
 *
 * ## Why this exists
 *
 * `compareRun.ts` used to reach straight into `docRegistry` for two `docId`s,
 * which quietly made Compare an OPEN-DOCUMENT feature. Batch Compare (§380) runs
 * over "groups of documents" that were never opened, have no scene and no page
 * model — the same rule every other batch operation follows — so the runner
 * needed a way to say "rasterize page N of this thing" without knowing whether
 * "this thing" is a live document or a file on disk.
 *
 * ⚠ **The alternative was a second rasterize-and-diff path for batch, and this
 * repo already knows how that ends**: Slip Sheet has two implementations for
 * exactly this reason (one over the live page model, one over bytes) and they
 * have to be kept in step by hand. Here the difference is only *where the bytes
 * come from*, so one seam removes the duplication entirely — `pixelDiff.ts` and
 * `compareMarkups.ts` were already pure and never needed changing.
 *
 * ## The one queue
 *
 * ⚠ **Every source shares ONE raster queue, and that is not tidiness.** pdf.js
 * will not render the same page twice concurrently; overlapping calls HANG
 * rather than error (HANDOFF trap 8), and the viewport is usually already
 * rendering one of the pages being compared. A per-source queue would let an
 * open-document source and a bytes source collide, which is precisely the case
 * batch introduces.
 */

/** One page, greyscaled, with the size the markups will be placed against. */
export interface GrayPage {
  gray: Gray;
  /** Page size in PDF points — canonical, anchored at the CropBox (trap 3). */
  widthPts: number;
  heightPts: number;
}

export interface PageRasterSource {
  /** 0-based page count, so a caller can pair pages without opening anything. */
  readonly pageCount: number;
  /** Null when the page cannot be rasterized (blank entry, missing, timeout). */
  rasterPage(page: number): Promise<GrayPage | null>;
  /**
   * Release anything the source owns.
   *
   * ⚠ A bytes source holds a whole pdf.js document. A batch over forty files
   * that never disposes holds forty of them — and this runs in the same process
   * as the editor, so it is the user's open drawing that pays for it.
   */
  dispose(): void;
}

/** Raster scale for comparison, in device px per PDF point. */
export const COMPARE_SCALE = 2;

/**
 * Serializes our rasterization — see "the one queue" above. Module-level on
 * purpose: it must span every source that exists at once.
 */
let rasterChain: Promise<unknown> = Promise.resolve();
export function rasterQueue<T>(fn: () => Promise<T>): Promise<T> {
  const next = rasterChain.then(fn, fn);
  rasterChain = next.catch(() => undefined);
  return next;
}

/**
 * How long to wait for one page's raster before giving up on it — counted only
 * while the window is VISIBLE.
 *
 * ⚠ The visibility condition is the whole point, and it is not defensive
 * padding. **pdf.js drives `page.render()` off `requestAnimationFrame`, which
 * does not fire while the window is hidden or unpainted** (HANDOFF trap 11), so
 * a render started before the user minimises the app simply stops until they
 * come back. A plain wall-clock timeout would report a perfectly healthy page as
 * un-rasterizable for no reason other than that nobody was looking — and a batch
 * comparison of two forty-sheet issues is exactly the job you start and then
 * switch away from.
 *
 * The bound still exists because a stalled render neither resolves NOR rejects:
 * without it, one bad page leaves the dialog reading "Comparing page 1 of 1…"
 * for ever, unable to say which page failed.
 */
const RASTER_TIMEOUT_MS = 30_000;

/** Resolves null after `ms` of VISIBLE time — see `RASTER_TIMEOUT_MS`. */
function timeoutWhileVisible(ms: number): Promise<null> {
  return new Promise<null>((resolve) => {
    const tick = () => {
      // Hidden: the render is legitimately parked, so grant another full
      // interval rather than counting time the renderer could not run in.
      if (typeof document !== "undefined" && document.hidden) setTimeout(tick, ms);
      else resolve(null);
    };
    setTimeout(tick, ms);
  });
}

/**
 * The shared tail of both sources: render → canvas → greyscale.
 *
 * ⚠ Paper is painted FIRST. A PDF page with no background paints nothing, and a
 * transparent-black canvas reads as solid ink across the whole sheet — which
 * compares as "everything changed" rather than as an error.
 */
async function grayOf(
  renderer: { renderPage: PdfJsRenderer["renderPage"] },
  index: number,
): Promise<GrayPage | null> {
  const rendered = await rasterQueue(() =>
    Promise.race([
      renderer.renderPage(index, COMPARE_SCALE, 0, { cleanup: false }),
      timeoutWhileVisible(RASTER_TIMEOUT_MS),
    ]),
  );
  if (!rendered) return null;
  const w = Math.max(1, Math.round(rendered.width * COMPARE_SCALE));
  const h = Math.max(1, Math.round(rendered.height * COMPARE_SCALE));

  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(rendered.bitmap, 0, 0, w, h);

  const img = ctx.getImageData(0, 0, w, h);
  return { gray: toGray(img.data, w, h), widthPts: rendered.width, heightPts: rendered.height };
}

/**
 * A source over a document the app already has open.
 *
 * ⚠ Goes through `resolvePageEntry`/`sourceRendererFor`, so it honours the live
 * PAGE MODEL — inserted, reordered and blank pages included. That is why this
 * cannot simply be the bytes source pointed at the open file: the document on
 * screen is not always the document on disk.
 */
export function openDocSource(docId: string, pageCount: number): PageRasterSource {
  return {
    pageCount,
    async rasterPage(page) {
      const rt = docRegistry.get(docId);
      if (!rt) return null;
      const entry = resolvePageEntry(docId, page);
      // A blank page has nothing to compare; it is not a failure.
      if (entry?.blank) return null;
      const renderer = (entry && sourceRendererFor(rt, entry)) || rt.renderer;
      return grayOf(renderer, entry?.sourceIndex ?? page);
    },
    dispose() {
      // Borrowed, not owned — destroying the app's renderer would take the
      // document off screen.
    },
  };
}

/**
 * A source over raw PDF bytes, for files that were never opened (§380).
 *
 * ⚠ Owns its renderer, so `dispose()` is NOT optional — see the interface note.
 */
export async function bytesSource(bytes: Uint8Array): Promise<PageRasterSource> {
  const renderer = new PdfJsRenderer();
  await renderer.load(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
  );
  return {
    pageCount: renderer.pageCount(),
    rasterPage: (page) => grayOf(renderer, page),
    dispose: () => renderer.destroy(),
  };
}
