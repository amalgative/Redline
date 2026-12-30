/**
 * Lightweight runtime i18n loader.
 *
 * English (`en`) is bundled eagerly via `enMessages.ts`, `extraEnMessages.ts`,
 * and `waveEnMessages.ts` so cold startups avoid parsing any non-English locale
 * pack. Non-English packs are fetched individually on demand from
 * `./bundles/<locale>.ts` (~25 kB each instead of one ~470 kB bundle) and cached
 * in memory; subscribers re-render immediately once loaded.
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

type PackModule = { default: Record<MessageKey, string> };

const LOCALE_LOADERS: Record<Exclude<SupportedLocale, "en">, () => Promise<PackModule>> = {
  es: () => import("./bundles/es"),
  fr: () => import("./bundles/fr"),
  de: () => import("./bundles/de"),
  ja: () => import("./bundles/ja"),
  pt: () => import("./bundles/pt"),
  "zh-CN": () => import("./bundles/zh-CN"),
  "zh-TW": () => import("./bundles/zh-TW"),
  ko: () => import("./bundles/ko"),
  it: () => import("./bundles/it"),
  nl: () => import("./bundles/nl"),
  pl: () => import("./bundles/pl"),
  ar: () => import("./bundles/ar"),
  sv: () => import("./bundles/sv"),
  no: () => import("./bundles/no"),
  da: () => import("./bundles/da"),
  tr: () => import("./bundles/tr"),
  vi: () => import("./bundles/vi"),
  hi: () => import("./bundles/hi"),
  he: () => import("./bundles/he"),
};

const inflight = new Map<SupportedLocale, Promise<void>>();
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

/** Dynamically load a single non-English locale pack on demand if `locale !== "en"`. */
export function ensureLocaleLoaded(locale: SupportedLocale): Promise<void> {
  if (locale === "en" || loadedPacks[locale]) {
    return Promise.resolve();
  }
  const existing = inflight.get(locale);
  if (existing) return existing;
  const loader = LOCALE_LOADERS[locale];
  if (!loader) return Promise.resolve();
  const promise = loader()
    .then((mod) => {
      loadedPacks[locale] = mod.default;
      inflight.delete(locale);
      loadVersion += 1;
      for (const fn of listeners) fn();
    })
    .catch((err) => {
      inflight.delete(locale);
      throw err;
    });
  inflight.set(locale, promise);
  return promise;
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
