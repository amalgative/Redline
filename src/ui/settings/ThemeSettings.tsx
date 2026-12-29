import { type UserSettings } from "../../engine/settings/schema";
import { ColorField } from "../common/ColorField";
import { useColorFieldText } from "../colorFieldText";
import { useSettingsStore } from "../../state/settingsStore";
import {
  resolveTheme,
  THEME_PRESETS,
  THEME_TOKENS,
  UI_SCALES,
  type ThemeColors,
  type ThemePreset,
} from "../../theme/themes";
import { Select } from "../common/Select";
import {
  applySheetDisplay,
  sheetDisplayMode,
  SHEET_DISPLAY_LABELS,
  SHEET_DISPLAY_MODES,
  type SheetDisplayMode,
} from "../SheetDisplaySelect";

/** Ruler tick units — "Auto" is scale-aware, the rest are paper measurements. */
const RULER_UNITS: { value: UserSettings["behavior"]["rulerUnit"]; label: string }[] = [
  { value: "auto", label: "Auto (follow drawing scale)" },
  { value: "pt", label: "Points" },
  { value: "in", label: "Inches" },
  { value: "mm", label: "Millimeters" },
  { value: "cm", label: "Centimeters" },
];

/** Theme presets, sheet display, viewport aids, interface scale, and custom color tokens. */
export function ThemeSettings() {
  const colorFieldText = useColorFieldText();
  const settings = useSettingsStore((s) => s.settings);
  const update = useSettingsStore((s) => s.update);
  const themeColors = resolveTheme(settings.theme);

  const setBehavior = (p: Partial<UserSettings["behavior"]>) =>
    update((s) => ({ ...s, behavior: { ...s.behavior, ...p } }));
  const setThemePreset = (preset: ThemePreset) =>
    update((s) => ({ ...s, theme: { ...s.theme, preset, colors: THEME_PRESETS[preset] } }));
  const setThemeColor = (key: keyof ThemeColors, value: string) =>
    update((s) => {
      const base = s.theme.preset === "custom" ? s.theme.colors : THEME_PRESETS[s.theme.preset];
      return { ...s, theme: { ...s.theme, preset: "custom" as const, colors: { ...base, [key]: value } } };
    });

  return (
    <section>
      <h4>Preset</h4>
      <div className="theme-presets">
        {(["dark", "light", "oled"] as ThemePreset[]).map((p) => (
          <button
            key={p}
            className={`tool${settings.theme.preset === p ? " active" : ""}`}
            onClick={() => setThemePreset(p)}
          >
            {p === "oled" ? "OLED" : p[0].toUpperCase() + p.slice(1)}
          </button>
        ))}
        {settings.theme.preset === "custom" && <span className="hint">Custom</span>}
      </div>
      <label className="frow">
        <span>Sheet display</span>
        <Select<SheetDisplayMode>
          value={sheetDisplayMode(settings.behavior)}
          ariaLabel="Sheet display"
          options={SHEET_DISPLAY_MODES.map((m) => ({ value: m, label: SHEET_DISPLAY_LABELS[m] }))}
          onChange={(v) => update((s) => ({ ...s, behavior: { ...s.behavior, ...applySheetDisplay(v) } }))}
        />
      </label>
      <p className="hint">
        Dim reduces glare; Invert uses a dark sheet while preserving markup colors (view-only, also in View ▸ Sheet Display).
      </p>

      <h4>Viewport aids</h4>
      <div className="frow">
        <span>Crosshair color</span>
        <ColorField text={colorFieldText} allowNone={false} ariaLabel="Crosshair color" value={settings.behavior.crosshairColor}
          onChange={(v) => v && setBehavior({ crosshairColor: v })} /></div>
      <label className="frow">
        <span>Ruler units</span>
        <Select<UserSettings["behavior"]["rulerUnit"]>
          value={settings.behavior.rulerUnit}
          ariaLabel="Ruler units"
          options={RULER_UNITS}
          onChange={(v) => setBehavior({ rulerUnit: v })}
        />
      </label>
      <p className="hint">
        Auto follows drawing scale (real units when calibrated, points otherwise). Toggle rulers and crosshair under View.
      </p>

      <h4>Interface size</h4>
      <label className="frow">
        <span>Interface size</span>
        <Select
          value={String(settings.theme.scale ?? 1)}
          ariaLabel="Interface size"
          options={UI_SCALES.map((s) => ({ value: s.value, label: s.label }))}
          onChange={(v) => update((s) => ({ ...s, theme: { ...s.theme, scale: Number(v) } }))}
        />
      </label>
      <p className="hint">Scales the interface chrome (menus, panels, text). The PDF has its own zoom.</p>
      <div className="frow">
        <span>Grab box size (px)</span>
        {/* outline color is in the Colors list below ("Grab point outline") */}
        <div className="pnl-actions">
          {[3, 4, 6, 8, 10].map((px) => (
            <button
              key={px}
              type="button"
              className={`tool${(settings.theme.gripSize ?? 4) === px ? " active" : ""}`}
              onClick={() => update((s) => ({ ...s, theme: { ...s.theme, gripSize: px } }))}
            >
              {px}px
            </button>
          ))}
          <input
            type="number"
            min={2}
            max={14}
            step={1}
            aria-label="Grab box size (px)"
            value={settings.theme.gripSize ?? 4}
            onChange={(e) => update((s) => ({ ...s, theme: { ...s.theme, gripSize: Number(e.target.value) } }))}
          />
        </div>
      </div>

      <h4>Colors</h4>
      {THEME_TOKENS.map(({ key, label }) => (
        <div className="frow" key={key}>
          <span>{label}</span>
          <ColorField
            text={colorFieldText}
            allowNone={false}
            ariaLabel={label}
            value={themeColors[key]}
            onChange={(v) => v && setThemeColor(key, v)}
          />
        </div>
      ))}
      <p className="hint">
        Colors apply live and travel with your settings; editing any color switches the preset to Custom.
      </p>
    </section>
  );
}
