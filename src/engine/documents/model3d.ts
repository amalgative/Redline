import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, PDFRef, type PDFPage } from "pdf-lib";
import { readPdfText } from "../pdfText";

/**
 * 3D content in a PDF — §H10's **honest-degrade** half.
 *
 * ⚠⚠ **REFUSING TO FAKE IT IS THE DESIGN, and this module is where that becomes
 * a behaviour rather than an intention.** §H10.1: PRC is effectively
 * undocumented and has no open parser; U3D is documented but obscure. So a 3D
 * annotation is **retained losslessly and reported honestly**, and the mesh is
 * not rendered. A viewport showing a grey box where a Revit model should be
 * *"would be the exact Flag mistake — built from a roadmap line, marked done,
 * half shipped — repeated at ten times the cost."*
 *
 * ⚠ Detection only. Nothing here parses a model, and nothing should: the point
 * is to know the content is present so the app can say so, and to prove it
 * survives a save.
 *
 * ⚠ §0.8 settles 3D and DRM as ONE decision — "honest-degrade both". This is
 * the sibling of `encryption.ts`'s rights-managed detector, deliberately built
 * on the same shape: read a name, believe nothing else, say what was found.
 */

/** One 3D annotation found in a document. */
export interface Model3DAnnotation {
  /** 0-based page index. */
  page: number;
  /** `/NM`, when the file gives one — otherwise null. */
  name: string | null;
  /**
   * The model stream's `/Subtype` — `U3D` or `PRC` in practice.
   *
   * ⚠ Read verbatim and NOT validated against a known list. A format we have
   * not heard of is still 3D content we cannot render, and the honest answer is
   * its own name rather than "unknown".
   */
  format: string | null;
  /** True when the annotation carries an `/AP` poster we can render instead. */
  hasPoster: boolean;
  /** Named views the file declares (`/3DV`), for the panel to list. */
  viewCount: number;
}

/**
 * Every annotation dictionary on a page, skipping whatever will not resolve.
 *
 * ⚠⚠⚠ **A PAGE WITH NO `/Annots` IS THE COMMON CASE AND IT USED TO THROW.**
 * `doc.context.lookup(undefined, PDFArray)` does NOT return undefined — pdf-lib
 * raises `UnexpectedObjectTypeError`. Both readers here and in
 * `model3d/window.ts` called it that way, so **any document with a single
 * annotation-free page** — which is most documents — made `find3DAnnotations`
 * and `find3DWindows` throw for the whole file.
 *
 * ▶ Measured 2026-09-19 on a one-page pdf-lib document: both threw. The damage
 * was silent rather than loud, which is why nothing had noticed: `App.tsx`
 * wraps the window scan in `.catch(() => [])` and the Model panel wraps its scan
 * in `.catch(() => [])` too, so a sheet carrying a real `/3D` window beside one
 * ordinary blank page produced **no windows at all** and no error anywhere — the
 * move/resize half of `Feature_list.md:354` quietly dead on exactly the files it
 * was built for. Found by `model3d/embed.ts` running over a freshly created
 * page, not by reading.
 *
 * ⚠ **THREE COPIES existed** — here, in `window.ts`, and a new one in
 * `embed.ts`. `CLAUDE.md`: *"when a rule is duplicated, count the copies before
 * fixing one."* They are one function now, and it lives in the lowest module of
 * the three so the other two can import it without a cycle.
 */
export function pageAnnotDicts(doc: PDFDocument, page: PDFPage): PDFDict[] {
  const raw = page.node.get(PDFName.of("Annots"));
  let arr: PDFArray | undefined;
  if (raw instanceof PDFArray) arr = raw;
  else if (raw) {
    try {
      arr = doc.context.lookup(raw, PDFArray);
    } catch {
      // A page whose `/Annots` is not an array has no annotations we can read.
      return [];
    }
  }
  if (!arr) return [];
  const out: PDFDict[] = [];
  for (let i = 0; i < arr.size(); i++) {
    try {
      const d = arr.lookup(i, PDFDict);
      if (d) out.push(d);
    } catch {
      /* A malformed entry is not an annotation. */
    }
  }
  return out;
}

/** The `/Subtype` a 3D annotation carries. */
const ANNOT_3D = "3D";

/**
 * Every 3D annotation in the document.
 *
 * ⚠ Reads with `throwOnInvalidObject: false` and swallows a load failure: a
 * document that cannot be parsed is not this module's problem to report, and
 * throwing here would take down whatever asked a passing question.
 */
export async function find3DAnnotations(bytes: ArrayBuffer): Promise<Model3DAnnotation[]> {
  const out: Model3DAnnotation[] = [];
  let doc: PDFDocument;
  try {
    doc = await PDFDocument.load(bytes, {
      ignoreEncryption: true,
      updateMetadata: false,
      throwOnInvalidObject: false,
    });
  } catch {
    return out;
  }

  doc.getPages().forEach((page, index) => {
    for (const dict of pageAnnotDicts(doc, page)) {
      if (String(dict.get(PDFName.of("Subtype"))) !== `/${ANNOT_3D}`) continue;

      // The model itself lives behind /3DD. Its own /Subtype names the format.
      let format: string | null = null;
      try {
        const dd = doc.context.lookup(dict.get(PDFName.of("3DD")));
        const sub = dd instanceof PDFRawStream ? dd.dict.get(PDFName.of("Subtype"))
                  : dd instanceof PDFDict ? dd.get(PDFName.of("Subtype"))
                  : undefined;
        format = sub ? String(sub).replace(/^\//, "") : null;
      } catch {
        format = null;
      }

      const view = dict.get(PDFName.of("3DV"));
      out.push({
        page: index,
        name: annotNM(dict),
        format,
        hasPoster: !!dict.get(PDFName.of("AP")),
        // ⚠ A single /3DV dictionary is ONE view, not zero — it is the default
        // view rather than a list. Counting only arrays would report "no views"
        // for the commonest shape.
        viewCount: view instanceof PDFArray ? view.size() : view ? 1 : 0,
      });
    }
  });
  return out;
}

/**
 * `/NM` — the annotation's stable name, and the identity `window.ts` addresses a
 * model window by when it writes a moved `/Rect` back.
 *
 * ⚠ Exported rather than copied: `pdfAnnots.ts`'s `annotName` reads the same key
 * from a `PDFRef`, and a third reader of `/NM` disagreeing about the
 * parenthesis-stripping would put a window back at the wrong identity.
 */
export function annotNM(dict: PDFDict): string | null {
  const nm = dict.get(PDFName.of("NM"));
  if (!nm) return null;
  // ⚠ Read as TEXT (`pdfText.ts`): stripping the parentheses off `String(nm)` returned an
  // escaped literal with its backslashes and a hex string as its hex digits.
  const text = readPdfText(nm);
  if (text !== null) return text || null;
  // Not a string at all — a name, from a writer that got it wrong. Kept as it always read.
  return String(nm) || null;
}

/**
 * What to tell the user, in one line.
 *
 * ⚠⚠ **It says the model is KEPT, because that is the part that matters to
 * someone deciding whether it is safe to save.** "3D not supported" would imply
 * the content is at risk; §H10.1's actual promise is that it survives a round
 * trip untouched, which is R5's rule applied to a stream instead of an
 * annotation. Saying only half of that would make people work around a problem
 * they do not have.
 */
export function describe3DContent(found: readonly Model3DAnnotation[]): string | null {
  if (!found.length) return null;
  const formats = [...new Set(found.map((f) => f.format).filter(Boolean))] as string[];
  const what = formats.length ? formats.join(", ") : "3D";
  const n = found.length;
  const posters = found.filter((f) => f.hasPoster).length;
  return (
    `${n} 3D ${n === 1 ? "model" : "models"} (${what}) — kept intact when you save, ` +
    `but not rendered in this build` +
    (posters ? `; ${posters === n ? "a poster image is" : `${posters} poster images are`} shown instead.` : ".")
  );
}

/**
 * The raw bytes of every 3D stream, keyed by object number — the material
 * §H10.4's retain proof hashes.
 *
 * ⚠ Exported for the gate rather than for the app: nothing in the product reads
 * a model stream, and this exists so a test can prove a save did not touch one.
 */
export async function model3DStreams(bytes: ArrayBuffer): Promise<Map<string, Uint8Array>> {
  const out = new Map<string, Uint8Array>();
  const doc = await PDFDocument.load(bytes, {
    ignoreEncryption: true,
    updateMetadata: false,
    throwOnInvalidObject: false,
  });
  for (const [ref, obj] of doc.context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream)) continue;
    const type = obj.dict.get(PDFName.of("Type"));
    if (String(type) !== "/3D") continue;
    out.set(keyOf(ref), obj.getContents());
  }
  return out;
}

const keyOf = (ref: PDFRef): string => `${ref.objectNumber} ${ref.generationNumber}`;
