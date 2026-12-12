import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFObject,
  PDFRawStream,
  decodePDFRawStream,
} from "pdf-lib";
import { nameTreePairs } from "../documents/nameTree.ts";
import { readPdfText } from "../pdfText";

/**
 * **glTF/GLB that arrives INSIDE a PDF** — the path from a sheet to the Model
 * view.
 *
 * ## ⚠⚠ Nothing here invents a PDF construct, and that is the whole point
 *
 * ISO 32000-2 defines exactly two payloads for a `/3D` annotation: **PRC and
 * U3D**. `model3d.ts` handles those, and §H10.1's ruling for them is
 * honest-degrade — retain, poster, do not fake a mesh. It would have been easy,
 * and wrong, to teach this app to read a `/3D` annotation whose `/3DD` stream
 * claimed `/Subtype /GLTF`: no such thing exists, so we would be rendering a
 * file only we could have written and calling it interop.
 *
 * ⚠ So a glTF rides in a PDF the two standard ways a non-PDF asset ever does:
 *
 * - **`/RichMedia` annotation** — `/RichMediaContent /Assets`, a name tree of
 *   file specifications. This is `Feature_list.md:204`'s *"Rich Media viewer"*
 *   construct, and it is deliberately format-agnostic in the standard.
 * - **Document-level attachment** — `catalog /Names /EmbeddedFiles`. Already
 *   read by `nameTree.ts` for this app's own markup payload.
 *
 * Both are ordinary filespecs, so both are found by extension. A model that
 * arrives either way renders; a PRC or U3D one is reported and not rendered,
 * exactly as before.
 *
 * ## ⚠ What this does NOT do
 *
 * It does not WRITE. `Feature_list.md:420` (*"3D PDF files can be created from
 * U3D and IFC files"*) and `:354` (*"Adds 3D content to an existing PDF"*) are
 * both authoring, both still owed, and nothing here moves them. See
 * `docs/3D_SCOPE.md` §4 — reading is 2nd in that order, writing is 3rd and 4th.
 *
 * ⚠ **Encrypted documents return an empty list, not a wrong one.** pdf-lib does
 * not decrypt, so an embedded stream read out of an encrypted file is
 * ciphertext that would reach `readGltf` and be refused with a misleading
 * reason. `nameTree.ts` records the same trap and takes the same exit.
 */

/** One glTF/GLB asset found inside a PDF. */
export interface EmbeddedModel {
  /** The filespec's name — what the panel lists. */
  name: string;
  /** Where in the file it was found. */
  source: "richmedia" | "attachment";
  /** 0-based page index for a `/RichMedia` annotation; null for an attachment. */
  page: number | null;
  /**
   * The annotation's rect in **PDF points, Y-up** (`plan.md` §3.2), for a
   * `/RichMedia` annotation.
   *
   * ⚠⚠ §H10.2: *"three.js owns it; the engine owns only the annotation's
   * page-space rect … the flip stays in the viewport transform, as everywhere
   * else."* So this is stored unflipped, exactly as the file gives it, and no
   * consumer here converts it. It is the anchor `Feature_list.md:354` will need
   * when a model window can be placed and resized on the page.
   */
  rect: { x: number; y: number; width: number; height: number } | null;
  /** The decoded asset bytes. */
  bytes: Uint8Array;
}

/** `.glb` and `.gltf`, case-insensitively — the only two spellings glTF 2.0 has. */
const GLTF_NAME = /\.(glb|gltf)$/i;

/**
 * Every glTF/GLB asset a document carries.
 *
 * ⚠ Never throws: a document that will not parse yields an empty list. A panel
 * asking "is there a model here" must get an answer for every file a user can
 * open, including the broken ones.
 */
export async function findEmbeddedModels(bytes: ArrayBuffer | Uint8Array): Promise<EmbeddedModel[]> {
  let doc: PDFDocument;
  try {
    doc = await PDFDocument.load(bytes as ArrayBuffer, {
      ignoreEncryption: true,
      updateMetadata: false,
      throwOnInvalidObject: false,
    });
  } catch {
    return [];
  }
  if (doc.isEncrypted) return [];

  const out: EmbeddedModel[] = [];
  collectRichMedia(doc, out);
  collectAttachments(doc, out);
  return out;
}

function collectRichMedia(doc: PDFDocument, out: EmbeddedModel[]): void {
  doc.getPages().forEach((page, index) => {
    const annots = doc.context.lookup(page.node.get(PDFName.of("Annots")));
    if (!(annots instanceof PDFArray)) return;
    for (let i = 0; i < annots.size(); i++) {
      let dict: PDFDict | undefined;
      try {
        dict = annots.lookup(i, PDFDict);
      } catch {
        continue;
      }
      if (!dict) continue;
      if (String(dict.get(PDFName.of("Subtype"))) !== "/RichMedia") continue;
      const content = asDict(doc.context.lookup(dict.get(PDFName.of("RichMediaContent"))));
      if (!content) continue;
      const assets = asDict(doc.context.lookup(content.get(PDFName.of("Assets"))));
      if (!assets) continue;
      const rect = annotRect(doc, dict);
      for (const [key, spec] of nameTreePairs(doc, assets)) {
        const resolved = doc.context.lookup(spec);
        const named = fileNameOf(doc, resolved) ?? key;
        if (!GLTF_NAME.test(named)) continue;
        const payload = streamOf(doc, resolved);
        if (payload) out.push({ name: named, source: "richmedia", page: index, rect, bytes: payload });
      }
    }
  });
}

function collectAttachments(doc: PDFDocument, out: EmbeddedModel[]): void {
  const names = asDict(doc.catalog.lookup(PDFName.of("Names")));
  const tree = asDict(names?.lookup(PDFName.of("EmbeddedFiles")));
  if (!tree) return;
  for (const [key, spec] of nameTreePairs(doc, tree)) {
    const resolved = doc.context.lookup(spec);
    const named = fileNameOf(doc, resolved) ?? key;
    if (!GLTF_NAME.test(named)) continue;
    const payload = streamOf(doc, resolved);
    if (payload) out.push({ name: named, source: "attachment", page: null, rect: null, bytes: payload });
  }
}

const asDict = (o: PDFObject | undefined): PDFDict | undefined => (o instanceof PDFDict ? o : undefined);

/** A filespec's `/F` or `/UF`, as text. */
function fileNameOf(doc: PDFDocument, spec: PDFObject | undefined): string | null {
  const d = asDict(spec);
  if (!d) return null;
  for (const slot of ["UF", "F"]) {
    const v = doc.context.lookup(d.get(PDFName.of(slot)));
    const s = readPdfText(v);
    if (s !== null) return s;
  }
  return null;
}

/**
 * A filespec's bytes.
 *
 * ⚠ `/F` is the usual slot; `/UF`, `/DOS`, `/Mac`, `/Unix` are alternates
 * naming the SAME bytes. `nameTree.ts` learned this the hard way and the list
 * is copied from it deliberately — a filespec whose only stream sits in `/UF`
 * is not rare, and reading only `/F` reports a model as absent.
 */
function streamOf(doc: PDFDocument, spec: PDFObject | undefined): Uint8Array | null {
  const ef = asDict(asDict(spec)?.lookup(PDFName.of("EF")));
  if (!ef) return null;
  for (const slot of ["F", "UF", "DOS", "Mac", "Unix"]) {
    const s = doc.context.lookup(ef.get(PDFName.of(slot)));
    if (!(s instanceof PDFRawStream)) continue;
    try {
      return decodePDFRawStream(s).decode();
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * `/Rect`, normalised so width and height are positive. PDF points, Y-up.
 *
 * ⚠ **Exported for `window.ts`, which moves and resizes these same rects.** One
 * implementation on purpose: a `/Rect` is two corners in either order, and a
 * second reader that took `[0],[1]` as the origin would disagree with this one
 * about exactly the negatively-ordered rects this comment exists to handle.
 */
export function annotRect(doc: PDFDocument, annot: PDFDict): EmbeddedModel["rect"] {
  const r = doc.context.lookup(annot.get(PDFName.of("Rect")));
  if (!(r instanceof PDFArray) || r.size() < 4) return null;
  const n = (i: number) => {
    const v = doc.context.lookup(r.get(i));
    const num = Number(String(v));
    return Number.isFinite(num) ? num : 0;
  };
  // ⚠ A /Rect is two CORNERS, in either order — the spec does not require
  // lower-left first. Taking [0],[1] as the origin puts a negatively-ordered
  // rect off the page with negative extents.
  const [x0, y0, x1, y1] = [n(0), n(1), n(2), n(3)];
  return {
    x: Math.min(x0, x1),
    y: Math.min(y0, y1),
    width: Math.abs(x1 - x0),
    height: Math.abs(y1 - y0),
  };
}
