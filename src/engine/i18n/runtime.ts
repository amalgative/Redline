/**
 * Lightweight runtime i18n loader.
 *
 * English (`en`) is bundled eagerly via `enMessages.ts`, `extraEnMessages.ts`,
 * and `waveEnMessages.ts` so cold startups avoid parsing all 19 non-English
 * locale packs. Non-English packs are fetched on demand via dynamic `import("./i18n")`
 * and cached in memory; subscribers re-render immediately once loaded.
 */
import {
  EN_ALL_MESSAGES,
  LANGUAGE_OPTIONS,
  SUPPORTED_LOCALES,
  applyDocumentLocale,
  formatLocaleNumber,
  localeDirection,
  resolveLocale,
  type LanguageSetting,
  type MessageKey,
  type SupportedLocale,
} from "./enMessages";
import { MENU_LABEL_TO_KEY } from "./extraEnMessages";

export {
  LANGUAGE_OPTIONS,
  SUPPORTED_LOCALES,
  applyDocumentLocale,
  formatLocaleNumber,
  localeDirection,
  resolveLocale,
  type LanguageSetting,
  type MessageKey,
  type SupportedLocale,
};

const loadedPacks: Partial<Record<SupportedLocale, Record<MessageKey, string>>> = {
  en: EN_ALL_MESSAGES as Record<MessageKey, string>,
};

let allLoaded = false;
let loadPromise: Promise<void> | null = null;
let loadVersion = 0;
const listeners = new Set<() => void>();

export function subscribeLocalePack(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function getLocalePackVersion(): number {
  return loadVersion;
}

/** Dynamically load the non-English locale packs once if `locale !== "en"`. */
export function ensureLocaleLoaded(locale: SupportedLocale): Promise<void> {
  if (locale === "en" || allLoaded || loadedPacks[locale]) {
    return Promise.resolve();
  }
  if (!loadPromise) {
    loadPromise = import("./i18n").then((mod) => {
      for (const loc of SUPPORTED_LOCALES) {
        loadedPacks[loc] = mod.MESSAGES[loc];
      }
      allLoaded = true;
      loadVersion += 1;
      for (const fn of listeners) fn();
    });
  }
  return loadPromise;
}

/** Synchronous lookup against cached packs (falls back to English and triggers lazy load). */
export function tRuntime(
  locale: SupportedLocale,
  key: MessageKey,
  params?: Record<string, string | number>,
): string {
  if (locale !== "en" && !loadedPacks[locale]) {
    void ensureLocaleLoaded(locale);
  }
  const dict = loadedPacks[locale] ?? loadedPacks.en!;
  const raw = dict[key] ?? EN_ALL_MESSAGES[key];
  if (!params) return raw;
  return raw.replace(/\{([a-zA-Z0-9_]+)\}/g, (_, k) =>
    params[k] !== undefined ? String(params[k]) : `{${k}}`,
  );
}

/** Translate a registered Activity Bar / dock panel title by id, falling back to `fallback`. */
export function translatePanelTitleRuntime(
  locale: SupportedLocale,
  panelId: string,
  fallback: string,
): string {
  if (locale !== "en" && !loadedPacks[locale]) {
    void ensureLocaleLoaded(locale);
  }
  const key = `panel.${panelId}` as MessageKey;
  const dict = loadedPacks[locale] ?? loadedPacks.en!;
  return dict[key] ?? fallback;
}

/** Translate a known menu label, falling back to `label` untouched if no key exists. */
export function translateMenuLabelRuntime(locale: SupportedLocale, label: string): string {
  const key = MENU_LABEL_TO_KEY[label];
  if (!key) return label;
  if (locale !== "en" && !loadedPacks[locale]) {
    void ensureLocaleLoaded(locale);
  }
  const dict = loadedPacks[locale] ?? loadedPacks.en!;
  return dict[key] ?? label;
}
