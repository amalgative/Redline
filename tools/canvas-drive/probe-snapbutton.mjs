/**
 * PROBE — the status bar's SNAP button.
 *
 * Owner, 2026-10-03: a status-bar button beside zoom that turns object snapping on and off Asked how it should
 * work, he chose **one button + a small menu**: the button turns all snapping on or off,
 * remembering which kinds were on; the arrow beside it opens the three kinds.
 *
 * ## The oracle is a DRAWING, not the button's colour
 *
 * A button that lights up and changes a setting nothing reads would pass every check on the
 * button. So the proof that snapping is on or off is `probe-snapguides`' own: a short Length
 * drawn straddling the extension of a rectangle's edge comes out exactly vertical when Snap
 * to Markup is working and diagonal when it is not. Drawn three times here — before the
 * button, after it is turned on, and after it is turned off again.
 *
 * What else only a browser can show: that the button sits beside the zoom controls, that its
 * menu opens upward inside the window (it is at the bottom edge), that the ticks in the menu
 * and in View ▸ Grid & Snap agree, and that turning the last kind off through the VIEW MENU is
 * still what the button turns back on.
 *
 *   node tools/canvas-drive/probe-snapbutton.mjs      (see README.md for setup)
 */
import { open, PAGE } from "./drive.mjs";

const d = await open({ measurementColumn: true });
const { page } = d;

/** Toggle a View ▸ Grid & Snap item by its label, and report its new state. */
async function toggleInViewMenu(label) {
  await page.getByRole("button", { name: "View", exact: true }).click();
  await page.waitForTimeout(250);
  // ⚠⚠ A REAL HOVER, not a synthetic `mouseover` inside `evaluate`. A dispatched
  // event fires on ANY element — hidden, covered, detached — so the submenu
  // "opening" proved only that a node existed. `hover()` moves the mouse and
  // requires actionability, which is the question a probe is asking.
  const __gs = page
    .locator(".menu-dropdown .menu-parent", { has: page.getByText("Grid & Snap", { exact: true }) })
    .first();
  if (await __gs.isVisible().catch(() => false)) await __gs.hover();
  await page.waitForTimeout(250);
  const before = await page.evaluate((l) => {
    const it = [...document.querySelectorAll(".menu-dropdown .menu-item")].find(
      (b) => b.querySelector(".menu-label")?.textContent?.trim() === l,
    );
    return it ? it.querySelector(".menu-check")?.textContent?.trim() === "✓" : null;
  }, label);
  // ⚠⚠ A LOCATOR, not a `.click()` inside `evaluate`. The raw form clicks
  // whatever matched FIRST in document order, sighted or not, and reports success
  // from having found *an* element — which cost a false defect report on 2026-09-03.
  // ⚠ `getByText(…, { exact: true })` keeps the EXACT label match the old
  // `.menu-label` textContent comparison had, without a hand-rolled regex escape.
  const __item = page.locator(".menu-dropdown .menu-item", {
    has: page.getByText(label, { exact: true }),
  }).first();
  const clicked = await __item.isVisible().catch(() => false);
  if (clicked) await __item.click();
  await page.waitForTimeout(500);
  return { clicked, was: before };
}

/** Arm a tool from inside the Tools dropdown (see probe-tools for why not d.arm). */
async function arm(label, group) {
  await page.getByRole("button", { name: "Tools", exact: true }).click();
  await page.waitForTimeout(250);
  // ⚠⚠ A REAL HOVER, not a synthetic `mouseover` inside `evaluate`.
  // A dispatched event fires on ANY element — hidden, covered, detached — so
  // the submenu "opening" proved only that a node existed. `hover()` moves the
  // mouse and requires actionability, which is the question a probe is asking.
  // Same family as the raw `.click()` sweep of 2026-09-03, which turned up both
  // a false defect report and a real product bug.
  const __parent = page.locator(".menu-dropdown .menu-parent", {
    has: page.getByText(group, { exact: true }),
  }).first();
  if (await __parent.isVisible().catch(() => false)) await __parent.hover();
  await page.waitForTimeout(250);
  // ⚠⚠ A LOCATOR, not a `.click()` inside `evaluate`. The raw form clicks
  // whatever matched FIRST in document order, sighted or not, and reports success
  // from having found *an* element — which cost a false defect report on 2026-09-03.
  // ⚠ `getByText(…, { exact: true })` keeps the EXACT label match the old
  // `.menu-label` textContent comparison had, without a hand-rolled regex escape.
  // ⚠ `:not(.disabled)` replaces the old classList check, so a disabled row
  // still reports false rather than being clicked.
  const __item2 = page.locator(".menu-dropdown .menu-item:not(.disabled)", {
    has: page.getByText(label, { exact: true }),
  }).first();
  const ok = await __item2.isVisible().catch(() => false);
  if (ok) await __item2.click();
  await page.waitForTimeout(400);
  return ok;
}

/** The measurement on the newest Length row, in points. */
async function lastLength() {
  const vals = await page.locator("tbody tr").evaluateAll((rows) =>
    rows
      .map((r) => r.innerText.split("\t"))
      .filter((c) => c[2]?.trim() === "Length")
      .map((c) => c.join(" ")),
  );
  const m = vals[vals.length - 1]?.match(/([\d,]+(?:\.\d+)?)\s*pt/);
  return m ? Number(m[1].replace(/,/g, "")) : null;
}


const kinds = () =>
  page.evaluate(() => {
    const b = window.__amed.settings.getState().settings.behavior;
    return { grid: b.snapToGrid, markup: b.snapToMarkup, content: b.snapToContent };
  });
const same = (a, b) => a.grid === b.grid && a.markup === b.markup && a.content === b.content;
const snapBtn = page.getByRole("button", { name: "Snapping", exact: true });
const moreBtn = page.getByRole("button", { name: "Snap to…", exact: true });
const pressed = () => snapBtn.getAttribute("aria-pressed");

/** Open the arrow's menu and report its three rows: label → ticked. */
async function openKindsMenu() {
  await moreBtn.click();
  await page.waitForTimeout(350);
  return page.evaluate(() => {
    const m = document.querySelector(".context-menu");
    if (!m) return null;
    const r = m.getBoundingClientRect();
    return {
      rows: [...m.querySelectorAll('[role="menuitem"]')].map((it) => ({
        label: (it.textContent ?? "").replace("✓", "").trim(),
        ticked: it.querySelector(".sb-snap-check")?.textContent === "✓",
      })),
      top: r.top,
      bottom: r.bottom,
      height: r.height,
      windowHeight: window.innerHeight,
    };
  });
}
const pickKind = async (label) => {
  await page.locator('.context-menu [role="menuitem"]', { hasText: label }).click();
  await page.waitForTimeout(400);
};

/* ── where it is ───────────────────────────────────────────────────────────── */

d.check((await snapBtn.count()) === 1 && (await snapBtn.isVisible()), "the status bar has a Snapping button");
const place = await page.evaluate(() => {
  const r = (sel) => document.querySelector(sel)?.getBoundingClientRect() ?? null;
  const snap = r('.statusbar [aria-label="Snapping"]');
  const pct = r(".statusbar .sb-zoompct");
  const bar = r(".statusbar");
  return snap && pct && bar ? { gap: snap.left - pct.right, sameRow: Math.abs((snap.top + snap.bottom) / 2 - (pct.top + pct.bottom) / 2), inBar: snap.top >= bar.top && snap.bottom <= bar.bottom } : null;
});
d.check(place && place.inBar && place.gap >= 0 && place.gap < 40 && place.sameRow < 3, `…beside the zoom controls — ${place ? Math.round(place.gap) : "?"} px to the right of the zoom %, on the same line`);
d.check((await pressed()) === "false" && same(await kinds(), { grid: false, markup: false, content: false }), `the control: snapping starts OFF and the button says so (${JSON.stringify(await kinds())})`);

/* ── the rectangle, and the span drawn with snapping off ───────────────────── */

const RECT = { x: 200, y: 600, w: 160, h: 90 }; // canonical, page 1
d.check(await arm("Rectangle", "Draw"), "the Rectangle tool armed");
await d.dragCanonical(RECT.x, RECT.y, RECT.x + RECT.w, RECT.y + RECT.h, { size: PAGE });
await page.waitForTimeout(800);

const OFF = 7; // canonical points either side of the edge's line
const SPAN_H = 20;
const diagonal = Math.hypot(OFF * 2, SPAN_H);
// ⚠ Each span at its OWN height — probe-snapguides says why: an earlier span's endpoints
// outrank the guideline when snapping is on.
const drawSpan = async (yTop) => {
  await arm("Length", "Measure");
  await d.dragCanonical(RECT.x + OFF, yTop, RECT.x - OFF, yTop - SPAN_H, { size: PAGE });
  await page.waitForTimeout(900);
  return lastLength();
};

const before = await drawSpan(200);
d.check(before != null && Math.abs(before - diagonal) < 2.5, `CONTROL: before the button is touched the span is diagonal — ${before} pt, geometry says ${diagonal.toFixed(1)}`);

/* ── ON ────────────────────────────────────────────────────────────────────── */

await snapBtn.click();
await page.waitForTimeout(400);
d.check((await pressed()) === "true" && same(await kinds(), { grid: false, markup: true, content: true }), `⛔ one click turns OBJECT snapping on — markups and PDF content, not the grid (${JSON.stringify(await kinds())})`);

// The arrow's menu: at the bottom edge it must open UPWARD, inside the window.
const menu = await openKindsMenu();
d.check(menu && menu.rows.length === 3 && menu.height > 40, `the arrow opens a menu of the three kinds (${JSON.stringify(menu?.rows.map((r) => r.label))})`);
d.check(menu && menu.top >= 0 && menu.bottom <= menu.windowHeight, `…inside the window, above the bar (top ${Math.round(menu?.top ?? -1)}, bottom ${Math.round(menu?.bottom ?? -1)} of ${menu?.windowHeight})`);
d.check(menu && JSON.stringify(menu.rows.map((r) => r.ticked)) === "[false,true,true]", `…ticked to match: grid ·, markups ✓, PDF content ✓ (${JSON.stringify(menu?.rows)})`);
// Untick PDF content there, so the drawing below can only be explained by the MARKUP snap —
// the sheet's own geometry is a second thing a span could latch onto.
await pickKind("Snap to PDF content");
d.check((await pressed()) === "true" && same(await kinds(), { grid: false, markup: true, content: false }), `unticking one kind in the menu leaves the button ON with the rest (${JSON.stringify(await kinds())})`);

const on = await drawSpan(380);
d.check(on != null && Math.abs(on - SPAN_H) < 1.5, `⛔⛔ SNAPPING IS REALLY ON: the span landed on the rectangle's edge line and is exactly vertical — ${on} pt against a true height of ${SPAN_H}`);

/* ── OFF ───────────────────────────────────────────────────────────────────── */

await snapBtn.click();
await page.waitForTimeout(400);
d.check((await pressed()) === "false" && same(await kinds(), { grid: false, markup: false, content: false }), `one click turns every kind off (${JSON.stringify(await kinds())})`);
const off = await drawSpan(290);
d.check(off != null && Math.abs(off - diagonal) < 2.5 && on != null && off > on + 3, `⛔⛔ SNAPPING IS REALLY OFF: the same span is diagonal again — ${off} pt (it was ${on} with snapping on)`);

/* ── it remembers ──────────────────────────────────────────────────────────── */

await snapBtn.click();
await page.waitForTimeout(400);
d.check((await pressed()) === "true" && same(await kinds(), { grid: false, markup: true, content: false }), `⚠⚠ on again brings back the kinds that WERE on — markups only, not the default pair (${JSON.stringify(await kinds())})`);

// Change the set while it is ON, through the arrow's menu: add the grid, drop markups. The
// note the button keeps still says "markups" — nothing has gone from some to none since.
await openKindsMenu();
await pickKind("Snap to grid");
await openKindsMenu();
await pickKind("Snap to markups");
d.check((await pressed()) === "true" && same(await kinds(), { grid: true, markup: false, content: false }), `the menu swapped the kinds while on: grid only (${JSON.stringify(await kinds())})`);

// The View menu is another door to the same three settings. Its ticks agree…
await page.getByRole("button", { name: "View", exact: true }).click();
await page.waitForTimeout(250);
await page.locator(".menu-dropdown .menu-parent", { has: page.getByText("Grid & Snap", { exact: true }) }).first().hover();
await page.waitForTimeout(250);
const viewTicks = await page.evaluate(() =>
  Object.fromEntries(
    [...document.querySelectorAll(".menu-dropdown .menu-item")]
      .map((b) => [b.querySelector(".menu-label")?.textContent?.trim(), b.querySelector(".menu-check")?.textContent?.trim() === "✓"])
      .filter(([l]) => typeof l === "string" && l.startsWith("Snap to")),
  ),
);
await page.keyboard.press("Escape");
await page.waitForTimeout(250);
d.check(viewTicks["Snap to Grid"] === true && viewTicks["Snap to Markup"] === false && viewTicks["Snap to Content"] === false, `View ▸ Grid & Snap shows the same ticks as the button's menu (${JSON.stringify(viewTicks)})`);

// …and turning the LAST kind off THERE is what the button turns back on.
// ⚠⚠ The kinds were swapped first so this can tell the two apart: the button's own last
// "off" remembered MARKUPS. If the View menu did not write the note, the button would bring
// back markups — and with the set unchanged since, as this probe first had it, that wrong
// answer was also the right one and a View menu that remembered nothing passed.
const t = await toggleInViewMenu("Snap to Grid");
d.check(t.clicked && t.was === true && (await pressed()) === "false", `unticking the last kind in the VIEW menu turns the button off (was ticked: ${t.was})`);
await snapBtn.click();
await page.waitForTimeout(400);
d.check((await pressed()) === "true" && same(await kinds(), { grid: true, markup: false, content: false }), `⚠⚠ …and the button brings back THAT kind — the grid, which the View menu turned off — not the markups it remembered from before (${JSON.stringify(await kinds())})`);

process.exit(await d.report("Status bar — the Snap button turns snapping on and off, and remembers"));
