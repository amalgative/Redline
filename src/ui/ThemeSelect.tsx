import { useSettingsStore } from "../state/settingsStore";
import { Select } from "./common/Select";
import { ViewIcon } from "./icons";
import { THEME_PRESETS, type ThemePreset } from "../theme/themes";

/**
 * Theme-preset quick-switch (menu bar, left of the workspace-profile dropdown).
 * Dark / Light / OLED apply instantly; a "Custom" palette (edited in Settings ▸
 * Theme) shows as its own read-only entry until a preset is picked.
 */
const LABELS: Record<ThemePreset, string> = { dark: "Dark", light: "Light", oled: "OLED" };

export function ThemeSelect() {
  const preset = useSettingsStore((s) => s.settings.theme.preset);
  const setPreset = (p: ThemePreset) =>
    useSettingsStore.getState().update((s) => ({ ...s, theme: { ...s.theme, preset: p, colors: THEME_PRESETS[p] } }));

  const options = (["dark", "light", "oled"] as ThemePreset[]).map((p) => ({ value: p, label: LABELS[p] }));
  // Keep "Custom" selectable-display only (picking a real preset leaves custom).
  if (preset === "custom") options.push({ value: "custom" as ThemePreset, label: "Custom" });

  return (
    <Select
      value={preset}
      buttonLabel={
        <span className="sb-profile-label">
          <ViewIcon id="theme" />
          {preset === "custom" ? "Custom" : LABELS[preset as ThemePreset]}
        </span>
      }
      tooltip="Theme"
      tooltipPlacement="bottom"
      ariaLabel="Theme preset"
      options={options}
      onChange={(v) => v !== "custom" && setPreset(v as ThemePreset)}
    />
  );
}
