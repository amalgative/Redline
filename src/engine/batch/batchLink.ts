import { PDFArray, PDFDocument, PDFName } from "pdf-lib";
import { pdfAscii, pdfText } from "../pdfText";

/**
 * Batch Link (Feature_list.md §378).
 *
 * "automatically creates navigational hyperlinks within a specified group of
 * documents based on user-defined criteria."
 *
 * The criterion that matters on a drawing set is the SHEET NUMBER: a detail
 * callout reading `A-501` should take you to sheet A-501, wherever in the issue
 * that sheet lives. Doing it by hand across eighty sheets is the reason this
 * exists.
 *
 * ⚠ **The links are cross-FILE**, so they are `/GoToR` (remote go-to) with a
 * filespec, not `/GoTo`. A Set is deliberately not merged into one document
 * (§1156), so a link between two of its sheets has to name the other file.
 *
 * ⚠ **This module never guesses at a sheet number's SHAPE.** It matches only
 * against numbers the group actually contains, which is what keeps a drawing
 * full of `DETAIL.A`, `REV.03` and `M2.1` from sprouting links to nothing — the
 * same conservatism `urlLinks.ts` applies to bare hostnames, and for the same
 * reason: a false positive is an invisible clickable region that navigates away
 * when you try to select the text under it.
 */

/** One sheet in the group, and where it lives. */
export interface SheetRef {
  /** The sheet number, e.g. "A-101". Compared case-insensitively. */
  sheet: string;
  /** File name as it will appear in the `/GoToR` filespec. */
  file: string;
  /** 0-based page within that file. */
  page: number;
}

/** A positioned piece of text on a page, as pdf.js reports it. */
export interface TextPiece {
  text: string;
  /** PDF user-space rect. */
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LinkHit {
  /** Page the link rect sits on. */
  page: number;
  rect: { x: number; y: number; width: number; height: number };
  target: SheetRef;
}

/**
 * Build the sheet index for a group.
 *
 * ⚠ A sheet number appearing twice — two revisions of A-101 in the same run —
 * keeps the FIRST and reports nothing, because a link has one destination and
 * silently picking the later file would send readers to a revision they may not
 * have meant. The caller decides whether to filter revisions first; the Sets
 * revision filter exists for exactly that.
 */
export function buildSheetIndex(sheets: readonly SheetRef[]): Map<string, SheetRef> {
  const index = new Map<string, SheetRef>();
  for (const s of sheets) {
    const key = s.sheet.trim().toUpperCase();
    if (!key || index.has(key)) continue;
    index.set(key, s);
  }
  return index;
}

/** Strip the punctuation a callout bubble puts around a sheet number. */
const clean = (s: string): string => s.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, "").toUpperCase();

/**
 * Find references to other sheets in one page's text.
 *
 * ⚠ Matches whole PIECES only, not substrings. pdf.js hands back positioned
 * runs, and a rect can only be drawn around a run we have coordinates for —
 * linking part of a run would put the clickable area over the wrong characters.
 *
 * ⚠ A sheet never links to ITSELF. The reference on A-101 to "A-101" is a title
 * block, and a link that reloads the page you are on is noise.
 */
export function findSheetReferences(
  pieces: readonly TextPiece[],
  page: number,
  index: ReadonlyMap<string, SheetRef>,
  self: { file: string; sheet: string },
): LinkHit[] {
  const out: LinkHit[] = [];
  const selfSheet = self.sheet.trim().toUpperCase();
  for (const p of pieces) {
    const key = clean(p.text);
    if (!key || key === selfSheet) continue;
    const target = index.get(key);
    if (!target) continue;
    // A reference to another page of the SAME file is still worth linking —
    // a multi-sheet issue is one file — but a self-reference is not.
    if (target.file === self.file && target.page === page) continue;
    if (p.width <= 0 || p.height <= 0) continue;
    out.push({ page, rect: { x: p.x, y: p.y, width: p.width, height: p.height }, target });
  }
  return out;
}

/**
 * Write the links into one file.
 *
 * ⚠ Existing annotations are KEPT. A drawing arrives with markups and other
 * links on it, and a tool asked to add navigation that removed someone's
 * comments would be the worst class of interop bug — the same rule R5 states for
 * the PDF path.
 *
 * ⚠ A link within the same file is written as `/GoTo`, not `/GoToR` pointing at
 * itself: a viewer following a remote go-to to the document it is already
 * showing may reopen it, losing the reader's place.
 */
export async function writeSheetLinks(
  bytes: Uint8Array,
  hits: readonly LinkHit[],
  selfFile: string,
): Promise<{ bytes: Uint8Array; written: number }> {
  if (!hits.length) return { bytes, written: 0 };
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const pages = doc.getPages();
  let written = 0;

  for (const hit of hits) {
    const page = pages[hit.page];
    if (!page) continue;
    const { x, y, width, height } = hit.rect;

    const action =
      hit.target.file === selfFile
        ? doc.context.obj({
            S: "GoTo",
            D: doc.context.obj([pages[hit.target.page]?.ref ?? page.ref, PDFName.of("XYZ"), null, null, null]),
          })
        : doc.context.obj({
            S: "GoToR",
            F: doc.context.obj({ Type: "Filespec", F: pdfAscii(hit.target.file.replace(/[^\x20-\x7e]/g, "_")), UF: pdfText(hit.target.file) }),
            // A remote destination is a PAGE INDEX, not a ref — the other file's
            // objects are not in this document's table.
            D: doc.context.obj([hit.target.page, PDFName.of("XYZ"), null, null, null]),
          });

    const annot = doc.context.obj({
      Type: "Annot",
      Subtype: "Link",
      Rect: [x, y, x + width, y + height],
      // No visible border: a drawing is dense, and a box around every sheet
      // reference would read as markup.
      Border: doc.context.obj([0, 0, 0]),
      A: action,
    });
    const ref = doc.context.register(annot);
    const existing = page.node.Annots();
    if (existing instanceof PDFArray) existing.push(ref);
    else page.node.set(PDFName.of("Annots"), doc.context.obj([ref]));
    written++;
  }
  return { bytes: await doc.save(), written };
}
