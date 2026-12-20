import type { Markup } from "../scene/markup";
import { spaceForMarkup, type Space } from "../spaces/spaces";
import type { AssemblyRollupRow } from "./assemblies";

export type BidRollupGroupBy = "assembly" | "space" | "subject" | "csi";

const CSI_DIVISIONS: Record<string, string> = {
  "01": "General Requirements",
  "02": "Existing Conditions",
  "03": "Concrete",
  "04": "Masonry",
  "05": "Metals",
  "06": "Wood, Plastics & Composites",
  "07": "Thermal & Moisture",
  "08": "Openings",
  "09": "Finishes",
  "10": "Specialties",
  "21": "Fire Suppression",
  "22": "Plumbing",
  "23": "HVAC",
  "26": "Electrical",
  "27": "Communications",
  "28": "Electronic Safety",
  "31": "Earthwork",
  "32": "Exterior Improvements",
  "33": "Utilities",
};

function csiDivisionFor(text: string): { key: string; label: string } {
  const m = /\b(\d{2})\s*\d{2}\s*\d{2}\b|\bDiv(?:ision)?\s*(\d{2})\b/i.exec(text);
  const code = m?.[1] ?? m?.[2];
  if (code && CSI_DIVISIONS[code]) {
    return { key: `csi:${code}`, label: `${code} — ${CSI_DIVISIONS[code]}` };
  }
  if (/concrete|slab|footing|rebar/i.test(text)) return { key: "csi:03", label: "03 — Concrete" };
  if (/masonry|cmu|brick/i.test(text)) return { key: "csi:04", label: "04 — Masonry" };
  if (/steel|metal|joist|beam/i.test(text)) return { key: "csi:05", label: "05 — Metals" };
  if (/drywall|paint|tile|floor|finish|ceiling|act/i.test(text)) return { key: "csi:09", label: "09 — Finishes" };
  if (/door|window|glazing|hardware/i.test(text)) return { key: "csi:08", label: "08 — Openings" };
  if (/sprinkler|fire/i.test(text)) return { key: "csi:21", label: "21 — Fire Suppression" };
  if (/plumb|pipe|valve|drain/i.test(text)) return { key: "csi:22", label: "22 — Plumbing" };
  if (/hvac|duct|mech|diffuser/i.test(text)) return { key: "csi:23", label: "23 — HVAC" };
  if (/elec|conduit|wire|light|outlet|panel|gfci/i.test(text)) return { key: "csi:26", label: "26 — Electrical" };
  return { key: "csi:00", label: "00 — Unclassified" };
}

export interface BidRollupOptions {
  groupBy: BidRollupGroupBy;
  overheadPct: number;
  profitPct: number;
  taxPct: number;
  /** Optional 2D Spaces for geometric markup-to-room grouping and linked 3D BIM room dimensions. */
  spaces?: readonly Space[];
}

export interface BidRollupLine {
  key: string;
  label: string;
  quantity: number;
  unit: string;
  directCost: number;
  markupIds: string[];
  bimAreaSqM?: number;
  bimVolumeCuM?: number;
  bimRoomName?: string;
  bimRoomId?: string;
}

export interface BidRollupSummary {
  groupBy: BidRollupGroupBy;
  lines: BidRollupLine[];
  directSubtotal: number;
  overheadPct: number;
  overheadAmount: number;
  profitPct: number;
  profitAmount: number;
  taxPct: number;
  taxAmount: number;
  grandTotal: number;
}

function clampPct(n: number): number {
  return Number.isFinite(n) ? Math.max(0, Math.min(200, n)) : 0;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function csvCell(v: string | number): string {
  const s = String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/**
 * Group parametric assembly BOM rows by Assembly, Space, or Subject and apply
 * Overhead %, Profit %, and Tax % markups to produce a live Bid / Cost Rollup.
 */
export function computeBidRollup(
  bomRows: readonly AssemblyRollupRow[],
  markups: readonly Markup[],
  opts: BidRollupOptions,
): BidRollupSummary {
  const byId = new Map<string, Markup>();
  for (const m of markups) byId.set(m.id, m);

  const spaces = opts.spaces ?? [];
  const spaceByLowerName = new Map<string, Space>();
  for (const sp of spaces) spaceByLowerName.set(sp.name.trim().toLowerCase(), sp);

  const buckets = new Map<
    string,
    { label: string; quantity: number; unit: string; directCost: number; ids: Set<string>; space?: Space }
  >();

  const addToBucket = (
    key: string,
    label: string,
    qty: number,
    unit: string,
    cost: number,
    markupIds: readonly string[],
    space?: Space,
  ) => {
    let b = buckets.get(key);
    if (!b) {
      b = { label, quantity: 0, unit, directCost: 0, ids: new Set(), ...(space ? { space } : {}) };
      buckets.set(key, b);
    } else if (!b.space && space) {
      b.space = space;
    }
    b.quantity = round2(b.quantity + qty);
    b.directCost = round2(b.directCost + cost);
    for (const id of markupIds) b.ids.add(id);
  };

  for (const r of bomRows) {
    if (opts.groupBy === "assembly") {
      addToBucket(
        `${r.assemblyId}:${r.componentId}`,
        `${r.assemblyName} · ${r.componentName}`,
        r.quantity,
        r.unit,
        r.totalCost,
        r.markupIds,
      );
    } else if (opts.groupBy === "space") {
      const ids = r.markupIds.length ? r.markupIds : [];
      const share = ids.length > 0 ? 1 / ids.length : 1;
      if (ids.length === 0) {
        addToBucket("unassigned", "(Unassigned Space)", r.quantity, r.unit, r.totalCost, []);
      } else {
        for (const id of ids) {
          const m = byId.get(id);
          const geoSpace = m && spaces.length > 0 ? spaceForMarkup(spaces, m) : null;
          const customSpace = ((m?.custom?.space as string | undefined) ?? "").trim();
          const matchedSpace = geoSpace ?? (customSpace ? spaceByLowerName.get(customSpace.toLowerCase()) : undefined);
          const spaceName = geoSpace?.name ?? (customSpace || "(Unassigned Space)");
          const exact = r.perMarkup?.[id];
          const q = exact ? exact.quantity : r.quantity * share;
          const c = exact ? exact.totalCost : r.totalCost * share;
          addToBucket(spaceName.toLowerCase(), spaceName, q, r.unit, c, [id], matchedSpace);
        }
      }
    } else if (opts.groupBy === "csi") {
      const ids = r.markupIds.length ? r.markupIds : [];
      const share = ids.length > 0 ? 1 / ids.length : 1;
      if (ids.length === 0) {
        const div = csiDivisionFor(`${r.assemblyName} ${r.componentName}`);
        addToBucket(div.key, div.label, r.quantity, r.unit, r.totalCost, []);
      } else {
        for (const id of ids) {
          const m = byId.get(id);
          const label = m && "label" in m && typeof m.label === "string" ? m.label : "";
          const div = csiDivisionFor(`${m?.subject ?? ""} ${label} ${r.assemblyName} ${r.componentName}`);
          const exact = r.perMarkup?.[id];
          const q = exact ? exact.quantity : r.quantity * share;
          const c = exact ? exact.totalCost : r.totalCost * share;
          addToBucket(div.key, div.label, q, r.unit, c, [id]);
        }
      }
    } else {
      const ids = r.markupIds.length ? r.markupIds : [];
      const share = ids.length > 0 ? 1 / ids.length : 1;
      if (ids.length === 0) {
        addToBucket(r.assemblyName.toLowerCase(), r.assemblyName, r.quantity, r.unit, r.totalCost, []);
      } else {
        for (const id of ids) {
          const m = byId.get(id);
          const subj = (m?.subject ?? "").trim() || r.assemblyName;
          const exact = r.perMarkup?.[id];
          const q = exact ? exact.quantity : r.quantity * share;
          const c = exact ? exact.totalCost : r.totalCost * share;
          addToBucket(subj.toLowerCase(), subj, q, r.unit, c, [id]);
        }
      }
    }
  }

  const lines: BidRollupLine[] = [...buckets.entries()]
    .map(([key, b]) => ({
      key,
      label: b.label,
      quantity: round2(b.quantity),
      unit: b.unit,
      directCost: round2(b.directCost),
      markupIds: [...b.ids],
      ...(b.space?.bimAreaSqM !== undefined ? { bimAreaSqM: b.space.bimAreaSqM } : {}),
      ...(b.space?.bimVolumeCuM !== undefined ? { bimVolumeCuM: b.space.bimVolumeCuM } : {}),
      ...(b.space?.bimRoomName ? { bimRoomName: b.space.bimRoomName } : {}),
      ...(b.space?.bimRoomId ? { bimRoomId: b.space.bimRoomId } : {}),
    }))
    .sort((a, b) => b.directCost - a.directCost || a.label.localeCompare(b.label));

  const directSubtotal = round2(lines.reduce((s, l) => s + l.directCost, 0));
  const overheadPct = clampPct(opts.overheadPct);
  const profitPct = clampPct(opts.profitPct);
  const taxPct = clampPct(opts.taxPct);

  const overheadAmount = round2(directSubtotal * (overheadPct / 100));
  const profitBase = directSubtotal + overheadAmount;
  const profitAmount = round2(profitBase * (profitPct / 100));
  const taxBase = profitBase + profitAmount;
  const taxAmount = round2(taxBase * (taxPct / 100));
  const grandTotal = round2(taxBase + taxAmount);

  return {
    groupBy: opts.groupBy,
    lines,
    directSubtotal,
    overheadPct,
    overheadAmount,
    profitPct,
    profitAmount,
    taxPct,
    taxAmount,
    grandTotal,
  };
}

/** Export a Bid / Cost Rollup summary to RFC 4180 CSV. */
export function exportBidRollupCsv(summary: BidRollupSummary): string {
  const hasBim = summary.lines.some((l) => l.bimAreaSqM !== undefined || l.bimVolumeCuM !== undefined);
  const header = hasBim
    ? ["Group", "Quantity", "Unit", "Direct Cost", "BIM Area (m2)", "BIM Volume (m3)"]
    : ["Group", "Quantity", "Unit", "Direct Cost"];
  const rows = summary.lines.map((l) => {
    const base = [
      csvCell(l.label),
      csvCell(l.quantity),
      csvCell(l.unit),
      csvCell(l.directCost.toFixed(2)),
    ];
    if (hasBim) {
      base.push(l.bimAreaSqM !== undefined ? l.bimAreaSqM.toFixed(2) : "");
      base.push(l.bimVolumeCuM !== undefined ? l.bimVolumeCuM.toFixed(2) : "");
    }
    return base.join(",");
  });
  const tail = hasBim ? ",," : "";
  rows.push(`"Direct Subtotal","","",${summary.directSubtotal.toFixed(2)}${tail}`);
  rows.push(`"Overhead (${summary.overheadPct}%)","","",${summary.overheadAmount.toFixed(2)}${tail}`);
  rows.push(`"Profit (${summary.profitPct}%)","","",${summary.profitAmount.toFixed(2)}${tail}`);
  rows.push(`"Tax (${summary.taxPct}%)","","",${summary.taxAmount.toFixed(2)}${tail}`);
  rows.push(`"Grand Total","","",${summary.grandTotal.toFixed(2)}${tail}`);
  return [header.join(","), ...rows].join("\n") + "\n";
}
