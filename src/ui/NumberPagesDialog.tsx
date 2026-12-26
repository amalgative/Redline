import { useEffect, useMemo, useState } from "react";
import { useT } from "./useT";
import { Select } from "./common/Select";
import { parsePageRange } from "../engine/export/pageOps";
import { LABEL_STYLES, buildLabel, type LabelStyle } from "../engine/pages/labelScheme";
import { useModalEscape } from "./useModalEscape";

/**
 * Document ▸ Number Pages dialog (Feature_list "Number Pages"). Applies a
 * numbering scheme — style + prefix + start-at — to a page range, producing a
 * label override per page (which the exporter bakes into /PageLabels).
 */

interface Props {
  open: boolean;
  pageCount: number;
  initialRange?: string;
  onClose: () => void;
  /** Apply labels: array of {page (0-based), label}. */
  onApply: (labels: { page: number; label: string }[]) => void;
}

export function NumberPagesDialog({ open, pageCount, initialRange, onClose, onApply }: Props) {
  const tr = useT();
  const [range, setRange] = useState(initialRange ?? "");
  useEffect(() => {
    if (open) setRange(initialRange ?? "");
  }, [open, initialRange]);
  const [style, setStyle] = useState<LabelStyle>("decimal");
  const [prefix, setPrefix] = useState("");
  const [start, setStart] = useState("1");

  const indices = useMemo(() => {
    const text = range.trim();
    if (!text) return Array.from({ length: pageCount }, (_, i) => i); // blank = all
    return parsePageRange(text, pageCount);
  }, [range, pageCount]);

  const startNum = Math.floor(Number(start));
  const startValid = Number.isFinite(startNum) && (style === "none" || startNum >= 1);
  const valid = indices.length > 0 && startValid;

  // Preview the first few resulting labels.
  const preview = useMemo(() => {
    if (!valid) return "";
    return indices
      .slice(0, 4)
      .map((_, k) => buildLabel(prefix, style, startNum, k) || "(blank)")
      .join(", ") + (indices.length > 4 ? ", …" : "");
  }, [valid, indices, prefix, style, startNum]);

  useModalEscape(open, onClose, { capture: true });

  if (!open) return null;

  const submit = () => {
    if (!valid) return;
    onApply(indices.map((page, k) => ({ page, label: buildLabel(prefix, style, startNum, k) })));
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
        aria-label={tr("dlg.numPages.title")}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={onKey}
      >
        <header className="modal-head">
          <strong>{tr("dlg.numPages.title")}</strong>
        </header>
        <div className="modal-body">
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
          <label className="frow">
            <span>Style</span>
            <Select<LabelStyle> value={style} ariaLabel="Numbering style" onChange={setStyle} options={LABEL_STYLES} />
          </label>
          <label className="frow">
            <span>Prefix</span>
            <input type="text" placeholder="e.g. A-" value={prefix} onChange={(e) => setPrefix(e.target.value)} />
          </label>
          {style !== "none" && (
            <label className="frow">
              <span>Start at</span>
              <input type="number" step={1} value={start} onChange={(e) => setStart(e.target.value)} />
            </label>
          )}
          <p className="hint">
            {valid
              ? `${indices.length} ${indices.length === 1 ? "page" : "pages"} → ${preview}`
              : "Enter a valid range and start value."}
          </p>
        </div>
        <footer className="modal-foot">
          <span className="spacer" />
          <button className="tool" onClick={onClose}>{tr("submittal.cancel")}</button>
          <button className="btn" onClick={submit} disabled={!valid}>{tr("dlg.hf.apply")}</button>
        </footer>
      </div>
    </div>
  );
}
