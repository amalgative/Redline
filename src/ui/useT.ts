import { useCallback, useMemo } from "react";
import { resolveLocale, t, type MessageKey, type SupportedLocale } from "../engine/i18n/i18n";
import { useSettingsStore } from "../state/settingsStore";

/** Subscribe to the resolved UI locale from `settings.behavior.language`. */
export function useLocale(): SupportedLocale {
  const setting = useSettingsStore((s) => s.settings.behavior.language);
  return useMemo(() => resolveLocale(setting), [setting]);
}

/** Return a memoized translation lookup function bound to the active UI locale. */
export function useT(): (key: MessageKey, params?: Record<string, string | number>) => string {
  const locale = useLocale();
  return useCallback(
    (key: MessageKey, params?: Record<string, string | number>) => t(locale, key, params),
    [locale],
  );
}
