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
    // ⚠⚠ **A FLATTENED TAKEOFF CARRIES ITS NUMBERS, AND AN EXPORT DOES NOT.**
    // The two look inconsistent and are not: a saved round-trip PDF keeps the
    // markup live in the embedded JSON, so a baked figure would be a second
    // copy that goes stale the moment anyone recalibrates the sheet. Flattening
    // destroys that copy — the markup leaves the scene and cannot be
    // recalculated — so the ink becomes the only record of what was measured.
    // Leaving it out here produces a takeoff drawing with no quantities on it.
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
    useFlattenStore.getState().setDoc(docId, {
      bytes: beforeBytes,
      markups: toFlatten,
      pageModel: beforeModel,
      count: toFlatten.length,
    });
  } else {
    // ⚠ Stale bytes would restore the document to before an EARLIER flatten,
    // silently undoing work done in between.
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
  if (!rec) return null;

  await replaceDocumentBytes(docId, rec.bytes, {
    onLoaded: () => usePageModelStore.getState().setModel(docId, rec.pageModel),
  });
  const scene = sceneOf(useSceneStore.getState(), docId);
  // ⚠ Restored markups go FIRST, then whatever was drawn after the flatten —
  // they were underneath at the time, and reversing that would reorder the
  // sheet as a side effect of an undo.
  useSceneStore.getState().setMarkups(docId, [...rec.markups, ...scene.markups]);
  useFlattenStore.getState().clearDoc(docId);
  void ensurePageLabels(docId);
  return rec.markups.length;
}
