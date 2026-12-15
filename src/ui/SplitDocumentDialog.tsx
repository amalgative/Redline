import { useEffect, useMemo, useRef, useState } from "react";
import { Select } from "./common/Select";
import { useModalEscape } from "./useModalEscape";

/**
 * Document ▸ Split Document dialog (Feature_list "Split Document": split into
 * separate files by Page Count or File Size). Produces N new PDFs saved into a
 * chosen folder (desktop) or downloaded one-by-one (web).
 */

export type SplitMode = "count" | "size";

interface Props {
  open: boolean;
  pageCount: number;
  onClose: () => void;
  /** Split by `mode`: `value` is pages-per-file (count) or max MB per file (size). */
  onSplit: (mode: SplitMode, value: number) => void;
}

export function SplitDocumentDialog({ open, pageCount, onClose, onSplit }: Props) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const [mode, setMode] = useState<SplitMode>("count");
  const [pagesPer, setPagesPer] = useState("1");
  const [maxMb, setMaxMb] = useState("5");

  const per = Math.max(1, Math.floor(Number(pagesPer) || 0));
  const mb = Number(maxMb);
  const valid = mode === "count" ? per >= 1 : mb > 0 && Number.isFinite(mb);

  // For page-count mode, preview how many files result.
  const fileEstimate = useMemo(
    () => (mode === "count" ? Math.ceil(pageCount / per) : null),
    [mode, pageCount, per],
  );

  useModalEscape(open, onClose, { capture: true });

  useEffect(() => {
    if (!open) return;
    const id = window.setTimeout(() => dialogRef.current?.focus(), 0);
    return () => window.clearTimeout(id);
  }, [open]);

  if (!open) return null;

  const submit = () => {
    if (!valid) return;
    onSplit(mode, mode === "count" ? per : mb);
    onClose();
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") submit();
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        ref={dialogRef}
        className="modal"
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label="Split Document"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={onKey}
      >
        <header className="modal-head">
          <strong>Split Document</strong>
        </header>
        <div className="modal-body">
          <p className="hint">
            Split the document ({pageCount} {pageCount === 1 ? "page" : "pages"}) into separate PDFs.
          </p>
          <label className="frow">
            <span>Split by</span>
            <Select<SplitMode>
              value={mode}
              ariaLabel="Split mode"
              onChange={setMode}
              options={[
                { value: "count", label: "Page count" },
                { value: "size", label: "File size" },
              ]}
            />
          </label>
          {mode === "count" ? (
            <label className="frow">
              <span>Pages per file</span>
              <input
                type="number"
                min={1}
                step={1}
                autoFocus
                value={pagesPer}
                onChange={(e) => setPagesPer(e.target.value)}
              />
            </label>
          ) : (
            <label className="frow">
              <span>Max size per file (MB)</span>
              <input
                type="number"
                min={0}
                step="any"
                autoFocus
                value={maxMb}
                onChange={(e) => setMaxMb(e.target.value)}
              />
            </label>
          )}
          <p className="hint">
            {mode === "count"
              ? `Creates ${fileEstimate} ${fileEstimate === 1 ? "file" : "files"}.`
              : "Each file grows page-by-page up to the size limit (a single oversized page becomes its own file)."}
          </p>
        </div>
        <footer className="modal-foot">
          <span className="spacer" />
          <button className="tool" onClick={onClose}>Cancel</button>
          <button className="btn" onClick={submit} disabled={!valid}>Split</button>
        </footer>
      </div>
    </div>
  );
}
