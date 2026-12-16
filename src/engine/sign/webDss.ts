/**
 * Browser-native PDF Document Security Store (`/DSS` + `/VRI`) Long-Term
 * Validation (LTV) writer per ISO 32000-2 §12.8.4 / PAdES-LTV.
 *
 * Appends strictly via incremental PDF updates so all existing `/ByteRange`
 * cryptographic signatures remain 100% intact.
 */
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, PDFRef, decodePDFRawStream } from "pdf-lib";
import { bytesEqual, concatBytes } from "./webAsn1";
import {
  baseObjectCeiling,
  incrementalAppend,
  serializePdfObject,
  syntheticIdString,
  timestampPdfWeb,
  trailerIdString,
  trailerRefString,
  type NewObject,
} from "./webPdfSign";
import { checkWebRevocation } from "./webRevocation";

const enc = new TextEncoder();

function buildStreamObject(id: number, raw: Uint8Array): NewObject {
  const head = enc.encode(`<< /Length ${raw.length} >>\nstream\n`);
  const foot = enc.encode("\nendstream");
  return { id, gen: 0, body: concatBytes(head, raw, foot) };
}

function existingStreamEntries(arrVal: unknown): Array<{ ref: PDFRef; bytes: Uint8Array }> {
  const out: Array<{ ref: PDFRef; bytes: Uint8Array }> = [];
  if (!(arrVal instanceof PDFArray)) return out;
  for (let i = 0; i < arrVal.size(); i++) {
    const rawRef = arrVal.get(i);
    const resolved = arrVal.lookup(i);
    if (rawRef instanceof PDFRef && resolved instanceof PDFRawStream) {
      try {
        out.push({ ref: rawRef, bytes: decodePDFRawStream(resolved).decode() });
      } catch {
        // Ignore corrupt pre-existing stream
      }
    }
  }
  return out;
}

/**
 * Collect OCSP/CRL/AIA material for every signature in `req.pdf`, embed an
 * incremental `/Root /DSS` (+ `/VRI`) revision, and append a RFC 3161
 * `/DocTimeStamp` when `req.timestampUrl` is provided.
 */
export async function addWebLtv(req: {
  pdf: Uint8Array;
  timestampUrl?: string;
  relayUrl?: string;
  fetchImpl?: typeof fetch;
}): Promise<{ bytes: Uint8Array; gaps: string[] }> {
  const pdfCopy = req.pdf.buffer.slice(req.pdf.byteOffset, req.pdf.byteOffset + req.pdf.byteLength) as ArrayBuffer;
  const { material, gaps: initialGaps } = await checkWebRevocation(pdfCopy, {
    relayUrl: req.relayUrl,
    fetchImpl: req.fetchImpl,
  });
  const gaps = [...initialGaps];

  const doc = await PDFDocument.load(req.pdf, { updateMetadata: false, throwOnInvalidObject: false });
  const rootRef = trailerRefString(doc.context.trailerInfo.Root);
  if (!rootRef) throw new Error("PDF trailer has no /Root catalog reference.");
  const infoRef = trailerRefString(doc.context.trailerInfo.Info);
  const idStr = trailerIdString(doc.context.trailerInfo.ID) ?? syntheticIdString();

  const baseCeiling = baseObjectCeiling(req.pdf, doc);
  let allocId = baseCeiling;
  const nextId = () => allocId++;
  const newObjects: NewObject[] = [];

  const existingDss = doc.catalog.lookupMaybe(PDFName.of("DSS"), PDFDict);
  const certEntries = existingStreamEntries(existingDss?.lookupMaybe(PDFName.of("Certs"), PDFArray));
  const ocspEntries = existingStreamEntries(existingDss?.lookupMaybe(PDFName.of("OCSPs"), PDFArray));
  const crlEntries = existingStreamEntries(existingDss?.lookupMaybe(PDFName.of("CRLs"), PDFArray));

  const ensureStreamRef = (pool: Array<{ ref: PDFRef; bytes: Uint8Array }>, raw: Uint8Array): PDFRef => {
    const found = pool.find((item) => bytesEqual(item.bytes, raw));
    if (found) return found.ref;
    const id = nextId();
    newObjects.push(buildStreamObject(id, raw));
    const ref = PDFRef.of(id);
    pool.push({ ref, bytes: raw });
    return ref;
  };

  for (const c of material.certs) ensureStreamRef(certEntries, c);
  for (const o of material.ocsps) ensureStreamRef(ocspEntries, o);
  for (const crl of material.crls) ensureStreamRef(crlEntries, crl);

  const vriDict = existingDss?.lookupMaybe(PDFName.of("VRI"), PDFDict)?.clone(doc.context) ?? doc.context.obj({});
  for (const entry of material.perSigVri) {
    const entryDict = doc.context.obj({});
    if (entry.certs.length > 0) {
      const arr = doc.context.obj([]);
      for (const c of entry.certs) arr.push(ensureStreamRef(certEntries, c));
      entryDict.set(PDFName.of("Cert"), arr);
    }
    if (entry.ocsps.length > 0) {
      const arr = doc.context.obj([]);
      for (const o of entry.ocsps) arr.push(ensureStreamRef(ocspEntries, o));
      entryDict.set(PDFName.of("OCSP"), arr);
    }
    if (entry.crls.length > 0) {
      const arr = doc.context.obj([]);
      for (const crl of entry.crls) arr.push(ensureStreamRef(crlEntries, crl));
      entryDict.set(PDFName.of("CRL"), arr);
    }
    vriDict.set(PDFName.of(entry.vriKey), entryDict);
  }

  const dssDict = doc.context.obj({});
  if (certEntries.length > 0) {
    const arr = doc.context.obj([]);
    for (const c of certEntries) arr.push(c.ref);
    dssDict.set(PDFName.of("Certs"), arr);
  }
  if (ocspEntries.length > 0) {
    const arr = doc.context.obj([]);
    for (const o of ocspEntries) arr.push(o.ref);
    dssDict.set(PDFName.of("OCSPs"), arr);
  }
  if (crlEntries.length > 0) {
    const arr = doc.context.obj([]);
    for (const crl of crlEntries) arr.push(crl.ref);
    dssDict.set(PDFName.of("CRLs"), arr);
  }
  if (vriDict.entries().length > 0) {
    dssDict.set(PDFName.of("VRI"), vriDict);
  }

  const dssId = nextId();
  newObjects.push({ id: dssId, gen: 0, body: serializePdfObject(dssDict) });

  const nextCat = doc.catalog.clone(doc.context);
  nextCat.set(PDFName.of("DSS"), PDFRef.of(dssId));
  const catRef = doc.context.trailerInfo.Root as PDFRef;
  newObjects.push({ id: catRef.objectNumber, gen: catRef.generationNumber, body: serializePdfObject(nextCat) });

  const prevSize = Math.max(baseCeiling, allocId);
  const { out } = incrementalAppend({
    base: req.pdf,
    objects: newObjects,
    prevSize,
    rootRef,
    infoRef,
    idStr,
  });

  let finalBytes = out;
  if (req.timestampUrl?.trim()) {
    finalBytes = await timestampPdfWeb({
      pdf: out,
      timestampUrl: req.timestampUrl,
      relayUrl: req.relayUrl,
      fetchImpl: req.fetchImpl,
    });
  } else {
    gaps.push("No RFC 3161 timestamp authority URL provided for document timestamp.");
  }

  return { bytes: finalBytes, gaps };
}
