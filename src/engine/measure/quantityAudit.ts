import { resolveCalibration, type DocCalibration } from "./calibration";
import { computeMeasurement, measureAnchor } from "./measurement";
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
  reason: "manual" | "slip-sheet";
  createdAt: number;
  lines: QuantitySnapshotLine[];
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
  reason: "manual" | "slip-sheet";
  markups: readonly Markup[];
  calibration: DocCalibration | null;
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
    reason: opts.reason,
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
