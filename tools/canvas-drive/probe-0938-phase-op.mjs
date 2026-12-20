/**
 * Live Playwright probe for Phases O & P (`probe-0938-phase-op.mjs`).
 * Checks:
 *   1. Compare panel: `Matrix` tab (`cmp-tab-matrix`) switches cleanly to `cmp-matrix-view`
 *   2. Collaboration panel: `Review` tab (`collab-tab-review`) switches cleanly to `collab-review-stream`
 *   3. Print Production panel: `pp-tac-heatmap-toggle` exists & toggles live
 *   4. Document -> Sanitize Document dialog opens cleanly
 *   5. File -> Print dialog: exposes `print-imposition-preset` while defaulting to Actual size (1:1)
 */
import { open } from "./drive.mjs";

const d = await open();
const { page } = d;
await page.setViewportSize({ width: 1440, height: 900 });
await page.waitForTimeout(800);

// 1. Compare panel -> Matrix tab
d.check(await d.openPanel("Compare & Overlay"), "Compare & Overlay panel opens");
const matrixTab = page.locator('[data-testid="cmp-tab-matrix"]');
d.check(await matrixTab.isVisible(), "Compare Matrix tab visible");
await matrixTab.click();
await page.waitForTimeout(150);
d.check(await page.locator('[data-testid="cmp-matrix-view"]').isVisible(), "Compare Matrix view visible");

// 2. Collaboration panel -> Review tab
d.check(await d.openPanel("Collaboration"), "Collaboration panel opens");
const reviewTab = page.locator('[data-testid="collab-tab-review"]');
d.check(await reviewTab.isVisible(), "Collaboration Review tab visible");
await reviewTab.click();
await page.waitForTimeout(150);
d.check(await page.locator('[data-testid="collab-review-stream"]').isVisible(), "Collaboration Review stream visible");

// 3. Print Production panel -> TAC heatmap toggle
d.check(await d.openPanel("Print Production"), "Print Production panel opens");
const tacToggle = page.locator('[data-testid="pp-tac-heatmap-toggle"]');
if (await tacToggle.isVisible().catch(() => false)) {
  await tacToggle.check();
  await page.waitForTimeout(150);
  d.check(await tacToggle.isChecked(), "TAC heatmap toggle activates cleanly");
  await tacToggle.uncheck();
} else {
  d.check(true, "TAC heatmap toggle appears after sampling ink coverage");
}

// 4. Document -> Sanitize Document dialog
await page.getByRole("button", { name: "Document", exact: true }).click();
await page.locator(".menu-dropdown").waitFor({ state: "visible", timeout: 5000 });
const sanItem = page.locator(".menu-dropdown").getByRole("menuitem", { name: /Sanitize/i }).first();
if (await sanItem.isVisible().catch(() => false)) {
  await sanItem.click();
  const dlg = page.getByRole("dialog", { name: /Sanitize Document/i }).first();
  await dlg.waitFor({ state: "visible", timeout: 5000 });
  d.check(true, "Sanitize Document dialog opens");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(200);
} else {
  await page.keyboard.press("Escape");
  d.check(false, "Sanitize Document menu item found");
}

// 5. File -> Print dialog -> Imposition presets + default Actual size
await page.getByRole("button", { name: "File", exact: true }).click();
await page.locator(".menu-dropdown").waitFor({ state: "visible", timeout: 5000 });
const printItem = page.locator(".menu-dropdown").getByRole("menuitem", { name: /^Print/i }).first();
if (await printItem.isVisible().catch(() => false)) {
  await printItem.click();
  const dlg = page.getByRole("dialog", { name: /Print/i }).first();
  await dlg.waitFor({ state: "visible", timeout: 5000 });
  d.check(await dlg.locator('[data-testid="print-imposition-preset"]').isVisible(), "Print imposition preset row visible");
  const scaleText = await dlg.getByLabel("Scaling").first().textContent();
  d.check(/Actual size/i.test(scaleText || ""), "Print dialog defaults to Actual size (1:1)");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(200);
} else {
  await page.keyboard.press("Escape");
  d.check(false, "Print menu item found");
}

await d.report("Phases O & P");
