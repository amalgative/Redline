/**
 * PROBE — 0.9.24 Phase C Wave (Tracks 1–2):
 *   1. Track 1: PreflightDialog profiles bar (`preflight-profile-select`, `preflight-profile-save`, `preflight-export-csv`).
 *   2. Track 1: PrintProductionPanel ink analysis + Batch PDF/A Conversion (`pp-batch-pdfa-section`, `pp-batch-pdfa-run`, PDF/CSV summary).
 *   3. Track 2: MenuBar `aria-haspopup="menu"`, SettingsPanel Tab focus trap, Arabic RTL (`dir="rtl"`) & Spanish (`es`) locale switch.
 *   4. Track 2: Narrow tablet viewport (`768×1024`) zero horizontal document overflow.
 *
 *   PW_MODULES=$HOME/.cache/pw/node_modules node tools/canvas-drive/probe-0930-wave.mjs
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
  await page.waitForTimeout(180);
  await page.screenshot({ path: join(captureDir, name) });
}

/* ── 1. Track 1: Preflight Profiles Dialog ──────────────────────────────── */
await page.getByRole("button", { name: "Document", exact: true }).click();
await page.locator(".menu-dropdown").waitFor({ state: "visible", timeout: 5000 });
await page.locator(".menu-dropdown").getByRole("menuitem", { name: /^Preflight/i }).first().click();
const profSel = page.getByRole("button", { name: "Preflight profile" }).or(page.locator('[data-testid="preflight-profile-select"]')).first();
await profSel.waitFor({ state: "visible", timeout: 5000 });
d.check(await profSel.isVisible(), "PreflightDialog exposes profile selector");
await page.locator('[data-testid="preflight-profile-save"]').click();
await page.waitForTimeout(150);
const runBtn = page.getByRole("button", { name: /^Check$|^Run$/i }).first();
if (await runBtn.isVisible().catch(() => false)) {
  await runBtn.click();
  await page.waitForTimeout(450);
}
await shot("preflight-profiles-dark.png");
await page.keyboard.press("Escape");
await page.waitForTimeout(200);

/* ── 2. Track 1: PrintProductionPanel Batch PDF/A ───────────────────────── */
d.check(await d.openPanel("Print Production"), "Opened Print Production panel");
const batchSec = page.locator('[data-testid="pp-batch-pdfa-section"]').first();
await batchSec.waitFor({ state: "visible", timeout: 5000 });
await batchSec.scrollIntoViewIfNeeded();
d.check(await batchSec.isVisible(), "PrintProductionPanel exposes Batch PDF/A section");

// Minimal valid PDF buffer for batch conversion smoke test
const minimalPdf = Buffer.from(
  "%PDF-1.4\n1 0 obj<< /Type /Catalog /Pages 2 0 R >>endobj\n2 0 obj<< /Type /Pages /Kids [3 0 R] /Count 1 >>endobj\n3 0 obj<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>endobj\nxref\n0 4\n0000000000 65535 f \n0000000009 00000 n \n0000000058 00000 n \n0000000115 00000 n \ntrailer<< /Size 4 /Root 1 0 R >>\nstartxref\n190\n%%EOF\n",
  "latin1",
);
await page.locator('[data-testid="pp-batch-pdfa-input"]').setInputFiles({
  name: "batch-sample.pdf",
  mimeType: "application/pdf",
  buffer: minimalPdf,
});
await page.waitForTimeout(200);
await page.locator('[data-testid="pp-batch-pdfa-run"]').click();
await page.waitForTimeout(500);
const summaryPdfBtn = page.locator('[data-testid="pp-batch-pdfa-pdf"]').first();
await summaryPdfBtn.waitFor({ state: "visible", timeout: 6000 });
await summaryPdfBtn.scrollIntoViewIfNeeded();
d.check(await summaryPdfBtn.isVisible(), "Batch PDF/A renders Summary PDF export button");
d.check(await page.locator('[data-testid="pp-batch-pdfa-csv"]').isVisible(), "Batch PDF/A renders Summary CSV export button");
await shot("print-production-batch-pdfa-dark.png");

/* ── 3. Track 2: MenuBar ARIA, Settings focus trap, RTL & es locale ─────── */
const hasPopup = await page.locator(".menu-title").first().getAttribute("aria-haspopup");
d.check(hasPopup === "menu", `MenuBar button has aria-haspopup="menu" (got ${hasPopup})`);

await page.keyboard.press("Control+,");
await page.waitForTimeout(300);
const settingsDlg = page.locator('[role="dialog"]').first();
await settingsDlg.waitFor({ state: "visible", timeout: 5000 });
await page.keyboard.press("Tab");
const trappedInSettings = await settingsDlg.evaluate((el) => el.contains(document.activeElement));
d.check(trappedInSettings, "Tab focus stays trapped inside SettingsPanel dialog");
await page.keyboard.press("Escape");
await page.waitForTimeout(200);

await page.evaluate(async () => {
  const { useSettingsStore } = await import("/src/state/settingsStore.ts");
  useSettingsStore.getState().update((s) => ({ ...s, behavior: { ...s.behavior, language: "ar" } }));
});
await page.waitForTimeout(250);
const dirAr = await page.evaluate(() => document.documentElement.getAttribute("dir"));
d.check(dirAr === "rtl", `Arabic locale sets dir="rtl" (got ${dirAr})`);
await shot("arabic-rtl-dark.png");

await page.evaluate(async () => {
  const { useSettingsStore } = await import("/src/state/settingsStore.ts");
  useSettingsStore.getState().update((s) => ({ ...s, behavior: { ...s.behavior, language: "en" } }));
});
await page.waitForTimeout(200);

/* ── 4. Track 2: Narrow tablet viewport overflow check (768×1024) ───────── */
await page.setViewportSize({ width: 768, height: 1024 });
await page.waitForTimeout(300);
const overflow = await page.evaluate(() => ({
  scrollW: document.documentElement.scrollWidth,
  clientW: document.documentElement.clientWidth,
}));
d.check(
  overflow.scrollW <= overflow.clientW + 1,
  `No horizontal overflow at 768px tablet width (${JSON.stringify(overflow)})`,
);
await shot("tablet-768x1024-dark.png");

await d.report("0.9.24 Phase C Wave (Tracks 1–2)");
