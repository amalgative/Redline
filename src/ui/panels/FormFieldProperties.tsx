import { useState } from "react";
import { executeAcroScript } from "../../engine/forms/acroJs";
import type { FormField } from "../../engine/forms/forms";
import type { FieldProperties } from "../../engine/forms/formWrite";
import type {
  DateFormatPattern,
  FormCalcOp,
  FormFieldFormat,
} from "../../engine/forms/formCalc";

export interface FormFieldPropertiesProps {
  field: FormField;
  allFields: readonly FormField[];
  showAllPages: boolean;
  busy: boolean;
  formsDenied: string | undefined;
  buttonJs?: string;
  docScripts?: readonly string[];
  onApplyValue: (f: FormField, value: string) => void | Promise<void>;
  onRename: (f: FormField, nextName: string) => void | Promise<void>;
  onApplyProps: (f: FormField, patch: FieldProperties, label: string) => void | Promise<void>;
  onApplyButtonScript?: (f: FormField, script: string) => void | Promise<void>;
  onMoveResize: (f: FormField, patch: Partial<{ x: number; y: number; width: number; height: number }>) => void | Promise<void>;
  onAddRadioOption: (f: FormField) => void;
  onNote: (msg: string) => void;
}

/**
 * Pure props-driven properties editor for the selected form field in
 * FormsPanel (§1688). Handles values, field rename, flags, display format /
 * built-in calculations, options, and X/Y/W/H geometry without touching stores
 * or the document registry directly.
 */
export function FormFieldProperties({
  field: f,
  allFields,
  showAllPages,
  busy,
  formsDenied,
  buttonJs = "",
  docScripts = [],
  onApplyValue,
  onRename,
  onApplyProps,
  onApplyButtonScript,
  onMoveResize,
  onAddRadioOption,
  onNote,
}: FormFieldPropertiesProps) {
  const isText = f.type === "text";
  const isChoice = f.type === "dropdown" || f.type === "listbox";
  const isRadio = f.type === "radio";
  const isCheckbox = f.type === "checkbox";
  const isSig = f.type === "signature";
  const isButton = f.type === "button";
  const dis = busy || !!formsDenied;
  const disReason = formsDenied ?? "Field updates are in progress";
  const radioOpts = isRadio
    ? [...new Set(allFields.filter((x) => x.name === f.name).map((x) => x.buttonValue).filter((v): v is string => !!v))]
    : [];
  const radioCurrent = isRadio
    ? (allFields.find((x) => x.name === f.name && x.value)?.value ?? f.value)
    : f.value;
  const fmtPt = (n: number) => Number(n.toFixed(1));

  const [scriptsOpen, setScriptsOpen] = useState(
    () => !!(f.keystrokeJs || f.validateJs || (!f.format && f.formatJs) || (!f.calc && f.calculateJs)),
  );
  const [testTrigger, setTestTrigger] = useState<"C" | "F" | "V" | "K">("C");
  const [testInput, setTestInput] = useState(f.value ?? "");
  const [testOut, setTestOut] = useState<string | null>(null);
  const fmt = f.format ?? { kind: "none" as const };
  const fmtMode =
    fmt.kind === "none"
      ? "none"
      : fmt.kind === "number"
        ? fmt.currencySymbol
          ? "currency"
          : "number"
        : fmt.kind === "percent"
          ? "percent"
          : `date:${fmt.pattern}`;
  const otherTextNames = [
    ...new Set(allFields.filter((x) => x.type === "text" && x.name && x.name !== f.name).map((x) => x.name)),
  ];
  const calcOp = f.calc?.op ?? "NONE";
  const calcSources = f.calc?.sources ?? [];
  const setFmtMode = (mode: string) => {
    let next: FormFieldFormat = { kind: "none" };
    if (mode === "number") next = { kind: "number", decimals: fmt.kind === "number" || fmt.kind === "percent" ? fmt.decimals : 2, thousands: true };
    else if (mode === "currency") next = { kind: "number", decimals: fmt.kind === "number" || fmt.kind === "percent" ? fmt.decimals : 2, thousands: true, currencySymbol: "$" };
    else if (mode === "percent") next = { kind: "percent", decimals: fmt.kind === "number" || fmt.kind === "percent" ? fmt.decimals : 1 };
    else if (mode.startsWith("date:")) next = { kind: "date", pattern: mode.slice(5) as DateFormatPattern };
    void onApplyProps(f, { format: next.kind === "none" ? null : next }, "Format updated");
  };

  return (
    <div className="pnl-section">
      <h4>Properties — {f.name || "(unnamed)"}</h4>

      {!isSig && !isButton && isCheckbox ? (
        <label className="pnl-check">
          <input
            type="checkbox"
            checked={/^(true|yes|on|1|checked)$/i.test(f.value.trim())}
            disabled={dis}
            title={dis ? disReason : "Toggle checkbox value"}
            onChange={(e) => void onApplyValue(f, e.target.checked ? "true" : "false")}
          />
          Value: {/^(true|yes|on|1|checked)$/i.test(f.value.trim()) ? "Checked" : "Unchecked"}
        </label>
      ) : !isSig && !isButton ? (
        <label className="pnl-ctl">
          Value
          {isRadio ? (
            <select
              key={`${f.id}-rad-${radioCurrent}`}
              className="pnl-inp"
              value={radioCurrent}
              disabled={dis || radioOpts.length === 0}
              title={dis ? disReason : radioOpts.length === 0 ? "No radio option names found" : "Pick selected radio option"}
              onChange={(e) => void onApplyValue(f, e.target.value)}
            >
              <option value="">(cleared)</option>
              {radioOpts.map((opt) => (
                <option key={opt} value={opt}>{opt}</option>
              ))}
              {radioCurrent && !radioOpts.includes(radioCurrent) && (
                <option value={radioCurrent}>{radioCurrent}</option>
              )}
            </select>
          ) : isChoice ? (
            <select
              key={`${f.id}-ch-${f.value}`}
              className="pnl-inp"
              value={f.value}
              disabled={dis || !(f.options?.length)}
              title={dis ? disReason : !(f.options?.length) ? "Add options below first" : "Pick selected option"}
              onChange={(e) => void onApplyValue(f, e.target.value)}
            >
              <option value="">(cleared)</option>
              {(f.options ?? []).map((opt) => (
                <option key={opt} value={opt}>{opt}</option>
              ))}
              {f.value && !(f.options ?? []).includes(f.value) && (
                <option value={f.value}>{f.value}</option>
              )}
            </select>
          ) : f.multiline ? (
            <textarea
              key={`${f.id}-val-${f.value}`}
              rows={3}
              className="pnl-inp"
              defaultValue={f.value}
              disabled={dis}
              title={dis ? disReason : "Edit field value"}
              onBlur={(e) => {
                if (e.target.value !== f.value) void onApplyValue(f, e.target.value);
              }}
            />
          ) : (
            <input
              key={`${f.id}-val-${f.value}`}
              className="pnl-inp"
              type={f.password ? "password" : "text"}
              defaultValue={f.value}
              disabled={dis}
              title={dis ? disReason : "Edit field value (Enter or blur to apply)"}
              onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
              onBlur={(e) => {
                if (e.target.value !== f.value) void onApplyValue(f, e.target.value);
              }}
            />
          )}
        </label>
      ) : null}

      <label className="pnl-ctl">
        Field name
        <input
          key={`${f.id}-name-${f.name}`}
          className="pnl-inp"
          defaultValue={f.name}
          disabled={dis || !f.name}
          title={dis ? disReason : !f.name ? "Unnamed fields cannot be renamed" : "Rename this field (Enter or blur)"}
          onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
          onBlur={(e) => {
            if (e.target.value.trim() && e.target.value.trim() !== f.name) {
              void onRename(f, e.target.value);
            }
          }}
        />
      </label>

      <label className="pnl-ctl">
        Tooltip (/TU)
        <input
          key={`${f.id}-tu-${f.tooltip ?? ""}`}
          className="pnl-inp"
          data-testid="form-prop-tooltip"
          defaultValue={f.tooltip ?? ""}
          placeholder="Accessible label for screen readers"
          disabled={dis || !f.name}
          title={dis ? disReason : "Accessible tooltip spoken by screen readers (/TU)"}
          onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
          onBlur={(e) => {
            const next = e.target.value.trim();
            if (next !== (f.tooltip ?? "")) {
              void onApplyProps(f, { tooltip: next || null }, next ? "Tooltip updated" : "Tooltip cleared");
            }
          }}
        />
      </label>

      {isRadio && (
        <div>
          <button
            className="tool"
            disabled={dis || !f.name}
            title={dis ? disReason : "Drag another button for this radio group on the sheet"}
            onClick={() => onAddRadioOption(f)}
          >
            + Add Radio Option
          </button>
        </div>
      )}

      <label className="pnl-check">
        <input
          type="checkbox"
          checked={f.readOnly}
          disabled={dis}
          title={dis ? disReason : "Disallow typing or picking a new value"}
          onChange={(e) => void onApplyProps(f, { readOnly: e.target.checked }, "Read-only set")}
        />
        Read-only
      </label>
      <label className="pnl-check">
        <input
          type="checkbox"
          checked={f.required}
          disabled={dis}
          title={dis ? disReason : "Mark field as required before submission"}
          onChange={(e) => void onApplyProps(f, { required: e.target.checked }, "Required set")}
        />
        Required
      </label>
      <label className="pnl-check">
        <input
          type="checkbox"
          checked={f.hidden}
          disabled={dis}
          title={dis ? disReason : "Hide widget on screen and print"}
          onChange={(e) => void onApplyProps(f, { hidden: e.target.checked }, "Visibility set")}
        />
        Hidden
      </label>
      {isText && (
        <>
          <label className="pnl-check">
            <input
              type="checkbox"
              checked={!!f.multiline}
              disabled={dis}
              title={dis ? disReason : "Allow multiple lines of text"}
              onChange={(e) => void onApplyProps(f, { multiline: e.target.checked }, "Multiline set")}
            />
            Multiline
          </label>
          <label className="pnl-check">
            <input
              type="checkbox"
              checked={!!f.password}
              disabled={dis}
              title={dis ? disReason : "Mask entered characters as password"}
              onChange={(e) => void onApplyProps(f, { password: e.target.checked }, "Password set")}
            />
            Password
          </label>
          <label className="pnl-check">
            <input
              type="checkbox"
              checked={!!f.comb}
              disabled={dis}
              title={dis ? disReason : "Fixed character boxes (requires Max length)"}
              onChange={(e) => void onApplyProps(f, { comb: e.target.checked }, "Comb set")}
            />
            Comb
          </label>
          <label className="pnl-ctl">
            Max length
            <input
              key={`${f.id}-maxlen-${f.maxLength ?? ""}`}
              className="pnl-inp pnl-num"
              type="number"
              min={0}
              defaultValue={f.maxLength != null ? String(f.maxLength) : ""}
              disabled={dis}
              title={dis ? disReason : "Maximum characters allowed (blank removes limit)"}
              placeholder="none"
              onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
              onBlur={(e) => {
                const raw = e.target.value.trim();
                const next = raw === "" ? null : Math.max(0, Math.floor(Number(raw)));
                const cur = f.maxLength ?? null;
                if (next !== cur) {
                  void onApplyProps(f, { maxLength: next }, "Max length set");
                }
              }}
            />
          </label>
          <label className="pnl-ctl">
            Display format
            <select
              className="pnl-inp"
              value={fmtMode}
              disabled={dis || !f.name}
              title={dis ? disReason : "Format displayed numbers, currency, percentages, or dates"}
              onChange={(e) => setFmtMode(e.target.value)}
            >
              <option value="none">None</option>
              <option value="number">Number (1,234.56)</option>
              <option value="currency">Currency ($1,234.56)</option>
              <option value="percent">Percent (12.5%)</option>
              <option value="date:yyyy-mm-dd">Date (YYYY-MM-DD)</option>
              <option value="date:mm/dd/yyyy">Date (MM/DD/YYYY)</option>
              <option value="date:dd/mm/yyyy">Date (DD/MM/YYYY)</option>
            </select>
          </label>
          {(fmt.kind === "number" || fmt.kind === "percent") && (
            <label className="pnl-ctl">
              Decimals
              <select
                className="pnl-inp pnl-num"
                value={fmt.decimals}
                disabled={dis || !f.name}
                onChange={(e) => {
                  const decimals = Number(e.target.value);
                  void onApplyProps(f, { format: { ...fmt, decimals } }, "Decimals updated");
                }}
              >
                {[0, 1, 2, 3, 4].map((d) => (
                  <option key={d} value={d}>{d}</option>
                ))}
              </select>
            </label>
          )}
          <label className="pnl-ctl">
            Calculate
            <select
              className="pnl-inp"
              value={calcOp}
              disabled={dis || !f.name}
              title={dis ? disReason : "Compute value from other numeric text fields"}
              onChange={(e) => {
                const nextOp = e.target.value;
                if (nextOp === "NONE") {
                  void onApplyProps(f, { calc: null }, "Calculation cleared");
                } else {
                  const sources = calcSources.length ? calcSources : otherTextNames.slice(0, 2);
                  if (sources.length === 0) {
                    onNote("Add at least one other text field to calculate from.");
                    return;
                  }
                  void onApplyProps(f, { calc: { op: nextOp as FormCalcOp, sources } }, "Calculation set");
                }
              }}
            >
              <option value="NONE">None</option>
              <option value="SUM">Sum (+)</option>
              <option value="AVG">Average</option>
              <option value="PRD">Product (×)</option>
              <option value="MIN">Minimum</option>
              <option value="MAX">Maximum</option>
            </select>
          </label>
          {f.calc && (
            <div className="pnl-ctl-stack">
              <span>Source fields</span>
              {otherTextNames.length === 0 ? (
                <span className="pnl-note">
                  No other text fields listed{showAllPages ? "" : " on this page"}.
                </span>
              ) : (
                otherTextNames.map((srcName) => {
                  const checked = calcSources.includes(srcName);
                  return (
                    <label key={srcName} className="pnl-check">
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={dis}
                        onChange={(e) => {
                          const nextSources = e.target.checked
                            ? [...calcSources, srcName]
                            : calcSources.filter((s) => s !== srcName);
                          if (nextSources.length === 0) {
                            void onApplyProps(f, { calc: null }, "Calculation cleared");
                          } else {
                            void onApplyProps(
                              f,
                              { calc: { op: f.calc!.op, sources: nextSources } },
                              "Calculation sources updated",
                            );
                          }
                        }}
                      />
                      {srcName}
                    </label>
                  );
                })
              )}
            </div>
          )}
        </>
      )}
      {!isSig && !isButton && (
        <div className="pnl-ctl-stack" data-testid="form-aa-scripts">
          <button
            type="button"
            className="tool"
            onClick={() => setScriptsOpen((v) => !v)}
            title="Edit sandboxed PDF /AA scripts (/K Keystroke, /V Validate, /F Format, /C Calculate)"
          >
            {scriptsOpen ? "▾ Scripts (/AA)" : "▸ Scripts (/AA)"}
          </button>
          {scriptsOpen && (
            <>
              <label className="pnl-ctl-field">
                Keystroke (/K)
                <textarea
                  key={`${f.id}-k-${f.keystrokeJs ?? ""}`}
                  rows={2}
                  className="pnl-inp"
                  placeholder='e.g. AFNumber_Keystroke(2,0,0,0,"",true);'
                  defaultValue={f.keystrokeJs ?? ""}
                  disabled={dis || !f.name}
                  onBlur={(e) => {
                    const next = e.target.value.trim();
                    if (next !== (f.keystrokeJs ?? "")) {
                      void onApplyProps(f, { keystrokeJs: next || null }, next ? "Keystroke script set" : "Keystroke script cleared");
                    }
                  }}
                />
              </label>
              <label className="pnl-ctl-field">
                Custom Format (/F)
                <textarea
                  key={`${f.id}-f-${f.formatJs ?? ""}`}
                  rows={2}
                  className="pnl-inp"
                  placeholder='e.g. event.value = util.printf("$%,.2f", event.value);'
                  defaultValue={f.formatJs ?? ""}
                  disabled={dis || !f.name}
                  onBlur={(e) => {
                    const next = e.target.value.trim();
                    if (next !== (f.formatJs ?? "")) {
                      void onApplyProps(f, { formatJs: next || null }, next ? "Format script set" : "Format script cleared");
                    }
                  }}
                />
              </label>
              <label className="pnl-ctl-field">
                Validate (/V)
                <textarea
                  key={`${f.id}-v-${f.validateJs ?? ""}`}
                  rows={2}
                  className="pnl-inp"
                  placeholder="e.g. AFRange_Validate(true, 0, true, 100);"
                  defaultValue={f.validateJs ?? ""}
                  disabled={dis || !f.name}
                  onBlur={(e) => {
                    const next = e.target.value.trim();
                    if (next !== (f.validateJs ?? "")) {
                      void onApplyProps(f, { validateJs: next || null }, next ? "Validation script set" : "Validation script cleared");
                    }
                  }}
                />
              </label>
              <label className="pnl-ctl-field">
                Custom Calculate (/C)
                <textarea
                  key={`${f.id}-c-${f.calculateJs ?? ""}`}
                  rows={2}
                  className="pnl-inp"
                  placeholder="e.g. event.value = this.getField('Qty').value * 10;"
                  defaultValue={f.calculateJs ?? ""}
                  disabled={dis || !f.name}
                  onBlur={(e) => {
                    const next = e.target.value.trim();
                    if (next !== (f.calculateJs ?? "")) {
                      void onApplyProps(f, { calculateJs: next || null }, next ? "Calculation script set" : "Calculation script cleared");
                    }
                  }}
                />
              </label>
              <div className="pnl-row-wrap">
                <select
                  className="pnl-inp"
                  data-testid="form-js-test-trigger"
                  aria-label="Test trigger"
                  value={testTrigger}
                  onChange={(e) => setTestTrigger(e.target.value as "C" | "F" | "V" | "K")}
                >
                  <option value="C">Test /C Calculate</option>
                  <option value="F">Test /F Format</option>
                  <option value="V">Test /V Validate</option>
                  <option value="K">Test /K Keystroke</option>
                </select>
                <input
                  type="text"
                  className="pnl-inp"
                  data-testid="form-js-test-input"
                  aria-label="Sample input for dry-run"
                  placeholder="Sample input…"
                  value={testInput}
                  onChange={(e) => setTestInput(e.target.value)}
                />
                <button
                  type="button"
                  className="pnl-btn2 pnl-btn2--sm"
                  data-testid="form-js-test-run"
                  onClick={() => {
                    const byTrig: Record<"C" | "F" | "V" | "K", string> = {
                      C: f.calculateJs ?? "",
                      F: f.formatJs ?? "",
                      V: f.validateJs ?? "",
                      K: f.keystrokeJs ?? "",
                    };
                    const scriptToTest = byTrig[testTrigger] ?? "";
                    if (!scriptToTest.trim()) {
                      setTestOut(`No script entered on /${testTrigger} trigger yet.`);
                      return;
                    }
                    const fieldsMap = Object.fromEntries(allFields.map((it) => [it.name, it.value ?? ""]));
                    const res = executeAcroScript(
                      scriptToTest,
                      { value: testInput, change: testInput, willCommit: true, targetName: f.name },
                      fieldsMap,
                      { docScripts, pageNum: f.page },
                    );
                    if (!res.ok) {
                      const msg = `Error: ${res.error}`;
                      setTestOut(msg);
                      onNote(msg);
                    } else {
                      const patches = res.uiPatches ? Object.keys(res.uiPatches) : [];
                      const rejected = res.event.rc === false;
                      const parts = [
                        rejected ? "REJECTED (rc=false)" : "OK (rc=true)",
                        `value="${String(res.event.value)}"`,
                      ];
                      if (res.alerts?.length) parts.push(`alerts=[${res.alerts.join("; ")}]`);
                      if (res.warnings.length) parts.push(`warnings=[${res.warnings.join("; ")}]`);
                      if (patches.length) parts.push(`uiPatches=[${patches.join(", ")}]`);
                      const msg = parts.join(" · ");
                      setTestOut(msg);
                      onNote(rejected ? `Dry-run rejected → ${msg}` : `Dry-run ok → ${msg}`);
                    }
                  }}
                >
                  Dry-Run Test
                </button>
              </div>
              {testOut && (
                <p className="pnl-note" data-testid="form-js-test-out">
                  {testOut}
                </p>
              )}
            </>
          )}
        </div>
      )}
      {isButton && onApplyButtonScript && (
        <div className="pnl-section">
          <div className="pnl-subhead">Button Mouse Up (/AA /U)</div>
          <textarea
            key={`${f.id}-btnjs-${buttonJs}`}
            rows={2}
            className="pnl-inp"
            placeholder="e.g. this.resetForm();"
            defaultValue={buttonJs}
            disabled={dis || !f.name}
            onBlur={(e) => {
              const next = e.target.value.trim();
              if (next !== buttonJs) {
                void onApplyButtonScript(f, next);
              }
            }}
          />
          {buttonJs && (
            <button
              type="button"
              className="tool"
              onClick={() => {
                const fieldsMap = Object.fromEntries(allFields.map((it) => [it.name, it.value ?? ""]));
                const res = executeAcroScript(buttonJs, { value: "", targetName: f.name }, fieldsMap, { docScripts });
                onNote(
                  res.ok
                    ? `Button script ran${res.warnings.length ? `: ${res.warnings.join("; ")}` : " cleanly."}`
                    : `Button script error: ${res.error}`,
                );
              }}
            >
              Test Button Script
            </button>
          )}
        </div>
      )}
      {f.type === "listbox" && (
        <label className="pnl-check">
          <input
            type="checkbox"
            checked={!!f.multiSelect}
            disabled={dis}
            title={dis ? disReason : "Allow selecting multiple list items"}
            onChange={(e) => void onApplyProps(f, { multiSelect: e.target.checked }, "Multi-select set")}
          />
          Multi-select
        </label>
      )}
      {!isSig && !isButton && (
        <label className="pnl-ctl">
          Default value
          <input
            key={`${f.id}-dv-${f.defaultValue ?? ""}`}
            className="pnl-inp"
            defaultValue={f.defaultValue ?? ""}
            disabled={dis}
            title={dis ? disReason : "Default value restored on Reset"}
            onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
            onBlur={(e) => {
              const raw = e.target.value.trim();
              const next = raw === "" ? null : raw;
              const cur = f.defaultValue ?? null;
              if (next !== cur) {
                void onApplyProps(f, { defaultValue: next }, "Default value set");
              }
            }}
          />
        </label>
      )}
      {isChoice && (
        <label className="pnl-ctl">
          Options (one per line)
          <textarea
            key={`${f.id}-opts-${(f.options ?? []).join("\n")}`}
            rows={4}
            className="pnl-inp"
            defaultValue={(f.options ?? []).join("\n")}
            disabled={dis}
            title={dis ? disReason : "Options shown in the list (one per line)"}
            onBlur={(e) => {
              const opts = e.target.value.split("\n").map((s) => s.trim()).filter(Boolean);
              if (JSON.stringify(opts) !== JSON.stringify(f.options ?? [])) {
                void onApplyProps(f, { options: opts }, "Options set");
              }
            }}
          />
        </label>
      )}

      <div className="pnl-subhead">Position &amp; Size (pt)</div>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
        <label className="pnl-field">
          <span>X</span>
          <input
            key={`${f.id}-x-${fmtPt(f.x)}`}
            className="pnl-inp pnl-num"
            type="number"
            step={1}
            defaultValue={fmtPt(f.x)}
            disabled={dis || !f.name}
            title={dis ? disReason : "Horizontal offset from left crop edge (pt)"}
            onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
            onBlur={(e) => {
              const v = Number(e.target.value);
              if (Number.isFinite(v) && Math.abs(v - fmtPt(f.x)) > 0.05) {
                void onMoveResize(f, { x: v });
              }
            }}
          />
        </label>
        <label className="pnl-field">
          <span>Y</span>
          <input
            key={`${f.id}-y-${fmtPt(f.y)}`}
            className="pnl-inp pnl-num"
            type="number"
            step={1}
            defaultValue={fmtPt(f.y)}
            disabled={dis || !f.name}
            title={dis ? disReason : "Vertical offset from bottom crop edge (pt)"}
            onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
            onBlur={(e) => {
              const v = Number(e.target.value);
              if (Number.isFinite(v) && Math.abs(v - fmtPt(f.y)) > 0.05) {
                void onMoveResize(f, { y: v });
              }
            }}
          />
        </label>
        <label className="pnl-field">
          <span>W</span>
          <input
            key={`${f.id}-w-${fmtPt(f.width)}`}
            className="pnl-inp pnl-num"
            type="number"
            min={2}
            step={1}
            defaultValue={fmtPt(f.width)}
            disabled={dis || !f.name}
            title={dis ? disReason : "Field width (pt)"}
            onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
            onBlur={(e) => {
              const v = Number(e.target.value);
              if (Number.isFinite(v) && Math.abs(v - fmtPt(f.width)) > 0.05) {
                void onMoveResize(f, { width: v });
              }
            }}
          />
        </label>
        <label className="pnl-field">
          <span>H</span>
          <input
            key={`${f.id}-h-${fmtPt(f.height)}`}
            className="pnl-inp pnl-num"
            type="number"
            min={2}
            step={1}
            defaultValue={fmtPt(f.height)}
            disabled={dis || !f.name}
            title={dis ? disReason : "Field height (pt)"}
            onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
            onBlur={(e) => {
              const v = Number(e.target.value);
              if (Number.isFinite(v) && Math.abs(v - fmtPt(f.height)) > 0.05) {
                void onMoveResize(f, { height: v });
              }
            }}
          />
        </label>
      </div>

      {/* ⚠⚠ Stated, not hidden — this panel's own convention. */}
      <p className="pnl-note">
        Safe form scripts (/K, /F, /V, /C) run in a sandboxed subset and export to PDF.
        Network/host AcroJS APIs are not supported; appearance colors apply via <code>uiPatches</code>.
      </p>
    </div>
  );
}
