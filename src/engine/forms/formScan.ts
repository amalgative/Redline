import { docRegistry, sourceRendererFor } from "../documents/registry";
import { resolvePageEntry } from "../../state/pageModelStore";
import { readFormFields, type FormField } from "./forms";

/**
 * Every form field on a document's pages, in page order.
 *
 * ⚠ **Extracted from `FormsPanel.tsx` so the conductor reads the same fields
 * the panel shows.** Two details make a hand-written second scan wrong in ways
 * that still return plausible data:
 *
 *  - widget rects are in PDF USER space, so without each page's own geometry a
 *    cropped or rotated sheet reports every field in the wrong place (trap 3);
 *  - a LOGICAL page must be resolved through the page model to its source
 *    sheet, or a reordered or combined document reads the wrong page's widgets.
 *
 * An unreadable page contributes no fields rather than emptying the list, and a
 * synthesized blank sheet has no source page so no widgets.
 */
export async function scanFormFields(docId: string, pages: number[]): Promise<FormField[]> {
  const rt = docRegistry.get(docId);
  if (!rt) return [];
  const out: FormField[] = [];
  for (const logical of pages) {
    const entry = resolvePageEntry(docId, logical);
    if (entry?.blank) continue;
    const renderer = (entry && sourceRendererFor(rt, entry)) || rt.renderer;
    const source = entry?.sourceIndex ?? logical;
    try {
      const annots = (await renderer.getPageAnnotations?.(source)) ?? [];
      if (!annots.length) continue;
      const geometry = (await renderer.pageGeometry?.(source)) ?? null;
      out.push(
        ...readFormFields(annots, logical, geometry ?? { box: { x0: 0, y0: 0, x1: 0, y1: 0 }, rotate: 0 }),
      );
    } catch {
      // An unreadable page contributes no fields rather than emptying the list.
    }
  }
  return out;
}
