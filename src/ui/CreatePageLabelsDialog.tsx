import { useEffect, useMemo, useRef, useState } from "react";
import { useT } from "./useT";
import { Select } from "./common/Select";
import { parsePageRange } from "../engine/export/pageOps";
import { useModalEscape } from "./useModalEscape";

/**
 * Document ▸ Create Page Labels dialog (Feature_list "Create Page Labels": create
 * labels from bookmarks or a selected region). "From Bookmarks" uses each page's
 * first outline title; "From Page Region" reads the text inside a selected
 * rectangle on every page (Bluebeam's same-region-per-sheet model).
 */

export type LabelSource = "bookmarks" | "region";

interface Props {
  open: boolean;
  pageCount: number;
  /** Whether a single rectangle markup is already selected (region mode can use it). */
  hasRegion: boolean;
  onClose: () => void;
  onCreate: (source: LabelSource, indices: number[]) => void;
  /** Region mode: enter the draw-a-rectangle tool for the given page range. */
  onDrawRegion: (indices: number[]) => void;
}

export function CreatePageLabelsDialog({ open, pageCount, hasRegion, onClose, onCreate, onDrawRegion }: Props) {
  const tr = useT();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const [source, setSource] = useState<LabelSource>("bookmarks");
  const [range, setRange] = useState("");

  const indices = useMemo(() => {
    const text = range.trim();
    if (!text) return Array.from({ length: pageCount }, (_, i) => i);
    return parsePageRange(text, pageCount);
  }, [range, pageCount]);

  const valid = indices.length > 0;

  useModalEscape(open, onClose, { capture: true });

  useEffect(() => {
    if (!open) return;
    const id = window.setTimeout(() => dialogRef.current?.focus(), 0);
    return () => window.clearTimeout(id);
  }, [open]);

  if (!open) return null;

  const submit = () => {
    if (!valid) return;
    onCreate(source, indices);
    onClose();
  };

  const drawRegion = () => {
    if (!valid) return;
    onDrawRegion(indices);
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
        aria-label={tr("dlg.labels.title")}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={onKey}
      >
        <header className="modal-head">
          <strong>{tr("dlg.labels.title")}</strong>
        </header>
        <div className="modal-body">
          <label className="frow">
            <span>From</span>
            <Select<LabelSource>
              value={source}
              ariaLabel="Label source"
              onChange={setSource}
              options={[
                { value: "bookmarks", label: "Bookmarks" },
                { value: "region", label: "Page region" },
              ]}
            />
          </label>
          <label className="frow">
            <span>Pages</span>
            <input
              type="text"
              autoFocus
              placeholder={`all (1-${pageCount})`}
              value={range}
              onChange={(e) => setRange(e.target.value)}
            />
          </label>
          {source === "bookmarks" ? (
            <p className="hint">
              Each page’s first bookmark title becomes its label. Pages with no bookmark are left unchanged.
            </p>
          ) : (
            <p className="hint">
              Draw a rectangle on the page — the text inside that area is read on every page in range to
              label each sheet.{hasRegion ? " Or use the rectangle you already have selected." : ""}
            </p>
          )}
        </div>
        <footer className="modal-foot">
          <span className="spacer" />
          <button className="tool" onClick={onClose}>{tr("submittal.cancel")}</button>
          {source === "region" ? (
            <>
              {hasRegion && (
                <button className="tool" onClick={submit} disabled={!valid}>Use selected</button>
              )}
              <button className="btn" onClick={drawRegion} disabled={!valid}>{tr("dlg.labels.drawRegion")}</button>
            </>
          ) : (
            <button className="btn" onClick={submit} disabled={!valid}>{tr("dlg.labels.create")}</button>
          )}
        </footer>
      </div>
    </div>
  );
}
