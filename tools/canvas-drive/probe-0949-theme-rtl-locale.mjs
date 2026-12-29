/**
 * Live Playwright visual/layout sweep (`probe-0949-theme-rtl-locale.mjs`):
 *   - Light Mode (`theme: "light"`): zero horizontal overflow and WCAG contrast check on
 *     `.m3d-pin-badge.open`, `.m3d-pin-badge.resolved`, `.field-badge-offline`, and
 *     `.mk-pickup-badge--spatial` computed colors against light surface backgrounds.
 *   - German (`de`): long translated chrome labels render cleanly in BookmarksPanel,
 *     PrintProductionPanel, and SubmittalBuilderDialog with zero horizontal overflow.
 *   - Arabic (`ar`, `dir="rtl"`): `document.documentElement.dir === "rtl"`, zero horizontal
 *     overflow, and localized Arabic labels visible in BookmarksPanel and PrintProductionPanel.
 *
 *   PW_MODULES=$HOME/.cache/pw/node_modules node tools/canvas-drive/probe-0949-theme-rtl-locale.mjs
 */
import { open } from "./drive.mjs";

const d = await open({ expandMarkups: false });
const { page } = d;
await page.setViewportSize({ width: 1280, height: 800 });
await page.waitForTimeout(350);

async function setThemeAndLocale(preset, language) {
  await page.evaluate(async ({ preset, language }) => {
    const { useSettingsStore } = await import("/src/state/settingsStore.ts");
    useSettingsStore.getState().update((s) => ({
      ...s,
      theme: { ...s.theme, preset },
      behavior: { ...s.behavior, language },
    }));
  }, { preset, language });
  await page.waitForTimeout(350);
}

const docOverflow = () =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

/* ── 1. Light Mode Contrast & Overflow ─────────────────────────────────────── */
await setThemeAndLocale("light", "en");
const lightChecks = await page.evaluate(() => {
  const parseRgb = (str) => {
    const srgb = str.match(/color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)/);
    if (srgb) return [Math.round(Number(srgb[1]) * 255), Math.round(Number(srgb[2]) * 255), Math.round(Number(srgb[3]) * 255)];
    const m = str.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
    return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : [0, 0, 0];
  };
  const lum = ([r, g, b]) => {
    const f = (v) => {
      const n = v / 255;
      return n <= 0.03928 ? n / 12.92 : Math.pow((n + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  const ratio = (c1, c2) => {
    const a = lum(c1);
    const b = lum(c2);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  };

  // Resolve computed colors using temporary hidden elements inside the live light theme.
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;left:-9999px;top:0;background:var(--bg-panel);";
  document.body.appendChild(host);
  const bg = parseRgb(getComputedStyle(host).backgroundColor);

  const probeClass = (cls) => {
    const el = document.createElement("span");
    el.className = cls;
    el.textContent = "Badge";
    host.appendChild(el);
    const cs = getComputedStyle(el);
    const fg = parseRgb(cs.color);
    return { cls, fg: cs.color, bg: getComputedStyle(host).backgroundColor, cr: Math.round(ratio(fg, bg) * 100) / 100 };
  };

  const results = [
    probeClass("m3d-pin-badge open"),
    probeClass("m3d-pin-badge resolved"),
    probeClass("field-badge-offline"),
    probeClass("mk-pickup-badge--spatial"),
  ];
  host.remove();
  return results;
});

for (const r of lightChecks) {
  d.check(r.cr >= 3.0, `Light contrast for .${r.cls.replace(/ /g, ".")}: ${r.cr}:1 (${r.fg} on ${r.bg})`);
}

d.check((await docOverflow()) === 0, "Light mode (en): zero horizontal overflow");
d.check(await d.openPanel("Bookmarks"), "Bookmarks panel opens (light/en)");
await page.getByTestId("bmk-audit-btn").click();
await page.waitForTimeout(150);
d.check(await page.getByTestId("bmk-audit-card").isVisible(), "Bookmarks audit card visible in light mode");
d.check(await d.openPanel("Print Production"), "Print Production panel opens (light/en)");
await page.waitForTimeout(200);
d.check(await page.getByTestId("pp-analyze-ink").isVisible(), "Print Production Analyze button visible (light/en)");
await page.getByTestId("pp-analyze-ink").click();
await page.getByTestId("pp-trap-summary").waitFor({ state: "visible", timeout: 10000 });
d.check(await page.getByTestId("pp-trap-summary").isVisible(), "Trap risk readout visible in light mode");

await page.evaluate(async () => {
  const { bus } = await import("/src/ipc/bus.ts");
  bus.emit("submittal:open", { mode: "submittal" });
});
await page.getByTestId("submittal-builder-dialog").waitFor({ state: "visible", timeout: 10000 });
d.check(await page.getByTestId("submittal-draft-zip-import").isVisible(), "Submittal dialog visible in light mode");
await page.keyboard.press("Escape");
await page.waitForTimeout(200);

async function openPanelById(id) {
  await page.evaluate(async (panelId) => {
    const { bus } = await import("/src/ipc/bus.ts");
    bus.emit("panel:open", { id: panelId });
  }, id);
  await page.waitForTimeout(450);
}

/* ── 2. German (de) Long-Locale Layout ─────────────────────────────────────── */
await setThemeAndLocale("light", "de");
await openPanelById("bookmarks");
const bmkDe = await page.getByTestId("bmk-audit-btn").innerText();
const bmkExpDe = await page.getByTestId("bmk-export-btn").innerText();
d.check(bmkDe.includes("Prüfen") && bmkExpDe.includes("Exportieren"), `German Bookmarks labels: "${bmkDe}", "${bmkExpDe}"`);
d.check((await docOverflow()) === 0, "German (de) Bookmarks: zero horizontal overflow");

await openPanelById("print-production");
const ppDe = (await page.getByTestId("pp-output-preview").innerText()).toLowerCase();
const ppInkDe = (await page.getByTestId("pp-ink-coverage").innerText()).toLowerCase();
d.check(ppDe.includes("ausgabevorschau") && ppInkDe.includes("farbdeckung"), `German Print Production labels rendered`);
d.check((await docOverflow()) === 0, "German (de) Print Production: zero horizontal overflow");

await page.evaluate(async () => {
  const { bus } = await import("/src/ipc/bus.ts");
  bus.emit("submittal:open", { mode: "submittal" });
});
await page.getByTestId("submittal-builder-dialog").waitFor({ state: "visible", timeout: 10000 });
const zipBtnDe = await page.getByTestId("submittal-draft-zip-import").innerText();
d.check(zipBtnDe.includes("Draft-.zip importieren"), `German Draft zip button: "${zipBtnDe}"`);
d.check((await docOverflow()) === 0, "German (de) Submittal dialog: zero horizontal overflow");
await page.keyboard.press("Escape");
await page.waitForTimeout(200);

/* ── 3. Arabic (ar) RTL Layout ─────────────────────────────────────────────── */
await setThemeAndLocale("dark", "ar");
const dir = await page.evaluate(() => document.documentElement.dir);
d.check(dir === "rtl", `Arabic sets document.documentElement.dir === "rtl" (got "${dir}")`);
d.check((await docOverflow()) === 0, "Arabic (ar) RTL: zero horizontal overflow");

await openPanelById("bookmarks");
const bmkAr = await page.getByTestId("bmk-audit-btn").innerText();
const bmkExpAr = await page.getByTestId("bmk-export-btn").innerText();
d.check(bmkAr.includes("تدقيق") && bmkExpAr.includes("تصدير"), `Arabic Bookmarks labels: "${bmkAr}", "${bmkExpAr}"`);

await openPanelById("print-production");
const ppAr = await page.getByTestId("pp-output-preview").innerText();
d.check(ppAr.includes("معاينة الإخراج"), "Arabic Print Production label rendered");
d.check((await docOverflow()) === 0, "Arabic (ar) RTL Print Production: zero horizontal overflow");

await openPanelById("layers");
const layersAr = await page.getByTestId("layers-preset-apply").innerText();
d.check(layersAr.includes("تطبيق"), `Arabic Layers Apply button: "${layersAr}"`);
d.check((await docOverflow()) === 0, "Arabic (ar) RTL Layers: zero horizontal overflow");

await openPanelById("properties");
const propsAr = await page.locator('[data-testid="properties-panel"], .props-panel, .panel').first().innerText().catch(() => "");
d.check((await docOverflow()) === 0 && propsAr.length >= 0, "Arabic (ar) RTL Properties: zero horizontal overflow");

await openPanelById("measurements");
await page.locator('.pnl-subhead', { hasText: /مقياس الصفحة/ }).first().waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
const measAr = await page.evaluate(() => document.body.innerText);
d.check(measAr.includes("مقياس الصفحة"), "Arabic Measurements Page Scale label rendered");
const measLegendAr = (await page.getByTestId("meas-place-legend").innerText()).trim();
const measAmqtyAr = (await page.getByTestId("meas-export-amqty").innerText()).trim();
d.check(measLegendAr === "إدراج مفتاح ديناميكي", `Arabic Place Dynamic Legend: "${measLegendAr}"`);
d.check(measAmqtyAr === "تصدير .amqty", `Arabic Export .amqty: "${measAmqtyAr}"`);
await page.evaluate(() => window.__amed.app.getState().setNotice("Synced", "openRecord"));
const openRecAr = (await page.getByTestId("notice-action-open-record").innerText()).trim();
d.check(openRecAr === "فتح في Record", `Arabic Open in Record notice action: "${openRecAr}"`);
await page.evaluate(() => window.__amed.app.getState().setNotice("Loaded CD Set", "openAi"));
const openAiAr = (await page.getByTestId("notice-action-open-ai").innerText()).trim();
d.check(openAiAr === "مطابقة المواصفات بالذكاء الاصطناعي", `Arabic Cross-Check AI notice action: "${openAiAr}"`);
await page.evaluate(() => window.__amed.app.getState().setNotice("Loaded .amqty", "openMarkupsBom"));
const openBomAr = (await page.getByTestId("notice-action-open-markups").innerText()).trim();
d.check(openBomAr === "قائمة المواد", `Arabic BOM notice action: "${openBomAr}"`);
await page.evaluate(() => window.__amed.app.getState().setNotice(null));
d.check((await docOverflow()) === 0, "Arabic (ar) RTL Measurements: zero horizontal overflow");

await setThemeAndLocale("light", "de");
await openPanelById("layers");
const layersDe = await page.getByTestId("layers-preset-apply").innerText();
d.check(layersDe.includes("Anwenden"), `German Layers Apply button: "${layersDe}"`);
d.check((await docOverflow()) === 0, "German (de) Layers: zero horizontal overflow");

await openPanelById("measurements");
await page.locator('.pnl-subhead', { hasText: /seitenma(?:ß|ss)stab/i }).first().waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
const measDe = (await page.evaluate(() => document.body.innerText)).toLowerCase().replace(/ß/g, "ss");
d.check(measDe.includes("seitenmassstab"), "German Measurements Page Scale label rendered");
const measLegendDe = (await page.getByTestId("meas-place-legend").innerText()).trim();
const measAmqtyDe = (await page.getByTestId("meas-export-amqty").innerText()).trim();
d.check(measLegendDe === "Dynamische Legende platzieren", `German Place Dynamic Legend: "${measLegendDe}"`);
d.check(measAmqtyDe === ".amqty exportieren", `German Export .amqty: "${measAmqtyDe}"`);
await page.evaluate(() => window.__amed.app.getState().setNotice("Synced", "openRecord"));
const openRecDe = (await page.getByTestId("notice-action-open-record").innerText()).trim();
d.check(openRecDe === "In Record öffnen", `German Open in Record notice action: "${openRecDe}"`);
await page.evaluate(() => window.__amed.app.getState().setNotice("Loaded CD Set", "openAi"));
const openAiDe = (await page.getByTestId("notice-action-open-ai").innerText()).trim();
d.check(openAiDe === "Spezifikation in KI prüfen", `German Cross-Check AI notice action: "${openAiDe}"`);
await page.evaluate(() => window.__amed.app.getState().setNotice("Loaded .amqty", "openMarkupsBom"));
const openBomDe = (await page.getByTestId("notice-action-open-markups").innerText()).trim();
d.check(openBomDe === "Stückliste", `German BOM notice action: "${openBomDe}"`);
await page.evaluate(() => window.__amed.app.getState().setNotice(null));
d.check((await docOverflow()) === 0, "German (de) Measurements: zero horizontal overflow");

// Verify dev-handle fix (`window.__amed.aiPanel`) and Wave 1 themed <Select> popups in EN / DE / AR RTL.
const hasAiPanelHandle = await page.waitForFunction(() => Boolean(window.__amed?.aiPanel), { timeout: 5000 }).then(() => true).catch(() => false);
d.check(hasAiPanelHandle, "window.__amed.aiPanel dev handle attached");

async function checkPunchSelect(label, expectedFirst) {
  await openPanelById("flags");
  const punchTab = page.getByTestId("flags-mode-punch");
  await punchTab.waitFor({ state: "visible", timeout: 4000 });
  await punchTab.click();
  await page.waitForTimeout(200);
  const trigger = page.locator('button.uisel[aria-label="Filter punch status"]').first();
  await trigger.waitFor({ state: "visible", timeout: 4000 });
  const trigText = (await trigger.innerText()).trim();
  d.check(trigText.includes(expectedFirst), `${label}: Punch status Select shows "${trigText}" (expected "${expectedFirst}")`);
  await trigger.click();
  await page.locator('[role="listbox"]').first().waitFor({ state: "visible", timeout: 4000 });
  d.check((await docOverflow()) === 0, `${label}: Punch status Select popup zero horizontal overflow`);
  await page.keyboard.press("Escape");
}

async function checkLayersPresetSelect(label) {
  await openPanelById("layers");
  const trigger = page.locator('[data-testid="layers-preset-select"] button.uisel').first();
  await trigger.waitFor({ state: "visible", timeout: 4000 });
  await trigger.click();
  await page.locator('[role="listbox"]').first().waitFor({ state: "visible", timeout: 4000 });
  d.check((await docOverflow()) === 0, `${label}: Layers preset Select popup zero horizontal overflow`);
  await page.keyboard.press("Escape");
}

async function checkAiModeSelect(label, expectedFirst) {
  await openPanelById("ai");
  const specToggle = page.getByTestId("ai-spec-toggle");
  await specToggle.waitFor({ state: "visible", timeout: 4000 });
  const modeWrap = page.getByTestId("ai-spec-mode");
  if (!(await modeWrap.isVisible().catch(() => false))) {
    await specToggle.click();
    await modeWrap.waitFor({ state: "visible", timeout: 4000 });
  }
  const trigger = modeWrap.locator("button.uisel").first();
  const trigText = (await trigger.innerText()).trim();
  d.check(trigText.includes(expectedFirst), `${label}: AI Spec QA mode Select shows "${trigText}" (expected "${expectedFirst}")`);
  await trigger.click();
  await page.locator('[role="listbox"]').first().waitFor({ state: "visible", timeout: 4000 });
  d.check((await docOverflow()) === 0, `${label}: AI Spec QA mode Select popup zero horizontal overflow`);
  await page.keyboard.press("Escape");
}

await checkPunchSelect("German (de) Light", "Alle Status (");
await checkLayersPresetSelect("German (de) Light");
await checkAiModeSelect("German (de) Light", "LV vs. Zeichnung");
await setThemeAndLocale("dark", "ar");
await checkPunchSelect("Arabic (ar) Dark RTL", "جميع الحالات (");
await checkLayersPresetSelect("Arabic (ar) Dark RTL");
await checkAiModeSelect("Arabic (ar) Dark RTL", "المواصفات مقابل المخطط");
await setThemeAndLocale("light", "en");
await checkPunchSelect("English (en) Light", "All statuses (");
await checkAiModeSelect("English (en) Light", "Spec vs. Drawing");

d.report("Post-0.9.44 Sweep — Light/DE/AR RTL, Wave 3 Themed Select Popups & WAVE_0949 Labels");
