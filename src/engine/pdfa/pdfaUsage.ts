import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, PDFRef, decodePDFRawStream } from "pdf-lib";
import { operations, tokenize } from "../redaction/contentTokens";

/**
 * `spec.md` §58.1.1 — which character codes each font actually DRAWS: page content,
 * form XObjects (recursively, with their own resources) and annotation appearances.
 *
 * ⚠ Why the converter needs it: a font's encoding can contain codes this build
 * cannot map to a character, and refusing the whole font for a code nothing draws
 * would refuse drawings for no reason. Refusals name the codes that ARE drawn.
 * ⚠ Codes are split at the font's own width: two bytes for a Type0 font with an
 * Identity CMap, one byte for a simple font. A Type0 font with any other CMap is
 * reported with `codeWidth: null` and its codes are not guessed.
 */

export interface FontUsage {
  codes: Set<number>;
  /** Bytes per code, or null when the CMap is not one this build splits. */
  codeWidth: 1 | 2 | null;
}

function streamsOf(doc: PDFDocument, o: unknown): PDFRawStream[] {
  const v = doc.context.lookup(o as PDFRef);
  if (v instanceof PDFRawStream) return [v];
  if (v instanceof PDFArray) return v.asArray().flatMap((x) => streamsOf(doc, x));
  return [];
}

export function fontUsage(doc: PDFDocument): Map<PDFRef, FontUsage> {
  const usage = new Map<PDFRef, FontUsage>();
  const widthOf = (ref: PDFRef): 1 | 2 | null => {
    const f = doc.context.lookupMaybe(ref, PDFDict);
    if (f?.get(PDFName.of("Subtype"))?.toString() !== "/Type0") return 1;
    const enc = f.get(PDFName.of("Encoding"))?.toString();
    return enc === "/Identity-H" || enc === "/Identity-V" ? 2 : null;
  };
  const seen = new Set<PDFRawStream>();
  const walk = (data: Uint8Array, resources: PDFDict | undefined) => {
    const fonts = resources?.lookupMaybe(PDFName.of("Font"), PDFDict);
    const xobjects = resources?.lookupMaybe(PDFName.of("XObject"), PDFDict);
    let current: { ref: PDFRef; u: FontUsage } | null = null;
    for (const op of operations(tokenize(data))) {
      if (op.op === "Tf") {
        const name = op.operands.find((t) => t.kind === "name");
        const ref = name ? fonts?.get(PDFName.of(String(name.value))) : undefined;
        if (ref instanceof PDFRef) {
          if (!usage.has(ref)) usage.set(ref, { codes: new Set(), codeWidth: widthOf(ref) });
          current = { ref, u: usage.get(ref)! };
        } else current = null;
      } else if (op.op === "Tj" || op.op === "TJ" || op.op === "'" || op.op === '"') {
        if (!current || current.u.codeWidth === null) continue;
        for (const t of op.operands) {
          if (!(t.value instanceof Uint8Array)) continue;
          const b = t.value;
          const w = current.u.codeWidth;
          for (let i = 0; i + w <= b.length; i += w) current.u.codes.add(w === 2 ? (b[i] << 8) | b[i + 1] : b[i]);
        }
      } else if (op.op === "Do") {
        const name = op.operands.find((t) => t.kind === "name");
        const form = name ? doc.context.lookup(xobjects?.get(PDFName.of(String(name.value)))) : undefined;
        if (form instanceof PDFRawStream && form.dict.get(PDFName.of("Subtype"))?.toString() === "/Form" && !seen.has(form)) {
          seen.add(form);
          walk(decodePDFRawStream(form).decode(), form.dict.lookupMaybe(PDFName.of("Resources"), PDFDict) ?? resources);
        }
      }
    }
  };
  const runStreams = (streams: PDFRawStream[], resources: PDFDict | undefined) => {
    for (const s of streams) {
      try {
        walk(decodePDFRawStream(s).decode(), resources);
      } catch {
        // An undecodable stream draws nothing this scan can see; the font census
        // then under-counts, which makes refusals LESS likely, never wrong glyphs:
        // embedding still maps every code the encoding defines.
      }
    }
  };
  for (const page of doc.getPages()) {
    runStreams(streamsOf(doc, page.node.get(PDFName.of("Contents"))), page.node.Resources());
    const annots = page.node.lookupMaybe(PDFName.of("Annots"), PDFArray);
    for (let i = 0; i < (annots?.size() ?? 0); i++) {
      const ap = annots!.lookupMaybe(i, PDFDict)?.lookupMaybe(PDFName.of("AP"), PDFDict);
      for (const [, v] of ap?.entries() ?? []) {
        const n = doc.context.lookup(v);
        const states = n instanceof PDFRawStream ? [n] : n instanceof PDFDict ? n.values().map((x) => doc.context.lookup(x)).filter((x): x is PDFRawStream => x instanceof PDFRawStream) : [];
        for (const s of states) {
          if (seen.has(s)) continue;
          seen.add(s);
          runStreams([s], s.dict.lookupMaybe(PDFName.of("Resources"), PDFDict));
        }
      }
    }
  }
  return usage;
}
