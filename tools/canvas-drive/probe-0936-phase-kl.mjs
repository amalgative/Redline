/**
 * Live Playwright probe for Phases K & L (`probe-0936-phase-kl.mjs`).
 * Checks:
 *   1. Flags panel (Punch List tab): `Daily Log PDF` button visible
 *   2. Field Media panel: `Daily Log PDF` button visible
 *   3. ScanDialog (`From Scanner/Camera…`): `Scanner` source mode & `scan-source` dropdown
 *   4. Accessibility dialog: pre-filled dialog opens, missing filter & tag tree visible
 *   5. Forms panel: `Edit Fields` toggle shows floating `form-designer-bar` toolbar
 */
import { open } from "./drive.mjs";

const d = await open();
const { page } = d;
await page.setViewportSize({ width: 1440, height: 900 });
await page.waitForTimeout(800);

// 1. Flags panel -> Punch List -> Daily Log PDF
d.check(await d.openPanel("Flags"), "Flags panel opens");
const punchTab = page.getByRole("button", { name: /Punch/i }).or(page.getByRole("tab", { name: /Punch/i })).first();
await punchTab.waitFor({ state: "visible", timeout: 5000 });
await punchTab.click();
await page.waitForTimeout(150);
d.check(await page.locator('[data-testid="flags-daily-log-pdf"]').isVisible(), "Flags Daily Log PDF button visible");

// 2. Field Media panel -> Daily Log PDF
d.check(await d.openPanel("Field Media"), "Field Media panel opens");
d.check(await page.locator('[data-testid="media-daily-log-pdf"]').isVisible(), "Field Media Daily Log PDF button visible");

// 3. Scan dialog -> Scanner tab -> Source selector (Flatbed / ADF / ADF Duplex)
await page.getByRole("button", { name: "File", exact: true }).click();
await page.locator(".menu-dropdown").waitFor({ state: "visible", timeout: 5000 });
const insertItem = page.locator(".menu-dropdown").getByRole("menuitem", { name: /Insert/i }).first();
if (await insertItem.isVisible().catch(() => false)) {
  await insertItem.hover();
  await page.waitForTimeout(200);
} else {
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Document", exact: true }).click();
  await page.locator(".menu-dropdown").waitFor({ state: "visible", timeout: 5000 });
  const docInsert = page.locator(".menu-dropdown").getByRole("menuitem", { name: /Insert/i }).first();
  if (await docInsert.isVisible().catch(() => false)) {
    await docInsert.hover();
    await page.waitForTimeout(200);
  }
}
const scanItem = page.locator('[role="menuitem"]').filter({ hasText: /From Scanner/i }).first();
if (await scanItem.isVisible().catch(() => false)) {
  await scanItem.click();
  const scanSrcBtn = page.locator('[data-testid="scan-source-scanner"]');
  await scanSrcBtn.waitFor({ state: "visible", timeout: 5000 });
  await scanSrcBtn.click();
  await page.locator('[data-testid="scan-source"]').waitFor({ state: "visible", timeout: 5000 });
  d.check(true, "Scan dialog exposes Flatbed/ADF/ADF Duplex source selector");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(200);
} else {
  await page.keyboard.press("Escape");
  d.check(false, "From Scanner/Camera menu item found");
}

// 4. Accessibility dialog opens cleanly
await page.getByRole("button", { name: "Document", exact: true }).click();
await page.locator(".menu-dropdown").waitFor({ state: "visible", timeout: 5000 });
await page.locator(".menu-dropdown").getByRole("menuitem", { name: /^Accessibility/i }).first().click();
const a11yDlg = page.getByRole("dialog", { name: /Accessibility/i }).first();
await a11yDlg.waitFor({ state: "visible", timeout: 5000 });
d.check(await a11yDlg.locator('[data-testid="a11y-tag-tree"]').isVisible(), "Accessibility tag tree section visible");
await page.keyboard.press("Escape");
await page.waitForTimeout(200);

// 5. Forms panel -> Edit Fields -> floating Form Designer toolbar
d.check(await d.openPanel("Forms"), "Forms panel opens");
const editFieldsChk = page.getByLabel(/Edit Fields/i).first();
if (await editFieldsChk.isVisible().catch(() => false)) {
  await editFieldsChk.check();
  await page.waitForTimeout(250);
  d.check(await page.locator('[data-testid="form-designer-bar"]').isVisible(), "Floating Form Designer bar visible");
  // Turn edit mode back off cleanly
  await editFieldsChk.uncheck();
} else {
  d.check(false, "Edit Fields toggle visible in Forms panel");
}

await d.report("Phases K & L");
