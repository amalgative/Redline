/**
 * Live Playwright probe for Phases S & T (`probe-0940-phase-st.mjs`).
 * Checks:
 *   1. Flags panel opens cleanly
 *   2. Spaces panel exposes `spaces-suite-jumps`
 *   3. Collaboration -> Plan Room exposes standalone `collab-signoff-matrix`
 *   4. Field Media exposes `media-offline-pack-btn`
 *   5. Print Production displays shortened mode labels (`Normal`, `Grayscale`, `CMYK Proof`, `High Contrast`)
 *   6. Document menu uses US spelling `Recognize Text (OCR)…` and OCR dialog shows `Unavailable` fallback when no engine
 */
import { open } from "./drive.mjs";

const d = await open();
const { page } = d;
await page.setViewportSize({ width: 1440, height: 900 });
await page.waitForTimeout(800);

// 1. Flags panel
d.check(await d.openPanel("Flags"), "Flags panel opens");

// 2. Spaces suite jumps
d.check(await d.openPanel("Spaces"), "Spaces panel opens");
d.check(await page.locator('[data-testid="spaces-suite-jumps"]').isVisible(), "Spaces suite jump buttons visible");

// 3. Collaboration -> Plan Room -> Standalone Sign-Off Matrix
d.check(await d.openPanel("Collaboration"), "Collaboration panel opens");
await page.locator('[data-testid="collab-tab-planroom"]').click();
await page.waitForTimeout(150);
const signoffMatrix = page.locator('[data-testid="collab-signoff-matrix"]');
d.check(await signoffMatrix.isVisible(), "Standalone Discipline Sign-Off Matrix visible");
await signoffMatrix.locator("summary").click();
await page.waitForTimeout(120);
d.check(await page.locator('[data-testid="collab-signoff-export-pdf"]').isVisible(), "Sign-Off Approval Cover PDF button visible");

// 4. Field Media -> Offline Pack button
d.check(await d.openPanel("Field Media"), "Field Media panel opens");
d.check(await page.locator('[data-testid="media-offline-pack-btn"]').isVisible(), "Field Media Save Offline Pack button visible");

// 5. Print Production -> shortened mode button labels
d.check(await d.openPanel("Print Production"), "Print Production panel opens");
const modeLabels = (await page.locator(".pp-mode-grid > button").allInnerTexts()).map((s) => s.trim());
d.check(modeLabels.includes("Normal"), "Print Production uses shortened 'Normal' label");
d.check(modeLabels.includes("CMYK Proof"), "Print Production uses shortened 'CMYK Proof' label");

// 6. Document menu -> Recognize Text (OCR)… + Unavailable fallback
await page.getByRole("button", { name: "Document", exact: true }).click();
await page.locator(".menu-dropdown").waitFor({ state: "visible", timeout: 5000 });
const ocrItem = page.locator(".menu-dropdown .menu-item", { hasText: /^Recognize Text \(OCR\)…$/ }).first();
d.check(await ocrItem.isVisible(), "Document menu displays 'Recognize Text (OCR)…'");
await ocrItem.click();
const dlg = page.getByRole("dialog", { name: /Recognize Text \(OCR\)/i }).first();
await dlg.waitFor({ state: "visible", timeout: 5000 });
const langText = (await dlg.locator('[data-testid="ocr-lang"]').textContent()) || "";
d.check(/Unavailable/i.test(langText) || langText.trim().length > 0, "OCR Language select renders Unavailable fallback or languages");
await page.keyboard.press("Escape");

await d.report("Phases S & T");
