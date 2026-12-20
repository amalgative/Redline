import type { PunchItem } from "../flags/punchList";
import type { SequenceCellWrite, SequenceSheetSnapshot } from "../../ipc/sequenceClient";
import type { ScheduleStatusDocument, ScheduleStatusEntry } from "./draftBimInterop";

type PunchStatus = PunchItem["punchStatus"];

/** Map a Field Punch status onto a schedule `% Complete` value (`0..100`). */
export function punchStatusToPercent(status: PunchStatus): number {
  switch (status) {
    case "open":
      return 0;
    case "in_progress":
      return 35;
    case "ready_for_review":
      return 75;
    case "verified":
      return 95;
    case "closed":
      return 100;
  }
}

function findColumnIndex(
  snapshot: SequenceSheetSnapshot,
  patterns: readonly RegExp[],
): number {
  for (const pat of patterns) {
    const idx = snapshot.columns.findIndex((c) => pat.test(c.name) || (c.system ? pat.test(c.system) : false));
    if (idx !== -1) return idx;
  }
  return -1;
}

function punchMatchesRow(punch: PunchItem, rowText: string): boolean {
  const normRow = rowText.toLowerCase();
  if (!normRow.trim()) return false;
  const candidates = [punch.number, punch.title, punch.trade]
    .map((s) => (s ?? "").trim().toLowerCase())
    .filter((s) => s.length >= 3);
  return candidates.some((c) => normRow.includes(c));
}

function formatStatusLabel(pct: number): string {
  if (pct >= 100) return "Complete";
  if (pct > 0) return "In Progress";
  return "Not Started";
}

/**
 * Compute Sequence cell updates (`% Complete` / `Progress` and `Status`) from
 * Field Punch items matching rows in a live Sequence sheet snapshot.
 */
export function computeSequenceProgressUpdates(
  punches: readonly PunchItem[],
  snapshot: SequenceSheetSnapshot,
): { writes: SequenceCellWrite[]; matchedCount: number; skippedCount: number } {
  const pctColIdx = findColumnIndex(snapshot, [/%?\s*complete/i, /\bprogress\b/i, /\bpct\b/i]);
  const statusColIdx = findColumnIndex(snapshot, [/\bstatus\b/i, /\bstate\b/i]);
  const nameColIdx = findColumnIndex(snapshot, [/\btask\b/i, /\bname\b/i, /\btitle\b/i, /\bdescription\b/i]);

  if (pctColIdx === -1 && statusColIdx === -1) {
    return { writes: [], matchedCount: 0, skippedCount: punches.length };
  }

  const rowScores = new Map<string, number[]>();
  let matchedCount = 0;
  let skippedCount = 0;

  for (const p of punches) {
    let matchedRowId: string | null = null;
    for (let r = 0; r < snapshot.rows.length; r++) {
      const row = snapshot.rows[r]!;
      const cells = snapshot.grid[r] ?? [];
      const rowText = nameColIdx !== -1 ? `${cells[nameColIdx] ?? ""} ${cells.join(" ")}` : cells.join(" ");
      if (punchMatchesRow(p, rowText)) {
        matchedRowId = row.id;
        break;
      }
    }
    if (!matchedRowId) {
      skippedCount++;
      continue;
    }
    matchedCount++;
    const list = rowScores.get(matchedRowId) ?? [];
    list.push(punchStatusToPercent(p.punchStatus));
    rowScores.set(matchedRowId, list);
  }

  const writes: SequenceCellWrite[] = [];
  for (const [rowId, vals] of rowScores.entries()) {
    const avgPct = Math.round(vals.reduce((a, b) => a + b, 0) / vals.length);
    if (pctColIdx !== -1) {
      writes.push({ rowId, columnId: snapshot.columns[pctColIdx]!.id, value: avgPct });
    }
    if (statusColIdx !== -1) {
      writes.push({ rowId, columnId: snapshot.columns[statusColIdx]!.id, value: formatStatusLabel(avgPct) });
    }
  }

  return { writes, matchedCount, skippedCount };
}

function normalizeIsoDate(raw: string | undefined, fallback: string): string {
  const s = (raw ?? "").trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const ts = Date.parse(s);
  if (!Number.isNaN(ts)) return new Date(ts).toISOString().slice(0, 10);
  return fallback;
}

/**
 * Convert a live Sequence sheet snapshot (optionally overlaid with current Field
 * Punch completion percentages) into a 4D `ScheduleStatusDocument` for the 3D Model panel.
 */
export function sequenceSnapshotTo4DStatusDoc(
  snapshot: SequenceSheetSnapshot,
  punches?: readonly PunchItem[],
): ScheduleStatusDocument {
  const nameColIdx = findColumnIndex(snapshot, [/\btask\b/i, /\bname\b/i, /\btitle\b/i, /\bphase\b/i]);
  const startColIdx = findColumnIndex(snapshot, [/\bstart\b/i]);
  const finishColIdx = findColumnIndex(snapshot, [/\bfinish\b/i, /\bend\b/i, /\bdue\b/i]);
  const pctColIdx = findColumnIndex(snapshot, [/%?\s*complete/i, /\bprogress\b/i, /\bpct\b/i]);
  const statusColIdx = findColumnIndex(snapshot, [/\bstatus\b/i, /\bstate\b/i]);

  const punchByRow = new Map<string, number[]>();
  if (punches && punches.length > 0) {
    for (const p of punches) {
      for (let r = 0; r < snapshot.rows.length; r++) {
        const cells = snapshot.grid[r] ?? [];
        const text = nameColIdx !== -1 ? `${cells[nameColIdx] ?? ""} ${cells.join(" ")}` : cells.join(" ");
        if (punchMatchesRow(p, text)) {
          const rid = snapshot.rows[r]!.id;
          const list = punchByRow.get(rid) ?? [];
          list.push(punchStatusToPercent(p.punchStatus));
          punchByRow.set(rid, list);
          break;
        }
      }
    }
  }

  const today = new Date().toISOString().slice(0, 10);
  const entries: ScheduleStatusEntry[] = [];
  for (let r = 0; r < snapshot.rows.length; r++) {
    const row = snapshot.rows[r]!;
    const cells = snapshot.grid[r] ?? [];
    const label = (nameColIdx !== -1 ? cells[nameColIdx] : cells[0])?.trim() || `Row ${r + 1}`;
    const start = normalizeIsoDate(startColIdx !== -1 ? cells[startColIdx] : undefined, today);
    const finish = normalizeIsoDate(finishColIdx !== -1 ? cells[finishColIdx] : undefined, start);

    const punchVals = punchByRow.get(row.id);
    const rawPct = pctColIdx !== -1 ? parseFloat(cells[pctColIdx] ?? "") : NaN;
    const pct = punchVals
      ? Math.round(punchVals.reduce((a, b) => a + b, 0) / punchVals.length)
      : Number.isFinite(rawPct)
        ? Math.max(0, Math.min(100, rawPct))
        : 0;

    const statusText = (statusColIdx !== -1 ? cells[statusColIdx] : "")?.toLowerCase() ?? "";
    const status: ScheduleStatusEntry["status"] =
      statusText.includes("delay") || statusText.includes("behind")
        ? "delayed"
        : pct >= 100 || statusText.includes("complete") || statusText.includes("done")
          ? "complete"
          : pct > 0 || statusText.includes("progress")
            ? "inProgress"
            : "notStarted";

    entries.push({
      kind: "phase",
      key: label,
      label,
      start,
      finish,
      percentComplete: pct,
      status,
    });
  }

  return {
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    project: { name: snapshot.title || snapshot.sheetId },
    dataDate: today,
    entries,
  };
}
