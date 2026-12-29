import { ColorField } from "./common/ColorField";
import { useT } from "./useT";
import { Select } from "./common/Select";
import { Toggle } from "./common/Toggle";
import { useModalEscape } from "./useModalEscape";
import { useColorFieldText } from "./colorFieldText";
import { LINE_STYLE_OPTS } from "./lineStyles";
import { HATCH_IDS, HATCH_LABEL, type HatchId } from "../engine/scene/hatch";
import {
  DEFAULT_MATCHLINE_STYLE,
  DEFAULT_REGION_STYLE,
  HATCH_SCALE_MAX,
  HATCH_SCALE_MIN,
  LINE_WIDTH_MAX,
  type StitchStyle,
} from "../engine/pages/stitchStyle";

/**
 * The appearance of ONE stitching region or matchline — `Feature_list.md` §1762-1785.
 *
 * ⚠ The spec edits these from the Properties panel, with "the markup" selected. They are
 * not markups here and cannot be selected on the sheet (`stitchDoc.ts`), so the same nine
 * properties are offered from the Stitching panel's row instead. Stated, not hidden.
 *
 * ⚠⚠ **LIVE: every change is drawn on the sheet as it is made**, because the thing being
 * edited is visible behind the dialog and "Apply, look, reopen" is how a line width gets
 * guessed four times. So there is no Cancel that pretends otherwise — **Reset** returns
 * the item to the default, and Done closes.
 * ⚠ A matchline is a LINE: no fill, no hatch, no highlight, and no revision-cloud style.
 * The controls for those are not rendered for it, rather than rendered and ignored.
 */
interface Props {
  kind: "region" | "matchline";
  /** What the title names — "Region 2", or the matchline's own name. */
  name: string;
  style: StitchStyle;
  onChange: (next: StitchStyle) => void;
  onClose: () => void;
}

type HatchChoice = HatchId | "none";
const HATCH_OPTS: { value: HatchChoice; label: string }[] = [
  { value: "none", label: "None" },
  ...HATCH_IDS.map((id) => ({ value: id as HatchChoice, label: HATCH_LABEL[id] })),
];

const pct = (v: number) => Math.round(v * 100);
const fromPct = (raw: string, fallback: number) => {
  const n = Number(raw);
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n / 100)) : fallback;
};

export function StitchAppearanceDialog({ kind, name, style, onChange, onClose }: Props) {
  const tr = useT();
  const colorFieldText = useColorFieldText();
  useModalEscape(true, onClose);
  const region = kind === "region";
  const base = region ? DEFAULT_REGION_STYLE : DEFAULT_MATCHLINE_STYLE;
  const set = (patch: Partial<StitchStyle>) => onChange({ ...style, ...patch });
  const styles = region ? LINE_STYLE_OPTS : LINE_STYLE_OPTS.filter((o) => o.value !== "cloud");

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={tr("dlg.stitchStyle.title", { name })} data-testid="stitch-appearance" onClick={(e) => e.stopPropagation()}>
        <header className="modal-head">
          <strong>{tr("dlg.stitchStyle.title", { name })}</strong>
        </header>
        <div className="modal-body">
          <p className="hint">
            How this {region ? "region" : "matchline"} is drawn on the sheet. It changes nothing about the
            stitched result, and it is not printed or exported.
          </p>

          <label className="frow">
            <span>Color</span>
            <ColorField text={colorFieldText} value={style.strokeColor} ariaLabel="Line color" allowNone={false}
              defaultColor={base.strokeColor} onChange={(v) => v && set({ strokeColor: v })} />
          </label>
          <label className="frow">
            <span>Line width (pt)</span>
            <input type="number" min={0} max={LINE_WIDTH_MAX} step={0.5} value={style.strokeWidth} data-testid="stitch-appearance-width"
              onChange={(e) => {
                const n = Number(e.target.value);
                if (Number.isFinite(n)) set({ strokeWidth: Math.min(LINE_WIDTH_MAX, Math.max(0, n)) });
              }} />
          </label>
          {style.strokeWidth === 0 ? (
            <p className="hint" data-testid="stitch-appearance-invisible">
              ⚠ A width of 0 draws no line{region ? " — only the fill shows" : ", so this matchline is not drawn on the sheet at all"}.
            </p>
          ) : null}
          <label className="frow">
            <span>Style</span>
            <Select value={style.lineStyle} ariaLabel="Line style" options={styles} onChange={(v) => set({ lineStyle: v })} />
          </label>
          <label className="frow">
            <span>Opacity (%)</span>
            <input type="number" min={0} max={100} value={pct(style.strokeOpacity)} data-testid="stitch-appearance-opacity"
              onChange={(e) => set({ strokeOpacity: fromPct(e.target.value, style.strokeOpacity) })} />
          </label>

          {region ? (
            <>
              <label className="frow">
                <span>Fill color</span>
                <ColorField text={colorFieldText} value={style.fillColor} ariaLabel="Fill color"
                  defaultColor={base.fillColor ?? style.strokeColor} onChange={(v) => set({ fillColor: v })} />
              </label>
              <label className="frow">
                <span>Fill opacity (%)</span>
                <input type="number" min={0} max={100} value={pct(style.fillOpacity)} disabled={style.fillColor === null}
                  onChange={(e) => set({ fillOpacity: fromPct(e.target.value, style.fillOpacity) })} />
              </label>
              <div className="pnl-search-opts">
                <Toggle label="Highlight" checked={!!style.highlight} disabled={style.fillColor === null}
                  onChange={(on) => set({ highlight: on || undefined })}
                  title="The fill darkens the drawing under it instead of covering it, so the linework shows through" />
              </div>
              <label className="frow">
                <span>Hatch</span>
                <Select<HatchChoice> value={style.hatch ?? "none"} ariaLabel="Hatch pattern" options={HATCH_OPTS} disabled={style.fillColor === null}
                  onChange={(v) => set({ hatch: v === "none" ? undefined : v })} />
              </label>
              <label className="frow">
                <span>Hatch scale (%)</span>
                <input type="number" min={HATCH_SCALE_MIN * 100} max={HATCH_SCALE_MAX * 100} step={10} disabled={!style.hatch || style.fillColor === null}
                  value={Math.round((style.hatchScale ?? 1) * 100)}
                  onChange={(e) => {
                    const n = Number(e.target.value);
                    if (Number.isFinite(n)) set({ hatchScale: Math.min(HATCH_SCALE_MAX, Math.max(HATCH_SCALE_MIN, n / 100)) });
                  }} />
              </label>
              {style.fillColor === null ? (
                <p className="hint">Hatch patterns and Highlight require a fill color.</p>
              ) : (
                <p className="hint">The hatch is drawn in the line color.</p>
              )}
            </>
          ) : null}
        </div>
        <footer className="modal-foot">
          <button className="tool" data-testid="stitch-appearance-reset" onClick={() => onChange({ ...base })}
            title="Back to how a new one is drawn">
            Reset
          </button>
          <span className="spacer" />
          <button className="btn" data-testid="stitch-appearance-done" onClick={onClose}>
            Done
          </button>
        </footer>
      </div>
    </div>
  );
}
