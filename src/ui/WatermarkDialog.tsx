import { useState } from "react";
import { ColorField } from "./common/ColorField";
import { useColorFieldText } from "./colorFieldText";
import { useT } from "./useT";
import {
  DEFAULT_WATERMARK, isEmptyWatermark, type WatermarkConfig,
} from "../engine/watermark/watermark";
import { useModalEscape } from "./useModalEscape";

/**
 * Document ▸ Watermark.
 *
 * ⚠⚠ **The spec is ABSENT here, not merely thin** — `Feature_list.md` has no
 * watermark entry, and `spec.md`'s two mentions are the batch step type and a
 * DRM screen overlay, neither of which is this. The reasoning is recorded in
 * `engine/watermark/watermark.ts` rather than implied here; every control below
 * is a judgement call and is written down as one.
 *
 * ⚠ Modelled on `HeaderFooterDialog` deliberately, down to the footer's
 * Remove / Cancel / Apply: a watermark is the same KIND of thing — stored
 * configuration drawn at export — so Add, Edit and Remove are one dialog and
 * Remove is clearing it. Two dialogs for one idea would be the divergence
 * `RedactionPanel`'s note calls the most dangerous thing in the app.
 *
 * ⚠⚠ **Every class name here is one `HeaderFooterDialog` already uses and
 * `tokens.css` already defines** — `modal-backdrop`, `modal`, `modal-head`,
 * `modal-body`, `modal-foot`, `frow`, `hint`, `btn`, `tool`, `spacer`. Checked
 * before writing, not after: `SpellCheckDialog` shipped eight invented class
 * names that typechecked, unit-tested green, and would have rendered unstyled.
 *
 * ## Over the page, or behind it
 *
 * ⚠⚠ **This docstring said the opposite until the moment the checkbox landed**,
 * and it was correct when written: there was deliberately no "behind the page"
 * control, because `pushOperators` appends and one that silently did nothing
 * would be worse than none. ▶ Recorded because a header that contradicts the
 * component below it is how a reader learns to stop trusting headers — and the
 * only thing that caught it was `sourceHygiene` objecting to a DIFFERENT stale
 * sentence in the engine module, not to this one.
 *
 * The under-page path draws the mark on a scratch page, embeds it as a form
 * XObject and PREPENDS it to `/Contents`; §7.8.2 concatenates those entries in
 * order, so entry 0 is drawn first. `watermarkExport.test.ts` asserts the mark's
 * run PRECEDES the page's own — run order, because presence cannot tell a
 * background from a foreground.
 */

interface Props {
  open: boolean;
  initial: WatermarkConfig | null;
  onClose: () => void;
  onApply: (cfg: WatermarkConfig | null) => void;
}

/**
 * ⚠ Presets rather than a free angle only. 45° is the DRAFT case the register
 * row names; 0° is the horizontal CONFIDENTIAL band. The number stays editable
 * because a preset that cannot be overridden is a smaller feature pretending to
 * be a bigger one.
 */
const ANGLES = [0, 45, 90] as const;

export function WatermarkDialog({ open, initial, onClose, onApply }: Props) {
  const tr = useT();
  const colorFieldText = useColorFieldText();
  const [cfg, setCfg] = useState<WatermarkConfig>(initial ?? DEFAULT_WATERMARK);
  useModalEscape(open, onClose);
  if (!open) return null;

  const set = <K extends keyof WatermarkConfig>(k: K, v: WatermarkConfig[K]) =>
    setCfg((c) => ({ ...c, [k]: v }));

  /**
   * ⚠ Clamped where it is READ, not only where it is typed. A number input can
   * still deliver NaN (an empty field) and a pasted value can be anything; a NaN
   * opacity reaches the content stream as an invalid `/CA` and pdf-lib will not
   * stop it. `watermark.ts` stays pure, so the guard belongs at the seam.
   */
  const num = (raw: string, fallback: number, lo: number, hi: number) => {
    const n = Number(raw);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(hi, Math.max(lo, n));
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={tr("dlg.watermark.title")} onClick={(e) => e.stopPropagation()}>
        <header className="modal-head"><strong>{tr("dlg.watermark.title")}</strong></header>
        <div className="modal-body">
          <label className="frow">
            <span>Text</span>
            <input
              type="text"
              autoFocus
              value={cfg.text}
              placeholder="DRAFT"
              aria-label="Watermark text"
              onChange={(e) => set("text", e.target.value)}
            />
          </label>

          <label className="frow">
            <span>Angle</span>
            <input
              type="number"
              value={cfg.rotation}
              aria-label="Watermark angle"
              onChange={(e) => set("rotation", num(e.target.value, 0, -360, 360))}
            />
          </label>
          <p className="hint">
            {ANGLES.map((a) => (
              <button key={a} className="tool" onClick={() => set("rotation", a)}>
                {a}°
              </button>
            ))}
          </p>

          <label className="frow">
            <span>Size</span>
            <input
              type="number"
              value={cfg.fontSize}
              aria-label="Watermark size"
              onChange={(e) => set("fontSize", num(e.target.value, 72, 1, 600))}
            />
          </label>

          <label className="frow">
            <span>Opacity</span>
            <input
              type="number"
              step="0.05"
              value={cfg.opacity}
              aria-label="Watermark opacity"
              onChange={(e) => set("opacity", num(e.target.value, 0.25, 0, 1))}
            />
          </label>

          <div className="frow">
            <span>Color</span>
            <ColorField
              text={colorFieldText}
              allowNone={false}
              ariaLabel="Watermark color"
              value={cfg.color}
              onChange={(v) => v && set("color", v)}
            />
          </div>

          <label className="frow"><span>Behind the page</span>
            <input
              type="checkbox"
              checked={!!cfg.behind}
              aria-label="Behind the page"
              onChange={(e) => set("behind", e.target.checked)} /></label>
          {/*
            ⚠⚠ **THIS CONTROL DID NOT EXIST IN COMMIT 1 AND ITS ABSENCE WAS THE
            POINT.** The mark could only be drawn OVER the page then, and a
            "behind" checkbox that silently did nothing is worse than no
            checkbox — it is how a register row comes to read Ships while half
            of it disappoints. It is here now because the path exists and the
            run-order oracle proves it: `watermarkExport.test.ts` asserts the
            mark's operators PRECEDE the page's own, which is what under means.
          */}
          {/*
            ⚠⚠ The honesty line, and it is the one that stops this row reading
            Ships while the product disappoints. The mark is CONFIGURATION drawn
            at export — it is in every file this document produces, and it is not
            burned into the page, so Remove stays a single cheap operation.
          */}
          <p className="hint">
            Drawn across pages on export or print; stored with the document so it remains editable or removable.
          </p>
          {/*
            ⚠ `pages` EXISTS on the config and has no control here. That is
            deliberate and is groundwork for `batch.watermark` (spec.md:2068),
            NOT a hidden feature: a document watermark applies to every page,
            which is what the row's own "DRAFT across every page" describes. The
            register caveat names it, so the product is not claiming otherwise.
          */}
        </div>
        <footer className="modal-foot">
          {/* Add / Edit are one dialog; Remove is clearing it — as Headers does. */}
          <button
            className="tool"
            onClick={() => { onApply(null); onClose(); }}
            disabled={isEmptyWatermark(initial)}
            title={isEmptyWatermark(initial) ? "No watermark is currently saved" : undefined}
          >
            {tr("dlg.hf.remove")}
          </button>
          <span className="spacer" />
          <button className="tool" onClick={onClose}>{tr("submittal.cancel")}</button>
          <button
            className="btn"
            onClick={() => { onApply(isEmptyWatermark(cfg) ? null : cfg); onClose(); }}
          >
            Apply
          </button>
        </footer>
      </div>
    </div>
  );
}
