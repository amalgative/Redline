/**
 * PROBE — 0.9.12 shipped workflows: Window ▸ Toolbars ▸ Toolbar Options… settings,
 * Estimating Columns presets in Settings (Tools ▸ Columns), Batch Compare presets,
 * Box / ProjectWise connectors in Cloud Connections, and Collaboration panel.
 *
 *   node tools/canvas-drive/probe-0912-features.mjs   (see README.md for setup)
 */
import { open } from "./drive.mjs";

const d = await open();
const { page } = d;
await page.waitForTimeout(900);

/* ── 1. Window ▸ Toolbars ▸ Toolbar Options… ─────────────────────────────── */
await page.getByRole("button", { name: "Window", exact: true }).click();
await page.locator(".menu-dropdown").waitFor({ state: "visible", timeout: 5000 });
const toolbarsItem = page.locator(".menu-dropdown").getByRole("menuitem", { name: /^Toolbars/ }).first();
d.check((await toolbarsItem.count()) === 1, "Window ▸ Toolbars submenu exists");
await toolbarsItem.hover();
await page.waitForTimeout(300);
const toolbarOptsItem = page.locator(".menu-submenu").getByRole("menuitem", { name: /^Toolbar Options/i }).first();
d.check((await toolbarOptsItem.count()) === 1, "Window ▸ Toolbars ▸ Toolbar Options… menu item exists");
await toolbarOptsItem.click();
await page.waitForTimeout(450);

const settingsDlg = page.locator('.modal-backdrop [role="dialog"]').first();
d.check((await settingsDlg.filter({ hasText: "Reset Toolbar Layout" }).count()) === 1, "Toolbar Options opens Settings ▸ Interface ▸ Toolbar controls");

/* ── 2. Estimating Columns Presets in Settings ▸ Tools ▸ Columns ─────────── */
const toolsGroupBtn = settingsDlg.getByRole("button", { name: "Tools", exact: true }).first();
d.check((await toolsGroupBtn.count()) === 1, "Settings Tools group button exists");
await toolsGroupBtn.click();
await page.waitForTimeout(200);
const colsSubBtn = settingsDlg.getByRole("tab", { name: "Columns", exact: true }).first();
d.check((await colsSubBtn.count()) === 1, "Settings Tools ▸ Columns sub-tab exists");
await colsSubBtn.click();
await page.waitForTimeout(250);
const addEstBtn = settingsDlg.getByRole("button", { name: /\+ Add Estimating Columns/i }).first();
d.check((await addEstBtn.count()) === 1, "+ Add Estimating Columns preset action renders in Columns settings");
await page.keyboard.press("Escape");
await page.waitForTimeout(250);

/* ── 3. Batch Compare Presets inside Automate ▸ Compare Documents… ───────── */
await page.getByRole("button", { name: "Automate", exact: true }).click();
await page.locator(".menu-dropdown").waitFor({ state: "visible", timeout: 5000 });
const cmpItem = page.locator(".menu-dropdown").getByRole("menuitem", { name: /^Compare Documents/i }).first();
d.check((await cmpItem.count()) === 1, "Automate ▸ Compare Documents… exists");
await cmpItem.click();
await page.waitForTimeout(400);
const batchDlg = page.locator('[role="dialog"][aria-label*="Compare"]');
d.check((await batchDlg.count()) === 1, "Batch Compare dialog opens");
d.check((await batchDlg.getByText("Preset").count()) >= 1, "Batch Compare dialog renders Preset bar");
d.check((await batchDlg.locator('[data-testid="batch-preset-save"]').count()) === 1, "Batch Compare dialog renders Save Preset action");
await page.keyboard.press("Escape");
await page.waitForTimeout(250);

/* ── 4. Box & ProjectWise Connectors in Cloud Storage & CDE Connections ──── */
d.check(await d.openPanel("Folder"), "Folder panel opens");
const cloudModeBtn = page.getByRole("button", { name: "Cloud / CDE", exact: true }).first();
d.check((await cloudModeBtn.count()) === 1, "Folder panel exposes Cloud / CDE tab");
await cloudModeBtn.click();
await page.waitForTimeout(250);
const manageBtn = page.getByRole("button", { name: "Manage…", exact: true }).first();
d.check((await manageBtn.count()) === 1, "Folder Cloud mode exposes Manage… button");
await manageBtn.click();
await page.waitForTimeout(350);
const cloudDlg = page.locator('[role="dialog"][aria-label="Cloud Storage & CDE Connections"]');
d.check((await cloudDlg.count()) === 1, "Cloud Storage & CDE Connections dialog opens");
const cloudText = await cloudDlg.innerText();
d.check(/Box/i.test(cloudText) && /ProjectWise/i.test(cloudText), "Cloud Connections dialog exposes Box and ProjectWise CDE connectors");
await page.keyboard.press("Escape");
await page.waitForTimeout(250);

/* ── 5. Collaboration Panel Tabs Render Cleanly ──────────────────────────── */
d.check(await d.openPanel("Collaboration"), "Collaboration panel opens");
d.check((await page.locator('[data-testid="collab-tab-huddles"]').count()) === 1, "Collaboration Huddles tab renders");
d.check((await page.locator('[data-testid="collab-tab-planroom"]').count()) === 1, "Collaboration Plan Room tab renders");
d.check((await page.locator('[data-testid="collab-tab-server"]').count()) === 1, "Collaboration Server tab renders");

process.exit(await d.report("0.9.12 features"));
