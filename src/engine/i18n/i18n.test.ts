import test from "node:test";
import assert from "node:assert/strict";
import {
  LANGUAGE_OPTIONS,
  MESSAGES,
  SUPPORTED_LOCALES,
  formatLocaleNumber,
  localeDirection,
  resolveLocale,
  t,
  translateMenuLabel,
  translatePanelTitle,
  type MessageKey,
} from "./i18n.ts";
import { MENU_LABEL_TO_KEY } from "./extraEnMessages.ts";
import { ensureLocaleLoaded, tRuntime } from "./runtime.ts";
import { ACTIVITY_PANELS } from "../../ui/panels/activityPanels.ts";

test("every supported locale defines 100% of English keys with non-empty strings", () => {
  const enKeys = Object.keys(MESSAGES.en) as MessageKey[];
  assert.ok(enKeys.length >= 25);
  assert.equal(SUPPORTED_LOCALES.length, 20);
  assert.equal(LANGUAGE_OPTIONS.length, SUPPORTED_LOCALES.length + 1);
  for (const loc of SUPPORTED_LOCALES) {
    assert.equal(localeDirection(loc), loc === "ar" || loc === "he" ? "rtl" : "ltr");
    for (const k of enKeys) {
      assert.equal(typeof MESSAGES[loc][k], "string", `${loc}.${k} missing`);
      assert.ok(MESSAGES[loc][k].trim().length > 0, `${loc}.${k} empty`);
    }
  }
});

test("resolveLocale maps auto navigator tags and falls back cleanly to en", () => {
  assert.equal(resolveLocale("auto", "es-MX"), "es");
  assert.equal(resolveLocale("auto", "fr-CA"), "fr");
  assert.equal(resolveLocale("auto", "de-DE"), "de");
  assert.equal(resolveLocale("auto", "ja-JP"), "ja");
  assert.equal(resolveLocale("auto", "pt-BR"), "pt");
  assert.equal(resolveLocale("auto", "zh-Hans"), "zh-CN");
  assert.equal(resolveLocale("auto", "zh-CN"), "zh-CN");
  assert.equal(resolveLocale("auto", "zh-TW"), "zh-TW");
  assert.equal(resolveLocale("auto", "zh-HK"), "zh-TW");
  assert.equal(resolveLocale("auto", "zh-Hant-TW"), "zh-TW");
  assert.equal(resolveLocale("auto", "ko-KR"), "ko");
  assert.equal(resolveLocale("auto", "it-IT"), "it");
  assert.equal(resolveLocale("auto", "nl-NL"), "nl");
  assert.equal(resolveLocale("auto", "pl-PL"), "pl");
  assert.equal(resolveLocale("auto", "ar-AE"), "ar");
  assert.equal(resolveLocale("auto", "sv-SE"), "sv");
  assert.equal(resolveLocale("auto", "nb-NO"), "no");
  assert.equal(resolveLocale("auto", "nn-NO"), "no");
  assert.equal(resolveLocale("auto", "da-DK"), "da");
  assert.equal(resolveLocale("auto", "tr-TR"), "tr");
  assert.equal(resolveLocale("auto", "vi-VN"), "vi");
  assert.equal(resolveLocale("auto", "hi-IN"), "hi");
  assert.equal(resolveLocale("auto", "he-IL"), "he");
  assert.equal(resolveLocale("auto", "iw-IL"), "he");
  assert.equal(resolveLocale("auto", "xx-YY"), "en");
  assert.equal(resolveLocale("fr", "en-US"), "fr");
});

test("t translates keys, interpolates parameters, and formats numbers", () => {
  assert.equal(t("en", "menu.file"), "File");
  assert.equal(t("es", "menu.file"), "Archivo");
  assert.equal(t("de", "menu.file"), "Datei");
  assert.equal(t("zh-CN", "menu.file"), "文件");
  assert.equal(t("ar", "menu.file"), "ملف");
  assert.equal(t("sv", "menu.file"), "Arkiv");
  assert.equal(t("he", "menu.file"), "קובץ");
  assert.equal(t("es", "start.reopenSession", { count: 3 }), "Reabrir última sesión (3)");
  assert.ok(formatLocaleNumber(1234.5, "en").includes("1"));
  assert.equal(translatePanelTitle("es", "pages", "Pages"), "Páginas");
  assert.equal(translatePanelTitle("en", "unknown-id", "Custom"), "Custom");
  assert.equal(translateMenuLabel("fr", "New PDF…"), "Nouveau PDF…");
  assert.equal(translateMenuLabel("ar", "Unlisted Item"), "Unlisted Item");
});

test("20-locale audit: placeholder parity, activity panels, menu mappings, and non-Latin translation coverage", () => {
  const enKeys = Object.keys(MESSAGES.en) as MessageKey[];
  const ph = (s: string) => [...new Set([...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]))].sort().join(",");

  for (const loc of SUPPORTED_LOCALES) {
    if (loc === "en") continue;
    for (const k of enKeys) {
      assert.equal(
        ph(MESSAGES[loc][k]),
        ph(MESSAGES.en[k]),
        `placeholder mismatch for ${loc}.${k}: "${MESSAGES[loc][k]}" vs "${MESSAGES.en[k]}"`,
      );
    }
  }

  for (const p of ACTIVITY_PANELS) {
    const key = `panel.${p.id}` as MessageKey;
    assert.equal(typeof MESSAGES.en[key], "string", `missing panel key ${key}`);
  }

  for (const [label, key] of Object.entries(MENU_LABEL_TO_KEY)) {
    assert.equal(typeof MESSAGES.en[key as MessageKey], "string", `MENU_LABEL_TO_KEY["${label}"] -> unknown key ${key}`);
  }

  for (const loc of ["ja", "zh-CN", "zh-TW", "ko", "ar", "hi", "he"] as const) {
    const translated = enKeys.filter((k) => MESSAGES[loc][k] !== MESSAGES.en[k]).length;
    const ratio = translated / enKeys.length;
    assert.ok(ratio >= 0.85, `${loc} translated only ${(ratio * 100).toFixed(1)}% of keys`);
  }

  assert.equal(t("en", "markups.thisPage"), "This Page");
  assert.notEqual(t("es", "markups.thisPage"), "This Page");
  assert.notEqual(t("ja", "m3d.mepSystems"), "MEP Systems");
  assert.notEqual(t("ar", "forms.sortByDeps"), "Sort by Dependencies");
});

test("runtime lazy locale loader serves English immediately and loads non-English packs on demand", async () => {
  assert.equal(tRuntime("en", "menu.file"), "File");
  await ensureLocaleLoaded("de");
  assert.equal(tRuntime("de", "menu.file"), "Datei");
  await ensureLocaleLoaded("ar");
  assert.equal(tRuntime("ar", "bmk.audit"), "تدقيق");
});
