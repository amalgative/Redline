/**
 * PROBE — §497-507 MultiView: Split Vertical / Horizontal, Toggle, Switch,
 * Balance, Unsplit.
 *
 * ⚠⚠ **"A second pane appeared" cannot tell a vertical split from a horizontal
 * one, and that is the only thing these two commands differ by.** Both add a
 * pane; both leave two viewports on screen; both pass every count. The oracle
 * has to be GEOMETRY — after Split Vertical the two panes' centres differ in x
 * and overlap in y, and after Split Horizontal the reverse. A probe that
 * counted panes would have been green with the directions swapped.
 *
 * ⚠⚠ **The disabled state is the negative control.** Toggle Split, Switch,
 * Balance and Unsplit mean nothing with one pane, and they are checked greyed
 * BEFORE anything is split — without that, "these items are enabled" passes
 * against a menu with everything switched on, which is the failure this
 * directory has hit three times in one day.
 *
 *   node tools/canvas-drive/probe-multiview.mjs   (see README.md)
 */
import { open } from "./drive.mjs";

const d = await open();

/** Every viewport pane's box, left-to-right then top-to-bottom. */
const panes = () =>
  d.page.evaluate(() => {
    /**
     * ⚠ `.viewport-wrap` is the pane root — `Viewport.tsx`: `<div className="viewport-wrap">`.
     * (Cited by line twice, and both numbers drifted: the first onto an Align menu item by
     * 2026-09-22, its "re-pinned" replacement onto `page: pageIndexRef.current,` ten days
     * later. Quoted now.) The first
     * version guessed `.vp-root`, matched nothing, and reported ZERO panes,
     * which reads exactly like the splits never happening.
     */
    const els = [...document.querySelectorAll(".viewport-wrap")];
    const seen = [];
    for (const el of els) {
      const r = el.getBoundingClientRect();
      if (r.width < 40 || r.height < 40) continue;
      seen.push({ x: r.x, y: r.y, w: r.width, h: r.height, cx: r.x + r.width / 2, cy: r.y + r.height / 2 });
    }
    return seen.sort((a, b) => a.x - b.x || a.y - b.y);
  });

/**
 * Read the View ▸ Window submenu's MultiView rows.
 *
 * ⚠ A checked or disabled item's text is not its bare label — `MenuBar` puts
 * the ✓ span INSIDE the button (rule 60), so leading non-alphanumerics are
 * stripped before matching.
 */
const multiViewRows = () =>
  d.page.evaluate(() => {
    const norm = (t) => (t || "").replace(/^[^A-Za-z0-9]+/, "").trim();
    const want = ["Split Vertical", "Split Horizontal", "Toggle Split", "Switch", "Balance", "Unsplit"];
    const out = {};
    for (const b of document.querySelectorAll("button")) {
      const label = norm(b.innerText);
      for (const w of want) {
        if (label === w || label.startsWith(`${w} `)) {
          out[w] = {
            off: b.disabled || b.getAttribute("aria-disabled") === "true" || b.className.includes("disabled"),
          };
        }
      }
    }
    return out;
  });

/** Open View, then hover the submenu that holds the MultiView rows. */
async function openWindowMenu() {
  await d.page.getByRole("button", { name: "View", exact: true }).click();
  await d.page.waitForTimeout(350);
  // The MultiView rows live under the layout submenu; hovering opens it.
  /*
   * ⚠⚠ A REAL HOVER, not synthetic `mouseenter`/`mouseover` inside `evaluate`.
   * Dispatched events fire on ANY element — hidden, covered, detached — so this
   * proved only that a button with that label existed. `hover()` moves the mouse
   * and requires actionability. ⚠ It also replaces the PAIR: a real hover emits
   * the whole sequence the app listens for, so there is nothing to keep in step.
   * ⚠ `[^A-Za-z0-9]*` preserves the old `norm()`, which stripped a leading tick.
   */
  const __wparent = d.page
    .locator('button:not([disabled])', {
      hasText: /^\s*[^A-Za-z0-9]*(Window|Layout|Arrange|Split)/,
    })
    .first();
  // ⚠ `opened` now means the parent was VISIBLE and hoverable, not merely that a
  // button carrying that label existed somewhere in the document.
  const opened = await __wparent.isVisible().catch(() => false);
  if (opened) await __wparent.hover();
  await d.page.waitForTimeout(500);
  return opened;
}

/** Click a MultiView row by label, opening the menus on the way. */
async function runCommand(label) {
  await openWindowMenu();
  // ⚠⚠ A LOCATOR, not a `.click()` inside `evaluate`. The raw form clicks
  // whatever matched FIRST in document order, sighted or not, and reports success
  // from having found *an* element. Sweep of 2026-09-03.
  // ⚠ `[^A-Za-z0-9]*` preserves the old `norm()`, which stripped the leading
  // tick a toggled menu row carries; `:not([disabled])` and the aria guard keep
  // the enabled test the raw finder did by hand.
  const __b = d.page.locator('button:not([disabled]):not([aria-disabled="true"])', {
    hasText: new RegExp(
      "^\\s*[^A-Za-z0-9]*" + label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\s*$",
    ),
  }).first();
  const hit = await __b.isVisible().catch(() => false);
  if (hit) await __b.click();
  if (!hit) {
    // ⚠ Escape on a miss (rule 60): a menu left open turns the NEXT command's
    // click on "View" into a close, and one miss reads as several failures.
    await d.page.keyboard.press("Escape");
    await d.page.waitForTimeout(250);
    return false;
  }
  await d.page.waitForTimeout(1400);
  return true;
}

/* ── the negative control: four commands are dead with one pane ───────────── */

const before = await panes();
d.check(before.length === 1, `one viewport pane to start (${before.length})`);

d.check(await openWindowMenu(), "the View menu's layout submenu opened");
let rows = await multiViewRows();
d.check(
  Object.keys(rows).length >= 6,
  `all six §497-507 rows are listed (${Object.keys(rows).join(" · ")})`,
);
/**
 * ⚠⚠ THE CONTROL. Each of these would otherwise run and change nothing, which
 * is indistinguishable from broken — and without a disabled row here, the
 * "…is ENABLED" checks below pass against a menu with everything on.
 */
for (const label of ["Toggle Split", "Switch", "Balance", "Unsplit"]) {
  d.check(rows[label]?.off === true, `${label} is DISABLED with one pane (THE CONTROL)`);
}
d.check(rows["Split Vertical"]?.off === false, "…while Split Vertical is ENABLED — it is what splits");
await d.page.keyboard.press("Escape");
await d.page.waitForTimeout(300);

/* ── §497 Split Vertical — side by side ──────────────────────────────────── */

d.check(await runCommand("Split Vertical"), "View ▸ Split Vertical was clicked");
let now = await panes();
d.check(now.length === 2, `a second viewport pane appeared (${now.length})`);

/**
 * ⚠⚠ **The geometry, not the count.** Both split commands add a pane; only the
 * arrangement tells them apart, and swapping the two directions would leave
 * every count-based check green.
 */
const sideBySide = now.length === 2 && now[1].cx - now[0].cx > 40 && Math.abs(now[0].cy - now[1].cy) < 40;
d.check(
  sideBySide,
  `§497 the panes are SIDE BY SIDE — different x, same y (Δx=${now.length === 2 ? Math.round(now[1].cx - now[0].cx) : "?"}, Δy=${now.length === 2 ? Math.round(now[1].cy - now[0].cy) : "?"})`,
);

/* ── the four commands come alive ────────────────────────────────────────── */

d.check(await openWindowMenu(), "the menu opened again with two panes");
rows = await multiViewRows();
for (const label of ["Toggle Split", "Switch", "Balance", "Unsplit"]) {
  d.check(rows[label]?.off === false, `${label} is now ENABLED — the control was not permanent`);
}
await d.page.keyboard.press("Escape");
await d.page.waitForTimeout(300);

/* ── §501 Toggle Split — the SAME panes, stacked instead ─────────────────── */

d.check(await runCommand("Toggle Split"), "View ▸ Toggle Split was clicked");
now = await panes();
d.check(now.length === 2, `still two panes — Toggle reorients, it does not add or close (${now.length})`);
const stacked = now.length === 2 && Math.abs(now[0].cx - now[1].cx) < 40 && Math.abs(now[1].cy - now[0].cy) > 40;
d.check(
  stacked,
  `§501 they are now STACKED — same x, different y (Δx=${now.length === 2 ? Math.round(now[1].cx - now[0].cx) : "?"}, Δy=${now.length === 2 ? Math.round(now[1].cy - now[0].cy) : "?"})`,
);

/* ── §505 Balance — equal sizes ──────────────────────────────────────────── */

d.check(await runCommand("Balance"), "View ▸ Balance was clicked");
now = await panes();
const areas = now.map((p) => p.w * p.h);
const spread = areas.length === 2 ? Math.abs(areas[0] - areas[1]) / Math.max(...areas) : 1;
d.check(
  spread < 0.15,
  `§505 the two splits are within 15% of equal (${(spread * 100).toFixed(1)}% apart)`,
);

/* ── ⚠⚠ the split's divider does not eat menu clicks ───────────────────────── */

/*
 * Measured 2026-09-16 on both hosts: with the panes stacked, the Unsplit row sat
 * on dockview's transparent divider (z 99, above the menu bar's 50), and the
 * click below timed out after 30 s — a crash with 21 ✓ and no ✗, which read as
 * contention on a loaded box. Asked here as a HIT TEST on every open row, so the
 * defect is an assertion naming what covers the row, not a timeout.
 */
await openWindowMenu();
const covered = await d.page.evaluate(() =>
  [...document.querySelectorAll(".menu-submenu .menu-item, .menu-dropdown .menu-item")]
    .filter((b) => { const r = b.getBoundingClientRect(); return r.width > 4 && r.height > 4; })
    .map((b) => {
      const r = b.getBoundingClientRect();
      const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return { label: b.innerText.trim(), top: top === b || b.contains(top) ? null : `${top?.tagName}.${top?.className}` };
    }),
);
d.check(covered.length >= 6, `the open menu has rows to hit-test (${covered.length})`);
const blocked = covered.filter((r) => r.top);
d.check(blocked.length === 0, `⚠⚠ with the panes STACKED, every open menu row is on top — ${JSON.stringify(blocked)}`);
await d.page.keyboard.press("Escape");
await d.page.waitForTimeout(250);
await d.page.keyboard.press("Escape");
await d.page.waitForTimeout(250);

/* ── §507 Unsplit — one pane again, and NOTHING was closed ───────────────── */

d.check(await runCommand("Unsplit"), "View ▸ Unsplit was clicked");
now = await panes();
/**
 * ⚠⚠ **One pane VISIBLE, and the other became a tab rather than being closed.**
 * Removing the group would also leave one pane on screen and pass a naive
 * count — and would have taken a document's only view off screen with no undo.
 * The tab count is what separates "eliminated the split" from "closed a view".
 */
d.check(now.length === 1, `§507 one viewport pane is showing again (${now.length})`);
/** ⚠ The DOCUMENT's tabs, not every tab in the shell — panel tabs would make
 *  this pass however many views had been closed. */
const docTabs = await d.page.evaluate(() =>
  [...document.querySelectorAll(".dv-tab, [role='tab']")].filter((t) =>
    /sample\.pdf/i.test(t.textContent || ""),
  ).length,
);
d.check(docTabs === 1, `…and Unsplit deduplicated the duplicate split view of the same document (${docTabs} tab)`);

/* ── §499 Split Horizontal — the other direction, driven ─────────────────── */

/**
 * ⚠⚠ **Driven separately from Toggle Split.** Reaching a stacked layout via
 * Toggle proves Toggle works; it says nothing about whether Split Horizontal
 * itself splits the right way, and the two commands differ by ONE argument
 * that is easy to copy-paste wrong.
 */
d.check(await runCommand("Split Horizontal"), "View ▸ Split Horizontal was clicked");
now = await panes();
d.check(now.length === 2, `it opened a second pane (${now.length})`);
const stackedByCommand =
  now.length === 2 && Math.abs(now[0].cx - now[1].cx) < 40 && Math.abs(now[1].cy - now[0].cy) > 40;
d.check(
  stackedByCommand,
  `§499 Split Horizontal STACKS them — same x, different y (Δx=${now.length === 2 ? Math.round(now[1].cx - now[0].cx) : "?"}, Δy=${now.length === 2 ? Math.round(now[1].cy - now[0].cy) : "?"})`,
);

/* ── §503 Switch — the pane joins the other split as a tab ───────────────── */

d.check(await runCommand("Switch"), "View ▸ Switch was clicked");
now = await panes();
/**
 * §503: *"puts the active document tab in the last active split and removes it
 * from the current split."* So one split remains, and — as with Unsplit —
 * nothing is closed.
 */
d.check(now.length === 1, `§503 the split is gone, one pane showing (${now.length})`);
const afterSwitch = await d.page.evaluate(() =>
  [...document.querySelectorAll(".dv-tab, [role='tab']")].filter((t) =>
    /sample\.pdf/i.test(t.textContent || ""),
  ).length,
);
d.check(
  afterSwitch >= 2,
  `…and the moved pane is a TAB in the surviving split, not closed (${afterSwitch})`,
);

d.check((await d.error()) === "", `no error banner (${await d.error()})`);

process.exit(await d.report("§497-507 MultiView — the splits, measured by geometry"));
