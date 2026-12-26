import { useEffect, useMemo, useRef, useState } from "react";
import { useT } from "./useT";
import { Select } from "./common/Select";
import { useModalEscape } from "./useModalEscape";
import { inferDisciplineFromSheet } from "../engine/pages/titleBlockWizard";
import { dedupeSplitFilenames } from "../engine/export/pageOps";

/**
 * Document ▸ Split Document dialog: split into separate PDFs by Page Count,
 * File Size, Sheet Name (one PDF per page label), or Discipline group.
 */

export type SplitMode = "count" | "size" | "sheet" | "discipline";

export function buildSplitGroups(
  mode: "sheet" | "discipline",
  pageCount: number,
  pageLabels?: readonly string[],
): { label: string; pages: number[] }[] {
  if (mode === "sheet") {
    return Array.from({ length: pageCount }, (_, i) => {
      const raw = (pageLabels?.[i] ?? "").trim();
      return { label: raw || `Page ${i + 1}`, pages: [i] };
    });
  }
  const byDisc = new Map<string, number[]>();
  for (let i = 0; i < pageCount; i++) {
    const raw = (pageLabels?.[i] ?? "").trim();
    const disc = inferDisciplineFromSheet(raw) || "General";
    const list = byDisc.get(disc) ?? [];
    list.push(i);
    byDisc.set(disc, list);
  }
  return [...byDisc.entries()].map(([label, pages]) => ({ label, pages }));
}

interface Props {
  open: boolean;
  pageCount: number;
  pageLabels?: readonly string[];
  onClose: () => void;
  /** Split by `mode`: `value` is pages-per-file (count) or max MB per file (size). */
  onSplit: (mode: SplitMode, value: number) => void;
}

export function SplitDocumentDialog({ open, pageCount, pageLabels, onClose, onSplit }: Props) {
  const tr = useT();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const [mode, setMode] = useState<SplitMode>("count");
  const [pagesPer, setPagesPer] = useState("1");
  const [maxMb, setMaxMb] = useState("5");

  const per = Math.max(1, Math.floor(Number(pagesPer) || 0));
  const mb = Number(maxMb);
  const namedPreview = useMemo(() => {
    if (mode !== "sheet" && mode !== "discipline") return [];
    const groups = buildSplitGroups(mode, pageCount, pageLabels);
    const names = dedupeSplitFilenames(groups.map((g) => g.label));
    return groups.map((g, i) => ({ filename: `${names[i]!}.pdf`, pages: g.pages }));
  }, [mode, pageCount, pageLabels]);

  const valid =
    mode === "count"
      ? per >= 1
      : mode === "size"
        ? mb > 0 && Number.isFinite(mb)
        : namedPreview.length > 0;

  // For page-count mode, preview how many files result.
  const fileEstimate = useMemo(
    () => (mode === "count" ? Math.ceil(pageCount / per) : mode === "size" ? null : namedPreview.length),
    [mode, pageCount, per, namedPreview.length],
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
        aria-label={tr("dlg.split.title")}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={onKey}
      >
        <header className="modal-head">
          <strong>{tr("dlg.split.title")}</strong>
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
                { value: "sheet", label: "By sheet name" },
                { value: "discipline", label: "By discipline" },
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
          ) : mode === "size" ? (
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
          ) : (
            <div className="dlg-scroll" data-testid="split-preview-list" style={{ maxHeight: 160 }}>
              <ul className="pnl-list">
                {namedPreview.slice(0, 50).map((item, i) => (
                  <li key={`${i}-${item.filename}`}>
                    {item.filename} ({item.pages.length === 1 ? `p.${item.pages[0]! + 1}` : `${item.pages.length} pages`})
                  </li>
                ))}
                {namedPreview.length > 50 && (
                  <li className="hint">…and {namedPreview.length - 50} more files</li>
                )}
              </ul>
            </div>
          )}
          <p className="hint">
            {mode === "count"
              ? `Creates ${fileEstimate} ${fileEstimate === 1 ? "file" : "files"}.`
              : mode === "size"
                ? "Each file grows page-by-page up to the size limit (a single oversized page becomes its own file)."
                : `Creates ${fileEstimate} ${fileEstimate === 1 ? "file" : "files"} named from sheet labels${mode === "discipline" ? " and inferred disciplines" : ""}.`}
          </p>
        </div>
        <footer className="modal-foot">
          <span className="spacer" />
          <button className="tool" onClick={onClose}>{tr("submittal.cancel")}</button>
          <button className="btn" onClick={submit} disabled={!valid}>{tr("dlg.split.run")}</button>
        </footer>
      </div>
    </div>
  );
}
