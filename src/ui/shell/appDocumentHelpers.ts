import { PdfJsRenderer } from "../../engine/render/PdfJsRenderer";
import { useCalibrationStore } from "../../state/calibrationStore";
import { REAL_UNIT_BY_SYMBOL } from "../../engine/measure/units";
import type { AnnotDictInfo } from "../../engine/import/annotDicts";
import { newId, type Markup } from "../../engine/scene/markup";
import { docRegistry } from "../../engine/documents/registry";
import { useSceneStore } from "../../state/sceneStore";
import { bus } from "../../ipc/bus";

export const fileNameOf = (path: string) => path.split(/[\\/]/).pop() ?? path;

/**
 * Import a document's own PDF annotations — what a sheet marked up in Revu or
 * Acrobat carries — as editable markups, in the background so opening stays
 * fast on a large set.
 *
 * `known` is the set of markup ids the embedded payload already restored.
 *
 * Our own saved files carry BOTH the payload and the annotations written from it,
 * describing the same markups — so this only works because each annotation's
 * `/NM` is readable (`readAnnotDicts`, since pdf.js drops it). Matching on that
 * is what separates "the annotation for a markup I already have" from "a markup
 * a reviewer added in Revu", and therefore what lets a review come BACK into a
 * file we saved instead of doubling every markup.
 */
export async function importPdfAnnotations(
  docId: string,
  renderer: PdfJsRenderer,
  pageCount: number,
  payloadMarkups: readonly Markup[],
  layerId: string | null,
): Promise<{
  added: number;
  skipped: { subtype: string; count: number }[];
  reclaimed: number;
  failedPages: readonly number[];
}> {
  if (!renderer.getPageAnnotations) return { added: 0, skipped: [], reclaimed: 0, failedPages: [] };
  const [
    { markupsFromAnnots },
    { find3DWindows, model3DWindowMarkups },
    { attachCustomCountSymbols, importAppearanceAnnots },
    { enrichAnnot, readAnnotDicts },
    { claimRewrittenAnnots },
    { importEachPage },
  ] = await Promise.all([
    import("../../engine/import/pdfAnnotImport"),
    import("../../engine/model3d/window"),
    import("../../engine/import/stampImport"),
    import("../../engine/import/annotDicts"),
    import("../../engine/import/reimportGuard"),
    import("../../engine/import/perPage"),
  ]);
  const known = new Set(payloadMarkups.map((m) => m.id));
  /** Markups recognised as ours only because another editor stripped `/NM`. */
  let reclaimed = 0;
  let added = 0;
  const skipped = new Map<string, number>();
  /** pdf.js ids of annotations that became markups — hidden from the raster. */
  const consumed = new Set<string>();
  /** The page scale the file itself records, if any (see below). */
  // Derived from the reader rather than restated, so a new field there (the
  // fraction precision was one) can't go silently unused here.
  let scaleFromFile: AnnotDictInfo["scale"] | undefined;
  // /NM + /Subj come from the dictionaries; pdf.js surfaces neither.
  const rt = docRegistry.get(docId);
  const dicts = rt ? await readAnnotDicts(rt.pdfBytes).catch(() => new Map()) : new Map();
  // Every `/NM` the FILE carries. An imported markup whose id is absent from
  // this set came from an annotation with no `/NM` at all — which is the signal
  // `reimportGuard` needs, and it cannot be recovered from the markup alone
  // (a missing `/NM` yields a fresh uuid, indistinguishable from a real one).
  const namesInFile = new Set<string>(
    [...(dicts as Map<string, AnnotDictInfo>).values()]
      .map((d) => d.nm)
      .filter((n): n is string => !!n),
  );
  /**
   * **3D model windows** — `Feature_list.md:354`, second clause.
   *
   * ⚠⚠ **Derived with pdf-lib, NOT through pdf.js like every other annotation
   * here.** pdf.js models the subtypes it can draw; a `/RichMedia` or `/3D`
   * annotation is not among them, so `getPageAnnotations` is the wrong
   * instrument for this question and `find3DWindows` reads the dictionaries
   * directly. That also keeps the `skipped` census below honest — a window is
   * not an "unsupported subtype we dropped", it is content we now surface.
   *
   * ⚠⚠⚠ **These are DERIVED STATE and are never persisted.** The annotation's
   * own `/Rect` is the only copy another PDF viewer honours, so it is the single
   * source of truth; `exportAnnotatedPdf` keeps them out of the `.amed` payload
   * and writes a move back onto the annotation in place. Re-read on every open.
   * See `engine/model3d/window.ts` — and do NOT "fix" the fact that they are
   * absent from the payload.
   *
   * ⚠ `layerId: null` on purpose: a window belongs to the DOCUMENT, not to the
   * import layer. Putting it on one would let a layer toggle hide a frame the
   * file owns, and lock it out of the clause that says it must be movable.
   */
  const modelWindows = rt
    ? await find3DWindows(rt.pdfBytes)
        .then((w) => model3DWindowMarkups(w, { layerId: null }))
        .catch(() => [] as Markup[])
    : ([] as Markup[]);

  // ⚠⚠ ONE PAGE AT A TIME, and one page's failure costs that page only.
  // This used to accumulate every page into one array and insert once at the
  // end, so a single throw discarded the WHOLE document's markups — silently,
  // because the caller had no `.catch`. Measured blast radius: 49 markups on
  // FHES, 72 on BB_test, i.e. all of them. See `engine/import/perPage.ts`;
  // nothing in `fixtures/` actually throws today, so this is a latent gap closed
  // deliberately rather than a live bug fixed.
  const importPage = async (page: number): Promise<readonly Markup[]> => {
    const found: Markup[] = [];
    // ⚠ BEFORE the `raw.length` early return below: a page whose only
    // annotations are 3D has no pdf.js annotations at all, and returning early
    // would drop every window on it.
    for (const w of modelWindows) if (w.page === page && !known.has(w.id)) found.push(w);
    /**
     * ⚠⚠ **NO `.catch(() => [])` — A PAGE WE COULD NOT READ IS NOT A PAGE WITH
     * NO ANNOTATIONS.** `importEachPage` already has the right channel for this:
     * a throw here costs THIS page only, lands in `failedPages`, and the user is
     * told *"Could not read the annotations on page N — everything else was
     * imported."* The catch converted that into silence, and the reassurance in
     * that same sentence then covered a page it should have named.
     *
     * ⚠ `PdfJsRenderer.getPageAnnotations` already absorbs a malformed `/Annots`
     * array internally and returns `[]` — deliberately, so a bad annotation
     * cannot stop a document opening. What reaches here is `getPage` itself
     * failing, which is a broken page and worth saying out loud.
     */
    const raw = await renderer.getPageAnnotations!(page);
    if (!raw.length) return found;
    // Join by object reference — pdf.js's `id` IS that reference.
    const enriched = raw.map((a) => {
      const d = a.id ? dicts.get(a.id) : undefined;
      if (d?.scale && !scaleFromFile) scaleFromFile = d.scale;
      // ⚠⚠ This WAS a hand-written spread of eighteen named keys, and it had
      // fallen five behind `AnnotDictInfo` — every `/Amed*` model field plus
      // `strokeOpacity` and `borderWidth` were decoded and then dropped right
      // here. See `enrichAnnot`; the list is derived from the record now.
      return enrichAnnot(a, d);
    });
    /**
     * ⚠⚠⚠ **A FAILED GEOMETRY READ IS NOT AN ORIGIN CROPBOX.** `geometry: null`
     * makes `pdfAnnotImport` skip the user→canonical matrix entirely, so every
     * imported markup lands at its raw `/Rect` coordinates — correct on an
     * origin-CropBox page, and **displaced by the CropBox origin on a cropped
     * sheet**, where it enters the scene and is written on the next save.
     * Silently wrong, which is worse than absent: the page is now reported as
     * failed and its annotations are left drawn by the renderer instead.
     *
     * ⚠ `?.` stays and `?? null` stays. A renderer that does not IMPLEMENT
     * `pageGeometry` is a missing capability, not a failed read — same
     * distinction `forms/formScan.ts` already makes on the same call.
     */
    const geometry = (await renderer.pageGeometry?.(page)) ?? null;
    const res = markupsFromAnnots(enriched, page, {
      geometry: geometry ?? null,
      newId,
      layerId,
      fallbackAuthor: "Imported",
    });
    // Ours by /NM (the normal path), or ours-rewritten-by-another-editor (an
    // annotation whose /NM a third party destroyed — see `reimportGuard`).
    // ⚠ `consumed` is deliberately NOT narrowed for a claimed orphan: the
    // payload markup already draws that shape, so the annotation's baked raster
    // copy still has to stop being drawn or it shows twice. This is the same
    // pairing the /NM path has always used.
    const rewritten = claimRewrittenAnnots(res.markups, payloadMarkups, namesInFile);
    for (const m of res.markups) if (!known.has(m.id) && !rewritten.skip.has(m.id)) found.push(m);
    reclaimed += rewritten.claimed.length;
    for (const s of res.skipped) skipped.set(s.subtype, (skipped.get(s.subtype) ?? 0) + s.count);
    for (const id of res.consumed) consumed.add(id);

    // Counts drawn with a Revu "Custom" symbol keep their real artwork.
    if (rt?.pdfBytes) {
      const withSymbols = await attachCustomCountSymbols(rt.pdfBytes, enriched, res.markups, rasterizePdf)
        .catch(() => res.markups);
      for (let i = 0; i < res.markups.length; i++) {
        const better = withSymbols[i];
        if (better && better !== res.markups[i]) {
          const at = found.indexOf(res.markups[i]);
          if (at >= 0) found[at] = better;
        }
      }
    }

    // Annotations that are ONLY a picture (Stamps) can't be modelled, but their
    // appearance can be rasterized into an image markup — which is the
    // difference between "renders but can't be touched" and a real object.
    if (rt?.pdfBytes) {
      const ap = await importAppearanceAnnots(rt.pdfBytes, enriched, page, rasterizePdf, {
        geometry: geometry ?? null,
        layerId,
        fallbackAuthor: "Imported",
      }).catch(() => ({ markups: [], consumed: [] }));
      for (const m of ap.markups) if (!known.has(m.id)) found.push(m);
      for (const id of ap.consumed) {
        consumed.add(id);
        // It is no longer "not editable" — drop it from that report.
        const st = skipped.get("Stamp");
        if (st) st > 1 ? skipped.set("Stamp", st - 1) : skipped.delete("Stamp");
      }
    }
    return found;
  };
  const { failedPages } = await importEachPage(
    pageCount,
    () => !!docRegistry.get(docId),
    importPage,
    (_page, items) => {
      useSceneStore.getState().insertMarkups(docId, items as Markup[]);
      added += items.length;
    },
  );
  // pdf.js bakes annotation appearances into the page raster, so anything we
  // just turned into a markup has to stop being drawn by the renderer or it
  // shows twice — most visibly as a FreeText appearing in its own /AP colour
  // AND in ours. Annotations we could NOT import stay visible deliberately.
  // Adopt the file's own scale if we have none. Revu records it per measurement
  // in /Measure; without it every imported takeoff renders "uncalibrated" and
  // shows no quantity, which reads as data loss even though the geometry is fine.
  if (scaleFromFile && docRegistry.get(docId)) {
    const cal = useCalibrationStore.getState().ofDoc(docId);
    if (!cal.default && !Object.keys(cal.pages ?? {}).length) {
      const unit = REAL_UNIT_BY_SYMBOL[scaleFromFile.unit.trim()];
      if (unit) {
        useCalibrationStore.getState().setDefault(docId, {
          name: "From PDF",
          scaleX: scaleFromFile.perPoint,
          scaleY: scaleFromFile.perPoint,
          isAnisotropic: false,
          unit,
          // The drawing's own fraction denominator, when it states one. Adopted
          // with the scale and for the same reason: reporting a dimension to a
          // finer precision than the sheet claims is not more accurate, it is
          // just wrong about what the drawing says.
          ...(scaleFromFile.fractionalPrecision
            ? { fractionalPrecision: scaleFromFile.fractionalPrecision }
            : {}),
        });
      }
    }
  }
  if (consumed.size && docRegistry.get(docId)) {
    renderer.hideAnnotations?.(consumed);
    bus.emit("raster:invalidated", { docId });
  }
  return { added, skipped: [...skipped].map(([subtype, count]) => ({ subtype, count })), reclaimed, failedPages };
}

/**
 * Render a one-page PDF (an extracted annotation appearance) to a data URL.
 *
 * Its own renderer instance, deliberately: the document's renderer is busy with
 * the page the user is looking at, and pdf.js will not render two things from
 * one document at once.
 */
async function rasterizePdf(
  pdf: Uint8Array,
  widthPts: number,
  heightPts: number,
  scale: number,
): Promise<string | null> {
  const r = new PdfJsRenderer();
  try {
    await r.load(pdf.buffer.slice(pdf.byteOffset, pdf.byteOffset + pdf.byteLength) as ArrayBuffer);
    const rendered = await r.renderPage(0, scale);
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(widthPts * scale));
    canvas.height = Math.max(1, Math.round(heightPts * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(rendered.bitmap, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/png");
  } catch {
    return null;
  } finally {
    r.destroy?.();
  }
}
