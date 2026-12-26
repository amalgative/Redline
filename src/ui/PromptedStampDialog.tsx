import { useEffect, useState } from "react";
import { useT } from "./useT";
import type { CustomTool, StampPromptField } from "../engine/settings/schema";
import { useModalEscape } from "./useModalEscape";
import { Select } from "./common/Select";

export interface PromptedStampDialogProps {
  open: boolean;
  tool: CustomTool | null;
  onClose: () => void;
  onConfirm: (values: Record<string, string>) => void;
}

function seedValues(fields: readonly StampPromptField[]): Record<string, string> {
  const out: Record<string, string> = {};
  const today = new Date().toISOString().slice(0, 10);
  for (const f of fields) {
    if (f.kind === "checkbox") {
      out[f.id] = f.defaultValue === "true" || f.defaultValue === "Yes" ? "Yes" : "No";
    } else if (f.kind === "date") {
      out[f.id] = f.defaultValue || today;
    } else if (f.kind === "select") {
      out[f.id] = f.defaultValue || f.options?.[0] || "";
    } else {
      out[f.id] = f.defaultValue ?? "";
    }
  }
  return out;
}

/**
 * Placement-time prompt dialog for dynamic composite stamps that declare
 * `promptFields`. Resolves both `{field:<id>}` and `{prompt:<Label>}` keys.
 */
export function PromptedStampDialog({ open, tool, onClose, onConfirm }: PromptedStampDialogProps) {
  const tr = useT();
  const fields = tool?.promptFields ?? [];
  const [values, setValues] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!open || !tool) return;
    setValues(seedValues(tool.promptFields ?? []));
  }, [open, tool?.id]);

  useModalEscape(open, onClose, { capture: true });

  if (!open || !tool || !fields.length) return null;

  const missingRequired = fields.some((f) => f.required && !(values[f.id] ?? "").trim());

  const submit = () => {
    if (missingRequired) return;
    const resolved: Record<string, string> = {};
    for (const f of fields) {
      const val = values[f.id] ?? "";
      resolved[f.id] = val;
      resolved[f.label] = val;
    }
    onConfirm(resolved);
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-label={tr("dlg.promptStamp.title", { name: tool.name })}
        data-testid="prompted-stamp-dialog"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !missingRequired) {
            e.preventDefault();
            submit();
          }
        }}
      >
        <header className="modal-head">
          <strong>{tool.name}</strong>
        </header>
        <div className="modal-body dlg-body dlg-form">
          <p className="hint">Fill in the dynamic stamp fields before placing on the sheet.</p>
          {fields.map((f, idx) => (
            <label className="frow" key={f.id}>
              <span>
                {f.label}
                {f.required ? " *" : ""}
              </span>
              {f.kind === "select" ? (
                <Select<string>
                  value={values[f.id] ?? ""}
                  ariaLabel={f.label}
                  onChange={(v) => setValues((cur) => ({ ...cur, [f.id]: v }))}
                  options={(f.options ?? []).map((o) => ({ value: o, label: o }))}
                />
              ) : f.kind === "checkbox" ? (
                <input
                  type="checkbox"
                  checked={values[f.id] === "Yes"}
                  onChange={(e) => setValues((cur) => ({ ...cur, [f.id]: e.target.checked ? "Yes" : "No" }))}
                />
              ) : (
                <input
                  type={f.kind === "date" ? "date" : "text"}
                  autoFocus={idx === 0}
                  value={values[f.id] ?? ""}
                  onChange={(e) => setValues((cur) => ({ ...cur, [f.id]: e.target.value }))}
                />
              )}
            </label>
          ))}
        </div>
        <footer className="modal-foot">
          <span className="spacer" />
          <button type="button" className="tool" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn" disabled={missingRequired} onClick={submit}>
            Place Stamp
          </button>
        </footer>
      </div>
    </div>
  );
}
