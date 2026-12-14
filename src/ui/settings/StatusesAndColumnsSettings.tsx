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
        The review statuses available in the Markups List Status dropdown.
        A “none” option (—) is always available. Changes apply live and
        travel with this settings template.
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

/** Custom columns shown in the Markups List. */
export function ColumnsSettings() {
  const markupCustomColumns = useSettingsStore((s) => s.settings.markupCustomColumns);
  const update = useSettingsStore((s) => s.update);
  const setCustomCols = (fn: (list: { id: string; name: string }[]) => { id: string; name: string }[]) =>
    update((s) => ({ ...s, markupCustomColumns: fn(s.markupCustomColumns) }));

  return (
    <section>
      <h4>Custom columns</h4>
      <p className="hint">
        Add your own columns to the Markups List. Each markup stores its
        value for the column; double-click a cell in the list to edit it.
        Toggle a column's visibility from the list's column chooser.
      </p>
      {markupCustomColumns.length === 0 && (
        <p className="hint">No custom columns yet.</p>
      )}
      {markupCustomColumns.map((col, i, arr) => (
        <div className="frow" key={col.id}>
          <input
            className="profile-name"
            type="text"
            value={col.name}
            placeholder="Column name"
            aria-label="Custom column name"
            onChange={(e) => {
              const name = e.target.value;
              setCustomCols((list) => list.map((c) => (c.id === col.id ? { ...c, name } : c)));
            }}
          />
          <span className="act-reorder">
            <button type="button" className="act-move" aria-label={`Move column ${col.name || i + 1} up`}
              disabled={i === 0} onClick={() => setCustomCols((list) => swap(list, i, i - 1))}>↑</button>
            <button type="button" className="act-move" aria-label={`Move column ${col.name || i + 1} down`}
              disabled={i === arr.length - 1} onClick={() => setCustomCols((list) => swap(list, i, i + 1))}>↓</button>
            <button
              className="tool danger"
              aria-label={`Remove column ${col.name || "unnamed"}`}
              title="Remove"
              onClick={() => setCustomCols((list) => list.filter((c) => c.id !== col.id))}
            >
              ×
            </button>
          </span>
        </div>
      ))}
      <div className="frow">
        <span className="btn-row">
          <button
            className="tool"
            onClick={() => setCustomCols((list) => [...list, { id: crypto.randomUUID(), name: "" }])}
          >
            + Add column
          </button>
        </span>
      </div>
    </section>
  );
}
