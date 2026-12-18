/**
 * PROBE — a document calibrated ONLY by a Viewport region keeps that scale when it
 * is saved and reopened.
 *
 * ⚠⚠ **RULE 81, and a 0.7.2 B blocker.** Traced in code 2026-09-16 (Linux session):
 * a Viewport region can be created on a sheet with no document or page scale —
 * `calibrationStore.addRegion` never touches `default` or `pages` — and the save
 * payload carries the region, and `readCalibration` reads it back. But `App.tsx`
 * restored a saved calibration only when `default` or `pages` was set, so a
 * regions-only document reopened UNCALIBRATED: every measurement in the region
 * silently back to points. The work was in the saved file, never read back.
 *
 * ## The oracle
 *
 * ⚠ A MEASUREMENT, read off the Markups List before and after — not the store. A
 * 140-point Length inside a region where 140 points = 100 ft reads 100 ft only while
 * that region's scale exists; uncalibrated it reads points. The same row, the same
 * markup, the same numbers either side of the reopen.
 *
 * ⚠ The control: the value BEFORE the save must already be 100 ft, or the reopen
 * check could "pass" against a calibration that never worked.
 *
 *   node tools/canvas-drive/probe-regionreopen.mjs   (see README.md for setup)
 */
import { open, PAGE } from "./drive.mjs";

const d = await open({ measurementColumn: true });
const { page } = d;
await page.waitForTimeout(1200);

async function chooseMenu(top, label) {
  await page.getByRole("button", { name: top, exact: true }).click();
  await page.waitForTimeout(300);
  const item = page.getByRole("menuitem", { name: label }).first();
  if (!(await item.count())) {
    await page.keyboard.press("Escape");
    return false;
  }
  await item.click();
  await page.waitForTimeout(600);
  return true;
}

/** The measurement cell of the first Length row, as displayed. */
const lengthCell = async () => {
  const rows = await page.locator("tbody tr").allInnerTexts();
  const row = rows.find((r) => /Length/.test(r)) ?? "";
  return { row: row.replace(/\s+/g, " ").slice(0, 110), feet: /(\d+)'-(\d+)"/.exec(row), pt: /([\d.]+)\s*pt\b/.exec(row) };
};

/* ── a region scale, and nothing else ─────────────────────────────────────── */

d.check(await d.arm("Region Scale"), "the Region Scale tool armed");
await d.dragCanonical(300, 640, 520, 560, { size: PAGE }); // phase 1: the region
await page.waitForTimeout(700);
await d.dragCanonical(320, 600, 460, 600, { size: PAGE }); // phase 2: 140 pt inside it
await page.waitForTimeout(900);
const feet = page.getByLabel("Feet");
d.check((await feet.count()) > 0, "the region's calibration dialog asks for a real distance");
await feet.fill("100");
await page.getByRole("button", { name: "Set scale", exact: true }).click();
await page.waitForTimeout(1000);
const scaleText = await page.evaluate(() => document.querySelector('[title^="Page scale"]')?.textContent?.trim() ?? "");
d.check(
  /Uncalibrated/i.test(scaleText),
  `⚠ PRECONDITION — the PAGE itself stays uncalibrated, so this is a regions-ONLY document (${JSON.stringify(scaleText)})`,
);

/* ── a Length inside the region: 140 pt = 100 ft ──────────────────────────── */

d.check(await d.arm("Length"), "the Length tool armed");
await d.dragCanonical(330, 580, 470, 580, { size: PAGE });
await page.waitForTimeout(1200);
const before = await lengthCell();
d.check(
  !!before.feet && Number(before.feet[1]) === 100,
  `⚠ CONTROL — before saving, the Length inside the region reads 100 ft (${JSON.stringify(before.row)})`,
);

/* ── Save As, then reopen from Open Recent ───────────────────────────────── */

await page.evaluate(() => {
  window.__downloads = [];
  const realClick = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () {
    if (this.download) {
      window.__downloads.push(this.download);
      return;
    }
    return realClick.apply(this, arguments);
  };
});
d.check(await chooseMenu("File", /^Save As/), "File ▸ Save As… resolved");
await page.waitForTimeout(4500);
const downloads = await page.evaluate(() => window.__downloads);
d.check(downloads.length === 1, `the save produced one download (${JSON.stringify(downloads)})`);

if (downloads.length === 1) {
  await page.getByRole("button", { name: "File", exact: true }).click();
  await page.waitForTimeout(300);
  await page
    .locator(".menu-parent")
    .filter({ has: page.locator(".menu-label", { hasText: /^Open Recent$/ }) })
    .first()
    .hover();
  await page.waitForTimeout(350);
  await page
    .locator(".menu-submenu .menu-item")
    .filter({ has: page.locator(".menu-label", { hasText: downloads[0] }) })
    .first()
    .click();
  await page.waitForTimeout(3500);
}
/* ⚠ Headless Chromium has no real file access, so a browser Save As ends with the
   notice "Saved as a download. Use a Chromium browser…" — information, not a
   failure. Anything ELSE in that slot fails. (The first run counted the notice.) */
const reopenError = (await d.error()).replace(/^Saved as a download\..*$/s, "");
d.check(reopenError === "", `the reopen raised no error (${JSON.stringify(await d.error())})`);

const after = await lengthCell();
d.check(
  !!after.feet && Number(after.feet[1]) === 100,
  `⚠⚠⚠ REOPENED, the same Length still reads 100 ft — the region's scale came back with the document, ` +
    `not points (${JSON.stringify(after.row)})`,
);

d.check(d.pageErrors.length === 0, `no page errors (${d.pageErrors.length})`);
process.exit(await d.report("a regions-only calibration survives save and reopen"));
