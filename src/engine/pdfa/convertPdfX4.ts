/**
 * PDF/X-4 (ISO 15930-7) export helper (`Track G3`).
 *
 * Preserves live transparency while adding a `/GTS_PDFX` OutputIntent,
 * setting `/Trapped /False`, writing PDF/X-4 XMP metadata, ensuring `/TrimBox`
 * (and optional `/BleedBox` inset), and optionally stripping `/JavaScript`.
 */

import { PDFDocument, PDFName, PDFRef } from "pdf-lib";
import { pdfText } from "../pdfText";
import { writeFileId } from "./pdfaDocument";

export interface PdfX4Options {
  title?: string;
  bleedInsetPt?: number;
  trimInsetPt?: number;
  stripJavaScript?: boolean;
  outputConditionIdentifier?: string;
}

export interface PdfX4Result {
  bytes: Uint8Array;
  standard: "PDF/X-4";
  pagesUpdated: number;
  strippedJavaScript: boolean;
  notes: string[];
}

export async function convertToPdfX4(
  inputBytes: Uint8Array,
  opts: PdfX4Options = {},
): Promise<PdfX4Result> {
  const doc = await PDFDocument.load(inputBytes, { updateMetadata: false });
  const ctx = doc.context;
  const notes: string[] = [];

  if (opts.title?.trim()) {
    doc.setTitle(opts.title.trim());
  }

  // Ensure /OutputIntents includes /GTS_PDFX
  const catalog = doc.catalog;
  const oiId = opts.outputConditionIdentifier?.trim() || "FOGRA39";
  const oiDict = ctx.obj({
    Type: "OutputIntent",
    S: "GTS_PDFX",
  });
  oiDict.set(PDFName.of("OutputConditionIdentifier"), pdfText(oiId));
  oiDict.set(PDFName.of("RegistryName"), pdfText("http://www.color.org"));
  oiDict.set(PDFName.of("Info"), pdfText(`PDF/X-4 (${oiId})`));
  catalog.set(PDFName.of("OutputIntents"), ctx.obj([ctx.register(oiDict)]));
  notes.push(`Added /GTS_PDFX OutputIntent (${oiId}).`);

  // Mark /Trapped /False in Info dictionary
  const infoRef = doc.context.trailerInfo.Info;
  if (infoRef instanceof PDFRef) {
    const info = ctx.lookup(infoRef);
    if (info && "set" in info && typeof info.set === "function") {
      info.set(PDFName.of("Trapped"), PDFName.of("False"));
    }
  }

  // Strip /JavaScript if requested
  let strippedJavaScript = false;
  if (opts.stripJavaScript) {
    const names = catalog.lookup(PDFName.of("Names"));
    if (names && "delete" in names && typeof names.delete === "function") {
      if ("has" in names && typeof names.has === "function" && names.has(PDFName.of("JavaScript"))) {
        names.delete(PDFName.of("JavaScript"));
        strippedJavaScript = true;
        notes.push("Removed catalog /Names /JavaScript.");
      }
    }
  }

  // Ensure TrimBox & optional BleedBox
  const trimInset = Math.max(0, opts.trimInsetPt ?? 0);
  const bleedInset = Math.max(0, opts.bleedInsetPt ?? 0);
  const pages = doc.getPages();
  for (const p of pages) {
    const mb = p.getMediaBox();
    if (!p.node.has(PDFName.of("TrimBox"))) {
      p.setTrimBox(
        mb.x + trimInset,
        mb.y + trimInset,
        Math.max(1, mb.width - trimInset * 2),
        Math.max(1, mb.height - trimInset * 2),
      );
    }
    if (bleedInset > 0 && !p.node.has(PDFName.of("BleedBox"))) {
      p.setBleedBox(
        mb.x + bleedInset,
        mb.y + bleedInset,
        Math.max(1, mb.width - bleedInset * 2),
        Math.max(1, mb.height - bleedInset * 2),
      );
    }
  }
  notes.push(`Ensured TrimBox on ${pages.length} page${pages.length === 1 ? "" : "s"} (live transparency preserved).`);

  // Minimal XMP PDF/X-4 marker
  const xmp = [
    `<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?>`,
    `<x:xmpmeta xmlns:x="adobe:ns:meta/">`,
    `<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">`,
    `<rdf:Description rdf:about="" xmlns:pdfxid="http://www.npes.org/pdfx/ns/id/">`,
    `<pdfxid:GTS_PDFXVersion>PDF/X-4</pdfxid:GTS_PDFXVersion>`,
    `</rdf:Description>`,
    `</rdf:RDF>`,
    `</x:xmpmeta>`,
    `<?xpacket end="w"?>`,
  ].join("");
  const metaStream = ctx.stream(new TextEncoder().encode(xmp), {
    Type: "Metadata",
    Subtype: "XML",
  });
  catalog.set(PDFName.of("Metadata"), ctx.register(metaStream));

  writeFileId(doc, inputBytes);
  const bytes = await doc.save();
  return {
    bytes,
    standard: "PDF/X-4",
    pagesUpdated: pages.length,
    strippedJavaScript,
    notes,
  };
}
