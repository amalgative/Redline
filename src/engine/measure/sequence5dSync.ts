import type {
  SequenceSheetSnapshot,
  SequenceUpsertColumnSpec,
  SequenceUpsertGridOptions,
} from "../../ipc/sequenceClient";
import type { Markup } from "../scene/markup";
import type { AiaG703Schedule, ProgressOverride } from "./bidWorkbook5d";
import type { BidLevelingMatrix, SubcontractorQuote, SubQuoteLine } from "./bidLeveling";
import type { UnitRateEntry, UnitRatePack } from "./unitRates";

/**
 * Build a 1-based `amalgative-redline://` deep link back to a specific markup
 * and sheet page so Sequence / Draft rows retain live cross-app provenance.
 */
export function buildRedlineMarkupJumpUrl(opts: {
  markupId: string;
  page: number;
  docName?: string;
}): string {
  const params = new URLSearchParams();
  params.set("markupId", opts.markupId);
  params.set("page", String(Math.max(1, Math.floor(opts.page) + 1)));
  if (opts.docName && opts.docName.trim()) {
    params.set("doc", opts.docName.trim());
  }
  return `amalgative-redline://punch?${params.toString()}`;
}

function findRepresentativeMarkupForCsi(
  markups: readonly Markup[],
  csiCode: string,
): Markup | undefined {
  const div = /(\d{2})/.exec(csiCode)?.[1] ?? "";
  if (!div) return markups[0];
  return (
    markups.find((m) => {
      const csi = typeof m.custom?.csiDivision === "string" ? m.custom.csiDivision : "";
      if (csi.startsWith(div)) return true;
      return (m.subject ?? "").trim().startsWith(div);
    }) ?? markups[0]
  );
}

/**
 * Build an atomic `sheet.upsertGrid` payload pushing Redline's 5D AIA G702/G703
 * Schedule of Values (with Cost Split, Field Progress % Complete, Stored
 * Materials, and 1-based `amalgative-redline://` provenance jump URLs) into Sequence.
 */
export function buildSequenceSovUpsertPayload(
  schedule: AiaG703Schedule,
  markups: readonly Markup[],
  opts: {
    sheetId?: string;
    docName?: string;
    alternates?: readonly { name: string; kind: "add" | "deduct"; grandTotal: number }[];
  } = {},
): SequenceUpsertGridOptions {
  const columns: SequenceUpsertColumnSpec[] = [
    { id: "itemKey", name: "Item Key", type: "text", locked: true },
    { id: "itemNo", name: "Item No", type: "text", locked: true },
    { id: "csiCode", name: "CSI Code", type: "text", locked: true },
    { id: "description", name: "Description of Work", type: "text" },
    { id: "scheduledValue", name: "Scheduled Value", type: "currency" },
    { id: "laborCost", name: "Labor", type: "currency" },
    { id: "materialCost", name: "Material", type: "currency" },
    { id: "equipmentCost", name: "Equipment", type: "currency" },
    { id: "subCost", name: "Subcontract", type: "currency" },
    { id: "percentComplete", name: "% Complete", type: "percent" },
    { id: "workCompleted", name: "Work Completed", type: "currency" },
    { id: "storedMaterials", name: "Stored Materials", type: "currency" },
    { id: "balanceToFinish", name: "Balance to Finish", type: "currency" },
    { id: "retainage", name: "Retainage", type: "currency" },
    { id: "markupId", name: "Markup ID", type: "text", locked: true },
    { id: "redlineUrl", name: "Redline Link", type: "url", locked: true },
  ];

  const rows: Record<string, string | number | boolean | null>[] = schedule.rows.map((r) => {
    const rep = findRepresentativeMarkupForCsi(markups, r.csiCode);
    const markupId = rep?.id ?? "";
    const redlineUrl = rep
      ? buildRedlineMarkupJumpUrl({ markupId: rep.id, page: rep.page ?? 0, docName: opts.docName })
      : "";
    return {
      itemKey: `${r.csiCode.replace(/\s+/g, "")}:${r.itemNo}`,
      itemNo: r.itemNo,
      csiCode: r.csiCode,
      description: r.description,
      scheduledValue: r.scheduledValue,
      laborCost: r.laborCost,
      materialCost: r.materialCost,
      equipmentCost: r.equipmentCost,
      subCost: r.subCost,
      percentComplete: r.percentComplete,
      workCompleted: r.workCompleted,
      storedMaterials: r.storedMaterials,
      balanceToFinish: r.balanceToFinish,
      retainage: r.retainage,
      markupId,
      redlineUrl,
    };
  });

  const summary: Record<string, string | number | boolean> = {
    projectTitle: schedule.projectTitle,
    retainagePct: schedule.retainagePct,
    regionalFactor: schedule.regionalFactor,
    totalScheduledValue: schedule.totalScheduledValue,
    totalWorkCompleted: schedule.totalWorkCompleted,
    totalStoredMaterials: schedule.totalStoredMaterials,
    totalBalanceToFinish: schedule.totalBalanceToFinish,
    totalRetainage: schedule.totalRetainage,
  };
  if (opts.alternates && opts.alternates.length > 0) {
    let altDelta = 0;
    opts.alternates.slice(0, 8).forEach((alt, i) => {
      const signed = alt.kind === "deduct" ? -Math.abs(alt.grandTotal) : Math.abs(alt.grandTotal);
      altDelta += signed;
      summary[`alt_${i + 1}_name`] = alt.name;
      summary[`alt_${i + 1}_amount`] = Math.round(signed * 100) / 100;
      summary[`alt_${i + 1}_enabled`] = true;
    });
    summary.netAdjustedBidTotal = Math.round((schedule.totalScheduledValue + altDelta) * 100) / 100;
  }

  return {
    sheetId: opts.sheetId?.trim() || "sov-5d",
    keyColumn: "itemKey",
    columns,
    rows,
    summary,
  };
}

/**
 * Build an atomic `sheet.upsertGrid` payload pushing Redline's Subcontractor
 * Bid-Leveling Matrix (baseline + per-bidder quoted/plugged values & variance
 * status) into Sequence for collaborative bid-day award decisions.
 */
export function buildSequenceBidLevelingUpsertPayload(
  matrix: BidLevelingMatrix,
  opts: { sheetId?: string; docName?: string } = {},
): SequenceUpsertGridOptions {
  const columns: SequenceUpsertColumnSpec[] = [
    { id: "csiCode", name: "CSI Code", type: "text", locked: true },
    { id: "description", name: "Scope Description", type: "text", locked: true },
    { id: "baselineAmount", name: "Redline Baseline", type: "currency", locked: true },
  ];

  const bidderKeys = matrix.bidders.map((b, idx) => ({
    bidderId: b.bidderId,
    bidderName: b.bidderName,
    colKey: `bidder_${idx + 1}`,
    statusKey: `bidder_${idx + 1}_status`,
  }));

  for (const bk of bidderKeys) {
    columns.push({ id: bk.colKey, name: bk.bidderName, type: "currency" });
    columns.push({ id: bk.statusKey, name: `${bk.bidderName} Status`, type: "text" });
  }

  const rows: Record<string, string | number | boolean | null>[] = matrix.rows.map((row) => {
    const rec: Record<string, string | number | boolean | null> = {
      csiCode: row.csiCode,
      description: row.description,
      baselineAmount: row.baselineAmount,
    };
    for (const bk of bidderKeys) {
      const cell = row.cells.find((c) => c.bidderId === bk.bidderId);
      rec[bk.colKey] = cell ? cell.pluggedAmount : row.baselineAmount;
      rec[bk.statusKey] = cell ? cell.status : "scope-gap";
    }
    return rec;
  });

  return {
    sheetId: opts.sheetId?.trim() || "bid-leveling",
    keyColumn: "csiCode",
    columns,
    rows,
    summary: {
      projectTitle: matrix.projectTitle,
      baselineTotal: matrix.baselineTotal,
      apparentLowBidder: matrix.apparentLowBidder ?? "",
      outlierThresholdPct: matrix.outlierThresholdPct,
      ...(opts.docName ? { sourceDoc: opts.docName } : {}),
    },
  };
}

function parseNum(raw: string | number | boolean | null | undefined): number {
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : NaN;
  if (typeof raw !== "string") return NaN;
  const cleaned = raw.replace(/[$,%\s,]/g, "").replace(/^\((.+)\)$/, "-$1");
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : NaN;
}

/**
 * Parse a shared Sequence `Rate Book` sheet snapshot into a Redline
 * `UnitRatePack` suitable for `applyUnitRatesToAssemblies`. Prefers typed
 * numeric `cellMeta.rawValue` when present, falling back to parsed display text.
 */
export function extractUnitRatePackFromSequenceSnapshot(
  snapshot: SequenceSheetSnapshot,
  packName?: string,
): UnitRatePack {
  const hasHeader = snapshot.columns.length > 0 && snapshot.grid.length > snapshot.rows.length;
  const dataOffset = hasHeader ? 1 : 0;

  const findCol = (rx: RegExp) =>
    snapshot.columns.findIndex((c) => rx.test(c.name) || rx.test(c.id));

  const asmCol = findCol(/\b(assembly|assemblyid|csi|code|item)\b/i);
  const compCol = findCol(/\b(component|componentid|material|subitem)\b/i);
  const rateCol = findCol(/\b(unit\s*cost|unit\s*price|unitcost|unitprice|rate)\b/i);
  const laborCol = findCol(/\b(labor|laborcost)\b/i);
  const matCol = findCol(/\b(material\s*cost|materialcost|matcost)\b/i);
  const equipCol = findCol(/\b(equipment|equipcost)\b/i);
  const subCol = findCol(/\b(sub|subcost|subcontract)\b/i);
  const unitCol = findCol(/\b(unit|uom)\b/i);

  const readCell = (rowIdx: number, colIdx: number): string | number | boolean | null => {
    if (colIdx < 0) return null;
    const row = snapshot.rows[rowIdx];
    const col = snapshot.columns[colIdx];
    if (row && col && snapshot.cellMeta) {
      const meta = snapshot.cellMeta[`${row.id}::${col.id}`];
      if (meta && meta.rawValue !== undefined) return meta.rawValue;
    }
    return snapshot.grid[dataOffset + rowIdx]?.[colIdx] ?? "";
  };

  const rates: UnitRateEntry[] = [];
  for (let i = 0; i < snapshot.rows.length; i++) {
    const asmRaw = String(readCell(i, asmCol >= 0 ? asmCol : 0) ?? "").trim();
    if (!asmRaw) continue;
    const compRaw = compCol >= 0 ? String(readCell(i, compCol) ?? "").trim() : "";

    const laborCost = laborCol >= 0 ? parseNum(readCell(i, laborCol)) : NaN;
    const materialCost = matCol >= 0 ? parseNum(readCell(i, matCol)) : NaN;
    const equipmentCost = equipCol >= 0 ? parseNum(readCell(i, equipCol)) : NaN;
    const subCost = subCol >= 0 ? parseNum(readCell(i, subCol)) : NaN;

    let unitCost = parseNum(readCell(i, rateCol));
    if (!Number.isFinite(unitCost)) {
      const parts = [laborCost, materialCost, equipmentCost, subCost].filter((n) => Number.isFinite(n));
      if (parts.length > 0) {
        unitCost = parts.reduce((acc, n) => acc + n, 0);
      }
    }
    if (!Number.isFinite(unitCost) || unitCost < 0) continue;

    const unit = unitCol >= 0 ? String(readCell(i, unitCol) ?? "").trim() || undefined : undefined;
    rates.push({
      assemblyId: asmRaw,
      componentId: compRaw || asmRaw,
      unitCost: Math.round(unitCost * 10000) / 10000,
      ...(unit ? { label: unit } : {}),
      ...(Number.isFinite(laborCost) ? { laborCost } : {}),
      ...(Number.isFinite(materialCost) ? { materialCost } : {}),
      ...(Number.isFinite(equipmentCost) ? { equipmentCost } : {}),
      ...(Number.isFinite(subCost) ? { subCost } : {}),
    });
  }

  return {
    format: "amalgative-unit-rates",
    version: 1,
    name: packName || snapshot.title || `Sequence Rate Book (${snapshot.sheetId})`,
    currency: "USD",
    updatedAt: Date.now(),
    rates,
  };
}

export interface SequencePayAppPullRow {
  rowId: string;
  markupId?: string;
  csiCode: string;
  percentComplete: number;
  workCompleted: number;
  storedMaterials: number;
}

export interface SequencePayAppPullResult {
  rows: SequencePayAppPullRow[];
  markupUpdates: { before: Markup; after: Markup }[];
  progressByKey: Record<string, ProgressOverride>;
  rolledForward: boolean;
}

export interface SequenceAwardPullLine {
  csiCode: string;
  description: string;
  awardedBidder: string;
  awardedAmount: number;
}

export interface SequenceAwardPullResult {
  awards: SequenceAwardPullLine[];
  quotes: SubcontractorQuote[];
  markupUpdates: { before: Markup; after: Markup }[];
  totalAwarded: number;
}

function readSnapshotCell(
  snapshot: SequenceSheetSnapshot,
  dataOffset: number,
  rowIdx: number,
  colIdx: number,
): string | number | boolean | null {
  if (colIdx < 0) return null;
  const row = snapshot.rows[rowIdx];
  const col = snapshot.columns[colIdx];
  if (row && col && snapshot.cellMeta) {
    const meta = snapshot.cellMeta[`${row.id}::${col.id}`];
    if (meta && meta.rawValue !== undefined) return meta.rawValue;
  }
  return snapshot.grid[dataOffset + rowIdx]?.[colIdx] ?? "";
}

/**
 * Pull approved Pay-App progress from a live Sequence SOV sheet back into
 * Redline markups — rolling approved `workCompleted` forward into
 * `custom.previousCompleted` for the next billing period and syncing
 * `percentComplete` + `storedMaterials`.
 */
export function extractPayAppRollForwardFromSequenceSnapshot(
  snapshot: SequenceSheetSnapshot,
  markups: readonly Markup[],
  opts: { rollForwardPeriod?: boolean } = {},
): SequencePayAppPullResult {
  const rollForward = opts.rollForwardPeriod !== false;
  const hasHeader = snapshot.columns.length > 0 && snapshot.grid.length > snapshot.rows.length;
  const dataOffset = hasHeader ? 1 : 0;

  const findCol = (rx: RegExp) =>
    snapshot.columns.findIndex((c) => rx.test(c.name) || rx.test(c.id));

  const mkCol = findCol(/\b(markupid|markup\s*id)\b/i);
  const csiCol = findCol(/\b(csi|csicode|csi\s*code|division)\b/i);
  const pctCol = findCol(/(%\s*complete|percent\s*complete|percentcomplete)/i);
  const workCol = findCol(/\b(work\s*completed|workcompleted|completed\s*to\s*date)\b/i);
  const storedCol = findCol(/\b(stored\s*materials|storedmaterials)\b/i);

  const byId = new Map(markups.map((m) => [m.id, m]));
  const updatedIds = new Set<string>();
  const rows: SequencePayAppPullRow[] = [];
  const markupUpdates: { before: Markup; after: Markup }[] = [];
  const progressByKey: Record<string, ProgressOverride> = {};

  for (let i = 0; i < snapshot.rows.length; i++) {
    const rowId = snapshot.rows[i]!.id;
    const mkId = mkCol >= 0 ? String(readSnapshotCell(snapshot, dataOffset, i, mkCol) ?? "").trim() : "";
    const csiRaw = csiCol >= 0 ? String(readSnapshotCell(snapshot, dataOffset, i, csiCol) ?? "").trim() : "";
    const pctNum = parseNum(readSnapshotCell(snapshot, dataOffset, i, pctCol));
    const workNum = parseNum(readSnapshotCell(snapshot, dataOffset, i, workCol));
    const storedNum = parseNum(readSnapshotCell(snapshot, dataOffset, i, storedCol));

    const pct = Number.isFinite(pctNum) ? Math.max(0, Math.min(100, pctNum)) : 0;
    const work = Number.isFinite(workNum) ? Math.max(0, Math.round(workNum * 100) / 100) : 0;
    const stored = Number.isFinite(storedNum) ? Math.max(0, Math.round(storedNum * 100) / 100) : 0;

    if (!mkId && !csiRaw) continue;
    rows.push({
      rowId,
      ...(mkId ? { markupId: mkId } : {}),
      csiCode: csiRaw,
      percentComplete: pct,
      workCompleted: work,
      storedMaterials: stored,
    });

    const div = /(\d{2})/.exec(csiRaw)?.[1] ?? "";
    if (div) {
      progressByKey[`csi:${div}`] = {
        percentComplete: pct,
        storedMaterials: stored,
        ...(rollForward ? { previousCompleted: work } : {}),
      };
    }

    const targets: Markup[] = [];
    if (mkId && byId.has(mkId)) {
      targets.push(byId.get(mkId)!);
    } else if (div) {
      for (const m of markups) {
        const mDiv =
          typeof m.custom?.csiDivision === "string"
            ? m.custom.csiDivision
            : /(\d{2})/.exec(m.subject ?? "")?.[1] ?? "";
        if (mDiv.startsWith(div)) targets.push(m);
      }
    }

    for (const before of targets) {
      if (updatedIds.has(before.id)) continue;
      updatedIds.add(before.id);
      const after: Markup = {
        ...before,
        status: pct >= 100 ? "Completed" : pct > 0 ? "In Progress" : before.status,
        custom: {
          ...(before.custom ?? {}),
          percentComplete: String(pct),
          storedMaterials: String(stored),
          ...(rollForward ? { previousCompleted: String(work) } : {}),
          ...(div && !before.custom?.csiDivision ? { csiDivision: div } : {}),
        },
      };
      markupUpdates.push({ before, after });
    }
  }

  return { rows, markupUpdates, progressByKey, rolledForward: rollForward };
}

/**
 * Pull leveled subcontractor quotes and winning bidder awards from a live
 * Sequence Bid-Leveling sheet back into Redline.
 */
export function extractAwardedSubQuotesFromSequenceSnapshot(
  snapshot: SequenceSheetSnapshot,
  markups: readonly Markup[] = [],
): SequenceAwardPullResult {
  const hasHeader = snapshot.columns.length > 0 && snapshot.grid.length > snapshot.rows.length;
  const dataOffset = hasHeader ? 1 : 0;

  const findCol = (rx: RegExp) =>
    snapshot.columns.findIndex((c) => rx.test(c.name) || rx.test(c.id));

  const csiCol = findCol(/\b(csi|csicode|csi\s*code|division)\b/i);
  const descCol = findCol(/\b(desc|description|scope|item)\b/i);
  const awardBidderCol = findCol(/\b(awarded\s*bidder|winner|selected\s*bidder|awarded)\b/i);
  const awardAmtCol = findCol(/\b(awarded\s*amount|award\s*price|contract\s*amount)\b/i);

  const ignoredCols = new Set(
    [csiCol, descCol, awardBidderCol, awardAmtCol].filter((idx) => idx >= 0),
  );
  const bidderCols: { idx: number; name: string }[] = [];
  snapshot.columns.forEach((c, idx) => {
    if (ignoredCols.has(idx)) return;
    if (/status|baseline|redline|variance|spread|itemkey|item\s*key/i.test(c.name) || /status|baseline/i.test(c.id)) {
      return;
    }
    bidderCols.push({ idx, name: c.name.trim() || c.id });
  });

  const summaryWinner =
    typeof snapshot.summary?.apparentLowBidder === "string"
      ? snapshot.summary.apparentLowBidder.trim()
      : "";

  const linesByBidder = new Map<string, SubQuoteLine[]>();
  const awards: SequenceAwardPullLine[] = [];
  let totalAwarded = 0;

  for (let i = 0; i < snapshot.rows.length; i++) {
    const csiCode = csiCol >= 0 ? String(readSnapshotCell(snapshot, dataOffset, i, csiCol) ?? "").trim() : "";
    const description = descCol >= 0 ? String(readSnapshotCell(snapshot, dataOffset, i, descCol) ?? "").trim() : csiCode;
    if (!csiCode && !description) continue;

    let bestBidder = awardBidderCol >= 0
      ? String(readSnapshotCell(snapshot, dataOffset, i, awardBidderCol) ?? "").trim()
      : "";
    let awardedAmt = awardAmtCol >= 0 ? parseNum(readSnapshotCell(snapshot, dataOffset, i, awardAmtCol)) : NaN;

    let lowBidder = "";
    let lowAmt = Infinity;

    for (const bc of bidderCols) {
      const amt = parseNum(readSnapshotCell(snapshot, dataOffset, i, bc.idx));
      if (!Number.isFinite(amt) || amt <= 0) continue;
      const arr = linesByBidder.get(bc.name) ?? [];
      arr.push({ csiCode, description, amount: Math.round(amt * 100) / 100 });
      linesByBidder.set(bc.name, arr);

      if (bestBidder && bc.name.toLowerCase() === bestBidder.toLowerCase() && !Number.isFinite(awardedAmt)) {
        awardedAmt = amt;
      }
      if (summaryWinner && bc.name.toLowerCase() === summaryWinner.toLowerCase() && !bestBidder) {
        bestBidder = bc.name;
        if (!Number.isFinite(awardedAmt)) awardedAmt = amt;
      }
      if (amt < lowAmt) {
        lowAmt = amt;
        lowBidder = bc.name;
      }
    }

    if (!bestBidder && lowBidder) bestBidder = lowBidder;
    if (!Number.isFinite(awardedAmt) && Number.isFinite(lowAmt)) awardedAmt = lowAmt;

    if (bestBidder && Number.isFinite(awardedAmt) && awardedAmt > 0) {
      const cleanAmt = Math.round(awardedAmt * 100) / 100;
      awards.push({ csiCode, description, awardedBidder: bestBidder, awardedAmount: cleanAmt });
      totalAwarded = Math.round((totalAwarded + cleanAmt) * 100) / 100;
    }
  }

  const today = new Date().toISOString().slice(0, 10);
  const quotes: SubcontractorQuote[] = [];
  let qIdx = 1;
  for (const [bidderName, lines] of linesByBidder.entries()) {
    if (lines.length === 0) continue;
    const rawTotal = Math.round(lines.reduce((acc, l) => acc + l.amount, 0) * 100) / 100;
    quotes.push({
      id: `seq-sub-${qIdx++}-${Date.now().toString(36)}`,
      bidderName,
      importedAt: today,
      lines,
      rawTotal,
    });
  }

  const markupUpdates: { before: Markup; after: Markup }[] = [];
  const awardByDiv = new Map<string, SequenceAwardPullLine>();
  for (const aw of awards) {
    const div = /(\d{2})/.exec(aw.csiCode)?.[1];
    if (div && !awardByDiv.has(div)) awardByDiv.set(div, aw);
  }
  for (const m of markups) {
    const div =
      typeof m.custom?.csiDivision === "string"
        ? /(\d{2})/.exec(m.custom.csiDivision)?.[1]
        : /(\d{2})/.exec(m.subject ?? "")?.[1];
    if (!div) continue;
    const aw = awardByDiv.get(div);
    if (!aw) continue;
    markupUpdates.push({
      before: m,
      after: {
        ...m,
        custom: {
          ...(m.custom ?? {}),
          awardedBidder: aw.awardedBidder,
          awardedSubAmount: String(aw.awardedAmount),
        },
      },
    });
  }

  return { awards, quotes, markupUpdates, totalAwarded };
}
