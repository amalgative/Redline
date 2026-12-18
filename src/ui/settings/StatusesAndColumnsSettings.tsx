import type { MarkupCustomColumn, MarkupCustomColumnType } from "../../engine/settings/schema";
import { validateFormula } from "../../engine/scene/customColumns";
import { ESTIMATING_COLUMN_PRESETS, hasEstimatingColumns, mergeEstimatingColumns } from "../../engine/scene/estimating";
import { useSettingsStore } from "../../state/settingsStore";

/** Swap two list items (returns the same list if the target index is out of range). */
function swap<T>(list: T[], i: number, j: number): T[] {
  if (j < 0 || j >= list.length) return list;
  const a = [...list];
  [a[i], a[j]] = [a[j], a[i]];
  return a;
}

/** Review statuses available in the Markups List Status dropdown. */
export function StatusesSettings() {
  const markupStatuses = useSettingsStore((s) => s.settings.markupStatuses);
  const update = useSettingsStore((s) => s.update);
  const setStatuses = (fn: (list: string[]) => string[]) =>
    update((s) => ({ ...s, markupStatuses: fn(s.markupStatuses) }));

  return (
    <section>
      <h4>Status options</h4>
      <p className="hint">
        Review statuses in the Markups List Status dropdown (“none” is always included). Applies live.
      </p>
      {markupStatuses.length === 0 && (
        <p className="hint">No custom statuses — only “none” (—) is available.</p>
      )}
      {markupStatuses.map((s, i, arr) => (
        <div className="frow" key={i}>
          <input
            className="profile-name"
            type="text"
            value={s}
            placeholder="Status name"
            aria-label={`Status ${i + 1}`}
            onChange={(e) => {
              const v = e.target.value;
              setStatuses((list) => list.map((x, j) => (j === i ? v : x)));
            }}
          />
          <span className="act-reorder">
            <button type="button" className="act-move" aria-label={`Move status ${i + 1} up`}
              disabled={i === 0} onClick={() => setStatuses((list) => swap(list, i, i - 1))}>↑</button>
            <button type="button" className="act-move" aria-label={`Move status ${i + 1} down`}
              disabled={i === arr.length - 1} onClick={() => setStatuses((list) => swap(list, i, i + 1))}>↓</button>
            <button
              className="tool danger"
              aria-label={`Remove status ${s || i + 1}`}
              title="Remove"
              onClick={() => setStatuses((list) => list.filter((_, j) => j !== i))}
            >
              ×
            </button>
          </span>
        </div>
      ))}
      <div className="frow">
        <span className="btn-row">
          <button className="tool" onClick={() => setStatuses((list) => [...list, ""])}>
            + Add status
          </button>
        </span>
      </div>
    </section>
  );
}

const COLUMN_TYPES: { value: MarkupCustomColumnType; label: string }[] = [
  { value: "text", label: "Text" },
  { value: "number", label: "Number" },
  { value: "choice", label: "Choice" },
  { value: "checkbox", label: "Checkbox" },
  { value: "date", label: "Date" },
  { value: "formula", label: "Formula" },
];

/** Custom columns shown in the Markups List. */
export function ColumnsSettings() {
  const markupCustomColumns = useSettingsStore((s) => s.settings.markupCustomColumns);
  const update = useSettingsStore((s) => s.update);
  const setCustomCols = (fn: (list: MarkupCustomColumn[]) => MarkupCustomColumn[]) =>
    update((s) => ({ ...s, markupCustomColumns: fn(s.markupCustomColumns) }));
  const patchCol = (id: string, patch: Partial<MarkupCustomColumn>) =>
    setCustomCols((list) => list.map((c) => (c.id === id ? { ...c, ...patch } : c)));

  return (
    <section>
      <h4>Custom columns</h4>
      <p className="hint">
        Typed and calculated columns for the Markups List and takeoff exports. Double-click cells to edit values; toggle visibility from the column chooser.
      </p>
      {markupCustomColumns.length === 0 && (
        <p className="hint">No custom columns yet.</p>
      )}
      {markupCustomColumns.map((col, i, arr) => {
        const colType = col.type ?? "text";
        const formulaErr = colType === "formula" ? validateFormula(col.formula ?? "", arr, col.id) : null;
        return (
          <div key={col.id} style={{ display: "flex", flexDirection: "column", gap: 4, marginBottom: 8 }}>
            <div className="frow">
              <input
                className="profile-name"
                type="text"
                value={col.name}
                placeholder="Column name"
                aria-label="Custom column name"
                onChange={(e) => patchCol(col.id, { name: e.target.value })}
              />
              <select
                value={colType}
                aria-label={`Column type for ${col.name || i + 1}`}
                onChange={(e) => patchCol(col.id, { type: e.target.value as MarkupCustomColumnType })}
                style={{ width: 96 }}
              >
                {COLUMN_TYPES.map((t) => (
                  <option key={t.value} value={t.value}>{t.label}</option>
                ))}
              </select>
              <span className="act-reorder">
                <button type="button" className="act-move" aria-label={`Move column ${col.name || i + 1} up`}
                  disabled={i === 0} onClick={() => setCustomCols((list) => swap(list, i, i - 1))}>↑</button>
                <button type="button" className="act-move" aria-label={`Move column ${col.name || i + 1} down`}
                  disabled={i === arr.length - 1} onClick={() => setCustomCols((list) => swap(list, i, i + 1))}>↓</button>
                <button
                  type="button"
                  className="tool danger"
                  aria-label={`Remove column ${col.name || "unnamed"}`}
                  title="Remove"
                  onClick={() => setCustomCols((list) => list.filter((c) => c.id !== col.id))}
                >
                  ×
                </button>
              </span>
            </div>
            {(colType === "number" || colType === "formula") && (
              <div className="frow colcfg-row">
                <label style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 11 }}>
                  <span>Prefix</span>
                  <input
                    type="text"
                    value={col.currency ?? ""}
                    placeholder="$"
                    aria-label="Number prefix or currency symbol"
                    style={{ width: 42 }}
                    onChange={(e) => patchCol(col.id, { currency: e.target.value })}
                  />
                </label>
                <label style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 11 }}>
                  <span>Unit</span>
                  <input
                    type="text"
                    value={col.unit ?? ""}
                    placeholder="ea"
                    aria-label="Number unit suffix"
                    style={{ width: 52 }}
                    onChange={(e) => patchCol(col.id, { unit: e.target.value })}
                  />
                </label>
                <label style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 11 }}>
                  <span>Decimals</span>
                  <input
                    type="number"
                    min={0}
                    max={6}
                    value={col.decimals ?? 2}
                    aria-label="Decimal places"
                    style={{ width: 48 }}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      if (Number.isFinite(v)) patchCol(col.id, { decimals: Math.max(0, Math.min(6, Math.round(v))) });
                    }}
                  />
                </label>
                <label style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 11 }}>
                  <input
                    type="checkbox"
                    checked={col.includeInTotal !== false}
                    onChange={(e) => patchCol(col.id, { includeInTotal: e.target.checked })}
                  />
                  <span>Include in totals</span>
                </label>
              </div>
            )}
            {colType === "choice" && (
              <div className="frow" style={{ paddingLeft: 6 }}>
                <input
                  type="text"
                  value={(col.choices ?? []).join(", ")}
                  placeholder="Comma-separated options (e.g. Phase 1, Phase 2, Hold)"
                  aria-label="Choice options"
                  style={{ flex: 1 }}
                  onChange={(e) =>
                    patchCol(col.id, {
                      choices: e.target.value.split(",").map((s) => s.trim()).filter(Boolean),
                    })
                  }
                />
              </div>
            )}
            {colType === "formula" && (
              <div style={{ paddingLeft: 6, display: "flex", flexDirection: "column", gap: 2 }}>
                <input
                  type="text"
                  value={col.formula ?? ""}
                  placeholder="Formula (e.g. Area * [Unit Cost] * 1.1)"
                  aria-label="Formula expression"
                  style={{ width: "100%", fontFamily: "ui-monospace, monospace", fontSize: 11 }}
                  onChange={(e) => patchCol(col.id, { formula: e.target.value })}
                />
                {formulaErr ? (
                  <span className="colcfg-err">{formulaErr}</span>
                ) : (
                  <span className="colcfg-hint">
                    Fields: Length, Area, Volume, WallArea, Count, Depth, Rise, Slope, Page, [Column Name] · Functions: ROUND, CEIL, FLOOR, ABS, MIN, MAX, IF, POW, SQRT
                  </span>
                )}
              </div>
            )}
          </div>
        );
      })}
      <div className="frow">
        <span className="btn-row">
          <button
            type="button"
            className="tool"
            onClick={() => setCustomCols((list) => [...list, { id: crypto.randomUUID(), name: "", type: "text" }])}
          >
            + Add column
          </button>
          <button
            type="button"
            className="tool"
            data-testid="add-estimating-columns"
            title={`Add ${ESTIMATING_COLUMN_PRESETS.length} estimating columns (Unit Cost, Waste %, Material Cost, Labor, Total Cost)`}
            disabled={hasEstimatingColumns(markupCustomColumns)}
            onClick={() => setCustomCols((list) => mergeEstimatingColumns(list))}
          >
            + Add Estimating Columns ({ESTIMATING_COLUMN_PRESETS.length})
          </button>
        </span>
      </div>
    </section>
  );
}
