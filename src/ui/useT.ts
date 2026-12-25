import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import {
  ensureLocaleLoaded,
  getLocalePackVersion,
  resolveLocale,
  subscribeLocalePack,
  tRuntime,
  type MessageKey,
  type SupportedLocale,
} from "../engine/i18n/runtime";
import { useSettingsStore } from "../state/settingsStore";

/** Subscribe to the resolved UI locale from `settings.behavior.language`. */
export function useLocale(): SupportedLocale {
  const setting = useSettingsStore((s) => s.settings.behavior.language);
  const locale = useMemo(() => resolveLocale(setting), [setting]);
  useEffect(() => {
    if (locale !== "en") void ensureLocaleLoaded(locale);
  }, [locale]);
  return locale;
}

/** Return a memoized translation lookup function bound to the active UI locale. */
export function useT(): (key: MessageKey, params?: Record<string, string | number>) => string {
  const locale = useLocale();
  const packVersion = useSyncExternalStore(subscribeLocalePack, getLocalePackVersion, getLocalePackVersion);
  return useCallback(
    (key: MessageKey, params?: Record<string, string | number>) => tRuntime(locale, key, params),
    [locale, packVersion],
  );
}
