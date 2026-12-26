import { useCallback, useEffect, useMemo, useState } from "react";
import { useT } from "./useT";
import type { TextRun } from "../engine/render/PdfRenderer";
import {
  addScheduleColumn,
  buildMarkupsFromSchedule,
  computeNumericColumnTotals,
  deleteScheduleColumn,
  mergeScheduleRows,
  promoteRowToHeader,
  scheduleToCsv,
  scheduleToTsv,
  stripEmptyColumns,
  type ExtractedSchedule,
  type ScheduleBBox,
} from "../engine/schedule/extractSchedules";
import { extractSchedulesFromPageAsync } from "../engine/schedule/scheduleWorker";
import { buildTablesXlsx } from "../engine/export/exportXlsx";
import type { CountMarkup } from "../engine/scene/markup";
import { bus } from "../ipc/bus";
import { pickSaveAnyFile, writeFileBytes } from "../ipc/commands";
import { useAiPanelStore } from "../state/aiPanelStore";
import { currentAuthor } from "../state/authorStore";
import { useQuantityLinkStore } from "../state/quantityLinkStore";
import {
  appendSequenceTaskRow,
  readSequenceSheet,
  type SequenceSheetSnapshot,
} from "../ipc/sequenceClient";
import {
  defaultSequenceServerUrl,
  loadStoredSequenceTarget,
  saveStoredSequenceTarget,
  tokenForSequenceServer,
} from "./SendToSequenceDialog";
import { Select } from "./common/Select";
import { useModalEscape } from "./useModalEscape";

export interface SchedulePageData {
  runs: readonly TextRun[];
  subpaths: readonly { minX: number; minY: number; maxX: number; maxY: number }[];
  pageLabel?: string;
}

interface EditableSchedule extends ExtractedSchedule {
  includedRows: boolean[];
}

interface Props {
  open: boolean;
  documentName: string;
  activePage: number;
  pageCount: number;
  region?: { page: number; rect: ScheduleBBox } | null;
  onPickRegion?: () => void;
  onClearRegion?: () => void;
  onCreateMarkups?: (markups: CountMarkup[], pageIndex: number) => void;
  readPageData: (pageIndex: number) => Promise<SchedulePageData>;
  onClose: () => void;
  onDone: (msg: string) => void;
  onError: (msg: string) => void;
}

function toEditable(s: ExtractedSchedule): EditableSchedule {
  return {
    ...s,
    headers: [...s.headers],
    rows: s.rows.map((r) => [...r]),
    includedRows: s.rows.map(() => true),
  };
}

export function ScheduleExtractorDialog({
  open,
  documentName,
  activePage,
  pageCount,
  region,
  onPickRegion,
  onClearRegion,
  onCreateMarkups,
  readPageData,
  onClose,
  onDone,
  onError,
}: Props) {
  const tr = useT();
  const [scope, setScope] = useState<"current" | "all">("current");
  const [includeXlsxTotals, setIncludeXlsxTotals] = useState(true);
  const [scanning, setScanning] = useState(false);
  const [schedules, setSchedules] = useState<EditableSchedule[]>([]);
  const [selectedId, setSelectedId] = useState<string>("");
  const [exportAllSheets, setExportAllSheets] = useState(false);

  // Sequence integration state
  const [showSequence, setShowSequence] = useState(false);
  const [seqServerUrl, setSeqServerUrl] = useState("");
  const [seqRoomId, setSeqRoomId] = useState("");
  const [seqSheetId, setSeqSheetId] = useState("");
  const [seqSnapshot, setSeqSnapshot] = useState<SequenceSheetSnapshot | null>(null);
  const [seqColMap, setSeqColMap] = useState<Record<number, string>>({});
  const [seqBusy, setSeqBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  useModalEscape(open && !scanning && !seqBusy, onClose);

  const runScan = useCallback(
    async (scanScope: "current" | "all", activeRegion?: { page: number; rect: ScheduleBBox } | null) => {
      if (pageCount <= 0) {
        setSchedules([]);
        return;
      }
      setScanning(true);
      setStatusMsg(null);
      try {
        const useRegion = activeRegion !== undefined ? activeRegion : region;
        const pageIndices =
          useRegion && scanScope === "current"
            ? [Math.max(0, Math.min(pageCount - 1, useRegion.page))]
            : scanScope === "current"
              ? [Math.max(0, Math.min(pageCount - 1, activePage))]
              : Array.from({ length: pageCount }, (_, i) => i);
        const found: EditableSchedule[] = [];
        for (const p of pageIndices) {
          const data = await readPageData(p);
          const extracted = await extractSchedulesFromPageAsync(data.runs, data.subpaths, p, {
            pageLabel: data.pageLabel,
            ...(useRegion && scanScope === "current" && useRegion.page === p ? { region: useRegion.rect } : {}),
          });
          for (const item of extracted) {
            found.push(toEditable(item));
          }
        }
        setSchedules(found);
        setSelectedId(found[0]?.id ?? "");
      } catch (e) {
        onError(e instanceof Error ? e.message : String(e));
      } finally {
        setScanning(false);
      }
    },
    [activePage, pageCount, readPageData, region, onError],
  );

  useEffect(() => {
    if (!open) return;
    const saved = loadStoredSequenceTarget();
    setSeqServerUrl(saved.serverUrl || defaultSequenceServerUrl());
    setSeqRoomId(saved.roomId);
    setSeqSheetId(saved.sheetId);
    setSeqSnapshot(null);
    setSeqColMap({});
    setShowSequence(false);
    setExportAllSheets(false);
    setScope("current");
    void runScan("current", region ?? null);
  }, [open, region, runScan]);

  const selected = useMemo(
    () => schedules.find((s) => s.id === selectedId) ?? schedules[0] ?? null,
    [schedules, selectedId],
  );

  // Auto-match Sequence columns when snapshot loads or selected schedule changes
  useEffect(() => {
    if (!seqSnapshot || !selected) return;
    const next: Record<number, string> = {};
    selected.headers.forEach((hdr, idx) => {
      const norm = hdr.trim().toLowerCase();
      const match =
        seqSnapshot.columns.find((c) => c.name.trim().toLowerCase() === norm) ??
        seqSnapshot.columns.find(
          (c) =>
            norm.length >= 3 &&
            (c.name.toLowerCase().includes(norm) || norm.includes(c.name.toLowerCase())),
        ) ??
        (idx === 0 ? seqSnapshot.columns[0] : undefined);
      if (match) next[idx] = match.id;
    });
    setSeqColMap(next);
  }, [seqSnapshot, selected]);

  if (!open) return null;

  const updateSelected = (updater: (cur: EditableSchedule) => EditableSchedule) => {
    if (!selected) return;
    setSchedules((prev) => prev.map((s) => (s.id === selected.id ? updater(s) : s)));
  };

  const activeRowsFor = (s: EditableSchedule): string[][] =>
    s.rows.filter((_, i) => s.includedRows[i] !== false);

  const baseName = (documentName || "document").replace(/\.pdf$/i, "");

  const handleExportXlsx = async () => {
    if (schedules.length === 0) return;
    try {
      const targets = exportAllSheets ? schedules : selected ? [selected] : [];
      if (targets.length === 0) return;
      const sheets = targets.map((s) => ({
        name: s.title,
        headers: s.headers,
        rows: activeRowsFor(s),
        includeTotals: includeXlsxTotals,
      }));
      const bytes = buildTablesXlsx(sheets);
      const defaultFile =
        targets.length === 1
          ? `${baseName}-${targets[0]!.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "schedule"}.xlsx`
          : `${baseName}-schedules.xlsx`;
      const path = await pickSaveAnyFile(defaultFile);
      if (!path) return;
      await writeFileBytes(path, bytes);
      onDone(`Exported ${targets.length} schedule${targets.length === 1 ? "" : "s"} to Spreadsheet (.xlsx).`);
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleExportCsv = async () => {
    if (!selected) return;
    try {
      const csv = scheduleToCsv({
        headers: selected.headers,
        rows: activeRowsFor(selected),
      });
      const slug = selected.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "schedule";
      const path = await pickSaveAnyFile(`${baseName}-${slug}.csv`);
      if (!path) return;
      await writeFileBytes(path, new TextEncoder().encode(csv));
      onDone(`Exported '${selected.title}' as CSV.`);
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleCopyTsv = async () => {
    if (!selected) return;
    try {
      const tsv = scheduleToTsv({
        headers: selected.headers,
        rows: activeRowsFor(selected),
      });
      await navigator.clipboard.writeText(tsv);
      setStatusMsg(`Copied ${activeRowsFor(selected).length} rows (TSV) to clipboard.`);
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleLoadSequenceColumns = async () => {
    if (!seqServerUrl.trim() || !seqRoomId.trim() || !seqSheetId.trim() || seqBusy) return;
    setSeqBusy(true);
    setStatusMsg(null);
    try {
      saveStoredSequenceTarget({
        serverUrl: seqServerUrl.trim(),
        roomId: seqRoomId.trim(),
        sheetId: seqSheetId.trim(),
      });
      const snap = await readSequenceSheet(seqServerUrl, tokenForSequenceServer(seqServerUrl), {
        roomId: seqRoomId,
        sheetId: seqSheetId,
      });
      setSeqSnapshot(snap);
      setStatusMsg(`Loaded ${snap.columns.length} columns from Sequence sheet '${snap.title || snap.sheetId}'.`);
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      setSeqBusy(false);
    }
  };

  const handlePushToSequence = async () => {
    if (!selected || !seqServerUrl.trim() || !seqRoomId.trim() || !seqSheetId.trim() || seqBusy) return;
    const rows = activeRowsFor(selected);
    if (rows.length === 0) {
      onError("Select at least one row to push to Amalgative Sequence.");
      return;
    }
    setSeqBusy(true);
    setStatusMsg(null);
    try {
      saveStoredSequenceTarget({
        serverUrl: seqServerUrl.trim(),
        roomId: seqRoomId.trim(),
        sheetId: seqSheetId.trim(),
      });
      const token = tokenForSequenceServer(seqServerUrl);
      let pushed = 0;
      for (const row of rows) {
        const cells: Record<string, string | number | boolean | null> = {};
        selected.headers.forEach((hdr, idx) => {
          const colId = seqColMap[idx];
          if (colId === "__skip__") return;
          const targetKey = colId || hdr || `col_${idx + 1}`;
          cells[targetKey] = row[idx] ?? "";
        });
        if (Object.keys(cells).length === 0) {
          cells[seqSnapshot?.columns[0]?.id || "taskName"] = row.join(" — ");
        }
        await appendSequenceTaskRow(seqServerUrl, token, {
          roomId: seqRoomId,
          sheetId: seqSheetId,
          cells,
        });
        pushed++;
      }
      onDone(`Pushed ${pushed} row${pushed === 1 ? "" : "s"} from '${selected.title}' to Amalgative Sequence.`);
      setStatusMsg(`Pushed ${pushed} row${pushed === 1 ? "" : "s"} to Sequence.`);
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      setSeqBusy(false);
    }
  };

  const seqColOptions = [
    { value: "__skip__", label: "(Skip column)" },
    ...(seqSnapshot?.columns ?? []).map((c) => ({ value: c.id, label: c.name })),
  ];

  const allChecked = selected ? selected.includedRows.every(Boolean) : false;

  return (
    <div className="modal-backdrop" onClick={scanning || seqBusy ? undefined : onClose}>
      <div
        className="modal modal-wide"
        data-testid="schedule-extractor-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="sched-extract-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <strong id="sched-extract-title">{tr("dlg.schedExt.title")}</strong>
          <span className="spacer" />
          <span className="hint">
            {schedules.length} detected ({scope === "current" ? `Page ${activePage + 1}` : `${pageCount} pages`})
          </span>
        </div>

        <div className="modal-body">
          <div className="sched-scope-bar">
            <label className="frow check">
              <input
                type="radio"
                name="sched-scope"
                checked={scope === "current"}
                onChange={() => {
                  setScope("current");
                  void runScan("current");
                }}
              />
              <span>Current page ({activePage + 1})</span>
            </label>
            <label className="frow check">
              <input
                type="radio"
                name="sched-scope"
                checked={scope === "all"}
                onChange={() => {
                  setScope("all");
                  void runScan("all");
                }}
              />
              <span>All pages ({pageCount})</span>
            </label>
            <button
              type="button"
              className="tool"
              disabled={scanning}
              onClick={() => void runScan(scope)}
            >
              {scanning ? "Scanning…" : "Re-scan"}
            </button>
            {onPickRegion && (
              <button
                type="button"
                className="tool"
                data-testid="sched-pick-region"
                disabled={scanning}
                onClick={onPickRegion}
                title="Drag a bounding box on the drawing sheet to isolate one schedule"
              >
                Pick Region on Sheet
              </button>
            )}
            {region && onClearRegion && (
              <button
                type="button"
                className="tool"
                data-testid="sched-clear-region"
                disabled={scanning}
                onClick={() => {
                  onClearRegion();
                  void runScan("current", null);
                }}
              >
                Clear Region (p.{region.page + 1}) ×
              </button>
            )}
            <span className="spacer" />
            {schedules.length > 1 && (
              <label className="frow check">
                <input
                  type="checkbox"
                  checked={exportAllSheets}
                  onChange={(e) => setExportAllSheets(e.target.checked)}
                />
                <span>Include all schedules in .xlsx workbook</span>
              </label>
            )}
          </div>

          {schedules.length === 0 ? (
            <div className="pnl-note">
              {scanning
                ? "Scanning page geometry and text alignment for schedules…"
                : "No tabular schedules were detected in this scope. Try switching to All pages on a drawing set with door, equipment, or panel schedules."}
            </div>
          ) : (
            <>
              {schedules.length > 1 && (
                <div className="sched-tabs">
                  {schedules.map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      className={selected?.id === s.id ? "sched-tab active" : "sched-tab"}
                      onClick={() => setSelectedId(s.id)}
                    >
                      {s.title} ({s.rows.length})
                    </button>
                  ))}
                </div>
              )}

              {selected && (
                <>
                  <div className="frow">
                    <span>Schedule title</span>
                    <input
                      type="text"
                      value={selected.title}
                      onChange={(e) => {
                        const title = e.target.value;
                        updateSelected((cur) => ({ ...cur, title }));
                      }}
                    />
                    <span className="hint">
                      {selected.source === "grid" ? "Vector grid" : "Aligned columns"} · Page{" "}
                      {selected.pageLabel || selected.pageIndex + 1}
                    </span>
                  </div>

                  <div className="pnl-toolbar">
                    <button
                      type="button"
                      className="pnl-btn pnl-btn--sm"
                      onClick={() =>
                        updateSelected((cur) => ({
                          ...cur,
                          includedRows: cur.rows.map(() => !allChecked),
                        }))
                      }
                    >
                      {allChecked ? "Deselect all rows" : "Select all rows"}
                    </button>
                    <button
                      type="button"
                      className="pnl-btn pnl-btn--sm"
                      onClick={() =>
                        updateSelected((cur) => ({
                          ...cur,
                          rows: [...cur.rows, cur.headers.map(() => "")],
                          includedRows: [...cur.includedRows, true],
                        }))
                      }
                    >
                      + Add Row
                    </button>
                    <button
                      type="button"
                      className="pnl-btn pnl-btn--sm"
                      onClick={() => setShowSequence((v) => !v)}
                    >
                      {showSequence ? "Hide Sequence Push" : "Push to Amalgative Sequence…"}
                    </button>
                    {onCreateMarkups && (
                      <button
                        type="button"
                        className="pnl-btn pnl-btn--sm"
                        data-testid="sched-create-markups"
                        disabled={activeRowsFor(selected).length === 0}
                        onClick={() => {
                          const rows = activeRowsFor(selected);
                          if (rows.length === 0) return;
                          const markups = buildMarkupsFromSchedule(
                            { title: selected.title, headers: selected.headers, rows },
                            { page: selected.pageIndex, layerId: null, author: currentAuthor() },
                          );
                          onCreateMarkups(markups, selected.pageIndex);
                          setStatusMsg(`Created ${markups.length} takeoff markup${markups.length === 1 ? "" : "s"} on page ${selected.pageIndex + 1}.`);
                        }}
                      >
                        Create Takeoff Markups
                      </button>
                    )}
                    <button
                      type="button"
                      className="pnl-btn pnl-btn--sm"
                      data-testid="sched-link-qty"
                      disabled={activeRowsFor(selected).length === 0}
                      onClick={() => {
                        const rows = activeRowsFor(selected);
                        if (rows.length === 0) return;
                        const store = useQuantityLinkStore.getState();
                        const sheetName = selected.title.slice(0, 31) || "Schedule";
                        rows.forEach((row, idx) => {
                          const lead = String(row[0] ?? "").trim() || `Item ${idx + 1}`;
                          store.addBinding({
                            sheetName,
                            cellRef: `B${idx + 2}`,
                            subject: `${selected.title}: ${lead}`,
                            metric: "count",
                            docName: documentName,
                          });
                        });
                        setStatusMsg(`Added ${rows.length} binding${rows.length === 1 ? "" : "s"} to Quantity Link.`);
                        onDone(`Added ${rows.length} schedule bindings to Quantity Link.`);
                      }}
                    >
                      Add to Quantity Link
                    </button>
                    <button
                      type="button"
                      className="pnl-btn pnl-btn--sm"
                      data-testid="sched-ai-clean"
                      onClick={() => {
                        const rows = activeRowsFor(selected);
                        const md = [
                          `| ${selected.headers.join(" | ")} |`,
                          `| ${selected.headers.map(() => "---").join(" | ")} |`,
                          ...rows.map((r) => `| ${selected.headers.map((_, i) => r[i] ?? "").join(" | ")} |`),
                        ].join("\n");
                        useAiPanelStore.getState().setDraft(
                          `Clean up and normalize this extracted AEC schedule ("${selected.title}") — fix split cells, standardize units, and flag missing fields:\n\n${md}`,
                        );
                        bus.emit("panel:open", { id: "ai" });
                        onClose();
                      }}
                    >
                      Clean with AI…
                    </button>
                  </div>

                  <div className="dlg-row-inline--wrap" data-testid="sched-v2-tools">
                    <button
                      type="button"
                      className="tool"
                      onClick={() =>
                        updateSelected((cur) => ({
                          ...toEditable(addScheduleColumn(cur)),
                          includedRows: cur.includedRows,
                        }))
                      }
                    >
                      + Column
                    </button>
                    <button
                      type="button"
                      className="tool"
                      onClick={() =>
                        updateSelected((cur) => ({
                          ...toEditable(stripEmptyColumns(cur)),
                          includedRows: cur.includedRows,
                        }))
                      }
                    >
                      Strip Empty Cols
                    </button>
                    <button
                      type="button"
                      className="tool"
                      disabled={selected.rows.length === 0}
                      onClick={() =>
                        updateSelected((cur) => {
                          const next = promoteRowToHeader(cur, 0);
                          return { ...next, includedRows: cur.includedRows.slice(1) };
                        })
                      }
                    >
                      Promote Row 1 → Header
                    </button>
                    <button
                      type="button"
                      className="tool"
                      disabled={selected.includedRows.filter(Boolean).length < 2}
                      onClick={() =>
                        updateSelected((cur) => {
                          const checked = cur.includedRows
                            .map((ok, idx) => (ok ? idx : -1))
                            .filter((i) => i >= 0);
                          const next = mergeScheduleRows(cur, checked);
                          return { ...next, includedRows: next.rows.map(() => true) };
                        })
                      }
                    >
                      Merge Checked Rows
                    </button>
                    <label className="dlg-check">
                      <input
                        type="checkbox"
                        checked={includeXlsxTotals}
                        onChange={(e) => setIncludeXlsxTotals(e.target.checked)}
                      />
                      <span>Include =SUM totals</span>
                    </label>
                  </div>

                  <div className="sched-grid-wrap">
                    <table className="pnl-table">
                      <thead>
                        <tr>
                          <th>Use</th>
                          {selected.headers.map((hdr, cIdx) => (
                            <th key={cIdx}>
                              <div className="dlg-row-inline">
                                <input
                                  type="text"
                                  className="sched-cell-inp"
                                  aria-label={`Header column ${cIdx + 1}`}
                                  value={hdr}
                                  onChange={(e) => {
                                    const val = e.target.value;
                                    updateSelected((cur) => ({
                                      ...cur,
                                      headers: cur.headers.map((h, i) => (i === cIdx ? val : h)),
                                    }));
                                  }}
                                />
                                {selected.headers.length > 1 && (
                                  <button
                                    type="button"
                                    className="pnl-flag-del"
                                    title={`Delete column ${cIdx + 1}`}
                                    aria-label={`Delete column ${cIdx + 1}`}
                                    onClick={() =>
                                      updateSelected((cur) => ({
                                        ...toEditable(deleteScheduleColumn(cur, cIdx)),
                                        includedRows: cur.includedRows,
                                      }))
                                    }
                                  >
                                    ×
                                  </button>
                                )}
                              </div>
                            </th>
                          ))}
                          <th />
                        </tr>
                      </thead>
                      <tbody>
                        {selected.rows.map((row, rIdx) => (
                          <tr key={rIdx}>
                            <td>
                              <input
                                type="checkbox"
                                checked={selected.includedRows[rIdx] !== false}
                                onChange={(e) => {
                                  const checked = e.target.checked;
                                  updateSelected((cur) => ({
                                    ...cur,
                                    includedRows: cur.includedRows.map((v, i) => (i === rIdx ? checked : v)),
                                  }));
                                }}
                              />
                            </td>
                            {selected.headers.map((_, cIdx) => (
                              <td key={cIdx}>
                                <input
                                  type="text"
                                  className="sched-cell-inp"
                                  value={row[cIdx] ?? ""}
                                  onChange={(e) => {
                                    const val = e.target.value;
                                    updateSelected((cur) => ({
                                      ...cur,
                                      rows: cur.rows.map((r, ri) =>
                                        ri === rIdx
                                          ? cur.headers.map((__, ci) => (ci === cIdx ? val : r[ci] ?? ""))
                                          : r,
                                      ),
                                    }));
                                  }}
                                />
                              </td>
                            ))}
                            <td>
                              <button
                                type="button"
                                className="pnl-flag-del"
                                title="Remove row"
                                onClick={() =>
                                  updateSelected((cur) => ({
                                    ...cur,
                                    rows: cur.rows.filter((_, ri) => ri !== rIdx),
                                    includedRows: cur.includedRows.filter((_, ri) => ri !== rIdx),
                                  }))
                                }
                              >
                                ×
                              </button>
                            </td>
                          </tr>
                        ))}
                        {(() => {
                          const totals = computeNumericColumnTotals({
                            headers: selected.headers,
                            rows: activeRowsFor(selected),
                          });
                          if (!totals.some((t) => t !== null)) return null;
                          return (
                            <tr data-testid="sched-totals-row">
                              <td><strong>Sum</strong></td>
                              {totals.map((t, ti) => (
                                <td key={ti}>
                                  <strong>{t !== null ? t : ""}</strong>
                                </td>
                              ))}
                              <td />
                            </tr>
                          );
                        })()}
                      </tbody>
                    </table>
                  </div>

                  {showSequence && (
                    <div className="sched-seq-box">
                      <div className="frow">
                        <span>Server URL</span>
                        <input
                          type="url"
                          value={seqServerUrl}
                          onChange={(e) => setSeqServerUrl(e.target.value)}
                          placeholder="http://localhost:8080"
                        />
                      </div>
                      <div className="frow">
                        <span>Room ID</span>
                        <input
                          type="text"
                          value={seqRoomId}
                          onChange={(e) => setSeqRoomId(e.target.value)}
                          placeholder="seq-room-id"
                        />
                        <span>Sheet ID</span>
                        <input
                          type="text"
                          value={seqSheetId}
                          onChange={(e) => setSeqSheetId(e.target.value)}
                          placeholder="sheet-id"
                        />
                        <button
                          type="button"
                          className="tool"
                          disabled={seqBusy || !seqRoomId.trim() || !seqSheetId.trim()}
                          onClick={() => void handleLoadSequenceColumns()}
                        >
                          {seqBusy ? "Loading…" : "Load Columns"}
                        </button>
                      </div>
                      {seqSnapshot && (
                        <div className="sched-map-grid">
                          {selected.headers.map((hdr, idx) => (
                            <div key={idx} className="sched-map-item">
                              <span className="hint">{hdr} →</span>
                              <Select
                                value={seqColMap[idx] ?? "__skip__"}
                                options={seqColOptions}
                                onChange={(val) =>
                                  setSeqColMap((prev) => ({
                                    ...prev,
                                    [idx]: val,
                                  }))
                                }
                              />
                            </div>
                          ))}
                        </div>
                      )}
                      <div className="pnl-btnrow">
                        <button
                          type="button"
                          className="btn"
                          disabled={seqBusy || !seqRoomId.trim() || !seqSheetId.trim()}
                          onClick={() => void handlePushToSequence()}
                        >
                          Push {activeRowsFor(selected).length} Checked Rows to Sequence
                        </button>
                      </div>
                    </div>
                  )}
                </>
              )}
            </>
          )}

          {statusMsg && <div className="pnl-note">{statusMsg}</div>}
        </div>

        <div className="modal-foot">
          <button type="button" className="tool" onClick={onClose}>
            Close
          </button>
          <span className="spacer" />
          <button
            type="button"
            className="tool"
            disabled={!selected}
            onClick={() => void handleCopyTsv()}
          >
            Copy TSV
          </button>
          <button
            type="button"
            className="tool"
            disabled={!selected}
            onClick={() => void handleExportCsv()}
          >
            Export .csv…
          </button>
          <button
            type="button"
            className="btn"
            disabled={schedules.length === 0}
            onClick={() => void handleExportXlsx()}
          >
            Export .xlsx…
          </button>
        </div>
      </div>
    </div>
  );
}
