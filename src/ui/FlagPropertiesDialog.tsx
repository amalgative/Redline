import { useEffect, useState } from "react";
import { FLAG_DEFAULT_COLOR, FLAG_GREEN, type FlagView } from "../engine/flags/flags";
import { useModalEscape } from "./useModalEscape";

/**
 * Flag Properties (Feature_list.md §1600-1613). DISTINCT from a linked flag's
 * Markup Properties, which is the point of the spec section: this dialog owns
 * the title, the colour, and the panel text style — nothing else.
 *
 * - Title and colour apply to BOTH kinds; for a linked flag they write through
 *   to its markup, because the two "cannot be different" (§1607-1608).
 * - Bold/italic is the FLAGS PANEL's text style only. For a linked flag it
 *   deliberately does not touch the markup's font (§1609) — that lives in Markup
 *   Properties.
 * - Set as Default applies to unlinked flags only (§1612), so it is hidden for a
 *   linked one rather than silently doing nothing.
 */

export interface FlagProps {
  title: string;
  color: string;
  bold: boolean;
  italic: boolean;
}

interface Props {
  flag: FlagView | null;
  onClose: () => void;
  onApply: (p: FlagProps, setAsDefault: boolean) => void;
}

/** Red and green are the signature-tab colours; the picker covers anything else. */
const SWATCHES = [FLAG_DEFAULT_COLOR, FLAG_GREEN, "#f9a825", "#1e88e5", "#8e24aa", "#37474f"];

export function FlagPropertiesDialog({ flag, onClose, onApply }: Props) {
  const [title, setTitle] = useState("");
  const [color, setColor] = useState(FLAG_DEFAULT_COLOR);
  const [bold, setBold] = useState(false);
  const [italic, setItalic] = useState(false);
  const [asDefault, setAsDefault] = useState(false);

  // Re-seed from the flag each time the dialog opens on a (possibly different) row.
  useEffect(() => {
    if (!flag) return;
    setTitle(flag.title);
    setColor(flag.color);
    setBold(flag.bold);
    setItalic(flag.italic);
    setAsDefault(false);
  }, [flag]);

  useModalEscape(!!flag, onClose, { capture: true });

  if (!flag) return null;

  const submit = () => {
    onApply({ title: title.trim(), color, bold, italic }, asDefault && !flag.linked);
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
        aria-label="Flag Properties"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={onKey}
      >
        <header className="modal-head">
          <strong>Flag Properties</strong>
          <span className="hint">{flag.linked ? "Linked flag" : "Unlinked flag"}</span>
        </header>
        <div className="modal-body">
          <label className="frow">
            <span>Title</span>
            <input type="text" autoFocus value={title} onChange={(e) => setTitle(e.target.value)} />
          </label>
          <div className="frow">
            <span>Color</span>
            <div className="flag-swatches">
              {SWATCHES.map((c) => (
                <button
                  key={c}
                  type="button"
                  className={`flag-swatch${c.toLowerCase() === color.toLowerCase() ? " sel" : ""}`}
                  style={{ background: c }}
                  title={c}
                  onClick={() => setColor(c)}
                />
              ))}
              <input
                type="color"
                className="flag-color-input"
                value={color}
                onChange={(e) => setColor(e.target.value)}
                title="Custom color"
              />
            </div>
          </div>
          <div className="frow">
            <span>Style</span>
            <div className="flag-style-row">
              <button
                type="button"
                className={`tool${bold ? " active" : ""}`}
                style={{ fontWeight: 700 }}
                onClick={() => setBold(!bold)}
                title="Bold (Flags panel text)"
              >
                B
              </button>
              <button
                type="button"
                className={`tool${italic ? " active" : ""}`}
                style={{ fontStyle: "italic" }}
                onClick={() => setItalic(!italic)}
                title="Italic (Flags panel text)"
              >
                I
              </button>
            </div>
          </div>
          <p className="hint">
            {flag.linked
              ? "Title and color also change this flag's markup on the sheet — they cannot differ. Bold/italic styles the Flags panel row only; the markup's font lives in Markup Properties."
              : "This flag exists only in the Flags panel — it draws nothing on the sheet."}
          </p>
          {!flag.linked && (
            <label className="frow check">
              <input type="checkbox" checked={asDefault} onChange={(e) => setAsDefault(e.target.checked)} />
              <span>Set as Default for new unlinked flags</span>
            </label>
          )}
        </div>
        <footer className="modal-foot">
          <span className="spacer" />
          <button className="tool" onClick={onClose}>Cancel</button>
          <button className="btn" onClick={submit}>OK</button>
        </footer>
      </div>
    </div>
  );
}
