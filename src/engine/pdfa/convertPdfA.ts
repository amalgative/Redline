import { PDFArray, PDFDict, PDFDocument, PDFName } from "pdf-lib";
import { MARKUPS_ATTACHMENT } from "../export/pdf/payloadData";
import {
  addOutputIntent,
  describeAttachments,
  stripEmbeddedAttachments,
  writeFileId,
  writeMetadata,
  type AttachmentFacts,
  type PdfaStandard,
} from "./pdfaDocument";
export type { PdfaStandard };
import { embedFonts, type FontOutcome, type FontProblem, type PdfaFontSource } from "./pdfaFonts";

/**
 * `spec.md` §58.1 — Save a Copy as PDF/A-3b. Bytes in (the document as Save would
 * write it), bytes out, and nothing written unless every step succeeded.
 *
 * ⚠⚠ Three outcomes, never a partial file: CONVERTED, a QUESTION for the user
 * (a font that is not installed, §58.1.1 — the owner's rule is ask, never
 * substitute silently), or REFUSED with each reason.
 * ⚠ It does not claim conformance. The report says what was DONE; whether the result
 * conforms is veraPDF's answer (`pdfa.veraPdf.test.ts`), never this function's.
 */

export type DocumentRefusal = "encrypted" | "javascript";

export interface PdfaReport {
  standard: PdfaStandard;
  outputIntent: "added" | "kept";
  fonts: FontOutcome[];
  attachments: AttachmentFacts[];
  attachmentsStripped?: number;
}

export type PdfaOutcome =
  | { status: "converted"; bytes: Uint8Array; report: PdfaReport }
  | { status: "question"; fonts: Extract<FontProblem, { kind: "needs-lookalike" }>[] }
  | { status: "refused"; document: DocumentRefusal[]; fonts: FontProblem[] };

/**
 * One problem per font NAME, its pages merged. ⚠ A file holds a dictionary per
 * page range (sample.pdf: four for two fonts), and asking "use Liberation Sans for
 * Helvetica?" twice is asking the user to answer the same question twice — with the
 * chance of answering it differently.
 */
function byFont(problems: FontProblem[]): FontProblem[] {
  const out = new Map<string, FontProblem>();
  for (const p of problems) {
    const k = `${p.kind}|${p.use.name}`;
    const prev = out.get(k);
    if (!prev) out.set(k, { ...p, use: { ...p.use, pages: [...p.use.pages] } });
    else prev.use.pages = [...new Set([...prev.use.pages, ...p.use.pages])].sort((a, b) => a - b);
  }
  return [...out.values()];
}

export async function convertToPdfA(
  bytes: Uint8Array,
  opts: {
    producer: string;
    nowMs: number;
    fonts: PdfaFontSource;
    /** Target archival standard (defaults to PDF/A-3b so editable markups remain attached). */
    standard?: PdfaStandard;
    /** The user's answers: a font's name → the lookalike family, or null for "no". */
    approved?: Readonly<Record<string, string | null>>;
  },
): Promise<PdfaOutcome> {
  const standard: PdfaStandard = opts.standard ?? "PDF/A-3b";
  // ⚠ Loaded WITH `ignoreEncryption` and then asked, rather than catching pdf-lib's
  // EncryptedPDFError: that `instanceof` failed under the test runner (measured —
  // the throw escaped the catch), and a refusal must not depend on class identity.
  const doc = await PDFDocument.load(bytes, { updateMetadata: false, ignoreEncryption: true });
  if (doc.isEncrypted) return { status: "refused", document: ["encrypted"], fonts: [] };
  const refusals: DocumentRefusal[] = [];
  const names = doc.catalog.lookupMaybe(PDFName.of("Names"), PDFDict);
  const openAction = doc.catalog.lookup(PDFName.of("OpenAction"));
  if (
    names?.has(PDFName.of("JavaScript")) ||
    doc.catalog.has(PDFName.of("AA")) ||
    (openAction instanceof PDFDict && openAction.get(PDFName.of("S"))?.toString() === "/JavaScript")
  ) {
    // ⚠ Refused, not stripped: a script is behaviour somebody put there, and removing
    // it silently changes what the document does.
    refusals.push("javascript");
  }

  const fonts = await embedFonts(doc, opts.fonts, opts.approved ?? {});
  const problems = byFont(fonts.problems);
  const questions = problems.filter((p): p is Extract<FontProblem, { kind: "needs-lookalike" }> => p.kind === "needs-lookalike");
  const hardProblems = problems.filter((p) => p.kind !== "needs-lookalike");
  if (refusals.length || hardProblems.length) return { status: "refused", document: refusals, fonts: hardProblems };
  if (questions.length) return { status: "question", fonts: questions };

  const outputIntent = addOutputIntent(doc);
  writeMetadata(doc, opts.producer, opts.nowMs, standard);
  let attachments: AttachmentFacts[] = [];
  let attachmentsStripped = 0;
  if (standard === "PDF/A-2b") {
    attachmentsStripped = stripEmbeddedAttachments(doc);
  } else {
    attachments = describeAttachments(doc, opts.nowMs, MARKUPS_ATTACHMENT);
    // ⚠ Unused so far but kept honest: an /AF array left EMPTY is not a PDF/A-3 error,
    // and one is only written when there were attachments.
    if (!attachments.length && doc.catalog.lookupMaybe(PDFName.of("AF"), PDFArray)?.size() === 0) doc.catalog.delete(PDFName.of("AF"));
  }
  writeFileId(doc, bytes);
  return {
    status: "converted",
    bytes: await doc.save(),
    report: {
      standard,
      outputIntent,
      fonts: fonts.done,
      attachments,
      ...(attachmentsStripped > 0 ? { attachmentsStripped } : {}),
    },
  };
}

export async function convertToPdfA3b(
  bytes: Uint8Array,
  opts: {
    producer: string;
    nowMs: number;
    fonts: PdfaFontSource;
    approved?: Readonly<Record<string, string | null>>;
  },
): Promise<PdfaOutcome> {
  return convertToPdfA(bytes, { ...opts, standard: "PDF/A-3b" });
}
