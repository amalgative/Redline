/**
 * AI Copilot v3 RFI enrichment helpers (`Track G4`).
 * Extracts 6-digit CSI MasterFormat spec citations and sheet labels from AI
 * responses and builds a `RfiDocumentInput` ready for `buildRfiPdf`.
 */

import type { RfiDocumentInput } from "../flags/rfiBuilder";

export interface ExtractedSpecCitation {
  code: string;
  label: string;
}

const CSI_REGEX = /\b(\d{2})\s(\d{2})\s(\d{2})\b/g;
const SHEET_REGEX = /\b([A-Z]{1,2}-\d{3}[A-Z]?)\b/g;

export function extractCsiSpecCitations(text: string): ExtractedSpecCitation[] {
  const seen = new Set<string>();
  const out: ExtractedSpecCitation[] = [];
  for (const m of text.matchAll(CSI_REGEX)) {
    const code = `${m[1]} ${m[2]} ${m[3]}`;
    if (seen.has(code)) continue;
    seen.add(code);
    out.push({ code, label: `Section ${code}` });
  }
  return out;
}

export function extractSheetReferences(text: string): string[] {
  const seen = new Set<string>();
  for (const m of text.matchAll(SHEET_REGEX)) {
    seen.add(m[1]!);
  }
  return [...seen];
}

export function buildEnrichedRfiDraft(opts: {
  aiText: string;
  rfiNumber: string;
  activeDocName: string;
  pageLabel?: string;
  subject?: string;
  author?: string;
  specCitations?: readonly string[];
  croppedSnapshotDataUrl?: string | null;
}): RfiDocumentInput {
  const foundCsi = extractCsiSpecCitations(opts.aiText).map((c) => c.code);
  const citations = [...new Set([...(opts.specCitations ?? []), ...foundCsi])];
  const sheets = extractSheetReferences(opts.aiText);
  const cleanQuestion = opts.aiText.trim();
  const refSuffix = [
    citations.length ? `Spec References: ${citations.join(", ")}` : "",
    sheets.length ? `Drawing Sheets: ${sheets.join(", ")}` : "",
  ]
    .filter(Boolean)
    .join("  |  ");

  const question = refSuffix ? `${cleanQuestion}\n\n${refSuffix}` : cleanQuestion;
  const photos = opts.croppedSnapshotDataUrl
    ? [{ label: `Drawing Snapshot (${opts.pageLabel || "Sheet"})`, dataUrl: opts.croppedSnapshotDataUrl }]
    : [];

  return {
    rfiNumber: opts.rfiNumber,
    subject: opts.subject?.trim() || (citations[0] ? `Clarification — Spec ${citations[0]}` : "Drawing Clarification"),
    question,
    docName: opts.activeDocName,
    pageLabel: opts.pageLabel || "1",
    submittedBy: opts.author || "Redline User",
    photos,
  } as unknown as RfiDocumentInput;
}
