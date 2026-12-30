import type { AreaMarkup, Markup, Point } from "../scene/markup";
import { pointInPolygon } from "../spaces/spaces";
import { resolveCalibration, type DocCalibration } from "./calibration";
import { formatSlope, slopeMultiplier, type SlopeSpec } from "./slope";

export interface EarthworkTextRun {
  str: string;
  x: number;
  y: number;
  width?: number;
  height?: number;
}

export interface EarthworkZoneResult {
  markupId: string;
  subject: string;
  areaSqFt: number;
  existingSpots: number;
  proposedSpots: number;
  cutCy: number;
  fillCy: number;
  netCy: number;
  haulOffCy: number;
  importCy: number;
}

export interface RoofSlopeResult {
  markupId: string;
  subject: string;
  slope: SlopeSpec;
  slopeLabel: string;
  multiplier: number;
  planAreaSqFt: number;
  slopedAreaSqFt: number;
  ridgeWasteLf: number;
}

export interface EarthworkAndSlopeAnalysis {
  earthworkZones: EarthworkZoneResult[];
  slopedRoofs: RoofSlopeResult[];
  markupUpdates: { before: AreaMarkup; after: AreaMarkup }[];
  totalCutCy: number;
  totalFillCy: number;
  totalNetCy: number;
}

const PITCH_OR_IN_PER_FT_RX =
  /(?:^|[\s,(])(?:(\d+)\s+(\d+)\s*\/\s*(\d+)|(\d+)\s*\/\s*(\d+)|(\d+(?:\.\d+)?))\s*(?:in|")?\s*(?:[:/]|per)\s*(?:1'-?0"|12(?:\s*(?:in|"))?|ft\b|foot\b)(?=$|[\s),;])/i;
const GRADE_PCT_RX = /\b(\d+(?:\.\d+)?)\s*%\s*(?:slope|grade|fall|pitch)\b|\b(?:slope|grade)\s*[:=]?\s*(\d+(?:\.\d+)?)\s*%/i;
const DEG_SLOPE_RX = /\b(\d+(?:\.\d+)?)\s*(?:deg|°)\s*(?:slope|pitch)\b/i;

const EX_ELEV_RX = /\b(?:EX(?:IST(?:ING)?)?|EG|ORIG)\s*(?:EL(?:EV)?\.?\s*)?[=:+]?\s*(-?\d+(?:\.\d+)?)\b/i;
const PAREN_EX_ELEV_RX = /^\s*\(\s*(-?\d+\.\d+|\d{2,4})\s*\)\s*$/;
const FG_ELEV_RX =
  /\b(?:FG|FF|FFE|PROP(?:OSED)?|TW|BW|PAD|INV|IE|RIM|TC|BC|FS|HP|LP)\s*(?:EL(?:EV)?\.?\s*)?[=:+]?\s*(-?\d+(?:\.\d+)?)\b|^\s*(?:S|R)\s*:\s*(-?\d+(?:\.\d+)?)\b/i;

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function parseRoofSlopeCallout(text: string): SlopeSpec | null {
  const pm = PITCH_OR_IN_PER_FT_RX.exec(text);
  if (pm) {
    let val = NaN;
    if (pm[1] && pm[2] && pm[3]) {
      const den = Number(pm[3]);
      if (den > 0) val = Number(pm[1]) + Number(pm[2]) / den;
    } else if (pm[4] && pm[5]) {
      const den = Number(pm[5]);
      if (den > 0) val = Number(pm[4]) / den;
    } else if (pm[6]) {
      val = Number(pm[6]);
    }
    if (Number.isFinite(val) && val > 0 && val <= 48) {
      return { unit: "pitch", value: Math.round(val * 10000) / 10000 };
    }
  }
  const gm = GRADE_PCT_RX.exec(text);
  if (gm) {
    const val = Number(gm[1] ?? gm[2]);
    if (Number.isFinite(val) && val > 0 && val <= 200) {
      return { unit: "grade", value: val };
    }
  }
  const dm = DEG_SLOPE_RX.exec(text);
  if (dm) {
    const val = Number(dm[1]);
    if (Number.isFinite(val) && val > 0 && val < 89) {
      return { unit: "degree", value: val };
    }
  }
  return null;
}

function polygonBounds(pts: readonly Point[]) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY };
}

function polygonAreaPt2(pts: readonly Point[]): number {
  let sum = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[(i + 1) % pts.length]!;
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) / 2;
}

function polygonPerimeterPt(pts: readonly Point[]): number {
  let p = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[(i + 1) % pts.length]!;
    p += Math.hypot(b.x - a.x, b.y - a.y);
  }
  return p;
}

function nearPolygon(pt: Point, poly: readonly Point[], padPt: number): boolean {
  if (pointInPolygon(pt, poly)) return true;
  const b = polygonBounds(poly);
  return (
    pt.x >= b.minX - padPt &&
    pt.x <= b.maxX + padPt &&
    pt.y >= b.minY - padPt &&
    pt.y <= b.maxY + padPt
  );
}

function idwInterpolate(pt: Point, samples: readonly { pt: Point; elev: number }[]): number {
  let num = 0;
  let den = 0;
  for (const s of samples) {
    const d2 = (pt.x - s.pt.x) ** 2 + (pt.y - s.pt.y) ** 2;
    if (d2 < 1e-6) return s.elev;
    const w = 1 / d2;
    num += w * s.elev;
    den += w;
  }
  return den > 0 ? num / den : 0;
}

function unitToFeetFactor(unit: string | undefined): number {
  const u = (unit ?? "ft").toLowerCase();
  if (u === "in" || u === "inch" || u === "inches") return 1 / 12;
  if (u === "m" || u === "meter" || u === "meters") return 3.28084;
  if (u === "cm") return 0.0328084;
  if (u === "mm") return 0.00328084;
  if (u === "yd" || u === "yard" || u === "yards") return 3;
  return 1;
}

/**
 * Analyze sitework grading & roofing `AreaMarkup`s on a sheet:
 * - Parses existing (`EX`/`EG`) vs. proposed (`FG`/`FF`/`TW`) spot-elevation callouts
 *   and integrates Cut/Fill volumes (CY) with swell & shrink haul factors across a 12×12 sub-grid.
 * - Parses roof pitch/grade/degree callouts (`4:12`, `6:12`, `2% slope`) and applies
 *   `AreaMarkup.slope` so Redline's native measurement & assembly engine scales pitched roof area.
 */
export function analyzeEarthworkAndRoofSlope(opts: {
  markups: readonly Markup[];
  page?: number;
  selectedIds?: readonly string[];
  textRuns: readonly EarthworkTextRun[];
  calibration: DocCalibration | null;
  swellFactor?: number;
  shrinkFactor?: number;
}): EarthworkAndSlopeAnalysis {
  const swell = typeof opts.swellFactor === "number" && opts.swellFactor > 0 ? opts.swellFactor : 1.2;
  const shrink = typeof opts.shrinkFactor === "number" && opts.shrinkFactor > 0 ? opts.shrinkFactor : 0.9;

  const selSet = opts.selectedIds && opts.selectedIds.length > 0 ? new Set(opts.selectedIds) : null;
  const allAreas = opts.markups.filter(
    (m): m is AreaMarkup =>
      m.type === "area" &&
      m.points.length >= 3 &&
      (opts.page === undefined || m.page === opts.page),
  );
  const selectedAreas = selSet ? allAreas.filter((m) => selSet.has(m.id)) : allAreas;
  const targets = selectedAreas.length > 0 ? selectedAreas : allAreas;

  const earthworkZones: EarthworkZoneResult[] = [];
  const slopedRoofs: RoofSlopeResult[] = [];
  const markupUpdates: { before: AreaMarkup; after: AreaMarkup }[] = [];
  let totalCutCy = 0;
  let totalFillCy = 0;

  for (const area of targets) {
    const cal = opts.calibration ? resolveCalibration(opts.calibration, area.page) : null;
    const toFt = unitToFeetFactor(cal?.unit);
    const scaleXFt = cal && cal.scaleX > 0 ? cal.scaleX * toFt : 1 / 72;
    const scaleYFt = cal && cal.scaleY > 0 ? cal.scaleY * toFt : 1 / 72;

    const areaPt2 = polygonAreaPt2(area.points);
    const planAreaSqFt = round2(areaPt2 * scaleXFt * scaleYFt);
    const perimFt = polygonPerimeterPt(area.points) * scaleXFt;

    const exSpots: { pt: Point; elev: number }[] = [];
    const fgSpots: { pt: Point; elev: number }[] = [];
    let detectedSlope: SlopeSpec | null = null;

    for (const tr of opts.textRuns) {
      const pt = { x: tr.x + (tr.width ?? 0) / 2, y: tr.y + (tr.height ?? 0) / 2 };
      if (!nearPolygon(pt, area.points, 24)) continue;

      if (!detectedSlope) {
        const s = parseRoofSlopeCallout(tr.str);
        if (s) detectedSlope = s;
      }

      const exMatch = EX_ELEV_RX.exec(tr.str) ?? PAREN_EX_ELEV_RX.exec(tr.str);
      if (exMatch) {
        const v = Number(exMatch[1]);
        if (Number.isFinite(v)) exSpots.push({ pt, elev: v });
      }
      const fgMatch = FG_ELEV_RX.exec(tr.str);
      if (fgMatch) {
        const v = Number(fgMatch[1] ?? fgMatch[2]);
        if (Number.isFinite(v)) fgSpots.push({ pt, elev: v });
      }
    }

    let nextCustom: Record<string, string> = { ...(area.custom ?? {}) };
    let nextSlope = area.slope;
    let changed = false;

    // 1. Civil Cut / Fill integration over a 12x12 grid inside polygon
    if (exSpots.length > 0 && fgSpots.length > 0 && planAreaSqFt > 0) {
      const b = polygonBounds(area.points);
      const steps = 12;
      const dx = (b.maxX - b.minX) / steps;
      const dy = (b.maxY - b.minY) / steps;
      let insideCells = 0;
      let cutSumFt = 0;
      let fillSumFt = 0;

      for (let gx = 0; gx < steps; gx++) {
        for (let gy = 0; gy < steps; gy++) {
          const cx = b.minX + (gx + 0.5) * dx;
          const cy = b.minY + (gy + 0.5) * dy;
          const cPt = { x: cx, y: cy };
          if (!pointInPolygon(cPt, area.points)) continue;
          insideCells++;
          const ex = idwInterpolate(cPt, exSpots);
          const fg = idwInterpolate(cPt, fgSpots);
          const diff = fg - ex;
          if (diff < 0) cutSumFt += -diff;
          else if (diff > 0) fillSumFt += diff;
        }
      }

      if (insideCells > 0) {
        const cellAreaSqFt = planAreaSqFt / insideCells;
        const cutCy = round2((cutSumFt * cellAreaSqFt) / 27);
        const fillCy = round2((fillSumFt * cellAreaSqFt) / 27);
        const netCy = round2(fillCy - cutCy);
        const haulOffCy = cutCy > fillCy ? round2((cutCy - fillCy) * swell) : 0;
        const importCy = fillCy > cutCy ? round2((fillCy - cutCy) / shrink) : 0;

        earthworkZones.push({
          markupId: area.id,
          subject: area.subject || "Grading Zone",
          areaSqFt: planAreaSqFt,
          existingSpots: exSpots.length,
          proposedSpots: fgSpots.length,
          cutCy,
          fillCy,
          netCy,
          haulOffCy,
          importCy,
        });
        totalCutCy = round2(totalCutCy + cutCy);
        totalFillCy = round2(totalFillCy + fillCy);

        nextCustom = {
          ...nextCustom,
          csiDivision: nextCustom.csiDivision || "31",
          cutCy: String(cutCy),
          fillCy: String(fillCy),
          netEarthworkCy: String(netCy),
          haulOffCy: String(haulOffCy),
          importCy: String(importCy),
        };
        changed = true;
      }
    }

    // 2. Pitched Roof Slope application
    if (detectedSlope) {
      const mult = slopeMultiplier(detectedSlope);
      const slopedAreaSqFt = round2(planAreaSqFt * mult);
      const ridgeWasteLf = round2(perimFt * 0.15 * mult);
      const slopeLabel = formatSlope(detectedSlope);

      slopedRoofs.push({
        markupId: area.id,
        subject: area.subject || "Roof Area",
        slope: detectedSlope,
        slopeLabel,
        multiplier: Math.round(mult * 10000) / 10000,
        planAreaSqFt,
        slopedAreaSqFt,
        ridgeWasteLf,
      });

      nextSlope = detectedSlope;
      nextCustom = {
        ...nextCustom,
        csiDivision: nextCustom.csiDivision || "07",
        slopeLabel,
        slopedAreaFactor: mult.toFixed(4),
        ridgeWasteLf: String(ridgeWasteLf),
      };
      changed = true;
    }

    if (changed) {
      markupUpdates.push({
        before: area,
        after: {
          ...area,
          ...(nextSlope ? { slope: nextSlope } : {}),
          custom: nextCustom,
        },
      });
    }
  }

  return {
    earthworkZones,
    slopedRoofs,
    markupUpdates,
    totalCutCy,
    totalFillCy,
    totalNetCy: round2(totalFillCy - totalCutCy),
  };
}

/** Format Civil Cut/Fill Earthwork & Roof Slope takeoff results as compact Markdown. */
export function formatEarthworkAndSlopeMarkdown(res: EarthworkAndSlopeAnalysis): string {
  const lines: string[] = [];
  if (res.earthworkZones.length > 0) {
    lines.push(
      `**Civil Cut/Fill Earthwork** (${res.earthworkZones.length} zone${res.earthworkZones.length === 1 ? "" : "s"})`,
      "",
      "| Zone | Cut (CY) | Fill (CY) | Net (CY) | Haul/Import (CY) |",
      "|---|---:|---:|---:|---:|",
    );
    for (const z of res.earthworkZones) {
      const haul = z.haulOffCy > 0 ? `Haul ${z.haulOffCy}` : z.importCy > 0 ? `Import ${z.importCy}` : "Balanced";
      lines.push(`| ${z.subject} | ${z.cutCy.toFixed(1)} | ${z.fillCy.toFixed(1)} | ${z.netCy > 0 ? "+" : ""}${z.netCy.toFixed(1)} | ${haul} |`);
    }
  }
  if (res.slopedRoofs.length > 0) {
    if (lines.length > 0) lines.push("");
    lines.push(
      `**Pitched Roof Slopes** (${res.slopedRoofs.length} roof${res.slopedRoofs.length === 1 ? "" : "s"})`,
      "",
      "| Roof Area | Pitch | Factor | Sloped SF |",
      "|---|---|---:|---:|",
    );
    for (const r of res.slopedRoofs) {
      lines.push(`| ${r.subject} | ${r.slopeLabel} | ×${r.multiplier.toFixed(3)} | ${r.slopedAreaSqFt.toFixed(1)} |`);
    }
  }
  if (lines.length === 0) {
    return "No spot elevations (`EX`/`FG`) or roof slope callouts (`4:12`, `2% slope`) found inside Area markups on this sheet.";
  }
  return lines.join("\n");
}
