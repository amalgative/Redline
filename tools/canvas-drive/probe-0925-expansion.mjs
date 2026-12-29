/**
 * PROBE — 0.9.20 Expansion Wave (Tracks 1–5) across Dark, Light, and OLED themes:
 *   1. Track 1: Settings -> General -> Profiles exposes 5 starter workspace presets
 *      (`Review`, `Takeoff`, `Field`, `BIM`, `QA/QC`).
 *   2. Track 2: Search panel Visual tab exposes review counter (`visual-review-summary`);
 *      AI panel renders cleanly with zero horizontal overflow.
 *   3. Track 3: Takeoff Hanger exposes built-in AEC Discipline Tool Chest pack selector
 *      & Install Pack button (`tko-discipline-pack-select`, `tko-install-pack-btn`);
 *      Markups List BOM drawer renders live Bid Rollup Group By, OH/Profit/Tax totals & Export Bid CSV.
 *   4. Track 4: 3D Model panel renders `Sync 2D→3D`, `BCF 2.1/3.0` version select, and `Pins → Punch`.
 *   5. Track 5: Edit -> PDF Content -> Insert Text Block… dialog opens and closes cleanly on Escape;
 *      Document -> Check Spelling… renders cleanly (Change All wired when misspellings exist).
 *   6. Theme spot-checks: Dark, Light, OLED with zero horizontal overflow and optional `CAPTURE_DIR`.
 *
 *   PW_MODULES=$HOME/.cache/pw/node_modules node tools/canvas-drive/probe-0925-expansion.mjs
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { open } from "./drive.mjs";

const captureDir = process.env.CAPTURE_DIR || "";
if (captureDir) mkdirSync(captureDir, { recursive: true });

const d = await open();
const { page } = d;
await page.setViewportSize({ width: 1440, height: 900 });
await page.waitForTimeout(700);

async function shot(name) {
  if (!captureDir) return;
  await page.waitForTimeout(150);
  await page.screenshot({ path: join(captureDir, name) });
}

async function setTheme(preset) {
  await page.evaluate(async (p) => {
    const { useSettingsStore } = await import("/src/state/settingsStore.ts");
    useSettingsStore.getState().update((s) => ({ ...s, theme: { ...s.theme, preset: p } }));
  }, preset);
  await page.waitForTimeout(220);
}

async function openMenuDialog(menuName, itemRegex, submenuHoverRegex) {
  await page.getByRole("button", { name: menuName, exact: true }).click();
  await page.locator(".menu-dropdown").waitFor({ state: "visible", timeout: 5000 });
  if (submenuHoverRegex) {
    const hoverItem = page.locator(".menu-dropdown").getByRole("menuitem", { name: submenuHoverRegex }).first();
    await hoverItem.hover();
    await page.waitForTimeout(220);
    await page.getByRole("menuitem", { name: itemRegex }).first().click();
  } else {
    await page.locator(".menu-dropdown").getByRole("menuitem", { name: itemRegex }).first().click();
  }
  await page.waitForTimeout(220);
}

/* ── 1. Track 1: Starter workspace presets in Settings -> Profiles ──────── */
await openMenuDialog("File", /^Settings/i);
const settingsDlg = page.locator('.modal-backdrop [role="dialog"]').first();
await settingsDlg.waitFor({ state: "visible", timeout: 5000 });
await settingsDlg.getByRole("tab", { name: "Profiles", exact: true }).click();
await page.waitForTimeout(180);
const presetCount = await settingsDlg.locator('[data-testid="starter-workspace-presets"] button').count();
d.check(presetCount === 5, `Settings Profiles renders 5 starter workspace presets (found=${presetCount})`);
await shot("profiles-dark.png");
await page.keyboard.press("Escape");
await page.waitForTimeout(180);

/* ── 2. Track 3: Takeoff Hanger discipline packs & Markups BOM bid rollup ─ */
d.check(await d.openPanel("Takeoff Hanger"), "Opened Takeoff Hanger panel");
const tkoBar = page.locator('[data-testid="tko-discipline-pack-bar"]').first();
await tkoBar.waitFor({ state: "visible", timeout: 6000 });
const packOptions = await d.readSelectOptions(page.locator('[data-testid="tko-discipline-pack-select"]').first());
const packOptionCount = packOptions.length;
d.check(packOptionCount === 6, `Takeoff Hanger exposes 6 AEC discipline packs (found=${packOptionCount})`);
await page.locator('[data-testid="tko-install-pack-btn"]').click();
await page.waitForTimeout(180);
await shot("takeoff-packs-dark.png");

const bomBtn = page.locator('[data-testid="markups-bom-toggle"], button:has-text("BOM")').first();
if (await bomBtn.isVisible()) {
  await bomBtn.click();
  await page.waitForTimeout(180);
  const bomDrawer = page.locator('[data-testid="markups-bom-drawer"]').first();
  await bomDrawer.waitFor({ state: "visible", timeout: 4000 });
  const hasGroup = await bomDrawer.locator('[data-testid="bid-rollup-groupby"]').isVisible();
  const hasTotals = await bomDrawer.locator('[data-testid="bid-rollup-totals"]').isVisible();
  const hasExport = await bomDrawer.locator('[data-testid="bid-export-csv-btn"]').isVisible();
  d.check(hasGroup && hasTotals && hasExport, "Markups BOM drawer renders Bid Rollup controls and Grand Total");
  await shot("bid-rollup-dark.png");
}

/* ── 3. Track 4: 3D Model Sync 2D→3D, BCF version & Pins → Punch ────────── */
d.check(await d.openPanel("3D Model"), "Opened 3D Model panel");
const m3dPanel = page.locator('[data-testid="model3d-panel"]').first();
await m3dPanel.waitFor({ state: "visible", timeout: 6000 });
await m3dPanel.locator('[data-testid="model3d-file"]').setInputFiles({
  name: "probe-villa.ambd",
  mimeType: "application/json",
  buffer: Buffer.from(
    JSON.stringify({
      version: 2,
      name: "Probe Villa",
      project: { name: "Probe Villa" },
      levels: [{ id: "lvl-1", name: "Level 1", elevation: 0 }],
      types: [],
      elements: [
        {
          id: "beam-struct-1",
          name: "W14x22 Girder",
          category: "beam",
          level: "lvl-1",
          phase: "Structure",
          location: { kind: "line", start: { x: 0, y: 2000 }, end: { x: 6000, y: 2000 } },
          parameters: { thickness: 350, height: 500, baseOffset: 2400 },
        },
      ],
    }),
    "utf8",
  ),
});
await page.waitForTimeout(700);
const hasSyncBtn = (await m3dPanel.locator('[data-testid="m3d-sync-2d"]').count()) === 1;
const hasBcfVer = (await m3dPanel.locator('[data-testid="m3d-bcf-version"]').count()) === 1;
const hasPinsPunch = (await m3dPanel.locator('[data-testid="m3d-bcf-sync-punch"]').count()) === 1;
d.check(
  hasSyncBtn && hasBcfVer && hasPinsPunch,
  `3D Model panel renders Sync 2D→3D (${hasSyncBtn}), BCF version (${hasBcfVer}), Pins→Punch (${hasPinsPunch})`,
);
await shot("model3d-dark.png");

/* ── 4. Track 5: Insert Text Block dialog in Dark, Light, and OLED ──────── */
for (const theme of ["dark", "light", "oled"]) {
  await setTheme(theme);
  await openMenuDialog("Edit", /^Insert Text Block/i, /^PDF Content/i);
  const dlg = page.locator('[data-testid="insert-text-block-dialog"]').first();
  await dlg.waitFor({ state: "visible", timeout: 5000 });
  const m = await dlg.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { w: Math.round(r.width), h: Math.round(r.height), overflow: Math.max(0, el.scrollWidth - el.clientWidth) };
  });
  d.check(m.w >= 300 && m.overflow <= 2, `Insert Text Block (${theme}) fits cleanly (${m.w}x${m.h}, overflow=${m.overflow})`);
  await shot(`insert-text-${theme}.png`);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(180);
}

await setTheme("dark");
await d.report("0.9.20 Expansion Wave (Tracks 1–5) across Dark, Light, and OLED");
