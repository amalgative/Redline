import { PDFDocument } from "pdf-lib";
import { mapRect, normalizeQuarter, userToCanonical } from "../export/pageTransform";
import { readSignatures } from "./signatures";
import type { DocusignSignerRequest, DocusignTabRequest } from "../../ipc/commands";

/**
 * Turn the document's signature FIELDS into DocuSign tabs — `spec_hard.md` §H6b.
 *
 * ## THE IDEA, AND IT REUSES SOMETHING THAT ALREADY SHIPS
 *
 * `Feature_list.md:732` *Add Signature Field* already lets a user drag the box
 * where a signature belongs. **That box is the tab.** So "send this out for
 * signature" needs no new placement gesture: put the fields where the signature
 * blocks go, name who signs each, send.
 *
 * ## ⚠⚠⚠ THE TAB ANCHORS AT THE FIELD'S TOP-LEFT, WHICH IS `y1`, NOT `y0`
 *
 * A PDF `/Rect` is `[x0, y0, x1, y1]` with **Y up**, so its top edge is `y1`.
 * A DocuSign tab positions from its own **top-left** with **Y down**. Passing
 * `y0` — the natural-looking choice, and the bottom edge — hangs every
 * signature block BELOW the box the user drew, by the height of that box. On a
 * title-block signature strip that is the difference between sitting in the
 * block and sitting across the sheet border.
 *
 * ⚠ The flip itself is NOT done here. This hands over canonical coordinates and
 * the CropBox, and `docusign/envelope.rs` does the arithmetic once, where it is
 * tested against a trimmed sheet.
 *
 * ## ⚠⚠ THE CROPBOX, NOT THE MEDIABOX
 *
 * An architectural sheet routinely has them differing. `getCropBox()` is what is
 * read, and its ORIGIN travels too — a trimmed sheet's CropBox does not start at
 * (0,0), and dropping the origin puts every tab out by that offset.
 */

/** Who signs which field. */
export interface FieldAssignment {
  /** The signature field's name, as `readSignatures` reports it. */
  fieldName: string;
  email: string;
  name: string;
  /** ⚠ True = signs inside the app; false = emailed. Not convertible later. */
  signInApp?: boolean;
}

export class TabError extends Error {}

/**
 * Build one signer per assignment, with that field's box as the tab.
 *
 * ⚠ Refuses rather than skipping: an assignment naming a field that is not
 * there, or a field with no rectangle, would otherwise produce a recipient with
 * nothing to sign — and DocuSign accepts that, so the user would be told the
 * send worked.
 */
export async function signersForAssignments(
  pdf: ArrayBuffer,
  assignments: FieldAssignment[],
): Promise<DocusignSignerRequest[]> {
  if (assignments.length === 0) throw new TabError("Nobody has been asked to sign.");

  // ⚠ `slice(0)` — `readSignatures` and `PDFDocument.load` both consume the
  // buffer's view, and handing the same one to two readers is how a second
  // reader gets an empty document.
  const fields = await readSignatures(pdf.slice(0));
  const doc = await PDFDocument.load(pdf.slice(0), { updateMetadata: false, throwOnInvalidObject: false });
  const pages = doc.getPages();

  const out: DocusignSignerRequest[] = [];
  for (const a of assignments) {
    const f = fields.find((x) => x.fieldName === a.fieldName);
    if (!f) throw new TabError(`There is no signature field called “${a.fieldName}” in this document.`);
    /*
     * ⚠⚠ A SIGNED field is refused. Sending a document for signature on a block
     * somebody has already signed either invalidates their signature or asks
     * for a second one in the same box; neither is what the sender meant, and
     * DocuSign will not tell them.
     */
    if (f.signed) {
      throw new TabError(`“${a.fieldName}” has already been signed. Add a new field for another signature.`);
    }
    if (f.page === null || !f.rect) {
      throw new TabError(`“${a.fieldName}” is not placed on a page, so there is nowhere to sign.`);
    }
    const page = pages[f.page];
    if (!page) throw new TabError(`“${a.fieldName}” names page ${f.page + 1}, which is not in this document.`);
    const box = page.getCropBox();
    const rot = normalizeQuarter(page.getRotation().angle);
    const pdfBox = { x0: box.x, y0: box.y, x1: box.x + box.width, y1: box.y + box.height };
    const [x0, y0, x1, y1] = f.rect;
    const mapped = mapRect(userToCanonical(pdfBox, rot), { minX: x0, minY: y0, maxX: x1, maxY: y1 });
    const canonWidth = rot === 90 || rot === 270 ? box.height : box.width;
    const canonHeight = rot === 90 || rot === 270 ? box.width : box.height;

    const tab: DocusignTabRequest =
      rot === 0
        ? {
            pageIndex: f.page,
            x: mapped.minX + box.x,
            // ⚠ `maxY` — the TOP edge in PDF user space (Y up), matching CropBox origin.
            y: mapped.maxY + box.y,
            pageWidth: box.width,
            pageHeight: box.height,
            pageX0: box.x,
            pageY0: box.y,
          }
        : {
            pageIndex: f.page,
            x: mapped.minX,
            // ⚠ `maxY` — the displayed TOP edge in Y-up canonical space.
            y: mapped.maxY,
            pageWidth: canonWidth,
            pageHeight: canonHeight,
            pageX0: 0,
            pageY0: 0,
          };
    out.push({
      email: a.email.trim(),
      name: a.name.trim(),
      ...(a.signInApp ? { signInApp: true } : {}),
      tabs: [tab],
    });
  }
  return out;
}
