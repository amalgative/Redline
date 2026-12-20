import { formatGoToRTarget } from "./resolveLinkedFile";
import type { Hyperlink, Place } from "./links";
import type { TextRun } from "../render/PdfRenderer";

export interface SpecSectionTarget {
  /** Normalized CSI code, e.g. `"09 29 00"` or `"23 05 00.13"`. */
  code: string;
  /** Compact digits-only form for matching, e.g. `"092900"`. */
  compact: string;
  /** 0-based page index where the section starts. */
  page: number;
  title: string;
  /** Optional external Spec-Book file path for `openFile` GoToR links. */
  docPath?: string;
}

export interface CalloutAuditFinding {
  id: string;
  kind: "missing-sheet" | "missing-spec" | "broken-link";
  page: number;
  label: string;
  detail: string;
  rect?: { x: number; y: number; width: number; height: number };
}

export interface CalloutAuditReport {
  checkedPages: number;
  checkedLinks: number;
  missingSheetCount: number;
  missingSpecCount: number;
  brokenLinkCount: number;
  findings: CalloutAuditFinding[];
}

const CSI_RX = /\b(?:SECTION\s+)?(\d{2})[\s-](\d{2})[\s-](\d{2}(?:\.\d+)?)\b|\bSECTION\s+(\d{2})(\d{2})(\d{2}(?:\.\d+)?)\b/gi;
const SHEET_CALLOUT_RX = /\b(?:(?:DETAIL|DET\.?|SEC\.?|SECTION)\s+[A-Z0-9]{1,4}\s*\/\s*|SEE\s+SHEET\s+|REFER\s+TO\s+|[0-9]{1,3}\/)([A-Z]{1,3}[-.]?\d{2,4}(?:\.\d+)?)\b/gi;

function normalizeCsi(a: string, b: string, c: string): { code: string; compact: string } {
  const code = `${a} ${b} ${c}`;
  const compact = `${a}${b}${c}`;
  return { code, compact };
}

/** Index CSI 6-digit specification sections from extracted page text runs. */
export function indexSpecBookSections(
  pages: readonly { page: number; runs: readonly TextRun[] }[],
  docPath?: string,
): SpecSectionTarget[] {
  const seen = new Set<string>();
  const targets: SpecSectionTarget[] = [];
  for (const p of pages) {
    const line = p.runs.map((r) => r.str).join(" ");
    CSI_RX.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = CSI_RX.exec(line)) !== null) {
      const a = m[1] ?? m[4]!;
      const b = m[2] ?? m[5]!;
      const c = m[3] ?? m[6]!;
      const { code, compact } = normalizeCsi(a, b, c);
      if (seen.has(compact)) continue;
      seen.add(compact);
      const after = line.slice(m.index + m[0].length, m.index + m[0].length + 60).trim().replace(/^[-–—:\s]+/, "");
      const title = after.split(/\s{2,}|\.\s/)[0]?.trim() || `Section ${code}`;
      targets.push({
        code,
        compact,
        page: p.page,
        title,
        ...(docPath ? { docPath } : {}),
      });
    }
  }
  return targets.sort((a, b) => a.compact.localeCompare(b.compact));
}

function linkKey(page: number, x: number, y: number, targetKey: string): string {
  return `${page}:${Math.round(x)}:${Math.round(y)}:${targetKey}`;
}

/** Scan drawing sheets for CSI codes matching `targets` and build deduplicated Hyperlinks. */
export function buildSpecBookCrossLinks(opts: {
  pageRuns: readonly { page: number; runs: readonly TextRun[] }[];
  targets: readonly SpecSectionTarget[];
  sourceDocPath?: string | null;
  existingLinks?: readonly Hyperlink[];
}): Hyperlink[] {
  if (!opts.targets.length) return [];
  const byCompact = new Map(opts.targets.map((t) => [t.compact, t]));
  const existingKeys = new Set(
    (opts.existingLinks ?? []).map((h) => {
      const tgt = h.action.kind === "jumpPage" ? `p:${h.action.page}` : `f:${h.action.path}:${h.action.page ?? 0}`;
      return linkKey(h.page, h.x, h.y, tgt);
    }),
  );

  const created: Hyperlink[] = [];
  for (const p of opts.pageRuns) {
    for (const run of p.runs) {
      CSI_RX.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = CSI_RX.exec(run.str)) !== null) {
        const a = m[1] ?? m[4]!;
        const b = m[2] ?? m[5]!;
        const c = m[3] ?? m[6]!;
        const { code, compact } = normalizeCsi(a, b, c);
        const tgt = byCompact.get(compact);
        if (!tgt) continue;
        // Skip self-links inside the same Spec-Book page.
        if (!tgt.docPath && tgt.page === p.page) continue;
        const targetId = tgt.docPath
          ? `f:${formatGoToRTarget(tgt.docPath, opts.sourceDocPath)}:${tgt.page}`
          : `p:${tgt.page}`;
        const key = linkKey(p.page, run.x, run.y, targetId);
        if (existingKeys.has(key)) continue;
        existingKeys.add(key);

        const action: Hyperlink["action"] = tgt.docPath
          ? {
              kind: "openFile",
              path: formatGoToRTarget(tgt.docPath, opts.sourceDocPath),
              page: tgt.page,
            }
          : {
              kind: "jumpPage",
              page: tgt.page,
              zoom: "fitPage",
            };
        created.push({
          id: `speclink-${p.page}-${created.length}-${Date.now().toString(36)}`,
          page: p.page,
          x: run.x,
          y: run.y,
          width: Math.max(24, run.width),
          height: Math.max(10, run.height),
          action,
          title: `Spec ${code} — ${tgt.title}`,
        });
      }
    }
  }
  return created;
}

function normSheet(s: string): string {
  return s.trim().toUpperCase().replace(/\s+/g, "");
}

/**
 * Audit drawing callouts (`3/A-501`, `SEE SHEET S-201`), CSI spec references, and
 * existing hyperlinks for missing sheets, missing spec sections, or broken targets.
 */
export function auditBrokenCallouts(opts: {
  pageRuns: readonly { page: number; runs: readonly TextRun[] }[];
  pageLabels: readonly string[];
  pageCount: number;
  existingLinks: readonly Hyperlink[];
  places: readonly Place[];
  specTargets?: readonly SpecSectionTarget[];
}): CalloutAuditReport {
  const knownSheets = new Set<string>();
  for (let i = 0; i < opts.pageLabels.length; i++) {
    const lbl = opts.pageLabels[i];
    if (lbl) knownSheets.add(normSheet(lbl));
  }
  const knownSpecs = new Set((opts.specTargets ?? []).map((t) => t.compact));
  const placeNames = new Set(opts.places.map((p) => p.name));
  const findings: CalloutAuditFinding[] = [];
  const seenCallouts = new Set<string>();

  for (const p of opts.pageRuns) {
    for (const run of p.runs) {
      SHEET_CALLOUT_RX.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = SHEET_CALLOUT_RX.exec(run.str)) !== null) {
        const sheetRef = normSheet(m[1]!);
        if (knownSheets.size === 0 || knownSheets.has(sheetRef)) continue;
        const dedupe = `ms:${p.page}:${sheetRef}`;
        if (seenCallouts.has(dedupe)) continue;
        seenCallouts.add(dedupe);
        findings.push({
          id: `ca-${findings.length + 1}`,
          kind: "missing-sheet",
          page: p.page,
          label: `Missing sheet ${sheetRef}`,
          detail: `Referenced by "${m[0].trim()}" on p.${p.page + 1}`,
          rect: { x: run.x, y: run.y, width: Math.max(16, run.width), height: Math.max(10, run.height) },
        });
      }

      if (knownSpecs.size > 0) {
        CSI_RX.lastIndex = 0;
        let sm: RegExpExecArray | null;
        while ((sm = CSI_RX.exec(run.str)) !== null) {
          const a = sm[1] ?? sm[4]!;
          const b = sm[2] ?? sm[5]!;
          const c = sm[3] ?? sm[6]!;
          const { code, compact } = normalizeCsi(a, b, c);
          if (knownSpecs.has(compact)) continue;
          const dedupe = `sp:${p.page}:${compact}`;
          if (seenCallouts.has(dedupe)) continue;
          seenCallouts.add(dedupe);
          findings.push({
            id: `ca-${findings.length + 1}`,
            kind: "missing-spec",
            page: p.page,
            label: `Missing spec ${code}`,
            detail: `Referenced on p.${p.page + 1} (not in attached Spec Book)`,
            rect: { x: run.x, y: run.y, width: Math.max(16, run.width), height: Math.max(10, run.height) },
          });
        }
      }
    }
  }

  for (const h of opts.existingLinks) {
    if (h.action.kind === "jumpPage") {
      const pg = h.action.page;
      if (typeof pg !== "number" || pg < 0 || pg >= opts.pageCount) {
        findings.push({
          id: `ca-${findings.length + 1}`,
          kind: "broken-link",
          page: h.page,
          label: h.title || `Link on p.${h.page + 1}`,
          detail: `Target page ${typeof pg === "number" ? pg + 1 : "?"} is out of range (1..${opts.pageCount})`,
          rect: { x: h.x, y: h.y, width: h.width, height: h.height },
        });
      }
    } else if (h.action.kind === "jumpPlace") {
      if (!h.action.place || !placeNames.has(h.action.place)) {
        findings.push({
          id: `ca-${findings.length + 1}`,
          kind: "broken-link",
          page: h.page,
          label: h.title || `Link on p.${h.page + 1}`,
          detail: `Target Place "${h.action.place ?? ""}" does not exist`,
          rect: { x: h.x, y: h.y, width: h.width, height: h.height },
        });
      }
    } else if (h.action.kind === "openFile") {
      if (!h.action.path || !h.action.path.trim()) {
        findings.push({
          id: `ca-${findings.length + 1}`,
          kind: "broken-link",
          page: h.page,
          label: h.title || `Link on p.${h.page + 1}`,
          detail: "Linked external file path is empty",
          rect: { x: h.x, y: h.y, width: h.width, height: h.height },
        });
      }
    }
  }

  return {
    checkedPages: opts.pageRuns.length,
    checkedLinks: opts.existingLinks.length,
    missingSheetCount: findings.filter((f) => f.kind === "missing-sheet").length,
    missingSpecCount: findings.filter((f) => f.kind === "missing-spec").length,
    brokenLinkCount: findings.filter((f) => f.kind === "broken-link").length,
    findings,
  };
}

const csvCell = (v: string | number): string => {
  const s = String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function exportCalloutAuditCsv(report: CalloutAuditReport): string {
  const rows = [["Kind", "Page", "Label", "Detail"].map(csvCell).join(",")];
  for (const f of report.findings) {
    rows.push([f.kind, f.page + 1, f.label, f.detail].map(csvCell).join(","));
  }
  return rows.join("\r\n");
}
