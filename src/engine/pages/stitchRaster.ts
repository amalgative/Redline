import { docRegistry, sourceRendererFor } from "../documents/registry";
import { STITCH_MAX_RASTER_DIM } from "../render/PdfJsRenderer";
import { resolvePageEntry } from "../../state/pageModelStore";
import { drawMarkup } from "../render/MarkupRenderer";
import { sceneOf, useSceneStore } from "../../state/sceneStore";
import type { PageRaster } from "../render/stitchRender";
import type { ViewportState } from "../viewport/ViewportTransform";

/**
 * Rasterizing the sheets for the composed view (§279, §1742, §1757).
 *
 * The one part of stitching that has to touch a canvas, so it stays thin and
 * holds no decisions — same shape as `measure/dynamicFillRun.ts` and
 * `search/visualSearch.ts`, and it borrows their hard-won rules:
 *
 * ⚠ Rasters go through ONE queue. pdf.js will not render the same page twice
 * concurrently and the viewport is usually already rendering one of these
 * sheets; overlapping calls hang rather than error.
 * ⚠ `cleanup: false` — cleanup during a pending render wedges that page for good
 * (HANDOFF trap 8).
 * ⚠ In a hidden window a render neither resolves nor rejects (trap 11), so a
 * composed view built while the app is minimised simply never finishes. That is
 * a real product consequence, not just a test artifact.
 */

/** Device px per PDF point for the composed view. */
export const STITCH_RASTER_SCALE = 2;

let chain: Promise<unknown> = Promise.resolve();
function queue<T>(fn: () => Promise<T>): Promise<T> {
  const next = chain.then(fn, fn);
  chain = next.catch(() => undefined);
  return next;
}

/**
 * Rasterize `pages` of `docId`.
 *
 * ⚠ `includeMarkups` is §1757: "If there are markups in your stitching regions,
 * app will flatten them before they appear in the final stitched drawing." They
 * are drawn INTO the sheet's raster rather than composited afterwards, so one
 * code path handles the drawing and the markups on it, and the markups land
 * under the region clip exactly as the sheet does — a markup that escaped the
 * clip would hang outside the composed drawing with nothing behind it.
 *
 * A page that fails is simply absent from the map; `renderStitched` reports it
 * rather than leaving an invisible hole.
 */
export async function rasterizeSheets(
  docId: string,
  pages: readonly number[],
  opts: { includeMarkups: boolean; scale?: number } = { includeMarkups: true },
): Promise<Map<number, PageRaster>> {
  const scale = opts.scale ?? STITCH_RASTER_SCALE;
  const out = new Map<number, PageRaster>();
  const rt = docRegistry.get(docId);
  if (!rt) return out;

  for (const page of pages) {
    const entry = resolvePageEntry(docId, page);
    if (entry?.blank) continue;
    const renderer = (entry && sourceRendererFor(rt, entry)) || rt.renderer;
    try {
      const rendered = await queue(() =>
        renderer.renderPage(entry?.sourceIndex ?? page, scale, 0, {
          cleanup: false,
          // ⚠ The stitch cap, not the default — see STITCH_MAX_RASTER_DIM. At
          // the default 4096 a 3024 pt sheet came back at 1.35× (68%) of the
          // requested 2×.
          maxDim: STITCH_MAX_RASTER_DIM,
        }),
      );
      // ⚠⚠ **The EFFECTIVE scale, not the requested one.** `renderPage` clamps
      // its own raster and reports what it actually did in `renderScale`; this
      // used the requested `scale` regardless, so whenever the cap bit, a canvas
      // was allocated at full 2× and the smaller bitmap was `drawImage`d UP into
      // it — paying the full memory for an upscaled, blurrier sheet. Measured on
      // FHES at the old cap: a 4096 px bitmap stretched into a 6048 px canvas.
      // Reading it back makes the canvas match the detail that exists, so a
      // future sheet big enough to clamp again degrades sharply instead of
      // softly, and costs less rather than the same.
      const eff = rendered.renderScale ?? scale;
      const w = Math.max(1, Math.round(rendered.width * eff));
      const h = Math.max(1, Math.round(rendered.height * eff));
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      if (!ctx) continue;
      // Paper first: a page that paints no background would compose as a
      // transparent hole showing whatever sheet was painted beneath it.
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(rendered.bitmap, 0, 0, w, h);

      if (opts.includeMarkups) {
        const scene = sceneOf(useSceneStore.getState(), docId);
        /**
         * ⚠⚠ **This was `{ scale: eff, tx: 0, ty: 0, rotation: 0 } as never`, and
         * §1757 did nothing at all.** `ViewportState` is `{scale, offsetX,
         * offsetY}`; `tx`/`ty`/`rotation` are not its fields, so `pdfToScreen`
         * computed `undefined + x * scale` — **NaN** — for every point of every
         * markup. A canvas given NaN coordinates draws nothing and **does not
         * throw**, so the `catch` below never fired either: no ink, no error, no
         * note. Measured on `:97` with the toggle verified flipped and the
         * markup fattened to 24pt so it could not be a sub-pixel miss — the
         * composed canvas was **pixel-identical** with markups on and off.
         *
         * ⚠ The `as never` is why the compiler could not say so: it erased a
         * three-field mismatch at the one call site that had it. The annotation
         * below is load-bearing — it is what makes `tsc` the guard here.
         *
         * ⚠ No offset: markups are drawn into the SHEET's own raster, whose
         * origin is the page origin. The placement into the composed layout is
         * `renderStitched`'s job, and doing any of it here would apply it twice.
         */
        const vp: ViewportState = { scale: eff, offsetX: 0, offsetY: 0 };
        for (const m of scene.markups) {
          if (m.page !== page) continue;
          try {
            drawMarkup(ctx, m, vp, rendered.height);
          } catch {
            // One unrenderable markup must not cost the whole sheet.
          }
        }
      }

      out.set(page, { bitmap: canvas, scale: eff, widthPx: w, heightPx: h });
    } catch {
      // Absent from the map; renderStitched reports it by page number.
    }
  }
  return out;
}
