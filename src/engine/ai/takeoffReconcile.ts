import type { ExtractedSchedule } from "../schedule/extractSchedules";
import type { Markup } from "../scene/markup";

export interface ScheduleItemCount {
  key: string;
  label: string;
  category: string;
  scheduledQty: number;
  sourcePage?: number;
  description?: string;
}

export interface TakeoffCountEntry {
  key: string;
  label: string;
  qty: number;
  unit: string;
  markupIds: string[];
  pages: number[];
}

export type ReconcileStatus =
  | "matched"
  | "short"
  | "over"
  | "missing_takeoff"
  | "unscheduled";

export interface ReconcileDelta {
  key: string;
  label: string;
  category?: string;
  status: ReconcileStatus;
  scheduledQty: number;
  takeoffQty: number;
  delta: number;
  unit: string;
  markupIds: string[];
  pages: number[];
  sourcePage?: number;
}

export interface ReconcileReport {
  deltas: ReconcileDelta[];
  summary: {
    matched: number;
    short: number;
    over: number;
    missingTakeoff: number;
    unscheduled: number;
    totalScheduled: number;
    totalTakeoff: number;
  };
}

const KEY_HEADER_RX = /^(?:mark|tag|type|id|symbol|code|item|door\s*#?|fixture\s*#?|equip(?:ment)?\s*#?|unit)$/i;
const QTY_HEADER_RX = /^(?:qty|quantity|count|total|ea|each|nos?\.?|num(?:ber)?)$/i;
const DESC_HEADER_RX = /^(?:desc(?:ription)?|name|model|notes?|remarks?)$/i;

const TAKEOFF_TYPES = new Set([
  "count",
  "length",
  "polylength",
  "perimeter",
  "area",
  "volume",
]);

function normKey(raw: string): string {
  return raw
    .trim()
    .toUpperCase()
    .replace(/\s+/g, " ")
    .replace(/[^A-Z0-9 ./-]/g, "")
    .trim();
}

function parseQty(raw: string): number {
  const cleaned = raw.trim().replace(/,/g, "");
  const m = /^(\d+(?:\.\d+)?)/.exec(cleaned);
  if (!m) return Number.NaN;
  const n = Number.parseFloat(m[1]!);
  return Number.isFinite(n) && n >= 0 ? n : Number.NaN;
}

/**
 * Extract itemized schedule quantities from PDF schedules detected by
 * `extractSchedules`. Handles both explicit `QTY`/`COUNT` columns and
 * one-row-per-tag schedules (e.g., Door Schedule listing `101`, `102`, ...).
 */
export function extractScheduleItemCounts(
  tables: readonly ExtractedSchedule[],
): ScheduleItemCount[] {
  const byKey = new Map<string, ScheduleItemCount>();

  for (const table of tables) {
    const headers = table.headers.map((h) => h.trim());
    const keyIdx = headers.findIndex((h) => KEY_HEADER_RX.test(h));
    if (keyIdx < 0) continue;
    const qtyIdx = headers.findIndex((h) => QTY_HEADER_RX.test(h));
    const descIdx = headers.findIndex((h) => DESC_HEADER_RX.test(h));
    const category = table.title.trim() || "Schedule";

    for (const row of table.rows) {
      const rawLabel = (row[keyIdx] ?? "").trim();
      if (!rawLabel || /^(?:total|subtotal|notes?)$/i.test(rawLabel)) continue;
      const key = normKey(rawLabel);
      if (!key) continue;

      let qty = 1;
      if (qtyIdx >= 0) {
        const parsed = parseQty(row[qtyIdx] ?? "");
        if (!Number.isFinite(parsed)) continue;
        qty = parsed;
      }

      const desc = descIdx >= 0 ? (row[descIdx] ?? "").trim() : undefined;
      const existing = byKey.get(key);
      if (existing) {
        existing.scheduledQty += qty;
        if (!existing.description && desc) existing.description = desc;
      } else {
        byKey.set(key, {
          key,
          label: rawLabel,
          category,
          scheduledQty: qty,
          sourcePage: table.pageIndex,
          ...(desc ? { description: desc } : {}),
        });
      }
    }
  }

  return [...byKey.values()];
}

/**
 * Aggregate placed takeoff/measurement markups by normalized label
 * (`custom.label` first, else `subject`, else markup `type`).
 */
export function summarizeTakeoffMarkups(
  markups: readonly Markup[],
): TakeoffCountEntry[] {
  const byKey = new Map<string, TakeoffCountEntry>();

  for (const m of markups) {
    if (!TAKEOFF_TYPES.has(m.type)) continue;
    const label = (typeof m.custom?.label === "string" && m.custom.label.trim())
      ? m.custom.label.trim()
      : (m.subject?.trim() || m.type);
    const key = normKey(label);
    if (!key) continue;

    // For count markups each markup is 1 unit; for other takeoff types we count
    // placed items here unless a calibrated numeric quantity is supplied later.
    const qty = m.type === "count" ? ((m as { count?: number }).count ?? 1) : 1;
    const unit = m.type === "count" ? "ea" : m.type;

    const existing = byKey.get(key);
    if (existing) {
      existing.qty += qty;
      existing.markupIds.push(m.id);
      if (!existing.pages.includes(m.page)) existing.pages.push(m.page);
    } else {
      byKey.set(key, {
        key,
        label,
        qty,
        unit,
        markupIds: [m.id],
        pages: [m.page],
      });
    }
  }

  return [...byKey.values()];
}

const STATUS_ORDER: Record<ReconcileStatus, number> = {
  missing_takeoff: 0,
  short: 1,
  over: 2,
  unscheduled: 3,
  matched: 4,
};

/**
 * Reconcile extracted schedule quantities against placed takeoff markups.
 * Sorted with discrepancies first (`missing_takeoff`, `short`, `over`,
 * `unscheduled`, then `matched`).
 */
export function reconcileScheduleAndTakeoff(
  scheduleItems: readonly ScheduleItemCount[],
  takeoffItems: readonly TakeoffCountEntry[],
): ReconcileReport {
  const schedMap = new Map(scheduleItems.map((s) => [s.key, s]));
  const takeMap = new Map(takeoffItems.map((t) => [t.key, t]));
  const keys = new Set([...schedMap.keys(), ...takeMap.keys()]);

  const deltas: ReconcileDelta[] = [];
  const summary = {
    matched: 0,
    short: 0,
    over: 0,
    missingTakeoff: 0,
    unscheduled: 0,
    totalScheduled: 0,
    totalTakeoff: 0,
  };

  for (const key of keys) {
    const s = schedMap.get(key);
    const t = takeMap.get(key);
    const scheduledQty = s?.scheduledQty ?? 0;
    const takeoffQty = t?.qty ?? 0;
    const delta = takeoffQty - scheduledQty;

    let status: ReconcileStatus;
    if (!s && t) status = "unscheduled";
    else if (s && !t) status = "missing_takeoff";
    else if (Math.abs(delta) < 1e-6) status = "matched";
    else if (delta < 0) status = "short";
    else status = "over";

    if (status === "matched") summary.matched++;
    else if (status === "short") summary.short++;
    else if (status === "over") summary.over++;
    else if (status === "missing_takeoff") summary.missingTakeoff++;
    else summary.unscheduled++;

    summary.totalScheduled += scheduledQty;
    summary.totalTakeoff += takeoffQty;

    deltas.push({
      key,
      label: s?.label ?? t?.label ?? key,
      ...(s?.category ? { category: s.category } : {}),
      status,
      scheduledQty,
      takeoffQty,
      delta,
      unit: t?.unit ?? "ea",
      markupIds: t?.markupIds ?? [],
      pages: t?.pages ? [...t.pages].sort((a, b) => a - b) : [],
      ...(s?.sourcePage !== undefined ? { sourcePage: s.sourcePage } : {}),
    });
  }

  deltas.sort((a, b) => {
    const so = STATUS_ORDER[a.status] - STATUS_ORDER[b.status];
    return so !== 0 ? so : a.label.localeCompare(b.label);
  });

  return { deltas, summary };
}

function statusBadge(s: ReconcileStatus): string {
  switch (s) {
    case "matched":
      return "Matched";
    case "short":
      return "Short";
    case "over":
      return "Over";
    case "missing_takeoff":
      return "Missing";
    case "unscheduled":
      return "Unscheduled";
  }
}

/** Format a reconciliation report as a compact Markdown summary table. */
export function formatReconcileMarkdown(report: ReconcileReport): string {
  const { summary, deltas } = report;
  if (deltas.length === 0) {
    return "No schedule items or takeoff markups were found to reconcile.";
  }

  const lines = [
    `### Schedule ↔ Takeoff Reconciliation`,
    ``,
    `**Summary:** ${summary.matched} matched · ${summary.short} short · ${summary.missingTakeoff} missing · ${summary.over} over · ${summary.unscheduled} unscheduled`,
    ``,
    `| Item | Scheduled | Takeoff | Delta | Status | Ref |`,
    `| --- | ---: | ---: | ---: | --- | --- |`,
  ];

  for (const d of deltas.slice(0, 60)) {
    const sign = d.delta > 0 ? `+${d.delta}` : String(d.delta);
    const ref = d.markupIds.length > 0
      ? d.markupIds.slice(0, 2).map((id) => `#markup:${id}`).join(" ")
      : d.sourcePage !== undefined
        ? `p.${d.sourcePage + 1}`
        : "—";
    lines.push(
      `| ${d.label} | ${d.scheduledQty} | ${d.takeoffQty} | ${sign} | ${statusBadge(d.status)} | ${ref} |`,
    );
  }

  if (deltas.length > 60) {
    lines.push(``, `_Showing first 60 of ${deltas.length} items._`);
  }

  return lines.join("\n");
}
