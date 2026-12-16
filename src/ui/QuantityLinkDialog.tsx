import { useEffect, useMemo, useRef, useState } from "react";
import {
  applyQuantityLinksToXlsx,
  buildLinkedTemplateXlsx,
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
import { useSpacesStore } from "../state/spacesStore";
import { Select } from "./common/Select";
import { useModalEscape } from "./useModalEscape";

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
  { value: "area", label: "Area" },
  { value: "volume", label: "Volume" },
];

export function QuantityLinkDialog({ open, onClose, onDone, onError }: Props) {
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

  const sources = useMemo<QuantitySourceDoc[]>(
    () =>
      documents.map((d) => ({
        docName: d.name,
        markups: (scenes[d.id] ?? EMPTY_SCENE).markups,
        calibration: calByDoc[d.id] ?? null,
        spaces: spacesByDoc[d.id]?.spaces ?? [],
      })),
    [documents, scenes, calByDoc, spacesByDoc],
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
  const [docName, setDocName] = useState("");
  const [sheetName, setSheetName] = useState("Takeoff");
  const [cellRef, setCellRef] = useState("B2");
  const [busy, setBusy] = useState(false);

  useModalEscape(open && !busy, onClose, { capture: true });

  useEffect(() => {
    if (!open) return;
    if (!subject && availableSubjects.length > 0) setSubject(availableSubjects[0]!);
    const id = window.setTimeout(() => dialogRef.current?.focus(), 0);
    return () => window.clearTimeout(id);
  }, [open, subject, availableSubjects]);

  if (!open) return null;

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

  const handleAdd = () => {
    if (!subject.trim() || !/^[A-Za-z]{1,3}\d+$/.test(cellRef.trim())) return;
    addBinding({
      subject: subject.trim(),
      space: space.trim() || undefined,
      metric,
      docName: docName.trim() || undefined,
      sheetName: sheetName.trim() || "Takeoff",
      cellRef: cellRef.trim().toUpperCase(),
    });
    const m = /^([A-Za-z]+)(\d+)$/.exec(cellRef.trim().toUpperCase());
    if (m) setCellRef(`${m[1]}${Number(m[2]) + 1}`);
  };

  return (
    <div className="modal-backdrop" onClick={busy ? undefined : onClose}>
      <div
        ref={dialogRef}
        className="modal"
        style={{ width: 680, maxWidth: "95vw" }}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label="Quantity Link (.xlsx)"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="modal-head">
          <strong>Quantity Link (.xlsx)</strong>
          <span className="hint">{workbookName ? workbookName.split(/[/\\]/).pop() : "No target workbook loaded"}</span>
        </header>
        <div className="modal-body" style={{ display: "grid", gap: 10 }}>
          <div className="frow">
            <button type="button" className="tool" disabled={busy} onClick={() => void loadWorkbook()}>
              Load Existing .xlsx…
            </button>
            <span className="hint">
              {workbookBytes
                ? `Loaded (${sheets.length} sheet${sheets.length === 1 ? "" : "s"}: ${sheets.join(", ")})`
                : "Load a bid/estimate workbook to update cells directly while preserving formulas and styling."}
            </span>
          </div>

          <fieldset style={{ border: "1px solid var(--border-subtle)", borderRadius: 6, padding: 10 }}>
            <legend className="hint">Add cell binding</legend>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 110px 110px 80px auto", gap: 6, alignItems: "center" }}>
              <input
                type="text"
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
                list="amed-qlink-sheets"
                placeholder="Sheet"
                value={sheetName}
                onChange={(e) => setSheetName(e.target.value)}
              />
              <input
                type="text"
                placeholder="B2"
                value={cellRef}
                onChange={(e) => setCellRef(e.target.value)}
              />
              <button
                type="button"
                className="tool"
                disabled={busy || !subject.trim() || !/^[A-Za-z]{1,3}\d+$/.test(cellRef.trim())}
                onClick={handleAdd}
              >
                Add
              </button>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6, marginTop: 6 }}>
              <input
                type="text"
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
          </fieldset>

          <div style={{ maxHeight: 220, overflow: "auto", border: "1px solid var(--border-subtle)", borderRadius: 6 }}>
            {bindings.length === 0 ? (
              <p className="hint" style={{ padding: 12 }}>
                No Quantity Link bindings yet. Add a binding above to sync live counts, lengths, areas, or volumes into spreadsheet cells.
              </p>
            ) : (
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
                <thead>
                  <tr style={{ textAlign: "left", borderBottom: "1px solid var(--border-subtle)" }}>
                    <th style={{ padding: "6px 8px" }}>Subject / Filter</th>
                    <th style={{ padding: "6px 8px" }}>Metric</th>
                    <th style={{ padding: "6px 8px" }}>Live Total</th>
                    <th style={{ padding: "6px 8px" }}>Sheet</th>
                    <th style={{ padding: "6px 8px" }}>Cell</th>
                    <th style={{ padding: "6px 8px" }} />
                  </tr>
                </thead>
                <tbody>
                  {bindings.map((b) => {
                    const val = computeQuantityValue(b, sources);
                    return (
                      <tr key={b.id} style={{ borderBottom: "1px solid var(--border-subtle)" }}>
                        <td style={{ padding: "5px 8px" }}>
                          <strong>{b.subject}</strong>
                          {b.space ? ` · Space: ${b.space}` : ""}
                          {b.docName ? ` · ${b.docName}` : ""}
                        </td>
                        <td style={{ padding: "5px 8px" }}>{b.metric}</td>
                        <td style={{ padding: "5px 8px", fontVariantNumeric: "tabular-nums" }}>{val}</td>
                        <td style={{ padding: "5px 8px" }}>
                          <input
                            type="text"
                            style={{ width: 96 }}
                            value={b.sheetName}
                            onChange={(e) => updateBinding(b.id, { sheetName: e.target.value })}
                          />
                        </td>
                        <td style={{ padding: "5px 8px" }}>
                          <input
                            type="text"
                            style={{ width: 64 }}
                            value={b.cellRef}
                            onChange={(e) => updateBinding(b.id, { cellRef: e.target.value.toUpperCase() })}
                          />
                        </td>
                        <td style={{ padding: "5px 8px", textAlign: "right" }}>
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
          <button
            type="button"
            className="tool"
            disabled={busy || bindings.length === 0}
            onClick={() => void createLinkedWorkbook()}
          >
            Create Linked .xlsx…
          </button>
          <span className="spacer" />
          <button type="button" className="tool" onClick={onClose}>Cancel</button>
          <button
            type="button"
            className="btn"
            disabled={busy || !workbookBytes || bindings.length === 0}
            onClick={() => void syncLoadedWorkbook()}
          >
            {busy ? "Syncing…" : "Sync & Save .xlsx…"}
          </button>
        </footer>
      </div>
    </div>
  );
}
