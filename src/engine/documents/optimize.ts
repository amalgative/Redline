import { PDFDocument, PDFDict, PDFName, PDFArray, PDFObject, PDFRawStream, PDFRef, PDFStream } from "pdf-lib";
import { sweepOrphans, transitiveClosure } from "./objectGraph.ts";
import { isEncryptedPdf, ENCRYPTED_SKIP_REASON } from "./encryption.ts";

/**
 * Reduce File Size (§289) and Repair PDF (§291).
 *
 * Both are the same shape — load the file, change something structural, write it
 * back — so they share a module and a report type. Bytes in, bytes out, no
 * canvas and no stores, so both are testable against the real PDFs in `fixtures/`.
 *
 * ## What "reduce" can and cannot do here
 *
 * The two biggest wins in a real optimizer are **downsampling images** and
 * **subsetting fonts**. pdf-lib does neither: it does not decode image streams
 * and it cannot rebuild a font program. So this is honest about its scope — it
 * removes whole objects the document does not need, and rewrites the file so
 * unreferenced objects are dropped and the cross-reference table is packed.
 *
 * On a scanned drawing, whose bulk is one enormous JPEG per page, that will
 * save very little, and the dialog says so rather than letting the user conclude
 * the file is already optimal. ⚠ Do not "fix" that by adding a lossy image pass
 * without the owner's say-so: re-encoding a drawing's raster is a quality
 * decision, not a size one.
 *
 * ## Why a re-save shrinks anything at all
 *
 * A PDF that has been edited and saved repeatedly is a chain of incremental
 * updates: every superseded object is still in the file, reachable only by an
 * older cross-reference table. pdf-lib never PARSES those, so they are gone the
 * moment the file is loaded — measured on a hand-built incremental update, the
 * superseded revision is unreachable straight after `load()`. `useObjectStreams`
 * then packs the remaining small objects into compressed streams.
 *
 * ⚠⚠⚠ **AND THIS PARAGRAPH USED TO GO ON TO SAY *"pdf-lib serializes the object
 * GRAPH, so anything no longer referenced simply isn't written"*. IT IS FALSE,
 * AND IT MADE EVERY REMOVAL BELOW COSMETIC.** `save()` writes every indirect
 * object in the context, referenced or not. Measured 2026-09-02, one document
 * with a real payload behind each option:
 *
 * | option | key gone | **bytes gone** |
 * |---|---|---|
 * | attachments, javascript, metadata, thumbnails, pieceInfo, structureTree | yes, all six | **no, none** |
 *
 * The report claimed seven removals and the file went 1302 → 1234 bytes, with
 * all six payloads still extractable — *"removing them loses those files"* about
 * files that were still there. ⚠ **The half of the old sentence that is true is
 * the incremental-update half above**, which is why the mistake was plausible
 * and why it survived a green test suite: the fixture behind the attachments
 * test was an EMPTY name tree, so it had no payload to leave behind.
 * ✅ Objects this run detaches are now swept — `documents/objectGraph.ts`, the
 * same walk §179 uses.
 *
 * ⚠ **It can also make a file BIGGER**, and that is not a bug: a file already
 * written by a better serializer, or one using compression pdf-lib doesn't
 * reproduce, comes out larger. The caller must be told and must keep the
 * original — silently replacing a file with a bigger one, in a feature called
 * Reduce File Size, is the worst outcome available.
 */

/** One thing the analysis found that could be removed. */
export interface OptimizeCandidate {
  id: OptimizeOptionId;
  label: string;
  /** Why removing it is safe, or what it costs. */
  note: string;
  /** Rough size in bytes, when it can be measured. 0 = present but unmeasured. */
  bytes: number;
  present: boolean;
}

export type OptimizeOptionId =
  | "objectStreams"
  | "attachments"
  | "javascript"
  | "thumbnails"
  | "metadata"
  | "structureTree"
  | "pieceInfo";

export interface OptimizeOptions {
  /** Pack objects into compressed object streams. Always safe. */
  objectStreams: boolean;
  attachments: boolean;
  javascript: boolean;
  thumbnails: boolean;
  metadata: boolean;
  structureTree: boolean;
  pieceInfo: boolean;
}

/**
 * ⚠ Defaults remove only what a document does not need to RENDER or to be
 * re-opened faithfully. `structureTree` (accessibility tags) and `metadata`
 * (XMP) are OFF: both are content someone deliberately put there, and a
 * size-reduction feature that quietly strips accessibility is doing something
 * the user did not ask for.
 */
export const DEFAULT_OPTIMIZE_OPTIONS: OptimizeOptions = {
  objectStreams: true,
  attachments: false,
  javascript: true,
  thumbnails: true,
  metadata: false,
  structureTree: false,
  pieceInfo: true,
};

export interface OptimizeResult {
  bytes: Uint8Array;
  before: number;
  after: number;
  /** Negative when the rewrite grew the file. */
  saved: number;
  /** What was actually removed, by option id. */
  removed: OptimizeOptionId[];
  /** True when `after >= before` — the caller must not overwrite on this. */
  grew: boolean;
}

/** Total byte length of a stream object, when it is a raw (undecoded) one. */
function streamBytes(v: unknown): number {
  if (v instanceof PDFRawStream) return v.contents.length;
  if (v instanceof PDFStream) {
    try {
      return v.getContentsString().length;
    } catch {
      return 0;
    }
  }
  return 0;
}

/**
 * The document's `/Names` sub-dictionary, if it has one.
 *
 * ⚠ `get` returns whatever is stored, which for anything the writer registered
 * is a REFERENCE, not the dictionary. Reading it without resolving silently
 * finds nothing — so every removal under /Names quietly did nothing at all.
 */
function namesDict(doc: PDFDocument): PDFDict | undefined {
  const names = doc.catalog.get(PDFName.of("Names"));
  if (!names) return undefined;
  const resolved = doc.context.lookup(names);
  return resolved instanceof PDFDict ? resolved : undefined;
}

/**
 * Every place a DOCUMENT-level script can live, per §12.6.4.16 and §12.6.3.
 *
 * ⚠⚠⚠ **`/Names /JavaScript` IS NOT THE ONLY ONE, AND THE OPTION'S OWN NOTE
 * NAMED THE ONE IT MISSED.** It read the name tree alone and called the result
 * *"scripts that run on open"* — but the entry literally named for running on
 * open is the catalogue's `/OpenAction`, and `/AA` holds the will-close,
 * will-save and will-print ones. Measured 2026-09-02: a document whose only
 * script was an `/OpenAction` `/JavaScript` action reported **no JavaScript at
 * all**, and the script survived a run with the option ON.
 *
 * ⚠⚠ **`/OpenAction` IS NOT ALWAYS A SCRIPT.** §12.3.2 lets it be a destination
 * ARRAY — "open at page 4, fit width" — and §12.6.4 lets it be any action kind.
 * Deleting it on presence would throw away a perfectly ordinary opening view, so
 * it is removed only when it resolves to a dictionary with `/S /JavaScript`.
 * Same for each `/AA` entry, which is why they go one key at a time.
 *
 * ⚠ **DOCUMENT level is the boundary, and it is chosen rather than accidental.**
 * A form field's `/AA` calculation script and an annotation's `/A` are part of
 * that field or that markup; taking them out under an option called *Document
 * JavaScript* would break a working form to save a few hundred bytes.
 */
function javaScriptHomes(doc: PDFDocument): {
  names: boolean;
  openAction: boolean;
  additional: PDFName[];
} {
  const isJs = (v: PDFObject | undefined): boolean => {
    if (!v) return false;
    const d = doc.context.lookup(v);
    return d instanceof PDFDict && String(d.get(PDFName.of("S"))) === "/JavaScript";
  };
  const additional: PDFName[] = [];
  const aa = doc.catalog.get(PDFName.of("AA"));
  const aaDict = aa ? doc.context.lookup(aa) : undefined;
  if (aaDict instanceof PDFDict) {
    for (const k of aaDict.keys()) if (isJs(aaDict.get(k))) additional.push(k);
  }
  return {
    names: !!namesDict(doc)?.get(PDFName.of("JavaScript")),
    openAction: isJs(doc.catalog.get(PDFName.of("OpenAction"))),
    additional,
  };
}

/** One file attached by an annotation rather than through the name tree. */
interface AttachmentAnnot {
  /** The page whose `/Annots` names it. */
  page: PDFDict;
  /** The annotation itself, and its `/Popup` companion if it has one. */
  refs: PDFRef[];
}

/**
 * Files attached as `/FileAttachment` ANNOTATIONS — §12.5.6.15, the pin or
 * paperclip a user drops on a sheet.
 *
 * ⚠⚠⚠ **A PDF HOLDS ATTACHMENTS IN TWO UNRELATED PLACES AND THIS FEATURE READ
 * ONE.** Measured 2026-09-02: a document whose only attachment was an annotation
 * reported *"File attachments: not present"*, and the payload survived a run
 * with that option ON. ▶ **The owner ruled 2026-09-02: treat it as an attachment** —
 * the checkbox counts it and ticking it takes the annotation with the file,
 * which is what Acrobat's and Revu's attachment panels imply, both listing
 * annotation-borne files beside name-tree ones.
 *
 * ⚠⚠ **THE `/Popup` GOES WITH IT, and the rule is `removeAnnots.ts`'s, not a new
 * one:** *"a removed parent removes its popup — it is a view of content that has
 * gone, and leaving it dangles a reference."* The popup is its own entry in
 * `/Annots`, so dropping only the parent leaves a bubble whose `/Parent` names a
 * deleted object.
 *
 * ⚠ **`/Annots` is read with pdf-lib's accessor**, which resolves the array
 * reference. `/Annots` is not inheritable, so no ascent is wanted here — the
 * §7.7.3.4 fix earlier today applies to `/Resources` and the boxes, not to this.
 */
function attachmentAnnots(doc: PDFDocument): AttachmentAnnot[] {
  const out: AttachmentAnnot[] = [];
  for (const page of doc.getPages()) {
    const annots = page.node.Annots();
    if (!annots) continue;
    for (let i = 0; i < annots.size(); i++) {
      const ref = annots.get(i);
      if (!(ref instanceof PDFRef)) continue;
      const d = doc.context.lookup(ref);
      if (!(d instanceof PDFDict)) continue;
      if (String(d.get(PDFName.of("Subtype"))) !== "/FileAttachment") continue;
      const refs = [ref];
      const popup = d.get(PDFName.of("Popup"));
      if (popup instanceof PDFRef) refs.push(popup);
      out.push({ page: page.node, refs });
    }
  }
  return out;
}

/**
 * What this document is carrying that could go (§289 "analyzes … and determines
 * unused elements that can be removed").
 *
 * Sizes are approximate on purpose: an object's true cost includes everything
 * only it references, which needs a full reachability walk per candidate. The
 * dialog presents these as estimates rather than promises.
 */
export async function analyzeDocument(bytes: ArrayBuffer): Promise<OptimizeCandidate[]> {
  const doc = await PDFDocument.load(bytes, {
    updateMetadata: false,
    throwOnInvalidObject: false,
  });
  const names = namesDict(doc);
  const pages = doc.getPages();

  let thumbBytes = 0;
  let thumbs = 0;
  let pieceBytes = 0;
  let pieces = 0;
  for (const p of pages) {
    const t = p.node.get(PDFName.of("Thumb"));
    if (t) {
      thumbs++;
      thumbBytes += streamBytes(doc.context.lookup(t));
    }
    const pi = p.node.get(PDFName.of("PieceInfo"));
    if (pi) {
      pieces++;
      pieceBytes += 512; // unmeasurable without a walk; a token estimate
    }
  }

  const meta = doc.catalog.get(PDFName.of("Metadata"));
  const struct = doc.catalog.get(PDFName.of("StructTreeRoot"));
  const embedded = names?.get(PDFName.of("EmbeddedFiles"));
  const attachAnnots = attachmentAnnots(doc);
  const js = javaScriptHomes(doc);
  const anyJs = js.names || js.openAction || js.additional.length > 0;

  return [
    {
      id: "objectStreams",
      label: "Rewrite and compress the file structure",
      note: "Drops objects left behind by previous saves and packs the rest. Always safe.",
      bytes: 0,
      present: true,
    },
    {
      id: "pieceInfo",
      label: `Private application data${pieces ? ` (${pieces} page${pieces === 1 ? "" : "s"})` : ""}`,
      note: "Working data the authoring CAD/PDF tool stashed on the page. Nothing reads it here.",
      bytes: pieceBytes,
      present: pieces > 0,
    },
    {
      id: "thumbnails",
      label: `Embedded page thumbnails${thumbs ? ` (${thumbs})` : ""}`,
      note: "This app renders its own thumbnails, so the stored ones are dead weight.",
      bytes: thumbBytes,
      present: thumbs > 0,
    },
    {
      id: "javascript",
      label: "Document JavaScript",
      note: "Document-level scripts — on open, close, save and print. Not executed here. Scripts belonging to a form field or a markup are left alone.",
      bytes: 0,
      present: anyJs,
    },
    {
      id: "attachments",
      label: "File attachments",
      note: "⚠ Real content someone attached. Removing them loses those files — including any attachment placed on a page, whose pin goes with it.",
      bytes: 0,
      present: !!embedded || attachAnnots.length > 0,
    },
    {
      id: "metadata",
      label: "XMP metadata",
      note: "⚠ Title, author and provenance a document-control system may rely on.",
      bytes: streamBytes(meta ? doc.context.lookup(meta) : undefined),
      present: !!meta,
    },
    {
      id: "structureTree",
      label: "Accessibility tags (structure tree)",
      note: "⚠ Removing this makes the PDF unusable with a screen reader.",
      bytes: 0,
      present: !!struct,
    },
  ];
}

/**
 * §289 — rewrite the document, dropping what `options` allows.
 *
 * ⚠ The result is REPORTED, never applied here. `grew` exists so the caller can
 * refuse to overwrite: a Reduce File Size that hands back a bigger file and says
 * nothing is worse than one that does nothing.
 */
export async function reduceFileSize(
  bytes: ArrayBuffer,
  options: Partial<OptimizeOptions> = {},
): Promise<OptimizeResult> {
  const opt = { ...DEFAULT_OPTIMIZE_OPTIONS, ...options };
  /**
   * ⚠⚠ **REFUSED BY NAME, AND THIS PATH WAS ONLY SAFE BY ACCIDENT.**
   *
   * Nothing here passed `ignoreEncryption`, so pdf-lib threw on an encrypted
   * file and the corrupt output below was never produced. That was correct
   * behaviour arrived at incidentally: the protection was the ABSENCE of an
   * option, and pdf-lib's message — which recommends adding it — was shown to
   * the user raw (`OptimizeDialog.tsx` renders `e.message`). A user following
   * that advice, or a maintainer adding the option for the same sound-sounding
   * reason `repairPdf` has one, would have turned this into `combine`'s defect.
   *
   * ⚠⚠⚠ **AND THE STAKE HERE IS HIGHER THAN A NOISY PAGE — see the save below.**
   * `doc.save({ useObjectStreams: opt.objectStreams })` defaults to **`true`**
   * (`DEFAULT_OPTIMIZE_OPTIONS`). Objects inside an `ObjStm` must NOT be
   * individually encrypted — the container is — so an encrypted document
   * re-saved through this path produces a file **no conforming reader can
   * open**, not merely one that renders as noise.
   * ⚠ The WRITING side of this rule belongs in `engine/security/` and IS NOT IN
   * THE TREE YET — Security SET is paused. Do not add a file-and-line citation
   * here until it lands: a comment pointing at a missing file reads as a
   * DELETED FEATURE to the next session.
   *
   * ▶ So the refusal is explicit now, and the dependency is written down instead
   * of being a property nobody had noticed.
   */
  if (await isEncryptedPdf(bytes)) throw new Error(ENCRYPTED_SKIP_REASON);
  const doc = await PDFDocument.load(bytes, {
    updateMetadata: false,
    throwOnInvalidObject: false,
  });
  const removed: OptimizeOptionId[] = [];

  /**
   * ⚠⚠⚠ **UNLINKING IS NOT REMOVING, AND EVERY OPTION HERE BELIEVED IT WAS.**
   * `save()` writes every indirect object in the context — see the header. So
   * each removal below records the REFERENCE it detached, and the objects that
   * reference reaches are deleted at the end once nothing else wants them.
   * ⚠⚠ **A VALUE, NOT ONLY A REFERENCE.** `/Names` holds `/EmbeddedFiles` as an
   * inline dictionary on plenty of files: that value vanishes with its key and
   * has nothing to sweep, while the filespecs and file streams UNDER it are
   * indirect and would be left behind. `transitiveClosure` walks either shape.
   */
  const detached: unknown[] = [];
  const doom = (v: unknown): void => { if (v !== undefined) detached.push(v); };

  const names = namesDict(doc);
  const attachAnnots = opt.attachments ? attachmentAnnots(doc) : [];
  if (opt.attachments && (names?.get(PDFName.of("EmbeddedFiles")) || attachAnnots.length)) {
    if (names?.get(PDFName.of("EmbeddedFiles"))) {
      doom(names.get(PDFName.of("EmbeddedFiles")));
      names.delete(PDFName.of("EmbeddedFiles"));
    }
    /* The owner's ruling, 2026-09-02: a file attached by an annotation IS an
       attachment. Its `/Popup` goes with it — `attachmentAnnots`. */
    for (const a of attachAnnots) {
      const list = a.page.lookup(PDFName.of("Annots"), PDFArray);
      if (!list) continue;
      const doomed = new Set(a.refs.map(String));
      const keep = list.asArray().filter((v) => !(v instanceof PDFRef) || !doomed.has(String(v)));
      a.page.set(PDFName.of("Annots"), doc.context.obj(keep));
      // An /Annots left with nothing in it claims the page has markups it does
      // not — the same reasoning as the empty /AA below.
      if (keep.length === 0) a.page.delete(PDFName.of("Annots"));
      for (const r of a.refs) doom(r);
    }
    removed.push("attachments");
  }
  if (opt.javascript) {
    // ⚠ Every DOCUMENT-level home, not just the name tree — see `javaScriptHomes`.
    const js = javaScriptHomes(doc);
    if (js.names) { doom(names!.get(PDFName.of("JavaScript"))); names!.delete(PDFName.of("JavaScript")); }
    if (js.openAction) { doom(doc.catalog.get(PDFName.of("OpenAction"))); doc.catalog.delete(PDFName.of("OpenAction")); }
    if (js.additional.length) {
      const aaRef = doc.catalog.get(PDFName.of("AA"));
      const aa = doc.context.lookup(aaRef) as PDFDict;
      for (const k of js.additional) { doom(aa.get(k)); aa.delete(k); }
      // An /AA with nothing left in it claims the document has trigger actions
      // when it no longer does.
      if (aa.keys().length === 0) { doom(aaRef); doc.catalog.delete(PDFName.of("AA")); }
    }
    if (js.names || js.openAction || js.additional.length) removed.push("javascript");
  }
  if (opt.metadata && doc.catalog.get(PDFName.of("Metadata"))) {
    doom(doc.catalog.get(PDFName.of("Metadata")));
    doc.catalog.delete(PDFName.of("Metadata"));
    removed.push("metadata");
  }
  if (opt.structureTree && doc.catalog.get(PDFName.of("StructTreeRoot"))) {
    doom(doc.catalog.get(PDFName.of("StructTreeRoot")));
    doom(doc.catalog.get(PDFName.of("MarkInfo")));
    doc.catalog.delete(PDFName.of("StructTreeRoot"));
    // /MarkInfo only describes the tree that has just gone; leaving it behind
    // claims the file is tagged when it no longer is.
    doc.catalog.delete(PDFName.of("MarkInfo"));
    removed.push("structureTree");
  }

  let droppedThumb = false;
  let droppedPiece = false;
  for (const p of doc.getPages()) {
    if (opt.thumbnails && p.node.get(PDFName.of("Thumb"))) {
      doom(p.node.get(PDFName.of("Thumb")));
      p.node.delete(PDFName.of("Thumb"));
      droppedThumb = true;
    }
    if (opt.pieceInfo && p.node.get(PDFName.of("PieceInfo"))) {
      doom(p.node.get(PDFName.of("PieceInfo")));
      p.node.delete(PDFName.of("PieceInfo"));
      droppedPiece = true;
    }
  }
  if (droppedThumb) removed.push("thumbnails");
  if (droppedPiece) removed.push("pieceInfo");
  if (opt.objectStreams) removed.push("objectStreams");

  /*
   * ⚠⚠ **ONLY WHAT THIS RUN DETACHED, AND THAT IS THE DESIGN.** The closure is
   * expanded from those references and then filtered by the finished document's
   * reference COUNTS, so an object a surviving page still names — a thumbnail
   * two pages share, a `/StructTreeRoot` element that points back at a page —
   * stays. It is not a garbage collector: unreferenced objects the file ARRIVED
   * with are left alone, because a reference the walk cannot see would make
   * general collection destructive.
   */
  sweepOrphans(doc, transitiveClosure(doc, detached));

  /**
   * ⚠⚠ **`useObjectStreams` DEFAULTS TO TRUE HERE, AND THAT IS ONLY SAFE BECAUSE
   * THE ENTRY REFUSES ENCRYPTED INPUT.** Objects inside an `ObjStm` must not be
   * individually encrypted — the container is — so an encrypted document reaching
   * this line would be written as a file **no conforming reader can open**, which
   * is a worse outcome than the noisy page an unencrypted-but-ciphertext save
   * gives. ⚠ The writing side states the same rule and saves with `false` for
   * it — but that code is NOT IN THE TREE YET (Security SET, paused), so it is
   * deliberately not cited by file and line here.
   * ▶ Before relaxing the guard at the top of this function, come back here.
   */
  const out = await doc.save({ useObjectStreams: opt.objectStreams });
  const before = bytes.byteLength;
  const after = out.length;
  return { bytes: out, before, after, saved: before - after, removed, grew: after >= before };
}

export interface RepairResult {
  bytes: Uint8Array;
  before: number;
  after: number;
  /** What the rebuild found and normalised, for the confirmation. */
  notes: string[];
}

/**
 * §291 — rebuild the file's structure to address display issues.
 *
 * The repair IS the round trip. A PDF that renders wrongly usually has a broken
 * cross-reference table, objects an editor left dangling, or a page tree whose
 * inherited attributes have gone missing; parsing the object graph and
 * serializing it afresh regenerates the xref, drops the unreachable, and writes
 * a single clean revision.
 *
 * ⚠ `throwOnInvalidObject: false` is the point of the feature, not laziness —
 * refusing to parse a damaged file is exactly the behaviour Repair exists to get
 * past. ⚠ It cannot recover content that is genuinely gone; a truncated file
 * comes back as a smaller, valid file that is still missing those pages, and the
 * notes say what was found rather than implying a rescue.
 */
export async function repairPdf(bytes: ArrayBuffer): Promise<RepairResult> {
  /**
   * ⚠⚠⚠ **REFUSED BY NAME — AND THIS IS A DELIBERATE NARROWING, NOT A BUG FIX
   * THAT COST NOTHING.**
   *
   * Measured 2026-09-07 against a genuine V1/R2 file from `encryptedFixture.ts`,
   * Repair on an encrypted document returned **no error at all**:
   *
   *     before 847 -> after 866
   *     notes: ["1 page read.",
   *             "Cross-reference table rebuilt and the file written as a single revision."]
   *     and the output could NOT be re-opened: "Input document … is encrypted"
   *
   * A feature called Repair reported rebuilding the cross-reference table and
   * produced a file this product cannot open. `ignoreEncryption` below does not
   * decrypt — it parses with every stream still ciphertext.
   *
   * ⚠ **WHAT THIS COSTS, stated because the owner accepted it knowingly (2026-09-07):**
   * a file whose `/Encrypt` dictionary is merely CORRUPT — as opposed to a file
   * that is genuinely encrypted — is exactly what Repair ought to fix, and this
   * refusal blocks it. The trade was taken for the simpler guard.
   * ▶ **The way back is `securityHandlerOf` in `encryption.ts`**, which reads the
   * handler from the raw bytes: it can tell "encrypted" from "malformed
   * encryption dictionary", which is the distinction that would let Repair keep
   * the second case. Whoever wants that split should start there rather than
   * re-deriving this argument.
   *
   * ⚠ NOT a total barrier, and saying so rather than implying otherwise:
   * `isEncryptedPdf` returns `false` for a file it cannot parse at all, so a
   * document broken badly enough still reaches the load below — which is what
   * the `ignoreEncryption` there is for, and why it stays.
   */
  if (await isEncryptedPdf(bytes)) throw new Error(ENCRYPTED_SKIP_REASON);
  const notes: string[] = [];
  const doc = await PDFDocument.load(bytes, {
    updateMetadata: false,
    throwOnInvalidObject: false,
    // A file that is broken enough to need repairing is often broken in its
    // encryption dictionary too; refusing there would block the whole feature.
    ignoreEncryption: true,
  });

  const pages = doc.getPages();
  notes.push(`${pages.length} page${pages.length === 1 ? "" : "s"} read.`);

  // A page with no /MediaBox is one of the classic "displays wrongly" faults:
  // viewers each guess a different default size.
  //
  // ⚠⚠⚠ **AND THE TEST FOR IT WAS A ONE-LEVEL WALK, WHICH IS DESTRUCTIVE ON A
  // NESTED PAGE TREE.** §7.7.3.4 makes `/MediaBox` INHERITABLE and §7.7.3.2 lets
  // the page tree be any depth — a large set is routinely written as a balanced
  // tree, so a leaf's box can live on its GRANDparent. The old check read the
  // leaf and then `Parent()` and stopped, so such a page looked boxless and was
  // "repaired" to US Letter: measured 2026-09-02, a 1224×792 sheet came back
  // 612×792 with the note claiming it had been fixed. **A feature called Repair
  // resizing a real sheet and reporting it as a repair is the worst available
  // shape of this bug.** `getInheritableAttribute` ascends the whole tree, which
  // is the same accessor `applyRedactions` already uses for `/Resources`.
  // ⚠ It must stay a PRESENCE test — `p.node.MediaBox()` looks equivalent and is
  // not: it THROWS when nothing in the ascent has one, which is exactly the case
  // this branch exists to find.
  let fixedBoxes = 0;
  for (const p of pages) {
    if (!p.node.getInheritableAttribute(PDFName.of("MediaBox"))) {
      p.setMediaBox(0, 0, 612, 792);
      fixedBoxes++;
    }
  }
  if (fixedBoxes) notes.push(`${fixedBoxes} page(s) had no MediaBox; set to US Letter.`);

  // A missing or malformed /Type on the catalogue makes some viewers refuse the
  // file outright.
  if (doc.catalog.get(PDFName.of("Type")) === undefined) {
    doc.catalog.set(PDFName.of("Type"), PDFName.of("Catalog"));
    notes.push("Catalogue had no /Type; restored.");
  }

  // /Annots that is not an array is a common editor artefact and makes the
  // annotation layer vanish silently.
  let fixedAnnots = 0;
  for (const p of pages) {
    const a = p.node.get(PDFName.of("Annots"));
    if (a !== undefined && !(doc.context.lookup(a) instanceof PDFArray)) {
      p.node.delete(PDFName.of("Annots"));
      fixedAnnots++;
    }
  }
  if (fixedAnnots) notes.push(`${fixedAnnots} page(s) had a malformed /Annots; removed.`);

  const out = await doc.save({ useObjectStreams: false });
  notes.push("Cross-reference table rebuilt and the file written as a single revision.");
  return { bytes: out, before: bytes.byteLength, after: out.length, notes };
}

/** Human file size — matches `properties.ts`'s formatting. */
export function formatSize(n: number): string {
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}

/** "12%" saved, or "0%" when nothing was. Never negative — `grew` says that. */
export function savedPercent(before: number, after: number): number {
  if (before <= 0 || after >= before) return 0;
  return Math.round(((before - after) / before) * 100);
}
