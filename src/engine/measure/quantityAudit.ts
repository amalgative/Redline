import { resolveCalibration, type DocCalibration } from "./calibration";
import { computeMeasurement, measureAnchor } from "./measurement";
import type { BidRollupSummary } from "./bidRollup";
import type { TableXlsxSheet } from "../export/exportXlsx";
import type { DraftQuantityLinkDocument } from "../interop/draftBimInterop";
import type { Markup } from "../scene/markup";

export type QuantityMetricKind = "length" | "area" | "volume" | "wallArea" | "count";

export interface QuantitySnapshotLine {
  key: string;
  subject: string;
  metric: QuantityMetricKind;
  unit: string;
  quantity: number;
  markupIds: string[];
}

export interface QuantitySnapshot {
  id: string;
  label: string;
  phase?: string;
  reason: "manual" | "slip-sheet";
  createdAt: number;
  lines: QuantitySnapshotLine[];
  bidSummary?: BidRollupSummary;
}

export interface QuantityDeltaRow {
  key: string;
  subject: string;
  metric: QuantityMetricKind;
  unit: string;
  beforeQty: number;
  afterQty: number;
  delta: number;
  pctDelta: number | null;
  status: "added" | "removed" | "increased" | "decreased" | "unchanged";
  markupIds: string[];
}

/**
 * Capture an aggregated quantity baseline across all takeoff markups (`length`,
 * `area`, `volume`, `wallArea`, `count`) grouped by `(subject, metric, unit)`.
 */
export function captureQuantitySnapshot(opts: {
  id?: string;
  label: string;
  phase?: string;
  reason: "manual" | "slip-sheet";
  markups: readonly Markup[];
  calibration: DocCalibration | null;
  bidSummary?: BidRollupSummary | null;
}): QuantitySnapshot {
  const buckets = new Map<string, QuantitySnapshotLine>();

  const pushBucket = (
    subject: string,
    metric: QuantityMetricKind,
    unit: string,
    value: number,
    markupId: string,
  ) => {
    const k = `${subject}::${metric}`;
    const existing = buckets.get(k);
    if (!existing) {
      buckets.set(k, {
        key: k,
        subject,
        metric,
        unit,
        quantity: Number(value.toFixed(4)),
        markupIds: [markupId],
      });
    } else {
      existing.quantity = Number((existing.quantity + value).toFixed(4));
      if (!existing.markupIds.includes(markupId)) existing.markupIds.push(markupId);
    }
  };

  for (const m of opts.markups) {
    const subject = m.subject?.trim() || m.type;
    if (m.type === "count") {
      pushBucket(subject, "count", "ea", 1, m.id);
      continue;
    }
    const anchor = measureAnchor(m);
    const cal = opts.calibration ? resolveCalibration(opts.calibration, m.page ?? 0, anchor ?? undefined) : undefined;
    const meas = computeMeasurement(m, cal);
    if (!meas) continue;
    const unit = cal?.unit ?? "pt";
    if (meas.kind === "length") {
      pushBucket(subject, "length", unit, meas.value, m.id);
      if (typeof m.depth === "number" && m.depth > 0) {
        pushBucket(subject, "wallArea", `sq ${unit}`, meas.value * m.depth, m.id);
      }
    } else if (meas.kind === "area") {
      pushBucket(subject, "area", `sq ${unit}`, meas.value, m.id);
      if (typeof m.depth === "number" && m.depth > 0) {
        pushBucket(subject, "volume", `cu ${unit}`, meas.value * m.depth, m.id);
      }
    }
  }

  return {
    id: opts.id ?? `qsnap-${Date.now().toString(36)}`,
    label: opts.label.trim() || "Quantity Baseline",
    ...(opts.phase ? { phase: opts.phase } : {}),
    reason: opts.reason,
    createdAt: Date.now(),
    lines: [...buckets.values()].sort((a, b) => a.subject.localeCompare(b.subject) || a.metric.localeCompare(b.metric)),
    ...(opts.bidSummary ? { bidSummary: opts.bidSummary } : {}),
  };
}

/**
 * Build a `QuantitySnapshot` baseline from a parsed `.amqty` (`QuantityLinkDocument` v1)
 * file exported from Amalgative Draft or Redline so `computeQuantityDelta` can compare
 * BIM 3D quantities directly against live 2D sheet takeoff markups.
 */
export function quantitySnapshotFromAmqty(
  doc: DraftQuantityLinkDocument,
  opts?: { id?: string; label?: string; phase?: string },
): QuantitySnapshot {
  const buckets = new Map<string, QuantitySnapshotLine>();
  for (const link of doc.links) {
    const subject = link.name.trim() || link.id;
    const metric: QuantityMetricKind =
      link.measure === "length" || link.measure === "area" || link.measure === "volume"
        ? link.measure
        : "count";
    const key = `${subject}::${metric}`;
    const existing = buckets.get(key);
    const qty = Number.isFinite(link.value) ? link.value : 0;
    if (!existing) {
      buckets.set(key, {
        key,
        subject,
        metric,
        unit: link.unit || (metric === "count" ? "ea" : "m"),
        quantity: Number(qty.toFixed(4)),
        markupIds: [],
      });
    } else {
      existing.quantity = Number((existing.quantity + qty).toFixed(4));
    }
  }
  const projectLabel = doc.project.name
    ? `BIM .amqty: ${doc.project.name}${doc.project.number ? ` (${doc.project.number})` : ""}`
    : "BIM .amqty Baseline";
  return {
    id: opts?.id ?? `qsnap-amqty-${Date.now().toString(36)}`,
    label: (opts?.label ?? projectLabel).trim(),
    phase: opts?.phase ?? "BIM (.amqty)",
    reason: "manual",
    createdAt: Date.now(),
    lines: [...buckets.values()].sort((a, b) => a.subject.localeCompare(b.subject) || a.metric.localeCompare(b.metric)),
  };
}

/** Compare a baseline QuantitySnapshot against a live or newer QuantitySnapshot. */
export function computeQuantityDelta(
  baseline: QuantitySnapshot,
  current: QuantitySnapshot,
): QuantityDeltaRow[] {
  const bMap = new Map(baseline.lines.map((l) => [l.key, l]));
  const cMap = new Map(current.lines.map((l) => [l.key, l]));
  const allKeys = new Set([...bMap.keys(), ...cMap.keys()]);
  const rows: QuantityDeltaRow[] = [];

  for (const key of allKeys) {
    const b = bMap.get(key);
    const c = cMap.get(key);
    const beforeQty = b?.quantity ?? 0;
    const afterQty = c?.quantity ?? 0;
    const delta = Number((afterQty - beforeQty).toFixed(4));
    const pctDelta = beforeQty > 0 ? Number((((afterQty - beforeQty) / beforeQty) * 100).toFixed(1)) : null;
    const status: QuantityDeltaRow["status"] =
      !b && c
        ? "added"
        : b && !c
          ? "removed"
          : delta > 0.0001
            ? "increased"
            : delta < -0.0001
              ? "decreased"
              : "unchanged";
    const sample = c ?? b!;
    rows.push({
      key,
      subject: sample.subject,
      metric: sample.metric,
      unit: sample.unit,
      beforeQty,
      afterQty,
      delta,
      pctDelta,
      status,
      markupIds: [...new Set([...(c?.markupIds ?? []), ...(b?.markupIds ?? [])])],
    });
  }

  return rows.sort((a, b) => a.subject.localeCompare(b.subject) || a.metric.localeCompare(b.metric));
}

export interface BidVarianceRow {
  key: string;
  label: string;
  unit: string;
  beforeQty: number;
  afterQty: number;
  qtyDelta: number;
  beforeCost: number;
  afterCost: number;
  costDelta: number;
  pctDelta: number | null;
  status: "added" | "removed" | "increased" | "decreased" | "unchanged";
  markupIds: string[];
}

export interface BidVarianceReport {
  fromLabel: string;
  toLabel: string;
  beforeDirect: number;
  afterDirect: number;
  directDelta: number;
  beforeGrandTotal: number;
  afterGrandTotal: number;
  grandTotalDelta: number;
  grandTotalPctDelta: number | null;
  rows: BidVarianceRow[];
}

/** Compare two revision snapshots (or a baseline vs live) for estimating `$` and `%` deltas. */
export function computeRevisionCostVariance(
  before: QuantitySnapshot,
  after: QuantitySnapshot,
): BidVarianceReport {
  const bBid = before.bidSummary;
  const aBid = after.bidSummary;
  const rows: BidVarianceRow[] = [];

  if (bBid || aBid) {
    const bMap = new Map((bBid?.lines ?? []).map((l) => [l.key, l]));
    const aMap = new Map((aBid?.lines ?? []).map((l) => [l.key, l]));
    const allKeys = new Set([...bMap.keys(), ...aMap.keys()]);
    for (const key of allKeys) {
      const b = bMap.get(key);
      const a = aMap.get(key);
      const beforeQty = b?.quantity ?? 0;
      const afterQty = a?.quantity ?? 0;
      const beforeCost = b?.directCost ?? 0;
      const afterCost = a?.directCost ?? 0;
      const costDelta = Number((afterCost - beforeCost).toFixed(2));
      const qtyDelta = Number((afterQty - beforeQty).toFixed(4));
      const pctDelta = beforeCost > 0 ? Number(((costDelta / beforeCost) * 100).toFixed(1)) : null;
      const status: BidVarianceRow["status"] =
        !b && a
          ? "added"
          : b && !a
            ? "removed"
            : costDelta > 0.005 || qtyDelta > 0.0001
              ? "increased"
              : costDelta < -0.005 || qtyDelta < -0.0001
                ? "decreased"
                : "unchanged";
      const sample = a ?? b!;
      rows.push({
        key,
        label: sample.label,
        unit: sample.unit,
        beforeQty,
        afterQty,
        qtyDelta,
        beforeCost,
        afterCost,
        costDelta,
        pctDelta,
        status,
        markupIds: [...new Set([...(a?.markupIds ?? []), ...(b?.markupIds ?? [])])],
      });
    }
  }

  rows.sort((a, b) => a.label.localeCompare(b.label));
  const beforeDirect = bBid?.directSubtotal ?? 0;
  const afterDirect = aBid?.directSubtotal ?? 0;
  const beforeGrandTotal = bBid?.grandTotal ?? 0;
  const afterGrandTotal = aBid?.grandTotal ?? 0;
  const directDelta = Number((afterDirect - beforeDirect).toFixed(2));
  const grandTotalDelta = Number((afterGrandTotal - beforeGrandTotal).toFixed(2));
  const grandTotalPctDelta =
    beforeGrandTotal > 0 ? Number(((grandTotalDelta / beforeGrandTotal) * 100).toFixed(1)) : null;

  return {
    fromLabel: before.phase ? `${before.phase} (${before.label})` : before.label,
    toLabel: after.phase ? `${after.phase} (${after.label})` : after.label,
    beforeDirect,
    afterDirect,
    directDelta,
    beforeGrandTotal,
    afterGrandTotal,
    grandTotalDelta,
    grandTotalPctDelta,
    rows,
  };
}

const csvEsc = (v: string | number): string => {
  const s = String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function exportRevisionVarianceCsv(report: BidVarianceReport): string {
  const lines = [
    ["From", report.fromLabel, "To", report.toLabel].map(csvEsc).join(","),
    [
      "Line Item",
      "Unit",
      "Before Qty",
      "After Qty",
      "Qty Delta",
      "Before Cost ($)",
      "After Cost ($)",
      "Cost Delta ($)",
      "Cost Delta (%)",
      "Status",
    ]
      .map(csvEsc)
      .join(","),
  ];
  for (const r of report.rows) {
    lines.push(
      [
        r.label,
        r.unit,
        r.beforeQty,
        r.afterQty,
        r.qtyDelta,
        r.beforeCost.toFixed(2),
        r.afterCost.toFixed(2),
        r.costDelta.toFixed(2),
        r.pctDelta === null ? "" : `${r.pctDelta.toFixed(1)}%`,
        r.status,
      ]
        .map(csvEsc)
        .join(","),
    );
  }
  lines.push(
    [
      "Direct Subtotal",
      "",
      "",
      "",
      "",
      report.beforeDirect.toFixed(2),
      report.afterDirect.toFixed(2),
      report.directDelta.toFixed(2),
      "",
      "",
    ]
      .map(csvEsc)
      .join(","),
  );
  lines.push(
    [
      "Grand Total",
      "",
      "",
      "",
      "",
      report.beforeGrandTotal.toFixed(2),
      report.afterGrandTotal.toFixed(2),
      report.grandTotalDelta.toFixed(2),
      report.grandTotalPctDelta === null ? "" : `${report.grandTotalPctDelta.toFixed(1)}%`,
      "",
    ]
      .map(csvEsc)
      .join(","),
  );
  return lines.join("\r\n");
}

export function buildRevisionVarianceXlsxSheets(report: BidVarianceReport): TableXlsxSheet[] {
  return [
    {
      name: "Variance Summary",
      headers: ["Metric", report.fromLabel, report.toLabel, "Delta ($)", "Delta (%)"],
      rows: [
        [
          "Direct Subtotal",
          Number(report.beforeDirect.toFixed(2)),
          Number(report.afterDirect.toFixed(2)),
          report.directDelta,
          report.beforeDirect > 0 ? `${((report.directDelta / report.beforeDirect) * 100).toFixed(1)}%` : "",
        ],
        [
          "Grand Total",
          Number(report.beforeGrandTotal.toFixed(2)),
          Number(report.afterGrandTotal.toFixed(2)),
          report.grandTotalDelta,
          report.grandTotalPctDelta === null ? "" : `${report.grandTotalPctDelta.toFixed(1)}%`,
        ],
      ],
    },
    {
      name: "Variance Lines",
      headers: [
        "Line Item",
        "Unit",
        "Before Qty",
        "After Qty",
        "Qty Delta",
        "Before Cost",
        "After Cost",
        "Cost Delta",
        "Delta %",
        "Status",
      ],
      rows: report.rows.map((r) => [
        r.label,
        r.unit,
        r.beforeQty,
        r.afterQty,
        r.qtyDelta,
        r.beforeCost,
        r.afterCost,
        r.costDelta,
        r.pctDelta === null ? "" : `${r.pctDelta.toFixed(1)}%`,
        r.status,
      ]),
    },
  ];
}
