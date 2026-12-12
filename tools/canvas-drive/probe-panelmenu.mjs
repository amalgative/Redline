/**
 * PROBE — the PANEL BACKGROUND menu: right-clicking the space around the rows.
 *
 * ⚠⚠ **A source guard cannot finish this one either**, and this feature has a
 * failure mode `probe-contextmenu.mjs` does not cover: `contextmenu` BUBBLES, so
 * a row's menu and the panel's can both open on one right-click and the second
 * paints over the first. `panelMenu.test.ts` asserts the `defaultPrevented`
 * predicate in isolation; only a real right-click on a real row proves the row
 * handler actually sets it.
 *
 * ⚠ The other half is that the menu must be reachable where it MATTERS — an
 * empty panel, which is the state that has no row to right-click at all. Both
 * halves are driven below, on Spaces (starts empty) and Layers (starts with one
 * row, so its background is the strip beneath).
 *
 *   node tools/canvas-drive/probe-panelmenu.mjs      (see README.md for setup)
 */
import { open } from "./drive.mjs";

const d = await open();

/** The portaled menu's items, or [] when no menu is up. */
const menuItems = () =>
  d.page.evaluate(() => {
    const pop = document.querySelector(".uisel-popup");
    if (!pop) return [];
    return [...pop.querySelectorAll("[role=menuitem]")].map((b) => b.innerText.trim()).filter(Boolean);
  });

/** How many menus are open. ⚠ The number that matters is 1, not "more than 0". */
const menuCount = () => d.page.evaluate(() => document.querySelectorAll(".uisel-popup").length);

/**
 * Choose an item by label with a REAL mouse press.
 *
 * ⚠ Items are `div[role=menuitem]` with `onPointerDown` and no `onClick`, so a
 * scripted `.click()` does nothing — the trap that made the first version of
 * `probe-contextmenu.mjs` pass vacuously.
 */
async function chooseItem(label) {
  const box = await d.page.evaluate((want) => {
    const pop = document.querySelector(".uisel-popup");
    const el = [...(pop?.querySelectorAll("[role=menuitem]") ?? [])].find((b) => b.innerText.trim() === want);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }, label);
  if (!box) return false;
  await d.page.mouse.click(box.x, box.y);
  await d.page.waitForTimeout(1000);
  return true;
}

/**
 * Right-click a point inside `selector` that no CHILD occupies — the background.
 *
 * ⚠⚠ Clicking the element's centre is not good enough and would have made this
 * probe a liar: on a panel that has rows, the centre of the body IS a row, so a
 * "background" check there would really be re-testing the row menu. This walks
 * down from the bottom edge until it finds a y where `elementFromPoint` is the
 * container itself (or a non-interactive child of it).
 */
async function rightClickBackground(selector) {
  const pt = await d.page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const x = r.left + r.width / 2;
    for (let y = r.bottom - 6; y > r.top + 4; y -= 6) {
      const hit = document.elementFromPoint(x, y);
      if (!hit || !el.contains(hit)) continue;
      // Anything that is itself clickable would answer the right-click first.
      if (hit === el || (!hit.closest("button") && !hit.closest("[role=menuitem]"))) {
        return { x, y };
      }
    }
    return null;
  }, selector);
  if (!pt) return false;
  await d.page.mouse.click(pt.x, pt.y, { button: "right" });
  await d.page.waitForTimeout(600);
  return true;
}

const escape = async () => {
  await d.page.keyboard.press("Escape");
  await d.page.waitForTimeout(300);
};

/* ── Spaces: a panel that starts EMPTY ───────────────────────────────────── */

d.check(await d.openPanel("Spaces"), "the Spaces panel opened");
d.check(
  (await d.page.locator(".pnl-flag-row").count()) === 0,
  "…with no Spaces yet — the state that has no row to right-click",
);

d.check(await rightClickBackground(".pnl-body.pnl-scroll"), "right-clicked the empty panel body");
const onEmptyPanel = await menuItems();
d.check(onEmptyPanel.length > 0, `an EMPTY panel now answers a right-click (${onEmptyPanel.join(" · ")})`);
for (const verb of ["Draw Space", "Draw Polygon"]) {
  d.check(onEmptyPanel.includes(verb), `…and it offers ${verb}`);
}

/**
 * ⚠ And the item must actually ARM the tool. `actionItem` dispatches
 * `tool.setActive` through the conductor; an id that resolved to nothing would
 * render a disabled row, but an id that resolves and does nothing looks exactly
 * like a menu that works.
 */
d.check(await chooseItem("Draw Space"), "Draw Space is choosable from the background menu");
await d.dragCanonical(300, 300, 460, 420);
await d.page.waitForTimeout(1500);
const spaceRows = await d.page.locator(".pnl-flag-row").count();
d.check(spaceRows === 1, `the drag drew a Space, so the menu really armed the tool (${spaceRows} row)`);

/* ── the bubbling guard: a ROW must not open both menus ──────────────────── */

const row = d.page.locator(".pnl-flag-row").first();
await row.click({ button: "right" });
await d.page.waitForTimeout(600);
const onRow = await menuItems();
d.check(onRow.includes("Go to space"), `right-clicking a ROW opens the ROW's menu (${onRow.join(" · ")})`);
/**
 * ⚠⚠ THE ASSERTION THIS PROBE EXISTS FOR. Without the `defaultPrevented` guard
 * the event bubbles from the row to the body and BOTH menus mount — the panel's
 * second, on top. Every source guard passes in that state.
 */
d.check((await menuCount()) === 1, `…and ONLY that menu (${await menuCount()} open)`);
d.check(!onRow.includes("Draw Polygon") || onRow.indexOf("Go to space") === 0,
  "…the row menu is not the background menu wearing its label");
await escape();
d.check((await menuItems()).length === 0, "Escape closes it");

/* ── Layers: a background that is a STRIP beneath the rows ───────────────── */

d.check(await d.openPanel("Layers"), "the Layers panel opened");
const layersBefore = await d.page.locator(".lyr-row").count();
d.check(layersBefore >= 1, `it has ${layersBefore} layer row(s) — so the background is the strip below them`);

d.check(await rightClickBackground(".lyr-scroll"), "right-clicked the strip beneath the rows");
const onLayers = await menuItems();
d.check(onLayers.includes("New layer"), `…and it offers New layer (${onLayers.join(" · ")})`);
d.check(await chooseItem("New layer"), "New layer is choosable");
await d.page.waitForTimeout(1200);
const layersAfter = await d.page.locator(".lyr-row").count();
d.check(
  layersAfter === layersBefore + 1,
  `…and it added one through the conductor (${layersBefore} → ${layersAfter})`,
);

/* ── the Markups List: the state a background menu is FOR ────────────────── */

/**
 * ⚠⚠ **This panel was EXEMPT, and the exemption reasoned about its VERBS and
 * never about its STATES.** It concluded that Select All was the only candidate
 * and "would be defensible" — but a background menu exists for the surface with
 * no row to right-click, and with nothing to select that is the greyed row the
 * criterion rejects.
 *
 * What earns it is a filter hiding every row: the panel shows none, offers none
 * to right-click, and the way out is a small icon in the header gutter. So this
 * probe drives THAT state, not the comfortable one.
 *
 * ⚠ And it right-clicks **8 px above the panel's bottom edge**, not its middle.
 * Draft 39 found three of its own panels answering nothing where a drafter
 * actually clicks, because the container hugged its rows — and our probe's
 * `rightClickBackground` searches only INSIDE the container's rect, so it could
 * pass while the visible space below answered nothing.
 */
/**
 * ⚠⚠ **THE FIRST VERSION OF THIS CHECK WAS VACUOUS AND FAILED HONESTLY.** It
 * asserted `window.__amed?.layout?.setMarkupsCollapsed` existed — a hook that
 * does not — which is precisely the shape recorded in `HANDOFF.md`: *"one
 * reported a SKIP as a green tick against a `window` hook that never existed."*
 * It went red rather than green, which is the only reason it was cheap.
 *
 * The Markups List is a bottom SHEET and is already open in this harness, so the
 * honest check is that its surface is ON SCREEN and big enough to right-click —
 * measured, not inferred from an API that might not be there.
 */
await d.page.evaluate(() => window.__amed?.layout?.setMarkupsCollapsed?.(false));
await d.page.waitForTimeout(600);
const sheet = await d.page.evaluate(() => {
  const el = document.querySelector(".mk-scroll");
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return { h: Math.round(r.height), w: Math.round(r.width) };
});
d.check(!!sheet && sheet.h > 40 && sheet.w > 100,
  `the Markups List surface is on screen (${sheet ? `${sheet.w}×${sheet.h}` : "absent"})`);

const bottomRightClick = async () => {
  const b = await d.page.evaluate(() => {
    const el = document.querySelector(".mk-scroll");
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.bottom - 8, h: r.height };
  });
  if (!b) return false;
  await d.page.mouse.click(b.x, b.y, { button: "right" });
  await d.page.waitForTimeout(600);
  return true;
};

// two markups, so the list has rows to hide
for (const [x1, y1, x2, y2] of [[200, 200, 320, 300], [360, 200, 480, 300]]) {
  await d.page.keyboard.press("r");
  await d.page.waitForTimeout(300);
  await d.dragCanonical(x1, y1, x2, y2);
  await d.page.waitForTimeout(700);
}

d.check(await bottomRightClick(), "right-clicked 8px above the Markups List's BOTTOM edge");
const withRows = await menuItems();
d.check(withRows.includes("Select All"), `the background menu answers there (${withRows.join(" · ")})`);
await escape();

// now filter every row away — the dead end this menu exists for
await d.page.evaluate(() =>
  [...document.querySelectorAll("button")].find((b) => b.getAttribute("aria-label") === "Search markups")?.click());
await d.page.waitForTimeout(500);
await d.page.keyboard.type("zzzznomatch");
await d.page.waitForTimeout(900);
const emptyMsg = await d.page.evaluate(() => document.querySelector(".mk-empty")?.innerText.trim() ?? "");
d.check(/No markups match/.test(emptyMsg), `a filter now hides every row (“${emptyMsg}”)`);

d.check(await bottomRightClick(), "right-clicked the filtered-empty surface");
const onFiltered = await d.page.evaluate(() =>
  [...(document.querySelector(".ctxmenu, [role=menu]")?.querySelectorAll("[role=menuitem],button,li") ?? [])]
    .map((b) => ({ label: b.innerText.trim(), off: b.getAttribute("aria-disabled") === "true" || b.className.includes("disabled") }))
    .filter((x) => x.label));
const clear = onFiltered.find((i) => i.label === "Clear search");
d.check(!!clear && !clear.off, "…and Clear search is ENABLED — the way out of the dead end");
/**
 * ⚠ The control: Select All must be DISABLED here. If it were enabled with no
 * visible row, the menu would be offering an action whose effect nobody can see
 * — and this check is what stops the panel's own criterion being quietly
 * abandoned to make a menu look fuller.
 */
const selAll = onFiltered.find((i) => i.label === "Select All");
d.check(!!selAll && selAll.off, "…and Select All is disabled, because nothing is shown to select");

d.check(await chooseItem("Clear search"), "Clear search is choosable");
await d.page.waitForTimeout(900);
const backMsg = await d.page.evaluate(() => document.querySelector(".mk-empty")?.innerText.trim() ?? "");
d.check(backMsg === "", `…and the rows came back (empty-message now “${backMsg}”)`);

process.exit(await d.report("panel background menus"));
