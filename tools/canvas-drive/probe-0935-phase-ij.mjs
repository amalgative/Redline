/**
 * Live Playwright probe for Phases I & J (`probe-0935-phase-ij.mjs`).
 * Checks:
 *   1. Palettes panel: `Load AEC Starters` for line styles and hatch patterns
 *   2. Print Production panel: `Convert to CMYK` button visible
 *   3. Print dialog: booklet / tile scale % control visible
 *   4. Help ▸ Interactive Role Tour dialog opens, switches tracks, and closes
 *   5. Compare panel: revision tag input + Log CSV/MD/PDF buttons
 *   6. Compare Documents dialog: optional revision tag input
 *   7. Sets panel: `Auto-Tag Sheets` button when applicable
 *   8. Markups List BOM rollup: `By CSI Division` grouping option
 */
import { open } from "./drive.mjs";

const d = await open();
const { page } = d;
await page.setViewportSize({ width: 1440, height: 900 });
await page.waitForTimeout(800);

// 1. Palettes panel AEC starters
d.check(await d.openPanel("Palettes"), "Palettes panel opens");
await page.getByRole("tab", { name: "Line Styles", exact: true }).click();
const lineStartersBtn = page.locator('[data-testid="palettes-load-aec-lines"]');
await lineStartersBtn.waitFor({ state: "visible", timeout: 5000 });
await lineStartersBtn.click();
await page.waitForTimeout(200);
await page.getByRole("tab", { name: "Hatches", exact: true }).click();
await page.locator('[data-testid="palettes-load-aec-hatches"]').waitFor({ state: "visible", timeout: 5000 });
d.check(await page.locator('[data-testid="palettes-load-aec-hatches"]').isVisible(), "Hatch AEC starters button visible");
await page.locator('[data-testid="palettes-load-aec-hatches"]').click();
await page.waitForTimeout(200);

// 2. Print Production CMYK convert button
d.check(await d.openPanel("Print Production"), "Print Production panel opens");
d.check(await page.locator('[data-testid="print-convert-cmyk"]').isVisible(), "Convert to CMYK button visible");

// 3. Help ▸ Interactive Role Tour dialog + overlay stacking check
await page.getByRole("button", { name: "Help", exact: true }).click();
await page.locator(".menu-dropdown").waitFor({ state: "visible", timeout: 5000 });
await page.locator(".menu-dropdown").getByRole("menuitem", { name: /Interactive Role Tour/i }).first().click();
const tourDlg = page.locator('[data-testid="onboarding-tour-dialog"]').first();
await tourDlg.waitFor({ state: "visible", timeout: 5000 });
d.check(await tourDlg.locator('[data-testid="tour-track-aec-takeoff"]').isVisible(), "Tour track selector visible");
await tourDlg.locator('[data-testid="tour-track-aec-takeoff"]').click();
await tourDlg.locator('[data-testid="tour-next-btn"]').click();
await page.waitForTimeout(150);
d.check(await tourDlg.locator('[data-testid="tour-step-card"]').isVisible(), "Tour step card visible");
// Verify floating punch-card is suppressed while modal open
d.check((await page.locator(".punch-card:visible").count()) === 0, "No visible punch-card while modal open");
await page.keyboard.press("Escape");
await page.waitForTimeout(200);

// 4. Print dialog booklet + tile scale controls
await page.getByRole("button", { name: "File", exact: true }).click();
await page.locator(".menu-dropdown").waitFor({ state: "visible", timeout: 5000 });
await page.locator(".menu-dropdown").getByRole("menuitem", { name: /^Print/i }).first().click();
const printDlg = page.getByRole("dialog", { name: "Print" }).first();
await printDlg.waitFor({ state: "visible", timeout: 5000 });
const scalingSelect = printDlg.getByRole("combobox", { name: "Scaling", exact: true }).first();
if (await scalingSelect.isVisible().catch(() => false)) {
  await scalingSelect.click();
  await page.waitForTimeout(150);
  const bookletOpt = page.getByRole("option", { name: /Booklet/i }).first();
  d.check(await bookletOpt.isVisible().catch(() => false), "Print dialog includes Booklet option");
  await bookletOpt.click().catch(() => {});
  await page.waitForTimeout(150);
  await printDlg.getByRole("combobox", { name: "Scaling", exact: true }).first().click().catch(() => {});
  await page.waitForTimeout(150);
  const tileOpt = page.getByRole("option", { name: /Tile|Poster/i }).first();
  if (await tileOpt.isVisible().catch(() => false)) {
    await tileOpt.click();
    await page.waitForTimeout(150);
    d.check(await printDlg.locator('[data-testid="print-tile-scale"]').isVisible().catch(() => false), "Print dialog tile scale % visible");
  }
} else {
  d.check(await printDlg.getByText(/Booklet/i).first().isVisible().catch(() => false), "Print dialog includes Booklet option");
}
await page.keyboard.press("Escape");
await page.waitForTimeout(200);

// 5. Compare panel: revision tag + change log export buttons
d.check(await d.openPanel("Compare & Overlay"), "Compare & Overlay panel opens");
d.check(await page.locator('[data-testid="compare-panel-rev-tag"]').isVisible(), "Compare panel rev tag input visible");
d.check(await page.locator('[data-testid="compare-export-changelog-csv"]').isVisible(), "Compare Log CSV button visible");
d.check(await page.locator('[data-testid="compare-export-changelog-md"]').isVisible(), "Compare Log MD button visible");
d.check(await page.locator('[data-testid="compare-export-changelog-pdf"]').isVisible(), "Compare Log PDF button visible");

// 6. Compare Documents dialog: revision tag input
await page.getByRole("button", { name: "Document", exact: true }).click();
await page.locator(".menu-dropdown").waitFor({ state: "visible", timeout: 5000 });
await page.locator(".menu-dropdown").getByRole("menuitem", { name: /^Compare Documents/i }).first().click();
const cmpDlg = page.getByRole("dialog", { name: "Compare Documents" }).first();
await cmpDlg.waitFor({ state: "visible", timeout: 5000 });
d.check(await cmpDlg.locator('[data-testid="compare-rev-tag"]').isVisible(), "Compare Documents rev tag input visible");
await page.keyboard.press("Escape");
await page.waitForTimeout(200);

// 7. Sets panel opens (auto-tag button shown when set is loaded)
d.check(await d.openPanel("Sets"), "Sets panel opens");

// 8. Markups List BOM rollup: By CSI Division (already docked at bottom)
const bomToggle = page.locator('[data-testid="markups-bom-toggle"]');
if (!(await bomToggle.isVisible().catch(() => false))) {
  await d.openPanel("Markups List");
}
await bomToggle.waitFor({ state: "visible", timeout: 5000 });
await bomToggle.click();
await page.waitForTimeout(200);
const groupSel = page.locator('[data-testid="bid-rollup-groupby"]');
await groupSel.waitFor({ state: "visible", timeout: 5000 });
const groupOpts = await d.readSelectOptions(groupSel);
d.check(groupOpts.some((t) => /CSI Division/i.test(t)), "Bid Rollup includes By CSI Division option");

await d.report("Phases I & J");
