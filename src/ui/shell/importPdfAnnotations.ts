import { PdfJsRenderer } from "../../engine/render/PdfJsRenderer";
import { useCalibrationStore } from "../../state/calibrationStore";
import { REAL_UNIT_BY_SYMBOL } from "../../engine/measure/units";
import type { AnnotDictInfo } from "../../engine/import/annotDicts";
import { newId, type Markup } from "../../engine/scene/markup";
import { docRegistry } from "../../engine/documents/registry";
import { useSceneStore } from "../../state/sceneStore";
import { bus } from "../../ipc/bus";

/**
 * Import a document's own PDF annotations — what a sheet marked up in Revu or
 * Acrobat carries — as editable markups, in the background so opening stays
 * fast on a large set.
 *
 * `known` is the set of markup ids the embedded payload already restored.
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
  let reclaimed = 0;
  let added = 0;
  const skipped = new Map<string, number>();
  const consumed = new Set<string>();
  let scaleFromFile: AnnotDictInfo["scale"] | undefined;
  const rt = docRegistry.get(docId);
  const dicts = rt ? await readAnnotDicts(rt.pdfBytes).catch(() => new Map()) : new Map();
  const namesInFile = new Set<string>(
    [...(dicts as Map<string, AnnotDictInfo>).values()]
      .map((d) => d.nm)
      .filter((n): n is string => !!n),
  );
  const modelWindows = rt
    ? await find3DWindows(rt.pdfBytes)
        .then((w) => model3DWindowMarkups(w, { layerId: null }))
        .catch(() => [] as Markup[])
    : ([] as Markup[]);

  const importPage = async (page: number): Promise<readonly Markup[]> => {
    const found: Markup[] = [];
    for (const w of modelWindows) if (w.page === page && !known.has(w.id)) found.push(w);
    const raw = await renderer.getPageAnnotations!(page);
    if (!raw.length) return found;
    const enriched = raw.map((a) => {
      const d = a.id ? dicts.get(a.id) : undefined;
      if (d?.scale && !scaleFromFile) scaleFromFile = d.scale;
      return enrichAnnot(a, d);
    });
    const geometry = (await renderer.pageGeometry?.(page)) ?? null;
    const res = markupsFromAnnots(enriched, page, {
      geometry: geometry ?? null,
      newId,
      layerId,
      fallbackAuthor: "Imported",
    });
    const rewritten = claimRewrittenAnnots(res.markups, payloadMarkups, namesInFile);
    for (const m of res.markups) if (!known.has(m.id) && !rewritten.skip.has(m.id)) found.push(m);
    reclaimed += rewritten.claimed.length;
    for (const s of res.skipped) skipped.set(s.subtype, (skipped.get(s.subtype) ?? 0) + s.count);
    for (const id of res.consumed) consumed.add(id);

    if (rt?.pdfBytes) {
      const withSymbols = await attachCustomCountSymbols(rt.pdfBytes, enriched, res.markups, rasterizePdf)
        .catch(() => res.markups);
      const foundIndex = new Map<Markup, number>();
      for (let j = 0; j < found.length; j++) foundIndex.set(found[j]!, j);
      for (let i = 0; i < res.markups.length; i++) {
        const better = withSymbols[i];
        if (better && better !== res.markups[i]) {
          const at = foundIndex.get(res.markups[i]!);
          if (at !== undefined) {
            found[at] = better;
            foundIndex.set(better, at);
          }
        }
      }
    }

    if (rt?.pdfBytes) {
      const ap = await importAppearanceAnnots(rt.pdfBytes, enriched, page, rasterizePdf, {
        geometry: geometry ?? null,
        layerId,
        fallbackAuthor: "Imported",
      }).catch(() => ({ markups: [], consumed: [] }));
      for (const m of ap.markups) if (!known.has(m.id)) found.push(m);
      for (const id of ap.consumed) {
        consumed.add(id);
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
