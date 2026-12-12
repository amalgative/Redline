import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFRawStream,
  PDFRef,
  StandardFonts,
  type PDFFont,
  type PDFPage,
} from "pdf-lib";
import { annotNM, pageAnnotDicts } from "../documents/model3d";
import { assertNotSigned } from "../forms/formValues";
import { canonicalToUser, mapRect, normalizeQuarter, type PdfBox, type Quarter } from "../export/pageTransform";
import type { Model3DCarrier } from "./window";
import { pdfAscii, pdfText } from "../pdfText";

/**
 * **WRITING 3D INTO A PDF** — `Feature_list.md:354`'s first clause (*"Adds 3D
 * content to an existing PDF"*) and the tractable half of `:420` (*"3D PDF
 * files can be created from U3D and IFC files"*).
 *
 * Everything else under `model3d/` READS. This is the only module that writes a
 * 3D annotation, and writing is where being wrong damages somebody's document
 * instead of merely looking wrong. Read the two headers below before changing
 * anything here.
 *
 * ## ⚠⚠⚠ THE SCOPE LINE, AND IT IS NOT WHERE IT LOOKS
 *
 * `:420` reads as one clause and is **two jobs of completely different size**:
 *
 * - **U3D — mechanical, and built.** To put a U3D file into a PDF you do not
 *   have to parse or understand U3D. ISO 32000-1 §13.6.2 says a `/3D`
 *   annotation's `/3DD` is a stream whose `/Subtype` is `/U3D` or `/PRC`; the
 *   bytes inside it are opaque to the PDF. So we write the stream and build the
 *   dictionary, and the model is carried **verbatim**. §H10.1's *"do not attempt
 *   to render the mesh"* is about RENDERING and says nothing against carrying
 *   bytes we were handed.
 * - **IFC — NOT TRACTABLE, and refused rather than faked.** ISO 32000 defines
 *   **only PRC and U3D** as 3D payloads. IFC is neither. So *"create a 3D PDF
 *   from an IFC"* means CONVERTING IFC geometry into U3D or PRC, which needs
 *   (a) an IFC geometry reader — §H10.1a rules that out as multi-month CSG work
 *   (*every door is an `IfcOpeningElement` subtracted from a wall*) — and (b) a
 *   U3D or PRC **writer**, which nothing in this codebase has and which §H10.1
 *   calls *"an own-product-sized project with almost no reuse"*.
 *
 * ▶ **So `:420` is satisfied for U3D and NOT for IFC**, and this module says so
 * out loud ({@link IFC_NO_3D_PDF}) rather than producing something that looks
 * like a conversion. A half-clause reported as whole is the "Flag" failure this
 * repo has a rule about; §H10.1 names it too.
 *
 * ## ⚠⚠ THE FIRST DUTY IS THAT AN EXISTING DOCUMENT IS NEVER DAMAGED
 *
 * - **Every model byte is stored verbatim, with no `/Filter`.** A model we were
 *   handed is never re-encoded, never recompressed, never parsed. That is a
 *   promise the retain proof can actually measure: the saved PDF **contains the
 *   input bytes as a contiguous run**, which no round trip through a decoder
 *   could guarantee. ⚠ The cost is stated rather than hidden — the embedded
 *   model is not compressed, so the PDF grows by the model's full size.
 * - **Nothing existing is MODIFIED.** We register new objects and push one
 *   reference onto one page's `/Annots`. ⚠⚠ That is NOT the same claim as
 *   *"nothing is rewritten"*, and the difference is worth stating because the
 *   weaker sentence is the one that sounds better: **pdf-lib re-serialises the
 *   entire object graph on `save()`**, as every write path in this app already
 *   does, so the output differs from the input almost everywhere at the byte
 *   level. What is proven is therefore SEMANTIC and is measured by a parser that
 *   is not pdf-lib — `embed.safety.test.ts` reads five real fixtures back with
 *   **pdf.js** and compares page count, per-page text and every pre-existing
 *   annotation's subtype and rect, plus a byte-identical hash of any 3D stream
 *   or embedded model the file already carried.
 * - **An ENCRYPTED document is refused, not "ignored".** pdf-lib does not
 *   decrypt, so loading one with `ignoreEncryption` and saving it writes
 *   plaintext object headers over ciphertext bodies — a destroyed file.
 *   ⚠⚠ Read `assertWritable`'s header before touching that check: the first
 *   version of it was **unreachable**, and only a mutation found out.
 * - **A SIGNED document is refused** ({@link assertNotSigned}), on §H6's rule and
 *   for the same reason `formWrite.ts` refuses: adding an annotation invalidates
 *   every signature over it, and doing that silently is worse than not doing it.
 *
 * ## ⚠ What this does NOT do, stated so nothing reads as finished
 *
 * - **No IFC → 3D PDF.** See above. `readIfc` gives a BIM tree, never geometry.
 * - **No U3D or PRC ENCODER.** We can carry one; we cannot make one.
 * - **No drag-to-place.** A window is placed at the rect the caller gives and is
 *   then moved and resized with the ordinary grips that `window.ts` already
 *   wired to `Feature_list.md:354`'s second clause. Bluebeam lets you drag the
 *   frame out at placement time; we do not, yet.
 * - ⚠⚠ **NOBODY HAS OPENED ONE OF THESE FILES IN ACROBAT.** The corpus contains
 *   no real U3D model — `tools/make-u3d-fixture.mjs` writes a blob with the
 *   correct ECMA-363 file-header magic and nothing else, because a renderable
 *   U3D cannot be synthesised without a U3D writer. So what is proven is that
 *   the **PDF structure** is what ISO 32000-1 §13.6.2 specifies and that the
 *   payload survives byte-identically. Whether Acrobat draws the mesh is a
 *   question about the mesh, and it is **unmeasured**. Do not write it up as
 *   measured.
 */

/* ── what a model file is ──────────────────────────────────────────────────── */

/** The formats this module can tell apart. */
export type ModelFormat = "u3d" | "prc" | "glb" | "gltf" | "ifc" | "unknown";

/** What {@link classifyModel} decided about a file. */
export interface ModelKind {
  format: ModelFormat;
  /** The PDF construct that carries it, or `null` when nothing here can. */
  carrier: Model3DCarrier | null;
  /** Why it cannot be embedded. Non-null exactly when `carrier` is null. */
  refusal: string | null;
  /**
   * Things worth saying that are not refusals — chiefly a file whose extension
   * and whose magic number disagree.
   *
   * ⚠ A warning rather than a refusal, deliberately. We do not parse models, so
   * we are in no position to overrule a user about what their file is; but
   * embedding a `.u3d` that does not start like a U3D, and saying nothing, is
   * how a file that no viewer can open gets written with every gate green.
   */
  warnings: string[];
}

/**
 * Why an IFC cannot become a 3D PDF. **One sentence, one place** — the panel
 * shows it and `embed.test.ts` asserts the refusal carries it, so the reason a
 * user reads and the reason the code gives cannot drift apart.
 */
export const IFC_NO_3D_PDF =
  "IFC cannot be written into a 3D PDF: ISO 32000 defines only PRC and U3D as 3D payloads, so this " +
  "would mean converting IFC geometry to U3D — an IFC geometry reader (every door is an opening " +
  "subtracted from a wall) plus a U3D encoder, neither of which this build has. Open the IFC in the " +
  "Model panel for its BIM tree, or embed a glTF/GLB or U3D export of it instead.";

/**
 * Why an encrypted document is refused. **One sentence, one place**, like
 * {@link IFC_NO_3D_PDF} — and `embed.test.ts` asserts on THIS STRING rather than
 * on a regex, for a reason worth recording: see {@link assertWritable}.
 */
export const ENCRYPTED_NO_WRITE =
  "This document is encrypted. Remove its security before adding 3D content.";

/** ECMA-363 §9.4.1.1: the File Header Block's type, little-endian — `U3D\0`. */
const U3D_MAGIC = [0x55, 0x33, 0x44, 0x00];
/** PRC files open with the ASCII signature `PRC`. */
const PRC_MAGIC = [0x50, 0x52, 0x43];
/** glTF binary container magic, `glTF`. */
const GLB_MAGIC = [0x67, 0x6c, 0x54, 0x46];

const startsWith = (b: Uint8Array, magic: number[]): boolean =>
  b.length >= magic.length && magic.every((m, i) => b[i] === m);

/** ISO 10303-21 — an IFC is a STEP file and opens with its own header keyword. */
function looksLikeStep(b: Uint8Array): boolean {
  const head = new TextDecoder("latin1").decode(b.subarray(0, 64));
  return /ISO-10303-21\s*;/.test(head);
}

/** A JSON glTF: the first non-whitespace byte is `{`. */
function looksLikeJson(b: Uint8Array): boolean {
  for (let i = 0; i < Math.min(b.length, 64); i++) {
    const c = b[i];
    if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d) continue;
    return c === 0x7b;
  }
  return false;
}

const EXT_FORMAT: Record<string, ModelFormat> = {
  u3d: "u3d",
  prc: "prc",
  glb: "glb",
  gltf: "gltf",
  ifc: "ifc",
  ifczip: "ifc",
};

/**
 * What a file is, and whether a PDF can carry it.
 *
 * ⚠ **Magic wins over the extension**, because the extension is what a user
 * typed and the magic is what the bytes say. The extension is still read — it is
 * the only thing that separates a JSON glTF from any other JSON — and a
 * disagreement between the two is reported as a warning.
 */
export function classifyModel(fileName: string, bytes: Uint8Array): ModelKind {
  const ext = (fileName.split(".").pop() ?? "").toLowerCase();
  const byExt = EXT_FORMAT[ext] ?? "unknown";

  let byMagic: ModelFormat = "unknown";
  if (startsWith(bytes, GLB_MAGIC)) byMagic = "glb";
  else if (startsWith(bytes, U3D_MAGIC)) byMagic = "u3d";
  else if (startsWith(bytes, PRC_MAGIC)) byMagic = "prc";
  else if (looksLikeStep(bytes)) byMagic = "ifc";
  else if (looksLikeJson(bytes) && byExt === "gltf") byMagic = "gltf";

  const format = byMagic !== "unknown" ? byMagic : byExt;
  const warnings: string[] = [];
  if (byMagic !== "unknown" && byExt !== "unknown" && byMagic !== byExt) {
    warnings.push(`${fileName} is named .${ext} but its contents look like ${byMagic.toUpperCase()}.`);
  } else if (byMagic === "unknown" && byExt !== "unknown" && byExt !== "gltf") {
    warnings.push(
      `${fileName} does not begin with a ${byExt.toUpperCase()} signature — it is embedded verbatim anyway, ` +
        "but a viewer may not be able to open it.",
    );
  }

  if (!bytes.length) {
    return { format, carrier: null, refusal: `${fileName} is empty.`, warnings };
  }
  switch (format) {
    case "u3d":
    case "prc":
      // ⚠ PRC is here beside U3D because it is the SAME mechanism with a
      // different `/Subtype` name, and the owner's 2026-09-19 ruling is that
      // exceeding `Feature_list.md` is free. It is not claimed as parity: `:420`
      // asks for U3D and IFC.
      return { format, carrier: "3D", refusal: null, warnings };
    case "glb":
    case "gltf":
      // ⚠⚠ A glTF does NOT ride in a `/3D` annotation, and `cf50f2ae` settled
      // why: ISO 32000-2 defines only PRC and U3D there, so a `/3D` whose `/3DD`
      // claimed `/Subtype /GLTF` would be a file only we could have written,
      // tested against ourselves, and called interop. `/RichMedia` is
      // `Feature_list.md:204`'s own construct and is format-agnostic.
      return { format, carrier: "RichMedia", refusal: null, warnings };
    case "ifc":
      return { format, carrier: null, refusal: IFC_NO_3D_PDF, warnings };
    default:
      return {
        format: "unknown",
        carrier: null,
        refusal: `${fileName} is not a 3D model this build can embed — U3D, PRC, GLB and glTF are.`,
        warnings,
      };
  }
}

/* ── writing ───────────────────────────────────────────────────────────────── */

/** Where a window goes, in CANONICAL coordinates (`plan.md` §3.2). */
export interface Embed3DPlacement {
  /** 0-based page index. */
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** What a model to embed is: bytes plus the name they arrived under. */
export interface ModelSource {
  fileName: string;
  bytes: Uint8Array;
}

export interface Embed3DResult {
  bytes: Uint8Array;
  /** The `/NM` minted for the new annotation — the id `window.ts` addresses. */
  name: string;
  carrier: Model3DCarrier;
  format: ModelFormat;
  /** {@link ModelKind.warnings}, forwarded so a caller can show them. */
  warnings: string[];
}

/**
 * A sensible rect for a model somebody just picked: centred, 60% of the page,
 * in CANONICAL coordinates.
 *
 * ⚠⚠ **This exists because there is no drag-to-place**, and saying so here is
 * more honest than letting a caller invent a rect. Bluebeam lets you draw the
 * frame out; we place it and let the ordinary grips (`window.ts`) move and
 * resize it, which is `Feature_list.md:354`'s own second clause doing the work.
 *
 * ⚠ Canonical width and height SWAP on a quarter-turned page, which is the
 * whole reason this is not `[cropWidth, cropHeight]` — a model dropped on a
 * rotated sheet would otherwise land in a rect taller than the page.
 */
export async function defaultPlacement(pdf: ArrayBuffer, page: number): Promise<Embed3DPlacement> {
  const doc = await PDFDocument.load(pdf, {
    ignoreEncryption: true,
    updateMetadata: false,
    throwOnInvalidObject: false,
  });
  const p = doc.getPages()[page];
  if (!p) throw new Error(`No page ${page + 1} in this document`);
  const b = p.getCropBox() ?? p.getMediaBox();
  const quarter = normalizeQuarter(p.getRotation().angle);
  const [w, h] = quarter === 90 || quarter === 270 ? [b.height, b.width] : [b.width, b.height];
  return { page, x: w * 0.2, y: h * 0.2, width: w * 0.6, height: h * 0.6 };
}

/** The default page for {@link create3DPdf} — US Letter, portrait. */
export const DEFAULT_3D_PAGE: readonly [number, number] = [612, 792];

/**
 * **`Feature_list.md:354`, first clause** — add 3D content to an existing PDF.
 *
 * ⚠ Throws on a refusal rather than returning one. A caller that asked to embed
 * an IFC has to be told; returning an unchanged document with a quiet note is
 * how "it did nothing and said nothing" ships.
 */
export async function embed3DContent(
  pdf: ArrayBuffer,
  model: ModelSource,
  place: Embed3DPlacement,
): Promise<Embed3DResult> {
  const kind = classifyModel(model.fileName, model.bytes);
  if (!kind.carrier) throw new Error(kind.refusal!);
  if (!(place.width > 0) || !(place.height > 0)) {
    throw new Error("A 3D model window needs a rectangle with area.");
  }

  const doc = await assertWritable(pdf);
  const page = doc.getPages()[place.page];
  if (!page) throw new Error(`No page ${place.page + 1} in this document`);

  const name = writeWindow(doc, page, model, kind, place);
  const bytes = await doc.save();
  return { bytes, name, carrier: kind.carrier, format: kind.format, warnings: kind.warnings };
}

/**
 * **`Feature_list.md:420`, the half that is tractable** — a NEW 3D PDF built
 * around a U3D (or PRC, or glTF) file.
 *
 * ⚠⚠ **An IFC is refused here, and that refusal IS the honest answer to the
 * clause.** See the module header: there is no IFC→U3D path that does not go
 * through a CSG boolean modeller and a U3D encoder.
 */
export async function create3DPdf(
  model: ModelSource,
  opts: { pageSize?: readonly [number, number]; margin?: number } = {},
): Promise<Embed3DResult> {
  const kind = classifyModel(model.fileName, model.bytes);
  if (!kind.carrier) throw new Error(kind.refusal!);

  const [w, h] = opts.pageSize ?? DEFAULT_3D_PAGE;
  // ⚠ A generous default margin rather than a full-bleed window: a 3D window
  // that touches the paper edge cannot be grabbed by its grips on the side it
  // touches, which would make `:354`'s move/resize half unreachable on a file
  // this function had just written.
  const margin = opts.margin ?? Math.min(w, h) * 0.1;
  const doc = await PDFDocument.create();
  const page = doc.addPage([w, h]);
  const name = writeWindow(doc, page, model, kind, {
    page: 0,
    x: margin,
    y: margin,
    width: w - margin * 2,
    height: h - margin * 2,
  });
  const bytes = await doc.save();
  return { bytes, name, carrier: kind.carrier, format: kind.format, warnings: kind.warnings };
}

/* ── internals ─────────────────────────────────────────────────────────────── */

/**
 * Load a document we are about to WRITE into, refusing the two cases that must
 * never reach the writer.
 *
 * ## ⚠⚠⚠ THE ENCRYPTED CASE, AND THE MUTATION THAT EXPOSED HOW IT WAS WRITTEN
 *
 * pdf-lib cannot decrypt. Loaded with `ignoreEncryption` and saved, it
 * re-serialises ciphertext stream bodies under freshly written plaintext
 * headers and hands back a file no reader can open. So it has to be refused.
 *
 * ⚠⚠ **This function originally refused it by NOT passing `ignoreEncryption`
 * and rewriting pdf-lib's throw — and that was a right outcome with a false
 * reason.** Measured 2026-09-19 by mutation: setting `ignoreEncryption: true`
 * here left `embed.test.ts` **fully green**, because `assertNotSigned` ran
 * FIRST, loaded the same bytes itself, and threw pdf-lib's own sentence before
 * this line was ever reached. The guard the header described was **unreachable**,
 * the message a user saw was pdf-lib's *"You can use `{ ignoreEncryption: true }`
 * if you wish to load the document anyways"* — advice pointing straight at the
 * thing that destroys the file — and a regex of `/encrypted/i` could not tell
 * the two apart.
 *
 * ▶ So the check is now **explicit, first, and ours**: load with the flag, ask
 * `doc.isEncrypted`, and throw {@link ENCRYPTED_NO_WRITE}. The test asserts that
 * exact string, so removing this line fails rather than sliding onto somebody
 * else's message. `CLAUDE.md`: *a right value with a false reason is worse than
 * a wrong value, because nothing fails and the next reader inherits it.*
 *
 * ## ⚠ The signed case
 *
 * §H6, and it lives at the WRITE so every caller reaches it — the lesson
 * `formWrite.ts` records about a guard that was in the action and not in the
 * function. Adding an annotation invalidates every signature over it.
 */
async function assertWritable(pdf: ArrayBuffer): Promise<PDFDocument> {
  const doc = await PDFDocument.load(pdf, {
    ignoreEncryption: true,
    updateMetadata: false,
    throwOnInvalidObject: false,
  });
  if (doc.isEncrypted) throw new Error(ENCRYPTED_NO_WRITE);
  await assertNotSigned(pdf, "Adding 3D content");
  return doc;
}

/**
 * Build the annotation and append it to the page. Returns the `/NM`.
 *
 * ⚠ **Appends to `/Annots`; never rewrites it.** If the page already has an
 * annotation array we push onto the array object the page already points at, so
 * every existing entry keeps its own reference and none is re-serialised through
 * our hands.
 */
function writeWindow(
  doc: PDFDocument,
  page: PDFPage,
  model: ModelSource,
  kind: ModelKind,
  place: Embed3DPlacement,
): string {
  const rect = toUserRect(page, place);
  const name = uniqueName(doc, kind.carrier === "3D" ? "3dmodel" : "richmedia");
  const label = model.fileName.split(/[\\/]/).pop() || model.fileName;

  const annot = doc.context.obj({
    Type: "Annot",
    Subtype: kind.carrier,
    Rect: [rect.minX, rect.minY, rect.maxX, rect.maxY],
    // Print, per ISO 32000-1 Table 165 bit 3. A 3D window that vanishes on
    // paper is not what "add 3D content to this sheet" means.
    F: 4,
    NM: pdfText(name),
    Contents: pdfText(label),
    // The poster. §H10.1 promises we render an `/AP` where one exists; a window
    // we wrote that had none would be invisible in every viewer that does not
    // draw 3D — including our own.
    AP: doc.context.obj({ N: posterRef(doc, label, rect.maxX - rect.minX, rect.maxY - rect.minY) }),
  }) as PDFDict;

  if (kind.carrier === "3D") {
    annot.set(PDFName.of("3DD"), modelStreamRef(doc, model.bytes, kind.format));
    annot.set(PDFName.of("3DV"), defaultView(doc));
    // Activate when the page opens and deactivate when it closes — the ordinary
    // choice, and the one that makes a window behave like part of the sheet.
    annot.set(PDFName.of("3DA"), doc.context.obj({ Type: "3DActivation", A: "PO", D: "PI" }));
  } else {
    annot.set(PDFName.of("RichMediaContent"), richMediaContent(doc, model.bytes, label));
  }

  appendAnnot(doc, page, doc.context.register(annot));
  return name;
}

/** Canonical → PDF user space, honouring the page's CropBox and `/Rotate`. */
function toUserRect(page: PDFPage, place: Embed3DPlacement) {
  const b = page.getCropBox() ?? page.getMediaBox();
  const box: PdfBox = { x0: b.x, y0: b.y, x1: b.x + b.width, y1: b.y + b.height };
  const quarter: Quarter = normalizeQuarter(page.getRotation().angle);
  return mapRect(canonicalToUser(box, quarter), {
    minX: place.x,
    minY: place.y,
    maxX: place.x + place.width,
    maxY: place.y + place.height,
  });
}

/**
 * The `/3DD` stream: `/Type /3D`, `/Subtype /U3D` or `/PRC`, contents verbatim.
 *
 * ⚠⚠ **`PDFRawStream.of` with NO `/Filter`.** The bytes go in exactly as they
 * arrived, which is what makes *"the model is carried losslessly"* a thing a
 * test can measure by looking for the input as a contiguous run in the output.
 * pdf-lib's own `context.flateStream` would be smaller and would also round-trip
 * — but only through a decoder, and a decoder is our own instrument agreeing
 * with our own encoder.
 */
function modelStreamRef(doc: PDFDocument, bytes: Uint8Array, format: ModelFormat): PDFRef {
  const dict = doc.context.obj({
    Type: "3D",
    Subtype: format === "prc" ? "PRC" : "U3D",
    Length: bytes.length,
  }) as PDFDict;
  return doc.context.register(PDFRawStream.of(dict, bytes));
}

/**
 * `/RichMediaContent` with a one-entry `/Assets` name tree — the construct
 * `embedded.ts` reads back.
 *
 * ⚠ The filespec carries BOTH `/F` and `/UF`, and the name tree key is the same
 * string, because `embedded.ts` falls back from the filespec name to the key and
 * a mismatch there would list the model under a name nothing else uses.
 */
function richMediaContent(doc: PDFDocument, bytes: Uint8Array, label: string): PDFDict {
  const stream = doc.context.register(
    PDFRawStream.of(
      doc.context.obj({
        Type: "EmbeddedFile",
        // `model/gltf-binary` with the `/` escaped, as a PDF name requires.
        Subtype: label.toLowerCase().endsWith(".gltf") ? "model#2Fgltf+json" : "model#2Fgltf-binary",
        Length: bytes.length,
      }) as PDFDict,
      bytes,
    ),
  );
  const spec = doc.context.register(
    doc.context.obj({
      Type: "Filespec",
      // ⚠ `/F` is a byte string for readers that predate `/UF`; `/UF` carries the real name.
      F: pdfAscii(label.replace(/[^\x20-\x7e]/g, "_")),
      UF: pdfText(label),
      EF: { F: stream },
    }) as PDFDict,
  );
  return doc.context.obj({
    Type: "RichMediaContent",
    Assets: { Names: [pdfText(label), spec] },
  }) as PDFDict;
}

/**
 * The default `/3DView`.
 *
 * ⚠⚠ **A NEUTRAL CAMERA, and that is a consequence of not parsing the model.**
 * `/MS /M` means the view comes from `/C2W` and `/CO`; we have no idea how big
 * the model is or where its origin sits, so the matrix is the identity and the
 * orbit distance is a round number. ⚠ Deriving a fitted camera would mean
 * reading the mesh, which is the thing §H10.1 rules out — so this is honestly
 * arbitrary rather than quietly wrong, and a viewer's own "fit" command is the
 * remedy.
 */
function defaultView(doc: PDFDocument): PDFDict {
  return doc.context.obj({
    Type: "3DView",
    XN: pdfText("Default"),
    MS: "M",
    C2W: [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0],
    CO: 100,
  }) as PDFDict;
}

/**
 * The poster appearance — a framed placeholder carrying the model's file name.
 *
 * ⚠⚠ **It is a POSTER, not a render, and the distinction is §H10.1's whole
 * ruling.** It says a 3D model is here and what it is called. It does not show a
 * grey box pretending to be geometry — *"a viewport that shows a grey box where
 * a Revit model should be"* is precisely the failure that section exists to
 * forbid, so the frame is drawn as chrome and labelled with the file's own name.
 *
 * ⚠ `/BBox [0 0 w h]` with no `/Matrix`, so ISO 32000-1 §12.5.5's algorithm maps
 * the form onto whatever `/Rect` the annotation currently has. That is what lets
 * `window.ts` resize the window afterwards and have the poster follow.
 */
/**
 * The poster's border and label colour — a neutral slate, **deliberately NOT the
 * markup frame's `#3b6ea5`.**
 *
 * ⚠⚠⚠ It used to be `0.23 0.43 0.65`, which rounds to `#3b6ea6` — **one unit of
 * blue** from the colour `MarkupRenderer` strokes a `model3d` window with.
 * Measured 2026-09-19: `probe-model3d-embed.mjs` scans the page canvas for that
 * colour with a ±12 tolerance, and a build with the proxy markup REMOVED still
 * reported 8 matching pixels — the poster's own label, baked into the page
 * raster by pdf.js. The probe's zero-side oracle was being contaminated by the
 * thing it was measuring the absence of.
 *
 * ▶ Separating them is the right fix rather than widening the probe, and not
 * only for the instrument: the poster is **content the FILE owns** and the blue
 * frame is **our selectable chrome**. A user who cannot tell them apart cannot
 * tell what is draggable. ⚠ Do not "harmonise" this back to the frame colour.
 */
const POSTER_INK = "0.45 0.48 0.52";

function posterRef(doc: PDFDocument, label: string, w: number, h: number): PDFRef {
  const font = helvetica(doc);
  const size = Math.max(6, Math.min(12, h / 12));
  const text = posterText(font, label.length > 64 ? `${label.slice(0, 61)}…` : label);
  const width = font.widthOfTextAtSize(text, size);
  const ops = [
    "q",
    "0.95 0.96 0.98 rg",
    `0 0 ${fmt(w)} ${fmt(h)} re f`,
    POSTER_INK + " RG",
    "1 w",
    `0.5 0.5 ${fmt(w - 1)} ${fmt(h - 1)} re S`,
    "BT",
    `/F1 ${fmt(size)} Tf`,
    POSTER_INK + " rg",
    `${fmt(Math.max(2, (w - width) / 2))} ${fmt(Math.max(2, h / 2 - size / 2))} Td`,
    // ⚠ The FONT'S encoding, as hex — see `posterText`.
    `${font.encodeText(text).toString()} Tj`,
    "ET",
    "Q",
  ].join("\n");
  const bytes = new TextEncoder().encode(ops);
  const dict = doc.context.obj({
    Type: "XObject",
    Subtype: "Form",
    FormType: 1,
    BBox: [0, 0, w, h],
    Resources: { Font: { F1: font.ref } },
    Length: bytes.length,
  }) as PDFDict;
  return doc.context.register(PDFRawStream.of(dict, bytes));
}

/**
 * One Helvetica per document.
 *
 * ⚠ Cached on the document, because {@link embed3DContent} may be called twice
 * on the same doc by a caller batching two models and a second identical font
 * object would be dead weight in the file.
 */
const FONTS = new WeakMap<PDFDocument, PDFFont>();
function helvetica(doc: PDFDocument): PDFFont {
  const had = FONTS.get(doc);
  if (had) return had;
  // ⚠ `embedStandardFont` is the SYNCHRONOUS one. `embedFont` returns a promise
  // and is for files; a standard-14 font needs no bytes and no fontkit.
  const font = doc.embedStandardFont(StandardFonts.Helvetica);
  FONTS.set(doc, font);
  return font;
}

/** A number PDF can read — no exponents, no trailing noise. */
const fmt = (n: number): string => (Math.round(n * 100) / 100).toString();

/**
 * What the poster can SHOW of a model's name.
 *
 * ⛔⛔ **A FILE NAMED `構造.glb` COULD NOT BE EMBEDDED AT ALL** (measured 2026-10-02): the
 * poster is drawn in Helvetica, which is WinAnsi, and `widthOfTextAtSize` THROWS on a
 * character it cannot encode — so the whole embed failed, over a caption. And a name it
 * could encode but that was not ASCII (`Übersicht`, or the `…` this function's caller
 * adds to a long name) was written into the stream as UTF-8 and drawn as two wrong glyphs.
 *
 * ▶ So a character Helvetica cannot draw becomes `?` **in the picture only**, and the
 * text is written in the font's own encoding. The model's real name is carried whole by
 * `/UF`, `/Contents` and the asset name tree, which are text strings (`pdfText.ts`).
 */
function posterText(font: PDFFont, label: string): string {
  let out = "";
  for (const ch of label) {
    try {
      font.encodeText(ch);
      out += ch;
    } catch {
      out += "?";
    }
  }
  return out;
}

/**
 * An `/NM` nothing else in the document is using.
 *
 * ⚠ Minting one for an annotation **we are creating** is fine; minting one for a
 * third party's annotation is the line `window.ts` refuses to cross. The two
 * cases look similar and are not: one writes a key into somebody else's object
 * for our own convenience, this one names a thing we just made.
 */
function uniqueName(doc: PDFDocument, base: string): string {
  const taken = new Set<string>();
  for (const page of doc.getPages()) {
    for (const dict of pageAnnotDicts(doc, page)) {
      const nm = annotNM(dict);
      if (nm) taken.add(nm);
    }
  }
  let n = 1;
  while (taken.has(`${base}-${n}`)) n++;
  return `${base}-${n}`;
}

/**
 * Append one reference to a page's `/Annots`, creating the array only when the
 * page has none.
 *
 * ⚠ `page.node.set` is used ONLY in the create case. Where an array already
 * exists we `push` onto it, so no entry that was already in it is REPLACED or
 * re-pointed. ⚠ It will still be re-serialised by `save()` like every other
 * object — see the module header; the property that is measurable is that every
 * pre-existing annotation is still there and still says the same thing, which is
 * what `embed.safety.test.ts` checks with pdf.js.
 */
function appendAnnot(doc: PDFDocument, page: PDFPage, ref: PDFRef): void {
  const raw = page.node.get(PDFName.of("Annots"));
  let arr: PDFArray | undefined;
  if (raw instanceof PDFArray) arr = raw;
  else if (raw) {
    // ⚠ `lookup(x, PDFArray)` THROWS when `x` does not resolve to one — it does
    // not return undefined. That is the defect `pageAnnotDicts` was extracted to
    // fix; here the array itself is needed, so the guard is spelled out again.
    try {
      arr = doc.context.lookup(raw, PDFArray);
    } catch {
      arr = undefined;
    }
  }
  if (arr) arr.push(ref);
  // ⚠ A page whose `/Annots` is present but unusable gets a fresh array. The
  // alternative — refusing — would make a malformed entry somewhere else on the
  // sheet block a model the user asked for, and the old value is not readable by
  // anything here anyway.
  else page.node.set(PDFName.of("Annots"), doc.context.obj([ref]));
}
