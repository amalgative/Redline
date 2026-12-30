import { resolveCalibration, type DocCalibration } from "../measure/calibration";
import { markupBounds, type Markup } from "../scene/markup";
import { markupsInSpace, type Space } from "../spaces/spaces";
import type { SheetScaleAuditSummary } from "./scaleSanityCheck";
import type { ReconcileReport } from "./takeoffReconcile";

export type PreBidQaSeverity = "critical" | "warning" | "info";
export type PreBidQaCategory =
  | "scale"
  | "duplicate"
  | "space"
  | "depth"
  | "assembly"
  | "schedule";

export interface PreBidQaFinding {
  id: string;
  severity: PreBidQaSeverity;
  category: PreBidQaCategory;
  message: string;
  page?: number;
  sheetLabel?: string;
  markupIds: string[];
}

export interface PreBidQaReport {
  findings: PreBidQaFinding[];
  counts: {
    critical: number;
    warning: number;
    info: number;
    total: number;
  };
}

const SCALED_TAKEOFF_TYPES = new Set([
  "length",
  "polylength",
  "perimeter",
  "area",
  "volume",
]);

const ALL_TAKEOFF_TYPES = new Set([
  "count",
  "length",
  "polylength",
  "perimeter",
  "area",
  "volume",
]);

const BOUNDS_TAKEOFF_TYPES = new Set(["count", "length", "polylength", "area"]);
const VOLUME_HINT_RX = /\b(?:volume|pour|slab|concrete|footing|cy|cubic)\b/i;

const SEVERITY_ORDER: Record<PreBidQaSeverity, number> = {
  critical: 0,
  warning: 1,
  info: 2,
};

function labelOf(m: Markup): string {
  const custom = typeof m.custom?.label === "string" ? m.custom.label.trim() : "";
  return custom || (m.subject ?? "").trim() || m.type;
}

function normLabel(m: Markup): string {
  return labelOf(m).toLowerCase().replace(/\s+/g, " ");
}

function rectIoU(
  a: { minX: number; minY: number; maxX: number; maxY: number },
  b: { minX: number; minY: number; maxX: number; maxY: number },
): number {
  const ix = Math.max(0, Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX));
  const iy = Math.max(0, Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY));
  const inter = ix * iy;
  if (inter <= 0) return 0;
  const areaA = Math.max(0, a.maxX - a.minX) * Math.max(0, a.maxY - a.minY);
  const areaB = Math.max(0, b.maxX - b.minX) * Math.max(0, b.maxY - b.minY);
  const union = areaA + areaB - inter;
  return union > 0 ? inter / union : 0;
}

/**
 * Run a deterministic, offline Pre-Bid Takeoff QA audit catching uncalibrated
 * or mismatched scales, likely duplicate takeoffs, empty or partial Spaces,
 * zero-depth volume markups, unassigned assemblies, and schedule shortages.
 */
export function runPreBidTakeoffQa(input: {
  markups: readonly Markup[];
  spaces: readonly Space[];
  calibration: DocCalibration | null;
  scaleAudit?: SheetScaleAuditSummary | null;
  reconcile?: ReconcileReport | null;
  sheetLabels?: Record<number, string>;
}): PreBidQaReport {
  const findings: PreBidQaFinding[] = [];
  let seq = 1;
  const nextId = () => `qa-${seq++}`;
  const sheetFor = (page: number) => input.sheetLabels?.[page] ?? `p.${page + 1}`;

  const takeoffMarkups = input.markups.filter((m) => ALL_TAKEOFF_TYPES.has(m.type));

  // 1. Scale sanity checks for pages carrying scaled takeoff markups
  const scaledByPage = new Map<number, Markup[]>();
  for (const m of takeoffMarkups) {
    if (!SCALED_TAKEOFF_TYPES.has(m.type)) continue;
    const pg = m.page ?? 0;
    const arr = scaledByPage.get(pg) ?? [];
    arr.push(m);
    scaledByPage.set(pg, arr);
  }
  const auditByPage = new Map<number, string>();
  for (const row of input.scaleAudit?.rows ?? []) {
    auditByPage.set(row.page, row.result.status);
  }
  for (const [page, list] of scaledByPage.entries()) {
    const cal = input.calibration ? resolveCalibration(input.calibration, page) : undefined;
    const auditStatus = auditByPage.get(page);
    if (!cal) {
      findings.push({
        id: nextId(),
        severity: "critical",
        category: "scale",
        page,
        sheetLabel: sheetFor(page),
        message: `${list.length} scaled takeoff${list.length === 1 ? "" : "s"} on uncalibrated sheet ${sheetFor(page)}.`,
        markupIds: list.slice(0, 5).map((m) => m.id),
      });
    } else if (auditStatus === "mismatch" || auditStatus === "nts") {
      findings.push({
        id: nextId(),
        severity: "critical",
        category: "scale",
        page,
        sheetLabel: sheetFor(page),
        message: `Sheet ${sheetFor(page)} has ${list.length} takeoff${list.length === 1 ? "" : "s"} under a ${auditStatus === "nts" ? "N.T.S." : "mismatched"} scale.`,
        markupIds: list.slice(0, 5).map((m) => m.id),
      });
    }
  }

  // 2. Duplicate / overlapping takeoff detection (double-counting guard)
  const seenPairs = new Set<string>();
  const byPageType = new Map<string, Markup[]>();
  for (const m of takeoffMarkups) {
    const key = `${m.page ?? 0}::${m.type}::${normLabel(m)}`;
    const arr = byPageType.get(key) ?? [];
    arr.push(m);
    byPageType.set(key, arr);
  }
  for (const list of byPageType.values()) {
    if (list.length < 2) continue;
    for (let i = 0; i < list.length; i++) {
      const a = list[i]!;
      if (!BOUNDS_TAKEOFF_TYPES.has(a.type)) continue;
      const ba = markupBounds(a);
      if (!ba) continue;
      const ca = { x: (ba.minX + ba.maxX) / 2, y: (ba.minY + ba.maxY) / 2 };
      for (let j = i + 1; j < list.length; j++) {
        const b = list[j]!;
        if (!BOUNDS_TAKEOFF_TYPES.has(b.type)) continue;
        const pairKey = a.id < b.id ? `${a.id}|${b.id}` : `${b.id}|${a.id}`;
        if (seenPairs.has(pairKey)) continue;
        const bb = markupBounds(b);
        if (!bb) continue;
        const cb = { x: (bb.minX + bb.maxX) / 2, y: (bb.minY + bb.maxY) / 2 };
        const dist = Math.hypot(ca.x - cb.x, ca.y - cb.y);
        const isDup =
          a.type === "count"
            ? dist <= 6
            : dist <= 6 && rectIoU(ba, bb) >= 0.75;
        if (isDup) {
          seenPairs.add(pairKey);
          const pg = a.page ?? 0;
          findings.push({
            id: nextId(),
            severity: "warning",
            category: "duplicate",
            page: pg,
            sheetLabel: sheetFor(pg),
            message: `Possible duplicate ${labelOf(a)} (${a.type}) on ${sheetFor(pg)}.`,
            markupIds: [a.id, b.id],
          });
        }
      }
    }
  }

  // 3. Space / room coverage checks (only geometric markup types supported by markupBounds)
  const geoTakeoffs = takeoffMarkups.filter((m) => BOUNDS_TAKEOFF_TYPES.has(m.type));
  for (const sp of input.spaces) {
    const inside = markupsInSpace(input.spaces, geoTakeoffs, sp);
    if (inside.length === 0) {
      findings.push({
        id: nextId(),
        severity: "warning",
        category: "space",
        page: sp.page,
        sheetLabel: sheetFor(sp.page),
        message: `Space "${sp.name}" (${sheetFor(sp.page)}) has 0 takeoff markups.`,
        markupIds: [],
      });
    } else {
      const hasArea = inside.some((m) => m.type === "area");
      const hasLinear = inside.some((m) => m.type === "length" || m.type === "polylength");
      if (hasArea && !hasLinear) {
        findings.push({
          id: nextId(),
          severity: "info",
          category: "space",
          page: sp.page,
          sheetLabel: sheetFor(sp.page),
          message: `Space "${sp.name}" has area takeoff but no perimeter/wall length takeoff.`,
          markupIds: inside.slice(0, 3).map((m) => m.id),
        });
      }
    }
  }

  // 4. Zero-depth volume markups (explicit `volume` type or volume-hinted `area` takeoffs)
  for (const m of takeoffMarkups) {
    const needsDepth =
      (m.type as string) === "volume" ||
      (m.type === "area" && VOLUME_HINT_RX.test(labelOf(m)));
    if (needsDepth && !(typeof m.depth === "number" && Number.isFinite(m.depth) && m.depth > 0)) {
      const pg = m.page ?? 0;
      findings.push({
        id: nextId(),
        severity: "warning",
        category: "depth",
        page: pg,
        sheetLabel: sheetFor(pg),
        message: `Volume/slab takeoff "${labelOf(m)}" on ${sheetFor(pg)} has no positive depth set.`,
        markupIds: [m.id],
      });
    }
  }

  // 5. Unassigned assemblies summary
  const unassigned = takeoffMarkups.filter((m) => !m.assemblyId);
  if (unassigned.length > 0) {
    findings.push({
      id: nextId(),
      severity: "info",
      category: "assembly",
      message: `${unassigned.length} takeoff markup${unassigned.length === 1 ? "" : "s"} lack an assigned assembly (excluded from BOM cost rollup).`,
      markupIds: unassigned.slice(0, 5).map((m) => m.id),
    });
  }

  // 6. Schedule reconciliation shortages / missing takeoffs
  for (const d of input.reconcile?.deltas ?? []) {
    if (d.status === "missing_takeoff") {
      findings.push({
        id: nextId(),
        severity: "critical",
        category: "schedule",
        ...(d.sourcePage !== undefined ? { page: d.sourcePage, sheetLabel: sheetFor(d.sourcePage) } : {}),
        message: `Schedule calls for ${d.scheduledQty} × ${d.label}, but 0 placed in takeoff.`,
        markupIds: [],
      });
    } else if (d.status === "short") {
      findings.push({
        id: nextId(),
        severity: "warning",
        category: "schedule",
        ...(d.sourcePage !== undefined ? { page: d.sourcePage, sheetLabel: sheetFor(d.sourcePage) } : {}),
        message: `${d.label} is short by ${Math.abs(d.delta)} (${d.takeoffQty}/${d.scheduledQty}).`,
        markupIds: d.markupIds.slice(0, 5),
      });
    }
  }

  findings.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);
  let critical = 0;
  let warning = 0;
  let info = 0;
  for (const f of findings) {
    if (f.severity === "critical") critical++;
    else if (f.severity === "warning") warning++;
    else info++;
  }

  return {
    findings,
    counts: { critical, warning, info, total: findings.length },
  };
}

/** Format a `PreBidQaReport` as a compact GFM Markdown summary table with `#markup:` links. */
export function formatPreBidQaMarkdown(report: PreBidQaReport): string {
  if (report.findings.length === 0) {
    return `### Pre-Bid Takeoff QA\nAll checks passed — 0 issues found.`;
  }
  const lines = [
    `### Pre-Bid Takeoff QA`,
    `**Summary:** ${report.counts.critical} critical · ${report.counts.warning} warning · ${report.counts.info} info`,
    ``,
    `| Severity | Category | Finding | Ref |`,
    `| --- | --- | --- | --- |`,
  ];
  for (const f of report.findings) {
    const refParts = [
      ...(f.markupIds.length > 0 ? f.markupIds.slice(0, 2).map((id) => `#markup:${id}`) : []),
      ...(f.sheetLabel && f.markupIds.length === 0 ? [f.sheetLabel] : []),
    ];
    const safeMsg = f.message.replace(/\|/g, "\\|");
    lines.push(`| ${f.severity} | ${f.category} | ${safeMsg} | ${refParts.join(" ") || "—"} |`);
  }
  return lines.join("\n");
}
