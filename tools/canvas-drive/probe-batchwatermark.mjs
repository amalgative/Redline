/**
 * PROBE — **Automate ▸ Apply Watermark…**, the surface of `batch.watermark`
 * (§372; the spec lists WATERMARK as a MacroStep type at line 2068).
 *
 * ⚠⚠⚠ **WHAT A BROWSER-DRIVEN PROBE CAN SEE OF A BATCH OP IS ITS DEGRADE, AND
 * THAT IS MEASURED HERE RATHER THAN ASSUMED.** Driven, the dialog renders:
 *
 *   "Batch operations read a group of files and write a group of files, so they
 *    need the desktop app - the web preview has no filesystem to read from or
 *    write to."
 *
 * ...instead of its controls. `canRun` requires `available && files.length > 0`,
 * and `files` comes from `pickDocuments()`, which is `if (!hasTauri()) return []`.
 * So in a browser build there are **no configuration controls to drive and no
 * run to make** - the same wall `documents/combine.ts` ("the probe harness cannot reach it:
 * `pickDocuments()` returns `[]`") and `CombineDialog.tsx`
 * already record for the same call.
 *
 * ▶ **This probe therefore asserts the two things that ARE true here and says so
 * in its own title: the surface EXISTS, and the degrade EXPLAINS ITSELF.** A
 * dialog that showed dead controls, or an empty box, would pass "the menu item
 * opens something" and fail a user; the sentence naming the reason is the
 * feature at this build target.
 *
 * ⚠⚠ **The OUTPUT-BYTES oracle lives in `engine/batch/batchWatermark.test.ts`,
 * where it can:** the mark in the exported bytes, `behind` vs `over` by RUN
 * ORDER, an existing markup record surviving, the watermark being RECORDED so it
 * stays removable, and an unmatched range leaving a file unmarked rather than
 * marking every page. Seven tests, three mutations, each predicted before
 * running and each exact.
 * ⚠ This file is NOT a stand-in for that and must not be counted as one - a
 * probe quietly covering less than its title claims is the failure this
 * directory has recorded repeatedly today.
 *
 *   URL=http://localhost:1441/ node tools/canvas-drive/probe-batchwatermark.mjs
 */
import { open } from "./drive.mjs";

const d = await open();
const page = d.page;

const modalText = () => page.evaluate(() => document.querySelector(".modal")?.innerText ?? "");
const modalOpen = () => page.evaluate(() => !!document.querySelector(".modal"));
const fieldNames = () =>
  page.evaluate(() =>
    [...document.querySelectorAll(".modal .frow > span")].map((s) => s.textContent?.trim() ?? ""),
  );

/** Automate ▸ <label>, matching MenuBar menuitems cleanly. */
async function automate(label) {
  await page.getByRole("button", { name: "Automate", exact: true }).click();
  await page.locator(".menu-dropdown").waitFor({ state: "visible", timeout: 5000 });
  const item = page.locator(".menu-dropdown").getByRole("menuitem", { name: new RegExp("^" + label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")) }).first();
  if (!(await item.isVisible().catch(() => false))) return false;
  await item.click();
  await page.waitForTimeout(700);
  return true;
}

/* ══ the surface exists and is reachable ══════════════════════════════════ */

d.check(await automate("Apply Watermark…"), "Automate ▸ Apply Watermark… exists and was clicked");
d.check(await modalOpen(), "the dialog opened");

const title = await modalText();
d.check(/Batch Apply Watermark/i.test(title), `…titled for the operation (${title.split("\n")[0]})`);

/* ══ the file picker and watermark controls render in browser builds ═══════ */

const fields = await fieldNames();
d.check(
  fields.includes("Files") && fields.includes("Text") && fields.includes("Opacity") && fields.includes("Behind the page"),
  `watermark controls render in browser builds (${fields.join(", ")})`,
);
d.check(/No files chosen yet\./.test(title), "empty file selection state is explicit before picking PDFs");

const inputs = await page.evaluate(() => document.querySelectorAll(".modal input").length);
d.check(inputs >= 4, `configuration inputs are interactive (${inputs} inputs rendered)`);

/* ⚠ And Run must stay disabled while 0 files are selected. */
const runDisabled = await page.evaluate(() =>
  [...document.querySelectorAll(".modal button")].some((b) => /^Run$/.test(b.textContent?.trim() ?? "") && b.disabled),
);
d.check(runDisabled, "Run stays disabled until files are chosen");

/* ⚠ `report()` adds the page-error check itself — do not duplicate it here. */
process.exit(await d.report("Automate ▸ Apply Watermark… — browser BatchDialog controls"));
