import { PdfJsRenderer } from "../render/PdfJsRenderer";
import type { OutlineNode, RenderedPage } from "../render/PdfRenderer";
import type { ThumbnailCache } from "../render/ThumbnailCache";
import type { PageRasterCache } from "./pageCache";
import { bus } from "../../ipc/bus";
import { notePdfBytesMutated } from "./unsaved";
import type { PageEntry } from "../../state/pageModelStore";
import { SELF_SOURCE } from "../../state/pageModelStore";

/**
 * Per-document imperative runtime — the heavy, non-serializable resources for an
 * open PDF (its renderer, source bytes, and a cache of rendered page rasters).
 * Kept OUT of the Zustand stores (which hold plain, serializable state) and
 * keyed by document id. Multiple documents can be open at once; each owns one
 * runtime here. Cleared when the document is closed.
 */
export interface DocRuntime {
  renderer: PdfJsRenderer;
  pdfBytes: ArrayBuffer;
  /** Rendered page rasters by 0-based page index (lazy). */
  pages: PageRasterCache | Map<number, RenderedPage>;
  /** Page sizes (PDF points) by 0-based index (lazy) — for mixed-size thumbnail
   *  layout in the Pages panel. */
  pageSizes: Map<number, { width: number; height: number }>;
  /** Document page labels (e.g. "A-1"), or null if none. `undefined` = not yet
   *  fetched. Populated once, lazily, by the Pages panel. */
  pageLabels?: string[] | null;
  /** Bookmark outline tree (dests resolved to page indices), or null if none.
   *  `undefined` = not yet fetched. Populated once, lazily, by the Bookmarks
   *  panel. */
  outline?: OutlineNode[] | null;
  /**
   * The bookmark tree has been EDITED in this session, so a save must bake it
   * as `/Outlines`.
   *
   * ⚠ Without this a save would rewrite the outline of every document it
   * touches, and our model carries only title / destination page / bold+italic —
   * a real outline's colours, actions and open-closed state would be silently
   * dropped from files nobody had edited.
   */
  outlineEdited?: boolean;
  /** Lazy small-scale page thumbnails for the Pages panel. */
  thumbnails: ThumbnailCache;
  /** External PDFs whose pages have been inserted (combine / insert-external),
   *  keyed by source id. Each keeps its own renderer (for display) + bytes (for
   *  export copyPages). "self" is NOT here — it's `renderer`/`pdfBytes` above. */
  sources?: Map<string, { renderer: PdfJsRenderer; bytes: ArrayBuffer }>;
}

const runtimes = new Map<string, DocRuntime>();

export const docRegistry = {
  get(id: string): DocRuntime | undefined {
    return runtimes.get(id);
  },
  set(id: string, rt: DocRuntime): void {
    runtimes.set(id, rt);
  },
  has(id: string): boolean {
    return runtimes.has(id);
  },
  delete(id: string): void {
    runtimes.delete(id);
  },
};

/**
 * Fetch a document's source page labels into the runtime cache if they haven't
 * been fetched yet (`pageLabels === undefined`), and resolve to them. Idempotent
 * and safe to fire-and-forget.
 *
 * ## ⚠⚠ A FAILED READ IS NOT CACHED, AND IT USED TO BE
 *
 * This said *"a failure caches `null` so it isn't retried"*, and the saving in
 * round trips cost a file. `rt.pageLabels === null` is read by
 * `export/exportContext.ts` as **"this document has no page labels"** and mapped
 * to a `null` per page, which `exportPdf.ts`'s `bakePageLabels` then WRITES. On
 * a drawing set the label is the sheet number.
 *
 * ⚠ `App.tsx`'s `finishOpen` fires this on every open (`void ensurePageLabels(id)`), so a
 * single failed read at open time poisoned the cache for the entire session, and
 * the next Save stripped the labels out of the user's own file. Cheaper to read
 * the tree twice than to cache a lie about it.
 *
 * ⚠ The rejection is still absorbed rather than propagated: two callers are
 * fire-and-forget (`finishOpen`'s `void ensurePageLabels(id)`, and `sheetLabel` in
 * `symbols/stampVars.ts`: `if (labels === undefined && docId) void ensurePageLabels(docId)`) and a throw there
 * is an unhandled rejection. `null` is the right ANSWER for them — a stamp token
 * with no label to substitute, a link import with no sheet numbers. What was
 * wrong was writing that answer down as if it were the document's.
 */
export async function ensurePageLabels(id: string): Promise<string[] | null> {
  const rt = runtimes.get(id);
  if (!rt) return null;
  if (rt.pageLabels !== undefined) return rt.pageLabels;
  let labels: string[] | null;
  try {
    labels = await rt.renderer.pageLabels();
  } catch {
    return null;
  }
  // Re-read: the doc may have closed while the fetch was in flight.
  const live = runtimes.get(id);
  if (live) live.pageLabels = labels ?? null;
  return labels ?? null;
}

/** The cached source page labels, without triggering a fetch — for the
 *  synchronous paths (stamp-token substitution). `undefined` = not fetched. */
export function cachedPageLabels(id: string | null): string[] | null | undefined {
  return id ? runtimes.get(id)?.pageLabels : null;
}

/** The renderer that draws a logical page's SOURCE — the document's own renderer
 *  for "self" pages, or an inserted external source's renderer. `undefined` for a
 *  blank page or a missing source. */
export function sourceRendererFor(rt: DocRuntime, entry: PageEntry): PdfJsRenderer | undefined {
  if (entry.blank) return undefined;
  if (entry.source === SELF_SOURCE) return rt.renderer;
  return rt.sources?.get(entry.source)?.renderer;
}

/**
 * Load an external PDF into an auxiliary renderer and register it on the doc as a
 * combine source. Returns the new source id (referenced by inserted PageEntries)
 * and its page count. The bytes are kept for export (copyPages).
 */
export async function registerAuxSource(
  docId: string,
  bytes: ArrayBuffer,
): Promise<{ sourceId: string; pageCount: number } | null> {
  const rt = runtimes.get(docId);
  if (!rt) return null;
  const renderer = new PdfJsRenderer();
  await renderer.load(bytes);
  const sourceId = crypto.randomUUID();
  if (!rt.sources) rt.sources = new Map();
  rt.sources.set(sourceId, { renderer, bytes });
  return { sourceId, pageCount: renderer.pageCount() };
}

/**
 * Sources this document has adopted from another document's clipboard, keyed
 * `originDocId:originSource`. ⚠ A memo, not a cache to be invalidated: source
 * ids are uuids and a registered aux source lives as long as its document, so
 * re-pasting the same sheets must reuse the renderer rather than load the whole
 * origin PDF again.
 */
const adopted = new Map<string, Map<string, string>>();

/**
 * Make `originSource` of `originDocId` resolvable inside `targetDocId`, and
 * return the source id to use there.
 *
 * ⚠⚠ **This is what stops a cross-document Paste Pages from silently pasting
 * the WRONG SHEET.** A copied page carries `source: "self"`, and `self` resolves
 * against whichever document is asking — so page 4 of drawing A pasted into
 * drawing B would quietly render as page 4 of B, wearing A's label and A's
 * markups, with no error anywhere. Registering A's bytes as an aux source of B
 * makes the reference mean what it said.
 *
 * Returns null when the origin document is gone (closed since the copy) or the
 * named source is not one of its own — the caller must refuse the paste rather
 * than insert an entry nothing can draw.
 */
export async function adoptSource(
  targetDocId: string,
  originDocId: string,
  originSource: string,
): Promise<string | null> {
  if (targetDocId === originDocId) return originSource;
  const key = `${originDocId}:${originSource}`;
  const memo = adopted.get(targetDocId);
  const hit = memo?.get(key);
  // ⚠ Confirm the memoized id is still registered: `replaceDocumentBytes` and a
  // reopened document both rebuild the runtime, and a stale id would resolve to
  // nothing while looking like a cache hit.
  if (hit && runtimes.get(targetDocId)?.sources?.has(hit)) return hit;

  const origin = runtimes.get(originDocId);
  if (!origin) return null;
  const bytes = originSource === SELF_SOURCE ? origin.pdfBytes : origin.sources?.get(originSource)?.bytes;
  if (!bytes) return null;

  const reg = await registerAuxSource(targetDocId, bytes);
  if (!reg) return null;
  if (!adopted.has(targetDocId)) adopted.set(targetDocId, new Map());
  adopted.get(targetDocId)!.set(key, reg.sourceId);
  return reg.sourceId;
}

/** Source bytes for export (self + every registered aux source). */
export function exportSourcesFor(docId: string): Record<string, ArrayBuffer> {
  const rt = runtimes.get(docId);
  const out: Record<string, ArrayBuffer> = {};
  if (rt?.sources) for (const [id, s] of rt.sources) out[id] = s.bytes;
  return out;
}

/**
 * Drop a document's per-logical-index render caches (page rasters, page sizes,
 * thumbnails) after a page-order-model mutation — a logical page now resolves to
 * a different source/rotation — then notify viewports + the Pages panel to
 * re-render. Called by the page commands (reorder/insert/delete/rotate).
 */
export function invalidatePageCaches(docId: string): void {
  const rt = runtimes.get(docId);
  if (rt) {
    rt.pages.clear();
    rt.pageSizes.clear();
    rt.thumbnails.clear();
  }
  bus.emit("pages:changed", { docId });
}

/**
 * Swap the open document's PDF BYTES — the one way to do it.
 *
 * Reloads the renderer off the new bytes, drops the caches built from the old
 * ones, and NOTIFIES. Used by every writer that rewrites the file in memory:
 * properties, attachments, form fields, flatten and unflatten.
 *
 * ⚠⚠ **The notification is the point, and it is the same defect `editOutline`
 * fixed for the outline.** `pdfBytes` sits on the imperative `docRegistry`, not
 * in a store, so assigning it re-renders NOTHING. Every panel that reads it —
 * File Properties, File Attachments, Forms — refreshed only when *it* made the
 * write. Measured on `BB_test.pdf`: `document.setProperties` dispatched from the
 * conductor put "STALE PANEL PROBE" in the document (`document.getProperties`
 * agreed) while the panel went on showing the old title and author, and
 * `form.addField` added `ProbeField` while the Forms panel still read "No form
 * fields on this page." Since §H1.8 the AI, the MCP bridge and Action Wizard
 * macros all dispatch those actions, so each one reads as *"the assistant did
 * nothing"* — with no error anywhere and every gate green.
 *
 * ⚠ `pages:changed` was already emitted at all eight sites (via
 * `invalidatePageCaches`) and did NOT fix this: it means "the RASTERS are
 * stale", the panels above subscribe to nothing, and widening its meaning would
 * make a page reorder re-parse a 59 MB file for metadata that cannot have
 * changed. The bytes get their own event.
 *
 * ⚠ Emitted HERE rather than at each call site, so a writer added later cannot
 * forget it — the same reason `editOutline` emits `bookmarks:changed` itself.
 * `sourceHygiene.test.ts` fails the build if anything assigns `pdfBytes`
 * outside this file.
 *
 * ⚠ `renderer.load` copies the buffer internally (pdf.js may detach what it is
 * given), so callers keep theirs and no `.slice(0)` is needed here.
 */
export async function replaceDocumentBytes(
  docId: string,
  bytes: ArrayBuffer,
  opts?: { onLoaded?: () => void },
): Promise<void> {
  const rt = runtimes.get(docId);
  if (!rt) throw new Error(`Document ${docId} has no runtime — it is not open.`);
  await rt.renderer.load(bytes);
  rt.pdfBytes = bytes;
  rt.pageLabels = undefined;
  opts?.onLoaded?.();
  invalidatePageCaches(docId);
  notePdfBytesMutated(docId);
  bus.emit("document:bytesChanged", { docId });
}
