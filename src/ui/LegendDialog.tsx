import { useEffect, useState } from "react";
import { useT } from "./useT";
import { Select } from "./common/Select";
import { Toggle } from "./common/Toggle";
import {
  DEFAULT_LEGEND_CONFIG,
  type LegendConfig,
  type LegendScope,
} from "../engine/measure/legendPlace";
import type { StampAnchor } from "../engine/batch/batch";
import { useModalEscape } from "./useModalEscape";

/**
 * View ▸ Legend on Export (Feature_list.md §141).
 *
 * ⚠ **A different thing from View ▸ Dynamic Legend, and the wording has to say
 * so.** That one toggles an on-screen VIEW AID — a per-user preference about
 * looking at a drawing. This one decides what the DOCUMENT is when someone else
 * opens the exported file. Conflating them would mean switching off your own
 * overlay silently changed what everybody else received.
 *
 * ⚠ Configuration, not a markup — see `engine/measure/legendPlace.ts` for why,
 * and for the cost that choice carries (it is positioned by anchor, and cannot
 * be dragged).
 */

const ANCHORS: { value: StampAnchor; label: string }[] = [
  { value: "topLeft", label: "Top left" },
  { value: "topCenter", label: "Top center" },
  { value: "topRight", label: "Top right" },
  { value: "midLeft", label: "Middle left" },
  { value: "center", label: "Center" },
  { value: "midRight", label: "Middle right" },
  { value: "bottomLeft", label: "Bottom left" },
  { value: "bottomCenter", label: "Bottom center" },
  { value: "bottomRight", label: "Bottom right" },
];

interface Props {
  open: boolean;
  /** The document's current configuration, or null when none is set. */
  config: LegendConfig | null;
  onClose: () => void;
  onApply: (cfg: LegendConfig) => void;
}

export function LegendDialog({ open, config, onClose, onApply }: Props) {
  const tr = useT();
  const [cfg, setCfg] = useState<LegendConfig>(DEFAULT_LEGEND_CONFIG);

  // Seeded each time it opens, from whatever the document already has.
  useEffect(() => {
    if (open) setCfg(config ?? DEFAULT_LEGEND_CONFIG);
  }, [open, config]);

  useModalEscape(open, onClose);

  if (!open) return null;

  const set = <K extends keyof LegendConfig>(k: K, v: LegendConfig[K]) =>
    setCfg((c) => ({ ...c, [k]: v }));

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={tr("dlg.legend.title")} onClick={(e) => e.stopPropagation()}>
        <header className="modal-head">
          <strong>{tr("dlg.legend.title")}</strong>
        </header>
        <div className="modal-body">
          <p className="hint">
            Draws an up-to-date markup summary table onto exported or saved sheets.
          </p>
          <p className="hint">
            ⚠ Separate from <strong>View ▸ Dynamic Legend</strong>, which is the on-screen
            overlay and changes nothing about the file.
          </p>

          <div className="pnl-search-opts">
            <Toggle
              label="Draw a legend on export"
              checked={cfg.enabled}
              onChange={(v) => set("enabled", v)}
              title="Off by default, because it writes ink onto every exported sheet"
            />
          </div>

          <label className="frow">
            <span>Position</span>
            <Select<StampAnchor>
              value={cfg.anchor}
              ariaLabel="Legend position"
              onChange={(v) => set("anchor", v)}
              options={ANCHORS}
            />
          </label>

          <label className="frow">
            <span>Totals for</span>
            <Select<LegendScope>
              value={cfg.scope}
              ariaLabel="Legend scope"
              onChange={(v) => set("scope", v)}
              options={[
                { value: "page", label: "This sheet only" },
                { value: "document", label: "The whole document" },
              ]}
            />
          </label>
          <p className="hint">
            {cfg.scope === "page"
              ? "Each sheet gets its own totals — what belongs on a drawing."
              : "Every sheet carries the same set-wide totals — for a summary sheet."}
          </p>

          <label className="frow">
            <span>Title</span>
            <input value={cfg.title} onChange={(e) => set("title", e.target.value)} />
          </label>
          <label className="frow">
            <span>Margin (pt)</span>
            <input
              type="number"
              min={0}
              value={cfg.margin}
              onChange={(e) => set("margin", Math.max(0, Number(e.target.value) || 0))}
            />
          </label>
          <label className="frow">
            <span>Text size (pt)</span>
            <input
              type="number"
              min={4}
              value={cfg.fontSize}
              onChange={(e) => set("fontSize", Math.max(4, Number(e.target.value) || 9))}
            />
          </label>
          <label className="frow">
            <span>Most rows</span>
            <input
              type="number"
              min={1}
              value={cfg.maxRows}
              onChange={(e) => set("maxRows", Math.max(1, Math.floor(Number(e.target.value) || 20)))}
            />
          </label>

          <div className="pnl-search-opts">
            <Toggle
              label="Measurements only"
              checked={cfg.measurementsOnly}
              onChange={(v) => set("measurementsOnly", v)}
              title="Drop rows whose markups measure nothing, leaving a pure takeoff legend"
            />
          </div>
          <p className="hint">
            ⚠ Overflowing rows are counted and announced (&ldquo;+3 more&rdquo;), never silently dropped.
          </p>
        </div>
        <footer className="modal-foot">
          <span className="spacer" />
          <button className="tool" onClick={onClose}>
            {tr("submittal.cancel")}
          </button>
          <button className="btn" onClick={() => { onApply(cfg); onClose(); }}>
            {tr("dlg.hf.apply")}
          </button>
        </footer>
      </div>
    </div>
  );
}
