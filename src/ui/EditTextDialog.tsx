import { useEffect, useRef, useState } from "react";
import { useT } from "./useT";
import type { PageTextRun, TextRunStyleOverride } from "../engine/edit/pageText";
import { FontPicker } from "./FontPicker";
import { ColorField } from "./common/ColorField";
import { useColorFieldText } from "./colorFieldText";
import { useModalEscape } from "./useModalEscape";

/**
 * Edit ▸ PDF Content ▸ Edit Text — `spec.md` §45.1, the dialog a click opens.
 *
 * ⚠ It shows the text EXACTLY as read from the file, so what the user edits is what
 * the page holds, not an approximation of it. A refusal is shown in place, naming the
 * characters the font lacks, and the field stays editable so a different wording can
 * be tried at once.
 */
export function EditTextDialog({
  run,
  error,
  missing,
  suggestions,
  busy,
  onApply,
  onApplyInFont,
  onClose,
}: {
  run: PageTextRun | null;
  error: string | null;
  /** Set when the drawing's own font lacked characters — opens path 2 (§45.1.3). */
  missing: string[] | null;
  /** Installed families to offer, best first. */
  suggestions: string[];
  busy: boolean;
  onApply: (text: string, style?: TextRunStyleOverride) => void;
  onApplyInFont: (text: string, family: string, style?: TextRunStyleOverride) => void;
  onClose: () => void;
}) {
  const tr = useT();
  const colorFieldText = useColorFieldText();
  const [text, setText] = useState("");
  const [family, setFamily] = useState("");
  const [fontSize, setFontSize] = useState<number>(12);
  const [overrideColor, setOverrideColor] = useState(false);
  const [colorHex, setColorHex] = useState("#111111");
  useEffect(() => {
    if (missing && !family) setFamily(suggestions[0] ?? "Helvetica");
  }, [missing, suggestions, family]);
  const input = useRef<HTMLInputElement>(null);
  useModalEscape(!!run && !busy, onClose, { capture: true });
  useEffect(() => {
    if (!run) return;
    setText(run.text ?? "");
    setFontSize(Math.round(run.size * 10) / 10);
    setOverrideColor(false);
    setTimeout(() => input.current?.select(), 0);
  }, [run]);
  if (!run) return null;
  const origRounded = Math.round(run.size * 10) / 10;
  const buildStyle = (): TextRunStyleOverride | undefined => {
    const style: TextRunStyleOverride = {};
    if (Math.abs(fontSize - origRounded) > 0.05) style.fontSize = fontSize;
    if (overrideColor) style.colorHex = colorHex;
    return style.fontSize !== undefined || style.colorHex !== undefined ? style : undefined;
  };
  return (
    <div className="modal-backdrop" onClick={busy ? undefined : onClose}>
      <div
        className="modal edit-text-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={tr("dlg.editText.title")}
        data-edit-text-dialog
        onClick={(e) => e.stopPropagation()}
      >
        <header className="modal-head">
          <strong>{tr("dlg.editText.title")}</strong>
        </header>
        <div className="modal-body">
          <p className="hint">
            Changes this text in the drawing itself, in its own font ({run.fontName}, {origRounded} pt). Text that
            follows it on the line stays where it is.
          </p>
          <label className="frow">
            <span>Text</span>
            <input
              ref={input}
              aria-label="New text"
              value={text}
              disabled={busy}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") onApply(text, buildStyle());
              }}
            />
          </label>
          <div className="dlg-row-inline--wrap" data-testid="edit-text-style-row">
            <label className="pnl-check">
              Size (pt)
              <input
                type="number"
                min={4}
                max={144}
                step={0.5}
                className="pnl-inp dlg-num-xs"
                aria-label="Font size (pt)"
                value={fontSize}
                disabled={busy}
                onChange={(e) => setFontSize(Math.max(4, Math.min(144, Number(e.target.value) || origRounded)))}
              />
            </label>
            <label className="pnl-check">
              <input
                type="checkbox"
                checked={overrideColor}
                disabled={busy}
                onChange={(e) => setOverrideColor(e.target.checked)}
              />
              Override color
            </label>
            {overrideColor && (
              <ColorField
                text={colorFieldText}
                allowNone={false}
                ariaLabel="Text color"
                value={colorHex}
                onChange={(v) => !busy && v && setColorHex(v)}
              />
            )}
          </div>
          {error && (
            <p className="error" data-edit-text-error>
              {error}
            </p>
          )}
          {missing && (
            <div className="edit-text-other-font" data-edit-text-other-font>
              <p className="hint">
                Or write it in another font, embedded in the file. It will look different from the text around it.
                {suggestions[0] && ` ${suggestions[0]} is the closest installed match.`}
              </p>
              <label className="frow">
                <span>Font</span>
                <FontPicker value={family} onChange={setFamily} />
              </label>
            </div>
          )}
        </div>
        <footer className="modal-foot">
          <span className="spacer" />
          <button className="tool" onClick={onClose} disabled={busy}>
            {tr("submittal.cancel")}
          </button>
          {missing ? (
            <button className="btn" onClick={() => onApplyInFont(text, family, buildStyle())} disabled={busy || !family}>
              Replace in {family || "this font"}
            </button>
          ) : (
            <button className="btn" onClick={() => onApply(text, buildStyle())} disabled={busy}>
              Replace
            </button>
          )}
        </footer>
      </div>
    </div>
  );
}
