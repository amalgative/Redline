/**
 * PROBE — Track 1–5 post-0.9.12 wave 2:
 *   1. Track 1: Settings > Tools > Assemblies custom assembly editor (asm-new-btn, asm-editor, asm-save-btn) -> Measurements measure-assembly-select
 *   2. Track 2: Flags Punch List pin creation + Floating Viewport Punch Quick-Card (viewport-punch-card, punch-card-status, punch-card-priority)
 *   3. Track 3: 3D Model panel .ambd load -> Section Box toggle (m3d-section-box-toggle), Measure button (m3d-measure-btn), Save Viewpoint button (m3d-save-viewpoint-btn)
 *   4. Track 4: Compare & Overlay panel Cloud All Differences (compare-auto-cloud-btn) + Compare Documents dialog (compare-auto-align, compare-match-labels)
 *   5. Track 5: Live 20-locale i18n switch (`es`) -> Title-Block Wizard ("Asistente de nomenclatura por cajetín") + Flags Punch List ("Lista de pendientes"), then restore `en`
 *
 *   PW_MODULES=$HOME/.cache/pw/node_modules node tools/canvas-drive/probe-0917-features.mjs
 */
import { PDFDocument, StandardFonts } from "pdf-lib";
import { open } from "./drive.mjs";

const d = await open();
const { page } = d;
await page.waitForTimeout(800);

/* ── 1. Track 1: Custom Takeoff Assembly Editor -> Measurements dropdown ── */
await page.getByRole("button", { name: "File", exact: true }).click();
await page.locator(".menu-dropdown").waitFor({ state: "visible", timeout: 5000 });
await page.locator(".menu-dropdown").getByRole("menuitem", { name: /^Settings/i }).first().click();
await page.waitForTimeout(300);

const settingsDlg = page.getByRole("dialog", { name: "Settings" }).first();
await settingsDlg.waitFor({ state: "visible", timeout: 5000 });
await settingsDlg.getByRole("button", { name: "Tools", exact: true }).click();
await page.waitForTimeout(200);
await settingsDlg.getByRole("tab", { name: "Assemblies", exact: true }).click();

const newAsmBtn = page.locator('[data-testid="asm-new-btn"]').first();
await newAsmBtn.waitFor({ state: "visible", timeout: 8000 });
await newAsmBtn.click();
const asmEditor = page.locator('[data-testid="asm-editor"]').first();
await asmEditor.waitFor({ state: "visible", timeout: 5000 });
await asmEditor.locator('[data-testid="asm-edit-name"]').fill("Probe Custom Partition");
await asmEditor.locator('[data-testid="asm-save-btn"]').click();
await page.waitForTimeout(200);
await settingsDlg.locator("footer .btn").first().click();
await page.waitForTimeout(250);

d.check(await d.arm("Length"), "Length tool armed for assembly test");
await d.dragCanonical(120, 620, 320, 620);
await page.waitForTimeout(600);
d.check(await d.openPanel("Measurements"), "Measurements panel opens");
const asmSelect = page.locator('[data-testid="measure-assembly-select"]').first();
await asmSelect.waitFor({ state: "visible", timeout: 8000 });
const asmOptionTexts = await asmSelect.locator("option").allTextContents();
d.check(
  asmOptionTexts.some((t) => /Probe Custom Partition/.test(t)),
  "Custom assembly created in Settings appears in Measurements dropdown",
);
await asmSelect.selectOption({ label: "Probe Custom Partition" });
await page.locator('[data-testid="measure-assembly-bom"]').first().waitFor({ state: "visible", timeout: 5000 });
d.check((await page.locator('[data-testid="measure-assembly-bom"]').count()) === 1, "Measurements BOM renders for selected custom assembly");

/* ── 2. Track 2: Punch Pin + Floating Punch Quick-Card popover ──────────── */
d.check(await d.openPanel("Flags"), "Flags panel opens");
await page.locator('[data-testid="flags-mode-punch"]').first().click();
const punchNewBtn = page.locator('[data-testid="punch-new-btn"]').first();
await punchNewBtn.waitFor({ state: "visible", timeout: 5000 });
await punchNewBtn.click();
await page.waitForTimeout(300);

const firstPunchCard = page.locator('[data-testid^="punch-item-"]').first();
await firstPunchCard.waitFor({ state: "visible", timeout: 5000 });
await firstPunchCard.locator("button").first().click();
await page.waitForTimeout(300);

const quickCard = page.locator('[data-testid="viewport-punch-card"]').first();
await quickCard.waitFor({ state: "visible", timeout: 5000 });
d.check((await quickCard.count()) === 1, "Floating Punch Quick-Card renders in viewport when punch pin selected");
const statusSel = quickCard.locator('[data-testid="punch-card-status"]').first();
const prioritySel = quickCard.locator('[data-testid="punch-card-priority"]').first();
d.check((await statusSel.count()) === 1 && (await prioritySel.count()) === 1, "Punch Quick-Card exposes inline status and priority controls");
await prioritySel.selectOption("high");
await page.waitForTimeout(150);
d.check((await prioritySel.inputValue()) === "high", "Punch Quick-Card updates priority cleanly");

/* ── 3. Track 3: 3D Section Box, 3D Measure & Save Viewpoint ───────────── */
d.check(await d.openPanel("3D Model"), "3D Model panel opens");
const m3dPanel = page.locator('[data-testid="model3d-panel"]').first();
await m3dPanel.waitFor({ state: "visible", timeout: 8000 });
const sampleAmbd = {
  version: 2,
  name: "Probe Wing",
  project: { name: "Probe Wing" },
  levels: [{ id: "lvl-1", name: "Level 1", elevation: 0 }],
  types: [],
  elements: [
    {
      id: "beam-probe-1",
      name: "W12x26 Beam",
      category: "beam",
      level: "lvl-1",
      phase: "Structure",
      location: { kind: "line", start: { x: 0, y: 1500 }, end: { x: 5000, y: 1500 } },
      parameters: { thickness: 300, height: 450, baseOffset: 2400 },
    },
  ],
};
await m3dPanel.locator('[data-testid="model3d-file"]').setInputFiles({
  name: "probe-wing.ambd",
  mimeType: "application/json",
  buffer: Buffer.from(JSON.stringify(sampleAmbd), "utf8"),
});
await page.waitForTimeout(800);

const secBoxToggle = m3dPanel.locator('[data-testid="m3d-section-box-toggle"]').first();
const measureBtn = m3dPanel.locator('[data-testid="m3d-measure-btn"]').first();
const saveVpBtn = m3dPanel.locator('[data-testid="m3d-save-viewpoint-btn"]').first();
await secBoxToggle.waitFor({ state: "visible", timeout: 8000 });
d.check((await secBoxToggle.count()) === 1, "3D Model exposes Section Box toggle");
d.check((await measureBtn.count()) === 1, "3D Model exposes 3D Measure tool button");
d.check((await saveVpBtn.count()) === 1, "3D Model exposes Save Viewpoint button");
await secBoxToggle.click();
await page.waitForTimeout(200);
d.check(/\bactive\b/.test((await secBoxToggle.getAttribute("class")) ?? ""), "Section Box toggle activates 6-plane clipping state");

/* ── 4. Track 4: Compare Panel Cloud All + Smart Sheet Match Toggles ───── */
const doc2 = await PDFDocument.create();
const font2 = await doc2.embedFont(StandardFonts.HelveticaBold);
const p2 = doc2.addPage([612, 792]);
p2.drawText("REVISED SECOND COPY — A-101", { x: 60, y: 700, size: 14, font: font2 });
const doc2Bytes = Array.from(await doc2.save());
await page.evaluate(async (arr) => {
  const { bus } = await import("/src/ipc/bus.ts");
  const u8 = new Uint8Array(arr);
  bus.emit("document:openBytes", {
    name: "probe-rev-b.pdf",
    bytes: u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength),
  });
}, doc2Bytes);
await page.waitForTimeout(700);

d.check(await d.openPanel("Compare & Overlay"), "Compare & Overlay panel opens");
const autoCloudBtn = page.locator('[data-testid="compare-auto-cloud-btn"]').first();
await autoCloudBtn.waitFor({ state: "visible", timeout: 8000 });
d.check((await autoCloudBtn.isEnabled()) === true, "Compare panel enables Cloud All Differences with 2 docs open");

await page.getByRole("button", { name: "Compare Documents…", exact: true }).first().click();
const autoAlignToggle = page.locator('[data-testid="compare-auto-align"] [role="switch"]').first();
const matchLabelsToggle = page.locator('[data-testid="compare-match-labels"] [role="switch"]').first();
await matchLabelsToggle.waitFor({ state: "visible", timeout: 8000 });
d.check((await autoAlignToggle.count()) === 1, "Compare Documents dialog exposes compare-auto-align switch");
d.check((await matchLabelsToggle.count()) === 1, "Compare Documents dialog exposes compare-match-labels switch");
await matchLabelsToggle.click();
d.check((await matchLabelsToggle.getAttribute("aria-checked")) === "true", "Match sheets by page label switch activates cleanly");
await page.keyboard.press("Escape");
await page.waitForTimeout(250);

/* ── 5. Track 5: Live 20-locale i18n wave coverage (`es` -> `en`) ──────── */
d.check(await d.openPanel("Flags"), "Flags panel opens for localized Punch List check");
await page.getByRole("button", { name: "Document", exact: true }).click();
await page.locator(".menu-dropdown").waitFor({ state: "visible", timeout: 5000 });
await page.locator(".menu-dropdown").getByRole("menuitem", { name: /Title-Block Sheet Naming Wizard/i }).first().click();
const tbwDlg = page.locator('[data-testid="titleblock-wizard-dialog"]').first();
await tbwDlg.waitFor({ state: "visible", timeout: 8000 });

await page.evaluate(async () => {
  const { useSettingsStore } = await import("/src/state/settingsStore.ts");
  useSettingsStore.getState().update((s) => ({ ...s, behavior: { ...s.behavior, language: "es" } }));
});
await page.waitForTimeout(300);

const tbwEsText = await tbwDlg.innerText();
d.check(
  /Asistente de nomenclatura por cajet[ií]n/i.test(tbwEsText),
  "Title-Block Wizard translates live to Spanish (es)",
);
await page.keyboard.press("Escape");
await page.waitForTimeout(250);

const flagsEsText = await page.locator('[data-testid="flags-mode-punch"]').first().innerText();
d.check(
  /Lista de pendientes/i.test(flagsEsText),
  `Flags Punch List tab translates live to Spanish (${flagsEsText})`,
);

await page.evaluate(async () => {
  const { useSettingsStore } = await import("/src/state/settingsStore.ts");
  useSettingsStore.getState().update((s) => ({ ...s, behavior: { ...s.behavior, language: "en" } }));
});
await page.waitForTimeout(200);

process.exit(await d.report("Wave 2 Tracks 1-5 features"));
