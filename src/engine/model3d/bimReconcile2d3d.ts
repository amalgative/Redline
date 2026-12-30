import type { DocCalibration } from "../measure/calibration";
import { resolveCalibration } from "../measure/calibration";
import { computeMeasurement } from "../measure/measurement";
import type { Markup } from "../scene/markup";
import type { Space } from "../spaces/spaces";
import { extractBimTakeoffItems, type BimTakeoffGroup } from "./bimTakeoff";
import type { BimNode } from "./tree";

export type BimReconcileStatus = "matched" | "under-2d" | "over-2d" | "bim-only" | "2d-only";

export interface BimReconcileRow {
  key: string;
  category: string;
  ifcType: string;
  unit: string;
  qty2d: number;
  qty3d: number;
  delta: number;
  deltaPct: number | null;
  status: BimReconcileStatus;
  markupIds: string[];
  bimNodeIds: string[];
}

export interface BimReconcileReport {
  rows: BimReconcileRow[];
  matchedCount: number;
  varianceCount: number;
  bimOnlyCount: number;
  twoDOnlyCount: number;
  totalBimElements: number;
  total2dMarkups: number;
}

interface CategoryRule {
  key: string;
  label: string;
  ifcTypes: readonly string[];
  rx: RegExp;
  metric: "count" | "length" | "area";
  unit: string;
}

const CATEGORY_RULES: readonly CategoryRule[] = [
  {
    key: "doors",
    label: "Doors",
    ifcTypes: ["IFCDOOR"],
    rx: /\b(door|dr\b|entry|egress|leaf|frame)\b/i,
    metric: "count",
    unit: "ea",
  },
  {
    key: "windows",
    label: "Windows & Glazing",
    ifcTypes: ["IFCWINDOW", "IFCCURTAINWALL"],
    rx: /\b(window|win\b|glaz|storefront|curtain\s*wall)\b/i,
    metric: "count",
    unit: "ea",
  },
  {
    key: "walls",
    label: "Walls & Partitions",
    ifcTypes: ["IFCWALL", "IFCWALLSTANDARDCASE", "IFCWALLELEMENTEDCASE"],
    rx: /\b(wall|partition|gwb|gypsum|stud|cmu|masonry)\b/i,
    metric: "length",
    unit: "lf",
  },
  {
    key: "floors",
    label: "Slabs & Flooring",
    ifcTypes: ["IFCSLAB", "IFCCOVERING"],
    rx: /\b(slab|floor|tile|carpet|vct|epoxy|ceiling|act\b)\b/i,
    metric: "area",
    unit: "sf",
  },
  {
    key: "lighting",
    label: "Lighting & Electrical Fixtures",
    ifcTypes: ["IFCLIGHTFIXTURE", "IFCOUTLET", "IFCELECTRICAPPLIANCE"],
    rx: /\b(light|fixture|troffer|downlight|receptacle|outlet|gfci|switch|panel)\b/i,
    metric: "count",
    unit: "ea",
  },
  {
    key: "hvac",
    label: "HVAC Terminals & Ducts",
    ifcTypes: ["IFCAIRTERMINAL", "IFCDUCTSEGMENT", "IFCFLOWTERMINAL"],
    rx: /\b(diffuser|grille|register|vav|duct|hvac|ahu|rtu)\b/i,
    metric: "count",
    unit: "ea",
  },
  {
    key: "plumbing",
    label: "Plumbing & Fire Fixtures",
    ifcTypes: ["IFCSANITARYTERMINAL", "IFCFIRESUPPRESSIONTERMINAL", "IFCPIPESEGMENT"],
    rx: /\b(wc|lav|sink|urinal|sprinkler|drain|valve|plumb|pipe)\b/i,
    metric: "count",
    unit: "ea",
  },
  {
    key: "structural",
    label: "Structural Beams & Columns",
    ifcTypes: ["IFCBEAM", "IFCCOLUMN", "IFCFOOTING", "IFCMEMBER"],
    rx: /\b(beam|column|col\b|footing|joist|steel|truss)\b/i,
    metric: "count",
    unit: "ea",
  },
];

const TAKEOFF_TYPES = new Set(["count", "length", "polylength", "area"]);

function classifyBimGroup(g: BimTakeoffGroup): CategoryRule | null {
  const upper = g.ifcType.toUpperCase();
  for (const r of CATEGORY_RULES) {
    if (r.ifcTypes.includes(upper)) return r;
  }
  const text = `${g.ifcType} ${g.name} ${g.material}`;
  for (const r of CATEGORY_RULES) {
    if (r.rx.test(text)) return r;
  }
  return null;
}

function classifyMarkup(m: Markup): CategoryRule | null {
  const label = "label" in m && typeof m.label === "string" ? m.label : "";
  const text = `${m.subject ?? ""} ${label} ${m.comments ?? ""}`;
  for (const r of CATEGORY_RULES) {
    if (r.rx.test(text)) return r;
  }
  return null;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * Reconcile 2D sheet takeoff markups against loaded 3D BIM/IFC tree elements,
 * matching both explicit `bimElementId` links and normalized AEC categories
 * (Doors, Windows, Walls, Floors/Slabs, Lighting, HVAC, Plumbing, Structural).
 */
export function reconcile2dAnd3dTakeoff(opts: {
  markups: readonly Markup[];
  bimRoots: readonly BimNode[];
  calibration: DocCalibration | null;
  spaces?: readonly Space[];
  tolerancePct?: number;
}): BimReconcileReport {
  const tolPct = opts.tolerancePct ?? 5;
  const bimGroups = extractBimTakeoffItems(opts.bimRoots);
  const takeoffs = opts.markups.filter((m) => TAKEOFF_TYPES.has(m.type));

  // Map BIM nodeId → category key so direct `m.bimElementId` links always align.
  const nodeToCat = new Map<string, string>();
  const buckets = new Map<
    string,
    {
      category: string;
      ifcType: string;
      metric: "count" | "length" | "area";
      unit: string;
      qty2d: number;
      qty3d: number;
      markupIds: Set<string>;
      bimNodeIds: Set<string>;
    }
  >();

  const ensureBucket = (
    key: string,
    category: string,
    ifcType: string,
    metric: "count" | "length" | "area",
    unit: string,
  ) => {
    let b = buckets.get(key);
    if (!b) {
      b = {
        category,
        ifcType,
        metric,
        unit,
        qty2d: 0,
        qty3d: 0,
        markupIds: new Set(),
        bimNodeIds: new Set(),
      };
      buckets.set(key, b);
    }
    return b;
  };

  let totalBimElements = 0;
  for (const g of bimGroups) {
    totalBimElements += g.count;
    const rule = classifyBimGroup(g);
    const key = rule ? rule.key : `ifc:${g.ifcType.toLowerCase()}`;
    const b = ensureBucket(
      key,
      rule ? rule.label : g.name || g.ifcType,
      g.ifcType,
      rule ? rule.metric : "count",
      rule ? rule.unit : "ea",
    );
    const qty =
      b.metric === "length" && g.totalLength > 0
        ? g.totalLength
        : b.metric === "area" && g.totalArea > 0
          ? g.totalArea
          : g.count;
    b.qty3d = round2(b.qty3d + qty);
    for (const id of g.nodeIds) {
      b.bimNodeIds.add(id);
      nodeToCat.set(id, key);
    }
  }

  for (const m of takeoffs) {
    const linkedCat =
      "bimElementId" in m && typeof m.bimElementId === "string"
        ? nodeToCat.get(m.bimElementId)
        : undefined;
    const rule = linkedCat ? CATEGORY_RULES.find((r) => r.key === linkedCat) ?? null : classifyMarkup(m);
    const key = linkedCat ?? (rule ? rule.key : `2d:${(m.subject || m.type).trim().toLowerCase() || m.type}`);
    const defaultMetric: "count" | "length" | "area" =
      m.type === "area" ? "area" : m.type === "length" || m.type === "polylength" ? "length" : "count";
    const defaultUnit = defaultMetric === "area" ? "sf" : defaultMetric === "length" ? "lf" : "ea";
    const b = ensureBucket(
      key,
      rule ? rule.label : (m.subject || m.type).trim() || "Takeoff",
      rule ? rule.ifcTypes[0]! : "2D Markup",
      rule ? rule.metric : defaultMetric,
      rule ? rule.unit : defaultUnit,
    );

    let qty = 1;
    if (m.type !== "count") {
      const cal = resolveCalibration(opts.calibration, m.page ?? 0);
      const measured = cal ? computeMeasurement(m, cal) : null;
      if (measured && Number.isFinite(measured.value)) {
        qty = measured.value;
      }
    }
    b.qty2d = round2(b.qty2d + qty);
    b.markupIds.add(m.id);
  }

  const rows: BimReconcileRow[] = [];
  let matchedCount = 0;
  let varianceCount = 0;
  let bimOnlyCount = 0;
  let twoDOnlyCount = 0;

  for (const [key, b] of buckets) {
    const delta = round2(b.qty2d - b.qty3d);
    const deltaPct = b.qty3d > 0 ? round2(((b.qty2d - b.qty3d) / b.qty3d) * 100) : null;
    let status: BimReconcileStatus;
    if (b.qty2d === 0 && b.qty3d > 0) {
      status = "bim-only";
      bimOnlyCount++;
    } else if (b.qty3d === 0 && b.qty2d > 0) {
      status = "2d-only";
      twoDOnlyCount++;
    } else if (Math.abs(deltaPct ?? 0) <= tolPct || Math.abs(delta) < 0.01) {
      status = "matched";
      matchedCount++;
    } else if (delta < 0) {
      status = "under-2d";
      varianceCount++;
    } else {
      status = "over-2d";
      varianceCount++;
    }

    rows.push({
      key,
      category: b.category,
      ifcType: b.ifcType,
      unit: b.unit,
      qty2d: b.qty2d,
      qty3d: b.qty3d,
      delta,
      deltaPct,
      status,
      markupIds: [...b.markupIds],
      bimNodeIds: [...b.bimNodeIds],
    });
  }

  const rank: Record<BimReconcileStatus, number> = {
    "bim-only": 0,
    "under-2d": 1,
    "over-2d": 2,
    "2d-only": 3,
    matched: 4,
  };
  rows.sort((a, b) => rank[a.status] - rank[b.status] || a.category.localeCompare(b.category));

  return {
    rows,
    matchedCount,
    varianceCount,
    bimOnlyCount,
    twoDOnlyCount,
    totalBimElements,
    total2dMarkups: takeoffs.length,
  };
}

export function formatBimReconcileMarkdown(report: BimReconcileReport): string {
  if (report.rows.length === 0) {
    return "No 2D takeoff markups or 3D BIM elements found to reconcile.";
  }
  const lines = [
    "| Category | 2D Qty | 3D BIM | Delta | Status |",
    "| --- | ---: | ---: | ---: | --- |",
  ];
  for (const r of report.rows) {
    const sign = r.delta > 0 ? "+" : "";
    const pct = r.deltaPct !== null ? ` (${sign}${r.deltaPct.toFixed(1)}%)` : "";
    lines.push(
      `| ${r.category} | ${r.qty2d} ${r.unit} | ${r.qty3d} ${r.unit} | ${sign}${r.delta}${pct} | ${r.status} |`,
    );
  }
  return lines.join("\n");
}

function csvCell(v: string | number): string {
  const s = String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function exportBimReconcileCsv(report: BimReconcileReport): string {
  const lines = [
    ["Category", "IFC Type", "Unit", "2D Qty", "3D BIM Qty", "Delta", "Delta %", "Status", "2D Markups", "3D Nodes"]
      .map(csvCell)
      .join(","),
  ];
  for (const r of report.rows) {
    lines.push(
      [
        r.category,
        r.ifcType,
        r.unit,
        r.qty2d,
        r.qty3d,
        r.delta,
        r.deltaPct ?? "",
        r.status,
        r.markupIds.length,
        r.bimNodeIds.length,
      ]
        .map(csvCell)
        .join(","),
    );
  }
  return lines.join("\n");
}
