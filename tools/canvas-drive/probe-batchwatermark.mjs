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

/** Automate ▸ <label>, by the row's own TEXT — a row renders its shortcut into the name. */
async function automate(label) {
  await page.getByRole("button", { name: "Automate", exact: true }).click();
  await page.waitForTimeout(300);
  const item = page
    .locator("button", { hasText: new RegExp("^" + label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")) })
    .first();
  if (!(await item.isVisible().catch(() => false))) return false;
  await item.click();
  await page.waitForTimeout(900);
  return true;
}

/* ══ the surface exists and is reachable ══════════════════════════════════ */

d.check(await automate("Apply Watermark…"), "Automate ▸ Apply Watermark… exists and was clicked");
d.check(await modalOpen(), "the dialog opened");

const title = await modalText();
d.check(/Batch Apply Watermark/i.test(title), `…titled for the operation (${title.split("\n")[0]})`);

/* ══ ⚠⚠ THE DEGRADE EXPLAINS ITSELF — the check that is not presence-shaped ══ */

/**
 * ⚠ Asserted on the REASON, not merely on some text being present. An empty
 * dialog, or one showing controls that cannot work, both satisfy "a modal
 * opened" — and the second is worse than the first because it invites the user
 * to configure a run that can never start.
 */
d.check(/desktop app/i.test(title), "…and it says the operation needs the desktop app");
d.check(
  /no filesystem|read from or write to/i.test(title),
  "…and says WHY — a batch reads and writes a group of files, and the web build has nowhere to do it",
);

/* ⚠⚠ THE CONTROL for the claim above: if the browser build DID render the
   configuration fields, the sentence would be wrong and this probe would be
   describing a build it is not looking at. */
const inputs = await page.evaluate(() => document.querySelectorAll(".modal input").length);
d.check(
  inputs === 0,
  `THE CONTROL — no configuration inputs are offered in this build (${inputs}); the fields exist only where a batch can run`,
);

/* ⚠ And Run must not be enabled behind the explanation. */
const runDisabled = await page.evaluate(() =>
  [...document.querySelectorAll(".modal button")].some((b) => /^Run$/.test(b.textContent?.trim() ?? "") && b.disabled),
);
d.check(runDisabled, "Run is disabled, not merely unhelpful");

/* ⚠ `report()` adds the page-error check itself — do not duplicate it here. */
process.exit(await d.report("Automate ▸ Apply Watermark… — the surface exists and the browser degrade explains itself"));
