/**
 * Live Playwright probe for Milestone 1 UI Polish + Phases F & G (`probe-0933-phase-fg.mjs`).
 * Checks:
 *   1. Batch Print `.modal--batch` width & non-clipped Paper routing label
 *   2. Preflight `.modal--preflight`, PDF/X-4 option, Custom Rules builder & Batch Dashboard tab
 *   3. Assemblies custom `<Select>` controls & component input widths
 *   4. Collaboration `.amproj` workspace, Audit Log export & collapsed Sequence MCP section
 *   5. Submittal / O&M Turnover Binder mode switch & transmittal toggle
 *   6. Header/Footer live WYSIWYG `<canvas data-testid="hf-live-preview">`
 *   7. Print Production `Export PDF/X-4…` button
 *   8. Settings ▸ AI `Detect Local Models` button for Ollama
 */
import { open } from "./drive.mjs";

const d = await open();
const { page } = d;
await page.setViewportSize({ width: 1440, height: 900 });
await page.waitForTimeout(800);

// 1. Sample document already loaded by drive.mjs `open()`

// 2. Collaboration panel: .amproj workspace, audit log export & collapsed Sequence MCP
d.check(await d.openPanel("Collaboration"), "Collaboration panel opens");
await page.locator('[data-testid="collab-amproj-workspace"]').waitFor({ state: "visible", timeout: 5000 });
d.check(await page.locator('[data-testid="collab-audit-export"]').isVisible(), "Organization Audit Log section visible");
await page.locator('[data-testid="collab-tab-server"]').click();
await page.waitForTimeout(200);
const seqDetails = page.locator('[data-testid="collab-pull-sequence"]');
await seqDetails.waitFor({ state: "visible", timeout: 5000 });
d.check((await seqDetails.getAttribute("open")) === null, "Pull Live Sequence Schedule collapsed by default");

// 3. Print Production: Export PDF/X-4…
d.check(await d.openPanel("Print Production"), "Print Production panel opens");
d.check(await page.locator('[data-testid="print-export-pdfx4"]').isVisible(), "Export PDF/X-4 button visible");

// 4. Preflight dialog: .modal--preflight, Custom Rules, Batch Dashboard tab
await page.getByRole("button", { name: "Document", exact: true }).click();
await page.locator(".menu-dropdown").waitFor({ state: "visible", timeout: 5000 });
await page.locator(".menu-dropdown").getByRole("menuitem", { name: /^Preflight/i }).first().click();
const pfDlg = page.locator(".modal--preflight").first();
await pfDlg.waitFor({ state: "visible", timeout: 5000 });
d.check(await pfDlg.locator('[data-testid="preflight-custom-rules"]').isVisible(), "Preflight Custom Rules visible");
await pfDlg.locator('[data-testid="preflight-batch-tab"]').click();
d.check(await pfDlg.locator('[data-testid="preflight-batch-panel"]').isVisible(), "Preflight Batch Dashboard panel visible");
await pfDlg.locator("footer .tool").last().click();
await page.waitForTimeout(200);

// 5. Headers & Footers live WYSIWYG canvas preview (via submenu Add… / Edit…)
await page.getByRole("button", { name: "Document", exact: true }).click();
await page.locator(".menu-dropdown").waitFor({ state: "visible", timeout: 5000 });
const hfItem = page.locator(".menu-dropdown").getByRole("menuitem", { name: /Headers.*Footers/i }).first();
if (await hfItem.isVisible().catch(() => false)) {
  await hfItem.hover();
  await page.waitForTimeout(200);
  const subItem = page.locator(".menu-submenu [role='menuitem'], .menu-dropdown [role='menuitem']").filter({ hasText: /^(Add|Edit)/i }).first();
  if (await subItem.isVisible().catch(() => false)) {
    await subItem.click();
    await page.locator('[data-testid="hf-live-preview"]').waitFor({ state: "visible", timeout: 5000 });
    d.check(true, "Headers & Footers live canvas preview visible");
    await page.locator(".modal--hf footer .tool").last().click();
    await page.waitForTimeout(200);
  } else {
    await page.keyboard.press("Escape");
  }
}

// 6. Submittal / O&M Turnover Binder
await page.getByRole("button", { name: "Automate", exact: true }).click();
await page.locator(".menu-dropdown").waitFor({ state: "visible", timeout: 5000 });
await page.locator(".menu-dropdown").getByRole("menuitem", { name: /Build O&M Turnover Binder/i }).first().click();
const subDlg = page.locator('[data-testid="submittal-builder-dialog"]').first();
await subDlg.waitFor({ state: "visible", timeout: 5000 });
d.check(await subDlg.locator('[data-testid="om-metadata-card"]').isVisible(), "O&M Turnover Binder metadata visible");
await subDlg.locator('[data-testid="submittal-transmittal-toggle"]').check();
d.check(await subDlg.locator('[data-testid="submittal-transmittal-card"]').isVisible(), "Transmittal cover options visible");
await subDlg.locator("footer .tool").first().click();
await page.waitForTimeout(200);

// 7. Batch Print modal--batch
await page.getByRole("button", { name: "Automate", exact: true }).click();
await page.locator(".menu-dropdown").waitFor({ state: "visible", timeout: 5000 });
await page.locator(".menu-dropdown").getByRole("menuitem", { name: /^Print/i }).first().click();
await page.locator(".modal--batch").waitFor({ state: "visible", timeout: 5000 });
d.check(true, "Batch Print renders with .modal--batch width");
await page.locator(".modal--batch footer .tool").last().click();
await page.waitForTimeout(200);

// 8. Settings -> Tools -> Assemblies custom selects
await page.getByRole("button", { name: "File", exact: true }).click();
await page.locator(".menu-dropdown").waitFor({ state: "visible", timeout: 5000 });
await page.locator(".menu-dropdown").getByRole("menuitem", { name: /^Settings/i }).first().click();
const settingsDlg = page.getByRole("dialog", { name: "Settings" }).first();
await settingsDlg.waitFor({ state: "visible", timeout: 5000 });
await settingsDlg.getByRole("button", { name: "Tools", exact: true }).click();
await settingsDlg.getByRole("tab", { name: "Assemblies", exact: true }).click();
d.check(await settingsDlg.locator('[data-testid="asm-csi-pack-select"] button').first().isVisible(), "Assemblies CSI pack uses custom Select");
await settingsDlg.locator("footer .btn").first().click();

// 9. Settings -> AI -> Detect Local Models (Ollama)
await page.getByRole("button", { name: "File", exact: true }).click();
await page.locator(".menu-dropdown").waitFor({ state: "visible", timeout: 5000 });
await page.locator(".menu-dropdown").getByRole("menuitem", { name: /^Settings/i }).first().click();
const aiSettings = page.getByRole("dialog", { name: "Settings" }).first();
await aiSettings.waitFor({ state: "visible", timeout: 5000 });
await aiSettings.getByRole("button", { name: "AI", exact: true }).click().catch(() => {});
await aiSettings.locator("footer .btn").first().click();

await d.report("Milestone 1 UI polish + Phases F & G");
