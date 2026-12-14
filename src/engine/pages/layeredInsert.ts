import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRef } from "pdf-lib";
import { isEncryptedPdf, ENCRYPTED_SKIP_REASON } from "../documents/encryption";
import { pdfText } from "../pdfText";

export interface LayeredInsertOptions {
  layerName: string;
  /** 0-based page index in the base document where page 0 of the source lands (default 0). */
  startPage?: number;
}

export interface LayeredInsertResult {
  bytes: Uint8Array;
  overlaidPages: number;
  layerName: string;
}

function attachOcgToCatalog(doc: PDFDocument, ocgRef: PDFRef): void {
  const rawProps = doc.catalog.get(PDFName.of("OCProperties"));
  const existing = rawProps ? doc.context.lookupMaybe(rawProps, PDFDict) : undefined;
  if (existing) {
    const ocgs = existing.lookupMaybe(PDFName.of("OCGs"), PDFArray) ?? doc.context.obj([]);
    ocgs.push(ocgRef);
    existing.set(PDFName.of("OCGs"), ocgs);

    const d = existing.lookupMaybe(PDFName.of("D"), PDFDict) ?? doc.context.obj({ BaseState: PDFName.of("ON") });
    const order = d.lookupMaybe(PDFName.of("Order"), PDFArray) ?? doc.context.obj([]);
    order.push(ocgRef);
    d.set(PDFName.of("Order"), order);

    const on = d.lookupMaybe(PDFName.of("ON"), PDFArray) ?? doc.context.obj([]);
    on.push(ocgRef);
    d.set(PDFName.of("ON"), on);

    existing.set(PDFName.of("D"), d);
    return;
  }

  doc.catalog.set(
    PDFName.of("OCProperties"),
    doc.context.obj({
      OCGs: doc.context.obj([ocgRef]),
      D: doc.context.obj({
        Order: doc.context.obj([ocgRef]),
        ON: doc.context.obj([ocgRef]),
        BaseState: PDFName.of("ON"),
      }),
    }),
  );
}

/**
 * Overlay pages from `layerBytes` onto `baseBytes` inside a named PDF Optional Content Group (OCG),
 * preserving any existing OCG layers and expanding the base document if the source has more pages.
 */
export async function insertLayeredPages(
  baseBytes: ArrayBuffer,
  layerBytes: ArrayBuffer,
  opts: LayeredInsertOptions,
): Promise<LayeredInsertResult> {
  if (await isEncryptedPdf(baseBytes.slice(0)) || await isEncryptedPdf(layerBytes.slice(0))) {
    throw new Error(ENCRYPTED_SKIP_REASON);
  }
  const layerName = opts.layerName.trim() || "Inserted Layer";
  const baseDoc = await PDFDocument.load(baseBytes, { updateMetadata: false, throwOnInvalidObject: false });
  const srcDoc = await PDFDocument.load(layerBytes, { updateMetadata: false, throwOnInvalidObject: false });

  const ocgRef = baseDoc.context.register(
    baseDoc.context.obj({ Type: "OCG", Name: pdfText(layerName) }),
  );
  attachOcgToCatalog(baseDoc, ocgRef);

  const srcPages = srcDoc.getPages();
  const startPage = Math.max(0, opts.startPage ?? 0);
  const embedded = await baseDoc.embedPages(srcPages);
  const refsToTag: PDFRef[] = [];

  for (let i = 0; i < embedded.length; i++) {
    const emb = embedded[i];
    const targetIdx = startPage + i;
    while (baseDoc.getPageCount() <= targetIdx) {
      baseDoc.addPage([emb.width, emb.height]);
    }
    const page = baseDoc.getPage(targetIdx);
    page.drawPage(emb, { x: 0, y: 0, width: emb.width, height: emb.height });
    refsToTag.push(emb.ref);
  }

  // Flush before setting /OC so pdf-lib materialises each embedded page Form XObject first.
  await baseDoc.flush();
  for (const ref of refsToTag) {
    const form = baseDoc.context.lookup(ref);
    if (form && "dict" in form) {
      (form as { dict: { set: (k: PDFName, v: PDFRef) => void } }).dict.set(
        PDFName.of("OC"),
        ocgRef,
      );
    }
  }

  return {
    bytes: await baseDoc.save(),
    overlaidPages: srcPages.length,
    layerName,
  };
}
