import { useEffect, useMemo, useRef, useState } from "react";
import { Select } from "./common/Select";
import { useModalEscape } from "./useModalEscape";
import {
  PAGE_TEMPLATES,
  orientedSize,
  type Orientation,
  type PageTemplate,
} from "../engine/export/newPdf";

/**
 * File ▸ New PDF dialog (Feature_list "New PDF"). Pick a standard template (or
 * Custom W×H), orientation, and page count; OK creates a blank PDF and opens it.
 * Width/Height are read-only for a standard template (its size is inherent) and
 * editable only for Custom — matching the spec's behavior.
 */

const IN = 72;
const CUSTOM = "custom";

interface Props {
  open: boolean;
  onClose: () => void;
  /** Create a blank PDF of `pageCount` pages at the ORIENTED size (points), then open it. */
  onCreate: (opts: { width: number; height: number; pageCount: number }) => void;
}

function tmplById(id: string): PageTemplate | null {
  return PAGE_TEMPLATES.find((t) => t.id === id) ?? null;
}

export function NewPdfDialog({ open, onClose, onCreate }: Props) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const [templateId, setTemplateId] = useState("letter");
  const [orientation, setOrientation] = useState<Orientation>("portrait");
  const [pageCount, setPageCount] = useState("1");
  // Custom size, entered in inches (portrait convention: width ≤ height applied on create).
  const [customW, setCustomW] = useState("8.5");
  const [customH, setCustomH] = useState("11");

  const isCustom = templateId === CUSTOM;

  // The oriented size shown in the read-only W/H fields for a standard template.
  const shownSize = useMemo(() => {
    if (isCustom) return null;
    const t = tmplById(templateId);
    if (!t) return null;
    const { width, height } = orientedSize(t, orientation);
    return { w: (width / IN).toFixed(2), h: (height / IN).toFixed(2) };
  }, [isCustom, templateId, orientation]);

  const count = Math.max(1, Math.floor(Number(pageCount) || 0));
  const cw = Number(customW);
  const ch = Number(customH);
  const customValid = isCustom ? cw > 0 && ch > 0 && Number.isFinite(cw) && Number.isFinite(ch) : true;
  const valid = customValid && count >= 1;

  useModalEscape(open, onClose, { capture: true });

  useEffect(() => {
    if (!open) return;
    const id = window.setTimeout(() => dialogRef.current?.focus(), 0);
    return () => window.clearTimeout(id);
  }, [open]);

  if (!open) return null;

  const create = () => {
    if (!valid) return;
    let width: number;
    let height: number;
    if (isCustom) {
      // Apply orientation to the raw custom entry (portrait = shorter side is width).
      const a = cw * IN;
      const b = ch * IN;
      const w = Math.min(a, b);
      const h = Math.max(a, b);
      ({ width, height } = orientation === "landscape" ? { width: h, height: w } : { width: w, height: h });
    } else {
      const t = tmplById(templateId)!;
      ({ width, height } = orientedSize(t, orientation));
    }
    onCreate({ width, height, pageCount: count });
    onClose();
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") create();
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        ref={dialogRef}
        className="modal"
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label="New PDF"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={onKey}
      >
        <header className="modal-head">
          <strong>New PDF</strong>
        </header>
        <div className="modal-body">
          <label className="frow">
            <span>Template</span>
            <Select<string>
              value={templateId}
              ariaLabel="Page template"
              onChange={setTemplateId}
              options={[
                ...PAGE_TEMPLATES.map((t) => ({ value: t.id, label: t.label })),
                { value: CUSTOM, label: "Custom…" },
              ]}
            />
          </label>
          <label className="frow">
            <span>Orientation</span>
            <Select<Orientation>
              value={orientation}
              ariaLabel="Orientation"
              onChange={setOrientation}
              options={[
                { value: "portrait", label: "Portrait" },
                { value: "landscape", label: "Landscape" },
              ]}
            />
          </label>
          <label className="frow">
            <span>Width (in)</span>
            {isCustom ? (
              <input
                type="number"
                min={0}
                step="any"
                autoFocus
                value={customW}
                onChange={(e) => setCustomW(e.target.value)}
              />
            ) : (
              <input type="number" value={shownSize?.w ?? ""} readOnly tabIndex={-1} />
            )}
          </label>
          <label className="frow">
            <span>Height (in)</span>
            {isCustom ? (
              <input type="number" min={0} step="any" value={customH} onChange={(e) => setCustomH(e.target.value)} />
            ) : (
              <input type="number" value={shownSize?.h ?? ""} readOnly tabIndex={-1} />
            )}
          </label>
          <label className="frow">
            <span>Page count</span>
            <input
              type="number"
              min={1}
              step={1}
              value={pageCount}
              onChange={(e) => setPageCount(e.target.value)}
            />
          </label>
        </div>
        <footer className="modal-foot">
          <span className="spacer" />
          <button className="tool" onClick={onClose}>Cancel</button>
          <button className="btn" onClick={create} disabled={!valid}>Create</button>
        </footer>
      </div>
    </div>
  );
}
