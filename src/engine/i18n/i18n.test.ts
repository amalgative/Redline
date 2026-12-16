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
  type MessageKey,
} from "./i18n.ts";

test("every supported locale defines 100% of English keys with non-empty strings", () => {
  const enKeys = Object.keys(MESSAGES.en) as MessageKey[];
  assert.ok(enKeys.length >= 25);
  assert.equal(LANGUAGE_OPTIONS.length, SUPPORTED_LOCALES.length + 1);
  for (const loc of SUPPORTED_LOCALES) {
    assert.equal(localeDirection(loc), "ltr");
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
  assert.equal(resolveLocale("auto", "zh-Hans"), "en");
  assert.equal(resolveLocale("fr", "en-US"), "fr");
});

test("t translates keys, interpolates parameters, and formats numbers", () => {
  assert.equal(t("en", "menu.file"), "File");
  assert.equal(t("es", "menu.file"), "Archivo");
  assert.equal(t("de", "menu.file"), "Datei");
  assert.equal(t("es", "start.reopenSession", { count: 3 }), "Reabrir última sesión (3)");
  assert.ok(formatLocaleNumber(1234.5, "en").includes("1"));
});
