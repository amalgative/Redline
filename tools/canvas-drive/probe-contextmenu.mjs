/**
 * PROBE — the right-click menus, on the canvas and on a panel row.
 *
 * ⚠⚠ A CONTEXT MENU IS THE ONE FEATURE A SOURCE GUARD CANNOT FINISH.
 * `panels/contextMenus.test.ts` proves every listing panel WIRES a menu, but a
 * wired menu that never opens looks exactly like a missing one — and the failure
 * modes are all outside the source: the native menu winning, the row swallowing
 * the event, the portal rendering off-screen. This drives the real thing.
 *
 * ⚠ `ContextMenu` closes on ANY pointerdown via its backdrop, so a probe that
 * "clicks to check" dismisses what it is checking. Every assertion here reads
 * the menu while it is open and closes it with Escape.
 *
 *   node tools/canvas-drive/probe-contextmenu.mjs      (see README.md for setup)
 */
import { open, RECT } from "./drive.mjs";

const d = await open();

/** The portaled menu's items, or [] when no menu is up. */
const menuItems = () =>
  d.page.evaluate(() => {
    const pop = document.querySelector(".uisel-popup");
    if (!pop) return [];
    return [...pop.querySelectorAll("[role=menuitem]")].map((b) => b.innerText.trim()).filter(Boolean);
  });

/**
 * Choose an item by its label.
 *
 * ⚠⚠ A REAL MOUSE PRESS, and this is the trap HANDOFF records as "ContextMenu
 * fires on pointerdown not click". The items are `div[role=menuitem]` with an
 * `onPointerDown` handler — no `onClick` and no `<button>` — so `el.click()`
 * from script does nothing at all. The first version of this probe used it, the
 * Lock never applied, and the two assertions after it passed VACUOUSLY because
 * an unlocked markup naturally has the full menu.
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
  await d.page.waitForTimeout(1200);
  return true;
}

const rightClickCanonical = async (x, y) => {
  const p = await d.toClient(x, y);
  await d.page.mouse.click(p.x, p.y, { button: "right" });
  await d.page.waitForTimeout(600);
};

/* ── the canvas, on a markup ──────────────────────────────────────────────── */

d.check(await d.arm("Dynamic Fill"), "Dynamic Fill armed (to put a markup on the sheet)");
await d.clickCanonical(RECT.x + RECT.w / 2, RECT.y + RECT.h / 2);
await d.page.waitForTimeout(9000);
d.check((await d.countRows()) === 1, "an Area is on the sheet to right-click");

await rightClickCanonical(RECT.x + RECT.w / 2, RECT.y + RECT.h / 2);
const onMarkup = await menuItems();
d.check(onMarkup.length > 0, `right-clicking a markup opens a menu (${onMarkup.length} items)`);
// The documented baseline, which was missing its last two verbs entirely.
for (const verb of ["Copy", "Delete", "Bring to Front", "Lock", "Properties"]) {
  d.check(onMarkup.includes(verb), `…and it offers ${verb}`);
}
await d.page.keyboard.press("Escape");
await d.page.waitForTimeout(300);

/* ── Lock, and the way back ───────────────────────────────────────────────── */

await rightClickCanonical(RECT.x + RECT.w / 2, RECT.y + RECT.h / 2);
d.check(await chooseItem("Lock"), "Lock is choosable from the canvas menu");

await rightClickCanonical(RECT.x + RECT.w / 2, RECT.y + RECT.h / 2);
const onLocked = await menuItems();
/**
 * ⚠⚠ THE REGRESSION THIS PROBE EXISTS FOR. A locked markup used to return NO
 * items, so the canvas fell through to the browser's own menu and the only way
 * to unlock was the Markups List. A lock whose undo is not where you made it is
 * a one-way door.
 */
d.check(onLocked.includes("Unlock"), `a LOCKED markup still offers Unlock (${onLocked.join(" · ")})`);
d.check(!onLocked.includes("Delete"), "…and nothing that would edit it");

d.check(await chooseItem("Unlock"), "Unlock is choosable from the locked markup's menu");
await rightClickCanonical(RECT.x + RECT.w / 2, RECT.y + RECT.h / 2);
d.check((await menuItems()).includes("Delete"), "unlocking gives the full menu back");
await d.page.keyboard.press("Escape");
await d.page.waitForTimeout(300);

/* ── empty canvas: the insert-at-cursor verbs (convention rule 2) ─────────── */

await rightClickCanonical(500, 700);
const onEmpty = await menuItems();
d.check(onEmpty.length > 0, `empty sheet offers the insert verbs (${onEmpty.length} items)`);
for (const verb of ["Add note here", "Add count here", "Place stamp here"]) {
  d.check(onEmpty.includes(verb), `…including ${verb}`);
}

// ⚠ And it must actually PLACE one — each item drives the real tool, so a
// silently-failing `getTool` fallback (trap 12) would open the menu, do nothing,
// and look identical to a menu item that was never wired.
const beforeInsert = await d.countRows();
d.check(await chooseItem("Add count here"), "the insert item is choosable");
await d.page.waitForTimeout(1500);
const afterInsert = await d.countRows();
d.check(afterInsert === beforeInsert + 1, `it placed a markup at the cursor (${beforeInsert} → ${afterInsert} rows)`);
// ⚠ ANY row, not row 0. The Markups List has its own sort (locked first, then
// the panel's chosen column), so "the newest is at the top" is an assumption
// about the panel rather than about the insert — and it is false here.
const rowTypes = await d.page.locator("tbody tr").evaluateAll((rs) => rs.map((r) => r.innerText));
d.check(
  rowTypes.some((t) => /\bCount\b/i.test(t)),
  `and it is a Count, from the Count tool's own code path (rows: ${rowTypes.length})`,
);

/* ── a panel row ──────────────────────────────────────────────────────────── */

// Spaces, because §649's fill already made one — a row that exists without any
// further setup, in a panel that had no menu at all before this change.
d.check(await d.openPanel("Spaces"), "the Spaces panel opened");
const row = d.page.locator(".pnl-flag-row").first();
d.check((await row.count()) > 0, "the fill's Space is listed");
await row.click({ button: "right" });
await d.page.waitForTimeout(600);

const onRow = await menuItems();
d.check(onRow.length > 0, `right-clicking a panel row opens a menu (${onRow.length} items)`);
for (const verb of ["Go to space", "Rename…", "Delete"]) {
  d.check(onRow.includes(verb), `…and it offers ${verb}`);
}
await d.page.keyboard.press("Escape");
await d.page.waitForTimeout(300);
d.check((await menuItems()).length === 0, "Escape closes it");

/* ── the menu-bar mirror (convention rule 6) ──────────────────────────────── */

// "Anything worth a right-click is usually worth a menu-bar entry too — keep
// them dispatching the same action." Lock reached the canvas menu without one,
// and Properties had neither.
await d.page.getByRole("button", { name: "Edit", exact: true }).click();
await d.page.waitForTimeout(400);
const editItems = await d.page.evaluate(() =>
  [...document.querySelectorAll(".menu-item")].map((b) => b.innerText.trim()).filter(Boolean),
);
d.check(editItems.includes("Lock") || editItems.includes("Unlock"), `Edit ▸ Lock is there (${editItems.length} items)`);
d.check(editItems.includes("Properties"), "Edit ▸ Properties is there");
await d.page.keyboard.press("Escape");

process.exit(await d.report("right-click — the baseline, the locked-markup way back, insert-at-cursor, a panel row, and the menu-bar mirror"));
