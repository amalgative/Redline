import { useEffect, useMemo, useRef, useState } from "react";
import { useT } from "./useT";
import {
  applyQuantityLinksToXlsx,
  buildLinkedTemplateXlsx,
  buildTakeoffAmqtyDocument,
  computeQuantityValue,
  inspectXlsxSheets,
  type QuantityMetric,
  type QuantitySourceDoc,
} from "../engine/export/quantityLink";
import { requestFilePath } from "./common/fileDialogRequest";
import { hasTauri, pickBinaryFile, pickSaveAnyFile, readFileBytes, writeFileBytes } from "../ipc/commands";
import { useCalibrationStore } from "../state/calibrationStore";
import { useDocumentsStore } from "../state/documentsStore";
import { useQuantityLinkStore } from "../state/quantityLinkStore";
import { EMPTY_SCENE, useSceneStore } from "../state/sceneStore";
import { useSettingsStore } from "../state/settingsStore";
import { useSpacesStore } from "../state/spacesStore";
import { Select } from "./common/Select";
import { resolveAssemblies } from "../engine/measure/assemblies";
import { useModalEscape } from "./useModalEscape";
import {
  buildDraftDatalinkSequenceUpsertPayload,
  parseDraftQuantityLinks,
  reanchorDraftQuantityLinksToMarkups,
  reconcileDraftQuantityLinksWithMarkups,
  type DraftQuantityLinkDocument,
} from "../engine/interop/draftBimInterop";
import {
  readSequenceSheet,
  upsertSequenceGrid,
  writeSequenceCells,
  type SequenceSheetSnapshot,
} from "../ipc/sequenceClient";
import { history } from "../engine/commands/history";
import { ModifyMarkupsCommand } from "../engine/commands/markupCommands";
import { defaultSequenceServerUrl, saveStoredSequenceTarget, tokenForSequenceServer } from "./SendToSequenceDialog";

const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

interface Props {
  open: boolean;
  onClose: () => void;
  onDone: (message: string) => void;
  onError: (message: string) => void;
}

const METRICS: { value: QuantityMetric; label: string }[] = [
  { value: "count", label: "Count" },
  { value: "length", label: "Length" },
  { value: "wallArea", label: "Wall Area" },
  { value: "area", label: "Area" },
  { value: "volume", label: "Volume" },
  { value: "custom", label: "Custom / Cost Col" },
  { value: "assembly", label: "Assembly BOM" },
];

export function QuantityLinkDialog({ open, onClose, onDone, onError }: Props) {
  const tr = useT();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const bindings = useQuantityLinkStore((s) => s.bindings);
  const addBinding = useQuantityLinkStore((s) => s.addBinding);
  const updateBinding = useQuantityLinkStore((s) => s.updateBinding);
  const removeBinding = useQuantityLinkStore((s) => s.removeBinding);

  const documents = useDocumentsStore((s) => s.documents);
  const activeDoc = useDocumentsStore((s) => s.getActive());
  const scenes = useSceneStore((s) => s.scenes);
  const calByDoc = useCalibrationStore((s) => s.byDoc);
  const spacesByDoc = useSpacesStore((s) => s.byDoc);
  const customCols = useSettingsStore((s) => s.settings.markupCustomColumns);
  const customAssemblies = useSettingsStore((s) => s.settings.takeoffAssemblies);
  const resolvedAssemblies = useMemo(() => resolveAssemblies(customAssemblies), [customAssemblies]);
  const assemblyComponents = useMemo(
    () =>
      resolvedAssemblies.flatMap((a) =>
        a.components.map((c) => ({ id: c.id, label: `${a.name}: ${c.name} (${c.unit})` })),
      ),
    [resolvedAssemblies],
  );
  const numericCustomCols = useMemo(
    () => customCols.filter((c) => c.type === "number" || c.type === "formula"),
    [customCols],
  );

  const sources = useMemo<QuantitySourceDoc[]>(
    () =>
      documents.map((d) => ({
        docName: d.name,
        markups: (scenes[d.id] ?? EMPTY_SCENE).markups,
        calibration: calByDoc[d.id] ?? null,
        spaces: spacesByDoc[d.id]?.spaces ?? [],
        customColumns: customCols,
        assemblies: resolvedAssemblies,
      })),
    [documents, scenes, calByDoc, spacesByDoc, customCols, resolvedAssemblies],
  );

  const availableSubjects = useMemo(() => {
    const s = new Set<string>();
    for (const src of sources) {
      for (const m of src.markups) {
        if (m.subject?.trim()) s.add(m.subject.trim());
      }
    }
    return [...s].sort((a, b) => a.localeCompare(b));
  }, [sources]);

  const [workbookName, setWorkbookName] = useState<string>("");
  const [workbookBytes, setWorkbookBytes] = useState<Uint8Array | null>(null);
  const [sheets, setSheets] = useState<string[]>(["Takeoff"]);

  const [subject, setSubject] = useState("");
  const [space, setSpace] = useState("");
  const [metric, setMetric] = useState<QuantityMetric>("count");
  const [customColumnId, setCustomColumnId] = useState("");
  const [assemblyComponentId, setAssemblyComponentId] = useState("");
  const [wastePctStr, setWastePctStr] = useState("");
  const [docName, setDocName] = useState("");
  const [sheetName, setSheetName] = useState("Takeoff");
  const [cellRef, setCellRef] = useState("B2");
  const [busy, setBusy] = useState(false);

  const [targetMode, setTargetMode] = useState<"xlsx" | "sequence">("xlsx");
  const [seqServerUrl, setSeqServerUrl] = useState(() => defaultSequenceServerUrl());
  const [seqRoomId, setSeqRoomId] = useState("");
  const [seqSheetId, setSeqSheetId] = useState("");
  const [seqSnapshot, setSeqSnapshot] = useState<SequenceSheetSnapshot | null>(null);
  const [loadedDraftDoc, setLoadedDraftDoc] = useState<DraftQuantityLinkDocument | null>(null);

  const activeMarkups = activeDoc ? (scenes[activeDoc.id] ?? EMPTY_SCENE).markups : [];
  const activeCal = activeDoc ? (calByDoc[activeDoc.id] ?? null) : null;
  const draftDrift = useMemo(
    () => (loadedDraftDoc ? reconcileDraftQuantityLinksWithMarkups(loadedDraftDoc, activeMarkups, activeCal) : null),
    [loadedDraftDoc, activeMarkups, activeCal],
  );
  const [seqRowByBinding, setSeqRowByBinding] = useState<Record<string, string>>({});
  const [seqColByBinding, setSeqColByBinding] = useState<Record<string, string>>({});

  useModalEscape(open && !busy, onClose, { capture: true });

  useEffect(() => {
    if (!open) return;
    if (!subject && availableSubjects.length > 0) setSubject(availableSubjects[0]!);
    setSeqRowByBinding((prev) => {
      const next = { ...prev };
      for (const b of bindings) {
        if (!next[b.id] && b.sequenceRowId) next[b.id] = b.sequenceRowId;
      }
      return next;
    });
    setSeqColByBinding((prev) => {
      const next = { ...prev };
      for (const b of bindings) {
        if (!next[b.id] && b.sequenceColumnId) next[b.id] = b.sequenceColumnId;
      }
      return next;
    });
    try {
      const raw = localStorage.getItem("amalgative-sequence-link");
      if (raw) {
        const parsed = JSON.parse(raw) as { serverUrl?: string; roomId?: string; sheetId?: string };
        if (!seqServerUrl && parsed.serverUrl) setSeqServerUrl(parsed.serverUrl);
        if (!seqRoomId && parsed.roomId) setSeqRoomId(parsed.roomId);
        if (!seqSheetId && parsed.sheetId) setSeqSheetId(parsed.sheetId);
      }
    } catch {
      /* ignore storage errors */
    }
    const id = window.setTimeout(() => dialogRef.current?.focus(), 0);
    return () => window.clearTimeout(id);
  }, [open, subject, availableSubjects]);

  if (!open) return null;

  const loadSequenceSheet = async () => {
    const srv = seqServerUrl.trim() || defaultSequenceServerUrl();
    const roomId = seqRoomId.trim();
    const sheetId = seqSheetId.trim();
    if (!roomId || !sheetId) {
      onError("Enter both Room ID and Sheet ID from Amalgative Sequence.");
      return;
    }
    setBusy(true);
    try {
      const token = tokenForSequenceServer(srv);
      const snap = await readSequenceSheet(srv, token, { roomId, sheetId });
      setSeqSnapshot(snap);
      saveStoredSequenceTarget({ serverUrl: srv, roomId, sheetId });
      // Seed default row/column picks for bindings that have not yet selected one.
      if (snap.rows.length > 0 && snap.columns.length > 0) {
        const defaultColId = snap.columns[Math.min(1, snap.columns.length - 1)]!.id;
        const nextRows = { ...seqRowByBinding };
        const nextCols = { ...seqColByBinding };
        for (const b of bindings) {
          let nextRow = nextRows[b.id];
          if (!nextRow) {
            nextRow =
              b.sequenceRowId && snap.rows.some((r) => r.id === b.sequenceRowId)
                ? b.sequenceRowId
                : (() => {
                    const matchedIdx = snap.grid
                      .slice(1)
                      .findIndex((row) => row.some((cell) => cell.toLowerCase().includes(b.subject.toLowerCase())));
                    return matchedIdx >= 0 ? snap.rows[matchedIdx]!.id : snap.rows[0]!.id;
                  })();
            nextRows[b.id] = nextRow;
          }
          let nextCol = nextCols[b.id];
          if (!nextCol) {
            nextCol =
              b.sequenceColumnId && snap.columns.some((c) => c.id === b.sequenceColumnId)
                ? b.sequenceColumnId
                : defaultColId;
            nextCols[b.id] = nextCol;
          }
          const patch: {
            sequenceServerUrl?: string;
            sequenceRoomId?: string;
            sequenceSheetId?: string;
            sequenceRowId?: string;
            sequenceColumnId?: string;
          } = {};
          const sameTarget = !b.sequenceSheetId || (b.sequenceRoomId === roomId && b.sequenceSheetId === sheetId);
          if (sameTarget) {
            if (!b.sequenceRoomId && roomId) patch.sequenceRoomId = roomId;
            if (!b.sequenceSheetId && sheetId) patch.sequenceSheetId = sheetId;
            if (!b.sequenceServerUrl && srv) patch.sequenceServerUrl = srv;
            if (nextRow && nextRow !== b.sequenceRowId) patch.sequenceRowId = nextRow;
            if (nextCol && nextCol !== b.sequenceColumnId) patch.sequenceColumnId = nextCol;
            if (Object.keys(patch).length > 0) updateBinding(b.id, patch);
          }
        }
        setSeqRowByBinding(nextRows);
        setSeqColByBinding(nextCols);
      }
      onDone(`Loaded Sequence sheet "${snap.title || snap.sheetId}" (${snap.rows.length} rows).`);
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const syncSequenceSheet = async () => {
    const srvDefault = seqServerUrl.trim() || defaultSequenceServerUrl();
    const roomDefault = seqRoomId.trim();
    const sheetDefault = seqSheetId.trim();
    const fallbackRowId = seqSnapshot?.rows[0]?.id ?? "";
    const fallbackColId = seqSnapshot?.columns[Math.min(1, (seqSnapshot?.columns.length ?? 1) - 1)]?.id ?? "";

    const byTarget = new Map<
      string,
      { srv: string; roomId: string; sheetId: string; writes: { rowId: string; columnId: string; value: number }[] }
    >();
    for (const b of bindings) {
      const targetSrv = (b.sequenceServerUrl || srvDefault).trim();
      const targetRoom = (b.sequenceRoomId || roomDefault).trim();
      const targetSheet = (b.sequenceSheetId || sheetDefault).trim();
      const rowId = (b.sequenceRowId || seqRowByBinding[b.id] || (targetSheet === sheetDefault ? fallbackRowId : "")).trim();
      const columnId = (b.sequenceColumnId || seqColByBinding[b.id] || (targetSheet === sheetDefault ? fallbackColId : "")).trim();
      if (!targetRoom || !targetSheet || !rowId || !columnId) continue;
      const key = `${targetSrv}\0${targetRoom}\0${targetSheet}`;
      let group = byTarget.get(key);
      if (!group) {
        group = { srv: targetSrv, roomId: targetRoom, sheetId: targetSheet, writes: [] };
        byTarget.set(key, group);
      }
      group.writes.push({ rowId, columnId, value: computeQuantityValue(b, sources) });
    }
    if (byTarget.size === 0) {
      onError("Load a Sequence sheet and assign rows/columns for your bindings first.");
      return;
    }
    setBusy(true);
    try {
      let totalWritten = 0;
      for (const group of byTarget.values()) {
        const token = tokenForSequenceServer(group.srv);
        const res = await writeSequenceCells(group.srv, token, {
          roomId: group.roomId,
          sheetId: group.sheetId,
          writes: group.writes,
        });
        totalWritten += res.written;
      }
      if (roomDefault && sheetDefault) {
        saveStoredSequenceTarget({ serverUrl: srvDefault, roomId: roomDefault, sheetId: sheetDefault });
      }
      onDone(
        `Pushed ${totalWritten} live quantit${totalWritten === 1 ? "y" : "ies"} across ${byTarget.size} Sequence sheet${byTarget.size === 1 ? "" : "s"}.`,
      );
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const loadWorkbook = async () => {
    setBusy(true);
    try {
      let u8: Uint8Array;
      let displayName: string;
      if (hasTauri()) {
        const picked = await requestFilePath({
          mode: "open",
          title: "Open Spreadsheet (.xlsx)",
          formats: [{ label: "Spreadsheet (.xlsx)", extensions: ["xlsx"] }],
        });
        if (!picked) return;
        const buf = await readFileBytes(picked);
        u8 = new Uint8Array(buf);
        displayName = picked;
      } else {
        const buf = await pickBinaryFile(".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
        if (!buf) return;
        u8 = new Uint8Array(buf);
        displayName = "workbook.xlsx";
      }
      const names = await inspectXlsxSheets(u8);
      setWorkbookBytes(u8);
      setWorkbookName(displayName);
      if (names.length > 0) {
        setSheets(names);
        setSheetName((cur) => (names.includes(cur) ? cur : names[0]!));
      }
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const importDraftQuantities = async () => {
    setBusy(true);
    try {
      let u8: Uint8Array;
      if (hasTauri()) {
        const picked = await requestFilePath({
          mode: "open",
          title: "Import .amqty / Draft QuantityLink",
          formats: [{ label: "Amalgative Quantities (.amqty, .json)", extensions: ["amqty", "json"] }],
        });
        if (!picked) return;
        const buf = await readFileBytes(picked);
        u8 = new Uint8Array(buf);
      } else {
        const buf = await pickBinaryFile(".amqty,.json,application/json");
        if (!buf) return;
        u8 = new Uint8Array(buf);
      }
      const parsed = parseDraftQuantityLinks(u8);
      if (parsed.links.length === 0) {
        onError("No quantity links found in the selected Draft file.");
        return;
      }
      setLoadedDraftDoc(parsed);
      let nextRowIdx = bindings.length + 2;
      for (const link of parsed.links) {
        const mappedMetric: QuantityMetric =
          link.measure === "length" || link.measure === "area" || link.measure === "volume"
            ? link.measure
            : "count";
        addBinding({
          subject: link.name,
          metric: mappedMetric,
          sheetName: sheetName.trim() || "Takeoff",
          cellRef: `B${nextRowIdx++}`,
        });
      }
      onDone(`Imported ${parsed.links.length} Draft BIM quantity link${parsed.links.length === 1 ? "" : "s"} from ${parsed.project.name}.`);
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const syncLoadedWorkbook = async () => {
    if (!workbookBytes || bindings.length === 0) return;
    setBusy(true);
    try {
      const res = await applyQuantityLinksToXlsx(workbookBytes, bindings, sources);
      const defaultName = (workbookName.split(/[/\\]/).pop() || "takeoff-linked.xlsx").replace(/\.xlsx$/i, "-synced.xlsx");
      const target = await pickSaveAnyFile(defaultName);
      if (!target) return;
      await writeFileBytes(target, res.bytes, XLSX_MIME);
      const warn = res.missingSheets.length
        ? ` (skipped missing sheet${res.missingSheets.length === 1 ? "" : "s"}: ${res.missingSheets.join(", ")})`
        : "";
      onDone(`Synced ${res.updated} linked cell${res.updated === 1 ? "" : "s"} to ${target}${warn}.`);
      onClose();
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const createLinkedWorkbook = async () => {
    setBusy(true);
    try {
      const bytes = buildLinkedTemplateXlsx(bindings, sources);
      const base = (activeDoc?.name || "takeoff").replace(/\.pdf$/i, "");
      const target = await pickSaveAnyFile(`${base}-quantity-link.xlsx`);
      if (!target) return;
      await writeFileBytes(target, bytes, XLSX_MIME);
      onDone(`Created linked workbook at ${target} (${bindings.length} binding${bindings.length === 1 ? "" : "s"}).`);
      onClose();
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const exportAmqty = async () => {
    setBusy(true);
    try {
      const base = (activeDoc?.name || "takeoff").replace(/\.pdf$/i, "");
      const { bytes, doc } = buildTakeoffAmqtyDocument(sources, {
        projectName: base,
        bindings: bindings.length > 0 ? bindings : undefined,
      });
      if (doc.links.length === 0) {
        onError("No takeoff quantities or bindings found to export.");
        return;
      }
      const target = await pickSaveAnyFile(`${base}.amqty`);
      if (!target) return;
      await writeFileBytes(target, bytes, "application/json");
      onDone(`Exported ${doc.links.length} takeoff quantit${doc.links.length === 1 ? "y" : "ies"} to ${target} (.amqty).`);
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleAdd = () => {
    if (!subject.trim()) return;
    const cleanCell = cellRef.trim().toUpperCase();
    if (targetMode === "xlsx" && !/^[A-Za-z]{1,3}\d+$/.test(cleanCell)) return;
    const resolvedColId = customColumnId || numericCustomCols[0]?.id;
    const resolvedCompId = assemblyComponentId || assemblyComponents[0]?.id;
    if (metric === "custom" && !resolvedColId) return;
    if (metric === "assembly" && !resolvedCompId) return;
    const wasteNum = Number(wastePctStr);
    addBinding({
      subject: subject.trim(),
      space: space.trim() || undefined,
      metric,
      ...(metric === "custom" && resolvedColId ? { customColumnId: resolvedColId } : {}),
      ...(metric === "assembly" && resolvedCompId ? { assemblyComponentId: resolvedCompId } : {}),
      ...(Number.isFinite(wasteNum) && wasteNum > 0 ? { wastePct: wasteNum } : {}),
      docName: docName.trim() || undefined,
      sheetName: sheetName.trim() || "Takeoff",
      cellRef: /^[A-Za-z]{1,3}\d+$/.test(cleanCell) ? cleanCell : "B2",
      ...(targetMode === "sequence" && seqRoomId.trim() && seqSheetId.trim()
        ? {
            sequenceServerUrl: seqServerUrl.trim() || defaultSequenceServerUrl(),
            sequenceRoomId: seqRoomId.trim(),
            sequenceSheetId: seqSheetId.trim(),
          }
        : {}),
    });
    const m = /^([A-Za-z]+)(\d+)$/.exec(cleanCell);
    if (m) setCellRef(`${m[1]}${Number(m[2]) + 1}`);
  };

  return (
    <div className="modal-backdrop" onClick={busy ? undefined : onClose}>
      <div
        ref={dialogRef}
        className="modal dlg-modal--md"
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={tr("dlg.qtyLink.title")}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="modal-head">
          <strong>{tr("dlg.qtyLink.title")}</strong>
          <span className="hint">
            {targetMode === "sequence"
              ? seqSnapshot
                ? `Sequence: ${seqSnapshot.title || seqSnapshot.sheetId}`
                : "Amalgative Sequence (Live MCP)"
              : workbookName
                ? workbookName.split(/[/\\]/).pop()
                : "Spreadsheet (.xlsx)"}
          </span>
        </header>
        <div className="modal-body dlg-body">
          <div className="dlg-tabs" role="tablist" aria-label="Quantity link target">
            <button
              type="button"
              role="tab"
              aria-selected={targetMode === "xlsx"}
              className={targetMode === "xlsx" ? "tool active" : "tool"}
              data-testid="qlink-mode-xlsx"
              onClick={() => setTargetMode("xlsx")}
            >
              Spreadsheet (.xlsx)
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={targetMode === "sequence"}
              className={targetMode === "sequence" ? "tool active" : "tool"}
              data-testid="qlink-mode-sequence"
              onClick={() => setTargetMode("sequence")}
            >
              Amalgative Sequence (Live)
            </button>
          </div>

          {targetMode === "xlsx" ? (
            <div className="dlg-row-inline--wrap">
              <button type="button" className="tool" disabled={busy} onClick={() => void loadWorkbook()}>
                Load Existing .xlsx…
              </button>
              <button
                type="button"
                className="tool"
                data-testid="qlink-import-draft"
                disabled={busy}
                onClick={() => void importDraftQuantities()}
              >
                {tr("qlink.importAmqty")}
              </button>
              <span className="hint dlg-grow">
                {workbookBytes
                  ? `Loaded (${sheets.length} sheet${sheets.length === 1 ? "" : "s"}: ${sheets.join(", ")})`
                  : "Load a bid/estimate workbook to update cells directly while preserving formulas and styling."}
              </span>
            </div>
          ) : (
            <div className="dlg-form">
              <label className="frow">
                <span>Server URL</span>
                <input
                  type="url"
                  className="pnl-inp"
                  value={seqServerUrl}
                  onChange={(e) => setSeqServerUrl(e.target.value)}
                  placeholder="https://server.example.com"
                />
              </label>
              <div className="frow">
                <span>Sheet target</span>
                <div className="dlg-row-inline">
                  <input
                    type="text"
                    className="pnl-inp dlg-grow"
                    value={seqRoomId}
                    onChange={(e) => setSeqRoomId(e.target.value)}
                    placeholder="Room ID"
                    aria-label="Sequence room ID"
                  />
                  <input
                    type="text"
                    className="pnl-inp dlg-grow"
                    value={seqSheetId}
                    onChange={(e) => setSeqSheetId(e.target.value)}
                    placeholder="Sheet ID"
                    aria-label="Sequence sheet ID"
                  />
                  <button
                    type="button"
                    className="tool"
                    disabled={busy || !seqRoomId.trim() || !seqSheetId.trim()}
                    onClick={() => void loadSequenceSheet()}
                  >
                    Load Sheet
                  </button>
                </div>
              </div>
              <span className="hint">
                {seqSnapshot
                  ? `Loaded “${seqSnapshot.title || seqSnapshot.sheetId}” (${seqSnapshot.rows.length} rows, ${seqSnapshot.columns.length} columns)`
                  : "Push live Redline takeoff totals directly into Amalgative Sequence cells via Server MCP."}
              </span>
            </div>
          )}

          {loadedDraftDoc && draftDrift && (
            <div className="dlg-card" data-testid="qlink-draft-drift-card">
              <span className="pnl-sub">Draft BIM Drift Audit — {loadedDraftDoc.project.name}</span>
              <div className="pnl-row-wrap" style={{ fontSize: "0.86em" }}>
                <span><strong>{draftDrift.syncedCount}</strong> synced</span>
                <span><strong>{draftDrift.driftedCount}</strong> drifted (&gt;{draftDrift.tolerancePct}%)</span>
                <span><strong>{draftDrift.unlinkedCount}</strong> unlinked</span>
                <span><strong>{draftDrift.orphanedCount}</strong> orphaned</span>
              </div>
              <div className="dlg-row-inline--wrap">
                <button
                  type="button"
                  className="tool"
                  data-testid="qlink-draft-reanchor"
                  disabled={!activeDoc}
                  onClick={() => {
                    if (!activeDoc) return;
                    const res = reanchorDraftQuantityLinksToMarkups(loadedDraftDoc, activeMarkups, activeCal);
                    if (res.after.length > 0) {
                      history.execute(new ModifyMarkupsCommand(activeDoc.id, res.before, res.after));
                      onDone(`Re-anchored ${res.linkedCount} 2D markup${res.linkedCount === 1 ? "" : "s"} to Draft BIM IDs.`);
                    } else {
                      onDone("All matched markups are already anchored to Draft BIM IDs.");
                    }
                  }}
                >
                  1-Click Re-Anchor Markups
                </button>
                <button
                  type="button"
                  className="tool"
                  data-testid="qlink-draft-push-datalink"
                  disabled={busy || !seqRoomId.trim()}
                  onClick={async () => {
                    setBusy(true);
                    try {
                      const srv = seqServerUrl.trim() || defaultSequenceServerUrl();
                      const payload = buildDraftDatalinkSequenceUpsertPayload(
                        draftDrift,
                        activeDoc?.name,
                        seqSheetId.trim() || "draft-datalink",
                      );
                      const res = await upsertSequenceGrid(srv, tokenForSequenceServer(srv), seqRoomId.trim(), payload);
                      onDone(`Pushed ${res.upserted} dual-key DATALINK rows to Sequence (${res.mode}).`);
                    } catch (e) {
                      onError(e instanceof Error ? e.message : String(e));
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  Push DATALINK to Sequence
                </button>
              </div>
            </div>
          )}

          <div className="dlg-card">
            <span className="pnl-sub">Add cell binding</span>
            <div className="dlg-row-inline--wrap">
              <input
                type="text"
                className="pnl-inp dlg-grow"
                list="amed-qlink-subjects"
                placeholder="Subject (e.g. Duplex Receptacle)"
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
              />
              <Select<QuantityMetric>
                value={metric}
                ariaLabel="Metric"
                onChange={setMetric}
                options={METRICS}
              />
              <input
                type="text"
                className="pnl-inp dlg-num-sm"
                list="amed-qlink-sheets"
                placeholder="Sheet"
                value={sheetName}
                onChange={(e) => setSheetName(e.target.value)}
              />
              <input
                type="text"
                className="pnl-inp dlg-num-xs"
                placeholder="B2"
                value={cellRef}
                onChange={(e) => setCellRef(e.target.value)}
              />
              <button
                type="button"
                className="btn"
                disabled={
                  busy ||
                  !subject.trim() ||
                  (metric === "custom" && numericCustomCols.length === 0) ||
                  (metric === "assembly" && assemblyComponents.length === 0) ||
                  (targetMode === "xlsx" && !/^[A-Za-z]{1,3}\d+$/.test(cellRef.trim()))
                }
                onClick={handleAdd}
              >
                Add
              </button>
            </div>
            <div className="dlg-row-inline--wrap">
              <input
                type="text"
                className="pnl-inp dlg-grow"
                placeholder="Space filter (optional)"
                value={space}
                onChange={(e) => setSpace(e.target.value)}
              />
              <Select<string>
                value={docName}
                ariaLabel="Source document"
                onChange={setDocName}
                options={[
                  { value: "", label: "All open documents" },
                  ...documents.map((d) => ({ value: d.name, label: d.name })),
                ]}
              />
              {metric === "custom" && (
                <Select<string>
                  value={customColumnId || numericCustomCols[0]?.id || ""}
                  ariaLabel="Custom column"
                  onChange={setCustomColumnId}
                  options={
                    numericCustomCols.length > 0
                      ? numericCustomCols.map((c) => ({ value: c.id, label: c.name || c.id }))
                      : [{ value: "", label: "No numeric columns" }]
                  }
                />
              )}
              {metric === "assembly" && (
                <Select<string>
                  value={assemblyComponentId || assemblyComponents[0]?.id || ""}
                  ariaLabel="Assembly component"
                  onChange={setAssemblyComponentId}
                  options={
                    assemblyComponents.length > 0
                      ? assemblyComponents.map((c) => ({ value: c.id, label: c.label }))
                      : [{ value: "", label: "No assembly components" }]
                  }
                />
              )}
              <input
                type="number"
                className="pnl-inp dlg-num-sm"
                min={0}
                max={500}
                step="any"
                placeholder="Waste %"
                aria-label="Binding waste percentage"
                value={wastePctStr}
                onChange={(e) => setWastePctStr(e.target.value)}
              />
            </div>
            <datalist id="amed-qlink-subjects">
              {availableSubjects.map((s) => (
                <option key={s} value={s} />
              ))}
            </datalist>
            <datalist id="amed-qlink-sheets">
              {sheets.map((s) => (
                <option key={s} value={s} />
              ))}
            </datalist>
          </div>

          <div className="dlg-scroll">
            {bindings.length === 0 ? (
              <p className="pnl-note">
                No Quantity Link bindings yet. Add a binding above to sync live counts, lengths, areas, or volumes into spreadsheet cells.
              </p>
            ) : (
              <table className="dlg-table">
                <thead>
                  <tr>
                    <th>Subject / Filter</th>
                    <th>Metric</th>
                    <th>Live Total</th>
                    <th>{targetMode === "sequence" ? "Sequence Row" : "Sheet"}</th>
                    <th>{targetMode === "sequence" ? "Sequence Column" : "Cell"}</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {bindings.map((b) => {
                    const val = computeQuantityValue(b, sources);
                    const rowOptions = (seqSnapshot?.rows ?? []).map((r, idx) => ({
                      value: r.id,
                      label: `${idx + 1}. ${(seqSnapshot?.grid[idx + 1]?.[0] || r.id).slice(0, 28)}`,
                    }));
                    const colOptions = (seqSnapshot?.columns ?? []).map((c) => ({
                      value: c.id,
                      label: c.name,
                    }));
                    return (
                      <tr key={b.id}>
                        <td>
                          <strong>{b.subject}</strong>
                          {b.space ? ` · Space: ${b.space}` : ""}
                          {b.docName ? ` · ${b.docName}` : ""}
                        </td>
                        <td>
                          {b.metric === "custom"
                            ? customCols.find((c) => c.id === b.customColumnId)?.name || "Custom"
                            : b.metric}
                          {b.wastePct ? ` (+${b.wastePct}%)` : ""}
                        </td>
                        <td>{val}</td>
                        {targetMode === "sequence" ? (
                          <>
                            <td>
                              {seqSnapshot && rowOptions.length > 0 ? (
                                <Select<string>
                                  value={seqRowByBinding[b.id] || b.sequenceRowId || rowOptions[0]!.value}
                                  ariaLabel="Sequence row"
                                  onChange={(v) => {
                                    setSeqRowByBinding((p) => ({ ...p, [b.id]: v }));
                                    updateBinding(b.id, {
                                      sequenceRowId: v,
                                      ...(seqServerUrl.trim() ? { sequenceServerUrl: seqServerUrl.trim() } : {}),
                                      ...(seqRoomId.trim() ? { sequenceRoomId: seqRoomId.trim() } : {}),
                                      ...(seqSheetId.trim() ? { sequenceSheetId: seqSheetId.trim() } : {}),
                                    });
                                  }}
                                  options={rowOptions}
                                />
                              ) : (
                                <span className="hint">{b.sequenceRowId ? "Load sheet to confirm" : "Load sheet"}</span>
                              )}
                            </td>
                            <td>
                              {seqSnapshot && colOptions.length > 0 ? (
                                <Select<string>
                                  value={seqColByBinding[b.id] || b.sequenceColumnId || colOptions[0]!.value}
                                  ariaLabel="Sequence column"
                                  onChange={(v) => {
                                    setSeqColByBinding((p) => ({ ...p, [b.id]: v }));
                                    updateBinding(b.id, {
                                      sequenceColumnId: v,
                                      ...(seqServerUrl.trim() ? { sequenceServerUrl: seqServerUrl.trim() } : {}),
                                      ...(seqRoomId.trim() ? { sequenceRoomId: seqRoomId.trim() } : {}),
                                      ...(seqSheetId.trim() ? { sequenceSheetId: seqSheetId.trim() } : {}),
                                    });
                                  }}
                                  options={colOptions}
                                />
                              ) : (
                                <span className="hint">—</span>
                              )}
                            </td>
                          </>
                        ) : (
                          <>
                            <td>
                              <input
                                type="text"
                                className="pnl-inp pnl-num"
                                value={b.sheetName}
                                onChange={(e) => updateBinding(b.id, { sheetName: e.target.value })}
                              />
                            </td>
                            <td>
                              <input
                                type="text"
                                className="pnl-inp pnl-num"
                                value={b.cellRef}
                                onChange={(e) => updateBinding(b.id, { cellRef: e.target.value.toUpperCase() })}
                              />
                            </td>
                          </>
                        )}
                        <td>
                          <button type="button" className="tool" onClick={() => removeBinding(b.id)}>
                            Remove
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        </div>
        <footer className="modal-foot">
          {targetMode === "xlsx" ? (
            <>
              <button
                type="button"
                className="tool"
                disabled={busy || bindings.length === 0}
                onClick={() => void createLinkedWorkbook()}
              >
                Create Linked .xlsx…
              </button>
              <button
                type="button"
                className="tool"
                data-testid="qlink-export-amqty"
                disabled={busy || (bindings.length === 0 && sources.every((s) => s.markups.length === 0))}
                onClick={() => void exportAmqty()}
              >
                {tr("qlink.exportAmqty")}
              </button>
            </>
          ) : null}
          <span className="spacer" />
          <button type="button" className="tool" onClick={onClose}>{tr("submittal.cancel")}</button>
          {targetMode === "sequence" ? (
            <button
              type="button"
              className="btn"
              disabled={busy || !seqSnapshot || bindings.length === 0}
              onClick={() => void syncSequenceSheet()}
            >
              {busy ? "Pushing…" : "Push Quantities to Sequence"}
            </button>
          ) : (
            <button
              type="button"
              className="btn"
              disabled={busy || !workbookBytes || bindings.length === 0}
              onClick={() => void syncLoadedWorkbook()}
            >
              {busy ? "Syncing…" : "Sync & Save .xlsx…"}
            </button>
          )}
        </footer>
      </div>
    </div>
  );
}
