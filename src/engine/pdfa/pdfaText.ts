import type { DocumentRefusal, PdfaReport } from "./convertPdfA";
import type { FontProblem } from "./pdfaFonts";

/**
 * `spec.md` §58.1.2 — the words the dialog shows. Here, not in the component, so the
 * sentences a user acts on are unit-tested (and one wording serves any caller).
 */

/** "page 3", "pages 1–4", "pages 1, 3 and 7–9". */
export function pageList(pages: readonly number[]): string {
  const sorted = [...new Set(pages)].sort((a, b) => a - b);
  const runs: string[] = [];
  for (let i = 0; i < sorted.length; ) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j++;
    runs.push(j > i ? `${sorted[i]}–${sorted[j]}` : String(sorted[i]));
    i = j + 1;
  }
  const word = sorted.length === 1 ? "page" : "pages";
  return runs.length <= 1 ? `${word} ${runs.join("")}` : `${word} ${runs.slice(0, -1).join(", ")} and ${runs[runs.length - 1]}`;
}

const DOCUMENT: Record<DocumentRefusal, string> = {
  encrypted: "The document is password-protected. An archival copy must open without a password — remove the protection first (Document ▸ Security).",
  javascript: "The document contains JavaScript. PDF/A does not allow scripts, and removing them would change what the document does, so it is not done automatically.",
};

export function describeDocumentRefusal(r: DocumentRefusal): string {
  return DOCUMENT[r];
}

/** One sentence per font problem, naming the font and where it is used. */
export function describeFontProblem(p: FontProblem): string {
  const where = pageList(p.use.pages);
  switch (p.kind) {
    case "needs-lookalike":
      return `${p.use.name} (${where}) is not installed on this computer.`;
    case "no-lookalike":
      return `${p.use.name} (${where}) is not installed on this computer, and no similar font is installed to use instead.`;
    case "declined":
      return `${p.use.name} (${where}) is not installed, and you chose not to use a similar font.`;
    case "restricted":
      return `${p.use.name} (${where}): the license of the installed ${p.family} does not allow it to be embedded in a PDF.`;
    case "unsupported":
      return `${p.use.name} (${where}): ${p.why}.`;
  }
}

const kb = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

/** The report's lines (§58.1.2) — what was done, never "conforms". */
export function describeReport(r: PdfaReport): string[] {
  const lines: string[] = [];
  const embedded = r.fonts.filter((f) => f.kind === "embedded");
  const seen = new Set<string>();
  for (const f of embedded) {
    if (seen.has(f.name) || f.kind !== "embedded") continue;
    seen.add(f.name);
    const size = embedded.filter((e) => e.name === f.name && e.kind === "embedded").reduce((s, e) => s + (e.kind === "embedded" ? e.bytes : 0), 0);
    lines.push(
      f.from === "lookalike"
        ? `${f.name} was not installed — embedded ${f.family} in its place, as you chose (${kb(size)}).`
        : `${f.name} embedded from this computer (${kb(size)}).`,
    );
  }
  const already = new Set(r.fonts.filter((f) => f.kind === "already").map((f) => f.name));
  if (already.size) lines.push(`${already.size} font${already.size === 1 ? " was" : "s were"} already embedded.`);
  lines.push(r.outputIntent === "added" ? "Colours are defined as sRGB." : "The document's own colour profile was kept.");
  if (r.standard === "PDF/A-2b") {
    lines.push(
      r.attachmentsStripped
        ? `Written as PDF/A-2b (removed ${r.attachmentsStripped} embedded file${r.attachmentsStripped === 1 ? "" : "s"} per ISO 19005-2).`
        : "Written as PDF/A-2b (ISO 19005-2).",
    );
  }
  for (const a of r.attachments) {
    lines.push(
      a.relationship === "Data"
        ? "Your markups are kept inside the file, so the copy reopens with them editable."
        : `The attachment “${a.name}” is kept.`,
    );
  }
  return lines;
}
