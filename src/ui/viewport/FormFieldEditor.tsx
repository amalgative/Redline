import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import { runAcroKeystroke, runAcroValidate } from "../../engine/forms/acroJs";
import type { FormField } from "../../engine/forms/forms";
import { useFormsUiStore } from "../../state/formsUiStore";

export interface ActiveFormEditor {
  docId?: string;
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
  const { docId, field, left, top, widthPx, heightPx, fontPx, fieldsMap = {}, docScripts = [] } = active;
  const [draft, setDraft] = useState(field.value);
  const [warnMsg, setWarnMsg] = useState<string | null>(null);
  const settledRef = useRef(false);

  const handleTextChange = (nextVal: string, selStart?: number | null, selEnd?: number | null) => {
    if (field.keystrokeJs) {
      const inserted =
        nextVal.length >= draft.length && nextVal.startsWith(draft)
          ? nextVal.slice(draft.length)
          : nextVal.length <= draft.length
            ? ""
            : nextVal;
      const k = runAcroKeystroke(
        field.keystrokeJs,
        {
          value: draft,
          change: inserted,
          willCommit: false,
          targetName: field.name,
          ...(selStart !== null && selStart !== undefined ? { selStart } : {}),
          ...(selEnd !== null && selEnd !== undefined ? { selEnd } : {}),
        },
        fieldsMap,
        { docScripts },
      );
      if (!k.ok || !k.event.rc) {
        const msg = k.error ?? k.warnings[0] ?? "Character blocked by keystroke script";
        setWarnMsg(msg);
        if (docId) useFormsUiStore.getState().setFieldWarning(docId, field.name, { kind: "keystroke", message: msg });
        return;
      }
      if (typeof k.event.change === "string" && k.event.change !== inserted) {
        const start = selStart ?? draft.length;
        const end = selEnd ?? draft.length;
        nextVal = draft.slice(0, start) + k.event.change + draft.slice(end);
      }
      if (docId && k.uiPatches) {
        for (const [kName, patch] of Object.entries(k.uiPatches)) {
          if (patch.required !== undefined || patch.readonly !== undefined || patch.hidden !== undefined) {
            // UI patches surface validation/read-only state immediately without blocking input
            if (patch.hidden) useFormsUiStore.getState().setFieldWarning(docId, kName, null);
          }
        }
      }
    }
    setWarnMsg(null);
    if (docId) useFormsUiStore.getState().setFieldWarning(docId, field.name, null);
    setDraft(nextVal);
  };

  const finishCommit = (val: string, tabDelta: -1 | 0 | 1 = 0) => {
    if (settledRef.current) return;
    if (field.validateJs && val !== field.value) {
      const v = runAcroValidate(field.validateJs, { value: val, targetName: field.name }, fieldsMap, { docScripts });
      if (!v.ok || !v.event.rc) {
        const msg = v.error ?? v.warnings[0] ?? "Rejected by field validation script";
        setWarnMsg(msg);
        if (docId) useFormsUiStore.getState().setFieldWarning(docId, field.name, { kind: "validation", message: msg });
        return;
      }
    }
    settledRef.current = true;
    setWarnMsg(null);
    if (docId) useFormsUiStore.getState().setFieldWarning(docId, field.name, null);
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
    border: warnMsg ? "2px solid #dc2626" : "2px solid #2563eb",
    borderRadius: 2,
    background: field.fillColor && field.fillColor !== "transparent" ? field.fillColor : "#ffffff",
    color: field.textColor || "#111827",
    boxSizing: "border-box",
    outline: "none",
    zIndex: 420,
  };

  const warningPill = warnMsg ? (
    <div
      role="alert"
      data-testid="form-field-warning"
      style={{
        position: "fixed",
        left,
        top: top + Math.max(18, heightPx) + 4,
        maxWidth: Math.max(220, widthPx),
        padding: "3px 7px",
        fontSize: 11,
        fontFamily: "system-ui, sans-serif",
        background: "#7f1d1d",
        color: "#fee2e2",
        border: "1px solid #ef4444",
        borderRadius: 4,
        zIndex: 425,
        pointerEvents: "none",
      }}
    >
      {warnMsg}
    </div>
  ) : null;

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
      <>
        <textarea
          autoFocus
          aria-label={`Edit form field ${field.name}`}
          value={draft}
          maxLength={field.maxLength}
          title={warnMsg ?? undefined}
          onChange={(e) => handleTextChange(e.target.value, e.currentTarget.selectionStart, e.currentTarget.selectionEnd)}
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
        {warningPill}
      </>
    );
  }

  return (
    <>
      <input
        autoFocus
        aria-label={`Edit form field ${field.name}`}
        type={field.password ? "password" : "text"}
        value={draft}
        maxLength={field.maxLength}
        title={warnMsg ?? undefined}
        onChange={(e) => handleTextChange(e.target.value, e.currentTarget.selectionStart, e.currentTarget.selectionEnd)}
        onBlur={() => finishCommit(draft, 0)}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Escape") {
            e.preventDefault();
            finishCancel();
          } else if (e.key === "Enter") {
            e.preventDefault();
            finishCommit(draft, e.shiftKey ? -1 : 1);
          } else if (e.key === "Tab") {
            e.preventDefault();
            finishCommit(draft, e.shiftKey ? -1 : 1);
          }
        }}
        style={baseStyle}
      />
      {warningPill}
    </>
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
