import { docRegistry, ensurePageLabels } from "../documents/registry";
import { newId } from "../scene/markup";
import { useLinksStore } from "../../state/linksStore";
import { EMPTY_DOC_LINKS, type DocLinks, type Hyperlink } from "./links";
import { importPageLinks, mergeImported, type ImportedLinks, type RawLinkAnnot } from "./importLinks";
import {
  parseMulticoreLink, resolveSheetTarget, sheetIndex, targetContext,
  type MulticoreTarget,
} from "./sheetLinks";

/**
 * Import a document's own `/Link` annotations into the Links panel, on open.
 *
 * The read half of §1730. `importLinks.ts` does the per-page conversion; this
 * drives it across the document and merges the result into `linksStore`.
 *
 * ⚠⚠ **IDEMPOTENT BY CONSTRUCTION, and it has to be.** This runs every time a
 * document opens, and a saved `.amed` already carries the links from last time.
 * Appending would add another 463 hyperlinks to `FHES_Bid_Set_Drawings.pdf` on
 * every reopen. So the merge REPLACES every `fromPdf` hyperlink and leaves
 * user-authored ones alone — {@link mergeDocLinks} is that rule, separated out
 * so it can be tested without a document.
 */

export interface DocImportResult extends ImportedLinks {
  /** Pages actually scanned. */
  pages: number;
}

/**
 * Replace the imported links, keep the authored ones.
 *
 * ⚠ The ORDER matters for the panel: authored links first, imported after, so
 * a user's own links do not get shuffled every time a reimport runs.
 */
export function mergeDocLinks(existing: DocLinks, imported: readonly Hyperlink[]): DocLinks {
  const authored = existing.hyperlinks.filter((h) => !h.fromPdf);
  return {
    places: existing.places,
    hyperlinks: [...authored, ...imported],
  };
}

/**
 * Read every page's `/Link` annotations and merge them into the store.
 *
 * ⚠ Yields between pages. A 86-page set takes ~850 ms to scan, and doing it in
 * one synchronous burst on open would stall the first paint of the document the
 * user just asked for. The links appear a moment after the sheet does, which is
 * the right trade — nobody clicks a keynote in the first second.
 */
export async function importDocumentLinks(docId: string): Promise<DocImportResult | null> {
  const rt = docRegistry.get(docId);
  if (!rt) return null;

  const pageCount = rt.renderer.pageCount();
  const parts: ImportedLinks[] = [];

  // ⚠⚠ **Two passes over ONE fetch.** A `MULTICORELINK:` reference cannot be
  // resolved from the page it sits on: it needs every sheet's label, and it
  // needs every OTHER target in the file to tell a real tail from a shared one
  // (`sheetLinks.targetContext` — "C-300" is the tail of three different index
  // rows). So the annotations are collected first and converted after. Fetching
  // them twice instead would double the scan of an 86-page set for nothing.
  const scanned: { page: number; annots: RawLinkAnnot[]; geometry: Awaited<ReturnType<typeof rt.renderer.pageGeometry>> }[] = [];
  for (let p = 0; p < pageCount; p++) {
    const annots = (await rt.renderer.getPageAnnotations(p)) as unknown as RawLinkAnnot[];
    // ⚠ Skip the geometry work entirely on the (many) pages with no links —
    // most sheets in a set have none, and `pageGeometry` is not free.
    if (!annots.some((a) => a.subtype === "Link")) continue;
    scanned.push({ page: p, annots, geometry: await rt.renderer.pageGeometry(p) });
    // Let the UI breathe between sheets.
    await new Promise((r) => setTimeout(r, 0));
  }

  const labels = await ensurePageLabels(docId);
  // ⚠ No page labels, no sheet resolution — and that is the honest outcome
  // rather than a fallback to page numbers. `MULTICORELINK:C-310` means a SHEET;
  // guessing that it means page 310 would navigate somewhere real and wrong.
  const sheets = labels?.length ? sheetIndex(labels) : null;
  let followSheetLink: ((url: string) => ReturnType<typeof resolveSheetTarget> | null) | undefined;
  if (sheets) {
    const parsed = new Map<string, MulticoreTarget>();
    for (const s of scanned) {
      for (const a of s.annots) {
        const u = typeof a.unsafeUrl === "string" ? a.unsafeUrl : "";
        if (!u || parsed.has(u)) continue;
        const t = parseMulticoreLink(u);
        if (t) parsed.set(u, t);
      }
    }
    if (parsed.size) {
      const ctx = targetContext([...parsed.values()]);
      followSheetLink = (url) => {
        const t = parsed.get(url) ?? parseMulticoreLink(url);
        return t ? resolveSheetTarget(t, sheets, ctx) : null;
      };
    }
  }

  for (const s of scanned) {
    parts.push(
      await importPageLinks(
        {
          page: s.page,
          annotations: s.annots,
          geometry: s.geometry,
          resolveDest: (dest) => rt.renderer.resolveDestination(dest),
          followSheetLink,
        },
        newId,
      ),
    );
  }

  const result = mergeImported(parts);
  // ⚠ Mark them BEFORE they reach the store, or the next open cannot tell them
  // from links the user drew and will duplicate the whole set.
  const marked = result.hyperlinks.map((h) => ({ ...h, fromPdf: true }));

  const store = useLinksStore.getState();
  const existing = store.ofDoc(docId) ?? EMPTY_DOC_LINKS;
  store.setDoc(docId, mergeDocLinks(existing, marked));

  return { ...result, hyperlinks: marked, pages: pageCount };
}
