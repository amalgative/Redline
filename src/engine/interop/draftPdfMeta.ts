import { PDFDocument } from "pdf-lib";
import type { ScaleCalibration } from "../measure/calibration";

export interface DraftPlotPdfSheetMeta {
  page: number;
  name: string;
  paper: string;
  widthIn: number;
  heightIn: number;
  scale: number;
}

export interface DraftPlotPdfMetadata {
  version: "v1";
  units: string;
  sheets: DraftPlotPdfSheetMeta[];
}

/**
 * Parse Draft plot calibration tokens from a PDF's Keywords metadata field
 * (`amalgative:draft-meta=v1`, `amalgative:units=...`, `amalgative:sheets=...`).
 */
export function parseDraftPlotPdfKeywords(keywords: string | undefined): DraftPlotPdfMetadata | null {
  if (!keywords) return null;
  const tokens = keywords.trim().split(/[\s,;]+/);
  let version: string | null = null;
  let units = "inches";
  let sheetsRaw: string | null = null;
  for (const tok of tokens) {
    if (tok.startsWith("amalgative:draft-meta=")) {
      version = tok.slice("amalgative:draft-meta=".length);
    } else if (tok.startsWith("amalgative:units=")) {
      units = decodeURIComponent(tok.slice("amalgative:units=".length));
    } else if (tok.startsWith("amalgative:sheets=")) {
      sheetsRaw = tok.slice("amalgative:sheets=".length);
    }
  }
  if (version !== "v1" || !sheetsRaw) return null;
  try {
    const parsed = JSON.parse(decodeURIComponent(sheetsRaw));
    if (!Array.isArray(parsed)) return null;
    const sheets: DraftPlotPdfSheetMeta[] = parsed.filter(
      (x): x is DraftPlotPdfSheetMeta =>
        !!x &&
        typeof x === "object" &&
        typeof (x as DraftPlotPdfSheetMeta).page === "number" &&
        typeof (x as DraftPlotPdfSheetMeta).name === "string" &&
        typeof (x as DraftPlotPdfSheetMeta).paper === "string" &&
        typeof (x as DraftPlotPdfSheetMeta).widthIn === "number" &&
        typeof (x as DraftPlotPdfSheetMeta).heightIn === "number" &&
        typeof (x as DraftPlotPdfSheetMeta).scale === "number",
    );
    return { version: "v1", units, sheets };
  } catch {
    return null;
  }
}

/** Read Draft calibration metadata embedded inside a PDF byte buffer. */
export async function readDraftPlotPdfMeta(pdfBytes: ArrayBuffer | Uint8Array): Promise<DraftPlotPdfMetadata | null> {
  try {
    const doc = await PDFDocument.load(pdfBytes, {
      updateMetadata: false,
      ignoreEncryption: true,
    });
    return parseDraftPlotPdfKeywords(doc.getKeywords());
  } catch {
    return null;
  }
}

/** Format a human-readable scale label from Draft's paper-to-model scale factor. */
function formatDraftScaleLabel(sheet: DraftPlotPdfSheetMeta, isMetric: boolean): string {
  const ratio = sheet.scale > 0 && sheet.scale <= 1 ? Math.round(1 / sheet.scale) : 1;
  if (!isMetric && ratio >= 12) {
    const inchesPerFoot = 12 / ratio;
    const niceArch = new Map<number, string>([
      [1, `1" = 1'-0"`],
      [0.5, `1/2" = 1'-0"`],
      [0.25, `1/4" = 1'-0"`],
      [0.125, `1/8" = 1'-0"`],
      [0.375, `3/8" = 1'-0"`],
      [0.75, `3/4" = 1'-0"`],
      [0.1875, `3/16" = 1'-0"`],
      [0.09375, `3/32" = 1'-0"`],
    ]);
    for (const [k, label] of niceArch) {
      if (Math.abs(inchesPerFoot - k) < 1e-4) return `Draft ${label} (${sheet.name})`;
    }
  }
  return `Draft 1:${ratio} (${sheet.name})`;
}

/**
 * Convert a Draft sheet calibration descriptor (`sheet.scale` = paper units / model units)
 * into a Redline {@link ScaleCalibration} (`real units per PDF point`).
 */
export function draftSheetToCalibration(sheet: DraftPlotPdfSheetMeta, units: string): ScaleCalibration {
  const s = sheet.scale > 0 ? sheet.scale : 1;
  const u = units.trim().toLowerCase();
  const isMetric = u.startsWith("m") || u.includes("centi") || u.includes("milli");
  const name = formatDraftScaleLabel(sheet, isMetric);

  if (isMetric) {
    // 1 PDF point = 25.4 / 72 mm
    if (s <= 1 / 100) {
      const mPerPt = 25.4 / (72 * 1000 * s);
      return { name, scaleX: mPerPt, scaleY: mPerPt, isAnisotropic: false, unit: "meter" };
    }
    const mmPerPt = 25.4 / (72 * s);
    return { name, scaleX: mmPerPt, scaleY: mmPerPt, isAnisotropic: false, unit: "millimeter" };
  }

  // Imperial (72 PDF points per inch)
  if (s <= 1 / 12) {
    const ftPerPt = 1 / (72 * 12 * s);
    return { name, scaleX: ftPerPt, scaleY: ftPerPt, isAnisotropic: false, unit: "foot" };
  }
  const inPerPt = 1 / (72 * s);
  return { name, scaleX: inPerPt, scaleY: inPerPt, isAnisotropic: false, unit: "inch" };
}
