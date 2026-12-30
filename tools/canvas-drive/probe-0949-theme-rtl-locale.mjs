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

async function setThemeAndLocale(preset, language) {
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
  const expectedFile = language === "de" ? "Datei" : language === "ar" ? "ملف" : "File";
  await page.getByRole("button", { name: expectedFile, exact: true }).waitFor({
    state: "visible",
    timeout: 10000,
  });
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
await page.getByTestId("bmk-audit-card").waitFor({ state: "visible", timeout: 5000 });
d.check(await page.getByTestId("bmk-audit-card").isVisible(), "Bookmarks audit card visible in light mode");
d.check(await d.openPanel("Print Production"), "Print Production panel opens (light/en)");
await page.getByTestId("pp-analyze-ink").waitFor({ state: "visible", timeout: 5000 });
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
await page.getByTestId("submittal-builder-dialog").waitFor({ state: "detached", timeout: 5000 }).catch(() => {});

async function openPanelById(id) {
  const readySelector = {
    bookmarks: '[data-testid="bmk-audit-btn"]',
    "print-production": '[data-testid="pp-output-preview"]',
    layers: '[data-testid="layers-preset-apply"]',
    properties: '.props-panel, .panel, [data-testid="properties-panel"]',
    measurements: '[data-testid="meas-place-legend"]',
    flags: '[data-testid="flags-mode-punch"]',
    ai: '[data-testid="ai-tabs"]',
    forms: '.pnl-body',
  }[id];
  await page.evaluate(async (panelId) => {
    const { bus } = await import("/src/ipc/bus.ts");
    bus.emit("panel:open", { id: panelId });
  }, id);
  if (readySelector) {
    await page.locator(readySelector).first().waitFor({ state: "visible", timeout: 10000 }).catch(() => {});
  }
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
await page.getByTestId("submittal-builder-dialog").waitFor({ state: "detached", timeout: 5000 }).catch(() => {});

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
  const trigger = page.locator('button.uisel[aria-label="Filter punch status"]').first();
  await trigger.waitFor({ state: "visible", timeout: 5000 });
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
  await page.getByTestId("ai-tab-qa").click();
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

async function checkFormsEditLabel(label, expected) {
  await openPanelById("forms");
  const found = await page
    .waitForFunction((exp) => document.body.innerText.includes(exp), expected, { timeout: 5000 })
    .then(() => true)
    .catch(() => false);
  d.check(found, `${label}: Forms Edit Fields shows "${expected}"`);
  d.check((await docOverflow()) === 0, `${label}: Forms panel zero horizontal overflow`);
}

async function checkColorFieldPopup(label, expectedNone, expectedCustom) {
  await openPanelById("layers");
  const sw = page.locator(".lyr-wrap button.colorfield").first();
  if ((await sw.count()) === 0) {
    await page.evaluate(async () => {
      const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
      const { useSceneStore } = await import("/src/state/sceneStore.ts");
      const id = useDocumentsStore.getState().activeDocId;
      if (id) useSceneStore.getState().addLayer(id, "ColorProbe");
    });
    await sw.waitFor({ state: "visible", timeout: 5000 });
  }
  await sw.waitFor({ state: "visible", timeout: 4000 });
  await sw.click();
  const pop = page.locator(".colorfield-pop").last();
  await pop.waitFor({ state: "visible", timeout: 4000 });
  const popText = (await pop.innerText()).trim();
  d.check(popText.includes(expectedCustom), `${label}: Layers ColorField popup shows "${expectedCustom}" (got "${popText.replace(/\n/g, " | ")}")`);
  d.check((await docOverflow()) === 0, `${label}: ColorField popup zero horizontal overflow`);
  await page.mouse.click(2, 2);
  await pop.waitFor({ state: "detached", timeout: 4000 }).catch(() => {});

  // Also verify an allowNone ColorField ("None" / "Keine" / "بلا") inside PropertiesPanel for rectangle tool.
  await page.evaluate(async () => {
    const { useSceneStore } = await import("/src/state/sceneStore.ts");
    useSceneStore.getState().setActiveTool("rectangle");
  });
  await openPanelById("properties");
  const fillSw = page.locator('button.colorfield[aria-label="Fill color"]').first();
  if (await fillSw.isVisible().catch(() => false)) {
    await fillSw.click();
    const fillPop = page.locator(".colorfield-pop").last();
    await fillPop.waitFor({ state: "visible", timeout: 4000 });
    const noneText = (await fillPop.locator(".colorfield-none").innerText()).trim();
    const fillPopText = (await fillPop.innerText()).trim();
    d.check(noneText.includes(expectedNone), `${label}: Fill ColorField None row shows "${noneText}" (expected "${expectedNone}")`);
    d.check(fillPopText.includes(expectedCustom), `${label}: Fill ColorField popup shows "${expectedCustom}"`);
    await page.mouse.click(2, 2);
    await fillPop.waitFor({ state: "detached", timeout: 4000 }).catch(() => {});
  }
}

async function checkModalColorFieldHitTest(label, expectedNone, expectedCustom) {
  await page.getByRole("button", { name: "File", exact: true }).click();
  await page.locator(".menu-dropdown").waitFor({ state: "visible", timeout: 5000 });
  await page.locator(".menu-dropdown").getByRole("menuitem", { name: /^Settings/i }).first().click();
  const dlg = page.locator('.modal-backdrop [role="dialog"]').first();
  await dlg.waitFor({ state: "visible", timeout: 5000 });
  const toolsGroup = dlg.getByRole("button", { name: "Defaults", exact: true }).first();
  await toolsGroup.click();
  const sw = dlg.locator("button.colorfield").first();
  await sw.waitFor({ state: "visible", timeout: 5000 });
  await sw.click();
  const pop = page.locator(".colorfield-pop").last();
  await pop.waitFor({ state: "visible", timeout: 4000 });
  const hit = await page.evaluate(() => {
    const p = Array.from(document.querySelectorAll(".colorfield-pop")).pop();
    if (!p) return { ok: false, z: 0, reason: "no popup" };
    const z = Number(getComputedStyle(p).zIndex);
    const swatch = p.querySelector(".colorfield-sw");
    if (!swatch) return { ok: false, z, reason: "no swatch" };
    const r = swatch.getBoundingClientRect();
    const topEl = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return {
      ok: topEl === swatch || swatch.contains(topEl),
      z,
      topTag: topEl?.tagName ?? "null",
      topClass: topEl?.className ?? "",
      text: p.innerText,
    };
  });
  d.check(hit.z >= 10000, `${label}: modal .colorfield-pop z-index is ${hit.z} (>= 10000)`);
  d.check(hit.ok, `${label}: modal .colorfield-pop swatch receives pointer hit (top=<${hit.topTag} class="${hit.topClass}">)`);
  if (expectedNone) {
    d.check(hit.text.includes(expectedNone), `${label}: modal ColorField shows "${expectedNone}"`);
  }
  if (expectedCustom) {
    d.check(hit.text.includes(expectedCustom), `${label}: modal ColorField shows "${expectedCustom}"`);
  }
  await pop.locator(".colorfield-sw").first().click();
  await pop.waitFor({ state: "detached", timeout: 4000 }).catch(() => {});
  await page.keyboard.press("Escape");
  await dlg.waitFor({ state: "detached", timeout: 4000 }).catch(() => {});
}

await checkPunchSelect("German (de) Light", "Alle Status (");
await checkLayersPresetSelect("German (de) Light");
await checkColorFieldPopup("German (de) Light", "Keine", "Benutzerdefiniert…");
await checkFormsEditLabel("German (de) Light", "Felder bearbeiten");
await checkAiModeSelect("German (de) Light", "LV vs. Zeichnung");
await setThemeAndLocale("dark", "ar");
await checkPunchSelect("Arabic (ar) Dark RTL", "جميع الحالات (");
await checkLayersPresetSelect("Arabic (ar) Dark RTL");
await checkColorFieldPopup("Arabic (ar) Dark RTL", "بلا", "مخصّص…");
await checkFormsEditLabel("Arabic (ar) Dark RTL", "تحرير الحقول");
await checkAiModeSelect("Arabic (ar) Dark RTL", "المواصفات مقابل المخطط");
await setThemeAndLocale("light", "en");
await checkPunchSelect("English (en) Light", "All statuses (");
await checkColorFieldPopup("English (en) Light", "None", "Custom…");
await checkModalColorFieldHitTest("English (en) Light", "", "Custom…");
await checkFormsEditLabel("English (en) Light", "Edit Fields");
await checkAiModeSelect("English (en) Light", "Spec vs. Drawing");

d.report("Post-0.9.45 Sweep — Light/DE/AR RTL, ColorField Popups, WAVE_0950 & Forms");
