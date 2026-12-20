import { PDFDocument } from "pdf-lib";
import {
  preflight,
  type PreflightFinding,
  type PreflightOptions,
  type PreflightReport,
  type PreflightStandard,
} from "./rules";
import { inspectPageBoxes } from "./fixups";

export type PreflightRuleOverride = "default" | "warn" | "fail" | "off";

export type CustomPreflightRuleKind =
  | "min-bleed-pt"
  | "max-page-count"
  | "require-page-labels"
  | "forbid-spot-colors"
  | "forbid-annotations";

export interface CustomPreflightRule {
  id: string;
  kind: CustomPreflightRuleKind;
  threshold?: number;
  severity: "warn" | "fail";
}

export interface PreflightProfile {
  id: string;
  name: string;
  description?: string;
  baseStandard: PreflightStandard;
  builtIn?: boolean;
  ruleOverrides: Record<string, PreflightRuleOverride>;
  customRules?: CustomPreflightRule[];
  requireTrimBox?: boolean;
  requireBleedBox?: boolean;
  warnOverprint?: boolean;
  maxTacPct?: number;
}

export interface PreflightProfileReport extends PreflightReport {
  profileId: string;
  profileName: string;
  pageCount: number;
  failCount: number;
  warnCount: number;
  suppressedCount: number;
}

export const BUILTIN_PREFLIGHT_PROFILES: readonly PreflightProfile[] = [
  {
    id: "builtin-pdfx1a",
    name: "Press Ready (PDF/X-1a)",
    description: "CMYK/print checks plus bleed box and overprint warnings.",
    baseStandard: "pdfx1a",
    builtIn: true,
    ruleOverrides: {},
    requireBleedBox: true,
    warnOverprint: true,
    maxTacPct: 300,
  },
  {
    id: "builtin-pdfx4",
    name: "Modern Press (PDF/X-4)",
    description: "Live-transparency print exchange with TrimBox and BleedBox checks.",
    baseStandard: "pdfx4",
    builtIn: true,
    ruleOverrides: {},
    requireTrimBox: true,
    requireBleedBox: true,
    warnOverprint: true,
    maxTacPct: 300,
  },
  {
    id: "builtin-pdfa1b",
    name: "Archival (PDF/A-1b)",
    description: "Long-term archival checks without transparency or scripts.",
    baseStandard: "pdfa1b",
    builtIn: true,
    ruleOverrides: {},
  },
  {
    id: "builtin-pdfe1",
    name: "Engineering (PDF/E-1)",
    description: "Technical drawing exchange compliance check.",
    baseStandard: "pdfe1",
    builtIn: true,
    ruleOverrides: {},
  },
  {
    id: "builtin-pdfua1",
    name: "Accessible (PDF/UA-1)",
    description: "Document tagging, language, reading order, and alt-text checks.",
    baseStandard: "pdfua1",
    builtIn: true,
    ruleOverrides: {},
  },
];

/** Run a Preflight profile on PDF bytes without altering `preflight()` or `notChecked` honesty. */
export async function runPreflightProfile(
  bytes: Uint8Array,
  profile: PreflightProfile,
  opts?: PreflightOptions,
): Promise<PreflightProfileReport> {
  const base = await preflight(bytes, profile.baseStandard, opts);
  const pageCount = await PDFDocument.load(bytes, { updateMetadata: false, ignoreEncryption: true })
    .then((d) => d.getPageCount())
    .catch(() => 0);
  const candidates: PreflightFinding[] = [...base.findings];

  if (profile.requireTrimBox || profile.requireBleedBox || profile.warnOverprint) {
    try {
      const boxReport = await inspectPageBoxes(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, 0);
      if (profile.requireTrimBox && !boxReport.trimBox) {
        candidates.push({
          rule: "box.trimMissing",
          severity: "warn",
          label: boxReport.mediaBox
            ? "TrimBox is missing on page 1 (falling back to MediaBox)."
            : "TrimBox is missing on page 1.",
          detail: "Set a TrimBox in Print Production ▸ Page Boxes for accurate press trimming.",
        });
      }
      if (profile.requireBleedBox && !boxReport.bleedBox) {
        candidates.push({
          rule: "box.bleedMissing",
          severity: "warn",
          label: "BleedBox is missing on page 1.",
          detail: "Add a BleedBox inset (typically 0.125 in / 9 pt) in Print Production before press output.",
        });
      }
      if (
        profile.warnOverprint &&
        (boxReport.overprint.strokeOverprint || boxReport.overprint.fillOverprint)
      ) {
        candidates.push({
          rule: "print.overprintActive",
          severity: "warn",
          label: "Overprint state flags (/OP or /op) detected.",
          detail: `Affected graphic state entries: ${boxReport.overprint.extGStateCount}. Verify separations before printing.`,
        });
      }
    } catch {
      /* Page box inspection is best-effort and must not break core preflight report. */
    }
  }

  // Evaluate custom profile rules (Track G3)
  if (profile.customRules && profile.customRules.length > 0) {
    for (const rule of profile.customRules) {
      if (rule.kind === "max-page-count" && rule.threshold !== undefined && pageCount > rule.threshold) {
        candidates.push({
          rule: `custom.maxPageCount`,
          severity: rule.severity,
          label: `Document has ${pageCount} pages (exceeds limit of ${rule.threshold}).`,
        });
      }
      if (rule.kind === "forbid-spot-colors" || rule.kind === "min-bleed-pt") {
        try {
          const boxReport = await inspectPageBoxes(
            bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
            0,
          );
          if (rule.kind === "forbid-spot-colors" && boxReport.spotInks.length > 0) {
            candidates.push({
              rule: "custom.forbidSpotColors",
              severity: rule.severity,
              label: `Detected ${boxReport.spotInks.length} spot/DeviceN color(s).`,
            });
          }
          if (rule.kind === "min-bleed-pt" && rule.threshold !== undefined) {
            if (!boxReport.bleedBox) {
              candidates.push({
                rule: "custom.minBleedPt",
                severity: rule.severity,
                label: `BleedBox missing (minimum ${rule.threshold} pt required).`,
              });
            }
          }
        } catch {
          /* ignore */
        }
      }
    }
  }

  let suppressedCount = 0;
  const filtered: PreflightFinding[] = [];
  for (const f of candidates) {
    const ov = profile.ruleOverrides[f.rule] ?? "default";
    if (ov === "off") {
      suppressedCount++;
      continue;
    }
    if (ov === "warn" || ov === "fail") {
      filtered.push({ ...f, severity: ov });
    } else {
      filtered.push(f);
    }
  }

  const failCount = filtered.filter((f) => f.severity === "fail").length;
  const warnCount = filtered.filter((f) => f.severity === "warn").length;

  return {
    ...base,
    findings: filtered,
    conformant: filtered.length === 0 && base.notChecked.length === 0,
    profileId: profile.id,
    profileName: profile.name,
    pageCount,
    failCount,
    warnCount,
    suppressedCount,
  };
}

export function serializePreflightProfile(profile: PreflightProfile): string {
  const { builtIn: _builtIn, ...clean } = profile;
  return JSON.stringify(clean, null, 2);
}

export function parsePreflightProfileJson(raw: string): PreflightProfile | null {
  try {
    const obj = JSON.parse(raw) as Partial<PreflightProfile>;
    if (!obj || typeof obj !== "object") return null;
    if (typeof obj.name !== "string" || !obj.name.trim()) return null;
    const std = obj.baseStandard;
    if (std !== "pdfa1b" && std !== "pdfx1a" && std !== "pdfx4" && std !== "pdfe1" && std !== "pdfua1") return null;
    const ruleOverrides: Record<string, PreflightRuleOverride> = {};
    if (obj.ruleOverrides && typeof obj.ruleOverrides === "object") {
      for (const [k, v] of Object.entries(obj.ruleOverrides)) {
        if (v === "default" || v === "warn" || v === "fail" || v === "off") {
          ruleOverrides[k] = v;
        }
      }
    }
    const customRules: CustomPreflightRule[] = [];
    if (Array.isArray(obj.customRules)) {
      for (const r of obj.customRules) {
        if (!r || typeof r !== "object") continue;
        const cr = r as Partial<CustomPreflightRule>;
        if (
          cr.kind === "min-bleed-pt" ||
          cr.kind === "max-page-count" ||
          cr.kind === "require-page-labels" ||
          cr.kind === "forbid-spot-colors" ||
          cr.kind === "forbid-annotations"
        ) {
          customRules.push({
            id: typeof cr.id === "string" && cr.id.trim() ? cr.id : `cr-${Date.now().toString(36)}`,
            kind: cr.kind,
            ...(typeof cr.threshold === "number" && Number.isFinite(cr.threshold) ? { threshold: cr.threshold } : {}),
            severity: cr.severity === "fail" ? "fail" : "warn",
          });
        }
      }
    }
    return {
      id: typeof obj.id === "string" && obj.id.trim() ? obj.id.trim() : `custom-${Date.now().toString(36)}`,
      name: obj.name.trim().slice(0, 80),
      ...(typeof obj.description === "string" && obj.description.trim() ? { description: obj.description.trim() } : {}),
      baseStandard: std,
      ruleOverrides,
      ...(customRules.length > 0 ? { customRules } : {}),
      ...(obj.requireTrimBox ? { requireTrimBox: true } : {}),
      ...(obj.requireBleedBox ? { requireBleedBox: true } : {}),
      ...(obj.warnOverprint ? { warnOverprint: true } : {}),
      ...(typeof obj.maxTacPct === "number" && Number.isFinite(obj.maxTacPct) ? { maxTacPct: obj.maxTacPct } : {}),
    };
  } catch {
    return null;
  }
}

function csvCell(v: string | number): string {
  const s = String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Export a Preflight profile report as RFC-4180 CSV. */
export function exportPreflightReportCsv(
  report: PreflightProfileReport,
  documentName: string,
): string {
  const header = ["Document", "Profile", "Standard", "Rule", "Severity", "Message", "Detail"];
  const rows: string[][] = [header];
  for (const f of report.findings) {
    rows.push([
      documentName,
      report.profileName,
      report.standard,
      f.rule,
      f.severity,
      f.label,
      f.detail ?? "",
    ]);
  }
  for (const nc of report.notChecked) {
    rows.push([
      documentName,
      report.profileName,
      report.standard,
      nc.rule,
      "not-checked",
      nc.reason,
      "",
    ]);
  }
  return rows.map((r) => r.map(csvCell).join(",")).join("\n") + "\n";
}
