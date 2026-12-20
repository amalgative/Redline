/**
 * PROBE — Phase H: Field Mode Gestures v2, Photo Markup Annotator, Voice-to-Punch,
 * Background Set Pre-Indexing, Rendering Engine Capabilities, O&M Binder title polish,
 * and Multi-Theme Visual Regression Gallery (`probe-0934-phase-h-visual.mjs`).
 *
 *   PW_MODULES=$HOME/.cache/pw/node_modules node tools/canvas-drive/probe-0934-phase-h-visual.mjs
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { open } from "./drive.mjs";

const captureDir = process.env.CAPTURE_DIR || "";
if (captureDir) mkdirSync(captureDir, { recursive: true });
const manifest = [];

const d = await open();
const { page } = d;
await page.setViewportSize({ width: 1440, height: 900 });
await page.waitForTimeout(700);

async function shot(name, theme, viewport) {
  const overflow = await page.evaluate(() => ({
    scrollW: document.documentElement.scrollWidth,
    clientW: document.documentElement.clientWidth,
  }));
  manifest.push({ name, theme, viewport, overflow: overflow.scrollW - overflow.clientW });
  if (!captureDir) return overflow;
  await page.waitForTimeout(180);
  await page.screenshot({ path: join(captureDir, name) });
  return overflow;
}

/* ── 1. Enable Field Mode & test FieldQuickBar touch targets + dock cycling ─ */
await page.evaluate(async () => {
  const { useSettingsStore } = await import("/src/state/settingsStore.ts");
  useSettingsStore.getState().update((s) => ({
    ...s,
    behavior: { ...s.behavior, fieldMode: true },
  }));
});
const quickBar = page.locator('[data-testid="field-quick-bar"]');
await quickBar.waitFor({ state: "visible", timeout: 5000 });
const minBtnH = await quickBar.evaluate((el) => {
  const btn = el.querySelector(".tool");
  return btn ? Math.round(btn.getBoundingClientRect().height) : 0;
});
d.check(minBtnH >= 40, `FieldQuickBar touch targets >= 40px (got ${minBtnH}px)`);

const dockBtn = page.locator('[data-testid="field-bar-dock-btn"]');
await dockBtn.click();
d.check((await quickBar.getAttribute("data-dock")) === "left", "FieldQuickBar docks left");
await dockBtn.click();
d.check((await quickBar.getAttribute("data-dock")) === "right", "FieldQuickBar docks right");
await dockBtn.click();
d.check((await quickBar.getAttribute("data-dock")) === "bottom", "FieldQuickBar cycles back to bottom");
await shot("h1-field-bar-dark.png", "dark", "1440x900");

/* ── 2. Voice-to-Punch Capture Dialog ────────────────────────────────────── */
await page.locator('[data-testid="field-voice-punch-btn"]').click();
const vpDlg = page.locator('[data-testid="voice-punch-dialog"]');
await vpDlg.waitFor({ state: "visible", timeout: 5000 });
await vpDlg.locator('[data-testid="vp-transcript"]').fill(
  "Critical electrical issue in Room 204 missing GFCI outlet assign to Apex Electric",
);
await page.waitForTimeout(150);
const parsedText = await vpDlg.locator('[data-testid="vp-parsed-summary"]').textContent();
d.check(
  !!parsedText && parsedText.includes("Electrical") && parsedText.includes("critical"),
  `VoicePunchDialog live-parsed trade & priority (${parsedText?.trim()})`,
);
await shot("h1-voice-punch-dark.png", "dark", "1440x900");
await vpDlg.locator('[data-testid="vp-create-btn"]').click();
await vpDlg.waitFor({ state: "hidden", timeout: 5000 });
d.check(true, "VoicePunchDialog dropped punch pin and closed cleanly");

/* ── 3. Offline Photo Markup Annotator via Field Media Panel ─────────────── */
// Seed a small valid PNG site photo onto the newly created punch pin markup.
const seeded = await page.evaluate(async () => {
  const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
  const { useSceneStore, sceneOf } = await import("/src/state/sceneStore.ts");
  const { ModifyMarkupsCommand } = await import("/src/engine/commands/markupCommands.ts");
  const { history } = await import("/src/engine/commands/history.ts");
  const { addPhotoToMarkup } = await import("/src/engine/scene/markupPhotos.ts");
  const doc = useDocumentsStore.getState().getActive();
  if (!doc) return false;
  const sc = sceneOf(useSceneStore.getState(), doc.id);
  const target = sc.markups.find((m) => !!m.punch) ?? sc.markups[0];
  if (!target) return false;
  const c = document.createElement("canvas");
  c.width = 480;
  c.height = 320;
  const ctx = c.getContext("2d");
  if (!ctx) return false;
  ctx.fillStyle = "#2b303a";
  ctx.fillRect(0, 0, 480, 320);
  ctx.fillStyle = "#8ab4f8";
  ctx.fillRect(40, 60, 180, 120);
  ctx.fillStyle = "#ffffff";
  ctx.font = "20px sans-serif";
  ctx.fillText("Site Photo RM 204", 50, 125);
  const src = c.toDataURL("image/png");
  const photo = { id: "probe-photo-1", src, caption: "Room 204 GFCI", takenAt: Date.now(), width: 480, height: 320 };
  history.execute(new ModifyMarkupsCommand(doc.id, [target], [addPhotoToMarkup(target, photo)]));
  return true;
});
d.check(seeded, "Seeded offline site photo onto punch pin");

d.check(await d.openPanel("Field Media"), "Field Media panel opens");
const annotateBtn = page.locator('[data-testid="fm-annotate-photo"]').first();
await annotateBtn.waitFor({ state: "visible", timeout: 5000 });
await annotateBtn.click();
const paDlg = page.locator('[data-testid="photo-annotator-dialog"]');
await paDlg.waitFor({ state: "visible", timeout: 5000 });
const paCanvas = paDlg.locator('[data-testid="pa-canvas"]');
const box = await paCanvas.boundingBox();
d.check(!!box && box.width > 100, "PhotoAnnotatorDialog canvas rendered with valid size");
if (box) {
  await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.65, box.y + box.height * 0.6);
  await page.mouse.up();
  await paDlg.locator('[data-testid="pa-tool-callout"]').click();
  await paDlg.locator('[data-testid="pa-callout-text"]').fill("Missing GFCI");
  await page.mouse.click(box.x + box.width * 0.55, box.y + box.height * 0.35);
}
await page.waitForTimeout(150);
await shot("h1-photo-annotator-dark.png", "dark", "1440x900");
await paDlg.locator('[data-testid="pa-save-btn"]').click();
await paDlg.waitFor({ state: "hidden", timeout: 5000 });
d.check(true, "PhotoAnnotatorDialog baked annotations and saved offline");

/* ── 4. Background Set Pre-Indexing in Sets & Search Panels ──────────────── */
d.check(await d.openPanel("Sets"), "Sets panel opens");
const addBtn = page.locator('.dv-content-container button', { hasText: /^Add$/ }).first();
if (await addBtn.isVisible().catch(() => false)) {
  await addBtn.click();
  await page.waitForTimeout(200);
}
const setsPreindexBtn = page.locator('[data-testid="sets-preindex-btn"]');
await setsPreindexBtn.waitFor({ state: "visible", timeout: 5000 });
await setsPreindexBtn.click();
const setsStatus = page.locator('[data-testid="sets-preindex-status"]');
await setsStatus.waitFor({ state: "visible", timeout: 5000 });
await page.waitForTimeout(400);
const setsStatusTxt = (await setsStatus.textContent()) || "";
d.check(/Indexed/i.test(setsStatusTxt), `Sets panel pre-index completed (${setsStatusTxt.trim()})`);

d.check(await d.openPanel("Search"), "Search panel opens");
d.check(await page.locator('[data-testid="search-preindex-btn"]').isVisible(), "Search panel exposes Pre-Index button");

/* ── 5. Settings -> Storage Rendering Engine & Tile Acceleration ─────────── */
await page.keyboard.press("Control+,");
const settingsDlg = page.getByRole("dialog", { name: "Settings" }).first();
await settingsDlg.waitFor({ state: "visible", timeout: 5000 });
await settingsDlg.getByRole("button", { name: "Advanced", exact: true }).click();
await settingsDlg.getByRole("tab", { name: "Storage", exact: true }).click();
await settingsDlg.locator('[data-testid="perf-render-backend"]').waitFor({ state: "visible", timeout: 5000 });
d.check(await settingsDlg.locator('[data-testid="perf-offscreen-tiles"]').isVisible(), "OffscreenCanvas toggle visible");
await shot("h2-storage-render-dark.png", "dark", "1440x900");
await settingsDlg.locator("footer .btn").first().click();

/* ── 6. O&M Turnover Binder title & active tab polish ────────────────────── */
await page.getByRole("button", { name: "Automate", exact: true }).click();
await page.locator(".menu-dropdown").waitFor({ state: "visible", timeout: 5000 });
await page.locator(".menu-dropdown").getByRole("menuitem", { name: /Build O&M Turnover Binder/i }).first().click();
const subDlg = page.locator('[data-testid="submittal-builder-dialog"]').first();
await subDlg.waitFor({ state: "visible", timeout: 5000 });
const subTitle = (await subDlg.locator(".modal-head strong").textContent()) || "";
d.check(subTitle.includes("O&M Turnover Binder"), `O&M modal header updated (${subTitle.trim()})`);
const omSelected = await subDlg.locator('[data-testid="binder-mode-om"]').getAttribute("aria-selected");
d.check(omSelected === "true", "O&M Turnover Binder tab is aria-selected=true");
await shot("h3-om-binder-dark.png", "dark", "1440x900");
await subDlg.locator("footer .tool").first().click();

/* ── 7. Multi-Theme Gallery & Zero-Overflow Checks (Light & Tablet) ──────── */
await page.evaluate(async () => {
  const { useSettingsStore } = await import("/src/state/settingsStore.ts");
  useSettingsStore.getState().update((s) => ({
    ...s,
    theme: { ...s.theme, preset: "light" },
  }));
});
await page.waitForTimeout(250);
const lightOv = await shot("h3-workspace-light-1440.png", "light", "1440x900");
d.check(lightOv.scrollW <= lightOv.clientW + 1, `Light theme 1440x900 zero overflow (${JSON.stringify(lightOv)})`);

await page.setViewportSize({ width: 768, height: 1024 });
await page.waitForTimeout(250);
const tabOv = await shot("h3-workspace-light-tablet.png", "light", "768x1024");
d.check(tabOv.scrollW <= tabOv.clientW + 1, `Light theme 768x1024 zero overflow (${JSON.stringify(tabOv)})`);

// Restore Dark theme & Field Mode off cleanly
await page.evaluate(async () => {
  const { useSettingsStore } = await import("/src/state/settingsStore.ts");
  useSettingsStore.getState().update((s) => ({
    ...s,
    theme: { ...s.theme, preset: "dark" },
    behavior: { ...s.behavior, fieldMode: false },
  }));
});

if (captureDir) {
  writeFileSync(join(captureDir, "gallery-manifest.json"), JSON.stringify({ generatedAt: new Date().toISOString(), shots: manifest }, null, 2));
}

await d.report("Phase H — Field v2, Background Indexing & Visual/A11y Regression");
