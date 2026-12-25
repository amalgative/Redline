import { useEffect, useMemo, useState } from "react";
import { useT } from "./useT";
import { parsePageRange } from "../engine/export/pageOps";
import { useModalEscape } from "./useModalEscape";

/**
 * Document ▸ Extract Pages dialog (Feature_list "Extract Pages": removes or copies
 * one or more pages to a new PDF). The user gives a page range; "Delete pages
 * after extracting" turns the copy into a move (the source loses them, undoably).
 */

interface Props {
  open: boolean;
  pageCount: number;
  /** Current page (0-based) — seeds the default range. */
  currentPage: number;
  initialRange?: string;
  onClose: () => void;
  /** Extract the given 0-based logical page indices; if `deleteAfter`, also remove them. */
  onExtract: (indices: number[], deleteAfter: boolean) => void;
}

export function ExtractPagesDialog({ open, pageCount, currentPage, initialRange, onClose, onExtract }: Props) {
  const tr = useT();
  const [range, setRange] = useState(initialRange ?? "");
  const [deleteAfter, setDeleteAfter] = useState(false);
  useEffect(() => {
    if (open) setRange(initialRange ?? "");
  }, [open, initialRange]);

  // Blank range defaults to the current page; otherwise parse the entry.
  const indices = useMemo(() => {
    const text = range.trim();
    if (!text) return [Math.min(Math.max(currentPage, 0), pageCount - 1)];
    return parsePageRange(text, pageCount);
  }, [range, currentPage, pageCount]);

  // Guard: never allow deleting every page (a document must keep ≥1 page).
  const wouldEmpty = deleteAfter && indices.length >= pageCount;
  const valid = indices.length > 0 && !wouldEmpty;

  useModalEscape(open, onClose, { capture: true });

  if (!open) return null;

  const submit = () => {
    if (!valid) return;
    onExtract(indices, deleteAfter);
    onClose();
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") submit();
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-label={tr("dlg.extract.title")}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={onKey}
      >
        <header className="modal-head">
          <strong>{tr("dlg.extract.title")}</strong>
        </header>
        <div className="modal-body">
          <p className="hint">
            Copy pages to a new PDF. The document has <strong>{pageCount}</strong>{" "}
            {pageCount === 1 ? "page" : "pages"}.
          </p>
          <label className="frow">
            <span>Pages</span>
            <input
              type="text"
              autoFocus
              placeholder={`e.g. 1-3, 5 (default: page ${currentPage + 1})`}
              value={range}
              onChange={(e) => setRange(e.target.value)}
            />
          </label>
          <p className="hint">
            {indices.length > 0
              ? `Will extract ${indices.length} ${indices.length === 1 ? "page" : "pages"}: ${indices
                  .map((i) => i + 1)
                  .join(", ")}.`
              : "Enter a valid page range."}
          </p>
          <label className="frow">
            <span>Delete pages after extracting</span>
            <input
              type="checkbox"
              checked={deleteAfter}
              onChange={(e) => setDeleteAfter(e.target.checked)}
            />
          </label>
          {wouldEmpty && (
            <p className="hint" style={{ color: "var(--danger)" }}>
              Can’t delete every page — a document must keep at least one page.
            </p>
          )}
        </div>
        <footer className="modal-foot">
          <span className="spacer" />
          <button className="tool" onClick={onClose}>{tr("submittal.cancel")}</button>
          <button className="btn" onClick={submit} disabled={!valid}>{tr("dlg.extract.run")}</button>
        </footer>
      </div>
    </div>
  );
}
