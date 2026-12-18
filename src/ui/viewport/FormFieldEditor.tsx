import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import { runAcroKeystroke } from "../../engine/forms/acroJs";
import type { FormField } from "../../engine/forms/forms";

export interface ActiveFormEditor {
  field: FormField;
  left: number;
  top: number;
  widthPx: number;
  heightPx: number;
  fontPx: number;
  fieldsMap?: Record<string, string>;
  docScripts?: readonly string[];
}

interface FormFieldEditorProps {
  active: ActiveFormEditor | null;
  onCommit: (field: FormField, value: string, tabDelta?: -1 | 0 | 1) => void;
  onCancel: () => void;
}

function InnerFormFieldEditor({
  active,
  onCommit,
  onCancel,
}: {
  active: ActiveFormEditor;
  onCommit: (field: FormField, value: string, tabDelta?: -1 | 0 | 1) => void;
  onCancel: () => void;
}) {
  const { field, left, top, widthPx, heightPx, fontPx, fieldsMap = {}, docScripts = [] } = active;
  const [draft, setDraft] = useState(field.value);
  const [keyWarn, setKeyWarn] = useState<string | null>(null);
  const settledRef = useRef(false);

  const handleTextChange = (nextVal: string) => {
    if (field.keystrokeJs) {
      const inserted =
        nextVal.length >= draft.length && nextVal.startsWith(draft)
          ? nextVal.slice(draft.length)
          : nextVal;
      const k = runAcroKeystroke(
        field.keystrokeJs,
        { value: draft, change: inserted, willCommit: false, targetName: field.name },
        fieldsMap,
        { docScripts },
      );
      if (!k.ok || !k.event.rc) {
        setKeyWarn(k.error ?? k.warnings[0] ?? "Character blocked by keystroke script");
        return;
      }
    }
    setKeyWarn(null);
    setDraft(nextVal);
  };

  const finishCommit = (val: string, tabDelta: -1 | 0 | 1 = 0) => {
    if (settledRef.current) return;
    settledRef.current = true;
    onCommit(field, val, tabDelta);
  };

  const finishCancel = () => {
    if (settledRef.current) return;
    settledRef.current = true;
    onCancel();
  };

  const baseStyle: React.CSSProperties = {
    position: "fixed",
    left,
    top,
    width: Math.max(24, widthPx),
    height: Math.max(18, heightPx),
    fontSize: fontPx,
    fontFamily: "system-ui, sans-serif",
    padding: "1px 4px",
    margin: 0,
    border: "2px solid #2563eb",
    borderRadius: 2,
    background: field.fillColor && field.fillColor !== "transparent" ? field.fillColor : "#ffffff",
    color: field.textColor || "#111827",
    boxSizing: "border-box",
    outline: "none",
    zIndex: 420,
  };

  if (field.type === "dropdown" || field.type === "listbox") {
    const opts = field.options ?? [];
    if (field.type === "listbox" && field.multiSelect) {
      const selectedValues = draft
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      return (
        <select
          autoFocus
          multiple
          aria-label={`Edit form field ${field.name}`}
          value={selectedValues}
          onChange={(e) => {
            const picked = [...e.currentTarget.selectedOptions].map((o) => o.value).join(", ");
            setDraft(picked);
          }}
          onBlur={() => finishCommit(draft, 0)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Escape") {
              e.preventDefault();
              finishCancel();
            } else if (e.key === "Enter") {
              e.preventDefault();
              finishCommit(draft, 0);
            } else if (e.key === "Tab") {
              e.preventDefault();
              finishCommit(draft, e.shiftKey ? -1 : 1);
            }
          }}
          style={{ ...baseStyle, height: Math.max(heightPx, 64) }}
        >
          {opts.map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </select>
      );
    }

    return (
      <select
        autoFocus
        aria-label={`Edit form field ${field.name}`}
        value={draft}
        onChange={(e) => finishCommit(e.target.value, 0)}
        onBlur={() => finishCancel()}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Escape") {
            e.preventDefault();
            finishCancel();
          } else if (e.key === "Tab") {
            e.preventDefault();
            finishCommit(draft, e.shiftKey ? -1 : 1);
          }
        }}
        style={baseStyle}
      >
        <option value="">(clear)</option>
        {opts.map((o) => (
          <option key={o} value={o}>
            {o}
          </option>
        ))}
        {draft && !opts.includes(draft) && <option value={draft}>{draft}</option>}
      </select>
    );
  }

  if (field.multiline) {
    return (
      <textarea
        autoFocus
        aria-label={`Edit form field ${field.name}`}
        value={draft}
        maxLength={field.maxLength}
        title={keyWarn ?? undefined}
        onChange={(e) => handleTextChange(e.target.value)}
        onBlur={() => finishCommit(draft, 0)}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Escape") {
            e.preventDefault();
            finishCancel();
          } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            finishCommit(draft, 0);
          } else if (e.key === "Tab") {
            e.preventDefault();
            finishCommit(draft, e.shiftKey ? -1 : 1);
          }
        }}
        style={{ ...baseStyle, resize: "none", lineHeight: "1.2" }}
      />
    );
  }

  return (
    <input
      autoFocus
      aria-label={`Edit form field ${field.name}`}
      type={field.password ? "password" : "text"}
      value={draft}
      maxLength={field.maxLength}
      title={keyWarn ?? undefined}
      onChange={(e) => handleTextChange(e.target.value)}
      onBlur={() => finishCommit(draft, 0)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape") {
          e.preventDefault();
          finishCancel();
        } else if (e.key === "Enter") {
          e.preventDefault();
          finishCommit(draft, 0);
        } else if (e.key === "Tab") {
          e.preventDefault();
          finishCommit(draft, e.shiftKey ? -1 : 1);
        }
      }}
      style={baseStyle}
    />
  );
}

/** Portaled inline editor overlay placed directly over a clicked form widget on the sheet. */
export function FormFieldEditor({ active, onCommit, onCancel }: FormFieldEditorProps) {
  if (!active) return null;
  return createPortal(
    <InnerFormFieldEditor key={active.field.id} active={active} onCommit={onCommit} onCancel={onCancel} />,
    document.body,
  );
}
