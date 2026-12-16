import { nameTreePairs } from "../documents/nameTree.ts";
import { decodePDFRawStream, PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFRawStream, PDFRef, PDFStream, PDFString } from "pdf-lib";
import { sweepOrphans, transitiveClosure } from "../documents/objectGraph";
import { pdfText } from "../pdfText";

/**
 * A PDF's embedded files (Feature_list.md §1109-1121).
 *
 * §1110: "The File Attachments section lists any attachments saved in the
 * current document. Select a file, then use the tools … to open, save, or delete
 * it."
 *
 * ⚠ **There are TWO places a PDF keeps an attachment, and a reader that knows
 * only one silently loses half of them:**
 *  - the document-level `/Names /EmbeddedFiles` name tree — what Acrobat's
 *    "Attachments" pane shows, and what `Add New` writes; and
 *  - a `/FileAttachment` ANNOTATION — a pin on a page, which is what Revu's
 *    File Attachment tool (§653) drops.
 *
 * Both are read here, and an annotation-sourced one carries its page so the list
 * can say where it is. Before this they were only *preserved* (R5) — present in
 * the file, invisible in the app, and impossible to get back out.
 */

export interface PdfAttachment {
  /** Filename as the PDF records it (`/UF` preferred over `/F` — it is the
   *  Unicode one, and a non-ASCII name arrives mangled otherwise). */
  name: string;
  /** `/Desc`, or a `/FileAttachment`'s `/Contents`. */
  description: string;
  /** The embedded bytes. Empty when the filespec references an EXTERNAL file
   *  rather than embedding one — which is legal, and must not read as an empty
   *  attachment the user can "save". */
  bytes: Uint8Array;
  /** `/Subtype` of the embedded stream, e.g. `text/plain`. */
  mime: string;
  /** 0-based page, when this came from a `/FileAttachment` annotation. */
  page?: number;
  /** True when the filespec points at an external path with nothing embedded. */
  external: boolean;
}

const textOf = (v: unknown): string | undefined =>
  v instanceof PDFString || v instanceof PDFHexString ? v.decodeText() : undefined;

/** Pull one filespec dictionary into an entry, or null if it isn't one. */
function readFileSpec(doc: PDFDocument, spec: unknown, page?: number, contents?: string): PdfAttachment | null {
  const d = doc.context.lookup(spec as PDFRef);
  if (!(d instanceof PDFDict)) return null;
  // `/UF` is the Unicode filename and wins over `/F` — a name with anything
  // outside ASCII comes back mangled from `/F` alone.
  const name = textOf(d.get(PDFName.of("UF"))) ?? textOf(d.get(PDFName.of("F")));
  if (!name) return null;

  const ef = doc.context.lookup(d.get(PDFName.of("EF")));
  let bytes = new Uint8Array();
  let mime = "";
  if (ef instanceof PDFDict) {
    const stream = doc.context.lookup(ef.get(PDFName.of("F")) ?? ef.get(PDFName.of("UF")));
    if (stream instanceof PDFStream) {
      // ⚠ On a LOADED document an embedded file is a `PDFRawStream` whose
      // contents are still ENCODED — almost always `/FlateDecode`, since that is
      // what every producer writes. Handing `getContents()` straight over looks
      // right (non-empty bytes, a plausible size) and writes a corrupt file:
      // measured, a 240-byte text attachment comes back as 23 bytes of zlib.
      // It must be decoded, and a codec we don't support must fall through to
      // "present but not extractable" rather than to garbage.
      if (stream instanceof PDFRawStream) {
        try {
          bytes = decodePDFRawStream(stream).decode();
        } catch {
          bytes = new Uint8Array();
        }
      }
      const sub = stream.dict.get(PDFName.of("Subtype"));
      if (sub instanceof PDFName) mime = sub.asString().replace(/^\//, "").replace(/#2F/gi, "/");
    }
  }
  return {
    name,
    description: contents ?? textOf(d.get(PDFName.of("Desc"))) ?? "",
    bytes,
    mime,
    ...(page != null ? { page } : {}),
    // No `/EF` at all means the filespec references a file OUTSIDE the document.
    external: !(ef instanceof PDFDict),
  };
}

/**
 * Walk a name tree, which may be a single node or nested `/Kids`.
 *
 * ⚠⚠ **The walk itself now lives in `documents/nameTree.ts`.** This repo had
 * three copies of it and they disagreed about surviving a cycle: this one had
 * NO guard and crashed with `RangeError: Maximum call stack size exceeded` on a
 * 700-byte PDF whose `/Kids` listed its own node, while the other two read it
 * correctly. One walk means one place for that to be right.
 *
 * ⚠ Values are kept RAW — `readFileSpec` resolves them itself, and a filespec
 * carries its own name, so the keys are discarded here. That is the difference
 * `outlineRead.ts` documented between the two readers, and it survives.
 */
function walkNameTree(doc: PDFDocument, node: unknown, out: unknown[]): void {
  for (const [, spec] of nameTreePairs(doc, node)) out.push(spec);
}

/**
 * Every attachment in a document, from both places a PDF keeps them.
 *
 * ⚠ Deduplicated by name + size: a `/FileAttachment` annotation's filespec is
 * routinely ALSO listed in `/Names /EmbeddedFiles` (Acrobat writes both), and
 * listing it twice would have a user save the same file two ways and wonder
 * which is real. The annotation-sourced entry wins, because it knows the page.
 */
export async function readAttachments(bytes: ArrayBuffer): Promise<PdfAttachment[]> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: false });
  const out: PdfAttachment[] = [];

  // 1. Page annotations first, so their page-aware entries win the dedupe.
  doc.getPages().forEach((page, index) => {
    const annots = page.node.Annots();
    if (!annots) return;
    for (const ref of annots.asArray()) {
      const a = doc.context.lookup(ref);
      if (!(a instanceof PDFDict)) continue;
      const sub = a.get(PDFName.of("Subtype"));
      if (!(sub instanceof PDFName) || sub.asString() !== "/FileAttachment") continue;
      const entry = readFileSpec(doc, a.get(PDFName.of("FS")), index, textOf(a.get(PDFName.of("Contents"))));
      if (entry) out.push(entry);
    }
  });

  // 2. The document-level name tree.
  const names = doc.context.lookup(doc.catalog.get(PDFName.of("Names")));
  if (names instanceof PDFDict) {
    const specs: unknown[] = [];
    walkNameTree(doc, names.get(PDFName.of("EmbeddedFiles")), specs);
    for (const spec of specs) {
      const entry = readFileSpec(doc, spec);
      if (entry) out.push(entry);
    }
  }

  // 3. `/AF` — associated files. ⚠ A filespec listed ONLY here is invisible
  //    without this, so a user cannot even see it to delete it.
  for (const { arr } of associatedFileArrays(doc)) {
    for (const spec of arr.asArray()) {
      const entry = readFileSpec(doc, spec);
      if (entry) out.push(entry);
    }
  }

  const seen = new Set<string>();
  return out.filter((a) => {
    // The separator is written as an ESCAPE, never as a literal NUL byte in
    // the source. A raw NUL makes `grep` and `file` treat this whole module as
    // BINARY and skip it silently — an audit of attachments then returns zero
    // hits and reads as "nothing here", which defeats HANDOFF's "grep for
    // every whitelist it must cross". Runtime behaviour is identical.
    // Guarded repo-wide by engine/sourceHygiene.test.ts.
    const key = `${a.name}\u0000${a.bytes.length}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * The `/AF` **associated files** arrays — PDF 2.0 §14.13, and the THIRD place a
 * PDF keeps a filespec.
 *
 * ⚠⚠⚠ **THIS FILE'S OWN HEADER SAID THERE WERE TWO, AND IT COST THE DELETE
 * BUTTON.** Measured 2026-09-02: pdf-lib's `attach()` writes the filespec into
 * `/Names /EmbeddedFiles` **and** into the catalogue's `/AF` — so every document
 * this app attaches to carries both. `deleteAttachment` cleared the two places
 * it knew about, the panel agreed the file was gone, and the filespec stayed
 * REACHABLE through `/AF` with its bytes intact. A PDF 2.0 viewer still lists it.
 * The 2026-09-02 shape again: *a decision taken from a scan covering only some
 * of the containers.*
 *
 * ⚠⚠⚠ **AND IT IS FOUND BY WALKING THE GRAPH, NOT BY LISTING THE PLACES IT CAN
 * BE.** §14.13.2 lets `/AF` hang off the catalogue, a page, an annotation, a form
 * or image XObject, or a structure element. The first version of this function
 * listed the catalogue and the pages — **which is the exact shape that was wrong
 * fifteen times on 2026-09-02: a decision taken from a scan covering only some of
 * the containers.** An enumeration is a claim about a list somebody has to keep
 * right; a reachability walk cannot be short.
 *
 * ⚠ It walks from the same roots `objectGraph.ts` uses, so an `/AF` on an object
 * nothing can reach is not found — which is correct: a filespec no viewer can
 * reach is not an attachment this feature is failing to delete. ⚠ Depth-bounded
 * for the same reason as the sweep; the bound is generous and a document that
 * exceeds it is malformed.
 */
function associatedFileArrays(doc: PDFDocument): { holder: PDFDict; arr: PDFArray }[] {
  const ctx = doc.context;
  const out: { holder: PDFDict; arr: PDFArray }[] = [];
  const seen = new Set<string>();
  const seenDicts = new Set<PDFDict>();

  const visit = (o: unknown, depth: number): void => {
    if (depth > 64) return;
    if (o instanceof PDFRef) {
      if (seen.has(String(o))) return;
      seen.add(String(o));
      visit(ctx.lookup(o), depth);
      return;
    }
    if (o instanceof PDFArray) {
      for (const v of o.asArray()) visit(v, depth + 1);
      return;
    }
    if (o instanceof PDFRawStream) {
      visit(o.dict, depth + 1);
      return;
    }
    if (o instanceof PDFDict) {
      // ⚠ A DIRECT dictionary can be reached by more than one path and has no
      // ref to dedupe on, so it is tracked separately — without this a document
      // whose page tree shares an inline dict is walked repeatedly.
      if (seenDicts.has(o)) return;
      seenDicts.add(o);
      const af = ctx.lookup(o.get(PDFName.of("AF")));
      if (af instanceof PDFArray) out.push({ holder: o, arr: af });
      for (const [, v] of o.entries()) visit(v, depth + 1);
    }
  };

  visit(doc.catalog, 0);
  const trailer = ctx.trailerInfo as Record<string, unknown> | undefined;
  if (trailer) for (const k of ["Root", "Info", "Encrypt", "ID"]) visit(trailer[k], 0);
  return out;
}

/** Human size for the list — an attachment's whole point is that it's a file. */
export function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

/**
 * Can this entry actually be written to disk?
 *
 * An external filespec, or a compressed stream we didn't decode, is REPORTED as
 * present-but-not-extractable rather than saved as an empty or garbled file —
 * the same rule the XFDF vault follows: preserved is not the same as understood.
 */
export function isSaveable(a: PdfAttachment): boolean {
  return !a.external && a.bytes.length > 0;
}

/** Why an entry can't be saved, for the disabled button's tooltip. */
export function unsaveableReason(a: PdfAttachment): string | null {
  if (a.external) return "This filespec points at a file outside the PDF — there is nothing embedded to save.";
  if (!a.bytes.length) return "The embedded stream is compressed in a form we don't decode yet, so saving it would produce a garbled file.";
  return null;
}

/* ── writing (§1119 Add New, §1121 Delete) ───────────────────────────────── */

/**
 * Embed a file as a document-level attachment.
 *
 * Added to `/Names /EmbeddedFiles` rather than as a page annotation: §1119's
 * "Adds a file … to the current document" is document-level, and an annotation
 * would need a position on a page the user never chose.
 *
 * ⚠ Returns NEW bytes. Nothing here mutates the document in place, so a caller
 * that fails to swap them has simply not applied the change — rather than
 * half-applied it.
 */
export async function addAttachment(
  pdf: ArrayBuffer,
  file: { name: string; bytes: Uint8Array; mime?: string; description?: string },
): Promise<Uint8Array> {
  const doc = await PDFDocument.load(pdf, { updateMetadata: false, throwOnInvalidObject: false });
  await doc.attach(file.bytes, file.name, {
    ...(file.mime ? { mimeType: file.mime } : {}),
    ...(file.description ? { description: file.description } : {}),
  });
  return doc.save();
}

/**
 * Remove an attachment by name, from every place a PDF can hold it.
 *
 * ⚠ Removing it from the name tree alone is not deletion. A `/FileAttachment`
 * ANNOTATION keeps its own filespec, so the file would still be embedded and
 * still listed here — the user would delete it, see it come back, and be right
 * to distrust the button. Any annotation whose filespec names the same file goes
 * too.
 *
 * ⚠ The rebuilt tree is a single flat node. A name tree MAY be nested via
 * `/Kids`, and collapsing one is legal — the alternative is editing an arbitrary
 * B-tree in place, which risks corrupting a structure we only need to be able to
 * read back.
 *
 * ⚠⚠⚠ **AND UNLINKING IT FROM BOTH PLACES IS STILL NOT DELETING IT — THE NOTE
 * ABOVE WAS ONE LEVEL SHORT.** pdf-lib's `save()` writes every indirect object
 * in the context, referenced or not (measured 2026-09-02). So the filespec and
 * the **embedded file stream** stayed in the document: the attachment vanished
 * from the panel and from every viewer's list, and its bytes came back out of
 * the saved file intact. **For a delete button on a confidential attachment that
 * is the whole feature failing quietly** — the user has every reason to believe
 * the file is gone.
 * ✅ The objects this call detaches are swept — `documents/objectGraph.ts`, the
 * same walk §179 and §289 use. ⚠ A filespec a SECOND attachment still names is
 * kept, because the sweep decides by reachability rather than by who detached it.
 */
export async function deleteAttachment(pdf: ArrayBuffer, name: string): Promise<Uint8Array> {
  const doc = await PDFDocument.load(pdf, { updateMetadata: false, throwOnInvalidObject: false });

  /** What this call unlinked, for the sweep at the end. ⚠ Values, not only refs:
      `/EmbeddedFiles` is commonly an inline dictionary, which vanishes with its
      key while the filespecs UNDER it are indirect and would be left behind. */
  const detached: unknown[] = [];

  const nameOfSpec = (spec: unknown): string | undefined => {
    const d = doc.context.lookup(spec as PDFRef);
    if (!(d instanceof PDFDict)) return undefined;
    return textOf(d.get(PDFName.of("UF"))) ?? textOf(d.get(PDFName.of("F")));
  };

  // 1. Rebuild the name tree without it.
  const names = doc.context.lookup(doc.catalog.get(PDFName.of("Names")));
  if (names instanceof PDFDict) {
    const specs: unknown[] = [];
    walkNameTree(doc, names.get(PDFName.of("EmbeddedFiles")), specs);
    const keep = specs.filter((sp) => nameOfSpec(sp) !== name);
    if (keep.length !== specs.length) {
      for (const sp of specs) if (nameOfSpec(sp) === name) detached.push(sp);
      const flat: unknown[] = [];
      for (const sp of keep) flat.push(pdfText(nameOfSpec(sp) ?? ""), sp);
      if (flat.length) {
        names.set(
          PDFName.of("EmbeddedFiles"),
          doc.context.obj({ Names: doc.context.obj(flat as never) }),
        );
      } else {
        // An empty `/EmbeddedFiles` is meaningless; drop the key entirely.
        names.delete(PDFName.of("EmbeddedFiles"));
      }
    }
  }

  // 2. Drop any /FileAttachment annotation pointing at the same file.
  for (const page of doc.getPages()) {
    const annots = page.node.Annots();
    if (!annots) continue;
    const keep = annots.asArray().filter((ref) => {
      const a = doc.context.lookup(ref);
      if (!(a instanceof PDFDict)) return true;
      const sub = a.get(PDFName.of("Subtype"));
      if (!(sub instanceof PDFName) || sub.asString() !== "/FileAttachment") return true;
      return nameOfSpec(a.get(PDFName.of("FS"))) !== name;
    });
    if (keep.length !== annots.size()) {
      const kept = new Set(keep.map(String));
      for (const ref of annots.asArray()) if (!kept.has(String(ref))) detached.push(ref);
      page.node.set(PDFName.of("Annots"), doc.context.obj(keep as never));
    }
  }

  // 3. And out of every `/AF` associated-files array — see `associatedFileArrays`.
  //    Without this the filespec stays REACHABLE, so the sweep below correctly
  //    refuses to delete it and the file is still in the document.
  for (const { holder, arr } of associatedFileArrays(doc)) {
    const keep = arr.asArray().filter((sp) => nameOfSpec(sp) !== name);
    if (keep.length === arr.size()) continue;
    for (const sp of arr.asArray()) if (nameOfSpec(sp) === name) detached.push(sp);
    // An empty `/AF` says the document has associated files when it has none.
    if (keep.length) holder.set(PDFName.of("AF"), doc.context.obj(keep as never));
    else holder.delete(PDFName.of("AF"));
  }

  /* ⚠⚠ Only what this call detached — not a garbage collector. An attachment
     the file arrived with unreferenced stays; a filespec a surviving entry still
     names stays, because reachability decides. */
  sweepOrphans(doc, transitiveClosure(doc, detached));

  return doc.save();
}

/** Internal Redline payload files stored alongside user attachments inside `/EmbeddedFiles`. */
export const INTERNAL_ATTACHMENT_NAMES = new Set([
  "amalgative-markups.json",
  "amalgative-flatten-recovery.json",
]);

/** Whether an embedded file is an internal Redline sidecar payload rather than a user attachment. */
export function isInternalAttachment(name: string): boolean {
  return INTERNAL_ATTACHMENT_NAMES.has(name.trim().toLowerCase());
}

/** Filter embedded PDF attachments by query and internal-payload visibility. */
export function filterAttachments(
  items: readonly PdfAttachment[],
  opts: { query?: string; includeInternal?: boolean } = {},
): PdfAttachment[] {
  const includeInternal = opts.includeInternal ?? false;
  const q = opts.query?.trim().toLowerCase() ?? "";
  return items.filter((item) => {
    if (!includeInternal && isInternalAttachment(item.name)) return false;
    if (!q) return true;
    return (
      item.name.toLowerCase().includes(q) ||
      item.description.toLowerCase().includes(q) ||
      item.mime.toLowerCase().includes(q)
    );
  });
}
