import type { AreaMarkup, LengthMarkup, Markup, Point, PolylengthMarkup } from "../scene/markup";
import { pointInPolygon } from "../spaces/spaces";
import { resolveCalibration, type DocCalibration } from "./calibration";
import { setDepth } from "./riseDrop";
import { effectiveMarkupMultiplier } from "./typicalFloorMatrix";

export interface StructuralTextRun {
  str: string;
  x: number;
  y: number;
  width?: number;
  height?: number;
}

export interface StructuralElementRow {
  markupId: string;
  subject: string;
  kind: "concrete-slab" | "concrete-linear" | "structural-steel";
  callout: string;
  multiplier: number;
  concreteCy: number;
  formworkSfca: number;
  rebarLbs: number;
  rebarTons: number;
  steelLbs: number;
  steelTons: number;
}

export interface StructuralTakeoffResult {
  rows: StructuralElementRow[];
  markupUpdates: { before: Markup; after: Markup }[];
  totalConcreteCy: number;
  totalFormworkSfca: number;
  totalRebarLbs: number;
  totalRebarTons: number;
  totalSteelTons: number;
}

// ASTM A615 standard rebar linear weights (lb/ft)
const REBAR_LB_PER_FT: Record<number, number> = {
  3: 0.376,
  4: 0.668,
  5: 1.043,
  6: 1.502,
  7: 2.044,
  8: 2.67,
  9: 3.4,
  10: 4.303,
  11: 5.313,
};

const SLAB_THK_RX = /\b(\d{1,2}(?:\.\d+)?)\s*(?:"|in)\s*(?:CONC(?:RETE)?\s*)?(?:SLAB|SOG|MAT|FTG|THK|THICK)\b|\bT\/SLAB\s*(\d{1,2}(?:\.\d+)?)"?/i;
const REBAR_GRID_RX = /#([3-9]|10|11)\s*@\s*(\d{1,2})(?:"|in)?\s*(?:O\.?C\.?)?\s*(E\.?W\.?|EACH\s*WAY|T&B|TOP\s*&\s*BOT(?:TOM)?)?/i;
const LONG_REBAR_RX = /\((\d{1,2})\)\s*#([3-9]|10|11)\b/i;
const STEEL_SHAPE_RX = /\b(W|M|S|HP|C|MC)(\d{1,2})\s*[x×]\s*(\d+(?:\.\d+)?)\b/i;
const HSS_RECT_RX = /\bHSS\s*(\d+(?:\.\d+)?)\s*[x×]\s*(\d+(?:\.\d+)?)\s*[x×]\s*(\d+\s*\/\s*\d+|\d+(?:\.\d+)?)\b/i;
const HSS_ROUND_RX = /\bHSS\s*(\d+(?:\.\d+)?)\s*[x×]\s*(\d+\s*\/\s*\d+|\d+(?:\.\d+)?)\b/i;
const ELEVATED_RX = /\b(ELEV|SUSP|DECK|FORM\s*SOFFIT|PT\s*SLAB|TWO-WAY)\b/i;

function parseFracOrDec(raw: string): number {
  const s = raw.trim();
  const slash = s.indexOf("/");
  if (slash > 0) {
    const num = Number(s.slice(0, slash).trim());
    const den = Number(s.slice(slash + 1).trim());
    return den > 0 ? num / den : NaN;
  }
  return Number(s);
}

/** Parse AISC rectangular/square or round HSS tube callout into label + design linear weight (lb/ft). */
function parseHssPlf(text: string): { label: string; plf: number } | null {
  const rect = HSS_RECT_RX.exec(text);
  if (rect) {
    const h = Number(rect[1]);
    const b = Number(rect[2]);
    const tNom = parseFracOrDec(rect[3]!);
    if (Number.isFinite(h) && Number.isFinite(b) && Number.isFinite(tNom) && h > 0 && b > 0 && tNom > 0) {
      const tDes = 0.93 * tNom;
      const areaSqIn = Math.max(0, 2 * tDes * (h + b - 2 * tDes));
      if (areaSqIn > 0) {
        return { label: rect[0].replace(/\s+/g, "").toUpperCase(), plf: 3.4028 * areaSqIn };
      }
    }
  }
  const rnd = HSS_ROUND_RX.exec(text);
  if (rnd) {
    const od = Number(rnd[1]);
    const tNom = parseFracOrDec(rnd[2]!);
    if (Number.isFinite(od) && Number.isFinite(tNom) && od > 0 && tNom > 0 && tNom < od / 2) {
      const tDes = 0.93 * tNom;
      const areaSqIn = Math.max(0, Math.PI * tDes * (od - tDes));
      if (areaSqIn > 0) {
        return { label: rnd[0].replace(/\s+/g, "").toUpperCase(), plf: 3.4028 * areaSqIn };
      }
    }
  }
  return null;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function polyBounds(pts: readonly Point[]) {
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

function polyAreaPt2(pts: readonly Point[]): number {
  let sum = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[(i + 1) % pts.length]!;
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) / 2;
}

function polyLenPt(pts: readonly Point[], closed: boolean): number {
  let total = 0;
  for (let i = 0; i + 1 < pts.length; i++) {
    total += Math.hypot(pts[i + 1]!.x - pts[i]!.x, pts[i + 1]!.y - pts[i]!.y);
  }
  if (closed && pts.length >= 3) {
    total += Math.hypot(pts[0]!.x - pts[pts.length - 1]!.x, pts[0]!.y - pts[pts.length - 1]!.y);
  }
  return total;
}

function nearPoints(pt: Point, pts: readonly Point[], padPt: number, isPoly: boolean): boolean {
  if (isPoly && pts.length >= 3 && pointInPolygon(pt, pts)) return true;
  const b = polyBounds(pts);
  return (
    pt.x >= b.minX - padPt &&
    pt.x <= b.maxX + padPt &&
    pt.y >= b.minY - padPt &&
    pt.y <= b.maxY + padPt
  );
}

function unitToFeet(unit: string | undefined): number {
  const u = (unit ?? "ft").toLowerCase();
  if (u === "in" || u === "inch" || u === "inches") return 1 / 12;
  if (u === "m" || u === "meter" || u === "meters") return 3.28084;
  return 1;
}

/**
 * Analyze structural concrete (`Area` slabs/mats & linear beams/walls) and
 * structural steel (`W`-shape wide-flange beams) by parsing plan callouts for
 * Concrete CY, Formwork Contact Area (SFCA), ASTM `#3`–`#11` Rebar weight, and
 * Steel tonnage (honoring Typical-Floor multipliers).
 */
export function analyzeStructuralConcreteAndSteel(opts: {
  markups: readonly Markup[];
  page?: number;
  selectedIds?: readonly string[];
  textRuns: readonly StructuralTextRun[];
  calibration: DocCalibration | null;
}): StructuralTakeoffResult {
  const selSet = opts.selectedIds && opts.selectedIds.length > 0 ? new Set(opts.selectedIds) : null;
  const candidates = opts.markups.filter(
    (m): m is AreaMarkup | PolylengthMarkup | LengthMarkup =>
      (m.type === "area" || m.type === "polylength" || m.type === "length") &&
      (opts.page === undefined || m.page === opts.page),
  );
  const selected = selSet ? candidates.filter((m) => selSet.has(m.id)) : candidates;
  const targets = selected.length > 0 ? selected : candidates;

  const rows: StructuralElementRow[] = [];
  const markupUpdates: { before: Markup; after: Markup }[] = [];
  let totalConcreteCy = 0;
  let totalFormworkSfca = 0;
  let totalRebarLbs = 0;
  let totalSteelLbs = 0;

  for (const m of targets) {
    const cal = opts.calibration ? resolveCalibration(opts.calibration, m.page) : null;
    const toFt = unitToFeet(cal?.unit);
    const scaleXFt = cal && cal.scaleX > 0 ? cal.scaleX * toFt : 1 / 72;
    const scaleYFt = cal && cal.scaleY > 0 ? cal.scaleY * toFt : 1 / 72;
    const mult = effectiveMarkupMultiplier(m);

    const pts: Point[] =
      m.type === "length"
        ? [{ x: m.x1, y: m.y1 }, { x: m.x2, y: m.y2 }]
        : m.points;

    const nearbyText = opts.textRuns
      .filter((tr) =>
        nearPoints(
          { x: tr.x + (tr.width ?? 0) / 2, y: tr.y + (tr.height ?? 0) / 2 },
          pts,
          28,
          m.type === "area",
        ),
      )
      .map((tr) => tr.str)
      .join(" | ");
    const combinedText = `${m.subject ?? ""} ${m.comments ?? ""} ${nearbyText}`;

    if (m.type === "area") {
      const thkM = SLAB_THK_RX.exec(combinedText);
      const rebarM = REBAR_GRID_RX.exec(combinedText);
      if (!thkM && !rebarM) continue;

      const areaSqFt = polyAreaPt2(m.points) * scaleXFt * scaleYFt * mult;
      const perimFt = polyLenPt(m.points, true) * scaleXFt * mult;
      const thkIn = thkM ? Number(thkM[1] ?? thkM[2]) : (m.depth ? m.depth * 12 : 6);
      const thkFt = Number.isFinite(thkIn) && thkIn > 0 ? thkIn / 12 : 0.5;

      const concreteCy = round2((areaSqFt * thkFt * 1.05) / 27);
      const isElevated = ELEVATED_RX.test(combinedText);
      const formworkSfca = round2(perimFt * thkFt + (isElevated ? areaSqFt : 0));

      let rebarLbs = 0;
      const calloutParts: string[] = [];
      if (thkM) calloutParts.push(`${thkIn}" Slab`);
      if (rebarM) {
        const barSize = Number(rebarM[1]);
        const spacingIn = Number(rebarM[2]);
        const matFlag = (rebarM[3] ?? "").toUpperCase();
        const lbPerFt = REBAR_LB_PER_FT[barSize] ?? 1.043;
        const ways = /T&B|TOP/.test(matFlag) ? 4 : /E\.?W|EACH/.test(matFlag) ? 2 : 1;
        const spacingFt = Math.max(0.25, spacingIn / 12);
        // 10% lap splice allowance
        const barLf = (areaSqFt / spacingFt) * ways * 1.1;
        rebarLbs = round2(barLf * lbPerFt);
        calloutParts.push(rebarM[0].trim());
      }
      const rebarTons = round3(rebarLbs / 2000);

      rows.push({
        markupId: m.id,
        subject: m.subject || "Concrete Slab",
        kind: "concrete-slab",
        callout: calloutParts.join(", "),
        multiplier: mult,
        concreteCy,
        formworkSfca,
        rebarLbs,
        rebarTons,
        steelLbs: 0,
        steelTons: 0,
      });

      totalConcreteCy = round2(totalConcreteCy + concreteCy);
      totalFormworkSfca = round2(totalFormworkSfca + formworkSfca);
      totalRebarLbs = round2(totalRebarLbs + rebarLbs);

      markupUpdates.push({
        before: m,
        after: {
          ...m,
          ...setDepth(round3(thkFt)),
          custom: {
            ...(m.custom ?? {}),
            csiDivision: "03",
            concreteCy: String(concreteCy),
            formworkSfca: String(formworkSfca),
            rebarLbs: String(rebarLbs),
            rebarTons: String(rebarTons),
          },
        },
      });
    } else {
      // Linear element: Structural Steel W-shape / HSS tube OR Concrete Beam/Wall
      const lenFt = polyLenPt(pts, m.type === "polylength" ? Boolean(m.closed) : false) * scaleXFt * mult;
      const steelM = STEEL_SHAPE_RX.exec(combinedText);
      const hssM = !steelM ? parseHssPlf(combinedText) : null;
      const longBarM = LONG_REBAR_RX.exec(combinedText);

      if (steelM || hssM) {
        const plf = steelM ? Number(steelM[3]) : hssM!.plf;
        const steelLabel = steelM ? steelM[0].toUpperCase() : hssM!.label;
        if (!Number.isFinite(plf) || plf <= 0) continue;
        const steelLbs = round2(lenFt * plf);
        const steelTons = round3(steelLbs / 2000);
        rows.push({
          markupId: m.id,
          subject: m.subject || steelLabel,
          kind: "structural-steel",
          callout: steelLabel,
          multiplier: mult,
          concreteCy: 0,
          formworkSfca: 0,
          rebarLbs: 0,
          rebarTons: 0,
          steelLbs,
          steelTons,
        });
        totalSteelLbs = round2(totalSteelLbs + steelLbs);

        markupUpdates.push({
          before: m,
          after: {
            ...m,
            custom: {
              ...(m.custom ?? {}),
              csiDivision: "05",
              steelSection: steelLabel,
              steelLbs: String(steelLbs),
              steelTons: String(steelTons),
            },
          },
        });
      } else if (longBarM) {
        const barCount = Number(longBarM[1]);
        const barSize = Number(longBarM[2]);
        const lbPerFt = REBAR_LB_PER_FT[barSize] ?? 1.043;
        const depthFt = m.depth && m.depth > 0 ? m.depth : 2;
        const widthFt = 1.5;
        const concreteCy = round2((lenFt * widthFt * depthFt * 1.05) / 27);
        const formworkSfca = round2(2 * lenFt * depthFt);
        const rebarLbs = round2(barCount * lenFt * lbPerFt * 1.1);
        const rebarTons = round3(rebarLbs / 2000);

        rows.push({
          markupId: m.id,
          subject: m.subject || "Concrete Beam / Wall",
          kind: "concrete-linear",
          callout: longBarM[0],
          multiplier: mult,
          concreteCy,
          formworkSfca,
          rebarLbs,
          rebarTons,
          steelLbs: 0,
          steelTons: 0,
        });
        totalConcreteCy = round2(totalConcreteCy + concreteCy);
        totalFormworkSfca = round2(totalFormworkSfca + formworkSfca);
        totalRebarLbs = round2(totalRebarLbs + rebarLbs);

        markupUpdates.push({
          before: m,
          after: {
            ...m,
            custom: {
              ...(m.custom ?? {}),
              csiDivision: "03",
              concreteCy: String(concreteCy),
              formworkSfca: String(formworkSfca),
              rebarLbs: String(rebarLbs),
              rebarTons: String(rebarTons),
            },
          },
        });
      }
    }
  }

  return {
    rows,
    markupUpdates,
    totalConcreteCy,
    totalFormworkSfca,
    totalRebarLbs,
    totalRebarTons: round3(totalRebarLbs / 2000),
    totalSteelTons: round3(totalSteelLbs / 2000),
  };
}

/** Format structural concrete, formwork, rebar & steel takeoff into compact Markdown. */
export function formatStructuralTakeoffMarkdown(res: StructuralTakeoffResult): string {
  if (res.rows.length === 0) {
    return "No structural slab (`8\" SLAB`), rebar (`#5 @ 12\" EW`), or wide-flange steel (`W18x35`) callouts matched markups on this sheet.";
  }
  const lines = [
    `**Structural Concrete, Rebar & Steel** (${res.rows.length} element${res.rows.length === 1 ? "" : "s"})`,
    "",
    "| Element | Callout | Conc CY | SFCA | Rebar (T) | Steel (T) |",
    "|---|---|---:|---:|---:|---:|",
  ];
  for (const r of res.rows.slice(0, 12)) {
    lines.push(
      `| ${r.subject} | ${r.callout} | ${r.concreteCy.toFixed(1)} | ${r.formworkSfca.toFixed(0)} | ${r.rebarTons.toFixed(2)} | ${r.steelTons.toFixed(2)} |`,
    );
  }
  lines.push(
    `| **TOTAL** | — | **${res.totalConcreteCy.toFixed(1)}** | **${res.totalFormworkSfca.toFixed(0)}** | **${res.totalRebarTons.toFixed(2)}** | **${res.totalSteelTons.toFixed(2)}** |`,
  );
  return lines.join("\n");
}
