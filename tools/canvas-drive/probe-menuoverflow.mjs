/**
 * PROBE — a long menu must be REACHABLE, and its submenus must still appear.
 *
 * ⚠⚠ **THESE TWO REQUIREMENTS FOUGHT EACH OTHER, AND FIXING ONE BROKE THE
 * OTHER IN THE SAME DAY (2026-09-08).** They are probed together because that
 * is the only way either stays true.
 *
 *  1. `.menu-dropdown` had no height limit and no scroll, so on a window
 *     shorter than the menu the overflow was CLIPPED: measured at 1280×700 the
 *     Document menu is 905 px of content in a 700 px window, and the last
 *     ~233 px — down to Unflatten Markups — could not be clicked at all.
 *  2. Giving it `overflow-y: auto` fixed that and **made every submenu vanish**.
 *     An `overflow` other than `visible` establishes a clipping context, and CSS
 *     forces the other axis out of `visible` too, so a submenu at `left: 100%`
 *     — outside the box by definition — was clipped to nothing. The answer is
 *     `position: fixed` plus JS coordinates (`MenuBar.tsx`'s `MenuRow`), which
 *     is why neither can be asserted from the stylesheet alone.
 *
 * ⚠ A source guard cannot finish this: both defects are GEOMETRY in a real
 * layout, and each copy of the CSS was perfectly self-consistent while the menu
 * was unusable. The window is deliberately SHORT — at a tall viewport the
 * dropdown fits and the probe proves nothing.
 *
 *   node tools/canvas-drive/probe-menuoverflow.mjs      (see README.md for setup)
 */
import { open } from "./drive.mjs";

const d = await open();
const page = d.page;
await page.setViewportSize({ width: 1280, height: 700 });
await page.waitForTimeout(400);

await page.getByRole("button", { name: "Document", exact: true }).click();
await page.waitForTimeout(400);

const menu = await page.evaluate(() => {
  const el = document.querySelector(".menu-dropdown");
  if (!el) return null;
  const r = el.getBoundingClientRect();
  el.scrollTop = el.scrollHeight;
  const items = el.querySelectorAll(".menu-item");
  const last = items[items.length - 1];
  const lr = last?.getBoundingClientRect();
  return {
    taller: el.scrollHeight > el.clientHeight + 1,
    bottomInside: r.bottom <= window.innerHeight + 1,
    lastLabel: last?.textContent?.trim().slice(0, 30) ?? null,
    lastInside: !!lr && lr.top >= 0 && lr.bottom <= window.innerHeight + 1,
  };
});

if (!menu) {
  console.error("FAIL — the Document dropdown did not open");
  process.exit(1);
}
console.log(`Document menu: content overflows = ${menu.taller}, last item = ${menu.lastLabel}`);
d.check(menu.taller, "the menu is genuinely taller than this window (the probe is meaningful)");
d.check(menu.bottomInside, "the dropdown ends inside the window rather than past its edge");
d.check(menu.lastInside, `the LAST item (${menu.lastLabel}) can be scrolled into view`);

// ── The submenu, which the scroll above is able to destroy ───────────────────
await page.locator(".menu-parent").filter({ hasText: "Rotate" }).first().hover();
await page.waitForTimeout(450);
const sub = await page.evaluate(() => {
  const el = document.querySelector(".menu-submenu");
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return {
    visibility: getComputedStyle(el).visibility,
    w: Math.round(r.width),
    h: Math.round(r.height),
    inside: r.left >= 0 && r.right <= window.innerWidth && r.top >= 0 && r.bottom <= window.innerHeight,
    items: el.querySelectorAll(".menu-item").length,
  };
});
console.log(`Rotate submenu: ${sub ? `${sub.w}×${sub.h}, ${sub.items} items` : "ABSENT"}`);
d.check(!!sub, "the submenu exists at all — it was clipped to nothing by the scroll fix");
d.check(!!sub && sub.visibility === "visible", "the submenu is visible, not left hidden by the measure pass");
d.check(!!sub && sub.w > 0 && sub.h > 0, "the submenu has a real box");
d.check(!!sub && sub.inside, "the submenu is inside the window");
d.check(!!sub && sub.items > 0, "the submenu actually has rows");

process.exit(await d.report("menu overflow and submenus"));
