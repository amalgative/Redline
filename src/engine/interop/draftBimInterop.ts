import type { SequenceUpsertColumnSpec, SequenceUpsertGridOptions } from "../../ipc/sequenceClient";
import type { DocCalibration } from "../measure/calibration";
import { buildRedlineMarkupJumpUrl } from "../measure/sequence5dSync";
import { effectiveMarkupMultiplier } from "../measure/typicalFloorMatrix";
import { extractBimTakeoffItems } from "../model3d/bimTakeoff";
import { flattenNodes, type BimNode } from "../model3d/tree";
import { markupMetricValues } from "../scene/customColumns";
import type { Markup } from "../scene/markup";

export const QUANTITY_LINK_SCHEMA_VERSION = 1;
export const QUANTITY_LINK_MEASURES = ["length", "area", "volume", "count"] as const;
export type QuantityLinkMeasure = (typeof QUANTITY_LINK_MEASURES)[number];

export interface DraftExportedQuantityLink {
  id: string;
  name: string;
  measure: QuantityLinkMeasure;
  value: number;
  unit: string;
  basisText: string;
  elementCount: number;
  phase: string | null;
}

export interface DraftQuantityLinkDocument {
  schemaVersion: 1;
  exportedAt?: string;
  project: { name: string; number: string };
  links: DraftExportedQuantityLink[];
}

export interface ScheduleStatusEntry {
  kind: "phase" | "link";
  key: string;
  label?: string;
  start: string | null;
  finish: string | null;
  actualStart?: string | null;
  actualFinish?: string | null;
  percentComplete?: number | null;
  status?: "notStarted" | "inProgress" | "complete" | "delayed";
}

export interface ScheduleStatusDocument {
  schemaVersion: 1;
  exportedAt?: string;
  project?: { name?: string; number?: string };
  dataDate: string | null;
  entries: ScheduleStatusEntry[];
}

export type ScheduleStatusColorState = "notStarted" | "inProgress" | "complete" | "delayed";

const utf8Enc = new TextEncoder();
const utf8Dec = new TextDecoder("utf-8", { fatal: false });

/** Parse an Amalgative Draft `QuantityLinkDocument` JSON payload exported from BIM Workspace. */
export function parseDraftQuantityLinks(bytes: Uint8Array): DraftQuantityLinkDocument {
  const raw = JSON.parse(utf8Dec.decode(bytes)) as Partial<DraftQuantityLinkDocument>;
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.links)) {
    throw new Error("Invalid Draft QuantityLink JSON: missing 'links' array.");
  }
  const links: DraftExportedQuantityLink[] = [];
  for (const item of raw.links) {
    if (!item || typeof item !== "object") continue;
    const measureRaw = String(item.measure ?? "count").toLowerCase();
    const measure: QuantityLinkMeasure = QUANTITY_LINK_MEASURES.includes(measureRaw as QuantityLinkMeasure)
      ? (measureRaw as QuantityLinkMeasure)
      : "count";
    links.push({
      id: String(item.id || `ql-${links.length + 1}`),
      name: String(item.name || "Draft BIM Item"),
      measure,
      value: Number(item.value ?? 0) || 0,
      unit: String(item.unit || (measure === "count" ? "ea" : "m")),
      basisText: String(item.basisText || ""),
      elementCount: Number(item.elementCount ?? 0) || 0,
      phase: typeof item.phase === "string" && item.phase.trim() ? item.phase : null,
    });
  }
  return {
    schemaVersion: QUANTITY_LINK_SCHEMA_VERSION,
    ...(typeof raw.exportedAt === "string" && raw.exportedAt ? { exportedAt: raw.exportedAt } : {}),
    project: {
      name: String(raw.project?.name || "Draft BIM Project"),
      number: typeof raw.project?.number === "string" ? raw.project.number : "",
    },
    links,
  };
}

/** Export Redline BIM takeoff groups into an Amalgative Draft / Record compatible `.amqty` `QuantityLinkDocument`. */
export function buildDraftQuantityLinks(
  roots: readonly BimNode[],
  projectName: string,
  unitLabel = "m",
  projectNumber = "",
): { bytes: Uint8Array; doc: DraftQuantityLinkDocument } {
  const groups = extractBimTakeoffItems(roots, { unitLabel });
  const links: DraftExportedQuantityLink[] = groups.map((g, idx) => {
    const measure: QuantityLinkMeasure =
      g.totalVolume > 0
        ? "volume"
        : g.totalArea > 0
          ? "area"
          : g.totalLength > 0
            ? "length"
            : "count";
    const value =
      measure === "volume"
        ? g.totalVolume
        : measure === "area"
          ? g.totalArea
          : measure === "length"
            ? g.totalLength
            : g.count;
    const unit =
      measure === "volume"
        ? `${unitLabel}3`
        : measure === "area"
          ? `${unitLabel}2`
          : measure === "length"
            ? unitLabel
            : "ea";
    return {
      id: g.key || `bim-ql-${idx + 1}`,
      name: g.name,
      measure,
      value: Number(value.toFixed(3)),
      unit,
      basisText: measure === "count" ? "" : `${g.count} × ${g.ifcType}${g.material ? ` (${g.material})` : ""}`,
      elementCount: g.count,
      phase: null,
    };
  });
  const doc: DraftQuantityLinkDocument = {
    schemaVersion: QUANTITY_LINK_SCHEMA_VERSION,
    project: { name: projectName || "Redline BIM Export", number: projectNumber },
    links,
  };
  return { bytes: utf8Enc.encode(JSON.stringify(doc, null, 2)), doc };
}

/** Parse a Draft / Sequence `.amsts` 4D schedule status document. */
export function readScheduleStatusDocument(bytes: Uint8Array): ScheduleStatusDocument {
  const raw = JSON.parse(utf8Dec.decode(bytes)) as Partial<ScheduleStatusDocument>;
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.entries)) {
    throw new Error("Invalid .amsts ScheduleStatusDocument: missing 'entries' array.");
  }
  return {
    schemaVersion: 1,
    ...(raw.exportedAt ? { exportedAt: String(raw.exportedAt) } : {}),
    ...(raw.project ? { project: raw.project } : {}),
    dataDate: typeof raw.dataDate === "string" ? raw.dataDate : null,
    entries: raw.entries.map((e) => ({
      kind: e.kind === "link" ? "link" : "phase",
      key: String(e.key || ""),
      ...(e.label ? { label: String(e.label) } : {}),
      start: typeof e.start === "string" ? e.start : null,
      finish: typeof e.finish === "string" ? e.finish : null,
      actualStart: typeof e.actualStart === "string" ? e.actualStart : null,
      actualFinish: typeof e.actualFinish === "string" ? e.actualFinish : null,
      percentComplete: typeof e.percentComplete === "number" ? e.percentComplete : null,
      ...(e.status ? { status: e.status } : {}),
    })),
  };
}

/** Resolve 4D activity status at an ISO YYYY-MM-DD scrubber date (aligned with Draft's statusAt). */
export function statusAt(
  entry: ScheduleStatusEntry,
  dateIso: string,
  dataDate: string | null = null,
): ScheduleStatusColorState {
  if (entry.actualFinish && entry.actualFinish <= dateIso) return "complete";
  const pct = entry.percentComplete ?? null;
  if (pct !== null && pct >= 100 && (!entry.finish || entry.finish <= dateIso)) return "complete";
  const start = entry.actualStart || entry.start;
  const finish = entry.finish;
  if (finish && finish < dateIso && (!entry.actualFinish || entry.actualFinish > dateIso) && (!dataDate || finish <= dataDate)) {
    return "delayed";
  }
  if (entry.status === "delayed" && finish && dateIso >= finish) return "delayed";
  if (start && dateIso < start) return "notStarted";
  if (finish && dateIso >= finish && (!entry.status || entry.status === "complete")) return "complete";
  if (start && dateIso >= start) return "inProgress";
  return entry.status ?? "notStarted";
}

/** Extract sorted distinct ISO dates / min..max date range from a 4D schedule document. */
export function scheduleDateRange(doc: ScheduleStatusDocument): { minDate: string; maxDate: string; dates: string[] } {
  const all = new Set<string>();
  for (const e of doc.entries) {
    if (e.start) all.add(e.start.slice(0, 10));
    if (e.finish) all.add(e.finish.slice(0, 10));
    if (e.actualStart) all.add(e.actualStart.slice(0, 10));
    if (e.actualFinish) all.add(e.actualFinish.slice(0, 10));
  }
  if (doc.dataDate) all.add(doc.dataDate.slice(0, 10));
  const sorted = [...all].filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
  if (sorted.length === 0) {
    const today = new Date().toISOString().slice(0, 10);
    return { minDate: today, maxDate: today, dates: [today] };
  }
  return { minDate: sorted[0]!, maxDate: sorted[sorted.length - 1]!, dates: sorted };
}

const STATUS_RGB: Record<ScheduleStatusColorState, [number, number, number]> = {
  notStarted: [0.39, 0.45, 0.55], // muted slate
  inProgress: [0.96, 0.62, 0.04], // amber
  complete: [0.09, 0.64, 0.29],   // emerald green
  delayed: [0.86, 0.15, 0.15],    // alert red
};

/** Resolve per-node RGB override colors for a given 4D scrubber date across loaded BIM nodes. */
export function resolveNode4DColors(
  roots: readonly BimNode[],
  doc: ScheduleStatusDocument,
  dateIso: string,
): Map<string, [number, number, number]> {
  const byKey = new Map<string, ScheduleStatusColorState>();
  for (const e of doc.entries) {
    const st = statusAt(e, dateIso, doc.dataDate);
    byKey.set(e.key.trim().toLowerCase(), st);
    if (e.label) byKey.set(e.label.trim().toLowerCase(), st);
  }
  const out = new Map<string, [number, number, number]>();
  for (const row of flattenNodes(roots)) {
    const n = row.node;
    const candidates = [
      String(n.properties.Phase ?? ""),
      String(n.properties.phase ?? ""),
      String(n.properties.ObjectType ?? ""),
      n.label,
    ]
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    let matched: ScheduleStatusColorState | undefined;
    for (const c of candidates) {
      if (byKey.has(c)) {
        matched = byKey.get(c);
        break;
      }
    }
    if (!matched && byKey.size > 0) matched = "notStarted";
    if (matched) out.set(n.id, STATUS_RGB[matched]);
  }
  return out;
}

export type DraftQuantityDriftStatus = "synced" | "drifted" | "orphaned" | "unlinked";

export interface DraftQuantityDriftRow {
  linkId: string;
  name: string;
  measure: QuantityLinkMeasure;
  bimValue: number;
  bimUnit: string;
  redlineValue: number;
  driftPct: number;
  status: DraftQuantityDriftStatus;
  matchedMarkupIds: string[];
  firstPage: number;
}

export interface DraftQuantityDriftReport {
  projectName: string;
  tolerancePct: number;
  rows: DraftQuantityDriftRow[];
  syncedCount: number;
  driftedCount: number;
  orphanedCount: number;
  unlinkedCount: number;
}

function normTokens(s: string): string[] {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter((w) => w.length >= 2);
}

function measureValueForLink(
  m: Markup,
  measure: QuantityLinkMeasure,
  cal: DocCalibration | null,
): number {
  const mult = effectiveMarkupMultiplier(m);
  const vars = markupMetricValues(m, cal);
  switch (measure) {
    case "area":
      return (vars.area || 0) * mult;
    case "length":
      return (vars.length || 0) * mult;
    case "volume":
      return (vars.volume || 0) * mult;
    case "count":
      return 1 * mult;
  }
}

function isMeasureCompatible(m: Markup, measure: QuantityLinkMeasure): boolean {
  if (measure === "area") return m.type === "area";
  if (measure === "length") return m.type === "length" || m.type === "polylength";
  if (measure === "volume") return m.type === "area" || m.type === "polylength";
  return m.type === "count";
}

function findMatchingMarkupsForDraftLink(
  link: DraftExportedQuantityLink,
  markups: readonly Markup[],
): { markups: Markup[]; explicit: boolean } {
  const explicit = markups.filter(
    (m) =>
      m.custom?.draftLinkId === link.id ||
      m.custom?.bimElementId === link.id,
  );
  if (explicit.length > 0) return { markups: explicit, explicit: true };

  const linkToks = new Set(normTokens(link.name));
  if (linkToks.size === 0) return { markups: [], explicit: false };

  const fuzzy = markups.filter((m) => {
    if (!isMeasureCompatible(m, link.measure)) return false;
    const mToks = normTokens(`${m.subject ?? ""} ${m.comments ?? ""}`);
    let hits = 0;
    for (const t of mToks) {
      if (linkToks.has(t)) hits++;
    }
    return hits >= 1;
  });
  return { markups: fuzzy, explicit: false };
}

/**
 * Reconcile an Amalgative Draft `.amqty` BIM QuantityLinkDocument against live
 * Redline 2D takeoff markups — flagging synced, drifted (`>tolerancePct`),
 * orphaned (missing 2D markups), and unlinked (fuzzy-matched) items.
 */
export function reconcileDraftQuantityLinksWithMarkups(
  doc: DraftQuantityLinkDocument,
  markups: readonly Markup[],
  calibration: DocCalibration | null,
  tolerancePct = 10,
): DraftQuantityDriftReport {
  const rows: DraftQuantityDriftRow[] = [];
  let syncedCount = 0;
  let driftedCount = 0;
  let orphanedCount = 0;
  let unlinkedCount = 0;

  for (const link of doc.links) {
    const match = findMatchingMarkupsForDraftLink(link, markups);
    if (match.markups.length === 0) {
      orphanedCount++;
      rows.push({
        linkId: link.id,
        name: link.name,
        measure: link.measure,
        bimValue: link.value,
        bimUnit: link.unit,
        redlineValue: 0,
        driftPct: 100,
        status: "orphaned",
        matchedMarkupIds: [],
        firstPage: 0,
      });
      continue;
    }

    const redlineVal =
      Math.round(
        match.markups.reduce(
          (acc, m) => acc + measureValueForLink(m, link.measure, calibration),
          0,
        ) * 100,
      ) / 100;
    const denom = Math.max(Math.abs(link.value), 1e-6);
    const driftPct = Math.round((Math.abs(redlineVal - link.value) / denom) * 1000) / 10;

    let status: DraftQuantityDriftStatus;
    if (!match.explicit) {
      status = "unlinked";
      unlinkedCount++;
    } else if (driftPct > tolerancePct) {
      status = "drifted";
      driftedCount++;
    } else {
      status = "synced";
      syncedCount++;
    }

    rows.push({
      linkId: link.id,
      name: link.name,
      measure: link.measure,
      bimValue: link.value,
      bimUnit: link.unit,
      redlineValue: redlineVal,
      driftPct,
      status,
      matchedMarkupIds: match.markups.map((m) => m.id),
      firstPage: match.markups[0]!.page ?? 0,
    });
  }

  return {
    projectName: doc.project.name,
    tolerancePct,
    rows,
    syncedCount,
    driftedCount,
    orphanedCount,
    unlinkedCount,
  };
}

/**
 * 1-click Re-Anchor: bind fuzzy-matched 2D markups to Draft `.amqty` link IDs
 * (`custom.draftLinkId`, `custom.bimQuantity`, `custom.bimUnit`) undoably.
 */
export function reanchorDraftQuantityLinksToMarkups(
  doc: DraftQuantityLinkDocument,
  markups: readonly Markup[],
  calibration: DocCalibration | null,
): { before: Markup[]; after: Markup[]; linkedCount: number } {
  const report = reconcileDraftQuantityLinksWithMarkups(doc, markups, calibration);
  const byId = new Map(markups.map((m) => [m.id, m]));
  const seen = new Set<string>();
  const before: Markup[] = [];
  const after: Markup[] = [];

  for (const row of report.rows) {
    for (const mId of row.matchedMarkupIds) {
      if (seen.has(mId)) continue;
      const m = byId.get(mId);
      if (!m) continue;
      if (
        m.custom?.draftLinkId === row.linkId &&
        m.custom?.bimQuantity === String(row.bimValue)
      ) {
        continue;
      }
      seen.add(mId);
      before.push(m);
      after.push({
        ...m,
        custom: {
          ...(m.custom ?? {}),
          draftLinkId: row.linkId,
          bimElementId: row.linkId,
          bimQuantity: String(row.bimValue),
          bimUnit: row.bimUnit,
        },
      });
    }
  }

  return { before, after, linkedCount: after.length };
}

/**
 * Build a dual-key (`elementId` + `markupId` + 1-based `redlineUrl`) Sequence
 * `sheet.upsertGrid` payload for Draft/Sequence `DATALINK` workbooks.
 */
export function buildDraftDatalinkSequenceUpsertPayload(
  report: DraftQuantityDriftReport,
  docName?: string,
  sheetId = "draft-datalink",
): SequenceUpsertGridOptions {
  const columns: SequenceUpsertColumnSpec[] = [
    { id: "elementId", name: "Element / Link ID", type: "text", locked: true },
    { id: "name", name: "BIM Item", type: "text", locked: true },
    { id: "measure", name: "Measure", type: "text", locked: true },
    { id: "bimValue", name: "Draft BIM Qty", type: "number" },
    { id: "redlineValue", name: "Redline 2D Qty", type: "number" },
    { id: "driftPct", name: "Drift %", type: "percent" },
    { id: "status", name: "Link Status", type: "text" },
    { id: "markupId", name: "Markup ID", type: "text", locked: true },
    { id: "redlineUrl", name: "Redline Link", type: "url", locked: true },
  ];

  const rows = report.rows.map((r) => {
    const firstId = r.matchedMarkupIds[0] ?? "";
    const redlineUrl = firstId
      ? buildRedlineMarkupJumpUrl({ markupId: firstId, page: r.firstPage, docName })
      : "";
    return {
      elementId: r.linkId,
      name: r.name,
      measure: r.measure,
      bimValue: r.bimValue,
      redlineValue: r.redlineValue,
      driftPct: r.driftPct,
      status: r.status,
      markupId: firstId,
      redlineUrl,
    };
  });

  return {
    sheetId: sheetId.trim() || "draft-datalink",
    keyColumn: "elementId",
    columns,
    rows,
    summary: {
      projectName: report.projectName,
      syncedCount: report.syncedCount,
      driftedCount: report.driftedCount,
      orphanedCount: report.orphanedCount,
    },
  };
}
