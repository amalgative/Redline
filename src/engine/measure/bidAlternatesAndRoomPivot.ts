import type { Markup, Point } from "../scene/markup";
import { pointInPolygon, type Space } from "../spaces/spaces";
import { rollupAssemblies, type TakeoffAssembly } from "./assemblies";
import { computeBidRollup } from "./bidRollup";
import { resolveCalibration, type DocCalibration } from "./calibration";

export interface BidAlternateRow {
  name: string;
  kind: "add" | "deduct";
  markupCount: number;
  directCost: number;
  grandTotal: number;
}

export interface RoomCostPivotRow {
  spaceId: string;
  spaceName: string;
  page: number;
  areaSqFt: number;
  markupCount: number;
  directCost: number;
  costPerSqFt: number;
}

export interface BidAlternatesAndRoomPivot {
  baseBidDirect: number;
  baseBidGrandTotal: number;
  alternates: BidAlternateRow[];
  netAdjustedGrandTotal: number;
  rooms: RoomCostPivotRow[];
  summaryMd: string;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function markupCentroid(m: Markup): Point | null {
  if ("points" in m && Array.isArray(m.points) && m.points.length > 0) {
    let sx = 0;
    let sy = 0;
    for (const p of m.points) {
      sx += p.x;
      sy += p.y;
    }
    return { x: sx / m.points.length, y: sy / m.points.length };
  }
  if (m.type === "length") {
    return { x: (m.x1 + m.x2) / 2, y: (m.y1 + m.y2) / 2 };
  }
  if ("x" in m && "y" in m && typeof m.x === "number" && typeof m.y === "number") {
    const w = "width" in m && typeof m.width === "number" ? m.width : 0;
    const h = "height" in m && typeof m.height === "number" ? m.height : 0;
    return { x: m.x + w / 2, y: m.y + h / 2 };
  }
  return null;
}

function spaceAreaSqFt(sp: Space, cal: DocCalibration | null): number {
  if (sp.points.length < 3) return 0;
  let sum = 0;
  for (let i = 0; i < sp.points.length; i++) {
    const a = sp.points[i]!;
    const b = sp.points[(i + 1) % sp.points.length]!;
    sum += a.x * b.y - b.x * a.y;
  }
  const areaPt2 = Math.abs(sum) / 2;
  const r = cal ? resolveCalibration(cal, sp.page) : null;
  if (r && r.scaleX > 0 && r.scaleY > 0) return round2(areaPt2 * r.scaleX * r.scaleY);
  return round2(areaPt2 / (72 * 72));
}

function inferAlternateKind(name: string): "add" | "deduct" {
  return /\b(deduct|credit|remove|omit|delete)\b|^-/i.test(name.trim()) ? "deduct" : "add";
}

/**
 * Compute Base Bid vs. named Add/Deduct Alternates (from `custom.bidAlternate`)
 * AND a Cost-by-Room/Space pivot using wall-hugging `Space` polygons.
 */
export function computeBidAlternatesAndRoomPivot(opts: {
  markups: readonly Markup[];
  spaces: readonly Space[];
  assemblies: readonly TakeoffAssembly[];
  calibration: DocCalibration | null;
  overheadPct?: number;
  profitPct?: number;
  taxPct?: number;
}): BidAlternatesAndRoomPivot {
  const oh = opts.overheadPct ?? 10;
  const pr = opts.profitPct ?? 5;
  const tx = opts.taxPct ?? 0;

  const baseMarkups: Markup[] = [];
  const altGroups = new Map<string, Markup[]>();

  for (const m of opts.markups) {
    const rawAlt = typeof m.custom?.bidAlternate === "string" ? m.custom.bidAlternate.trim() : "";
    if (!rawAlt || /^base(\s+bid)?$/i.test(rawAlt)) {
      baseMarkups.push(m);
    } else {
      const list = altGroups.get(rawAlt) ?? [];
      list.push(m);
      altGroups.set(rawAlt, list);
    }
  }

  const priceGroup = (list: readonly Markup[]) => {
    const bom = rollupAssemblies(list, opts.assemblies, opts.calibration);
    const bid = computeBidRollup(bom, list, {
      groupBy: "csi",
      overheadPct: oh,
      profitPct: pr,
      taxPct: tx,
      spaces: opts.spaces,
    });
    return { directCost: round2(bid.directSubtotal), grandTotal: round2(bid.grandTotal) };
  };

  const baseRes = priceGroup(baseMarkups);
  const alternates: BidAlternateRow[] = [];
  let altDelta = 0;

  for (const [name, list] of altGroups.entries()) {
    const priced = priceGroup(list);
    const kind = inferAlternateKind(name);
    altDelta += kind === "deduct" ? -priced.grandTotal : priced.grandTotal;
    alternates.push({
      name,
      kind,
      markupCount: list.length,
      directCost: priced.directCost,
      grandTotal: priced.grandTotal,
    });
  }
  alternates.sort((a, b) => a.name.localeCompare(b.name));

  // Room / Space cost pivot
  const markupsBySpace = new Map<string, Markup[]>();
  const unassigned: Markup[] = [];

  for (const m of opts.markups) {
    const c = markupCentroid(m);
    const host = c
      ? opts.spaces.find((sp) => sp.page === m.page && sp.points.length >= 3 && pointInPolygon(c, sp.points))
      : undefined;
    if (host) {
      const list = markupsBySpace.get(host.id) ?? [];
      list.push(m);
      markupsBySpace.set(host.id, list);
    } else {
      unassigned.push(m);
    }
  }

  const rooms: RoomCostPivotRow[] = [];
  for (const sp of opts.spaces) {
    const list = markupsBySpace.get(sp.id) ?? [];
    if (list.length === 0) continue;
    const priced = priceGroup(list);
    const areaSqFt = spaceAreaSqFt(sp, opts.calibration);
    rooms.push({
      spaceId: sp.id,
      spaceName: sp.name,
      page: sp.page,
      areaSqFt,
      markupCount: list.length,
      directCost: priced.directCost,
      costPerSqFt: areaSqFt > 0 ? round2(priced.directCost / areaSqFt) : 0,
    });
  }
  if (unassigned.length > 0) {
    const priced = priceGroup(unassigned);
    if (priced.directCost > 0) {
      rooms.push({
        spaceId: "__site__",
        spaceName: "Exterior / Unassigned",
        page: 0,
        areaSqFt: 0,
        markupCount: unassigned.length,
        directCost: priced.directCost,
        costPerSqFt: 0,
      });
    }
  }
  rooms.sort((a, b) => b.directCost - a.directCost || a.spaceName.localeCompare(b.spaceName));

  const netAdjustedGrandTotal = round2(baseRes.grandTotal + altDelta);
  const summaryMd = formatAlternatesAndRoomPivotMarkdown({
    baseBidDirect: baseRes.directCost,
    baseBidGrandTotal: baseRes.grandTotal,
    alternates,
    netAdjustedGrandTotal,
    rooms,
  });

  return {
    baseBidDirect: baseRes.directCost,
    baseBidGrandTotal: baseRes.grandTotal,
    alternates,
    netAdjustedGrandTotal,
    rooms,
    summaryMd,
  };
}

function fmtUsd(n: number): string {
  return `$${n.toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
}

function formatAlternatesAndRoomPivotMarkdown(data: Omit<BidAlternatesAndRoomPivot, "summaryMd">): string {
  const lines: string[] = [
    `**Base Bid & Alternates** (Base: **${fmtUsd(data.baseBidGrandTotal)}** · Adjusted: **${fmtUsd(data.netAdjustedGrandTotal)}**)`,
  ];
  if (data.alternates.length > 0) {
    lines.push("", "| Alternate | Type | Markups | Grand Total |", "|---|---|---:|---:|");
    for (const a of data.alternates) {
      const sign = a.kind === "deduct" ? "-" : "+";
      lines.push(`| ${a.name} | ${a.kind.toUpperCase()} | ${a.markupCount} | ${sign}${fmtUsd(a.grandTotal)} |`);
    }
  } else {
    lines.push("No `bidAlternate` tags found yet — tag markups via **Bulk-Tag** to compare Add/Deduct Alternates.");
  }

  if (data.rooms.length > 0) {
    lines.push("", "**Cost by Room / Space**", "", "| Room / Space | Area SF | Direct Cost | $/SF |", "|---|---:|---:|---:|");
    for (const r of data.rooms.slice(0, 12)) {
      lines.push(
        `| ${r.spaceName} | ${r.areaSqFt > 0 ? r.areaSqFt.toFixed(0) : "—"} | ${fmtUsd(r.directCost)} | ${r.costPerSqFt > 0 ? `$${r.costPerSqFt.toFixed(2)}` : "—"} |`,
      );
    }
  }
  return lines.join("\n");
}
