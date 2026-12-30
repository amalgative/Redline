/**
 * Lightweight multi-language localization catalogue and locale resolution.
 * Supports 20 languages (`en`, `es`, `fr`, `de`, `ja`, `pt`, `zh-CN`, `zh-TW`,
 * `ko`, `it`, `nl`, `pl`, `ar`, `sv`, `no`, `da`, `tr`, `vi`, `hi`, `he`) +
 * `auto` OS detection, including RTL (`ar`, `he`).
 *
 * Non-English packs live in `./bundles/<locale>.ts` so `runtime.ts` lazy-loads
 * only the active locale (~25 kB) instead of bundling all 19 together.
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
import es from "./bundles/es";
import fr from "./bundles/fr";
import de from "./bundles/de";
import ja from "./bundles/ja";
import pt from "./bundles/pt";
import zhCN from "./bundles/zh-CN";
import zhTW from "./bundles/zh-TW";
import ko from "./bundles/ko";
import it from "./bundles/it";
import nl from "./bundles/nl";
import pl from "./bundles/pl";
import ar from "./bundles/ar";
import sv from "./bundles/sv";
import no from "./bundles/no";
import da from "./bundles/da";
import tr from "./bundles/tr";
import vi from "./bundles/vi";
import hi from "./bundles/hi";
import he from "./bundles/he";

export {
  EN_ALL_MESSAGES,
  LANGUAGE_OPTIONS,
  MENU_LABEL_TO_KEY,
  SUPPORTED_LOCALES,
  applyDocumentLocale,
  formatLocaleNumber,
  localeDirection,
  resolveLocale,
  type LanguageSetting,
  type MessageKey,
  type SupportedLocale,
};

export const MESSAGES: Record<SupportedLocale, Record<MessageKey, string>> = {
  en: EN_ALL_MESSAGES as Record<MessageKey, string>,
  es,
  fr,
  de,
  ja,
  pt,
  "zh-CN": zhCN,
  "zh-TW": zhTW,
  ko,
  it,
  nl,
  pl,
  ar,
  sv,
  no,
  da,
  tr,
  vi,
  hi,
  he,
};

export function t(
  locale: SupportedLocale,
  key: MessageKey,
  params?: Record<string, string | number>,
): string {
  const raw = MESSAGES[locale]?.[key] ?? MESSAGES.en[key];
  if (!params) return raw;
  return raw.replace(/\{([a-zA-Z0-9_]+)\}/g, (_, k) =>
    params[k] !== undefined ? String(params[k]) : `{${k}}`,
  );
}

export function translatePanelTitle(
  locale: SupportedLocale,
  panelId: string,
  fallback: string,
): string {
  const key = `panel.${panelId}` as MessageKey;
  return MESSAGES[locale]?.[key] ?? fallback;
}

export function translateMenuLabel(locale: SupportedLocale, label: string): string {
  const key = MENU_LABEL_TO_KEY[label];
  if (key) return MESSAGES[locale]?.[key] ?? label;
  return label;
}
