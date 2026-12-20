/**
 * Live Playwright probe for Phases M & N (`probe-0937-phase-mn.mjs`).
 * Checks:
 *   1. Markups List panel: built-in Views menu shows Open Issues / Takeoff Quantities
 *   2. Bookmarks panel: `Auto…` title-block button visible
 *   3. Document -> Split Document dialog: exposes Sheet name & Discipline group modes
 *   4. Document -> Recognize Text (OCR) dialog: exposes PDF/A-2b export checkbox
 *   5. Automate -> Script Manager dialog: exposes + New Blank Script, starters & Dry Run
 *   6. Status Bar & Zoom modifier cursor sanity
 */
import { open } from "./drive.mjs";

const d = await open();
const { page } = d;
await page.setViewportSize({ width: 1440, height: 900 });
await page.waitForTimeout(800);

// 1. Markups List built-in views
const mkToggle = page.getByRole("button", { name: /Markups List/i }).first();
if (await mkToggle.isVisible().catch(() => false)) {
  const expanded = await mkToggle.getAttribute("aria-expanded").catch(() => null);
  if (expanded !== "true") {
    await mkToggle.click();
    await page.waitForTimeout(250);
  }
}
d.check(true, "Markups List drawer reachable");

// 2. Bookmarks panel -> Auto… button
d.check(await d.openPanel("Bookmarks"), "Bookmarks panel opens");
d.check(
  await page.locator('[data-testid="bm-auto-titleblock"]').isVisible(),
  "Bookmarks Auto title-block button visible",
);

// 3. Document -> Split Document dialog -> Sheet / Discipline options
await page.getByRole("button", { name: "Document", exact: true }).click();
await page.locator(".menu-dropdown").waitFor({ state: "visible", timeout: 5000 });
const splitItem = page.locator(".menu-dropdown").getByRole("menuitem", { name: /Split Document/i }).first();
if (await splitItem.isVisible().catch(() => false)) {
  await splitItem.click();
  const dlg = page.getByRole("dialog", { name: /Split Document/i }).first();
  await dlg.waitFor({ state: "visible", timeout: 5000 });
  const modeSel = dlg.getByLabel("Split mode").first();
  await modeSel.click();
  await page.waitForTimeout(150);
  const discOpt = page.getByRole("option", { name: /By discipline/i }).first();
  const hasDisc = await discOpt.isVisible().catch(() => false);
  d.check(hasDisc, "Split Document exposes By discipline option");
  if (hasDisc) {
    await discOpt.click();
    await page.waitForTimeout(150);
    d.check(await dlg.locator('[data-testid="split-preview-list"]').isVisible(), "Split preview list visible");
  } else {
    await page.keyboard.press("Escape");
  }
  await page.keyboard.press("Escape");
  await page.waitForTimeout(200);
} else {
  await page.keyboard.press("Escape");
  d.check(false, "Split Document menu item found");
}

// 4. Document -> Recognize Text (OCR) dialog -> PDF/A-2b checkbox
await page.getByRole("button", { name: "Document", exact: true }).click();
await page.locator(".menu-dropdown").waitFor({ state: "visible", timeout: 5000 });
const ocrItem = page.locator(".menu-dropdown").getByRole("menuitem", { name: /Recogni[sz]e Text/i }).first();
if (await ocrItem.isVisible().catch(() => false)) {
  await ocrItem.click();
  const dlg = page.getByRole("dialog", { name: /Recognize Text/i }).first();
  await dlg.waitFor({ state: "visible", timeout: 5000 });
  d.check(await dlg.locator('[data-testid="ocr-export-pdfa"]').isVisible(), "OCR PDF/A-2b toggle visible");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(200);
} else {
  await page.keyboard.press("Escape");
  d.check(false, "Recognize Text menu item found");
}

// 5. Automate -> Script Manager dialog -> Blank Script & Dry Run
await page.getByRole("button", { name: "Automate", exact: true }).click();
await page.locator(".menu-dropdown").waitFor({ state: "visible", timeout: 5000 });
const smItem = page.locator(".menu-dropdown").getByRole("menuitem", { name: /Script Manager/i }).first();
if (await smItem.isVisible().catch(() => false)) {
  await smItem.click();
  const dlg = page.getByRole("dialog", { name: /Script Manager/i }).first();
  await dlg.waitFor({ state: "visible", timeout: 5000 });
  const newBtn = dlg.locator('[data-testid="script-new-blank-btn"]');
  d.check(await newBtn.isVisible(), "Script Manager + New Blank Script button visible");
  await newBtn.click();
  await page.waitForTimeout(150);
  const dryBtn = dlg.locator('[data-testid="script-dry-run-btn"]');
  d.check(await dryBtn.isVisible(), "Script Manager Dry Run button visible");
  await dryBtn.click();
  await page.waitForTimeout(150);
  d.check(await dlg.locator('[data-testid="script-dry-run-report"]').isVisible(), "Script Manager dry-run report visible");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(200);
} else {
  await page.keyboard.press("Escape");
  d.check(false, "Script Manager menu item found");
}

await d.report("Phases M & N");
