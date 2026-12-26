import { useEffect, useMemo, useRef, useState } from "react";
import { useT } from "./useT";
import { docRegistry } from "../engine/documents/registry";
import {
  buildFormResponsesXlsx,
  collectFormResponses,
  formatFormResponsesCsv,
  formatFormResponsesJson,
  formatFormResponsesXfdf,
  summarizeFormResponses,
  type FormResponseCollection,
  type FormResponseExportFormat,
} from "../engine/forms/formResponseExport";
import { pickDocuments, pickSaveAnyFile, readFileBytes, saveTextViaPicker, writeFileBytes } from "../ipc/commands";
import { useDocumentsStore } from "../state/documentsStore";
import { Select } from "./common/Select";
import { fileNameOf } from "./shell/appDocumentHelpers";
import { useModalEscape } from "./useModalEscape";

interface Props {
  open: boolean;
  onClose: () => void;
  onDone: (msg: string) => void;
  onError: (msg: string) => void;
}

interface ExtraResponseFile {
  id: string;
  name: string;
  path?: string;
  bytes?: ArrayBuffer;
}

const MIME: Record<FormResponseExportFormat, string> = {
  csv: "text/csv",
  json: "application/json",
  xfdf: "application/vnd.adobe.xfdf",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};

export function FormResponseExportDialog({ open, onClose, onDone, onError }: Props) {
  const tr = useT();
  const openDocs = useDocumentsStore((s) => s.documents);
  const [includeOpenDocs, setIncludeOpenDocs] = useState(true);
  const [extraFiles, setExtraFiles] = useState<ExtraResponseFile[]>([]);
  const [format, setFormat] = useState<FormResponseExportFormat>("csv");
  const [collection, setCollection] = useState<FormResponseCollection | null>(null);
  const [busy, setBusy] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setExtraFiles([]);
    setCollection(null);
    setBusy(false);
    setIncludeOpenDocs(useDocumentsStore.getState().documents.length > 0);
  }, [open]);

  useModalEscape(open && !busy, onClose);

  const sourceCount = (includeOpenDocs ? openDocs.length : 0) + extraFiles.length;

  const addPdfFiles = async () => {
    try {
      const picked = await pickDocuments();
      if (!picked.length) return;
      setExtraFiles((prev) => [
        ...prev,
        ...picked.map((p, i) => ({
          id: `${Date.now()}-${prev.length + i}-${Math.random().toString(36).slice(2, 6)}`,
          path: p,
          name: fileNameOf(p),
        })),
      ]);
      setCollection(null);
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    }
  };

  const onAddPickedFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    try {
      const loaded: ExtraResponseFile[] = [];
      for (let i = 0; i < fileList.length; i++) {
        const file = fileList[i]!;
        const bytes = await file.arrayBuffer();
        loaded.push({
          id: `${Date.now()}-${i}-${Math.random().toString(36).slice(2, 6)}`,
          name: file.name,
          bytes,
        });
      }
      setExtraFiles((prev) => [...prev, ...loaded]);
      setCollection(null);
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    }
  };

  const gather = async (): Promise<FormResponseCollection> => {
    const inputs: { name: string; bytes: ArrayBuffer }[] = [];
    if (includeOpenDocs) {
      for (const d of openDocs) {
        const rt = docRegistry.get(d.id);
        if (rt) inputs.push({ name: d.name, bytes: rt.pdfBytes.slice(0) });
      }
    }
    for (const f of extraFiles) {
      if (f.bytes) inputs.push({ name: f.name, bytes: f.bytes });
      else if (f.path) inputs.push({ name: f.name, bytes: await readFileBytes(f.path) });
    }
    return await collectFormResponses(inputs);
  };

  const preview = async () => {
    if (!sourceCount || busy) return;
    setBusy(true);
    try {
      setCollection(await gather());
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const exportAll = async () => {
    if (!sourceCount || busy) return;
    setBusy(true);
    try {
      const col = collection ?? (await gather());
      setCollection(col);
      if (col.documents.length === 0) {
        onError("No readable PDF, XFDF, or FDF response files found.");
        return;
      }
      if (format === "xlsx") {
        const bytes = buildFormResponsesXlsx(col);
        const path = await pickSaveAnyFile("form-responses.xlsx");
        if (path) {
          await writeFileBytes(path, bytes);
          onDone(
            `Exported ${col.fieldNames.length} field(s) across ${col.documents.length} file(s) as XLSX.`,
          );
          onClose();
        }
        return;
      }
      const text =
        format === "csv"
          ? formatFormResponsesCsv(col)
          : format === "xfdf"
            ? formatFormResponsesXfdf(col)
            : formatFormResponsesJson(col);
      const saved = await saveTextViaPicker(
        `form-responses.${format}`,
        format,
        text,
        MIME[format],
      );
      if (saved) {
        onDone(
          `Exported ${col.fieldNames.length} field(s) across ${col.documents.length} file(s) as ${format.toUpperCase()}.`,
        );
        onClose();
      }
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const previewFields = useMemo(() => collection?.fieldNames.slice(0, 6) ?? [], [collection]);
  const summary = useMemo(() => (collection ? summarizeFormResponses(collection) : null), [collection]);

  if (!open) return null;

  return (
    <div className="modal-backdrop" onClick={busy ? undefined : onClose}>
      <div
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-label={tr("dlg.formData.title")}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="modal-head">
          <strong>{tr("dlg.formData.title")}</strong>
          <span className="hint">Aggregate form responses across PDF, XFDF, and FDF files</span>
        </header>
        <div className="modal-body">
          {openDocs.length > 0 && (
            <label className="frow">
              <span>Include open documents ({openDocs.length})</span>
              <input
                type="checkbox"
                checked={includeOpenDocs}
                disabled={busy}
                onChange={(e) => {
                  setIncludeOpenDocs(e.target.checked);
                  setCollection(null);
                }}
              />
            </label>
          )}

          <div className="pnl-row-wrap">
            <input
              ref={fileInputRef}
              type="file"
              accept=".pdf,.xfdf,.fdf,application/pdf,application/vnd.adobe.xfdf,application/vnd.fdf"
              multiple
              hidden
              data-testid="form-resp-file-input"
              onChange={(e) => {
                void onAddPickedFiles(e.target.files);
                e.target.value = "";
              }}
            />
            <button
              type="button"
              className="tool"
              data-testid="form-resp-add-files"
              disabled={busy}
              onClick={() => fileInputRef.current?.click()}
            >
              + Add PDF / XFDF / FDF…
            </button>
            <button type="button" className="tool" disabled={busy} onClick={() => void addPdfFiles()}>
              + Add PDFs…
            </button>
            <span className="hint">
              {sourceCount === 0
                ? "Select filled PDF, XFDF, or FDF files (or open PDFs first)."
                : `${sourceCount} source file${sourceCount === 1 ? "" : "s"} selected`}
            </span>
          </div>

          {extraFiles.length > 0 && (
            <div className="opt-list">
              {extraFiles.map((f) => (
                <div className="opt-row" key={f.id}>
                  <span className="opt-text">
                    <span className="opt-label">{f.name}</span>
                  </span>
                  <button
                    type="button"
                    className="tool danger"
                    disabled={busy}
                    onClick={() => {
                      setExtraFiles((prev) => prev.filter((x) => x.id !== f.id));
                      setCollection(null);
                    }}
                  >
                    Remove
                  </button>
                </div>
              ))}
            </div>
          )}

          <label className="frow" data-testid="form-resp-format">
            <span>Export format</span>
            <Select<FormResponseExportFormat>
              value={format}
              ariaLabel="Export format"
              disabled={busy}
              onChange={setFormat}
              options={[
                { value: "csv", label: "CSV table (one row per response)" },
                { value: "xlsx", label: "Spreadsheet (.xlsx with Summary)" },
                { value: "json", label: "JSON structured responses" },
                { value: "xfdf", label: "XFDF form data" },
              ]}
            />
          </label>

          <div className="frow">
            <button type="button" className="tool" disabled={busy || sourceCount === 0} onClick={() => void preview()}>
              {busy ? "Scanning…" : "Scan Responses"}
            </button>
            {collection && (
              <span className="hint">
                {collection.documents.length} file(s), {collection.fieldNames.length} distinct field(s)
                {collection.skipped.length > 0 ? `, ${collection.skipped.length} skipped` : ""}
              </span>
            )}
          </div>

          {summary && summary.documentCount > 0 && (
            <div className="form-resp-summary" data-testid="form-resp-summary">
              <span className="form-resp-pill">{summary.documentCount} response{summary.documentCount === 1 ? "" : "s"}</span>
              <span className="form-resp-pill">{summary.fieldCount} field{summary.fieldCount === 1 ? "" : "s"}</span>
              <span className="form-resp-pill">{summary.avgCompletionPct}% filled</span>
              {summary.fields.slice(0, 4).map((f) => (
                <span key={f.name} className="form-resp-pill" title={f.topValue ? `Top value: ${f.topValue} (${f.topValueCount})` : "No values"}>
                  {f.name}: {f.completionPct}%
                </span>
              ))}
            </div>
          )}

          {collection && collection.documents.length > 0 && (
            <div className="opt-list">
              {collection.documents.map((doc) => (
                <div className="opt-row" key={doc.documentName}>
                  <span className="opt-text">
                    <span className="opt-label">{doc.documentName}</span>
                    <span className="hint">
                      {previewFields.length === 0
                        ? "No AcroForm fields"
                        : previewFields.map((k) => `${k}: ${doc.values[k] || "—"}`).join(" · ")}
                    </span>
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
        <footer className="modal-foot">
          <span className="spacer" />
          <button type="button" className="tool" disabled={busy} onClick={onClose}>
            {tr("submittal.cancel")}
          </button>
          <button type="button" className="btn" disabled={busy || sourceCount === 0} onClick={() => void exportAll()}>
            {busy ? tr("dlg.export.running") : `${tr("dlg.export.title")}…`}
          </button>
        </footer>
      </div>
    </div>
  );
}
