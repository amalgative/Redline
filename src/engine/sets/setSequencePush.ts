import { appendSequenceTaskRow } from "../../ipc/sequenceClient";
import type { SetBidSummary } from "./setBidSummary";

export interface SetSequenceRowPayload {
  title: string;
  unit: string;
  quantity: number;
  estimatedCost: number;
  kind: "assembly" | "subject" | "total";
}

/**
 * Flatten a {@link SetBidSummary} into Sequence-ready task/cost rows (assembly
 * BOM lines when present, otherwise subject totals, plus one Set Grand Total row).
 */
export function buildSetBidSequenceRows(summary: SetBidSummary): SetSequenceRowPayload[] {
  const rows: SetSequenceRowPayload[] = [];
  if (summary.assemblyBom.length > 0) {
    for (const b of summary.assemblyBom) {
      rows.push({
        title: `${b.assemblyName}: ${b.componentName}`,
        unit: b.unit,
        quantity: b.quantity,
        estimatedCost: b.totalCost,
        kind: "assembly",
      });
    }
  } else {
    for (const s of summary.subjects) {
      const qty = s.totalArea > 0 ? s.totalArea : s.totalLength > 0 ? s.totalLength : s.totalCount || s.markupCount;
      rows.push({
        title: s.subject,
        unit: s.totalArea > 0 ? "SF" : s.totalLength > 0 ? "LF" : "ea",
        quantity: qty,
        estimatedCost: s.estimatedCost,
        kind: "subject",
      });
    }
  }
  rows.push({
    title: `${summary.setName} — Set Bid Total (${summary.sheetCount} sheets)`,
    unit: "LS",
    quantity: summary.sheetCount,
    estimatedCost: summary.totalEstimatedCost,
    kind: "total",
  });
  return rows;
}

/**
 * Push Set-wide Bid Summary rows into an Amalgative Sequence sheet via
 * `sheet.addRow`.
 */
export async function pushSetBidSummaryToSequence(opts: {
  serverUrl: string;
  token: string;
  roomId: string;
  sheetId: string;
  summary: SetBidSummary;
  fetchImpl?: typeof fetch;
}): Promise<{ pushed: number }> {
  const payloads = buildSetBidSequenceRows(opts.summary);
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
        },
      },
      opts.fetchImpl,
    );
    pushed += 1;
  }
  return { pushed };
}
