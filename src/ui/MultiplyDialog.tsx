import { useEffect, useRef, useState } from "react";
import { useT } from "./useT";
import { useModalEscape } from "./useModalEscape";

/**
 * Edit ▸ Multiply dialog (Bluebeam-style). Lays out a `columns` × `rows` grid of
 * copies of the current selection with a per-axis spacing (canonical PDF points —
 * the offset from one cell's origin to the next). Spacing seeds from the
 * selection's own size so copies tile edge-to-edge by default; the user tweaks
 * from there. The originals stay in the top-left cell.
 */

interface Props {
  open: boolean;
  /** Selection bounds size (canonical pts) used to seed sensible default spacing. */
  selWidth: number;
  selHeight: number;
  onClose: () => void;
  onApply: (opts: { columns: number; rows: number; spacingX: number; spacingY: number }) => void;
}

const clampInt = (v: string, min: number) => Math.max(min, Math.floor(Number(v) || 0));
const round = (n: number) => Math.round(n);

export function MultiplyDialog({ open, selWidth, selHeight, onClose, onApply }: Props) {
  const tr = useT();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const [columns, setColumns] = useState("3");
  const [rows, setRows] = useState("1");
  const [spacingX, setSpacingX] = useState("100");
  const [spacingY, setSpacingY] = useState("100");

  useModalEscape(open, onClose, { capture: true });

  // Each time the dialog opens, seed the spacing from the current selection's size
  // (falling back to 72pt) so copies default to tiling without overlap.
  useEffect(() => {
    if (!open) return;
    setSpacingX(String(round(selWidth > 1 ? selWidth : 72)));
    setSpacingY(String(round(selHeight > 1 ? selHeight : 72)));
    const id = window.setTimeout(() => dialogRef.current?.focus(), 0);
    return () => window.clearTimeout(id);
  }, [open, selWidth, selHeight]);

  if (!open) return null;

  const cols = clampInt(columns, 1);
  const rws = clampInt(rows, 1);
  const sx = Number(spacingX);
  const sy = Number(spacingY);
  const spacingValid = Number.isFinite(sx) && Number.isFinite(sy);
  const total = cols * rws;
  const copies = total - 1; // the originals stay in cell (0,0)
  const valid = spacingValid && copies > 0;

  const submit = () => {
    if (!valid) return;
    onApply({ columns: cols, rows: rws, spacingX: sx, spacingY: sy });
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
        aria-label={tr("dlg.multiply.title")}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={onKey}
      >
        <header className="modal-head">
          <strong>{tr("dlg.multiply.title")}</strong>
        </header>
        <div className="modal-body">
          <label className="frow">
            <span>Columns</span>
            <input type="number" min={1} step={1} autoFocus value={columns} onChange={(e) => setColumns(e.target.value)} />
          </label>
          <label className="frow">
            <span>Rows</span>
            <input type="number" min={1} step={1} value={rows} onChange={(e) => setRows(e.target.value)} />
          </label>
          <label className="frow">
            <span>Spacing X (pt)</span>
            <input type="number" step={1} value={spacingX} onChange={(e) => setSpacingX(e.target.value)} />
          </label>
          <label className="frow">
            <span>Spacing Y (pt)</span>
            <input type="number" step={1} value={spacingY} onChange={(e) => setSpacingY(e.target.value)} />
          </label>
          <p className="hint">
            {valid
              ? `${cols} × ${rws} grid → ${copies} new ${copies === 1 ? "copy" : "copies"}`
              : "Enter a grid larger than 1 × 1."}
          </p>
        </div>
        <footer className="modal-foot">
          <span className="spacer" />
          <button className="tool" onClick={onClose}>Cancel</button>
          <button className="btn" onClick={submit} disabled={!valid}>Create</button>
        </footer>
      </div>
    </div>
  );
}
