/**
 * PROBE — the document tab strip is always there: closing the last document (or
 * opening the first) does not move the area below it.
 *
 * ⚠⚠ **RULE 81.** The owner, 2026-09-14: the tab bar should always be shown. With no document open, the centre placeholder group's header was
 * `display: none`, so the strip appeared and vanished with the first and last
 * document and everything below it jumped by the strip's height.
 *
 * ⚠ Measured: the top of the centre group's CONTENT with a document open, then
 * after closing it with its tab's ×. Controls: the document really closed (the
 * placeholder is showing), and the placeholder's own tab is hidden, so the strip
 * is empty rather than showing a nameless tab.
 *
 *   node --import tsx tools/canvas-drive/probe-tabstripstable.mjs   (see README.md)
 */
import { open } from "./drive.mjs";

const d = await open();
const { page } = d;
await page.waitForTimeout(1500);

/* The centre group: the one holding the document (or, later, the placeholder). */
const centre = () =>
  page.evaluate(() => {
    const groups = [...document.querySelectorAll(".dv-groupview")];
    const g = groups.find((x) => x.querySelector(".blank-tab")) ?? groups.find((x) => x.querySelector("canvas"));
    if (!g) return null;
    const strip = g.querySelector(".dv-tabs-and-actions-container");
    const content = g.querySelector(".dv-content-container");
    const blank = g.querySelector(".blank-tab")?.closest(".dv-tab");
    const sr = strip?.getBoundingClientRect();
    return {
      placeholder: !!g.querySelector(".blank-tab"),
      stripShown: !!strip && getComputedStyle(strip).display !== "none" && (sr?.height ?? 0) > 0,
      stripTop: sr ? Math.round(sr.top) : null,
      stripHeight: sr ? Math.round(sr.height) : null,
      stripBg: strip ? getComputedStyle(strip).backgroundColor : null,
      contentTop: content ? Math.round(content.getBoundingClientRect().top) : null,
      blankTabVisible: blank ? getComputedStyle(blank).visibility !== "hidden" : null,
    };
  });

const withDoc = await centre();
d.check(!!withDoc && !withDoc.placeholder && withDoc.stripShown, `fixture: a document is open with its tab strip (${JSON.stringify(withDoc)})`);

const docTab = page.locator(".dv-tab", { hasText: "sample.pdf" }).first();
d.check((await docTab.count()) === 1, "fixture: the document's tab is there");
await docTab.hover();
await docTab.locator(".dv-default-tab-action, [class*='action']").first().click().catch(async () => {
  await docTab.click({ button: "middle" });
});
await page.waitForTimeout(1200);
const dialogBtn = page.getByRole("button", { name: /^(Close without saving|Don.t save|Discard)/ }).first();
if (await dialogBtn.count()) {
  await dialogBtn.click();
  await page.waitForTimeout(800);
}
const noDoc = await centre();
d.check(!!noDoc && noDoc.placeholder, `THE CONTROL — the document really closed and the placeholder shows (${JSON.stringify(noDoc)})`);
d.check(noDoc?.stripShown === true, "⚠⚠⚠ with no document open the tab strip is STILL there");
d.check(noDoc?.stripHeight === withDoc?.stripHeight && noDoc?.stripBg === withDoc?.stripBg, `…at the same height and colour (${withDoc?.stripHeight}px ${withDoc?.stripBg} → ${noDoc?.stripHeight}px ${noDoc?.stripBg})`);
d.check(noDoc?.blankTabVisible === false, "…and empty: the placeholder's nameless tab is hidden");
d.check(noDoc?.contentTop !== null && noDoc?.contentTop === withDoc?.contentTop, `⚠⚠⚠ nothing below it moved: content top ${withDoc?.contentTop} with a document → ${noDoc?.contentTop} without`);

process.exit(await d.report("the tab strip stays when no document is open, so nothing below it moves"));
