import { useEffect, useRef, useState } from "react";
import { Select } from "./common/Select";
import { ColorField } from "./common/ColorField";
import { useColorFieldText } from "./colorFieldText";
import { useT } from "./useT";
import { useModalEscape } from "./useModalEscape";

export interface InsertTextBlockParams {
  text: string;
  fontSize: number;
  colorHex: string;
  fontFamily: "helvetica" | "times" | "courier";
  xPt: number;
  yPt: number;
}

/** Modal dialog for `Edit ▸ PDF Content ▸ Insert Text Block…` (direct `pdf-lib` content stream write). */
export function InsertTextBlockDialog({
  open,
  pageNumber,
  defaultX = 72,
  defaultY = 700,
  onCancel,
  onInsert,
  onPickOnSheet,
}: {
  open: boolean;
  pageNumber: number;
  defaultX?: number;
  defaultY?: number;
  onCancel: () => void;
  onInsert: (params: InsertTextBlockParams) => Promise<void> | void;
  onPickOnSheet?: () => void;
}) {
  const tr = useT();
  const colorFieldText = useColorFieldText();
  const dialogRef = useRef<HTMLDivElement>(null);
  const [text, setText] = useState("");
  const [fontSize, setFontSize] = useState(12);
  const [colorHex, setColorHex] = useState("#111111");
  const [fontFamily, setFontFamily] = useState<"helvetica" | "times" | "courier">("helvetica");
  const [xPt, setXPt] = useState(defaultX);
  const [yPt, setYPt] = useState(defaultY);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      setXPt(Math.round(defaultX * 10) / 10);
      setYPt(Math.round(defaultY * 10) / 10);
    }
  }, [open, defaultX, defaultY]);

  useModalEscape(open, onCancel, { capture: true });

  if (!open) return null;

  const submit = async () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    try {
      await onInsert({ text, fontSize, colorHex, fontFamily, xPt, yPt });
      setText("");
      onCancel();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onCancel}>
      <div
        ref={dialogRef}
        className="modal dlg-modal--sm"
        role="dialog"
        aria-modal="true"
        aria-label={tr("dlg.insertText.title")}
        data-testid="insert-text-block-dialog"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="modal-head">
          <strong>{tr("dlg.insertText.title")}</strong>
          <span className="hint">Page {pageNumber}</span>
        </header>
        <div className="dlg-body dlg-form">
          <textarea
            className="pnl-inp dlg-textarea"
            rows={4}
            placeholder="Enter text to write onto the PDF content layer…"
            aria-label="Text block content"
            data-testid="insert-text-content"
            value={text}
            autoFocus
            onChange={(e) => setText(e.target.value)}
          />
          <div className="dlg-row-inline--wrap">
            <label className="pnl-check">
              Font
              <Select<"helvetica" | "times" | "courier">
                className="pnl-inp"
                ariaLabel="Text font family"
                value={fontFamily}
                onChange={(v) => setFontFamily(v)}
                options={[
                  { value: "helvetica", label: "Helvetica" },
                  { value: "times", label: "Times Roman" },
                  { value: "courier", label: "Courier" },
                ]}
              />
            </label>
            <label className="pnl-check">
              Size (pt)
              <input
                type="number"
                min={4}
                max={200}
                className="pnl-inp dlg-num-xs"
                aria-label="Font size in points"
                value={fontSize}
                onChange={(e) => setFontSize(Number(e.target.value) || 12)}
              />
            </label>
            <span className="pnl-check">
              Color
              <ColorField
                text={colorFieldText}
                allowNone={false}
                ariaLabel="Text color"
                value={colorHex}
                onChange={(v) => v && setColorHex(v)}
              />
            </span>
          </div>
          <div className="dlg-row-inline--wrap">
            <label className="pnl-check">
              X (pt)
              <input
                type="number"
                className="pnl-inp dlg-num-xs"
                aria-label="X position in points"
                value={xPt}
                onChange={(e) => setXPt(Number(e.target.value) || 0)}
              />
            </label>
            <label className="pnl-check">
              Y (pt)
              <input
                type="number"
                className="pnl-inp dlg-num-xs"
                aria-label="Y position in points"
                value={yPt}
                onChange={(e) => setYPt(Number(e.target.value) || 0)}
              />
            </label>
            {onPickOnSheet && (
              <button
                type="button"
                className="tool"
                data-testid="insert-text-pick-on-sheet"
                onClick={onPickOnSheet}
              >
                Pick on Sheet…
              </button>
            )}
          </div>
        </div>
        <footer className="modal-foot">
          <span className="spacer" />
          <button type="button" className="tool" onClick={onCancel}>
            Cancel
          </button>
          <button
            type="button"
            className="btn"
            data-testid="insert-text-submit"
            disabled={busy || !text.trim()}
            onClick={() => void submit()}
          >
            {busy ? "Inserting…" : "Insert Text"}
          </button>
        </footer>
      </div>
    </div>
  );
}
