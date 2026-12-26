import { useEffect, useMemo, useRef, useState } from "react";
import { useT } from "./useT";
import { Select } from "./common/Select";
import { useModalEscape } from "./useModalEscape";
import {
  computePreviewLayout,
  formatUnitValue,
  pointsPerUnit,
  type NewPdfUnit,
} from "./newPdfPreview";
import {
  PAGE_TEMPLATES,
  orientedSize,
  type Orientation,
  type PageTemplate,
} from "../engine/export/newPdf";

/**
 * File ▸ New PDF dialog (Feature_list "New PDF"). Pick a standard template (or
 * Custom W×H), orientation, units, and page count; shows a live scaled page
 * preview with calibrated rulers before creating the blank PDF.
 */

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

function orientDims(a: number, b: number, orientation: Orientation): { width: number; height: number } {
  const short = Math.min(a, b);
  const long = Math.max(a, b);
  return orientation === "landscape" ? { width: long, height: short } : { width: short, height: long };
}

export function NewPdfDialog({ open, onClose, onCreate }: Props) {
  const tr = useT();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const [templateId, setTemplateId] = useState("letter");
  const [orientation, setOrientation] = useState<Orientation>("portrait");
  const [unit, setUnit] = useState<NewPdfUnit>("in");
  const [pageCount, setPageCount] = useState("1");
  // Custom size, entered in current `unit` (portrait convention: short side is width in portrait).
  const [customW, setCustomW] = useState("8.5");
  const [customH, setCustomH] = useState("11");

  const isCustom = templateId === CUSTOM;
  const ppu = pointsPerUnit(unit);

  // The oriented size shown in the read-only W/H fields for a standard template.
  const shownSize = useMemo(() => {
    if (isCustom) return null;
    const t = tmplById(templateId);
    if (!t) return null;
    const { width, height } = orientedSize(t, orientation);
    return {
      w: formatUnitValue(width / ppu, unit),
      h: formatUnitValue(height / ppu, unit),
      widthPt: width,
      heightPt: height,
    };
  }, [isCustom, templateId, orientation, ppu, unit]);

  const count = Math.max(1, Math.floor(Number(pageCount) || 0));
  const cw = Number(customW);
  const ch = Number(customH);
  const customValid = isCustom ? cw > 0 && ch > 0 && Number.isFinite(cw) && Number.isFinite(ch) : true;
  const valid = customValid && count >= 1;

  const previewSizePt = useMemo(() => {
    if (isCustom) {
      if (cw > 0 && ch > 0 && Number.isFinite(cw) && Number.isFinite(ch)) {
        return orientDims(cw * ppu, ch * ppu, orientation);
      }
      return orientDims(8.5 * 72, 11 * 72, orientation);
    }
    return shownSize ? { width: shownSize.widthPt, height: shownSize.heightPt } : { width: 612, height: 792 };
  }, [isCustom, cw, ch, ppu, orientation, shownSize]);

  const preview = useMemo(
    () => computePreviewLayout(previewSizePt.width, previewSizePt.height, unit),
    [previewSizePt.width, previewSizePt.height, unit],
  );

  useModalEscape(open, onClose, { capture: true });

  useEffect(() => {
    if (!open) return;
    const id = window.setTimeout(() => dialogRef.current?.focus(), 0);
    return () => window.clearTimeout(id);
  }, [open]);

  if (!open) return null;

  const handleUnitChange = (nextUnit: NewPdfUnit) => {
    if (nextUnit === unit) return;
    const oldPpu = pointsPerUnit(unit);
    const nextPpu = pointsPerUnit(nextUnit);
    if (isCustom && cw > 0 && ch > 0 && Number.isFinite(cw) && Number.isFinite(ch)) {
      setCustomW(formatUnitValue((cw * oldPpu) / nextPpu, nextUnit));
      setCustomH(formatUnitValue((ch * oldPpu) / nextPpu, nextUnit));
    }
    setUnit(nextUnit);
  };

  const create = () => {
    if (!valid) return;
    let width: number;
    let height: number;
    if (isCustom) {
      ({ width, height } = orientDims(cw * ppu, ch * ppu, orientation));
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

  const unitLabel = unit;
  const pxPerUnit = preview.scalePxPerPt * ppu;
  const shownStack = Math.min(3, Math.max(0, count - 1));

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        ref={dialogRef}
        className="modal modal--wide newpdf-modal"
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={tr("dlg.newPdf.title")}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={onKey}
      >
        <header className="modal-head">
          <strong>{tr("dlg.newPdf.title")}</strong>
        </header>
        <div className="modal-body">
          <div className="newpdf-layout">
            <div className="newpdf-form">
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
                <span>Units</span>
                <Select<NewPdfUnit>
                  value={unit}
                  ariaLabel="Units"
                  onChange={handleUnitChange}
                  options={[
                    { value: "in", label: "Inches (in)" },
                    { value: "mm", label: "Millimetres (mm)" },
                    { value: "pt", label: "Points (pt)" },
                  ]}
                />
              </label>
              <label className="frow">
                <span>Width ({unitLabel})</span>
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
                <span>Height ({unitLabel})</span>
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

            <div className="newpdf-preview">
              <svg
                className="newpdf-preview-svg"
                viewBox={`0 0 ${preview.viewW} ${preview.viewH}`}
                role="img"
                aria-label="Page preview with rulers"
                data-testid="newpdf-preview-svg"
              >
                {/* Top & left ruler backgrounds */}
                <rect x={0} y={0} width={preview.viewW} height={preview.rulerPx} className="newpdf-ruler-bg" />
                <rect x={0} y={0} width={preview.rulerPx} height={preview.viewH} className="newpdf-ruler-bg" />
                <line
                  x1={0}
                  y1={preview.rulerPx}
                  x2={preview.viewW}
                  y2={preview.rulerPx}
                  className="newpdf-ruler-tick"
                />
                <line
                  x1={preview.rulerPx}
                  y1={0}
                  x2={preview.rulerPx}
                  y2={preview.viewH}
                  className="newpdf-ruler-tick"
                />
                <text
                  x={preview.rulerPx / 2}
                  y={preview.rulerPx / 2 + 3}
                  textAnchor="middle"
                  className="newpdf-ruler-unit"
                >
                  {unitLabel}
                </text>

                {/* Top ruler ticks + labels */}
                {preview.topTicks.minors.map((v) => {
                  const x = preview.sheetX + v * pxPerUnit;
                  return (
                    <line
                      key={`tm-${v}`}
                      x1={x}
                      y1={preview.rulerPx - 4}
                      x2={x}
                      y2={preview.rulerPx}
                      className="newpdf-ruler-tick"
                    />
                  );
                })}
                {preview.topTicks.majors.map((v) => {
                  const x = preview.sheetX + v * pxPerUnit;
                  return (
                    <g key={`tM-${v}`}>
                      <line
                        x1={x}
                        y1={preview.rulerPx - 9}
                        x2={x}
                        y2={preview.rulerPx}
                        className="newpdf-ruler-tick"
                      />
                      <text x={x + 2} y={10} className="newpdf-ruler-label">
                        {v}
                      </text>
                    </g>
                  );
                })}

                {/* Left ruler ticks + labels */}
                {preview.leftTicks.minors.map((v) => {
                  const y = preview.sheetY + v * pxPerUnit;
                  return (
                    <line
                      key={`lm-${v}`}
                      x1={preview.rulerPx - 4}
                      y1={y}
                      x2={preview.rulerPx}
                      y2={y}
                      className="newpdf-ruler-tick"
                    />
                  );
                })}
                {preview.leftTicks.majors.map((v) => {
                  const y = preview.sheetY + v * pxPerUnit;
                  return (
                    <g key={`lM-${v}`}>
                      <line
                        x1={preview.rulerPx - 9}
                        y1={y}
                        x2={preview.rulerPx}
                        y2={y}
                        className="newpdf-ruler-tick"
                      />
                      <text
                        x={preview.rulerPx - 11}
                        y={y + 3}
                        textAnchor="end"
                        className="newpdf-ruler-label"
                      >
                        {v}
                      </text>
                    </g>
                  );
                })}

                {/* Subtle stacked sheets when multi-page */}
                {Array.from({ length: shownStack }, (_, i) => {
                  const off = (shownStack - i) * 3;
                  return (
                    <rect
                      key={`st-${i}`}
                      x={preview.sheetX + off}
                      y={preview.sheetY + off}
                      width={preview.sheetW}
                      height={preview.sheetH}
                      className="newpdf-sheet-stack"
                    />
                  );
                })}

                {/* Active blank sheet */}
                <rect
                  x={preview.sheetX}
                  y={preview.sheetY}
                  width={preview.sheetW}
                  height={preview.sheetH}
                  className="newpdf-sheet"
                />
                <text
                  x={preview.sheetX + preview.sheetW / 2}
                  y={preview.sheetY + preview.sheetH / 2 + 3}
                  textAnchor="middle"
                  className="newpdf-sheet-text"
                >
                  {formatUnitValue(preview.widthUnits, unit)} × {formatUnitValue(preview.heightUnits, unit)} {unitLabel}
                </text>
              </svg>
              <div className="newpdf-meta" data-testid="newpdf-preview-meta">
                {Math.round(preview.widthPt)} × {Math.round(preview.heightPt)} pt ·{" "}
                {orientation === "portrait" ? "Portrait" : "Landscape"} · {count}{" "}
                {count === 1 ? "page" : "pages"}
              </div>
            </div>
          </div>
        </div>
        <footer className="modal-foot">
          <span className="spacer" />
          <button className="tool" onClick={onClose}>{tr("submittal.cancel")}</button>
          <button className="btn" onClick={create} disabled={!valid}>{tr("dlg.labels.create")}</button>
        </footer>
      </div>
    </div>
  );
}
