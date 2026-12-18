import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFRef, PDFString } from "pdf-lib";
import { srgbIccProfile } from "./iccSrgb";
import { pdfAscii } from "../pdfText";

/**
 * `spec.md` §58.1.1 — the document-level parts of PDF/A-3b: the output intent, the
 * XMP metadata (kept consistent with the information dictionary), and the file
 * identifier. Fonts are `pdfaFonts.ts`.
 *
 * ⚠ Each function changes only what its rule needs and says in its return value
 * what it did, so the report (§58.1.2) is built from facts rather than from what
 * the converter meant to do.
 */

/** §58.1.1 — `GTS_PDFA1` with the generated sRGB profile, unless one is already there. */
export function addOutputIntent(doc: PDFDocument): "added" | "kept" {
  const existing = doc.catalog.lookupMaybe(PDFName.of("OutputIntents"), PDFArray);
  if (existing && existing.size() > 0) {
    // ⚠ Kept, not replaced: a file prepared for a specific press profile says so on
    // purpose, and PDF/A allows any valid profile. Replacing it would change what
    // the colours MEAN.
    for (let i = 0; i < existing.size(); i++) {
      const intent = existing.lookupMaybe(i, PDFDict);
      if (intent?.get(PDFName.of("S"))?.toString() === "/GTS_PDFA1") return "kept";
    }
  }
  const icc = srgbIccProfile();
  const profile = doc.context.flateStream(icc, { N: 3 });
  const profileRef = doc.context.register(profile);
  const intent = doc.context.obj({
    Type: "OutputIntent",
    S: "GTS_PDFA1",
    OutputConditionIdentifier: pdfAscii("sRGB IEC61966-2.1"),
    Info: pdfAscii("sRGB IEC61966-2.1"),
    RegistryName: pdfAscii("http://www.color.org"),
    DestOutputProfile: profileRef,
  });
  const intents = existing ?? doc.context.obj([]);
  intents.push(doc.context.register(intent));
  doc.catalog.set(PDFName.of("OutputIntents"), intents);
  return "added";
}

const xmlEscape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** `D:YYYYMMDDHHmmSS+00'00'` and its XMP twin, from one instant, in UTC. */
function dates(ms: number): { pdf: string; xmp: string } {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  const Y = d.getUTCFullYear();
  const [M, D, h, m, s] = [d.getUTCMonth() + 1, d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds()].map(p);
  return { pdf: `D:${Y}${M}${D}${h}${m}${s}+00'00'`, xmp: `${Y}-${M}-${D}T${h}:${m}:${s}+00:00` };
}

export interface MetadataFacts {
  title: string | null;
  producer: string;
  modified: string;
}

/**
 * §58.1.1 — XMP with `pdfaid:part 3` / `conformance B`, and an information dictionary
 * that says the same things.
 *
 * ⚠⚠ **PDF/A checks the two AGAINST EACH OTHER** (ISO 19005-2 6.6.3): a title in
 * the info dictionary with a different — or missing — `dc:title` fails. So this
 * WRITES both from one set of values rather than adding XMP beside whatever the
 * info dictionary already held. Author, subject and keywords, which this build
 * does not carry into XMP, are REMOVED from the info dictionary rather than left
 * to disagree.
 * ⚠ The stream is uncompressed: 6.6.2.1 requires a reader to find the packet
 * without decoding it.
 */
export type PdfaStandard = "PDF/A-2b" | "PDF/A-3b";

export function writeMetadata(
  doc: PDFDocument,
  producer: string,
  nowMs: number,
  standard: PdfaStandard = "PDF/A-3b",
): MetadataFacts {
  // ⚠ `PDFDocument.getInfoDict` is private; the trailer's /Info is the same object.
  let info = doc.context.lookupMaybe(doc.context.trailerInfo.Info, PDFDict);
  if (!info) {
    info = doc.context.obj({});
    doc.context.trailerInfo.Info = doc.context.register(info);
  }
  const titleObj = info.lookup(PDFName.of("Title"));
  const title = titleObj instanceof PDFString || titleObj instanceof PDFHexString ? titleObj.decodeText() : null;
  const createdObj = info.lookup(PDFName.of("CreationDate"));
  const created = createdObj instanceof PDFString ? createdObj.asString() : null;

  const now = dates(nowMs);
  for (const k of ["Author", "Subject", "Keywords", "Creator", "Trapped"]) info.delete(PDFName.of(k));
  info.set(PDFName.of("Producer"), PDFHexString.fromText(producer));
  info.set(PDFName.of("ModDate"), pdfAscii(now.pdf));
  // ⚠ A creation date in a form this cannot restate exactly is replaced, not kept:
  // an XMP CreateDate that differs from it would fail the consistency check.
  const createdXmp = created && /^D:\d{14}\+00'00'$/.test(created) ? created : null;
  const createdPdf = createdXmp ?? now.pdf;
  info.set(PDFName.of("CreationDate"), pdfAscii(createdPdf));
  const toXmp = (pdf: string) =>
    `${pdf.slice(2, 6)}-${pdf.slice(6, 8)}-${pdf.slice(8, 10)}T${pdf.slice(10, 12)}:${pdf.slice(12, 14)}:${pdf.slice(14, 16)}+00:00`;

  const bom = String.fromCharCode(0xfeff);
  const xmp =
    `<?xpacket begin="${bom}" id="W5M0MpCehiHzreSzNTczkc9d"?>\n` +
    `<x:xmpmeta xmlns:x="adobe:ns:meta/">\n` +
    ` <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">\n` +
    `  <rdf:Description rdf:about=""\n` +
    `    xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/"\n` +
    `    xmlns:dc="http://purl.org/dc/elements/1.1/"\n` +
    `    xmlns:xmp="http://ns.adobe.com/xap/1.0/"\n` +
    `    xmlns:pdf="http://ns.adobe.com/pdf/1.3/">\n` +
    `   <pdfaid:part>${standard === "PDF/A-2b" ? "2" : "3"}</pdfaid:part>\n` +
    `   <pdfaid:conformance>B</pdfaid:conformance>\n` +
    (title !== null
      ? `   <dc:title><rdf:Alt><rdf:li xml:lang="x-default">${xmlEscape(title)}</rdf:li></rdf:Alt></dc:title>\n`
      : "") +
    `   <pdf:Producer>${xmlEscape(producer)}</pdf:Producer>\n` +
    `   <xmp:CreateDate>${toXmp(createdPdf)}</xmp:CreateDate>\n` +
    `   <xmp:ModifyDate>${now.xmp}</xmp:ModifyDate>\n` +
    `   <xmp:MetadataDate>${now.xmp}</xmp:MetadataDate>\n` +
    `  </rdf:Description>\n` +
    ` </rdf:RDF>\n` +
    `</x:xmpmeta>\n` +
    `<?xpacket end="w"?>`;
  const stream = doc.context.stream(new TextEncoder().encode(xmp), { Type: "Metadata", Subtype: "XML" });
  doc.catalog.set(PDFName.of("Metadata"), doc.context.register(stream));
  return { title, producer, modified: now.pdf };
}

/**
 * §58.1.1 — a file identifier in the trailer (ISO 19005-2 6.1.3). An existing one
 * keeps its first half, which names the ORIGINAL file; the second names this version.
 */
export function writeFileId(doc: PDFDocument, bytesForHash: Uint8Array): void {
  const existing = doc.context.trailerInfo.ID;
  let first: PDFHexString | null = null;
  if (existing instanceof PDFArray && existing.size() >= 1) {
    const f = existing.get(0);
    if (f instanceof PDFHexString) first = f;
  }
  // FNV-1a over the input, twice seeded — an identifier, not a security hash.
  const fnv = (seed: number) => {
    let h = seed >>> 0;
    for (let i = 0; i < bytesForHash.length; i++) {
      h ^= bytesForHash[i];
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h.toString(16).padStart(8, "0");
  };
  const id = `${fnv(0x811c9dc5)}${fnv(0x12345678)}${fnv(0x9e3779b9)}${fnv(Date.now() & 0xffffffff)}`;
  doc.context.trailerInfo.ID = doc.context.obj([first ?? PDFHexString.of(id), PDFHexString.of(id)]);
}

/** One attachment, as the report names it. */
export interface AttachmentFacts {
  name: string;
  relationship: string;
}

/**
 * §58.1.1 — PDF/A-3's rules for embedded files (ISO 19005-3 6.8): every file
 * specification carries `/F` and `/UF` and an `/AFRelationship`, every embedded file
 * stream a MIME `/Subtype` and a modification date, and the catalog's `/AF` array
 * lists them all.
 *
 * ⚠⚠ **Why PDF/A-3 and not 2 — owner's call, 2026-09-17.** Redline attaches its own
 * editable-markups payload to every saved PDF, and PDF/A-2 forbids any attachment
 * that is not itself PDF/A (veraPDF `6.8-5`, measured). PDF/A-3 allows it, so the
 * archived copy still reopens with editable markups.
 * ⚠ Relationships are STATED, not invented: Redline's payload is `Data` (it is the
 * source of the markups drawn on the pages); an attachment Redline did not write is
 * `Unspecified`, because nothing here knows what it is to the document.
 */
export function describeAttachments(doc: PDFDocument, nowMs: number, ownPayloadName: string): AttachmentFacts[] {
  const names = doc.catalog.lookupMaybe(PDFName.of("Names"), PDFDict);
  const tree = names?.lookupMaybe(PDFName.of("EmbeddedFiles"), PDFDict);
  if (!tree) return [];
  const specs: PDFRef[] = [];
  const facts: AttachmentFacts[] = [];
  const visit = (node: PDFDict) => {
    const leaf = node.lookupMaybe(PDFName.of("Names"), PDFArray);
    for (let i = 0; leaf && i + 1 < leaf.size(); i += 2) {
      const ref = leaf.get(i + 1);
      const spec = doc.context.lookupMaybe(ref, PDFDict);
      if (!spec || !(ref instanceof PDFRef)) continue;
      const key = leaf.lookup(i);
      const name =
        key instanceof PDFString || key instanceof PDFHexString ? key.decodeText() : `attachment ${facts.length + 1}`;
      const f = spec.lookup(PDFName.of("F"));
      const fileName = f instanceof PDFString || f instanceof PDFHexString ? f.decodeText() : name;
      if (!spec.has(PDFName.of("F"))) spec.set(PDFName.of("F"), pdfAscii(fileName.replace(/[^\x20-\x7e]/g, "_")));
      if (!spec.has(PDFName.of("UF"))) spec.set(PDFName.of("UF"), PDFHexString.fromText(fileName));
      const relationship = name === ownPayloadName ? "Data" : "Unspecified";
      if (!spec.has(PDFName.of("AFRelationship"))) spec.set(PDFName.of("AFRelationship"), PDFName.of(relationship));
      const ef = spec.lookupMaybe(PDFName.of("EF"), PDFDict);
      const stream = ef && doc.context.lookup(ef.get(PDFName.of("F")));
      const sdict = (stream as { dict?: PDFDict } | undefined)?.dict;
      if (sdict) {
        if (!sdict.has(PDFName.of("Subtype"))) {
          sdict.set(PDFName.of("Subtype"), PDFName.of(name === ownPayloadName ? "application/json" : "application/octet-stream"));
        }
        const params = sdict.lookupMaybe(PDFName.of("Params"), PDFDict) ?? doc.context.obj({});
        if (!params.has(PDFName.of("ModDate"))) params.set(PDFName.of("ModDate"), pdfAscii(dates(nowMs).pdf));
        sdict.set(PDFName.of("Params"), params);
      }
      specs.push(ref);
      facts.push({ name, relationship: spec.get(PDFName.of("AFRelationship"))?.toString().slice(1) ?? relationship });
    }
    const kids = node.lookupMaybe(PDFName.of("Kids"), PDFArray);
    for (let i = 0; kids && i < kids.size(); i++) {
      const kid = kids.lookupMaybe(i, PDFDict);
      if (kid) visit(kid);
    }
  };
  visit(tree);
  const af = doc.catalog.lookupMaybe(PDFName.of("AF"), PDFArray) ?? doc.context.obj([]);
  const listed = new Set(af.asArray().map((r) => r.toString()));
  for (const ref of specs) if (!listed.has(ref.toString())) af.push(ref);
  doc.catalog.set(PDFName.of("AF"), af);
  return facts;
}

/**
 * Strip embedded file attachments and catalog `/AF` references for strict PDF/A-2b
 * archival compliance (ISO 19005-2 forbids non-PDF/A embedded attachments).
 */
export function stripEmbeddedAttachments(doc: PDFDocument): number {
  let count = 0;
  const names = doc.catalog.lookupMaybe(PDFName.of("Names"), PDFDict);
  const tree = names?.lookupMaybe(PDFName.of("EmbeddedFiles"), PDFDict);
  if (tree) {
    const visitCount = (node: PDFDict) => {
      const leaf = node.lookupMaybe(PDFName.of("Names"), PDFArray);
      if (leaf) count += Math.floor(leaf.size() / 2);
      const kids = node.lookupMaybe(PDFName.of("Kids"), PDFArray);
      for (let i = 0; kids && i < kids.size(); i++) {
        const kid = kids.lookupMaybe(i, PDFDict);
        if (kid) visitCount(kid);
      }
    };
    visitCount(tree);
    names?.delete(PDFName.of("EmbeddedFiles"));
  }
  const af = doc.catalog.lookupMaybe(PDFName.of("AF"), PDFArray);
  if (af && count === 0) count = af.size();
  doc.catalog.delete(PDFName.of("AF"));
  return count;
}
