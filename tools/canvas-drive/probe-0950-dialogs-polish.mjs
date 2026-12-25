/**
 * Live Playwright modal & dialog polish audit (`probe-0950-dialogs-polish.mjs`):
 *   - Light Mode at 1024×768: SettingsPanel, PreflightDialog, CompareDocumentsDialog,
 *     SummaryReportDialog, and BatchDialog fit cleanly inside viewport bounds with
 *     zero horizontal document overflow.
 *   - German (`de`): confirms lazy locale pack loads and dialogs stay unclipped.
 *   - Arabic (`ar`, `dir="rtl"`): confirms `dir === "rtl"` and dialogs stay inside bounds.
 *
 *   PW_MODULES=$HOME/.cache/pw/node_modules node tools/canvas-drive/probe-0950-dialogs-polish.mjs
 */
import { open } from "./drive.mjs";

const d = await open({ expandMarkups: false });
const { page } = d;
await page.setViewportSize({ width: 1024, height: 768 });
await page.waitForTimeout(350);

async function setThemeAndLang(preset, language) {
  await page.evaluate(async ({ preset, language }) => {
    const { useSettingsStore } = await import("/src/state/settingsStore.ts");
    useSettingsStore.getState().update((s) => ({
      ...s,
      theme: { ...s.theme, preset },
      behavior: { ...s.behavior, language },
    }));
  }, { preset, language });
  await page.waitForTimeout(450);
}

async function checkActiveModal(label) {
  const info = await page.evaluate(() => {
    const docOverflow = document.documentElement.scrollWidth - document.documentElement.clientWidth;
    const dialogs = [...document.querySelectorAll('[role="dialog"], .modal, .settings-panel')].filter((el) => {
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
  });
  d.check(
    info.found && info.docOverflow === 0 && info.left >= -2 && info.right <= info.w + 2 && info.top >= -2 && info.bottom <= info.h + 2,
    `${label} fits cleanly (${JSON.stringify(info)})`,
  );
}

async function openMenuItem(menuName, itemText) {
  await page.getByRole("button", { name: menuName, exact: true }).click();
  await page.waitForTimeout(120);
  await page.getByRole("menuitem", { name: itemText }).first().click();
  await page.waitForTimeout(350);
}

/* ── 1. Light Mode @ 1024×768 ──────────────────────────────────────────────── */
await setThemeAndLang("light", "en");

// Settings
await page.getByRole("button", { name: "File", exact: true }).click();
await page.waitForTimeout(100);
await page.getByRole("menuitem", { name: /Settings/i }).first().click();
await page.waitForTimeout(350);
await checkActiveModal("Light 1024×768 SettingsPanel");
await page.keyboard.press("Escape");
await page.waitForTimeout(200);

// Preflight
await openMenuItem("Document", /Preflight/i);
await checkActiveModal("Light 1024×768 PreflightDialog");
await page.keyboard.press("Escape");
await page.waitForTimeout(200);

// Compare Documents
await openMenuItem("Document", /Compare Documents/i);
await checkActiveModal("Light 1024×768 CompareDocumentsDialog");
await page.keyboard.press("Escape");
await page.waitForTimeout(200);

// Batch / Summary via bus or menu
await page.getByRole("button", { name: "Automate", exact: true }).click();
await page.waitForTimeout(100);
await page.getByRole("menuitem", { name: /Summary Report/i }).first().click();
await page.waitForTimeout(350);
await checkActiveModal("Light 1024×768 Batch/SummaryDialog");
await page.keyboard.press("Escape");
await page.waitForTimeout(200);

/* ── 2. German (de) lazy pack + modal fit ──────────────────────────────────── */
await setThemeAndLang("light", "de");
await page.evaluate(async () => {
  const { ensureLocaleLoaded, tRuntime } = await import("/src/engine/i18n/runtime.ts");
  await ensureLocaleLoaded("de");
  window.__deFile = tRuntime("de", "menu.file");
});
const deFile = await page.evaluate(() => window.__deFile);
d.check(deFile === "Datei", `Lazy German pack loaded cleanly ("${deFile}")`);

await page.getByRole("button", { name: "Datei", exact: true }).click();
await page.waitForTimeout(100);
await page.getByRole("menuitem", { name: /Einstellungen/i }).first().click();
await page.waitForTimeout(350);
await checkActiveModal("German (de) 1024×768 SettingsPanel");
await page.keyboard.press("Escape");
await page.waitForTimeout(200);

// Localized German dialog title check on Compare Documents
await page.getByRole("button", { name: "Dokument", exact: true }).click();
await page.waitForTimeout(120);
await page.getByRole("menuitem", { name: /Dokumente vergleichen/i }).first().click();
await page.waitForTimeout(350);
const deCmpTitle = await page.locator('[role="dialog"] .modal-head strong').last().textContent();
d.check(deCmpTitle?.trim() === "Dokumente vergleichen", `German CompareDocumentsDialog title localized ("${deCmpTitle?.trim()}")`);
await checkActiveModal("German (de) 1024×768 CompareDocumentsDialog");
await page.keyboard.press("Escape");
await page.waitForTimeout(200);

/* ── 3. Arabic (ar) RTL + modal fit ────────────────────────────────────────── */
await setThemeAndLang("dark", "ar");
const dir = await page.evaluate(() => document.documentElement.dir);
d.check(dir === "rtl", `Arabic sets dir="rtl" (got "${dir}")`);
await page.getByRole("button", { name: "ملف", exact: true }).click();
await page.waitForTimeout(100);
await page.getByRole("menuitem", { name: /الإعدادات/i }).first().click();
await page.waitForTimeout(350);
await checkActiveModal("Arabic (ar) RTL 1024×768 SettingsPanel");
await page.keyboard.press("Escape");
await page.waitForTimeout(200);

// Localized Arabic dialog title check on Preflight
await page.getByRole("button", { name: "مستند", exact: true }).click();
await page.waitForTimeout(120);
await page.getByRole("menuitem", { name: /Preflight|فحص/i }).first().click();
await page.waitForTimeout(350);
const arPfTitle = await page.locator('[role="dialog"] .modal-head strong').last().textContent();
d.check(Boolean(arPfTitle?.trim() && arPfTitle.trim() !== "Preflight"), `Arabic PreflightDialog title localized ("${arPfTitle?.trim()}")`);
await checkActiveModal("Arabic (ar) RTL 1024×768 PreflightDialog");
await page.keyboard.press("Escape");

d.report("Post-0.9.36 Modal & Dialog Polish — Light 1024×768, German (de) & Arabic (ar) RTL");
