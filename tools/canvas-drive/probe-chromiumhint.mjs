/**
 * PROBE — a browser without real file access is pointed to Chromium: on the start
 * screen, and ONCE after a save that could only be a download. A browser with the
 * native pickers is told nothing.
 *
 * ⚠⚠ **RULE 81.** The wording chosen on 2026-09-14: *"Use a Chromium browser for
 * the best experience."* `browserFiles.ts` decides who is told.
 *
 * ⚠ Both halves run in Chromium. `drive.mjs` deletes the native pickers before
 * every probe, so the first half IS the Firefox/Safari case; the second half puts
 * pickers back (fakes, in a later init script) and reloads — the Chromium case.
 * What it cannot see: a real Firefox or Safari, where the same feature detection
 * decides.
 *
 *   node tools/canvas-drive/probe-chromiumhint.mjs   (see README.md for setup)
 */
import { open } from "./drive.mjs";

const HINT = "Use a Chromium browser for the best experience.";

const d = await open();
const { page } = d;

/* ── no native pickers (the Firefox / Safari case) ───────────────────────── */

await page.reload({ waitUntil: "domcontentloaded" });
await page.waitForTimeout(3000);
const hintLine = page.locator(".start-browser-hint").first();
d.check((await page.getByRole("button", { name: /^New PDF/ }).count()) > 0, "fixture: the start screen is showing");
d.check((await hintLine.count()) === 1 && (await hintLine.isVisible()), "⚠⚠ the start screen shows the Chromium hint");
d.check(((await hintLine.textContent()) ?? "").trim() === HINT, `…in the owner's words — got ${JSON.stringify(await hintLine.textContent())}`);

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

async function chooseMenu(top, label) {
  await page.getByRole("button", { name: top, exact: true }).click();
  await page.waitForTimeout(300);
  const item = page.getByRole("menuitem", { name: label }).first();
  if (!(await item.count())) {
    await page.keyboard.press("Escape");
    return false;
  }
  await item.click();
  await page.waitForTimeout(800);
  return true;
}
const notice = () => page.evaluate(async () => (await import("/src/state/store.ts")).useAppStore.getState().notice);

/* A document to save: New PDF. */
await page.getByRole("button", { name: /^New PDF/ }).first().click();
await page.waitForTimeout(800);
await page.getByRole("button", { name: "Create", exact: true }).first().click();
await page.waitForTimeout(3000);

d.check(await chooseMenu("File", /^Save As/), "File ▸ Save As… resolved");
await page.waitForTimeout(3500);
const downloads = await page.evaluate(() => window.__downloads);
d.check(downloads.length === 1, `fixture: that save was a DOWNLOAD (${JSON.stringify(downloads)})`);
const first = await notice();
d.check(first === `Saved as a download. ${HINT}`, `⚠⚠⚠ the first download save points to Chromium — got ${JSON.stringify(first)}`);

await page.evaluate(async () => (await import("/src/state/store.ts")).useAppStore.getState().setNotice(null));
d.check(await chooseMenu("File", /^Save As/), "File ▸ Save As… again");
await page.waitForTimeout(3500);
const second = await notice();
d.check((await page.evaluate(() => window.__downloads.length)) === 2, "fixture: the second save was a download too");
d.check(second !== `Saved as a download. ${HINT}`, `⚠⚠ …and is NOT told again — got ${JSON.stringify(second)}`);

/* ── native pickers present (the Chromium case) ──────────────────────────── */

await page.addInitScript(() => {
  window.showOpenFilePicker = async () => [];
  window.showSaveFilePicker = async () => {
    throw new DOMException("cancelled", "AbortError");
  };
});
await page.reload({ waitUntil: "domcontentloaded" });
await page.waitForTimeout(3000);
const native = await page.evaluate(async () => (await import("/src/ipc/browserFiles.ts")).nativeFilesAvailable());
d.check(native === true, "fixture: after the reload this page has native pickers");
d.check((await page.getByRole("button", { name: /^New PDF/ }).count()) > 0, "fixture: the start screen is showing again");
d.check((await page.locator(".start-browser-hint").count()) === 0, "⚠⚠⚠ a browser WITH native pickers is not told to use Chromium");

process.exit(await d.report("Firefox/Safari-like browsers are pointed to Chromium once; Chromium is not"));
