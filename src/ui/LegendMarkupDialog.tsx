import { useEffect, useState } from "react";
import { useT } from "./useT";
import { Toggle } from "./common/Toggle";
import { Select } from "./common/Select";
import { MAX_LEGEND_ROWS, type LegendMarkupScope } from "../engine/measure/legendMarkup";
import type { LegendMarkup } from "../engine/scene/markup";
import { useModalEscape } from "./useModalEscape";

/**
 * §141 — one PLACED legend's settings: what it totals, its title, takeoffs only, how many rows.
 *
 * ⚠ It edits the legend's SETTINGS only. Its rows are never stored (`measure/legendMarkup.ts`) —
 * there is nothing here to type into a row, by design: a legend you could edit would stop being
 * a summary of the drawing.
 * ⚠ A TOOL-SET legend's subjects are a snapshot taken when it was placed (§1814); the dialog
 * names the set and how many subjects it counts, and its scope cannot be switched to "this
 * sheet" and back without losing that snapshot — so it is shown, not offered.
 */
export function LegendMarkupDialog({
  legend,
  onApply,
  onClose,
}: {
  legend: LegendMarkup | null;
  onApply: (next: LegendMarkup) => void;
  onClose: () => void;
}) {
  const tr = useT();
  const [title, setTitle] = useState("");
  const [scope, setScope] = useState<LegendMarkupScope>("page");
  const [measurementsOnly, setMeasurementsOnly] = useState(false);
  const [maxRows, setMaxRows] = useState(20);

  useEffect(() => {
    if (!legend) return;
    setTitle(legend.title ?? "");
    setScope(legend.scope ?? "page");
    setMeasurementsOnly(!!legend.measurementsOnly);
    setMaxRows(legend.maxRows || 20);
  }, [legend]);

  useModalEscape(legend !== null, onClose);

  if (!legend) return null;
  const isToolSet = legend.scope === "toolset";

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={tr("dlg.legendProps.title")} data-legend-dialog onClick={(e) => e.stopPropagation()}>
        <header className="modal-head">
          <strong>{tr("dlg.legendProps.title")}</strong>
        </header>
        <div className="modal-body">
          <label className="frow">
            <span>Title</span>
            <input value={title} aria-label="Legend title" onChange={(e) => setTitle(e.target.value)} />
          </label>
          {isToolSet ? (
            <p className="hint" data-legend-toolset>
              Counts the markups made with the <strong>{legend.toolSetName || "tool set"}</strong> tools —{" "}
              {(legend.toolSubjects ?? []).length} subject{(legend.toolSubjects ?? []).length === 1 ? "" : "s"}, on every sheet.
            </p>
          ) : (
            <label className="frow">
              <span>{tr("legend.totals")}</span>
              <Select<LegendMarkupScope>
                ariaLabel="Legend totals"
                value={scope}
                onChange={setScope}
                options={[
                  { value: "page", label: "This sheet" },
                  { value: "document", label: "Every sheet" },
                ]}
              />
            </label>
          )}
          <Toggle
            label="Takeoffs only"
            checked={measurementsOnly}
            onChange={setMeasurementsOnly}
            note="Leave out markups that measure nothing, such as notes and clouds."
          />
          <label className="frow">
            <span>Rows</span>
            <input
              type="number"
              aria-label="Legend rows"
              min={1}
              max={MAX_LEGEND_ROWS}
              value={maxRows}
              onChange={(e) => setMaxRows(Math.max(1, Math.min(MAX_LEGEND_ROWS, Math.floor(Number(e.target.value)) || 1)))}
            />
          </label>
          <p className="hint">
            Rows update live from drawing markups. Drag the legend to move or a corner handle to resize.
          </p>
        </div>
        <footer className="modal-foot">
          <span className="spacer" />
          <button type="button" className="tool" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => onApply({ ...legend, title, scope: isToolSet ? "toolset" : scope, measurementsOnly, maxRows })}
          >
            Apply
          </button>
        </footer>
      </div>
    </div>
  );
}
