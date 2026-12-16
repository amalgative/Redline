import { PDFDocument, PDFDict, PDFName, PDFRef, PDFString, PDFHexString, degrees } from "pdf-lib";
import { bakeOutlines, reattachAcroForm } from "../export/exportPdf";
import { readAttachments, addAttachment } from "../attachments/attachments";
import { readOutline, remapOutline } from "./outlineRead";
import { isEncryptedPdf, ENCRYPTED_SKIP_REASON } from "./encryption";
import type { OutlineNode } from "../render/PdfRenderer";

/**
 * A `Uint8Array` as the `ArrayBuffer` `isEncryptedPdf` takes.
 *
 * ⚠ `.buffer` alone is wrong for a VIEW — a subarray shares its parent's buffer,
 * so passing `.buffer` hands over the whole thing and the offsets no longer mean
 * what the caller intended. Slice by the view's own bounds.
 */
const toArrayBuffer = (u8: Uint8Array): ArrayBuffer =>
  u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength) as ArrayBuffer;

/**
 * **File ▸ Combine — the stapler.** `Feature_list.md:438`, `:758`: *"Combines
 * multiple PDFs into a single PDF."* The dialog's options follow the Set's own
 * Combine (`:1188`): rearrange the order, add files, include bookmarks and
 * attachments, merge layers.
 *
 * ## ⚠⚠ WHY THIS IS NOT `collateSet`
 *
 * `set.combine` calls `collateSet`, whose comment warns that *"§1188 is not a
 * second combiner — see sets/publish.ts for the near-duplicate that was written
 * and deleted."* That warning is about SETS, and it is obeyed here: nothing
 * below re-implements set collation. But `collateSet` takes a `PdfSet` — a
 * sorted, revision-analysed model of a drawing set — and **copies pages only**.
 * A Set is not a list of loose files, and the four carry-throughs this needs are
 * not in it.
 *
 * ## ⚠⚠⚠ THE HAZARD, AND `exportPdf.ts` ALREADY PAID FOR IT
 *
 * **`copyPages` silently drops every DOCUMENT-LEVEL feature** — its own comment
 * in `exportPdf.ts` admits it drops *"OCGs, outlines, form fields, named
 * dests"*. Worse, the loss is invisible from inside this app: `copyPages`
 * carries `/Widget` annotations across with their `/AP` and `/V`, so form fields
 * still DRAW and pdf.js still reports them — only the catalog entry is missing,
 * so our own panels show an intact form that **no other viewer can see**. That
 * asymmetry is why it survived once already. Everything below is the catalog
 * being rebuilt on purpose.
 */

/** Quarter-turn clockwise rotation applied to every page of a combined source. */
export type CombineRotation = 0 | 90 | 180 | 270;

/** Advance a quarter-turn rotation by 90° clockwise or counter-clockwise. */
export function stepRotation(current: CombineRotation, delta: 90 | -90): CombineRotation {
  return ((((current + delta) % 360) + 360) % 360) as CombineRotation;
}

export interface CombineSource {
  /** Shown in the bookmark and used to disambiguate colliding names. */
  name: string;
  bytes: Uint8Array;
  /** 0-based page indices to take; omitted or empty = every page. */
  pages?: readonly number[];
  /** Additional clockwise quarter-turn rotation applied when combined. */
  rotate?: CombineRotation;
}

export interface CombineOptions {
  /** One bookmark per source file, pointing at its first page. */
  bookmarks?: boolean;
  /** Carry each source's `/Names /EmbeddedFiles` entries across. */
  attachments?: boolean;
  /** Rebuild `/OCProperties` so layers that came with the pages stay switchable. */
  layers?: boolean;
}

export interface CombinedSourceReport {
  name: string;
  pages: number;
  /** Named rather than silently dropped — a short file must be visible. */
  skipped: string[];
}

export interface CombineResult {
  bytes: Uint8Array;
  pages: number;
  sources: CombinedSourceReport[];
  /** Layer names in the combined document, in `/Order`. */
  layers: string[];
  attachments: string[];
  /** Anything the caller should show the user — never silent. */
  notes: string[];
}

/** A source that could not be read at all. */
export class CombineSourceError extends Error {}

/**
 * ⚠ Collect the optional-content groups that came across with the pages.
 *
 * `copyPages` brings a page's `/Resources /Properties` with it, so the OCG
 * dictionaries arrive as ordinary indirect objects — but the CATALOG entry that
 * makes them mean anything does not. `pages/overlay.ts` says why that matters:
 * *"a viewer that finds no `/OCProperties` entry is entitled to ignore the group
 * entirely"*, i.e. show every layer permanently with no way to turn one off.
 */
function collectOcgs(doc: PDFDocument): { refs: PDFRef[]; names: string[] } {
  const refs: PDFRef[] = [];
  const names: string[] = [];
  const seen = new Set<string>();
  for (const page of doc.getPages()) {
    const res = page.node.Resources();
    const props = res?.lookupMaybe(PDFName.of("Properties"), PDFDict);
    if (!props) continue;
    for (const [, value] of props.entries()) {
      /*
       * ⚠⚠ **`value instanceof PDFRef`, and the first version of this line was
       * `typeof value.tag !== "number"`.** pdf-lib's `PDFRef.tag` is a STRING
       * ("12 0 R"), so that test was true for EVERY entry and `continue` skipped
       * the lot — `collectOcgs` returned nothing, `setOcProperties` wrote
       * nothing, and the layers option silently did exactly what leaving it off
       * does. Only a test that reads the CATALOG could tell the two apart.
       * ⚠ Only an indirect reference is worth listing: a direct dict cannot be
       * pointed at from `/OCProperties`.
       */
      if (!(value instanceof PDFRef)) continue;
      const ref = value;
      const key = String(ref);
      if (seen.has(key)) continue;
      const dict = doc.context.lookup(ref, PDFDict);
      if (!dict) continue;
      /*
       * ⚠⚠ **`get`, NOT `lookupMaybe`, AND THIS THREW ON EVERY REAL LAYERED
       * PDF.** pdf-lib's `lookupMaybe(key, PDFName)` does not return undefined
       * on a type mismatch — it THROWS `UnexpectedObjectTypeError`. An OCG's
       * `/Name` is a TEXT STRING (`PDFString` or `PDFHexString`), never a
       * `PDFName`, so the first version of this line raised on the first real
       * layer it met and took the whole combine down with it. The synthetic
       * fixture found it because it builds the OCG the way a producer does.
       */
      const type = dict.get(PDFName.of("Type"));
      if (!(type instanceof PDFName) || type.asString() !== "/OCG") continue;
      seen.add(key);
      refs.push(ref);
      const label = dict.get(PDFName.of("Name"));
      names.push(
        label instanceof PDFHexString || label instanceof PDFString
          ? label.decodeText()
          : label instanceof PDFName
            ? label.asString().replace(/^\//, "")
            : "Layer",
      );
    }
  }
  return { refs, names };
}

/**
 * Attach `/OCProperties` for the groups that came across.
 *
 * ⚠ Modelled on `pages/overlay.ts`'s `setOcProperties`, deliberately: `/D` is
 * the DEFAULT configuration, `/Order` drives the panel's list and `/ON` decides
 * what is visible on open. **Everything starts ON** — a combined file whose
 * layers are all hidden opens blank and reads as a failed export.
 */
function setOcProperties(doc: PDFDocument, ocgs: PDFRef[]): void {
  if (!ocgs.length) return;
  doc.catalog.set(
    PDFName.of("OCProperties"),
    doc.context.obj({
      OCGs: doc.context.obj(ocgs),
      D: doc.context.obj({
        Order: doc.context.obj(ocgs),
        ON: doc.context.obj(ocgs),
        BaseState: PDFName.of("ON"),
      }),
    }),
  );
}

/**
 * Combine several PDFs into one.
 *
 * ⚠⚠ **Sources are taken IN THE ORDER GIVEN.** There is no sorting here on
 * purpose: the dialog's whole job is to let the user arrange them, and a
 * combiner that re-sorted would disagree with the list the user just arranged —
 * the mistake `collateSet` avoids by using the Set's own order rather than the
 * array's.
 */
export async function combineDocuments(
  sources: readonly CombineSource[],
  options: CombineOptions = {},
): Promise<CombineResult> {
  if (!sources.length) throw new CombineSourceError("Choose at least one PDF to combine.");

  const out = await PDFDocument.create();
  const reports: CombinedSourceReport[] = [];
  const notes: string[] = [];
  /** Where each source's first page landed, for the bookmark. */
  const firstPageOf: (number | null)[] = [];
  /** Each source's own outline, already re-pointed into the combined document. */
  const outlineOf: OutlineNode[][] = [];

  for (const src of sources) {
    /**
     * ⚠⚠⚠ **AN ENCRYPTED SOURCE IS REFUSED BY NAME — MEASURED, NOT REASONED.**
     *
     * This load used to pass `ignoreEncryption: true`, which does not decrypt:
     * it parses the structure with every content stream STILL CIPHERTEXT.
     * Measured 2026-09-07 against a genuine V1/R2 file from
     * `encryptedFixture.ts`, combining one encrypted source returned:
     *
     *     sources: [{ name: "enc.pdf", pages: 1, skipped: [] }]
     *     notes:   []
     *     bytes:   710   — and the output re-opened cleanly, one page
     *
     * **Nothing skipped, no notes, a valid unencrypted PDF whose page content is
     * noise.** That is this repo's worst recorded shape — "non-empty, plausible
     * size, wrong" — and it is worse than a throw, because there is no error to
     * report. `CombinedSourceReport.skipped` exists so a short combine is never
     * silent; it could not see a page that arrived as ciphertext, because the
     * page *was* there.
     *
     * ⚠ `isEncryptedPdf` had NO product caller before this. It was written for
     * exactly this check, unit-tested, and reachable only from its own tests —
     * `door-census.mjs` carried it as an orphan. A test is a caller, so every
     * gate reported it healthy.
     *
     * ⚠⚠ **TWO BARRIERS, DELIBERATELY.** `isEncryptedPdf` returns `false` for a
     * file it cannot parse at all, so it is not a total check. Dropping
     * `ignoreEncryption` from the load below means pdf-lib's own refusal fires
     * as well, and the `catch` beneath already reports a source BY NAME. The
     * only documents that behaviour changes are encrypted ones — which is the
     * whole point.
     */
    if (await isEncryptedPdf(toArrayBuffer(src.bytes))) {
      reports.push({ name: src.name, pages: 0, skipped: [ENCRYPTED_SKIP_REASON] });
      firstPageOf.push(null);
      outlineOf.push([]);
      /**
       * ⚠⚠ **`name: reason`, THE SAME SHAPE THE SUMMARY BELOW USES** — see the
       * all-refused throw, which formats the identical information as
       * `` `${r.name}: ${r.skipped.join("; ")}` ``. Two formats for one thing is
       * how this broke.
       *
       * ⛔ It used to read `` `${src.name} is ${REASON}, and is not in the
       * result.` ``, embedding the reason MID-SENTENCE. That was merely clumsy
       * while the reason was one clause; when it became two sentences on
       * 2026-09-07 it rendered as *"…then try again**., and is not in the
       * result.**"* — a full stop followed by a comma.
       *
       * ⚠⚠⚠ **NOTHING CAUGHT IT: 20/20, 9/9, `tsc` exit 0, and a broken
       * user-facing sentence.** No test asserts this note's TEXT — the suites
       * assert `sources[].skipped` and the throw message, both of which were
       * fine. ▶ Do not re-embed the reason in a sentence; it is written by
       * somebody else and can grow a full stop again.
       */
      notes.push(`${src.name}: ${ENCRYPTED_SKIP_REASON}`);
      continue;
    }
    let doc: PDFDocument;
    try {
      /**
       * ⛔⛔ **DO NOT RE-ADD `ignoreEncryption: true` HERE.** It was removed on
       * purpose and the guard above does NOT make it redundant — the two catch
       * different files:
       *
       *   · `isEncryptedPdf` catches a file that PARSES and reports encryption.
       *   · this bare load catches one whose encryption dictionary is broken
       *     enough that `isEncryptedPdf` cannot parse it at all and so returns
       *     **`false`** — it swallows its own error by design.
       *
       * Re-adding the flag deletes the second barrier while leaving the first
       * one visible, so the code still LOOKS guarded. What comes back is
       * `combine`'s measured defect: an encrypted source reported as one page
       * combined, nothing skipped, no notes, and a valid PDF whose page content
       * is ciphertext.
       *
       * ⚠ pdf-lib's own error text recommends exactly this flag, which is why
       * the suggestion will arrive again. The `catch` below already names the
       * source, so refusing here costs nothing but the file we want refused.
       */
      doc = await PDFDocument.load(src.bytes);
    } catch (e) {
      /* ⚠ NAMED, not skipped silently. A combine that is quietly short is the
         failure mode this whole result type exists to prevent. */
      reports.push({ name: src.name, pages: 0, skipped: [`could not be read: ${(e as Error).message}`] });
      firstPageOf.push(null);
      outlineOf.push([]);
      notes.push(`${src.name} could not be read and is not in the result.`);
      continue;
    }
    const total = doc.getPageCount();
    const want = src.pages?.length ? [...src.pages] : Array.from({ length: total }, (_, i) => i);
    const valid = want.filter((i) => Number.isInteger(i) && i >= 0 && i < total);
    const dropped = want.filter((i) => !valid.includes(i));
    const before = out.getPageCount();
    if (valid.length) {
      const copied = await out.copyPages(doc, valid);
      for (const p of copied) {
        if (src.rotate) p.setRotation(degrees((p.getRotation().angle + src.rotate) % 360));
        out.addPage(p);
      }
    }
    /*
     * ⚠⚠ A MAP from this source's page indices to where they LANDED — not a
     * shift. `valid` is the range the caller asked for and it need not be in
     * order, so `[2, 0]` puts source page 2 at the FRONT. A constant offset
     * would point every bookmark at a plausible sheet that is not the one it
     * names, on a set where finding the right sheet is the entire purpose.
     */
    const landed = new Map<number, number>();
    valid.forEach((srcIndex, k) => landed.set(srcIndex, before + k));
    outlineOf.push(remapOutline(readOutline(doc), landed));

    reports.push({
      name: src.name,
      pages: valid.length,
      skipped: dropped.map((i) => `page ${i + 1} is outside this file (${total} pages)`),
    });
    firstPageOf.push(valid.length ? before : null);
  }

  const pageCount = out.getPageCount();
  if (!pageCount) {
    /**
     * ⚠⚠ **THE REASONS WERE COMPUTED AND THEN THROWN AWAY.** This used to raise
     * a bare *"Nothing could be combined — no source produced a page."* — true,
     * and it discarded the per-source `skipped` entries that say WHY, which is
     * the only thing the user can act on. Combining a single password-protected
     * file told them nothing about the password.
     *
     * ⚠ It reads the reports rather than special-casing encryption: a corrupt
     * source and a refused one are both named here, which is what
     * `CombinedSourceReport.skipped` was for. The empty-`skipped` case still
     * degrades to the original sentence.
     */
    const why = reports
      .filter((r) => r.skipped.length)
      .map((r) => `${r.name}: ${r.skipped.join("; ")}`);
    throw new CombineSourceError(
      why.length
        ? `Nothing could be combined — no source produced a page. ${why.join(" · ")}`
        : "Nothing could be combined — no source produced a page.",
    );
  }

  /*
   * ⚠⚠ ALWAYS, not behind an option. `copyPages` drops `/AcroForm` and the loss
   * is invisible from inside this app — the widgets still draw and pdf.js still
   * reads them, while another viewer sees no form at all. Nobody would think to
   * tick a box for it.
   */
  reattachAcroForm(out);

  if (options.bookmarks) {
    /*
     * One bookmark per source file, with **that file's own outline nested
     * beneath it**, re-pointed into the combined document.
     *
     * ⚠⚠ This was one-bookmark-per-file until `documents/outlineRead.ts` was
     * written: the only outline reader here was `renderer.getOutline()`, which
     * is pdf.js and needs a LIVE renderer, so a source that is never opened
     * could not be asked. That is what kept the register's Combine row Partial.
     */
    const tree: OutlineNode[] = [];
    let nested = 0;
    sources.forEach((src, i) => {
      const at = firstPageOf[i];
      if (at === null) return;
      const children = outlineOf[i] ?? [];
      nested += countNodes(children);
      tree.push({ title: src.name, pageIndex: at, bold: false, italic: false, children });
    });
    bakeOutlines(out, tree);
    if (tree.length) {
      notes.push(
        nested
          ? `${tree.length} file bookmark${tree.length === 1 ? "" : "s"}, with ${nested} of their own nested beneath.`
          : `${tree.length} bookmark${tree.length === 1 ? "" : "s"} — one per file; none of them carried an outline.`,
      );
    }
  }

  let layerNames: string[] = [];
  if (options.layers) {
    const { refs, names } = collectOcgs(out);
    setOcProperties(out, refs);
    layerNames = names;
    notes.push(
      refs.length
        ? `${refs.length} layer${refs.length === 1 ? "" : "s"} kept switchable.`
        : "No layers were found in these files, so none were merged.",
    );
  }

  let bytes = await out.save();

  if (options.attachments) {
    /*
     * ⚠⚠ AFTER the save, and that is not laziness. `addAttachment` takes and
     * returns whole documents, so the carry-through is a fold over the saved
     * bytes rather than something that can happen inside the build loop.
     * ⚠ Duplicate names are RENAMED, not dropped — an embedded-files tree keyed
     * by name silently keeps only the last, and two files called `notes.txt`
     * from two sources is the normal case. `sets/publish.ts` reached the same
     * conclusion for the same reason.
     */
    const taken = new Set<string>();
    const added: string[] = [];
    for (const src of sources) {
      let list: Awaited<ReturnType<typeof readAttachments>>;
      try {
        list = await readAttachments(src.bytes.slice().buffer as ArrayBuffer);
      } catch {
        continue;
      }
      for (const a of list) {
        if (!a.bytes) continue;
        let name = a.name;
        for (let n = 2; taken.has(name); n++) name = suffixName(a.name, n);
        taken.add(name);
        bytes = await addAttachment(bytes.slice().buffer as ArrayBuffer, {
          name,
          bytes: a.bytes,
          ...(a.mime ? { mime: a.mime } : {}),
          ...(a.description ? { description: a.description } : {}),
        });
        added.push(name);
      }
    }
    if (added.length) notes.push(`${added.length} attachment${added.length === 1 ? "" : "s"} carried over.`);
    return { bytes, pages: pageCount, sources: reports, layers: layerNames, attachments: added, notes };
  }

  return { bytes, pages: pageCount, sources: reports, layers: layerNames, attachments: [], notes };
}

/**
 * Move item `i` by `by` places, returning a NEW list.
 *
 * ⚠⚠ **HERE RATHER THAN INSIDE THE DIALOG, AND THE REASON IS TESTABILITY.**
 * Rearranging the files IS the operation — `Feature_list.md:1188` lists it first
 * — and the probe harness cannot reach it: `pickDocuments()` returns `[]`
 * without Tauri, so a browser-driven probe can never get a row into the list to
 * drag. Logic that no instrument can see is logic that ships unproved, so the
 * one rule with a right and a wrong answer lives out here where a unit test can
 * hold it, and the dialog keeps only the rendering.
 *
 * ⚠ Out-of-range is a NO-OP rather than a clamp: clamping would silently move
 * the row somewhere the user did not ask for when they press ↑ at the top.
 */
export function moveInList<T>(list: readonly T[], i: number, by: number): T[] {
  const j = i + by;
  if (i < 0 || i >= list.length || j < 0 || j >= list.length) return [...list];
  const next = [...list];
  [next[i], next[j]] = [next[j], next[i]];
  return next;
}

/** `notes.txt` → `notes (2).txt`, keeping the extension where there is one. */
function suffixName(name: string, n: number): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? `${name.slice(0, dot)} (${n})${name.slice(dot)}` : `${name} (${n})`;
}

/** How many bookmarks a tree holds, at every depth. */
function countNodes(tree: readonly OutlineNode[]): number {
  return tree.reduce((n, x) => n + 1 + countNodes(x.children ?? []), 0);
}
