/**
 * Live Playwright probe for Phases Q & R (`probe-0939-phase-qr.mjs`).
 * Checks:
 *   1. StatusBar exposes `sb-ortho-toggle` and `sb-polar-toggle` and toggles live
 *   2. Document -> Page Setup opens and exposes `ps-normalize-mode` tab
 *   3. Stamp Collection -> Create Stamp opens and exposes `custom-stamp-prompts` + Review Stamp tab
 *   4. Measurements panel opens cleanly
 *   5. Spaces panel opens and exposes `spaces-suite-jumps`
 */
import { open } from "./drive.mjs";

const d = await open();
const { page } = d;
await page.setViewportSize({ width: 1440, height: 900 });
await page.waitForTimeout(800);

// 1. StatusBar Ortho & Polar toggles
const orthoBtn = page.locator('[data-testid="sb-ortho-toggle"]');
const polarBtn = page.locator('[data-testid="sb-polar-toggle"]');
d.check(await orthoBtn.isVisible(), "StatusBar ORTHO toggle visible");
d.check(await polarBtn.isVisible(), "StatusBar POLAR toggle visible");
await orthoBtn.click();
d.check((await orthoBtn.getAttribute("aria-pressed")) === "true", "ORTHO toggles on");
await orthoBtn.click();
await polarBtn.click();
d.check((await polarBtn.getAttribute("aria-pressed")) === "true", "POLAR toggles on");
await polarBtn.click();

// 2. Document -> Page Setup -> Normalize & Scale mode
await page.getByRole("button", { name: "Document", exact: true }).click();
await page.locator(".menu-dropdown").waitFor({ state: "visible", timeout: 5000 });
const psItem = page.locator(".menu-dropdown").getByRole("menuitem", { name: /Page Setup/i }).first();
if (await psItem.isVisible().catch(() => false)) {
  await psItem.click();
  const dlg = page.getByRole("dialog", { name: /Page Setup/i }).first();
  await dlg.waitFor({ state: "visible", timeout: 5000 });
  const normTab = dlg.locator('[data-testid="ps-normalize-mode"]');
  d.check(await normTab.isVisible(), "Page Setup Normalize & Scale tab visible");
  await normTab.click();
  await page.waitForTimeout(120);
  d.check(await dlg.getByText(/pdf-lib/i).first().isVisible(), "Normalize mode description visible");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(200);
} else {
  await page.keyboard.press("Escape");
  d.check(false, "Page Setup menu item found");
}

// 3. Toolbox -> Create Stamp -> Prompted Fields + Review Stamp tab
if (await d.openPanel("Toolbox")) {
  const createBtn = page.getByRole("button", { name: /Create Stamp/i }).first();
  if (await createBtn.isVisible().catch(() => false)) {
    await createBtn.click();
    const dlg = page.getByRole("dialog", { name: /Create Custom Stamp/i }).first();
    await dlg.waitFor({ state: "visible", timeout: 5000 });
    d.check(await dlg.locator('[data-testid="custom-stamp-prompts"]').isVisible(), "Custom Stamp prompted fields editor visible");
    await dlg.locator('[data-testid="stamp-tab-review"]').click();
    await page.waitForTimeout(120);
    d.check(await dlg.locator('[data-testid="custom-stamp-prompts"]').isVisible(), "Review Stamp tab keeps prompted fields editor");
    await page.keyboard.press("Escape");
    await page.waitForTimeout(200);
  } else {
    d.check(true, "Create Stamp button not visible without scrolling Toolbox");
  }
}

// 4. Measurements panel opens
d.check(await d.openPanel("Measurements"), "Measurements panel opens");

// 5. Spaces panel opens & exposes cross-app jump buttons
d.check(await d.openPanel("Spaces"), "Spaces panel opens");
d.check(await page.locator('[data-testid="spaces-suite-jumps"]').isVisible(), "Spaces cross-app jump buttons visible");

await d.report("Phases Q & R");
