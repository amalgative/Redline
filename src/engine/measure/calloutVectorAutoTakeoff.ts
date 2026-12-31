import type { SubpathBounds } from "../geometry/contentPoints";
import type { AreaMarkup, PolylengthMarkup } from "../scene/markup";
import type { DocCalibration } from "./calibration";
import { buildAutoTraceMarkup, traceVectorFromPoint } from "./vectorAutoTrace";
import { bindBuiltinAssemblies } from "./autoAssemblyBinder";

export interface CalloutTextRun {
  str: string;
  x: number;
  y: number;
  width?: number;
  height?: number;
}

export type CalloutTakeoffCategory = "structural-steel" | "mep-duct" | "mep-pipe" | "roof-slope";

export interface MatchedCalloutVector {
  category: CalloutTakeoffCategory;
  callout: string;
  csiDivision: string;
  label: string;
  markupId: string;
}

export interface CalloutVectorTakeoffResult {
  markups: (PolylengthMarkup | AreaMarkup)[];
  matchedCallouts: MatchedCalloutVector[];
  countsByCategory: Record<CalloutTakeoffCategory, number>;
  summaryMd: string;
}

const STEEL_CALLOUT_RX =
  /\b(?:(W|M|S|HP|C|MC)\d{1,2}\s*[x×]\s*\d+(?:\.\d+)?|HSS\s*\d+(?:\.\d+)?\s*[x×]\s*\d+(?:\.\d+)?(?:\s*[x×]\s*(?:\d+\s*\/\s*\d+|\d+(?:\.\d+)?))?)\b/i;
const DUCT_CALLOUT_RX = /\b(\d{1,2})"\s*[x×]\s*(\d{1,2})"(?:\s*(?:SA|RA|EA|OA|DUCT))?(?=$|[\s,;/)])/i;
const PIPE_CALLOUT_RX =
  /\b(\d{1,2}(?:\s+\d\/\d)?)"\s*(?:HWS|HWR|CW|HW|SAN|STORM|VTR|CHWS|CHWR|GAS|COND)\b/i;
const ROOF_SLOPE_RX =
  /(?:^|[\s,(])(?:\d+\s+\d+\s*\/\s*\d+|\d+\s*\/\s*\d+|\d+(?:\.\d+)?)\s*(?:in|")?\s*(?:[:/]|per)\s*(?:1'-?0"|12(?:\s*(?:in|"))?|ft\b|foot\b)/i;

const CATEGORY_META: Record<
  CalloutTakeoffCategory,
  { csiDivision: string; color: string; assemblyId?: string; mode: "polylength" | "area"; pickTol: number }
> = {
  "structural-steel": { csiDivision: "05", color: "#7c3aed", mode: "polylength", pickTol: 48 },
  "mep-duct": { csiDivision: "23", color: "#0284c7", assemblyId: "mep-hvac-ductwork", mode: "polylength", pickTol: 48 },
  "mep-pipe": { csiDivision: "22", color: "#0d9488", assemblyId: "mep-plumbing-piping", mode: "polylength", pickTol: 48 },
  "roof-slope": { csiDivision: "07", color: "#d97706", assemblyId: "roofing-pitched-shingle", mode: "area", pickTol: 72 },
};

function classifyCallout(text: string): { category: CalloutTakeoffCategory; callout: string } | null {
  const s = text.trim();
  if (!s || s.length > 64) return null;
  // Ignore legend/sheet-size boilerplate ("ORIGINAL SHEET SIZE: 30"x42"")
  if (/ORIGINAL\s+SHEET|SHEET\s+SIZE|SCALE/i.test(s)) return null;

  const steel = STEEL_CALLOUT_RX.exec(s);
  if (steel) {
    return { category: "structural-steel", callout: steel[0].replace(/\s+/g, "").toUpperCase() };
  }
  const pipe = PIPE_CALLOUT_RX.exec(s);
  if (pipe) {
    return { category: "mep-pipe", callout: pipe[0].trim().toUpperCase() };
  }
  const duct = DUCT_CALLOUT_RX.exec(s);
  if (duct) {
    return { category: "mep-duct", callout: duct[0].trim().toUpperCase() };
  }
  const roof = ROOF_SLOPE_RX.exec(s);
  if (roof) {
    return { category: "roof-slope", callout: roof[0].trim() };
  }
  return null;
}

/**
 * 1-click Callout-to-Vector Auto-Takeoff: scans PDF text runs for structural
 * steel (`W18x35`, `HSS5X5x3/8`), MEP duct/pipe (`32"x16"`, `1 1/4" HWS`), and
 * roof slope (`1/4" / 12"`, `4:12`) callouts, snaps each to its nearest
 * underlying CAD vector contour via `traceVectorFromPoint`, and emits calibrated
 * Redline markups.
 */
export function autoTraceMarkupsFromCallouts(opts: {
  textRuns: readonly CalloutTextRun[];
  subpaths: readonly SubpathBounds[];
  page: number;
  calibration: DocCalibration | null;
  author: string;
  layerId?: string | null;
  categoryFilter?: CalloutTakeoffCategory | "all";
  pageSize?: { width: number; height: number } | null;
  maxItems?: number;
}): CalloutVectorTakeoffResult {
  const maxItems = Math.max(1, Math.min(60, opts.maxItems ?? 24));
  const categoryFilter = opts.categoryFilter ?? "all";
  const markups: (PolylengthMarkup | AreaMarkup)[] = [];
  const matchedCallouts: MatchedCalloutVector[] = [];
  const countsByCategory: Record<CalloutTakeoffCategory, number> = {
    "structural-steel": 0,
    "mep-duct": 0,
    "mep-pipe": 0,
    "roof-slope": 0,
  };
  const seenBuckets = new Set<string>();

  for (const tr of opts.textRuns) {
    if (markups.length >= maxItems) break;
    const hit = classifyCallout(tr.str);
    if (!hit) continue;
    if (categoryFilter !== "all" && hit.category !== categoryFilter) continue;

    const anchor = {
      x: tr.x + (tr.width ?? 0) / 2,
      y: tr.y + (tr.height ?? 0) / 2,
    };
    const meta = CATEGORY_META[hit.category];
    const trace = traceVectorFromPoint(opts.subpaths, anchor, {
      mode: meta.mode,
      pickTolerancePt: meta.pickTol,
      connectTolerancePt: 5,
      minSegmentLengthPt: 10,
      maxSegments: hit.category === "roof-slope" ? 80 : 16,
      calibration: opts.calibration,
      page: opts.page,
      pageSize: opts.pageSize ?? null,
    });
    if (!trace || trace.lengthPt < 18) continue;

    // Deduplicate spatially by traced bounding box so repeated callouts on the same run don't double-place
    const bKey = `${hit.category}:${Math.round(trace.bounds.x / 24)}:${Math.round(trace.bounds.y / 24)}:${Math.round(trace.bounds.width / 24)}:${Math.round(trace.bounds.height / 24)}`;
    if (seenBuckets.has(bKey)) continue;
    seenBuckets.add(bKey);

    const mk = buildAutoTraceMarkup(trace, {
      page: opts.page,
      author: opts.author,
      layerId: opts.layerId ?? null,
      subject: hit.callout,
      color: meta.color,
      kindOverride: meta.mode === "area" && trace.points.length >= 3 ? "area" : "polylength",
      assemblyId: meta.assemblyId,
    });
    mk.custom = {
      ...(mk.custom ?? {}),
      source: "callout-vector-autotakeoff",
      csiDivision: meta.csiDivision,
      callout: hit.callout,
    };
    markups.push(mk);
    countsByCategory[hit.category]++;
    matchedCallouts.push({
      category: hit.category,
      callout: hit.callout,
      csiDivision: meta.csiDivision,
      label: trace.label,
      markupId: mk.id,
    });
  }

  const summaryMd = formatCalloutVectorMarkdown(matchedCallouts, countsByCategory);
  return { markups: bindBuiltinAssemblies(markups), matchedCallouts, countsByCategory, summaryMd };
}

function formatCalloutVectorMarkdown(
  items: readonly MatchedCalloutVector[],
  counts: Record<CalloutTakeoffCategory, number>,
): string {
  if (items.length === 0) {
    return "No structural steel (`W18x35`, `HSS5X5x3/8`), MEP duct/pipe (`24\"x14\"`, `1 1/4\" HWS`), or roof slope (`1/4\" / 12\"`) callouts snapped to CAD vectors on this sheet.";
  }
  const parts: string[] = [];
  if (counts["structural-steel"] > 0) parts.push(`${counts["structural-steel"]} steel`);
  if (counts["mep-duct"] > 0) parts.push(`${counts["mep-duct"]} duct`);
  if (counts["mep-pipe"] > 0) parts.push(`${counts["mep-pipe"]} pipe`);
  if (counts["roof-slope"] > 0) parts.push(`${counts["roof-slope"]} roof`);
  const lines = [
    `**Callout-to-Vector Auto-Takeoff** (${items.length} snapped: ${parts.join(", ")})`,
    "",
    "| Callout | CSI | Traced Qty |",
    "|---|---|---:|",
  ];
  for (const row of items.slice(0, 10)) {
    lines.push(`| ${row.callout} | Div ${row.csiDivision} | ${row.label} |`);
  }
  return lines.join("\n");
}
