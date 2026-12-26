import { useSettingsStore } from "../state/settingsStore";
import { Select } from "./common/Select";
import { ViewIcon } from "./icons";
import { THEME_PRESETS, type ThemePreset } from "../theme/themes";
import { useT } from "./useT";

/**
 * Theme-preset quick-switch (menu bar, left of the workspace-profile dropdown).
 * Dark / Light / OLED apply instantly; a "Custom" palette (edited in Settings ▸
 * Theme) shows as its own read-only entry until a preset is picked.
 */
const LABEL_KEYS: Record<ThemePreset, "theme.dark" | "theme.light" | "theme.oled"> = {
  dark: "theme.dark",
  light: "theme.light",
  oled: "theme.oled",
};

export function ThemeSelect() {
  const t = useT();
  const preset = useSettingsStore((s) => s.settings.theme.preset);
  const setPreset = (p: ThemePreset) =>
    useSettingsStore.getState().update((s) => ({ ...s, theme: { ...s.theme, preset: p, colors: THEME_PRESETS[p] } }));

  const options = (["dark", "light", "oled"] as ThemePreset[]).map((p) => ({ value: p, label: t(LABEL_KEYS[p]) }));
  // Keep "Custom" selectable-display only (picking a real preset leaves custom).
  if (preset === "custom") options.push({ value: "custom" as ThemePreset, label: t("theme.custom") });

  return (
    <Select
      value={preset}
      buttonLabel={
        <span className="sb-profile-label">
          <ViewIcon id="theme" />
          {preset === "custom" ? t("theme.custom") : t(LABEL_KEYS[preset as ThemePreset])}
        </span>
      }
      tooltip={t("theme.label")}
      tooltipPlacement="bottom"
      ariaLabel={t("theme.aria")}
      options={options}
      onChange={(v) => v !== "custom" && setPreset(v as ThemePreset)}
    />
  );
}
