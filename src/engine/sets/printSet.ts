import { PDFArray, PDFDocument, PDFName } from "pdf-lib";
import { analyseRevisions } from "./revisions";
import { sortSetEntries, type PdfSet, type SetEntry } from "./sets";

/**
 * Print Set (§1194) — collate a Set's sheets into one document, in Set order.
 *
 * ⚠ §1194 is one sentence (*"Select a print option to print the Set. See
 * Printing a Set for more information"*) and **the section it points at does not
 * exist in `Feature_list.md`** — that cross-reference is the whole spec. What is
 * built here is therefore derived from what a Set IS, and the derivations are
 * spelled out rather than left implicit.
 *
 * ⚠⚠ **THE OUTPUT IS ONE DOCUMENT, NOT ONE JOB PER FILE, and that is the point
 * of "print the Set" rather than "print these files".** A Set's order
 * interleaves sheets from many PDFs — A-101 from one file, A-102 from another —
 * and printing file by file would emit them grouped by source, which is not the
 * order anyone asked for and not the order the sheets are read in. Collating
 * first is what makes the printed stack match the panel.
 *
 * ⚠ Collating only; the composed PDF then goes through `print/compose.ts` like
 * anything else, so scaling, tiling, banners and the 1:1 default are the same
 * code the Print dialog uses. A second print path for Sets would be a second
 * place for `actual` to quietly become `fit`.
 */

export interface PrintSetOptions {
  /**
   * ⚠⚠ **FALSE BY DEFAULT — THE EXACT OPPOSITE OF `drawingLogRows`, AND THE
   * OPPOSITE IS DELIBERATE.** The drawing log defaults `includeSuperseded` to
   * TRUE because a log documents *what exists*, and one that silently dropped
   * superseded sheets would answer "what is current" while looking like it
   * answered "what exists".
   *
   * A PRINTED SET IS NOT A RECORD, IT IS AN INSTRUCTION. It is what somebody
   * builds from. Handing a contractor a superseded sheet stapled next to the
   * revision that replaced it is a site error waiting to happen, and paper
   * carries no revision filter to switch back on. So the same field name gets
   * the opposite default, for a reason neither module can infer from the other
   * — which is why both say so in full.
   */
  includeSuperseded: boolean;
}

export const DEFAULT_PRINT_SET_OPTIONS: PrintSetOptions = {
  includeSuperseded: false,
};

/** Why a sheet the Set lists is not in the printed stack. */
export interface SkippedSheet {
  label: string;
  reason: "superseded" | "unreadable" | "missing-page";
  detail?: string;
}

export interface CollatedSet {
  /** One PDF, sheets in Set order. Empty when nothing was printable. */
  bytes: Uint8Array;
  /** The entries that made it in, in output order. */
  printed: SetEntry[];
  /**
   * Everything the Set lists that did NOT make it, and why.
   *
   * ⚠⚠ **Never silent.** A printed set is checked by counting sheets against
   * the index, so a stack that is quietly two short is a stack somebody builds
   * from believing it is complete. A superseded sheet being dropped is the
   * NORMAL case and still gets a row — "printed 40 of 43, 3 superseded" is the
   * sentence that makes the default safe to have.
   */
  skipped: SkippedSheet[];
}

/** A sheet's display name for a report line. */
function labelOf(e: SetEntry): string {
  return e.pageLabel || e.sheetName || `${e.fileName} p${e.pageIndex + 1}`;
}

/**
 * Collate a Set into one PDF, in the Set's own sort order.
 *
 * `read` resolves an entry's source bytes — by path in the app, from a fixture
 * in a test. It is injected rather than imported so this module touches no
 * filesystem and no store, which is what lets the ordering and the exclusion
 * rules be gated without either.
 *
 * ⚠ A file is read ONCE however many sheets it contributes. A drawing set is
 * routinely one 60 MB PDF per discipline, and re-reading it per sheet turns a
 * 90-sheet print into 90 loads of the same bytes.
 */
export async function collateSet(
  set: PdfSet,
  read: (entry: SetEntry) => Promise<Uint8Array | null>,
  options: Partial<PrintSetOptions> = {},
): Promise<CollatedSet> {
  const opt = { ...DEFAULT_PRINT_SET_OPTIONS, ...options };
  // ⚠ The Set's OWN order, not the array order — `entries` is storage, and the
  // panel shows `sortSetEntries`. A printed stack that disagreed with the panel
  // would be right about nothing anybody could check.
  const ordered = sortSetEntries(set.entries, set.options);
  const revisions = analyseRevisions(set.entries, set.options.revisions);

  const out = await PDFDocument.create();
  const printed: SetEntry[] = [];
  const skipped: SkippedSheet[] = [];
  /** Loaded source documents by path, so each file is read once. */
  const loaded = new Map<string, PDFDocument | null>();

  for (const e of ordered) {
    const info = revisions.get(e);
    if (info && !info.isCurrent && !opt.includeSuperseded) {
      skipped.push({ label: labelOf(e), reason: "superseded", detail: info.revision || undefined });
      continue;
    }

    const key = e.path ?? `${e.docId ?? ""}:${e.fileName}`;
    if (!loaded.has(key)) {
      try {
        const bytes = await read(e);
        loaded.set(key, bytes ? await PDFDocument.load(bytes) : null);
      } catch {
        loaded.set(key, null);
      }
    }
    const src = loaded.get(key) ?? null;
    if (!src) {
      // ⚠ Reported per SHEET, not per file: the index lists sheets, and "A-203
      // is missing" is actionable where "one file failed" is not.
      skipped.push({ label: labelOf(e), reason: "unreadable", detail: e.fileName });
      continue;
    }
    if (e.pageIndex < 0 || e.pageIndex >= src.getPageCount()) {
      skipped.push({ label: labelOf(e), reason: "missing-page", detail: e.fileName });
      continue;
    }

    const [page] = await out.copyPages(src, [e.pageIndex]);
    out.addPage(page);
    printed.push(e);
  }

  // ⚠ An empty document cannot be saved usefully and must not look like a
  // successful collation — the caller checks `printed.length`.
  if (!printed.length) return { bytes: new Uint8Array(), printed, skipped };
  return { bytes: await out.save(), printed, skipped };
}

/**
 * The report line a Set print shows before or after running.
 *
 * ⚠ It names the superseded count separately, because that is the one exclusion
 * the user chose by default rather than hit by accident.
 */
export function describeCollation(r: CollatedSet): string {
  const total = r.printed.length + r.skipped.length;
  const bits: string[] = [`${r.printed.length} of ${total} sheet${total === 1 ? "" : "s"}`];
  const by = (reason: SkippedSheet["reason"]) => r.skipped.filter((s) => s.reason === reason).length;
  const sup = by("superseded");
  const bad = by("unreadable") + by("missing-page");
  if (sup) bits.push(`${sup} superseded`);
  if (bad) bits.push(`${bad} unreadable`);
  return bits.join(" · ");
}

/**
 * pdf-lib refuses to copy a page with no `/Contents`, and it fails the whole
 * document rather than the page.
 *
 * ⚠ Exported so a caller can patch source bytes before handing them in — the
 * same guard `compose.ts` carries, needed here for the same reason:
 * `BB_test.pdf` is real Bluebeam output and is contentless on all four
 * pages.
 */
export async function patchContentless(bytes: Uint8Array): Promise<Uint8Array> {
  const src = await PDFDocument.load(bytes);
  let patched = 0;
  for (const p of src.getPages()) {
    if (!p.node.get(PDFName.of("Contents"))) {
      p.node.set(PDFName.of("Contents"), PDFArray.withContext(src.context));
      patched++;
    }
  }
  return patched ? await src.save() : bytes;
}
