export interface ParsedRfiDraft {
  title: string;
  question: string;
  specSection: string;
  trade: string;
  suggestedResolution: string;
}

const CLEAN_MD_RE = /^[*_#\s>`-]+|[*_`]+$/g;

function extractField(text: string, labelPattern: RegExp): string {
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim();
    const m = line.match(labelPattern);
    if (!m) continue;
    const inline = m[1]?.trim().replace(CLEAN_MD_RE, "").trim() ?? "";
    if (inline) return inline;
    // Collect next non-empty line if the heading sits on its own line.
    const next = lines[i + 1]?.trim().replace(CLEAN_MD_RE, "").trim() ?? "";
    if (next) return next;
  }
  return "";
}

/**
 * Parse an AI assistant Markdown draft into structured RFI / Punch fields so
 * users can push a draft directly into the RFI Log or Punch List in one click.
 */
export function parseAiRfiDraft(markdownText: string): ParsedRfiDraft {
  const raw = markdownText.trim();
  const title =
    extractField(raw, /^(?:#{1,4}\s*)?(?:\*\*)?(?:RFI\s*)?(?:Title|Subject|Issue)(?:\*\*)?\s*[:\-–]\s*(.*)$/i) ||
    raw
      .split(/\r?\n/)
      .map((l) => l.trim().replace(CLEAN_MD_RE, "").trim())
      .find((l) => l.length > 0)
      ?.slice(0, 96) ||
    "AI Draft RFI";

  const question =
    extractField(raw, /^(?:#{1,4}\s*)?(?:\*\*)?(?:Question|Description|Inquiry|Conflict|Clarification)(?:\*\*)?\s*[:\-–]\s*(.*)$/i) ||
    raw;

  const specSection =
    extractField(raw, /^(?:#{1,4}\s*)?(?:\*\*)?(?:Spec(?:\s*Section)?|Specification|CSI(?:\s*Section)?|Reference)(?:\*\*)?\s*[:\-–]\s*(.*)$/i) ||
    (raw.match(/\b(\d{2}\s\d{2}\s\d{2})\b/)?.[1] ?? "");

  const trade =
    extractField(raw, /^(?:#{1,4}\s*)?(?:\*\*)?(?:Trade|Discipline|Responsible)(?:\*\*)?\s*[:\-–]\s*(.*)$/i) ||
    "General";

  const suggestedResolution =
    extractField(raw, /^(?:#{1,4}\s*)?(?:\*\*)?(?:Suggested\s*Resolution|Recommendation|Proposed\s*Action|Resolution)(?:\*\*)?\s*[:\-–]\s*(.*)$/i);

  return {
    title: title.slice(0, 120),
    question: question.slice(0, 2000),
    specSection: specSection.slice(0, 64),
    trade: trade.slice(0, 48),
    suggestedResolution: suggestedResolution.slice(0, 1000),
  };
}
