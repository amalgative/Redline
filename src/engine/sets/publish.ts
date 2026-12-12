import { PDFArray, PDFDocument, PDFDict, PDFName, PDFString, PDFHexString, StandardFonts } from "pdf-lib";
import { sortSetEntries, type PdfSet, type SetEntry } from "./sets";

/**
 * Sets ▸ Publish ▸ **Package** (Feature_list.md §1190) — a PDF Portfolio.
 *
 * ## ⚠⚠ Combine (§1188) is NOT here, and must not be added here
 *
 * It already exists as **`collateSet`** in `printSet.ts`: *"One PDF, sheets in
 * Set order"*, resolving each entry through the caller's reader, loading each
 * source once, and reporting every dropped sheet with a reason. `printRun.ts`
 * reaches it through `composeSetForPrint`.
 *
 * A `combineSet` was written here on 2026-08-06 and **deleted before it
 * shipped**: it was a near-duplicate of `collateSet` that additionally lacked
 * the revision filtering and the per-sheet skip reporting. It got written
 * because the C1 guard's probe was `/\bcombineSet\s*\(/` and the code calls the
 * thing `collateSet` — the same NAMING gap that filed §952 Show Caption and
 * §537 Dimmer as unbuilt (`PROJECT_STATE.md` §8.6). **A guard-verified absence
 * is an absence of the NAME, not of the behaviour.**
 *
 * Two export paths reasoning separately about one artifact has already cost this
 * branch four defects (`HANDOFF.md`, "if you touch one, grep the other"). One
 * collator, reached from both Print and Publish.
 *
 * ## What Package is, and why it is genuinely separate
 *
 * ⚠ **A Set is a list of PAGES** (`SetEntry` carries a `pageIndex`), and the two
 * verbs disagree about that on purpose. Combine works at the ENTRY level,
 * because the Set's order is the point of a Set (§1156) and half of one document
 * can sit between two pages of another. Package works at the FILE level, because
 * a portfolio of single extracted pages would defeat the reason to package
 * rather than combine — the recipient is meant to get the original documents.
 *
 * ⚠ Nothing here reads a store, the clock, or the filesystem. Callers pass
 * bytes, exactly as `exportAnnotatedPdf` does — which is what makes it testable
 * without a fixture.
 *
 * ⚠ Returns NEW bytes and never mutates an input, so a caller that fails to
 * write the result has simply not published rather than half-published.
 */

/** A source that could not be published, and why. Never thrown away silently. */
export interface PublishSkip {
  fileName: string;
  reason: string;
}

/** One whole source document to place in the portfolio. */
export interface PackageFile {
  fileName: string;
  bytes: Uint8Array;
  description?: string;
}

export interface PackageResult {
  bytes: Uint8Array;
  /** Files actually embedded. */
  fileCount: number;
  skipped: PublishSkip[];
}

/**
 * The Set's source documents, once each, **in the Set's own order**.
 *
 * ⚠⚠ **`sortSetEntries`, not `set.entries` — the same rule `collateSet` and
 * `drawingLogRows` follow, and the third view of one Set to have got it
 * wrong.** Both callers deduplicated over the storage array, so a Set whose
 * files were added out of alphabetical order listed them on the portfolio's
 * cover page in the order they were ADDED. Driven on a Set of `A-102.pdf` added
 * before `A-101.pdf`: the panel, Combine and Print Set all began with A-101 and
 * the cover page began with A-102. A portfolio's cover IS its index — the ⚠⚠ on
 * `packageSet` says so, because it is what a reader whose viewer cannot do
 * portfolios sees instead of the files.
 *
 * ⚠ Deduplicated by SOURCE, not by entry: a Set is a list of pages, and
 * packaging one file once per page it contributes would embed an 86-page
 * drawing eighty-six times. First appearance in Set order wins, so the order is
 * the order the sheets are read in.
 */
export function packageSources(set: PdfSet): SetEntry[] {
  const seen = new Map<string, SetEntry>();
  for (const e of sortSetEntries(set.entries, set.options)) {
    const key = e.path ?? `${e.docId ?? ""}:${e.fileName}`;
    if (!seen.has(key)) seen.set(key, e);
  }
  return [...seen.values()];
}

/**
 * §1190 — build a **PDF Portfolio** holding each source document whole.
 *
 * A portfolio is an ordinary PDF carrying two extra things: the files in the
 * `/Names/EmbeddedFiles` tree (which `attach` writes, and this repo's own
 * `readAttachments` can read back), and a `/Collection` dictionary in the
 * catalog that tells a viewer to present them as a portfolio rather than as
 * loose attachments.
 *
 * ⚠⚠ **The cover page is not decoration.** `/Collection` is advisory: a viewer
 * that does not implement portfolios — which includes most browser PDF viewers —
 * shows the document's PAGES instead. Without a cover that is a blank or
 * zero-page file, and the recipient concludes it is broken. The cover is what
 * that reader sees, so it names the contents.
 *
 * ⚠ pdf-lib has no portfolio API, so `/Collection` is written as a raw catalog
 * entry. `/View /D` asks for the details (list) view, which is the useful one
 * for a drawing set — a tile view of 86 identical sheet thumbnails is not.
 *
 * ⚠ Duplicate file names are RENAMED rather than dropped: an embedded-files name
 * tree keyed by name would otherwise silently keep only the last, and two
 * different drawings called `A-101.pdf` from different folders is the normal
 * case in a bid set, not an edge case.
 */
export async function packageSet(
  files: readonly PackageFile[],
  opts: { title?: string } = {},
): Promise<PackageResult> {
  const skipped: PublishSkip[] = [];
  const doc = await PDFDocument.create();
  const title = opts.title ?? "Set";

  const usable = files.filter((f) => {
    if (!f.bytes || f.bytes.length === 0) {
      skipped.push({ fileName: f.fileName, reason: "empty source" });
      return false;
    }
    return true;
  });

  // Cover page — see the ⚠⚠ above for why this is required rather than nice.
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([612, 792]);
  const draw = (text: string, y: number, size: number) =>
    page.drawText(text, { x: 56, y, size, font });
  draw(title, 700, 22);
  draw(`PDF Portfolio — ${usable.length} document${usable.length === 1 ? "" : "s"}`, 668, 12);
  draw("Open the attachments pane if your viewer does not show a portfolio.", 648, 10);
  usable.slice(0, 40).forEach((f, i) => draw(f.fileName, 616 - i * 14, 10));
  if (usable.length > 40) draw(`… and ${usable.length - 40} more`, 616 - 40 * 14, 10);

  const used = new Set<string>();
  let embedded = 0;
  for (const f of usable) {
    // Keep both copies rather than let the name tree overwrite one.
    let name = f.fileName;
    if (used.has(name)) {
      const dot = name.lastIndexOf(".");
      const stem = dot > 0 ? name.slice(0, dot) : name;
      const ext = dot > 0 ? name.slice(dot) : "";
      let n = 2;
      while (used.has(`${stem} (${n})${ext}`)) n++;
      name = `${stem} (${n})${ext}`;
    }
    used.add(name);
    try {
      await doc.attach(f.bytes, name, {
        mimeType: "application/pdf",
        ...(f.description ? { description: f.description } : {}),
      });
      embedded++;
    } catch (err) {
      skipped.push({ fileName: f.fileName, reason: `could not embed: ${err instanceof Error ? err.message : String(err)}` });
    }
  }

  // The catalog entry that makes it a portfolio rather than a PDF with files
  // stapled to it.
  doc.catalog.set(
    PDFName.of("Collection"),
    doc.context.obj({ Type: PDFName.of("Collection"), View: PDFName.of("D") }),
  );

  // ⚠ `attach` only REGISTERS an embedder — the name tree does not exist until
  // the document is flushed, which `save` does last. Sorting before this is a
  // no-op that looks like a fix.
  await doc.flush();
  sortEmbeddedFileNames(doc);
  return { bytes: await doc.save(), fileCount: embedded, skipped };
}

/**
 * Put `/Names/EmbeddedFiles/Names` into lexical order.
 *
 * ⚠⚠ **A name tree is a SORTED structure and pdf-lib does not sort it.**
 * PDF 32000-1 §7.9.6: the keys "shall be sorted in increasing order", because a
 * reader is entitled to binary-search them. `PDFEmbeddedFile.embed` pushes each
 * `[name, ref]` pair onto the array in the order it was attached, so the tree
 * came out sorted only by accident — whenever the caller happened to attach
 * alphabetically. A Set holding `A-102.pdf` before `A-101.pdf` produced a tree
 * an ordering reader may fail to find `A-101.pdf` in.
 *
 * ⚠ **This is NOT the fix for the cover page's order, and must not become it.**
 * The two answer different questions: the tree is a lookup index the format
 * defines, the cover is the Set's own order and belongs to the user
 * (`packageSources`). Sorting the tree here leaves the cover free to say what
 * the panel says.
 *
 * ⚠ Sorted by the DECODED text, not the bytes: pdf-lib writes the names as
 * UTF-16BE hex strings, so byte order would sort by the encoding rather than by
 * the name anyone reads.
 */
function sortEmbeddedFileNames(doc: PDFDocument): void {
  const names = doc.catalog.lookupMaybe(PDFName.of("Names"), PDFDict);
  const embedded = names?.lookupMaybe(PDFName.of("EmbeddedFiles"), PDFDict);
  const arr = embedded?.lookupMaybe(PDFName.of("Names"), PDFArray);
  if (!embedded || !arr || arr.size() < 4) return; // 0 or 1 entries: already sorted

  const pairs: { key: string; name: unknown; ref: unknown }[] = [];
  for (let i = 0; i + 1 < arr.size(); i += 2) {
    const name = arr.get(i);
    const key =
      name instanceof PDFHexString || name instanceof PDFString ? name.decodeText() : String(name);
    pairs.push({ key, name, ref: arr.get(i + 1) });
  }
  pairs.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  embedded.set(
    PDFName.of("Names"),
    doc.context.obj(pairs.flatMap((p) => [p.name, p.ref]) as never),
  );
}
