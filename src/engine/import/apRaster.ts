import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFObjectCopier,
  PDFRawStream,
  PDFRef,
  PDFStream,
} from "pdf-lib";
import { readPdfText } from "../pdfText";

/**
 * Turn an annotation's appearance stream into a standalone one-page PDF, so it
 * can be rendered like any other page.
 *
 * ## Why this exists
 *
 * Some annotations only exist as a picture. A Revu Stamp, a tool-chest symbol
 * used as a Custom count marker, a callout whose frame is a triangle — the
 * dictionary says almost nothing about them; the SHAPE is entirely in the `/AP`
 * Form XObject. We can't model those as markups, so today they render (pdf.js
 * draws the `/AP`) but can't be selected, moved or deleted.
 *
 * Rasterizing the `/AP` gives us an image we CAN own. The alternative — cropping
 * the rendered page to the annotation's `/Rect` — looks equivalent and isn't: it
 * bakes whatever linework sits under the stamp into the stamp's own image. Fine
 * on a blank test page, wrong on a real drawing.
 *
 * ## What this returns
 *
 * A tiny PDF whose single page IS the appearance's BBox, with the form drawn at
 * the origin. The caller renders it with the normal renderer and gets a clean
 * bitmap with a transparent-white background and nothing else on it.
 */

export interface AppearanceDoc {
  /** A one-page PDF containing only this appearance. */
  bytes: Uint8Array;
  /** Page size in PDF points — the appearance's BBox after its /Matrix. */
  width: number;
  height: number;
}

/** Pick the appearance stream from `/AP`, following `/AS` when it's a sub-dictionary.
 *  Exported because {@link ../import/annotDicts} reads the same stream to recover
 *  a callout's frame geometry — one place that knows how `/AP` is shaped. */
export function normalAppearance(annot: PDFDict, as: PDFName | undefined): PDFStream | undefined {
  const ap = annot.lookup(PDFName.of("AP"));
  if (!(ap instanceof PDFDict)) return undefined;
  const n = ap.lookup(PDFName.of("N"));
  if (n instanceof PDFStream) return n;
  // A state dictionary (/Off, /On, …). Prefer the one /AS names; otherwise the
  // first — an appearance we can't disambiguate is better than none.
  if (n instanceof PDFDict) {
    if (as) {
      const picked = n.lookup(as);
      if (picked instanceof PDFStream) return picked;
    }
    for (const key of n.keys()) {
      const v = n.lookup(key);
      if (v instanceof PDFStream) return v;
    }
  }
  return undefined;
}

const numbers = (v: unknown): number[] | null => {
  if (!(v instanceof PDFArray)) return null;
  const out: number[] = [];
  for (let i = 0; i < v.size(); i++) {
    const n = v.lookup(i) as { asNumber?: () => number } | undefined;
    if (typeof n?.asNumber !== "function") return null;
    out.push(n.asNumber());
  }
  return out;
};

/**
 * Extract the appearance of the annotation named `nm` as its own PDF.
 *
 * Returns null when the annotation has no appearance, or its BBox is degenerate
 * — both mean there is nothing to rasterize, and inventing a size would produce
 * a blank image the user would have to figure out.
 */
export async function appearanceAsPdf(
  srcBytes: ArrayBuffer,
  nm: string,
): Promise<AppearanceDoc | null> {
  const src = await PDFDocument.load(srcBytes.slice(0), { throwOnInvalidObject: false });

  let annot: PDFDict | undefined;
  for (const page of src.getPages()) {
    const annots = page.node.lookup(PDFName.of("Annots"));
    if (!(annots instanceof PDFArray)) continue;
    for (let i = 0; i < annots.size(); i++) {
      const a = annots.lookup(i);
      if (!(a instanceof PDFDict)) continue;
      const name = a.lookup(PDFName.of("NM"));
      if (readPdfText(name) === nm) {
        annot = a;
        break;
      }
    }
    if (annot) break;
  }
  if (!annot) return null;

  const asRaw = annot.lookup(PDFName.of("AS"));
  const form = normalAppearance(annot, asRaw instanceof PDFName ? asRaw : undefined);
  if (!form) return null;

  const bbox = numbers(form.dict.lookup(PDFName.of("BBox")));
  if (!bbox || bbox.length !== 4) return null;
  const [bx0, by0, bx1, by1] = bbox;

  // The form's /Matrix maps its BBox into the annotation's space. Applying it to
  // the four corners and taking the bounds gives the page size the drawing
  // actually needs — skipping it clips any rotated or scaled stamp.
  const m = numbers(form.dict.lookup(PDFName.of("Matrix"))) ?? [1, 0, 0, 1, 0, 0];
  const apply = (x: number, y: number) => ({
    x: m[0] * x + m[2] * y + m[4],
    y: m[1] * x + m[3] * y + m[5],
  });
  const corners = [apply(bx0, by0), apply(bx1, by0), apply(bx1, by1), apply(bx0, by1)];
  const xs = corners.map((c) => c.x);
  const ys = corners.map((c) => c.y);
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  const width = Math.max(...xs) - minX;
  const height = Math.max(...ys) - minY;
  if (!(width > 0.01) || !(height > 0.01)) return null;

  const out = await PDFDocument.create();
  // Copy the whole object graph — the form references fonts, images and other
  // XObjects that must come across with it or the page renders empty.
  const copier = PDFObjectCopier.for(src.context, out.context);
  const copied = copier.copy(form) as PDFStream;
  const formRef = out.context.register(copied);

  const page = out.addPage([width, height]);
  page.node.set(
    PDFName.of("Resources"),
    out.context.obj({ XObject: out.context.obj({ Fm0: formRef }) }),
  );
  // Translate so the appearance's own origin lands at the page origin. `Do`
  // applies the form's /Matrix itself, so only the offset is needed here.
  const content = `q 1 0 0 1 ${-minX} ${-minY} cm /Fm0 Do Q`;
  const stream = out.context.stream(content) as unknown as PDFRawStream;
  page.node.set(PDFName.of("Contents"), out.context.register(stream) as PDFRef);

  return { bytes: await out.save(), width, height };
}
