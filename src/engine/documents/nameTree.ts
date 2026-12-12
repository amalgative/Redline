import {
  PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFObject,
  PDFRawStream, PDFRef, decodePDFRawStream,
} from "pdf-lib";
import { readPdfText } from "../pdfText";

/**
 * Read a PDF **name tree** ourselves, because pdf.js 6 cannot.
 *
 * ## ⛔⛔ THE REGRESSION THIS EXISTS FOR
 *
 * Measured 2026-09-06, the same bytes read by both engines:
 *
 * | document | pdf.js 4.10.38 | pdf.js 6.3.289 |
 * | --- | --- | --- |
 * | `/Names /Dests`, flat node | `["alpha","beta"]` | `[]` |
 * | …with `/Limits` | `["alpha","beta"]` | `[]` |
 * | …two-level, `/Kids` + `/Limits` | `["alpha","beta"]` | `[]` |
 * | catalog-level `/Dests` dict | `["alpha","beta"]` | `[]` |
 * | `/Names /EmbeddedFiles` | `["amalgative-markups.json"]` | `[]` |
 *
 * `getDestinations()` and `getAttachments()` both come back **empty** on 6,
 * from `NameOrNumberTree.getAll()`. The single lookup `getDestination(name)`
 * still works everywhere, so nothing throws and nothing warns.
 *
 * ⚠⚠⚠ **This is data loss.** `PdfJsRenderer.getEmbeddedMarkups` reads THIS
 * APP'S OWN scene out of `amalgative-markups.json`. On 6, re-opening a file we
 * exported finds no payload and the document looks unmarked — every markup
 * gone, silently, with no error to report.
 *
 * ▶ Found by two round-trip tests failing with *"no amalgative-markups.json in
 * the exported PDF"* — which reads as an EXPORT defect and is an upstream READ
 * defect. Neither test could have named the cause.
 *
 * ## ⚠⚠ WHY pdf-lib AND NOT A pdf.js PATCH
 *
 * pdf-lib is what WRITES the attachment (`doc.attach`), it is already a
 * dependency, and it walks the tree correctly. Reading our own payload with the
 * library that wrote it removes a dependency on pdf.js for data that was never
 * pdf.js's to own. ▶ the owner chose this over pinning to 4.x or vendoring a patch,
 * 2026-09-06.
 *
 * ## ⛔ WHAT THIS CANNOT DO — ENCRYPTED FILES
 *
 * pdf.js decrypts in memory given a password; **pdf-lib does not decrypt at
 * all.** Loading an encrypted document with `ignoreEncryption` parses the
 * structure but every stream stays ciphertext, so an attachment would decode to
 * rubbish that still parses as *something*.
 *
 * ⚠ So `readEmbeddedFiles` REFUSES an encrypted document rather than returning
 * a wrong answer. A silently-corrupt markup payload is worse than a missing
 * one: the first overwrites the user's work, the second only fails to restore
 * it. Callers get `null` and must say so.
 */

/** A destination value in pdf.js's shape, so existing readers need no change. */
export type DestValue = unknown[];

const asDict = (o: PDFObject | undefined): PDFDict | undefined => (o instanceof PDFDict ? o : undefined);

/** The text of a name-tree key. Keys are strings, and may be hex-encoded. */
function keyText(o: PDFObject | undefined): string | null {
  // ⚠ `decodeText` for a literal too: `asString()` leaves `\(` and `\\` as written.
  return readPdfText(o);
}

/**
 * Every `key -> value` pair in a name tree, in tree order, following `/Kids`.
 *
 * ## ⚠⚠ ONE WALK, BECAUSE THREE OF THEM DISAGREED ABOUT SURVIVING A CYCLE
 *
 * This repo had **three** independent walks over the same structure:
 *
 * | | cycle protection |
 * | --- | --- |
 * | `attachments.ts` | none — **crashed**, fixed 2026-09-06 |
 * | `documents/outlineRead.ts` | a `seen` set AND a depth cap of 64 |
 * | this file | a `seen` set |
 *
 * ▶ The divergence was not theoretical: a 700-byte PDF whose `/Kids` listed its
 * own node produced `RangeError: Maximum call stack size exceeded` out of
 * `attachment.list`, while the other two read it correctly. One shared walk
 * means one place for that to be right.
 *
 * ⚠⚠ **`seen` IS NOT AN OPTIMISATION.** Every PDF this app opens is untrusted
 * input and a self-referencing `/Kids` is trivially authorable. Without it this
 * does not terminate.
 *
 * ⚠ PAIRS, not a Map: callers differ on duplicates. `attachments.ts` wants
 * every value (it dedupes later by name + size, because the same file is
 * routinely listed in both the tree and an annotation), while the destination
 * readers want first-wins. Collapsing here would silently drop an attachment.
 */
export function nameTreePairs(doc: PDFDocument, root: unknown): [string, PDFObject][] {
  const out: [string, PDFObject][] = [];
  const seen = new Set<string>();
  const queue: unknown[] = [root];
  while (queue.length) {
    const node = queue.shift();
    if (node instanceof PDFRef) {
      const tag = `${node.objectNumber} ${node.generationNumber}`;
      if (seen.has(tag)) continue;
      seen.add(tag);
    }
    const d = doc.context.lookup(node as PDFRef);
    if (!(d instanceof PDFDict)) continue;

    const kids = doc.context.lookup(d.get(PDFName.of("Kids")));
    if (kids instanceof PDFArray) {
      for (let i = 0; i < kids.size(); i++) queue.push(kids.get(i));
      // ⚠ No `continue` — a node carrying BOTH /Kids and /Names is malformed
      // but readable, and dropping its /Names would lose data a viewer shows.
    }
    const names = doc.context.lookup(d.get(PDFName.of("Names")));
    if (!(names instanceof PDFArray)) continue;
    // `[ key value key value … ]` — pairs, in order.
    for (let i = 0; i + 1 < names.size(); i += 2) {
      const k = keyText(doc.context.lookup(names.get(i)));
      if (k === null) continue;
      const v = names.get(i + 1);
      if (v !== undefined) out.push([k, v as PDFObject]);
    }
  }
  return out;
}

/**
 * First-wins map of a name tree, matching pdf.js: a later duplicate does not
 * replace an earlier one.
 *
 * ⚠⚠ **RESOLVED values.** `nameTreePairs` returns them RAW, because
 * `attachments.ts` needs the ref to hand to its own filespec reader. The
 * readers below want the object, and a `PDFRef` silently fails every
 * `instanceof PDFDict` / `PDFArray` test with no error — measured: it emptied
 * `readEmbeddedFiles` while `readDestinations` kept working, because pdf-lib
 * writes a filespec as a ref and a destination array inline. One of the two
 * callers would have gone on looking correct.
 */
function walk(doc: PDFDocument, root: unknown, into: Map<string, PDFObject>): void {
  for (const [k, v] of nameTreePairs(doc, root)) {
    if (!into.has(k)) into.set(k, (doc.context.lookup(v) ?? v) as PDFObject);
  }
}

/** `catalog /Names /<which>`, the modern form. */
const treeRoot = (doc: PDFDocument, which: string): PDFDict | undefined =>
  asDict(asDict(doc.catalog.lookup(PDFName.of("Names")))?.lookup(PDFName.of(which)));

/**
 * Every named destination, keyed by name, in **pdf.js's value shape** —
 * `[{num,gen}, {name:"XYZ"}, 100, 700, 0]` — so `readNamedDestinations` and its
 * tests are untouched by this.
 *
 * ⚠ Both forms are read: the `/Names /Dests` tree AND the pre-1.2 catalog-level
 * `/Dests` dictionary, which is keyed by NAME rather than by string. pdf.js 4
 * read both and files in the wild still use the old one.
 */
export async function readDestinations(bytes: Uint8Array): Promise<Record<string, DestValue>> {
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
  const found = new Map<string, PDFObject>();
  walk(doc, treeRoot(doc, "Dests"), found);

  // The old form. ⚠ Added SECOND so the name tree wins a collision, which is
  // the order pdf.js reads them in.
  const old = asDict(doc.catalog.lookup(PDFName.of("Dests")));
  if (old) {
    for (const [k, v] of old.entries()) {
      const name = k.asString().replace(/^\//, "");
      if (!found.has(name)) found.set(name, doc.context.lookup(v) ?? v);
    }
  }

  const out: Record<string, DestValue> = {};
  for (const [name, value] of found) {
    // A destination may be a dict with the array under /D.
    const arr = value instanceof PDFDict ? value.lookup(PDFName.of("D")) : value;
    if (!(arr instanceof PDFArray)) continue;
    const parts: unknown[] = [];
    for (let i = 0; i < arr.size(); i++) {
      const raw = arr.get(i);
      // ⚠ The page is kept as a REF, not resolved: `readNamedDestinations`
      // hands it to pdf.js's `getPageIndex`, which needs {num, gen}.
      if (raw instanceof PDFRef) {
        parts.push({ num: raw.objectNumber, gen: raw.generationNumber });
        continue;
      }
      const v = arr.lookup(i);
      if (v instanceof PDFName) parts.push({ name: v.asString().replace(/^\//, "") });
      else if (v instanceof PDFNumber) parts.push(v.asNumber());
      else parts.push(null);
    }
    out[name] = parts;
  }
  return out;
}

/**
 * Every embedded file, keyed by its name-tree key AND by its `/F` filename.
 *
 * ⚠ Both keys, because `getAttachments` matched on either and the payload
 * lookup checks both — a file whose tree key differs from its `/F` must still
 * be found.
 *
 * Returns `null` for an ENCRYPTED document: see the header. Callers must treat
 * null as "cannot tell", never as "there are none".
 */
export async function readEmbeddedFiles(bytes: Uint8Array): Promise<Map<string, Uint8Array> | null> {
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
  if (doc.isEncrypted) return null;

  const found = new Map<string, PDFObject>();
  walk(doc, treeRoot(doc, "EmbeddedFiles"), found);

  const out = new Map<string, Uint8Array>();
  for (const [key, spec] of found) {
    const dict = asDict(spec);
    if (!dict) continue;
    const ef = asDict(dict.lookup(PDFName.of("EF")));
    if (!ef) continue;
    // /F is the usual slot; /UF, /DOS, /Mac and /Unix are alternates naming the
    // same bytes. Take the first that resolves to a stream.
    let stream: PDFRawStream | undefined;
    for (const slot of ["F", "UF", "DOS", "Mac", "Unix"]) {
      const s = ef.lookup(PDFName.of(slot));
      if (s instanceof PDFRawStream) { stream = s; break; }
    }
    if (!stream) continue;
    let content: Uint8Array;
    try {
      content = decodePDFRawStream(stream).decode();
    } catch {
      continue;
    }
    out.set(key, content);
    const fileName = keyText(dict.lookup(PDFName.of("F"))) ?? keyText(dict.lookup(PDFName.of("UF")));
    if (fileName && !out.has(fileName)) out.set(fileName, content);
  }
  return out;
}
