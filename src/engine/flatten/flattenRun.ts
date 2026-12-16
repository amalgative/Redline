import { docRegistry, ensurePageLabels, exportSourcesFor, replaceDocumentBytes } from "../documents/registry";
import { usePageModelStore, identityModel } from "../../state/pageModelStore";
import { useSceneStore, sceneOf } from "../../state/sceneStore";
import { useCalibrationStore } from "../../state/calibrationStore";
import { useFlattenStore } from "../../state/flattenStore";
import { useSettingsStore } from "../../state/settingsStore";
import { exportAnnotatedPdf } from "../export/exportPdf";
import { resolveExportLabels } from "../export/exportContext";
import { EMPTY_DOC_FLAGS } from "../flags/flags";
import { partitionForFlatten, type FlattenScope } from "./flatten";
import { unflattenPdfBytes } from "./flattenRecovery";

/**
 * Flatten (§295) and Unflatten (§297) as engine operations.
 *
 * ⚠ **Extracted from `App.tsx` so the conductor and the Document menu do the
 * same thing.** Both touch four stores plus the runtime in a specific order —
 * bake, reload the renderer, reset the page model, replace the scene, drop the
 * caches — and a second hand-written sequence would drift. The failure would be
 * quiet: a flatten that forgot to drop the caches leaves the OLD raster on
 * screen over the new bytes, which looks like the feature not working.
 */

export interface FlattenOutcome {
  /** Markups consumed by the bake. */
  flattened: number;
  /** Markups left editable in the scene. */
  remaining: number;
  /** Whether the pre-flatten bytes were kept so it can be reversed. */
  recoverable: boolean;
  /**
   * Markups the draw path could not bake, as `"<type> (<subject>)"`.
   *
   * ⚠⚠ **A flatten that drops a markup and says nothing reads as success**, and
   * flatten is the one operation where the evidence is gone afterwards — the
   * markup has left the scene and is not in the page either. Empty on every
   * healthy run; `flattenDocument` still reports `flattened` as the number
   * actually CONSUMED, so a caller can compare the two.
   */
  undrawable: string[];
}

/**
 * Bake the scoped markups into the page content and drop them from the scene.
 *
 * ⚠ Only `toFlatten` is drawn, and as CONTENT. The markups that stay editable
 * are still in the scene and get written on the next save; drawing them here
 * too would put every one of them on the page twice.
 */
export async function flattenDocument(
  docId: string,
  scope: FlattenScope,
  allowRecovery: boolean,
): Promise<FlattenOutcome> {
  const rt = docRegistry.get(docId);
  if (!rt) throw new Error(`Document ${docId} has no runtime — it is not open.`);
  const scene = sceneOf(useSceneStore.getState(), docId);
  const { toFlatten, remaining } = partitionForFlatten(scene.markups, scope);
  if (!toFlatten.length) {
    return { flattened: 0, remaining: remaining.length, recoverable: false, undrawable: [] };
  }

  const beforeBytes = rt.pdfBytes;
  const beforeModel = usePageModelStore.getState().modelOf(docId);
  const prevRec = useFlattenStore.getState().ofDoc(docId);

  const undrawable: string[] = [];
  const baked = await exportAnnotatedPdf(beforeBytes.slice(0), toFlatten, {
    layers: scene.layers,
    activeLayerId: scene.activeLayerId,
    calibration: useCalibrationStore.getState().ofDoc(docId),
    pageModel: beforeModel,
    sources: exportSourcesFor(docId),
    pageLabels: await resolveExportLabels(docId),
    flags: EMPTY_DOC_FLAGS,
    markupOutput: "content",
    recoverableFlatten: allowRecovery,
    payloadMarkups: remaining,
    units: useSettingsStore.getState().settings.units,
    onUndrawable: (m) => undrawable.push(`${m.type}${m.subject ? ` (${m.subject})` : ""}`),
  });
  const bytes = baked.buffer.slice(baked.byteOffset, baked.byteOffset + baked.byteLength) as ArrayBuffer;

  await replaceDocumentBytes(docId, bytes, {
    onLoaded: () => usePageModelStore.getState().setModel(docId, identityModel(rt.renderer.pageCount())),
  });
  useSceneStore.getState().setMarkups(docId, remaining);
  void ensurePageLabels(docId);

  if (allowRecovery) {
    const mergedMarkups = [...(prevRec?.markups ?? []), ...toFlatten];
    useFlattenStore.getState().setDoc(docId, {
      bytes: prevRec?.bytes ? prevRec.bytes : !prevRec ? beforeBytes : null,
      markups: mergedMarkups,
      pageModel: prevRec?.pageModel ? prevRec.pageModel : !prevRec ? beforeModel : null,
      count: mergedMarkups.length,
    });
  } else {
    useFlattenStore.getState().clearDoc(docId);
  }
  // ⚠ `flattened` counts what was CONSUMED from the scene, which is what the
  // user lost; `undrawable` is the subset that did not make it into the page.
  // They are reported separately because the difference is the whole story.
  return {
    flattened: toFlatten.length, remaining: remaining.length,
    recoverable: allowRecovery, undrawable,
  };
}

/**
 * §297 — put back exactly what the last recoverable flatten took.
 *
 * Returns the number restored, or `null` when there is nothing to restore.
 * ⚠ Null is a legitimate answer ("this document was not flattened, or was
 * flattened without recovery"), not a failure.
 */
export async function unflattenDocument(docId: string): Promise<number | null> {
  const rt = docRegistry.get(docId);
  if (!rt) throw new Error(`Document ${docId} has no runtime — it is not open.`);
  const rec = useFlattenStore.getState().ofDoc(docId);
  let restoredMarkups: typeof rec extends null ? never : NonNullable<typeof rec>["markups"];

  if (rec?.bytes && rec.pageModel) {
    await replaceDocumentBytes(docId, rec.bytes, {
      onLoaded: () => usePageModelStore.getState().setModel(docId, rec.pageModel!),
    });
    restoredMarkups = rec.markups;
  } else {
    const restored = await unflattenPdfBytes(rt.pdfBytes.slice(0));
    if (!restored) return null;
    const restoredAb = restored.bytes.buffer.slice(
      restored.bytes.byteOffset,
      restored.bytes.byteOffset + restored.bytes.byteLength,
    ) as ArrayBuffer;
    await replaceDocumentBytes(docId, restoredAb);
    restoredMarkups = restored.markups;
  }

  const scene = sceneOf(useSceneStore.getState(), docId);
  useSceneStore.getState().setMarkups(docId, [...restoredMarkups, ...scene.markups]);
  useFlattenStore.getState().clearDoc(docId);
  void ensurePageLabels(docId);
  return restoredMarkups.length;
}
