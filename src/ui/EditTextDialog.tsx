import { useEffect, useRef, useState } from "react";
import type { PageTextRun } from "../engine/edit/pageText";
import { FontPicker } from "./FontPicker";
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
  onApply: (text: string) => void;
  onApplyInFont: (text: string, family: string) => void;
  onClose: () => void;
}) {
  const [text, setText] = useState("");
  const [family, setFamily] = useState("");
  useEffect(() => {
    if (missing && !family) setFamily(suggestions[0] ?? "Helvetica");
  }, [missing, suggestions, family]);
  const input = useRef<HTMLInputElement>(null);
  useModalEscape(!!run && !busy, onClose, { capture: true });
  useEffect(() => {
    if (!run) return;
    setText(run.text ?? "");
    setTimeout(() => input.current?.select(), 0);
  }, [run]);
  if (!run) return null;
  return (
    <div className="modal-backdrop" onClick={busy ? undefined : onClose}>
      <div
        className="modal edit-text-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Edit Text"
        data-edit-text-dialog
        onClick={(e) => e.stopPropagation()}
      >
        <header className="modal-head">
          <strong>Edit Text</strong>
        </header>
        <div className="modal-body">
          <p className="hint">
            Changes this text in the drawing itself, in its own font ({run.fontName}, {Math.round(run.size * 10) / 10} pt). Text that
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
                if (e.key === "Enter") onApply(text);
              }}
            />
          </label>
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
            Cancel
          </button>
          {missing ? (
            <button className="btn" onClick={() => onApplyInFont(text, family)} disabled={busy || !family}>
              Replace in {family || "this font"}
            </button>
          ) : (
            <button className="btn" onClick={() => onApply(text)} disabled={busy}>
              Replace
            </button>
          )}
        </footer>
      </div>
    </div>
  );
}
