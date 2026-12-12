import { docRegistry, sourceRendererFor } from "../documents/registry";
import { resolvePageEntry } from "../../state/pageModelStore";
import type { PdfBox, Quarter } from "./pageTransform";
import type { PageSpace } from "./xfdf";
import type { Markup } from "../scene/markup";

/**
 * Per-page CropBox + /Rotate for the pages a set of markups touches.
 *
 * ⚠ **XFDF geometry is PDF USER space, canonical geometry is not** (trap 3:
 * canonical is Y-up anchored at the CropBox). Without this mapping an export
 * still produces a well-formed XFDF file — it is just in the wrong place on any
 * page with a non-origin CropBox or a /Rotate, which is most real drawings and
 * none of the simple PDFs you would write a test with.
 *
 * ⚠ **Extracted from `App.tsx`, where it was module-level.** The conductor's
 * `export.xfdf` needs exactly this, and reimplementing it there would mean two
 * definitions of "where is this page's origin" — the failure mode being a
 * sidecar that opens fine in Revu with every annotation offset.
 *
 * A page that is blank (synthesized) or unreadable falls back to identity,
 * which is correct for the former and the only option for the latter.
 */
export async function buildPageSpace(docId: string, markups: Markup[]): Promise<PageSpace> {
  const rt = docRegistry.get(docId);
  const geo = new Map<number, { box: PdfBox; rotate: Quarter }>();
  if (rt) {
    for (const page of new Set(markups.map((m) => m.page))) {
      const entry = resolvePageEntry(docId, page);
      if (entry?.blank) continue; // synthesized sheet: canonical == user space
      const renderer = (entry && sourceRendererFor(rt, entry)) || rt.renderer;
      if (!renderer.pageGeometry) continue;
      try {
        geo.set(page, await renderer.pageGeometry(entry?.sourceIndex ?? page));
      } catch {
        /* unreadable page — fall back to identity for it */
      }
    }
  }
  return (page: number) => geo.get(page) ?? null;
}
