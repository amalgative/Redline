import { useEffect, useRef, useState } from "react";
import { useT } from "./useT";
import type { TextRunStyleOverride } from "../engine/edit/pageText";
import type { ParagraphSelection } from "../state/editParagraphStore";
import { FontPicker } from "./FontPicker";
import { ColorField } from "./common/ColorField";
import { useColorFieldText } from "./colorFieldText";
import { useModalEscape } from "./useModalEscape";

/**
 * Edit ▸ PDF Content ▸ Edit Paragraph — `spec.md` §45.2, the dialog the picked paragraph opens.
 *
 * ⚠ It holds the paragraph as ONE flowing text — each line as read from the file, joined by a
 * space — because the line breaks are about to be decided again. A line break typed here is
 * kept as one.
 * ⚠ It says how many lines the text has and will need BEFORE Replace, since more lines are
 * written only into empty space (§45.2.1) and the person should see that coming.
 */
export function EditParagraphDialog({
  selection,
  shown,
  ragged,
  error,
  missing,
  suggestions,
  busy,
  measure,
  onApply,
  onApplyInFont,
  onClose,
}: {
  selection: ParagraphSelection | null;
  /** The paragraph's text as read from the file. */
  shown: string;
  /** The chosen lines do not share a left edge: they will be re-wrapped left-aligned (§45.2.2). */
  ragged: boolean;
  error: string | null;
  missing: string[] | null;
  suggestions: string[];
  busy: boolean;
  /** Lines the text would need, or why it cannot be written — asked as the person types. */
  measure: (text: string) => Promise<{ ok: true; before: number; after: number } | { ok: false; message: string }>;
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
  const [count, setCount] = useState<{ before: number; after: number } | null>(null);
  const [cannot, setCannot] = useState<string | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  useModalEscape(!!selection && !busy, onClose, { capture: true });
  useEffect(() => {
    if (missing && !family) setFamily(suggestions[0] ?? "Helvetica");
  }, [missing, suggestions, family]);
  useEffect(() => {
    if (!selection) return;
    setText(shown);
    setFontSize(Math.round(selection.lines[0].size * 10) / 10);
    setOverrideColor(false);
    setCount(null);
    setCannot(null);
    setTimeout(() => area.current?.focus(), 0);
  }, [selection, shown]);
  useEffect(() => {
    if (!selection) return;
    let live = true;
    // Debounced: each answer re-wraps the whole paragraph.
    const t = setTimeout(() => {
      void measure(text).then((m) => {
        if (!live) return;
        if (m.ok) {
          setCount({ before: m.before, after: m.after });
          setCannot(null);
        } else {
          setCount(null);
          setCannot(m.message);
        }
      });
    }, 250);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [selection, text, measure]);
  if (!selection) return null;
  const first = selection.lines[0];
  const origRounded = Math.round(first.size * 10) / 10;
  const buildStyle = (): TextRunStyleOverride | undefined => {
    const style: TextRunStyleOverride = {};
    if (Math.abs(fontSize - origRounded) > 0.05) style.fontSize = fontSize;
    if (overrideColor) style.colorHex = colorHex;
    return style.fontSize !== undefined || style.colorHex !== undefined ? style : undefined;
  };
  const lines = (n: number) => `${n} line${n === 1 ? "" : "s"}`;
  return (
    <div className="modal-backdrop" onClick={busy ? undefined : onClose}>
      <div
        className="modal edit-text-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={tr("dlg.editPara.title")}
        data-edit-paragraph-dialog
        onClick={(e) => e.stopPropagation()}
      >
        <header className="modal-head">
          <strong>{tr("dlg.editPara.title")}</strong>
        </header>
        <div className="modal-body">
          <p className="hint">
            Re-wraps this paragraph of the drawing itself, in its own font ({first.fontName ?? "more than one font"},{" "}
            {origRounded} pt), inside its own width. Nothing else on the sheet moves.
          </p>
          <textarea
            ref={area}
            className="edit-paragraph-text"
            rows={7}
            aria-label="Paragraph text"
            value={text}
            disabled={busy}
            onChange={(e) => setText(e.target.value)}
          />
          <div className="dlg-row-inline--wrap" data-testid="edit-para-style-row">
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
          <p className="hint" data-edit-paragraph-count>
            {count
              ? count.after === count.before
                ? `${lines(count.before)}, as now.`
                : count.after < count.before
                  ? `${lines(count.before)} now; this needs ${count.after}. The rest is left empty.`
                  : `${lines(count.before)} now; this needs ${count.after}. The extra is written only if the space below is empty.`
              : cannot
                ? ""
                : "…"}
          </p>
          {ragged && (
            <p className="hint" data-edit-paragraph-ragged>
              These lines do not share a left edge. They will be re-wrapped left-aligned, each from where it starts now.
            </p>
          )}
          {(error ?? cannot) && (
            <p className="error" data-edit-paragraph-error>
              {error ?? cannot}
            </p>
          )}
          {missing && (
            <div className="edit-text-other-font" data-edit-paragraph-other-font>
              <p className="hint">
                Or re-wrap it in another font, embedded in the file. It will look different from the text around it.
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
            <button
              className="btn"
              data-edit-paragraph-replace-font
              onClick={() => onApplyInFont(text, family, buildStyle())}
              disabled={busy || !family}
            >
              {busy ? "Replacing…" : `Replace in ${family || "this font"}`}
            </button>
          ) : (
            <button className="btn" data-edit-paragraph-replace onClick={() => onApply(text, buildStyle())} disabled={busy}>
              {busy ? "Replacing…" : "Replace"}
            </button>
          )}
        </footer>
      </div>
    </div>
  );
}
