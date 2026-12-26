/**
 * Pure-TS parser & validator for Amalgative Draft `amalgative-submittal-package` v1
 * ZIP archives (`Amalgative Draft/src/bim/io/submittalPackage.ts`).
 *
 * Uses Redline's pure-TS `readZip` and `.amspec` parser so submittal/permit bundles
 * exported from Draft's BIM Studio can be inspected and cross-checked in Redline
 * without native dependencies.
 */

import { readZip } from "../export/zipArchive";
import { formatSpecDocumentAsText, parseSpecDocument, type SpecDocument } from "./amspec";

export const SUBMITTAL_PACKAGE_FORMAT = "amalgative-submittal-package" as const;
export const CD_SET_PACKAGE_FORMAT = "amalgative-cd-set" as const;
export const SUBMITTAL_PACKAGE_VERSION = 1 as const;

export type DraftZipPackageFormat = typeof SUBMITTAL_PACKAGE_FORMAT | typeof CD_SET_PACKAGE_FORMAT;

export interface SubmittalPackageCounts {
  readonly levels: number;
  readonly elements: number;
  readonly views: number;
  readonly sheets: number;
  readonly specItems: number;
  readonly takeoffGrandTotal: number;
}

export interface SubmittalPackageManifest {
  readonly format: DraftZipPackageFormat;
  readonly version: typeof SUBMITTAL_PACKAGE_VERSION;
  readonly generator?: string;
  readonly projectName: string;
  readonly projectNumber: string;
  readonly generatedAt: string;
  readonly counts: SubmittalPackageCounts;
  readonly files?: readonly string[];
}

export interface SubmittalSheetRow {
  readonly number: string;
  readonly name: string;
  readonly viewports: number;
}

export interface SubmittalElementSummaryRow {
  readonly category: string;
  readonly count: number;
}

export interface SubmittalBundledPdf {
  readonly name: string;
  readonly bytes: Uint8Array;
}

export interface ParsedSubmittalPackage {
  readonly packageKind: "submittal-package" | "cd-set";
  readonly manifest: SubmittalPackageManifest;
  readonly sheets: readonly SubmittalSheetRow[];
  readonly elementSummary: readonly SubmittalElementSummaryRow[];
  readonly quantityTakeoffCsv: string | null;
  readonly submittalLogCsv: string | null;
  readonly finishScheduleCsv: string | null;
  readonly scheduleCsvs: Readonly<Record<string, string>>;
  readonly scheduleCounts: Readonly<Record<string, number>>;
  readonly sheetsPdf: Uint8Array | null;
  readonly specManualPdf: Uint8Array | null;
  readonly specBook: SpecDocument | null;
  readonly bundledPdfs: readonly SubmittalBundledPdf[];
  readonly entryNames: readonly string[];
}

const DEC = new TextDecoder("utf-8", { fatal: false });

function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      if (row.some((c) => c.length > 0)) rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }
  row.push(field);
  if (row.some((c) => c.length > 0)) rows.push(row);
  return rows;
}

function asFiniteNumber(value: unknown, fallback = 0): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
}

/** Validate a decoded `manifest.json` payload from a Draft submittal or Full CD Set package. */
export function parseSubmittalManifest(raw: unknown): SubmittalPackageManifest {
  if (!raw || typeof raw !== "object") {
    throw new Error("Invalid submittal package manifest: expected a JSON object.");
  }
  const obj = raw as Record<string, unknown>;
  if (obj.format !== SUBMITTAL_PACKAGE_FORMAT && obj.format !== CD_SET_PACKAGE_FORMAT) {
    throw new Error(`Unsupported Draft package format: ${String(obj.format ?? "missing")}.`);
  }
  if (obj.version !== SUBMITTAL_PACKAGE_VERSION) {
    throw new Error(`Unsupported submittal package version: ${String(obj.version ?? "missing")}.`);
  }
  const rawCounts = obj.counts && typeof obj.counts === "object" ? (obj.counts as Record<string, unknown>) : {};
  const files = Array.isArray(obj.files)
    ? obj.files.filter((f): f is string => typeof f === "string" && f.length > 0)
    : undefined;
  return {
    format: obj.format,
    version: SUBMITTAL_PACKAGE_VERSION,
    ...(typeof obj.generator === "string" && obj.generator.trim() ? { generator: obj.generator.trim() } : {}),
    projectName: typeof obj.projectName === "string" ? obj.projectName : "",
    projectNumber: typeof obj.projectNumber === "string" ? obj.projectNumber : "",
    generatedAt: typeof obj.generatedAt === "string" ? obj.generatedAt : "",
    counts: {
      levels: asFiniteNumber(rawCounts.levels),
      elements: asFiniteNumber(rawCounts.elements),
      views: asFiniteNumber(rawCounts.views),
      sheets: asFiniteNumber(rawCounts.sheets),
      specItems: asFiniteNumber(rawCounts.specItems),
      takeoffGrandTotal: asFiniteNumber(rawCounts.takeoffGrandTotal),
    },
    ...(files ? { files } : {}),
  };
}

/** Parse and validate an `amalgative-submittal-package` ZIP archive exported by Amalgative Draft. */
export async function parseSubmittalPackageZip(bytes: Uint8Array): Promise<ParsedSubmittalPackage> {
  const entries = await readZip(bytes);
  const manifestBytes = entries.get("manifest.json");
  if (!manifestBytes) {
    throw new Error("Submittal package is missing manifest.json.");
  }
  let manifestJson: unknown;
  try {
    manifestJson = JSON.parse(DEC.decode(manifestBytes));
  } catch (e) {
    throw new Error(`Could not parse manifest.json: ${e instanceof Error ? e.message : String(e)}`);
  }
  const manifest = parseSubmittalManifest(manifestJson);

  const sheetsBytes = entries.get("sheets-index.csv");
  const sheets: SubmittalSheetRow[] = [];
  if (sheetsBytes) {
    const rows = parseCsvRows(DEC.decode(sheetsBytes));
    for (let i = 1; i < rows.length; i++) {
      const r = rows[i]!;
      sheets.push({
        number: r[0] ?? "",
        name: r[1] ?? "",
        viewports: asFiniteNumber(r[2]),
      });
    }
  }

  const summaryBytes = entries.get("elements-summary.csv");
  const elementSummary: SubmittalElementSummaryRow[] = [];
  if (summaryBytes) {
    const rows = parseCsvRows(DEC.decode(summaryBytes));
    for (let i = 1; i < rows.length; i++) {
      const r = rows[i]!;
      elementSummary.push({
        category: r[0] ?? "",
        count: asFiniteNumber(r[1]),
      });
    }
  }

  const takeoffBytes = entries.get("quantity-takeoff.csv");
  const submittalLogBytes = entries.get("submittal-log.csv");
  const finishScheduleBytes = entries.get("finish-schedule.csv");
  const specBytes = entries.get("spec-book.amspec.json");
  let specBook: SpecDocument | null = null;
  if (specBytes) {
    try {
      specBook = parseSpecDocument(JSON.parse(DEC.decode(specBytes)));
    } catch {
      specBook = null;
    }
  }
  const scheduleCsvs: Record<string, string> = {};
  const scheduleCounts: Record<string, number> = {};
  for (const [name, data] of entries.entries()) {
    const m = /^schedules\/([^/]+)\.csv$/i.exec(name);
    if (!m) continue;
    const key = m[1]!.toLowerCase();
    const csv = DEC.decode(data);
    scheduleCsvs[key] = csv;
    scheduleCounts[key] = Math.max(0, parseCsvRows(csv).length - 1);
  }

  const sheetsPdfBytes = entries.get("sheets-set.pdf");
  const specManualPdfBytes = entries.get("project-manual.pdf");

  const bundledPdfs: SubmittalBundledPdf[] = [...entries.entries()]
    .filter(([name, bytes]) => name.toLowerCase().endsWith(".pdf") && bytes.byteLength > 0)
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([name, bytes]) => ({ name, bytes }));

  return {
    packageKind: manifest.format === CD_SET_PACKAGE_FORMAT ? "cd-set" : "submittal-package",
    manifest,
    sheets,
    elementSummary,
    quantityTakeoffCsv: takeoffBytes ? DEC.decode(takeoffBytes) : null,
    submittalLogCsv: submittalLogBytes ? DEC.decode(submittalLogBytes) : null,
    finishScheduleCsv: finishScheduleBytes ? DEC.decode(finishScheduleBytes) : null,
    scheduleCsvs,
    scheduleCounts,
    sheetsPdf: sheetsPdfBytes && sheetsPdfBytes.byteLength > 0 ? sheetsPdfBytes : null,
    specManualPdf: specManualPdfBytes && specManualPdfBytes.byteLength > 0 ? specManualPdfBytes : null,
    specBook,
    bundledPdfs,
    entryNames: [...entries.keys()].sort(),
  };
}

/** Build a concise transmittal comment note summarizing a Draft submittal or Full CD Set package. */
export function formatSubmittalTransmittalNote(pkg: ParsedSubmittalPackage): string {
  const parts: string[] = [];
  const defaultTitle = pkg.packageKind === "cd-set" ? "Draft CD Set" : "Draft Submittal";
  const label = pkg.manifest.projectName
    ? `${pkg.manifest.projectName}${pkg.manifest.projectNumber ? ` (${pkg.manifest.projectNumber})` : ""}`
    : pkg.manifest.projectNumber || defaultTitle;
  parts.push(`Imported from ${pkg.packageKind === "cd-set" ? "Draft CD Set" : "Draft package"}: ${label}.`);
  if (pkg.sheets.length > 0) {
    const preview = pkg.sheets
      .slice(0, 6)
      .map((s) => s.number || s.name)
      .filter(Boolean)
      .join(", ");
    parts.push(
      `Sheets (${pkg.sheets.length})${preview ? `: ${preview}${pkg.sheets.length > 6 ? ", …" : ""}` : ""}.`,
    );
  }
  const schedKeys = Object.keys(pkg.scheduleCounts);
  if (schedKeys.length > 0) {
    parts.push(`Schedules: ${schedKeys.map((k) => `${k} (${pkg.scheduleCounts[k]})`).join(", ")}.`);
  }
  if (pkg.submittalLogCsv) {
    const logRows = Math.max(0, parseCsvRows(pkg.submittalLogCsv).length - 1);
    if (logRows > 0) parts.push(`Submittal log entries: ${logRows}.`);
  } else if (pkg.specBook) {
    parts.push(`Spec items: ${pkg.specBook.items.length}.`);
  }
  if (pkg.bundledPdfs.length > 0) {
    parts.push(`Bundled PDFs: ${pkg.bundledPdfs.length}.`);
  }
  return parts.join(" ");
}

/** Format a Draft submittal package for Spec Cross-Check review in AI Assistant. */
export function formatSubmittalPackageForReview(pkg: ParsedSubmittalPackage): {
  text: string;
  pages: number;
} {
  const pkgTitle = pkg.packageKind === "cd-set" ? "Draft CD Set" : "Draft Submittal Package";
  const headerLines = [
    `${pkgTitle}: ${pkg.manifest.projectName || "Untitled"}`,
    `Project Number: ${pkg.manifest.projectNumber || "—"}`,
    `Counts: ${pkg.sheets.length} sheet(s), ${pkg.manifest.counts.elements} element(s), ${pkg.manifest.counts.specItems} spec item(s)`,
  ];
  const schedKeys = Object.keys(pkg.scheduleCounts).sort();
  if (schedKeys.length > 0) {
    headerLines.push(`Schedules: ${schedKeys.map((k) => `${k} (${pkg.scheduleCounts[k]})`).join(", ")}`);
  }
  if (pkg.specBook) {
    return {
      text: `${headerLines.join("\n")}\n\n${formatSpecDocumentAsText(pkg.specBook)}`.slice(0, 24000),
      pages: Math.max(1, pkg.specBook.items.length),
    };
  }
  const sections = [headerLines.join("\n")];
  if (pkg.sheets.length > 0) {
    sections.push(
      "Sheets Index:\n" + pkg.sheets.map((s) => `- ${s.number}: ${s.name} (${s.viewports} viewports)`).join("\n"),
    );
  }
  if (pkg.submittalLogCsv) {
    sections.push("Submittal Log:\n" + pkg.submittalLogCsv.trim());
  }
  if (pkg.finishScheduleCsv) {
    sections.push("Finish Schedule:\n" + pkg.finishScheduleCsv.trim());
  }
  return {
    text: sections.join("\n\n").slice(0, 24000),
    pages: Math.max(1, pkg.sheets.length),
  };
}
