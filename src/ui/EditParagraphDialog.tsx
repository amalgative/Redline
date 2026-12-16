import { useEffect, useRef, useState } from "react";
import type { ParagraphSelection } from "../state/editParagraphStore";
import { FontPicker } from "./FontPicker";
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
  onApply: (text: string) => void;
  onApplyInFont: (text: string, family: string) => void;
  onClose: () => void;
}) {
  const [text, setText] = useState("");
  const [family, setFamily] = useState("");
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
  const lines = (n: number) => `${n} line${n === 1 ? "" : "s"}`;
  return (
    <div className="modal-backdrop" onClick={busy ? undefined : onClose}>
      <div
        className="modal edit-text-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Edit Paragraph"
        data-edit-paragraph-dialog
        onClick={(e) => e.stopPropagation()}
      >
        <header className="modal-head">
          <strong>Edit Paragraph</strong>
        </header>
        <div className="modal-body">
          <p className="hint">
            Re-wraps this paragraph of the drawing itself, in its own font ({first.fontName ?? "more than one font"},{" "}
            {Math.round(first.size * 10) / 10} pt), inside its own width. Nothing else on the sheet moves.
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
            Cancel
          </button>
          {missing ? (
            <button
              className="btn"
              data-edit-paragraph-replace-font
              onClick={() => onApplyInFont(text, family)}
              disabled={busy || !family}
            >
              {busy ? "Replacing…" : `Replace in ${family || "this font"}`}
            </button>
          ) : (
            <button className="btn" data-edit-paragraph-replace onClick={() => onApply(text)} disabled={busy}>
              {busy ? "Replacing…" : "Replace"}
            </button>
          )}
        </footer>
      </div>
    </div>
  );
}
