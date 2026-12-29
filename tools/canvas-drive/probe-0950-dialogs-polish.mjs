/**
 * Live Playwright modal & dialog polish audit (`probe-0950-dialogs-polish.mjs`):
 *   - Light Mode at 1024×768: SettingsPanel, PreflightDialog, CompareDocumentsDialog,
 *     and SummaryReportDialog fit cleanly inside viewport bounds with zero horizontal
 *     document overflow.
 *   - German (`de`): confirms lazy locale pack loads, Settings search no-matches text
 *     is localized, and dialogs stay unclipped.
 *   - Arabic (`ar`, `dir="rtl"`): confirms `dir === "rtl"` and dialogs stay inside bounds.
 *
 * Uses deterministic Playwright visibility/detachment waits (no fixed sleeps) so cold
 * lazy-chunk compiles never race `Escape`.
 *
 *   PW_MODULES=$HOME/.cache/pw/node_modules node tools/canvas-drive/probe-0950-dialogs-polish.mjs
 */
import { open } from "./drive.mjs";

const d = await open({ expandMarkups: false });
const { page } = d;
await page.setViewportSize({ width: 1024, height: 768 });

const MODAL_SEL = '[role="dialog"], .modal, .settings-panel';

async function setThemeAndLang(preset, language, expectedMenuLabel) {
  await page.evaluate(async ({ preset, language }) => {
    const { ensureLocaleLoaded } = await import("/src/engine/i18n/runtime.ts");
    if (language !== "en") await ensureLocaleLoaded(language);
    const { useSettingsStore } = await import("/src/state/settingsStore.ts");
    useSettingsStore.getState().update((s) => ({
      ...s,
      theme: { ...s.theme, preset },
      behavior: { ...s.behavior, language },
    }));
  }, { preset, language });
  const expectedDir = language === "ar" ? "rtl" : "ltr";
  await page.waitForFunction(
    (dir) => document.documentElement.dir === dir,
    expectedDir,
    { timeout: 10000 },
  );
  if (expectedMenuLabel) {
    await page.getByRole("button", { name: expectedMenuLabel, exact: true }).waitFor({
      state: "visible",
      timeout: 10000,
    });
  }
}

async function checkActiveModal(label) {
  await page.locator(MODAL_SEL).last().waitFor({ state: "visible", timeout: 15000 });
  const info = await page.evaluate((sel) => {
    const docOverflow = document.documentElement.scrollWidth - document.documentElement.clientWidth;
    const dialogs = [...document.querySelectorAll(sel)].filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 50 && r.height > 50;
    });
    const el = dialogs[dialogs.length - 1];
    if (!el) return { found: false, docOverflow };
    const r = el.getBoundingClientRect();
    return {
      found: true,
      docOverflow,
      left: Math.round(r.left),
      right: Math.round(r.right),
      top: Math.round(r.top),
      bottom: Math.round(r.bottom),
      w: window.innerWidth,
      h: window.innerHeight,
    };
  }, MODAL_SEL);
  d.check(
    info.found && info.docOverflow === 0 && info.left >= -2 && info.right <= info.w + 2 && info.top >= -2 && info.bottom <= info.h + 2,
    `${label} fits cleanly (${JSON.stringify(info)})`,
  );
}

async function openMenuItem(menuName, itemRe) {
  await page.getByRole("button", { name: menuName, exact: true }).click();
  await page.locator(".menu-dropdown").first().waitFor({ state: "visible", timeout: 5000 });
  await page.getByRole("menuitem", { name: itemRe }).first().click();
  await page.locator(MODAL_SEL).last().waitFor({ state: "visible", timeout: 15000 });
}

async function closeModal() {
  await page.keyboard.press("Escape");
  await page.locator(".modal-backdrop").waitFor({ state: "detached", timeout: 5000 }).catch(() => {});
  await page.waitForFunction(
    (sel) => {
      const visible = [...document.querySelectorAll(sel)].some((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 50 && r.height > 50;
      });
      return !visible;
    },
    MODAL_SEL,
    { timeout: 5000 },
  );
}

/* ── 1. Light Mode @ 1024×768 ──────────────────────────────────────────────── */
await setThemeAndLang("light", "en", "File");

await openMenuItem("File", /Settings/i);
await checkActiveModal("Light 1024×768 SettingsPanel");
await closeModal();

await openMenuItem("Document", /Preflight/i);
await checkActiveModal("Light 1024×768 PreflightDialog");
await closeModal();

await openMenuItem("Document", /Compare Documents/i);
await checkActiveModal("Light 1024×768 CompareDocumentsDialog");
await closeModal();

await openMenuItem("Automate", /Summary Report/i);
await checkActiveModal("Light 1024×768 Batch/SummaryDialog");
await closeModal();

/* ── 2. German (de) lazy pack + modal fit ──────────────────────────────────── */
await setThemeAndLang("light", "de", "Datei");
const deFile = await page.evaluate(async () => {
  const { tRuntime } = await import("/src/engine/i18n/runtime.ts");
  return tRuntime("de", "menu.file");
});
d.check(deFile === "Datei", `Lazy German pack loaded cleanly ("${deFile}")`);

await openMenuItem("Datei", /Einstellungen/i);
await checkActiveModal("German (de) 1024×768 SettingsPanel");
const searchBox = page.locator('[role="dialog"] input[type="search"], [role="dialog"] .settings-search input').first();
if (await searchBox.isVisible().catch(() => false)) {
  await searchBox.fill("zzzzzz_no_match");
  const noHits = page.locator("[data-settings-nohits]").first();
  await noHits.waitFor({ state: "visible", timeout: 4000 });
  const noHitsText = (await noHits.innerText()).trim();
  d.check(
    noHitsText.includes("Keine Einstellung entspricht"),
    `German Settings no-matches text localized ("${noHitsText}")`,
  );
  await searchBox.fill("");
}
await closeModal();

await openMenuItem("Dokument", /Dokumente vergleichen/i);
const deCmpTitle = await page.locator('[role="dialog"] .modal-head strong').last().textContent();
d.check(deCmpTitle?.trim() === "Dokumente vergleichen", `German CompareDocumentsDialog title localized ("${deCmpTitle?.trim()}")`);
await checkActiveModal("German (de) 1024×768 CompareDocumentsDialog");
await closeModal();

/* ── 3. Arabic (ar) RTL + modal fit ────────────────────────────────────────── */
await setThemeAndLang("dark", "ar", "ملف");
const dir = await page.evaluate(() => document.documentElement.dir);
d.check(dir === "rtl", `Arabic sets dir="rtl" (got "${dir}")`);

await openMenuItem("ملف", /الإعدادات/i);
await checkActiveModal("Arabic (ar) RTL 1024×768 SettingsPanel");
await closeModal();

await openMenuItem("مستند", /Preflight|فحص/i);
const arPfTitle = await page.locator('[role="dialog"] .modal-head strong').last().textContent();
d.check(Boolean(arPfTitle?.trim() && arPfTitle.trim() !== "Preflight"), `Arabic PreflightDialog title localized ("${arPfTitle?.trim()}")`);
await checkActiveModal("Arabic (ar) RTL 1024×768 PreflightDialog");
await closeModal();

d.report("Post-0.9.36 Modal & Dialog Polish — Deterministic Waits, Light 1024×768, DE & AR RTL");
