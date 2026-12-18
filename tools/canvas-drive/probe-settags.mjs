/**
 * PROBE — **§1281-1301, the Sets panel's tags: add, reorder, remove.**
 *
 * ## ⚠⚠⚠ WHY THIS EXISTS: THE LIST COULD REMOVE AND NOT ADD
 *
 * `addTag` and `moveTag` were written in `engine/sets/tags.ts` and unit-tested
 * there — and measured 2026-09-03, **neither had a caller anywhere in the
 * product.** `SetsPanel.tsx` imported `enableAuto`, `removeTag` and `tagValues`
 * and not those two, so **a user could delete a tag they had no way to create or
 * reorder.** Found by the census in `docs/CAPABILITIES_WITHOUT_DOORS.md`, which
 * exists because this was the *fourth* capability-with-no-door in two days.
 *
 * ⚠⚠ **A green suite reported all of it as healthy, because a test IS a caller.**
 * The unit tests proved `addTag` refuses a duplicate name and `moveTag` reorders
 * correctly. Neither could ask whether anybody could reach them.
 *
 * ## ⚠⚠ THE ORACLE IS THE SHEET ROW, NOT THE TAG LIST
 *
 * Reordering the list and reading the list back proves the widget reorders. It
 * does **not** prove the reorder reached the product — and §1293's whole point
 * is that tag order is the order the values appear against each sheet. So the
 * reorder check reads the ROW's second line (`tagValues` joined with " · ") and
 * asserts *those* swapped. ⚠ A check that reads back the control it just
 * operated is the shape this repo keeps finding in its own probes.
 *
 *   node tools/canvas-drive/probe-settags.mjs   (see README.md for setup)
 */
import { open } from "./drive.mjs";
const d = await open();
const page = d.page;

const rows = page.locator(".pnl-tagrow");
const names = () => rows.locator(".pnl-tagname").allTextContents();
/** The sheet row's tag line — the product's own rendering of tag ORDER. */
const sheetTags = async () =>
  (await page.locator(".pnl-flag-page").first().textContent().catch(() => ""))?.trim() ?? "";
const offer = (label) => page.locator(".pnl-linkbtn", { hasText: new RegExp(`＋\\s*${label}$`) });

d.check(await d.openPanel("Sets"), "the Sets panel opened");
await page.waitForTimeout(800);
await page.locator("button", { hasText: /^Add$/ }).first().click();
await page.waitForTimeout(1200);
await page.locator("button.pnl-disclosure").first().click().catch(() => {});
await page.waitForTimeout(300);

/* ── the empty state, which is the control for everything below ──────────── */
d.check((await rows.count()) === 0, `a new Set starts with no tags (${await rows.count()})`);
d.check(
  (await page.locator(".pnl-linkbtn", { hasText: /＋/ }).count()) === 6,
  `…and all six standard tags are offered (${await page.locator(".pnl-linkbtn", { hasText: /＋/ }).count()})`,
);

/* ── ADD: the half that did not exist ────────────────────────────────────── */
await offer("Sheet Number").click();
await page.waitForTimeout(500);
d.check((await rows.count()) === 1, `⚠⚠ a standard tag can be ADDED — the half that had no door (${await rows.count()})`);
d.check((await names())[0] === "Sheet Number", `…and it is the one clicked (${(await names()).join(" · ")})`);
d.check(
  (await offer("Sheet Number").count()) === 0,
  "…and it stops being offered, so it cannot be added twice",
);

await offer("File Name").click();
await page.waitForTimeout(500);
d.check(
  JSON.stringify(await names()) === JSON.stringify(["Sheet Number", "File Name"]),
  `a second tag appends in order (${(await names()).join(" · ")})`,
);

/*
 * ⚠⚠ THE REAL ORACLE. Both of these derive a value with no user input —
 * `sheetNumber` from the page label, `fileName` from the entry — so the sheet
 * row now renders both, joined by " · ", IN TAG ORDER.
 */
const before = await sheetTags();
d.check(before.includes(" · "), `the sheet row shows both tag values (${JSON.stringify(before)})`);

/* ── REORDER: the other half that had no door ────────────────────────────── */
d.check(
  await rows.nth(0).locator(".pnl-tagbtn").first().isDisabled(),
  "the first tag cannot move earlier — the arrow is dimmed, not missing",
);
d.check(
  await rows.nth(1).locator(".pnl-tagbtn").nth(1).isDisabled(),
  "…and the last cannot move later",
);

await rows.nth(0).locator(".pnl-tagbtn").nth(1).click();
await page.waitForTimeout(500);
d.check(
  JSON.stringify(await names()) === JSON.stringify(["File Name", "Sheet Number"]),
  `⚠⚠ moveTag REORDERS the list — the second half that had no door (${(await names()).join(" · ")})`,
);
/*
 * ⚠⚠⚠ And the check that makes the one above mean something. Reading the list
 * back only proves the widget moved; §1293's point is that tag order is the
 * order the values appear against each SHEET.
 */
const after = await sheetTags();
d.check(
  after !== before && after.split(" · ").reverse().join(" · ") === before,
  `…and the SHEET ROW's values swapped with it (${JSON.stringify(before)} → ${JSON.stringify(after)})`,
);

/* ── a custom tag, §1282's "added or removed, as desired" ────────────────── */
await page.locator(".pnl-tagadd .pnl-input").fill("Zone");
await page.locator(".pnl-tagadd .pnl-linkbtn").click();
await page.waitForTimeout(500);
d.check((await rows.count()) === 3, `a CUSTOM tag can be added too (${await rows.count()})`);
d.check((await names()).includes("Zone"), `…named as typed (${(await names()).join(" · ")})`);
d.check(
  (await page.locator(".pnl-tagadd .pnl-input").inputValue()) === "",
  "…and the field clears, so a second tag does not inherit the first one's name",
);

/*
 * ⚠⚠ The REFUSAL is a check of its own. `addTag` returns the options unchanged
 * on a duplicate name, which from outside is indistinguishable from a dead
 * button — so the panel has to SAY so, and this proves it does.
 */
await page.locator(".pnl-tagadd .pnl-input").fill("Zone");
await page.locator(".pnl-tagadd .pnl-linkbtn").click();
await page.waitForTimeout(500);
const dup = (await page.locator(".pnl-note.err").first().textContent().catch(() => "")) ?? "";
d.check(/already in this Set/.test(dup), `a duplicate name is REFUSED OUT LOUD (${JSON.stringify(dup.trim())})`);
d.check((await rows.count()) === 3, `…and no second "Zone" was added (${await rows.count()})`);

/* ── REMOVE still works, and takes exactly one ───────────────────────────── */
const idx = (await names()).indexOf("File Name");
await rows.nth(idx).locator(".pnl-tagbtn").last().click();
await page.waitForTimeout(500);
d.check((await rows.count()) === 2, `remove drops exactly one (${await rows.count()})`);
d.check(
  JSON.stringify(await names()) === JSON.stringify(["Sheet Number", "Zone"]),
  `…and the SURVIVORS are the other two, in order (${(await names()).join(" · ")})`,
);

d.check(!(await d.error()), `no error banner (${await d.error()})`);
process.exit(await d.report("Sets tags — add, reorder, remove (§1281-1301)"));
