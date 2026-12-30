import { appendSequenceTaskRow, upsertSequenceGrid } from "../../ipc/sequenceClient";
import { buildRedlineMarkupJumpUrl } from "../measure/sequence5dSync";
import type { SetBidSummary } from "./setBidSummary";

export interface SetSequenceRowPayload {
  rowKey: string;
  title: string;
  unit: string;
  quantity: number;
  estimatedCost: number;
  kind: "assembly" | "subject" | "total";
  redlineUrl?: string;
}

/**
 * Flatten a {@link SetBidSummary} into Sequence-ready task/cost rows (assembly
 * BOM lines when present, otherwise subject totals, plus one Set Grand Total row).
 */
export function buildSetBidSequenceRows(summary: SetBidSummary): SetSequenceRowPayload[] {
  const rows: SetSequenceRowPayload[] = [];
  const firstSheet = summary.sheets[0];
  if (summary.assemblyBom.length > 0) {
    for (const b of summary.assemblyBom) {
      const firstId = b.markupIds[0];
      rows.push({
        rowKey: `asm:${b.assemblyId}:${b.componentId}`,
        title: `${b.assemblyName}: ${b.componentName}`,
        unit: b.unit,
        quantity: b.quantity,
        estimatedCost: b.totalCost,
        kind: "assembly",
        ...(firstId
          ? {
              redlineUrl: buildRedlineMarkupJumpUrl({
                markupId: firstId,
                page: Math.max(0, (firstSheet?.pageNumber ?? 1) - 1),
                docName: firstSheet?.fileName || summary.setName,
              }),
            }
          : {}),
      });
    }
  } else {
    for (const s of summary.subjects) {
      const qty = s.totalArea > 0 ? s.totalArea : s.totalLength > 0 ? s.totalLength : s.totalCount || s.markupCount;
      rows.push({
        rowKey: `subj:${s.subject.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
        title: s.subject,
        unit: s.totalArea > 0 ? "SF" : s.totalLength > 0 ? "LF" : "ea",
        quantity: qty,
        estimatedCost: s.estimatedCost,
        kind: "subject",
      });
    }
  }
  rows.push({
    rowKey: `total:${summary.setName.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
    title: `${summary.setName} — Set Bid Total (${summary.sheetCount} sheets)`,
    unit: "LS",
    quantity: summary.sheetCount,
    estimatedCost: summary.totalEstimatedCost,
    kind: "total",
  });
  return rows;
}

/**
 * Push Set-wide Bid Summary rows into an Amalgative Sequence sheet.
 * When `atomicUpsert` is enabled, pushes all rows in one atomic `sheet.upsertGrid`
 * batch (with automatic fallback to `sheet.addRow` / `sheet.writeCell`).
 */
export async function pushSetBidSummaryToSequence(opts: {
  serverUrl: string;
  token: string;
  roomId: string;
  sheetId: string;
  summary: SetBidSummary;
  atomicUpsert?: boolean;
  fetchImpl?: typeof fetch;
}): Promise<{ pushed: number; mode?: "upsertGrid" | "fallback" }> {
  const payloads = buildSetBidSequenceRows(opts.summary);
  if (opts.atomicUpsert) {
    const res = await upsertSequenceGrid(
      opts.serverUrl,
      opts.token,
      opts.roomId,
      {
        sheetId: opts.sheetId,
        keyColumn: "rowKey",
        columns: [
          { id: "rowKey", name: "Row Key", type: "text", locked: true },
          { id: "name", name: "Scope Item", type: "text" },
          { id: "kind", name: "Kind", type: "text" },
          { id: "quantity", name: "Quantity", type: "number" },
          { id: "unit", name: "Unit", type: "text" },
          { id: "cost", name: "Estimated Cost", type: "currency" },
          { id: "source", name: "Source", type: "text" },
          { id: "redlineUrl", name: "Redline Link", type: "url", locked: true },
        ],
        rows: payloads.map((r) => ({
          rowKey: r.rowKey,
          name: r.title,
          kind: r.kind,
          quantity: r.quantity,
          unit: r.unit,
          cost: r.estimatedCost,
          source: `Redline Set (${r.kind})`,
          redlineUrl: r.redlineUrl ?? "",
        })),
        summary: {
          setName: opts.summary.setName,
          sheetCount: opts.summary.sheetCount,
          totalEstimatedCost: opts.summary.totalEstimatedCost,
        },
      },
      opts.fetchImpl,
    );
    return { pushed: res.upserted, mode: res.mode };
  }

  let pushed = 0;
  for (const row of payloads) {
    await appendSequenceTaskRow(
      opts.serverUrl,
      opts.token,
      {
        roomId: opts.roomId,
        sheetId: opts.sheetId,
        cells: {
          name: row.title,
          unit: row.unit,
          quantity: row.quantity,
          cost: row.estimatedCost,
          source: `Redline Set (${row.kind})`,
          ...(row.redlineUrl ? { redlineUrl: row.redlineUrl } : {}),
        },
      },
      opts.fetchImpl,
    );
    pushed += 1;
  }
  return { pushed };
}
