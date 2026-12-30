export type AiCitation =
  | { kind: "markup"; id: string; label: string }
  | { kind: "sheet"; sheet: string; label: string };

export type CitationSegment =
  | { type: "text"; text: string }
  | { type: "cite"; cite: AiCitation };

/**
 * Matches `#markup:<id>` deep links or standard AEC sheet identifiers
 * (`A-101`, `S-201.2`, `M-1.01`, `E-402`, `P-100`, `C-001`, `G-002`, `L-101`, `FP-101`, `EL-101`, etc.)
 * while excluding non-sheet prefixes like `ISO-32000`, `UTF-8`, `RFI-01`, `ASI-04`, `SHA-256`, `PDF-1`.
 */
const CITE_RX = /#markup:([A-Za-z0-9_-]{1,64})|\b([A-Z]{1,2}-\d{2,3}(?:\.\d{1,2})?)\b/g;

const NON_SHEET_PREFIXES = new Set([
  "ISO",
  "UTF",
  "RFI",
  "ASI",
  "RFP",
  "RFQ",
  "PR",
  "CO",
  "SK",
  "SHA",
  "MD",
  "PDF",
  "UL",
  "NO",
  "ID",
]);

/** Split a plain text span into literal text and clickable sheet/markup citations. */
export function splitCitations(text: string): CitationSegment[] {
  const out: CitationSegment[] = [];
  CITE_RX.lastIndex = 0;
  let last = 0;
  let m: RegExpExecArray | null;

  while ((m = CITE_RX.exec(text)) !== null) {
    const start = m.index;
    const raw = m[0];
    if (m[1]) {
      if (start > last) out.push({ type: "text", text: text.slice(last, start) });
      out.push({ type: "cite", cite: { kind: "markup", id: m[1], label: raw } });
      last = start + raw.length;
      continue;
    }
    const sheet = m[2]!;
    const prefix = sheet.split("-")[0]!;
    if (NON_SHEET_PREFIXES.has(prefix)) continue;
    // Ignore obvious date fragments (e.g. "2026-12") — regex already requires letter prefix.
    if (start > last) out.push({ type: "text", text: text.slice(last, start) });
    out.push({ type: "cite", cite: { kind: "sheet", sheet, label: sheet } });
    last = start + raw.length;
  }

  if (last < text.length) out.push({ type: "text", text: text.slice(last) });
  return out.length > 0 ? out : [{ type: "text", text }];
}
