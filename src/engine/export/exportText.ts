import { docRegistry, sourceRendererFor } from "../documents/registry";
import { resolvePageEntry, resolvePageLabel } from "../../state/pageModelStore";

/**
 * Export a document's text (Feature_list.md F13,
 * `Menu ▸ File ▸ Export ▸ Text / HTML`).
 *
 * ⚠⚠ **This exports the CONTENT LAYER's text, and cannot export what is not
 * there.** A scanned drawing with no text layer produces empty pages — which is
 * the correct answer, and the caller must be able to tell it apart from a
 * failure. `pagesWithText` in the result is what says which.
 *
 * ⚠ Pages are addressed LOGICALLY and resolved through the page model, so a
 * reordered or inserted document exports in the order the reader sees, from the
 * right source page. Reading `renderer.getPageText(i)` with a logical `i` would
 * be correct only for an untouched document — the bug `resolvePageEntry` exists
 * to prevent, and the one `rasterizeSheets` already avoids.
 */

export type TextExportFormat = "txt" | "html";

export interface TextExportOptions {
  format: TextExportFormat;
  /** Heading for the HTML document; ignored for plain text. */
  title?: string;
  /** Source page labels, so sheets are named rather than numbered. */
  sourceLabels?: readonly (string | null)[] | null;
}

export interface TextExportResult {
  text: string;
  /** How many of the requested pages actually carried any text. */
  pagesWithText: number;
  /** Every page asked for, in order, with what it yielded. */
  pages: { page: number; label: string; chars: number }[];
}

/** Escape for HTML text content. ⚠ `&` first, or the others are double-escaped. */
const esc = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Extract the text of `pages` (logical indices) in reading order. */
export async function exportPagesAsText(
  docId: string,
  pages: readonly number[],
  opts: TextExportOptions,
): Promise<TextExportResult> {
  const rt = docRegistry.get(docId);
  // ⚠ Sorted and deduplicated — a range like "3,1-2,3" must not emit a page twice.
  const idx = [...new Set(pages)].sort((a, b) => a - b);
  const collected: { page: number; label: string; chars: number; text: string }[] = [];

  for (const page of idx) {
    const label = resolvePageLabel(docId, page, opts.sourceLabels ?? rt?.pageLabels);
    const entry = resolvePageEntry(docId, page);
    let text = "";
    // A synthesized blank sheet has no source and therefore no text.
    if (rt && !entry?.blank) {
      const renderer = sourceRendererFor(rt, entry ?? { source: "self", sourceIndex: page, rotate: 0, id: "" });
      try {
        text = (await renderer?.getPageText(entry?.sourceIndex ?? page)) ?? "";
      } catch {
        // ⚠ An unreadable page yields "" and is COUNTED as textless rather than
        // aborting the export: one bad sheet in a bid set must not cost the
        // other two hundred.
        text = "";
      }
    }
    collected.push({ page, label, chars: text.length, text });
  }

  const pagesWithText = collected.filter((p) => p.chars > 0).length;
  const meta = collected.map(({ page, label, chars }) => ({ page, label, chars }));

  if (opts.format === "html") {
    const title = esc(opts.title ?? "Document text");
    const body = collected
      .map(
        (p) =>
          `<section class="sheet">\n<h2>${esc(p.label)}</h2>\n<p>${
            p.text ? esc(p.text) : "<em>No text layer on this sheet.</em>"
          }</p>\n</section>`,
      )
      .join("\n");
    /**
     * ⚠ A minimal, self-contained document — no external stylesheet, no script.
     * An export that needed a network fetch to render would be useless the
     * moment it left the machine, which is the whole point of exporting it.
     */
    const text = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<title>${title}</title>
<style>
  body { font: 14px/1.5 system-ui, sans-serif; margin: 2rem auto; max-width: 46rem; }
  h1 { font-size: 1.4rem; }
  h2 { font-size: 1rem; color: #555; margin: 2rem 0 0.25rem; }
  .sheet + .sheet { border-top: 1px solid #ddd; padding-top: 0.5rem; }
  p { white-space: pre-wrap; }
</style>
<h1>${title}</h1>
${body}
</html>
`;
    return { text, pagesWithText, pages: meta };
  }

  /**
   * ⚠ Each sheet is announced by its LABEL, and a sheet with no text says so
   * rather than contributing a blank gap. A run of empty pages in a plain-text
   * export is indistinguishable from an export that stopped early.
   */
  const text = collected
    .map((p) => `--- ${p.label} ---\n${p.text || "(no text layer on this sheet)"}`)
    .join("\n\n");
  return { text, pagesWithText, pages: meta };
}

/**
 * One sentence about what a text export found.
 *
 * ⚠⚠ **"12 pages exported" is true for a scanned set that yielded nothing.**
 * A drawing set with no text layer is the ordinary case in this industry, and a
 * user who exports one needs to be told it was empty — not left to open the file
 * and wonder whether the export broke.
 */
export function describeTextExport(r: TextExportResult): string {
  const n = r.pages.length;
  if (!n) return "nothing to export";
  if (r.pagesWithText === 0) {
    return `${n} page${n === 1 ? "" : "s"}, none of which carry a text layer — the result is empty`;
  }
  const suffix = r.pagesWithText < n ? `, ${n - r.pagesWithText} with no text layer` : "";
  return `${r.pagesWithText} of ${n} page${n === 1 ? "" : "s"} carry text${suffix}`;
}
