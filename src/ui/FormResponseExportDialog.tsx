import { useEffect, useMemo, useState } from "react";
import { docRegistry } from "../engine/documents/registry";
import {
  collectFormResponses,
  formatFormResponsesCsv,
  formatFormResponsesJson,
  formatFormResponsesXfdf,
  type FormResponseCollection,
  type FormResponseExportFormat,
} from "../engine/forms/formResponseExport";
import { pickDocuments, readFileBytes, saveTextViaPicker } from "../ipc/commands";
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

interface ExtraPdf {
  id: string;
  path: string;
  name: string;
}

const MIME: Record<FormResponseExportFormat, string> = {
  csv: "text/csv",
  json: "application/json",
  xfdf: "application/vnd.adobe.xfdf",
};

export function FormResponseExportDialog({ open, onClose, onDone, onError }: Props) {
  const openDocs = useDocumentsStore((s) => s.documents);
  const [includeOpenDocs, setIncludeOpenDocs] = useState(true);
  const [extraFiles, setExtraFiles] = useState<ExtraPdf[]>([]);
  const [format, setFormat] = useState<FormResponseExportFormat>("csv");
  const [collection, setCollection] = useState<FormResponseCollection | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setExtraFiles([]);
    setCollection(null);
    setBusy(false);
    setIncludeOpenDocs(useDocumentsStore.getState().documents.length > 0);
  }, [open]);

  useModalEscape(open && !busy, onClose);

  const sourceCount = (includeOpenDocs ? openDocs.length : 0) + extraFiles.length;

  const addFiles = async () => {
    try {
      const picked = await pickDocuments();
      if (!picked.length) return;
      setExtraFiles((prev) => [
        ...prev,
        ...picked.map((p, i) => ({
          id: `${Date.now()}-${prev.length + i}`,
          path: p,
          name: fileNameOf(p),
        })),
      ]);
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
      inputs.push({ name: f.name, bytes: await readFileBytes(f.path) });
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
        onError("No readable PDFs with form fields found.");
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
          `Exported ${col.fieldNames.length} field(s) across ${col.documents.length} PDF(s) as ${format.toUpperCase()}.`,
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

  if (!open) return null;

  return (
    <div className="modal-backdrop" onClick={busy ? undefined : onClose}>
      <div
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-label="Collect Form Data"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="modal-head">
          <strong>Collect Form Data</strong>
          <span className="hint">Aggregate form responses across one or more PDFs</span>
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

          <div className="frow">
            <button type="button" className="tool" disabled={busy} onClick={() => void addFiles()}>
              + Add PDF Files…
            </button>
            <span className="hint">
              {sourceCount === 0
                ? "Select one or more filled PDFs (or open them first)."
                : `${sourceCount} source PDF${sourceCount === 1 ? "" : "s"} selected`}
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

          <label className="frow">
            <span>Export format</span>
            <Select<FormResponseExportFormat>
              value={format}
              ariaLabel="Export format"
              disabled={busy}
              onChange={setFormat}
              options={[
                { value: "csv", label: "CSV table (one row per PDF)" },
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
                {collection.documents.length} PDF(s), {collection.fieldNames.length} distinct field(s)
                {collection.skipped.length > 0 ? `, ${collection.skipped.length} skipped` : ""}
              </span>
            )}
          </div>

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
            Cancel
          </button>
          <button type="button" className="btn" disabled={busy || sourceCount === 0} onClick={() => void exportAll()}>
            {busy ? "Exporting…" : "Export…"}
          </button>
        </footer>
      </div>
    </div>
  );
}
