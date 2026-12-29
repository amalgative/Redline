import { useEffect, useRef, useState } from "react";
import { ColorField } from "./common/ColorField";
import { useColorFieldText } from "./colorFieldText";
import { useT } from "./useT";
import {
  DEFAULT_HEADER_FOOTER, isEmptyHeaderFooter, resolveSlot,
  type HeaderCtx, type HeaderFooterConfig, type SlotName,
} from "../engine/headers/headers";
import { drawHeaderFooterCanvas } from "../engine/render/decorationsCanvas";
import { useModalEscape } from "./useModalEscape";

/**
 * Document ▸ Headers & Footers (§267-271, §736-740) with Live WYSIWYG Preview (`Track G1`).
 *
 * Draws the preview through the exact same `drawHeaderFooterCanvas` helper the
 * viewport and exporter use so what the dialog shows matches the printed sheet.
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
const QUICK_TOKENS = ["{page}", "{pages}", "{sheet}", "{date}", "{user}", "{file}"] as const;

function parsePageRange(raw: string, maxPages: number): number[] | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const out = new Set<number>();
  for (const part of trimmed.split(",")) {
    const p = part.trim();
    const range = p.match(/^(\d+)\s*-\s*(\d+)$/);
    if (range) {
      const a = Math.max(1, Number(range[1]));
      const b = Math.min(Math.max(1, maxPages), Number(range[2]));
      for (let i = Math.min(a, b); i <= Math.max(a, b); i++) out.add(i - 1);
    } else if (/^\d+$/.test(p)) {
      const n = Number(p);
      if (n >= 1 && n <= Math.max(1, maxPages)) out.add(n - 1);
    }
  }
  return out.size > 0 ? [...out].sort((a, b) => a - b) : undefined;
}

export function HeaderFooterDialog({ open, initial, sample, onClose, onApply }: Props) {
  const tr = useT();
  const colorFieldText = useColorFieldText();
  const [cfg, setCfg] = useState<HeaderFooterConfig>(initial ?? DEFAULT_HEADER_FOOTER);
  const [rangeText, setRangeText] = useState(() =>
    initial?.pages && initial.pages.length > 0 ? initial.pages.map((p) => p + 1).join(", ") : "",
  );
  const [previewPage, setPreviewPage] = useState(0);
  const [activeSlot, setActiveSlot] = useState<{ band: "header" | "footer"; slot: SlotName }>({
    band: "header",
    slot: "left",
  });
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  useModalEscape(open, onClose);

  const totalPages = Math.max(1, sample.pageCount || 1);
  const clampedPage = Math.max(0, Math.min(totalPages - 1, previewPage));
  const liveCtx: HeaderCtx = { ...sample, page: clampedPage };

  useEffect(() => {
    if (!open) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    const pageW = 612;
    const pageH = 792;
    const scale = Math.min(w / pageW, h / pageH);

    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, w, h);

    // Subtle margin guides
    const mPx = cfg.margin * scale;
    ctx.save();
    ctx.strokeStyle = "rgba(37, 99, 235, 0.3)";
    ctx.setLineDash([4, 4]);
    ctx.strokeRect(mPx, mPx, w - mPx * 2, h - mPx * 2);
    ctx.restore();

    // Subtle body lines representing page content
    ctx.fillStyle = "rgba(15, 23, 42, 0.08)";
    for (let row = 0; row < 10; row++) {
      const ly = Math.max(mPx + 24, 90 * scale + row * 48 * scale);
      if (ly > h - mPx - 28) break;
      ctx.fillRect(mPx + 8, ly, (w - mPx * 2 - 16) * (row % 3 === 2 ? 0.62 : 0.92), 4);
    }

    const effectiveCfg: HeaderFooterConfig = {
      ...cfg,
      pages: parsePageRange(rangeText, totalPages),
    };
    drawHeaderFooterCanvas(
      ctx,
      effectiveCfg,
      liveCtx,
      { scale, offsetX: 0, offsetY: 0 },
      pageW,
      pageH,
    );
  }, [open, cfg, rangeText, clampedPage, totalPages, liveCtx]);

  if (!open) return null;

  const setSlot = (band: "header" | "footer", slot: SlotName, value: string) =>
    setCfg((c) => ({ ...c, [band]: { ...c[band], [slot]: value } }));

  const preview = (band: "header" | "footer") =>
    SLOTS.map((s) => resolveSlot(cfg[band][s], liveCtx).trim()).filter(Boolean).join("   ·   ");

  const applyWithRange = () => {
    const pages = parsePageRange(rangeText, totalPages);
    const nextCfg: HeaderFooterConfig = { ...cfg, pages };
    onApply(isEmptyHeaderFooter(nextCfg) ? null : nextCfg);
    onClose();
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal modal--wide modal--hf"
        role="dialog"
        aria-modal="true"
        aria-label={tr("dlg.hf.title")}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="modal-head"><strong>{tr("dlg.hf.title")}</strong></header>
        <div className="modal-body hf-layout">
          <div className="hf-controls">
            {(["header", "footer"] as const).map((band) => (
              <div key={band}>
                <p className="hint"><strong>{band === "header" ? "Header" : "Footer"}</strong></p>
                {SLOTS.map((slot) => (
                  <label className="frow" key={slot}>
                    <span>{slot[0]!.toUpperCase() + slot.slice(1)}</span>
                    <input
                      type="text"
                      autoFocus={band === "header" && slot === "left"}
                      value={cfg[band][slot]}
                      onFocus={() => setActiveSlot({ band, slot })}
                      onChange={(e) => setSlot(band, slot, e.target.value)}
                    />
                  </label>
                ))}
                <p className="hint">{preview(band) || <em>(empty)</em>}</p>
              </div>
            ))}

            <div className="pnl-btnrow pnl-btnrow--wrap">
              {QUICK_TOKENS.map((tok) => (
                <button
                  key={tok}
                  type="button"
                  className="pnl-btn2 pnl-btn2--sm"
                  onClick={() =>
                    setSlot(activeSlot.band, activeSlot.slot, `${cfg[activeSlot.band][activeSlot.slot]}${tok}`)
                  }
                >
                  {tok}
                </button>
              ))}
            </div>

            <label className="frow">
              <span>Pages</span>
              <input
                type="text"
                placeholder="All pages — or 1, 3-5"
                value={rangeText}
                onChange={(e) => setRangeText(e.target.value)}
              />
            </label>
            <label className="frow">
              <span>Font size</span>
              <input
                type="number"
                min={4}
                max={72}
                value={cfg.fontSize}
                onChange={(e) => setCfg((c) => ({ ...c, fontSize: Math.max(4, Number(e.target.value) || 9) }))}
              />
            </label>
            <label className="frow">
              <span>Margin (pt)</span>
              <input
                type="number"
                min={0}
                value={cfg.margin}
                onChange={(e) => setCfg((c) => ({ ...c, margin: Math.max(0, Number(e.target.value) || 0) }))}
              />
            </label>
            <div className="frow">
              <span>Color</span>
              <ColorField
                text={colorFieldText}
                allowNone={false}
                ariaLabel="Color"
                value={cfg.color}
                onChange={(v) => v && setCfg((c) => ({ ...c, color: v }))}
              />
            </div>
          </div>

          <div className="hf-preview-col">
            <canvas
              ref={canvasRef}
              width={255}
              height={330}
              className="hf-preview-canvas"
              data-testid="hf-live-preview"
            />
            <div className="pnl-btnrow">
              <button
                type="button"
                className="pnl-btn2 pnl-btn2--sm"
                disabled={clampedPage <= 0}
                onClick={() => setPreviewPage((p) => Math.max(0, p - 1))}
              >
                ◀
              </button>
              <span className="hint">Page {clampedPage + 1} / {totalPages}</span>
              <button
                type="button"
                className="pnl-btn2 pnl-btn2--sm"
                disabled={clampedPage >= totalPages - 1}
                onClick={() => setPreviewPage((p) => Math.min(totalPages - 1, p + 1))}
              >
                ▶
              </button>
            </div>
            <p className="hint">Live WYSIWYG preview matching export margins &amp; tokens.</p>
          </div>
        </div>
        <footer className="modal-foot">
          <button
            className="tool"
            onClick={() => { onApply(null); onClose(); }}
            disabled={isEmptyHeaderFooter(initial)}
            title={isEmptyHeaderFooter(initial) ? "No header or footer is currently saved" : undefined}
          >
            {tr("dlg.hf.remove")}
          </button>
          <span className="spacer" />
          <button className="tool" onClick={onClose}>{tr("submittal.cancel")}</button>
          <button className="btn" onClick={applyWithRange}>
            {tr("dlg.hf.apply")}
          </button>
        </footer>
      </div>
    </div>
  );
}
