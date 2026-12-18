/**
 * PROBE — multi-select in the Pages panel, and the commands scoping to it.
 *
 * ⚠⚠ **The panel had no selection at all**, so §1875-1905's commands — every one
 * of which says *selected* pages — acted on the current page while wearing a
 * plural name. That includes Cut Pages and Copy Pages as they shipped earlier
 * the same day.
 *
 * ⚠ The checks that matter are the ones that fail SILENTLY:
 *   - a selection surviving a page mutation and then naming DIFFERENT sheets
 *     (which is why it is held as page ids, not indices), and
 *   - a right-click OUTSIDE the selection acting on the selection anyway, which
 *     deletes sheets the user was not looking at.
 *
 * ⚠ Driven on `multipage.pdf` — 16 sheets, each a distinct hue with a `SHEET n`
 * legend, so a check can say WHICH sheets it is holding rather than how many.
 *
 * ⚠ `ContextMenu` binds `onPointerDown` and no `onClick`; `choose()` presses a
 * real mouse button and scrolls the item into its popup first (rule 24).
 *
 *   node tools/canvas-drive/probe-pageselect.mjs      (see README.md for setup)
 */
import { open } from "./drive.mjs";

const d = await open({ sample: "multipage.pdf" });

const menuItems = () =>
  d.page.evaluate(() =>
    [...document.querySelectorAll('[role="menu"].context-menu [role="menuitem"]')].map((el) => ({
      label: el.innerText.trim(),
      off: el.getAttribute("aria-disabled") === "true" || el.className.includes("disabled"),
    })),
  );

async function choose(label) {
  const at = await d.page.evaluate((want) => {
    const el = [...document.querySelectorAll('[role="menu"].context-menu [role="menuitem"]')].find(
      (b) => b.innerText.trim() === want,
    );
    if (!el) return null;
    el.scrollIntoView({ block: "nearest" });
    const r = el.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    const hit = document.elementFromPoint(cx, cy);
    return { x: cx, y: cy, onTarget: el === hit || el.contains(hit) };
  }, label);
  if (!at || !at.onTarget) return false;
  await d.page.mouse.click(at.x, at.y);
  await d.page.waitForTimeout(1200);
  return true;
}

/**
 * Centre of the thumbnail for 1-based page `n`, **verified to be the thing at
 * that point**.
 *
 * ⚠⚠ **A row can be in the DOM and outside the panel's CLIP.** Measured: with
 * the Pages panel sharing the dock with the Markups List, page 5's
 * `getBoundingClientRect()` reported y=860 while the panel ends far above that
 * — `elementFromPoint` there returned `mk-scroll`, the Markups List's scroller.
 * The click landed on another panel entirely, so the Shift-click "did nothing"
 * and the feature looked broken. A dispatched `shiftKey` click on the same
 * element selected 3-5 correctly, which is what separated the handler from the
 * aim. **Rule 24: off-screen is not occluded** — and a rect is only a place to
 * click once something has confirmed what is painted there.
 */
async function thumbAt(n) {
  await d.page.evaluate(() => {
    const sc = document.querySelector(".pages-panel");
    if (sc && sc.scrollTop !== 0) sc.scrollTop = 0;
  });
  await d.page.waitForTimeout(250);
  for (let i = 0; i < 24; i++) {
    const at = await d.page.evaluate((page) => {
      const b = document.querySelector(`[title="Page ${page}"]`);
      if (!b) return null;
      b.scrollIntoView({ block: "nearest" });
      const r = b.getBoundingClientRect();
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      const hit = document.elementFromPoint(cx, cy);
      return { x: cx, y: cy, onTarget: !!hit && (b === hit || b.contains(hit)) };
    }, n);
    if (at && at.onTarget) {
      await d.page.waitForTimeout(300);
      return at;
    }
    const more = await d.page.evaluate(() => {
      const sc = document.querySelector(".pages-panel");
      if (!sc) return false;
      const before = sc.scrollTop;
      sc.scrollTop = before + sc.clientHeight * 0.6;
      return sc.scrollTop !== before;
    });
    if (!more) return null;
    await d.page.waitForTimeout(250);
  }
  return null;
}

/**
 * Which pages are SELECTED, by their 1-based page number.
 *
 * ⚠ Read from the `selected` class — the same thing the user sees — not from a
 * store hook (rule 4). ⚠ And keyed on each row's `title`, not on its position
 * among the rendered rows.
 *
 * ⚠⚠ **It SWEEPS THE WHOLE LIST, and it has to.** Measured: the virtualizer
 * renders **8 of the fixture's 16 rows** at a time, so pages 2 and 10 are never
 * in the DOM together — a single-shot read reported a selection of `[2,3,10]` as
 * `[3,10]` purely because page 2 had scrolled out, and the probe blamed
 * Ctrl-click. **A DOM oracle over a virtualized list measures the viewport, not
 * the state.**
 */
async function selected() {
  await d.page.evaluate(() => {
    const sc = document.querySelector(".pages-panel");
    if (sc) sc.scrollTop = 0;
  });
  await d.page.waitForTimeout(200);
  const found = new Set();
  for (let step = 0; step < 24; step++) {
    for (const n of await d.page.evaluate(() =>
      [...document.querySelectorAll(".page-thumb-row.selected")]
        .map((b) => Number((b.getAttribute("title") || "").replace("Page ", "")))
        .filter((x) => Number.isFinite(x)),
    )) {
      found.add(n);
    }
    const more = await d.page.evaluate(() => {
      const sc = document.querySelector(".pages-panel");
      if (!sc) return false;
      const before = sc.scrollTop;
      sc.scrollTop = before + sc.clientHeight * 0.8;
      return sc.scrollTop !== before;
    });
    if (!more) break;
    await d.page.waitForTimeout(200);
  }
  return [...found].sort((a, b) => a - b);
}

/** The page count the app reports. */
const total = async () => {
  const t = await d.text();
  const m = t.match(/Page\s+\d+\s*\/\s*(\d+)/i);
  return m ? Number(m[1]) : null;
};

/**
 * Click page `n` (1-based) with modifier keys held.
 *
 * ⚠⚠ **`page.mouse.click()` HAS NO `modifiers` OPTION** — that belongs to
 * `locator.click()`. Passing one is silently ignored, so the first version of
 * this probe issued plain clicks and reported Shift and Ctrl selection as
 * broken while the feature worked. The keys are held explicitly.
 *
 * ⚠⚠⚠ **AND THE ADD-TO-SELECTION MODIFIER IS NOT `Control` ON macOS — IT IS
 * `Meta`, BECAUSE Ctrl+CLICK IS THE SECONDARY CLICK THERE.** Holding Control
 * and clicking opens a context menu instead of extending the selection, so this
 * probe reported "the add-to-selection modifier adds a non-adjacent page" as broken on a Mac while the
 * product was right: `PagesPanel` reads `e.ctrlKey || e.metaKey` and accepts
 * both. **The instrument was platform-specific and the product was not.**
 */
const ADD = process.platform === "darwin" ? "Meta" : "Control";
async function clickPage(n, mods = []) {
  const at = await thumbAt(n);
  if (!at) return false;
  for (const m of mods) await d.page.keyboard.down(m);
  await d.page.mouse.click(at.x, at.y);
  for (const m of mods) await d.page.keyboard.up(m);
  await d.page.waitForTimeout(500);
  return true;
}

async function rightClickPage(n) {
  const at = await thumbAt(n);
  if (!at) return false;
  for (let tries = 0; tries < 3; tries++) {
    await d.page.mouse.click(at.x, at.y, { button: "right" });
    await d.page.waitForTimeout(700);
    /**
     * ⚠⚠ Asserted OPEN, and retried. `ContextMenu` closes on scroll, and
     * reaching a page far down the virtualized list means scrolling right
     * before the click — a trailing scroll event closed the menu and the probe
     * read the EMPTY result as the command being unscoped, on exactly the pages
     * that needed paging to reach and no others.
     */
    const open = await d.page.evaluate(
      () => !!document.querySelector('[role="menu"].context-menu [role="menuitem"]'),
    );
    if (open) return true;
  }
  return false;
}

/* ── the gestures ────────────────────────────────────────────────────────── */

d.check(await d.openPanel("Pages"), "the Pages panel opened");
d.check((await total()) === 16, "the 16-sheet fixture opened");

d.check(await clickPage(2), "clicked page 2");
d.check(JSON.stringify(await selected()) === "[2]", `a plain click selects one page (${JSON.stringify(await selected())})`);

d.check(await clickPage(5, ["Shift"]), "Shift-clicked page 5");
d.check(
  JSON.stringify(await selected()) === "[2,3,4,5]",
  `Shift extends the range from the anchor (${JSON.stringify(await selected())})`,
);

/**
 * ⚠⚠ The anchor must NOT move. If it did, this second Shift-click would range
 * from page 5 and leave 3-5 selected instead of 2-3 — a range creeping from
 * wherever the last one ended rather than from where the user started it.
 */
d.check(await clickPage(3, ["Shift"]), "Shift-clicked page 3");
d.check(
  JSON.stringify(await selected()) === "[2,3]",
  `…and a second Shift re-ranges from the SAME anchor (${JSON.stringify(await selected())})`,
);

d.check(await clickPage(10, [ADD]), `${ADD}-clicked page 10`);
d.check(
  JSON.stringify(await selected()) === "[2,3,10]",
  `Ctrl adds a non-adjacent page (${JSON.stringify(await selected())})`,
);
d.check(await clickPage(10, [ADD]), `${ADD}-clicked page 10 again`);
d.check(JSON.stringify(await selected()) === "[2,3]", "…and it toggles back off");

/* ── ⚠⚠ the file-manager rule ────────────────────────────────────────────── */

/**
 * ⚠⚠ Right-clicking a sheet OUTSIDE the selection must act on THAT sheet. The
 * other way round, a user right-clicks a page away from a forgotten selection,
 * chooses Delete, and loses sheets they were not looking at.
 *
 * ⚠⚠ **What this section can and cannot measure, mutation-proved.** The panel
 * RE-SELECTS the clicked page before opening the menu, so `commandScope`'s
 * "outside the selection" branch is unreachable from a pointer: inverting it to
 * `idx.length ? idx : [page]` leaves this whole probe **passing**. The check
 * with teeth is *"the selection moved to the page that was clicked"* — removing
 * the re-select fails exactly that one. `pageSelection.test.ts` is what guards
 * `commandScope` itself. Rule 12.
 */
d.check(await rightClickPage(12), "right-clicked page 12, outside the selection");
let items = await menuItems();
d.check(
  items.some((i) => i.label === "Delete Page…"),
  `the menu is scoped to ONE page (${items.find((i) => /^Delete/.test(i.label))?.label})`,
);
d.check(
  !items.some((i) => /Delete \d+ Pages?/.test(i.label)),
  "…and does NOT offer to delete the selection",
);
// ⚠ Escape FIRST: `selected()` sweeps by scrolling, and scrolling closes the
// menu anyway — closing it deliberately keeps the two reads independent.
await d.page.keyboard.press("Escape");
await d.page.waitForTimeout(300);
d.check(JSON.stringify(await selected()) === "[12]", "…and the selection moved to the page that was clicked");

/* ── a command acting on a real selection ────────────────────────────────── */

await clickPage(2);
await clickPage(4, ["Shift"]);
d.check(JSON.stringify(await selected()) === "[2,3,4]", "selected pages 2-4");

d.check(await rightClickPage(3), "right-clicked page 3, inside the selection");
items = await menuItems();
/**
 * ⚠ The label names the COUNT. "Cut Pages" meaning one sheet or eleven
 * depending on invisible state is what makes a menu untrustworthy — and it is
 * what these commands did before there was a selection to read.
 */
d.check(
  items.some((i) => i.label === "Copy 3 Pages"),
  `the menu is scoped to the selection (${items.find((i) => /^Copy/.test(i.label))?.label})`,
);
d.check(
  items.some((i) => i.label === "Delete 3 Pages…"),
  `…and so is Delete (${items.find((i) => /^Delete/.test(i.label))?.label})`,
);

d.check(await choose("Delete 3 Pages…"), "Delete 3 Pages… was chosen");
const after = await total();
d.check(after === 13, `THREE sheets left the document, not one (16 → ${after})`);

await d.page.keyboard.press("Control+z");
await d.page.waitForTimeout(1500);
d.check((await total()) === 16, "undo brought all three back");

/* ── ⚠⚠ the selection still names the SAME SHEETS after a mutation ───────── */

/**
 * ⚠⚠ **The property the whole design rests on.** A selection held as INDICES
 * would still read `[5,6,7]` after the sheets below it shifted — valid numbers
 * naming DIFFERENT sheets — and the next command would take the wrong ones with
 * no error at all. Held as page ids, the highlight follows the sheets.
 *
 * ⚠ The mutation is made from INSIDE the selection on purpose. Right-clicking a
 * page outside it re-selects that page (the file-manager rule, checked above),
 * so a delete aimed there would empty the selection and prove nothing about
 * whether ids track. Inserting a blank before page 6 leaves the selection alone
 * and pushes two of its three sheets down one: 5,6,7 → 5,7,8.
 */
await clickPage(5);
await clickPage(7, ["Shift"]);
d.check(JSON.stringify(await selected()) === "[5,6,7]", `selected pages 5-7 (${JSON.stringify(await selected())})`);

d.check(await rightClickPage(6), "right-clicked page 6, inside the selection");
const insMenu = d.page.locator('[role="menu"].context-menu [role="menuitem"]', { hasText: /^Insert Blank Page\b/ }).first();
await insMenu.hover();
await d.page.waitForTimeout(300);
const beforeItem = d.page.locator('[role="menu"].context-menu [role="menuitem"]', { hasText: /^Before Page$/ }).first();
const choseInsert = (await beforeItem.count()) > 0;
if (choseInsert) {
  await beforeItem.click();
  await d.page.waitForTimeout(1200);
}
d.check(choseInsert, "inserted a blank sheet above page 6");
d.check((await total()) === 17, `the document gained a sheet (16 → ${await total()})`);
d.check(
  JSON.stringify(await selected()) === "[5,7,8]",
  `…and the SAME three sheets are still selected, now at 5,7,8 (${JSON.stringify(await selected())})`,
);
await d.page.keyboard.press("Control+z");
await d.page.waitForTimeout(1500);

/* ── select all, and clear ───────────────────────────────────────────────── */

await d.page.locator('[aria-label="Pages menu"]').first().click();
await d.page.waitForTimeout(600);
d.check(await choose("Select all pages"), "Select all pages was chosen");
d.check((await selected()).length === 16, `every sheet is selected (${(await selected()).length})`);

await d.page.locator('[aria-label="Pages menu"]').first().click();
await d.page.waitForTimeout(600);
items = await menuItems();
/**
 * ⚠ THE CONTROL. With every page selected, Cut and Delete would empty the
 * document — `DeletePagesCommand` refuses that, so an enabled item here would
 * appear to work and do nothing.
 */
d.check(
  items.find((i) => /^Delete/.test(i.label))?.off === true,
  `Delete is DISABLED when the selection is every page (${items.find((i) => /^Delete/.test(i.label))?.label})`,
);
d.check(await choose("Clear page selection"), "Clear page selection was chosen");
d.check((await selected()).length === 0, "nothing is selected");

d.check((await d.error()) === "", `no error banner (${await d.error()})`);

process.exit(await d.report("pages panel — multi-select, and the commands scoping to it"));
