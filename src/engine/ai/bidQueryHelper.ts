import type { Markup } from "../scene/markup";

export type BidGroupBy = "label" | "subject" | "type" | "page" | "layer";

export interface BidQuerySpec {
  groupBy: BidGroupBy;
  filterText?: string;
  wastePct?: number;
}

export interface BidQueryRow {
  group: string;
  itemCount: number;
  baseQty: number;
  wasteQty: number;
  totalQty: number;
  unit: string;
  markupIds: string[];
  prevQty?: number;
  variance?: number;
}

export interface BidQueryReport {
  spec: BidQuerySpec;
  rows: BidQueryRow[];
  totalItems: number;
  grandTotalQty: number;
}

const TAKEOFF_TYPES = new Set([
  "count",
  "length",
  "polylength",
  "perimeter",
  "area",
  "volume",
]);

/**
 * Tolerantly parse a natural-language bid query into a deterministic
 * aggregation spec (never relies on LLM arithmetic).
 */
export function parseBidQuerySpec(query: string): BidQuerySpec {
  const lower = query.toLowerCase();
  let groupBy: BidGroupBy = "label";
  if (/\bby\s+page\b|\bper\s+sheet\b|\bby\s+sheet\b/.test(lower)) groupBy = "page";
  else if (/\bby\s+layer\b|\bper\s+layer\b/.test(lower)) groupBy = "layer";
  else if (/\bby\s+type\b|\bper\s+type\b/.test(lower)) groupBy = "type";
  else if (/\bby\s+subject\b|\bper\s+subject\b/.test(lower)) groupBy = "subject";

  const wasteMatch = /(\d+(?:\.\d+)?)\s*%\s*(?:waste|overage|factor|allowance)?/i.exec(query);
  const rawWaste = wasteMatch ? Number.parseFloat(wasteMatch[1]!) : 0;
  const wastePct = Number.isFinite(rawWaste) && rawWaste >= 0 && rawWaste <= 200 ? rawWaste : 0;

  return { groupBy, wastePct };
}

function keyFor(m: Markup, groupBy: BidGroupBy): string {
  switch (groupBy) {
    case "page":
      return `Page ${m.page + 1}`;
    case "layer":
      return m.layerId || "(No Layer)";
    case "type":
      return m.type;
    case "subject":
      return m.subject?.trim() || "(No Subject)";
    case "label": {
      const lbl = typeof m.custom?.label === "string" ? m.custom.label.trim() : "";
      return lbl || m.subject?.trim() || m.type;
    }
  }
}

function qtyOf(m: Markup): { qty: number; unit: string } {
  if (m.type === "count") {
    const c = (m as { count?: number }).count;
    return { qty: typeof c === "number" && Number.isFinite(c) ? c : 1, unit: "ea" };
  }
  const customQty = (m as { measuredValue?: number }).measuredValue;
  if (typeof customQty === "number" && Number.isFinite(customQty)) {
    return { qty: customQty, unit: "unit" };
  }
  return { qty: 1, unit: m.type };
}

/**
 * Deterministically aggregate placed takeoff markups with optional waste %
 * and optional previous-revision variance diff.
 */
export function runBidQuery(
  markups: readonly Markup[],
  spec: BidQuerySpec,
  previousMarkups?: readonly Markup[],
): BidQueryReport {
  const wasteFactor = Math.max(0, spec.wastePct ?? 0) / 100;
  const filter = spec.filterText?.trim().toLowerCase() ?? "";

  const aggregate = (list: readonly Markup[]) => {
    const map = new Map<string, { itemCount: number; baseQty: number; unit: string; markupIds: string[] }>();
    for (const m of list) {
      if (!TAKEOFF_TYPES.has(m.type)) continue;
      const g = keyFor(m, spec.groupBy);
      if (filter && !g.toLowerCase().includes(filter) && !(m.subject ?? "").toLowerCase().includes(filter)) {
        continue;
      }
      const { qty, unit } = qtyOf(m);
      const cur = map.get(g);
      if (cur) {
        cur.itemCount += 1;
        cur.baseQty += qty;
        cur.markupIds.push(m.id);
      } else {
        map.set(g, { itemCount: 1, baseQty: qty, unit, markupIds: [m.id] });
      }
    }
    return map;
  };

  const curr = aggregate(markups);
  const prev = previousMarkups ? aggregate(previousMarkups) : null;
  const allGroups = new Set([...curr.keys(), ...(prev ? prev.keys() : [])]);

  const rows: BidQueryRow[] = [];
  let totalItems = 0;
  let grandTotalQty = 0;

  for (const group of [...allGroups].sort((a, b) => a.localeCompare(b))) {
    const c = curr.get(group);
    const p = prev?.get(group);
    const baseQty = c?.baseQty ?? 0;
    const wasteQty = baseQty * wasteFactor;
    const totalQty = baseQty + wasteQty;
    const prevQty = p ? p.baseQty * (1 + wasteFactor) : undefined;
    const variance = prevQty !== undefined ? totalQty - prevQty : undefined;

    totalItems += c?.itemCount ?? 0;
    grandTotalQty += totalQty;

    rows.push({
      group,
      itemCount: c?.itemCount ?? 0,
      baseQty,
      wasteQty,
      totalQty,
      unit: c?.unit ?? p?.unit ?? "ea",
      markupIds: c?.markupIds ?? [],
      ...(prevQty !== undefined ? { prevQty, variance } : {}),
    });
  }

  return { spec, rows, totalItems, grandTotalQty };
}

/** Format a deterministic bid query report as Markdown. */
export function formatBidQueryMarkdown(report: BidQueryReport): string {
  if (report.rows.length === 0) return "No matching takeoff markups found.";
  const hasVar = report.rows.some((r) => r.variance !== undefined);
  const wasteLabel = report.spec.wastePct ? ` (incl. ${report.spec.wastePct}% waste)` : "";
  const lines = [
    `### Takeoff Breakdown by ${report.spec.groupBy}${wasteLabel}`,
    ``,
    hasVar
      ? `| Group | Base | Waste | Total | Prev | Var | Ref |`
      : `| Group | Count | Base | Waste | Total | Ref |`,
    hasVar
      ? `| --- | ---: | ---: | ---: | ---: | ---: | --- |`
      : `| --- | ---: | ---: | ---: | ---: | --- |`,
  ];
  const fmt = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(2));
  for (const r of report.rows.slice(0, 60)) {
    const ref = r.markupIds.length > 0 ? `#markup:${r.markupIds[0]}` : "—";
    if (hasVar) {
      const v = r.variance ?? 0;
      const vStr = v > 0 ? `+${fmt(v)}` : fmt(v);
      lines.push(
        `| ${r.group} | ${fmt(r.baseQty)} | ${fmt(r.wasteQty)} | ${fmt(r.totalQty)} | ${fmt(r.prevQty ?? 0)} | ${vStr} | ${ref} |`,
      );
    } else {
      lines.push(
        `| ${r.group} | ${r.itemCount} | ${fmt(r.baseQty)} | ${fmt(r.wasteQty)} | ${fmt(r.totalQty)} | ${ref} |`,
      );
    }
  }
  lines.push(``, `**Total:** ${report.totalItems} markup${report.totalItems === 1 ? "" : "s"} · ${fmt(report.grandTotalQty)} combined`);
  return lines.join("\n");
}
