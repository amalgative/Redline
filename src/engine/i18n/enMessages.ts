/**
 * English-only core i18n catalogue, locale types, and pure helpers.
 * Non-English locale packs stay in i18n.ts/extraMessages.ts/waveMessages.ts so
 * English startups avoid downloading the 19-locale chunk.
 */
import { EXTRA_EN_MESSAGES } from "./extraEnMessages";
import { WAVE_EN_MESSAGES } from "./waveEnMessages";

export type SupportedLocale =
  | "en"
  | "es"
  | "fr"
  | "de"
  | "ja"
  | "pt"
  | "zh-CN"
  | "zh-TW"
  | "ko"
  | "it"
  | "nl"
  | "pl"
  | "ar"
  | "sv"
  | "no"
  | "da"
  | "tr"
  | "vi"
  | "hi"
  | "he";
export type LanguageSetting = "auto" | SupportedLocale;

export const SUPPORTED_LOCALES: readonly SupportedLocale[] = [
  "en",
  "es",
  "fr",
  "de",
  "ja",
  "pt",
  "zh-CN",
  "zh-TW",
  "ko",
  "it",
  "nl",
  "pl",
  "ar",
  "sv",
  "no",
  "da",
  "tr",
  "vi",
  "hi",
  "he",
];

export const LANGUAGE_OPTIONS: readonly { value: LanguageSetting; label: string }[] = [
  { value: "auto", label: "System Default (Auto)" },
  { value: "en", label: "English" },
  { value: "es", label: "Español" },
  { value: "fr", label: "Français" },
  { value: "de", label: "Deutsch" },
  { value: "ja", label: "日本語" },
  { value: "pt", label: "Português" },
  { value: "zh-CN", label: "简体中文" },
  { value: "zh-TW", label: "繁體中文" },
  { value: "ko", label: "한국어" },
  { value: "it", label: "Italiano" },
  { value: "nl", label: "Nederlands" },
  { value: "pl", label: "Polski" },
  { value: "sv", label: "Svenska" },
  { value: "no", label: "Norsk" },
  { value: "da", label: "Dansk" },
  { value: "tr", label: "Türkçe" },
  { value: "vi", label: "Tiếng Việt" },
  { value: "hi", label: "हिन्दी" },
  { value: "ar", label: "العربية" },
  { value: "he", label: "עברית" },
];

export const EN_BASE_MESSAGES = {
  "menu.file": "File",
  "menu.edit": "Edit",
  "menu.document": "Document",
  "menu.view": "View",
  "menu.tools": "Tools",
  "menu.automate": "Automate",
  "menu.window": "Window",
  "menu.help": "Help",
  "menu.undo": "Undo",
  "menu.redo": "Redo",
  "menu.commands": "Commands",
  "start.noDoc": "No document open.",
  "start.newPdf": "New PDF…",
  "start.open": "Open…",
  "start.openSample": "Open Sample Drawing…",
  "start.fromFiles": "From Files…",
  "start.combine": "Combine PDFs…",
  "start.reopenSession": "Reopen Last Session ({count})",
  "start.commands": "Commands",
  "start.recent": "Recent",
  "start.clear": "Clear",
  "start.nothingRecent": "Nothing opened yet — the files you open will be listed here.",
  "start.dropHint": "Tip: Drag and drop PDFs, images, Markdown, or CSV files anywhere to open or append pages.",
  "settings.title": "Settings",
  "settings.search": "Search settings",
  "settings.language": "Interface language",
  "settings.languageHint": "Applies immediately across menus, settings, status bar, and shortcuts reference.",
  "settings.done": "Done",
  "settings.cancel": "Cancel",
  "settings.group.General": "General",
  "settings.group.Interface": "Interface",
  "settings.group.Defaults": "Defaults",
  "settings.group.Tools": "Tools",
  "settings.group.Connections": "Connections",
  "settings.group.Advanced": "Advanced",
  "status.markupsList": "Markups list",
  "status.uncalibrated": "Uncalibrated",
  "status.zoomPresets": "Zoom presets",
  "status.offlineSync": "Sync queued ({count})",
  "shortcuts.title": "Keyboard Shortcuts",
  "shortcuts.search": "Search shortcuts or tools…",
  "shortcuts.customize": "Customize in Settings…",
  "shortcuts.close": "Close",
  "shortcuts.empty": "No shortcuts match that filter.",
  "shortcuts.cat.navigation": "Navigation & View",
  "shortcuts.cat.document": "Document & File",
  "shortcuts.cat.tools": "Drawing & Markup Tools",
} as const;

export type BaseMessageKey = keyof typeof EN_BASE_MESSAGES;
export const EN_ALL_MESSAGES = { ...EN_BASE_MESSAGES, ...EXTRA_EN_MESSAGES, ...WAVE_EN_MESSAGES } as const;
export type MessageKey = keyof typeof EN_ALL_MESSAGES;

/** Resolve a `"auto"` or explicit language setting against a BCP-47 tag into a supported locale. */
export function resolveLocale(setting: LanguageSetting, navigatorLang?: string): SupportedLocale {
  if (setting !== "auto" && SUPPORTED_LOCALES.includes(setting)) {
    return setting;
  }
  const raw = (navigatorLang ?? (typeof navigator !== "undefined" ? navigator.language : "en")).trim().toLowerCase();
  for (const loc of SUPPORTED_LOCALES) {
    if (loc.toLowerCase() === raw) return loc;
  }
  const parts = raw.split(/[-_]/).filter(Boolean);
  const primary = parts[0] ?? "en";
  if (primary === "zh") {
    if (parts.some((p) => p === "tw" || p === "hk" || p === "mo" || p === "hant")) {
      return "zh-TW";
    }
    return "zh-CN";
  }
  if (primary === "nb" || primary === "nn") return "no";
  if (primary === "iw") return "he";
  if ((SUPPORTED_LOCALES as readonly string[]).includes(primary)) {
    return primary as SupportedLocale;
  }
  return "en";
}

/** Text reading direction for a supported locale (RTL enabled for Arabic & Hebrew). */
export function localeDirection(locale: SupportedLocale): "ltr" | "rtl" {
  return locale === "ar" || locale === "he" ? "rtl" : "ltr";
}

/** Sync `<html lang>` and `<html dir>` to the resolved active locale. */
export function applyDocumentLocale(setting: LanguageSetting): SupportedLocale {
  const locale = resolveLocale(setting);
  if (typeof document !== "undefined") {
    document.documentElement.lang = locale;
    document.documentElement.dir = localeDirection(locale);
  }
  return locale;
}

/** Format numbers according to the active locale. */
export function formatLocaleNumber(
  value: number,
  locale: SupportedLocale,
  opts?: Intl.NumberFormatOptions,
): string {
  return new Intl.NumberFormat(locale, opts).format(value);
}
