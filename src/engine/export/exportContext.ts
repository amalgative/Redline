import { docRegistry } from "../documents/registry";
import { usePageModelStore, resolvePageLabel } from "../../state/pageModelStore";
import { useDocumentsStore } from "../../state/documentsStore";
import { useSettingsStore } from "../../state/settingsStore";
import { useCalibrationStore } from "../../state/calibrationStore";
import type { HeaderCtx } from "../headers/headers";

/**
 * The per-document context `exportAnnotatedPdf` needs beyond the scene itself:
 * resolved page labels, the header/footer field values, and the legend's units.
 *
 * ⚠ **Extracted from `App.tsx` so the conductor's `export.pdf` composes the
 * SAME document as Save does.** `exportAnnotatedPdf` takes an `ExportOptions`
 * object; the dangerous entries are these three, because getting them wrong
 * does not fail — it produces a PDF that opens perfectly with the page labels,
 * the header/footer or the §141 legend quietly missing or wrong. A second
 * hand-written assembly is how those diverge.
 *
 * All three read only stores and the registry: they closed over nothing in the
 * component, which is why moving them is mechanical. (`exportSourcesFor` was
 * already in `engine/documents/registry`.)
 */

/**
 * Page labels to bake, or `undefined` to leave the source document's own.
 *
 * ⚠ Returns `undefined` — not `[]` — when no page carries an edited label.
 * `[]` would mean "clear every label", silently stripping sheet numbers from a
 * document nobody had relabelled.
 *
 * ⚠⚠ **AND A FAILED READ IS NOT `[]` EITHER — THIS THREW THE SAME RESULT AWAY
 * THROUGH A DIFFERENT DOOR.** The source read carried `.catch(() => null)`, so
 * once one page WAS relabelled (which is what gets past the early return above),
 * an unreadable `/PageLabels` mapped every OTHER page to `null` — and
 * `bakePageLabels` writes exactly that. The guard above was the right rule
 * applied to one of its two cases. It now refuses instead: a rejection reaches
 * Save / Save As (`App.tsx`'s `pageLabels: await resolveExportLabels(…)` calls, each
 * inside a `try` that calls `setError`), so the user is told and no file is written.
 */
export async function resolveExportLabels(docId: string): Promise<(string | null)[] | undefined> {
  const model = usePageModelStore.getState().modelOf(docId);
  if (!model.some((e) => e.label != null && e.label !== "")) return undefined;
  const rt = docRegistry.get(docId);
  let src = rt?.pageLabels;
  if (rt && src === undefined) {
    src = await rt.renderer.pageLabels();
    rt.pageLabels = src ?? null;
  }
  return model.map((e, i) => (e.label != null && e.label !== "" ? e.label : src?.[i] ?? null));
}

/**
 * Page labels for a PAGE SUBSET — always resolved, never `undefined`.
 *
 * ⚠⚠ **`resolveExportLabels`'s early return is right for a save and wrong for a
 * subset.** "Leave the source document's own labels alone" is a sentence about a
 * document being rewritten in place; Extract Pages and Split build a NEW document
 * by copying pages, and page labels are document-level, so there is nothing left
 * to leave alone — the sheet numbers simply vanish. ✅ Measured on `:97`: a
 * three-page fixture carrying `/PageLabels` `A-101…A-103` extracted to a file
 * whose `getPageLabels()` was `null`, while its Spaces, Flags, Places and
 * stitching all arrived correctly remapped.
 *
 * ⚠ On a drawing set the label IS the sheet number, and a register that reads it
 * is the reason this matters more than it looks.
 *
 * ⚠⚠ A failed read propagates, for the reason given on `resolveExportLabels` —
 * and with less excuse here, because this function has no early return at all:
 * an unreadable `/PageLabels` produced a full-length array of `null` on every
 * Extract Pages and every Split, unconditionally.
 */
export async function resolveSubsetLabels(docId: string): Promise<(string | null)[]> {
  const model = usePageModelStore.getState().modelOf(docId);
  const rt = docRegistry.get(docId);
  let src = rt?.pageLabels;
  if (rt && src === undefined) {
    src = await rt.renderer.pageLabels();
    rt.pageLabels = src ?? null;
  }
  // An edited label wins over the source's own, which is `resolveExportLabels`'s
  // rule — the difference is only what happens when there are no edits.
  return model.map((e, i) => (e.label != null && e.label !== "" ? e.label : src?.[i] ?? null));
}

/** Units + default calibration for the §141 Dynamic Legend. */
export function legendCtxFor(docId: string) {
  const cal = useCalibrationStore.getState().ofDoc(docId);
  return {
    calibration: cal?.default ?? undefined,
    units: useSettingsStore.getState().settings.units,
  };
}

/**
 * Header/footer field values per page (§267-271).
 *
 * ⚠ `date`/`time` are stamped ONCE for the whole export, not per page — a
 * 90-sheet set must not show the clock advancing down the set.
 */
export function headerCtxFor(docId: string): (page: number) => HeaderCtx {
  const now = new Date();
  const date = now.toLocaleDateString();
  const time = now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const doc = useDocumentsStore.getState().documents.find((d) => d.id === docId);
  const sig = useSettingsStore.getState().settings.signature;
  const labels = docRegistry.get(docId)?.pageLabels ?? null;
  return (page) => ({
    page,
    pageCount: doc?.pageCount ?? 0,
    sheet: resolvePageLabel(docId, page, labels),
    file: doc?.name ?? "",
    date,
    time,
    user: sig.name || "",
    title: sig.title || "",
  });
}
