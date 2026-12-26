import { useEffect, useRef, useState } from "react";
import { useT } from "./useT";
import { useModalEscape } from "./useModalEscape";

/**
 * Document ▸ Replace Pages (Feature_list.md §257, §1891).
 *
 * §257 is the important sentence: *"Replaces the content of the page while
 * keeping the markup information."* This is slip-sheeting — a new revision of a
 * drawing arrives underneath the review that's already on it. Markups, comments
 * and calibration stay put; only what's printed on the sheet changes.
 *
 * The dialog pairs a range of THIS document's pages with a run of pages from the
 * replacement file, in order. Pairing by position (rather than asking for two
 * arbitrary lists) is what makes a multi-sheet slip predictable.
 */

interface Props {
  open: boolean;
  /** Pages in the current document. */
  pageCount: number;
  /** Pages in the picked replacement file; 0 until one is chosen. */
  sourcePageCount: number;
  /** Name of the picked file, for the summary line. */
  sourceName: string | null;
  /** The page the user is on, so the default target is where they're looking. */
  currentPage: number;
  onPickFile: () => void;
  onClose: () => void;
  onApply: (opts: { targets: number[]; sourcePages: number[] }) => void;
}

/** Parse "2-4, 6" into 0-based indices, clamped to `max` and de-duplicated. */
function parseRange(text: string, max: number): number[] {
  const out = new Set<number>();
  for (const part of text.split(",")) {
    const t = part.trim();
    if (!t) continue;
    const m = /^(\d+)\s*(?:-\s*(\d+))?$/.exec(t);
    if (!m) continue;
    const from = Number(m[1]);
    const to = m[2] ? Number(m[2]) : from;
    for (let p = Math.min(from, to); p <= Math.max(from, to); p++) {
      if (p >= 1 && p <= max) out.add(p - 1);
    }
  }
  return [...out].sort((a, b) => a - b);
}

export function ReplacePagesDialog({
  open, pageCount, sourcePageCount, sourceName, currentPage, onPickFile, onClose, onApply,
}: Props) {
  const tr = useT();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const [targetText, setTargetText] = useState("1");
  const [sourceStart, setSourceStart] = useState("1");

  // Default to the page being viewed each time the dialog opens.
  useEffect(() => {
    if (open) {
      setTargetText(String(currentPage + 1));
      setSourceStart("1");
    }
  }, [open, currentPage]);

  useModalEscape(open, onClose, { capture: true });

  useEffect(() => {
    if (!open) return;
    const id = window.setTimeout(() => dialogRef.current?.focus(), 0);
    return () => window.clearTimeout(id);
  }, [open]);

  if (!open) return null;

  const targets = parseRange(targetText, pageCount);
  const start = Math.max(1, Math.min(Number(sourceStart) || 1, Math.max(1, sourcePageCount)));
  const sourcePages = targets.map((_, i) => start - 1 + i);
  const overrun = sourcePageCount > 0 && sourcePages.some((p) => p >= sourcePageCount);
  const valid = sourcePageCount > 0 && targets.length > 0 && !overrun;

  const submit = () => {
    if (!valid) return;
    onApply({ targets, sourcePages });
    onClose();
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        ref={dialogRef}
        className="modal"
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={tr("dlg.replace.title")}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === "Enter") submit();
        }}
      >
        <header className="modal-head">
          <strong>{tr("dlg.replace.title")}</strong>
          <span className="hint">markups stay on the page</span>
        </header>
        <div className="modal-body">
          <div className="frow">
            <span>Replacement file</span>
            <button className="tool" onClick={onPickFile}>
              {sourceName ? "Change…" : "Choose PDF…"}
            </button>
          </div>
          {sourceName && (
            <p className="hint">
              {sourceName} — {sourcePageCount} page{sourcePageCount === 1 ? "" : "s"}
            </p>
          )}

          <label className="frow">
            <span>Pages to replace</span>
            <input
              type="text"
              autoFocus
              value={targetText}
              onChange={(e) => setTargetText(e.target.value)}
              placeholder="e.g. 2-4, 6"
            />
          </label>
          <label className="frow">
            <span>Starting at source page</span>
            <input
              type="number"
              min={1}
              max={Math.max(1, sourcePageCount)}
              value={sourceStart}
              onChange={(e) => setSourceStart(e.target.value)}
              disabled={!sourcePageCount}
            />
          </label>

          <p className="hint">
            {!sourcePageCount
              ? "Choose the PDF whose pages will replace these."
              : !targets.length
                ? "Enter which pages of this document to replace."
                : overrun
                  ? `Not enough source pages: replacing ${targets.length} needs pages ${start}–${start + targets.length - 1}, but the file has ${sourcePageCount}.`
                  : `Replaces ${targets.length} page${targets.length === 1 ? "" : "s"} — this document's ${targets
                      .map((t) => t + 1)
                      .join(", ")} ← source ${sourcePages.map((p) => p + 1).join(", ")}.`}
          </p>
          <p className="hint">
            Markups, comments and scale calibration stay on each page — only the drawing underneath changes.
            The page's own rotation is reset, since any rotation you applied was for the old content.
          </p>
        </div>
        <footer className="modal-foot">
          <span className="spacer" />
          <button className="tool" onClick={onClose}>{tr("submittal.cancel")}</button>
          <button className="btn" onClick={submit} disabled={!valid}>{tr("dlg.replace.run")}</button>
        </footer>
      </div>
    </div>
  );
}
