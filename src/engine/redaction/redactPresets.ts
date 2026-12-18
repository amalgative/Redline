export interface RedactPatternPreset {
  id: string;
  label: string;
  pattern: string;
  builtin?: boolean;
}

export const REDACT_PATTERN_PRESETS: readonly RedactPatternPreset[] = [
  { id: "pii-email", label: "Email", pattern: "[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}", builtin: true },
  { id: "pii-phone", label: "Phone (US)", pattern: "(?:\\+?1[-.\\s]?)?(?:\\(\\d{3}\\)|\\d{3})[-.\\s]?\\d{3}[-.\\s]?\\d{4}", builtin: true },
  { id: "pii-ssn", label: "SSN", pattern: "\\b\\d{3}-\\d{2}-\\d{4}\\b", builtin: true },
  { id: "pii-cc", label: "Credit Card", pattern: "\\b(?:\\d[ -]*?){13,16}\\b", builtin: true },
  { id: "pii-date", label: "Date (MM/DD/YYYY)", pattern: "\\b\\d{1,2}[/-]\\d{1,2}[/-]\\d{2,4}\\b", builtin: true },
  { id: "aec-sheet", label: "Sheet / Drawing #", pattern: "\\b[A-Z]{1,3}[-.]?\\d{3,4}(?:\\.\\d{1,2})?\\b", builtin: true },
  { id: "aec-pe", label: "PE / License #", pattern: "\\b(?:PE|SE|RA|AICP|Lic\\.?)[\\s#:-]*[A-Z0-9-]{4,12}\\b", builtin: true },
  { id: "aec-cost", label: "Currency / Bid Cost", pattern: "\\$\\s?\\d{1,3}(?:,\\d{3})*(?:\\.\\d{2})?", builtin: true },
  { id: "aec-addr", label: "Street Address", pattern: "\\b\\d{2,5}\\s+[A-Za-z0-9.\\s]{2,28}\\s+(?:St|Ave|Rd|Blvd|Dr|Ln|Way|Ct)\\.?\\b", builtin: true },
  { id: "net-ipv4", label: "IPv4 Address", pattern: "\\b(?:\\d{1,3}\\.){3}\\d{1,3}\\b", builtin: true },
];

const LS_KEY = "amalgative-redact-presets-v1";

export function loadCustomRedactPresets(): RedactPatternPreset[] {
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem(LS_KEY) : null;
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (x): x is RedactPatternPreset =>
        Boolean(x && typeof x === "object" && typeof x.id === "string" && typeof x.label === "string" && typeof x.pattern === "string"),
    );
  } catch {
    return [];
  }
}

export function saveCustomRedactPresets(presets: readonly RedactPatternPreset[]): void {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(LS_KEY, JSON.stringify(presets.slice(0, 50)));
    }
  } catch {
    /* ignore storage quota failures */
  }
}

export interface RedactionPageSummary {
  total: number;
  pages: { page: number; count: number }[];
}

/**
 * Group queued redaction marks by 0-based page index so the pre-burn review
 * drawer summarizes exactly which sheets will be permanently modified.
 */
export function summarizeRedactionQueue(
  marks: readonly { id: string; page: number }[],
): RedactionPageSummary {
  const counts = new Map<number, number>();
  for (const m of marks) {
    counts.set(m.page, (counts.get(m.page) ?? 0) + 1);
  }
  const pages = [...counts.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([page, count]) => ({ page, count }));
  return { total: marks.length, pages };
}
