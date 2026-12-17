import { useEffect, useRef, useState } from "react";
import { usePromptStore } from "../state/promptStore";
import { useT } from "./useT";

/**
 * Themer-consistent text prompt dialog replacing `window.prompt`.
 * Uses only existing `tokens.css` classes (`modal-backdrop`, `modal`,
 * `modal-head`, `modal-body`, `hint`, `frow`, `pnl-input`, `modal-foot`,
 * `spacer`, `tool`, `btn`).
 */
export function PromptDialog() {
  const t = useT();
  const queue = usePromptStore((s) => s.queue);
  const submit = usePromptStore((s) => s.submit);
  const cancel = usePromptStore((s) => s.cancel);

  const pending = queue[0];
  const [value, setValue] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!pending) return;
    setValue(pending.initial);
    const t = setTimeout(() => {
      const el = inputRef.current;
      if (el) {
        el.focus();
        el.select();
      }
    }, 0);
    return () => clearTimeout(t);
  }, [pending?.id, pending?.initial]);

  useEffect(() => {
    if (!pending) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        cancel(pending.id);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [pending?.id, cancel]);

  if (!pending) return null;

  return (
    <div className="modal-backdrop" onClick={() => cancel(pending.id)}>
      <div
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-label={pending.title}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="modal-head">
          <strong>{pending.title}</strong>
        </header>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            submit(pending.id, value);
          }}
        >
          <div className="modal-body">
            {pending.message && (
              <p className="hint" style={{ whiteSpace: "pre-wrap", marginTop: 0 }}>
                {pending.message}
              </p>
            )}
            <label className="frow">
              {pending.label && <span>{pending.label}</span>}
              <input
                ref={inputRef}
                type="text"
                className="pnl-input"
                value={value}
                placeholder={pending.placeholder}
                aria-label={pending.label ?? pending.title}
                autoFocus
                style={{ flex: 1 }}
                onChange={(e) => setValue(e.target.value)}
              />
            </label>
          </div>
          <footer className="modal-foot">
            <span className="spacer" />
            <button type="button" className="tool" onClick={() => cancel(pending.id)}>
              {t("dialog.cancel")}
            </button>
            <button type="submit" className="btn">
              {pending.confirmLabel}
            </button>
          </footer>
        </form>
      </div>
    </div>
  );
}
