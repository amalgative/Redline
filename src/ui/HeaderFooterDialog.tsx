import { useState } from "react";
import {
  DEFAULT_HEADER_FOOTER, isEmptyHeaderFooter, resolveSlot,
  type HeaderCtx, type HeaderFooterConfig, type SlotName,
} from "../engine/headers/headers";
import { useModalEscape } from "./useModalEscape";

/**
 * Document ▸ Headers & Footers (§267-271, §736-740).
 *
 * ⚠ The spec names only Add and Edit, so the six slots, the token set and the
 * page range are judgement calls — recorded as such in the engine rather than
 * presented as spec.
 *
 * The preview resolves the same tokens the export will, through the SAME
 * function, so what the dialog shows and what lands on the sheet cannot drift.
 */

interface Props {
  open: boolean;
  initial: HeaderFooterConfig | null;
  /** Sample values for the preview — page 1 of the open document. */
  sample: HeaderCtx;
  onClose: () => void;
  onApply: (cfg: HeaderFooterConfig | null) => void;
}

const SLOTS: SlotName[] = ["left", "center", "right"];

export function HeaderFooterDialog({ open, initial, sample, onClose, onApply }: Props) {
  const [cfg, setCfg] = useState<HeaderFooterConfig>(initial ?? DEFAULT_HEADER_FOOTER);
  useModalEscape(open, onClose);
  if (!open) return null;

  const setSlot = (band: "header" | "footer", slot: SlotName, value: string) =>
    setCfg((c) => ({ ...c, [band]: { ...c[band], [slot]: value } }));

  const preview = (band: "header" | "footer") =>
    SLOTS.map((s) => resolveSlot(cfg[band][s], sample).trim()).filter(Boolean).join("   ·   ");

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" role="dialog" aria-modal="true" aria-label="Headers and Footers" onClick={(e) => e.stopPropagation()}>
        <header className="modal-head"><strong>Headers &amp; Footers</strong></header>
        <div className="modal-body">
          {(["header", "footer"] as const).map((band) => (
            <div key={band}>
              <p className="hint"><strong>{band === "header" ? "Header" : "Footer"}</strong></p>
              {SLOTS.map((slot) => (
                <label className="frow" key={slot}>
                  <span>{slot[0].toUpperCase() + slot.slice(1)}</span>
                  <input
                    type="text"
                    autoFocus={band === "header" && slot === "left"}
                    value={cfg[band][slot]}
                    onChange={(e) => setSlot(band, slot, e.target.value)}
                  />
                </label>
              ))}
              <p className="hint">{preview(band) || <em>(empty)</em>}</p>
            </div>
          ))}

          <label className="frow">
            <span>Font size</span>
            <input type="number" min={4} max={72} value={cfg.fontSize}
              onChange={(e) => setCfg((c) => ({ ...c, fontSize: Math.max(4, Number(e.target.value) || 9) }))} />
          </label>
          <label className="frow">
            <span>Margin (pt)</span>
            <input type="number" min={0} value={cfg.margin}
              onChange={(e) => setCfg((c) => ({ ...c, margin: Math.max(0, Number(e.target.value) || 0) }))} />
          </label>
          <label className="frow">
            <span>Color</span>
            <input type="color" value={cfg.color}
              onChange={(e) => setCfg((c) => ({ ...c, color: e.target.value }))} />
          </label>

          <p className="hint">
            Tokens: <code>{"{page}"}</code> <code>{"{pages}"}</code> <code>{"{sheet}"}</code>{" "}
            <code>{"{file}"}</code> <code>{"{filestem}"}</code> <code>{"{date}"}</code>{" "}
            <code>{"{time}"}</code> <code>{"{datetime}"}</code> <code>{"{user}"}</code>{" "}
            <code>{"{initials}"}</code> <code>{"{title}"}</code> — the same names the stamp tool uses.
          </p>
          <p className="hint">
            Drawn when the document is exported, not baked into the page — so this can be edited or
            removed at any time.
          </p>
        </div>
        <footer className="modal-foot">
          {/* §269-271: Add / Edit are one dialog; Remove is clearing it. */}
          <button
            className="tool"
            onClick={() => { onApply(null); onClose(); }}
            disabled={isEmptyHeaderFooter(initial)}
            title={isEmptyHeaderFooter(initial) ? "No header or footer is currently saved" : undefined}
          >
            Remove
          </button>
          <span className="spacer" />
          <button className="tool" onClick={onClose}>Cancel</button>
          <button className="btn" onClick={() => { onApply(isEmptyHeaderFooter(cfg) ? null : cfg); onClose(); }}>
            Apply
          </button>
        </footer>
      </div>
    </div>
  );
}
