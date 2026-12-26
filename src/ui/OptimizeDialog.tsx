import { useEffect, useRef, useState } from "react";
import { useT } from "./useT";
import {
  DEFAULT_OPTIMIZE_OPTIONS,
  analyzeDocument,
  formatSize,
  reduceFileSize,
  repairPdf,
  savedPercent,
  type OptimizeCandidate,
  type OptimizeOptionId,
  type OptimizeOptions,
} from "../engine/documents/optimize";
import { describeWriteFailure } from "../engine/documents/encryption";
import { useModalEscape } from "./useModalEscape";

/**
 * Document ▸ Reduce File Size (§289) and ▸ Repair PDF (§291).
 *
 * One dialog, two modes: both load the file, change something structural and
 * write it back, and both have to report a number the user can check.
 *
 * ## The result is offered, never applied in place
 *
 * Neither operation touches the open document. They produce BYTES and a "Save
 * as…" — because both can make things worse in ways only the user can judge: a
 * reduce can grow the file, and a repair can drop content that was damaged
 * beyond recovery. Writing over the original would make either irreversible.
 */

export type OptimizeMode = "reduce" | "repair";

interface Props {
  open: boolean;
  mode: OptimizeMode;
  documentName: string;
  /** The open document's bytes. */
  bytes: ArrayBuffer | null;
  onClose: () => void;
  /** Save the produced file; the caller owns the picker. */
  onSave: (bytes: Uint8Array, suggestedName: string) => void;
}

export function OptimizeDialog({ open, mode, documentName, bytes, onClose, onSave }: Props) {
  const tr = useT();
  const [candidates, setCandidates] = useState<OptimizeCandidate[] | null>(null);
  const [options, setOptions] = useState<OptimizeOptions>(DEFAULT_OPTIMIZE_OPTIONS);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<
    | { kind: "reduce"; before: number; after: number; saved: number; grew: boolean; bytes: Uint8Array }
    | { kind: "repair"; before: number; after: number; notes: string[]; bytes: Uint8Array }
    | null
  >(null);
  const [error, setError] = useState<string | null>(null);

  // Analyse once per opening. ⚠ Keyed to the open TRANSITION, not to `bytes` —
  // the buffer identity changes on unrelated renders, and an effect that both
  // depends on it and calls setState would loop the component.
  const started = useRef(false);
  useEffect(() => {
    if (!open) {
      started.current = false;
      return;
    }
    if (started.current) return;
    started.current = true;
    setResult(null);
    setError(null);
    setCandidates(null);
    setOptions(DEFAULT_OPTIMIZE_OPTIONS);
    if (mode === "reduce" && bytes) {
      void analyzeDocument(bytes.slice(0))
        .then(setCandidates)
        .catch((e) => setError(describeWriteFailure(e)));
    }
  }, [open, mode, bytes]);

  useModalEscape(open && !busy, onClose);

  if (!open) return null;

  const run = async () => {
    if (!bytes) return;
    setBusy(true);
    setError(null);
    try {
      if (mode === "reduce") {
        const r = await reduceFileSize(bytes.slice(0), options);
        setResult({ kind: "reduce", ...r });
      } else {
        const r = await repairPdf(bytes.slice(0));
        setResult({ kind: "repair", ...r });
      }
    } catch (e) {
      setError(describeWriteFailure(e));
    } finally {
      setBusy(false);
    }
  };

  const base = documentName.replace(/\.pdf$/i, "");
  const save = () => {
    if (!result) return;
    onSave(result.bytes, `${base}${mode === "reduce" ? " reduced" : " repaired"}.pdf`);
    onClose();
  };

  const toggle = (id: OptimizeOptionId) =>
    setOptions((o) => ({ ...o, [id]: !o[id] }));

  const title = mode === "reduce" ? "Reduce File Size" : "Repair PDF";

  return (
    <div className="modal-backdrop" onClick={busy ? undefined : onClose}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <header className="modal-head">
          <strong>{title}</strong>
        </header>
        <div className="modal-body">
          {mode === "reduce" ? (
            <>
              <p className="hint">
                Removes unused elements from <strong>{documentName}</strong> into a new PDF copy (original untouched).
              </p>
              {!candidates && !error && <p className="hint">Analysing…</p>}
              {candidates && (
                <div className="opt-list">
                  {candidates.map((c) => (
                    <label key={c.id} className={`opt-row${c.present ? "" : " opt-absent"}`}>
                      <input
                        type="checkbox"
                        checked={options[c.id]}
                        disabled={!c.present}
                        onChange={() => toggle(c.id)}
                      />
                      <span className="opt-text">
                        <span className="opt-label">
                          {c.label}
                          {c.bytes > 0 && <em> — about {formatSize(c.bytes)}</em>}
                          {!c.present && <em> — not in this file</em>}
                        </span>
                        <span className="hint">{c.note}</span>
                      </span>
                    </label>
                  ))}
                </div>
              )}
              <p className="hint">
                ⚠ Images are not recompressed and fonts are not subset. On a scanned drawing,
                whose size is mostly one large image per page, expect little change.
              </p>
            </>
          ) : (
            <p className="hint">
              Rebuilds <strong>{documentName}</strong>&rsquo;s cross-reference table and page tree into a new PDF (genuinely missing content cannot be recovered).
            </p>
          )}

          {/**
            * ⚠⚠ **EVERY ERROR REACHING HERE IS FILTERED BY `describeWriteFailure`,
            * AND THAT IS THE WHOLE POINT OF THIS LINE.**
            *
            * Both `setError` sites used to render `e.message` raw. On an
            * encrypted document pdf-lib's own message is:
            *
            *   "Input document to `PDFDocument.load` is encrypted. You can use
            *    `PDFDocument.load(..., { ignoreEncryption: true })` if you wish
            *    to load the document anyways."
            *
            * — so the dialog handed the user **pdf-lib's advice to pass
            * `ignoreEncryption`**, which `encryption.ts:11` calls a trap, not a
            * workaround: followed, it produces a non-empty file of plausible
            * size whose pages are noise. `ROADMAP.md:267` / §H7.2 recorded this
            * as fixed in batch; it was still live here, and
            * `describeWriteFailure` had **zero callers anywhere in `src/ui/`**.
            *
            * ⚠ Filtered at BOTH sites deliberately. The analyse path is not the
            * one the defect was reported against, but it renders the same class
            * of error from the same library, and leaving it raw would leave the
            * string one code path away from the user again.
            */}
          {error && <p className="hint warn">{error}</p>}
          {busy && <p className="hint">Working…</p>}

          {result && (
            <div className="compare-result">
              <p className="hint">
                {formatSize(result.before)} → <strong>{formatSize(result.after)}</strong>
                {result.kind === "reduce" && !result.grew && (
                  <> — {savedPercent(result.before, result.after)}% smaller.</>
                )}
              </p>
              {result.kind === "reduce" && result.grew && (
                <p className="hint warn">
                  This rewrite made the file <strong>larger</strong>, so there is nothing to
                  gain here — the original is already well packed. Save it anyway only if you
                  wanted the other elements removed.
                </p>
              )}
              {result.kind === "repair" &&
                result.notes.map((n, i) => (
                  <p className="hint" key={i}>
                    {n}
                  </p>
                ))}
            </div>
          )}
        </div>
        <footer className="modal-foot">
          <span className="spacer" />
          <button className="tool" onClick={onClose}>
            {result ? tr("sigreq.close") : tr("submittal.cancel")}
          </button>
          {result ? (
            <button className="btn" onClick={save}>
              {tr("dlg.optimize.saveAs")}
            </button>
          ) : (
            <button
              className="btn"
              onClick={() => void run()}
              disabled={busy || !bytes}
              title={!bytes ? "Open a document first" : busy ? "Working…" : undefined}
            >
              {mode === "reduce" ? "Reduce" : "Repair"}
            </button>
          )}
        </footer>
      </div>
    </div>
  );
}
