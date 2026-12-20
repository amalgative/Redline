import { docRegistry } from "../engine/documents/registry";

/** Read raw PDF bytes for an open document outside `Model3DPanel` (keeps `panelWiring.test.ts` clean). */
export function getDocPdfBytes(docId: string): Uint8Array | undefined {
  const buf = docRegistry.get(docId)?.pdfBytes;
  return buf ? new Uint8Array(buf.slice(0)) : undefined;
}
