import { useEffect, useRef, useState } from "react";
import { useT } from "./useT";
import {
  DEFAULT_SANITIZE_OPTIONS,
  analyzeForSanitize,
  buildSanitizeDiff,
  sanitizePdf,
  type SanitizeDiffRow,
  type SanitizeFinding,
  type SanitizeOptionId,
  type SanitizeOptions,
  type SanitizeResult,
} from "../engine/documents/sanitize";
import { formatSize } from "../engine/documents/optimize";
import { describeWriteFailure } from "../engine/documents/encryption";
import { useModalEscape } from "./useModalEscape";

interface Props {
  open: boolean;
  documentName: string;
  bytes: ArrayBuffer | null;
  onClose: () => void;
  onSave: (bytes: Uint8Array, suggestedName: string) => void;
}

/**
 * Document ▸ Sanitize Document…
 * Analyzes metadata, hidden application data, thumbnails, scripts, attachments,
 * hidden layers, and optional comments/links/form values, then saves a sanitized
 * PDF copy without modifying the open original.
 */
export function SanitizeDialog({ open, documentName, bytes, onClose, onSave }: Props) {
  const tr = useT();
  const [findings, setFindings] = useState<SanitizeFinding[] | null>(null);
  const [options, setOptions] = useState<SanitizeOptions>(DEFAULT_SANITIZE_OPTIONS);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<SanitizeResult | null>(null);
  const [diffRows, setDiffRows] = useState<SanitizeDiffRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const started = useRef(false);
  useEffect(() => {
    if (!open) {
      started.current = false;
      return;
    }
    if (started.current) return;
    started.current = true;
    setResult(null);
    setDiffRows(null);
    setError(null);
    setFindings(null);
    setOptions(DEFAULT_SANITIZE_OPTIONS);
    if (bytes) {
      void analyzeForSanitize(bytes.slice(0))
        .then(setFindings)
        .catch((e) => setError(describeWriteFailure(e)));
    }
  }, [open, bytes]);

  useModalEscape(open && !busy, onClose);

  if (!open) return null;

  const toggle = (id: SanitizeOptionId) => {
    setResult(null);
    setDiffRows(null);
    setOptions((o) => ({ ...o, [id]: !o[id] }));
  };

  const run = async () => {
    if (!bytes) return;
    setBusy(true);
    setError(null);
    try {
      const res = await sanitizePdf(bytes.slice(0), options);
      setResult(res);
      if (findings) {
        const afterAb = res.bytes.buffer.slice(res.bytes.byteOffset, res.bytes.byteOffset + res.bytes.byteLength) as ArrayBuffer;
        const afterFindings = await analyzeForSanitize(afterAb);
        setDiffRows(buildSanitizeDiff(findings, afterFindings));
      }
    } catch (e) {
      setError(describeWriteFailure(e));
    } finally {
      setBusy(false);
    }
  };

  const anySelectedPresent =
    findings?.some((f) => f.present && options[f.id]) ?? false;

  const base = documentName.replace(/\.pdf$/i, "");
  const save = () => {
    if (!result) return;
    onSave(result.bytes, `${base}-sanitized.pdf`);
    onClose();
  };

  return (
    <div className="modal-backdrop" onClick={busy ? undefined : onClose}>
      <div
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-label={tr("dlg.sanitize.title")}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="modal-head">
          <strong>{tr("dlg.sanitize.title")}</strong>
        </header>
        <div className="modal-body">
          <p className="hint">
            Removes hidden information and metadata from <strong>{documentName}</strong> into a new PDF copy (original untouched).
          </p>
          {!findings && !error && <p className="hint">Scanning document…</p>}
          {findings && (
            <div className="opt-list">
              {findings.map((f) => (
                <label key={f.id} className={`opt-row${f.present ? "" : " opt-absent"}`}>
                  <input
                    type="checkbox"
                    checked={f.present && options[f.id]}
                    disabled={!f.present || busy}
                    onChange={() => toggle(f.id)}
                  />
                  <span className="opt-text">
                    <span className="opt-label">
                      {f.label}
                      {f.present ? <em> — {f.count} found</em> : <em> — none</em>}
                    </span>
                    <span className="hint">{f.note}</span>
                  </span>
                </label>
              ))}
            </div>
          )}

          {result && (
            <div className="compare-result">
              {result.removed.length > 0 ? (
                <>
                  Sanitized {result.removed.length} categor{result.removed.length === 1 ? "y" : "ies"} ·{" "}
                  {formatSize(result.before)} → {formatSize(result.after)}.
                </>
              ) : (
                <>No matching hidden data was present to remove.</>
              )}
              {diffRows && diffRows.length > 0 && (
                <table className="pnl-list" data-testid="sanitize-diff-table" style={{ width: "100%", marginTop: 8, fontSize: 12 }}>
                  <thead>
                    <tr>
                      <th align="left">Category</th>
                      <th align="right">Before</th>
                      <th align="right">After</th>
                      <th align="right">Removed</th>
                    </tr>
                  </thead>
                  <tbody>
                    {diffRows.filter((r) => r.before > 0 || r.removed > 0).map((r) => (
                      <tr key={r.key}>
                        <td>{r.label}</td>
                        <td align="right">{r.before}</td>
                        <td align="right">{r.after}</td>
                        <td align="right">{r.removed}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          )}

          {error && <p className="hint warn">{error}</p>}
        </div>
        <footer className="modal-foot">
          <span className="spacer" />
          <button type="button" className="tool" disabled={busy} onClick={onClose}>
            {tr("submittal.cancel")}
          </button>
          {result ? (
            <button type="button" className="btn" onClick={save}>
              {tr("dlg.sanitize.save")}
            </button>
          ) : (
            <button
              type="button"
              className="btn"
              disabled={!bytes || busy || !anySelectedPresent}
              title={!anySelectedPresent ? "Select at least one detected item to remove" : undefined}
              onClick={() => void run()}
            >
              {busy ? tr("dlg.sanitize.running") : tr("dlg.sanitize.run")}
            </button>
          )}
        </footer>
      </div>
    </div>
  );
}
