/**
 * PROBE — §509 / §511 Synchronize the split windows.
 *
 * ⚠⚠ **The oracle is the OTHER pane moving, and the negative control is it not
 * moving.** "Sync is on" and "the menu item is checked" are both true of a
 * feature that does nothing, so this pans one pane and measures where the
 * second pane's ink ends up — first with sync OFF, where it must NOT move, then
 * with §511 on, where it must.
 *
 * ⚠ Both panes show the same document here, which is exactly what §511 is for:
 * *"without regard to page index"*, syncing the VIEW. §509's cross-document
 * page-follow needs two different documents open and is NOT driven by this
 * probe — see `docs/TODO.md` F4. Saying so beats implying it was covered.
 *
 *   node tools/canvas-drive/probe-viewsync.mjs   (see README.md)
 */
import { open } from "./drive.mjs";

const d = await open();

/**
 * Each viewport pane's box and the centroid of the RED ink inside it.
 *
 * ⚠ Per pane, not per document: the whole point is that two panes showing the
 * same sheet can be looking at different parts of it.
 */
const paneInk = () =>
  d.page.evaluate(() => {
    const out = [];
    for (const wrap of document.querySelectorAll(".viewport-wrap")) {
      const box = wrap.getBoundingClientRect();
      if (box.width < 40) continue;
      let best = null;
      for (const c of wrap.querySelectorAll("canvas")) {
        if (!c.width || c.width < 100) continue;
        const ctx = c.getContext("2d", { willReadFrequently: true });
        if (!ctx) continue;
        const img = ctx.getImageData(0, 0, c.width, c.height).data;
        let n = 0, sx = 0, sy = 0, paper = 0;
        for (let i = 0; i < img.length; i += 4) {
          const [r, g, b, a] = [img[i], img[i + 1], img[i + 2], img[i + 3]];
          if (a < 8) continue;
          if (r > 200 && g > 200 && b > 200) { paper++; continue; }
          if (r > 150 && g < 130 && b < 130 && r - g > 60 && r - b > 60) {
            n++;
            sx += (i / 4) % c.width;
            sy += Math.floor(i / 4 / c.width);
          }
        }
        // ⚠ The canvas with PAPER on it — `CanvasStack` layers four of identical
        // size and three are transparent (probe-continuous records the cost).
        if (paper > 500 && n > 0) { best = { n, cx: sx / n, cy: sy / n }; break; }
      }
      out.push({ x: box.x, ink: best });
    }
    return out.sort((a, b) => a.x - b.x);
  });

/** Click a View-menu row by the text a person reads (rule 60 normalisation). */
async function viewMenu(label) {
  await d.page.getByRole("button", { name: "View", exact: true }).click();
  await d.page.waitForTimeout(350);
  /**
   * ⚠⚠ **Two steps, with a wait between them.** The first version hovered the
   * submenu and looked for the row in ONE `evaluate`, so it searched a DOM the
   * submenu had not rendered into yet and found nothing — reported as "Split
   * Vertical was clicked ✗", which reads like a missing menu item rather than a
   * probe that did not wait.
   */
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
  if (await __wparent.isVisible().catch(() => false)) await __wparent.hover();
  await d.page.waitForTimeout(500);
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
    await d.page.keyboard.press("Escape");
    await d.page.waitForTimeout(250);
    return false;
  }
  await d.page.waitForTimeout(1200);
  return true;
}

/** Pan the LEFT pane with the wheel (single mode: the wheel pans). */
async function panLeftPane(dy) {
  const at = await d.page.evaluate(() => {
    const wrap = [...document.querySelectorAll(".viewport-wrap")]
      .map((w) => ({ w, r: w.getBoundingClientRect() }))
      .filter((o) => o.r.width > 40)
      .sort((a, b) => a.r.x - b.r.x)[0];
    if (!wrap) return null;
    return { x: wrap.r.x + wrap.r.width / 2, y: wrap.r.y + wrap.r.height / 2 };
  });
  if (!at) return false;
  await d.page.mouse.move(at.x, at.y);
  /**
   * ⚠ TWO notches, not four. The first version sent 4×300 px and pushed the
   * sheet clean out of the pane — the ink vanished and the probe reported "the
   * LEFT pane really moved ✗ (no ink)", which reads like the pan doing nothing
   * when it had done far too much. The move has to be big enough to measure and
   * small enough to keep the sheet on screen.
   */
  for (let i = 0; i < 2; i++) {
    await d.page.mouse.wheel(0, dy);
    await d.page.waitForTimeout(180);
  }
  await d.page.waitForTimeout(700);
  return true;
}

/* ── split into two panes ────────────────────────────────────────────────── */

d.check(await viewMenu("Split Vertical"), "View ▸ Split Vertical was clicked");
let panes = await paneInk();
d.check(panes.length === 2, `two viewport panes (${panes.length})`);
d.check(
  panes.every((p) => p.ink && p.ink.n > 100),
  `both panes are showing the sheet's red ink (${panes.map((p) => p.ink?.n ?? 0).join(" · ")})`,
);

/* ── ⚠⚠ the negative control: with sync OFF the other pane stays put ─────── */

const beforeOff = await paneInk();
d.check(await panLeftPane(120), "the LEFT pane was panned with the wheel");
const afterOff = await paneInk();

/**
 * How far pane `i`'s ink moved, or **null when there is no ink to compare**.
 *
 * ⚠⚠ The first version returned `-1` for "no data", and every *"did NOT move"*
 * check read `moveOf(...) < 5` — so **they all passed when the pane was empty**,
 * which is precisely the state a failed split leaves behind. Three checks were
 * green on a run where the split never happened. `null` cannot be compared into
 * a pass, and each caller now has to say what it wants of it.
 */
const moveOf = (a, b, i) =>
  a[i]?.ink && b[i]?.ink ? Math.abs(b[i].ink.cy - a[i].ink.cy) : null;

/** Moved less than the threshold — and MEASURED, not missing. */
const stayed = (m) => m !== null && m < 5;
/** Moved more than the threshold. */
const moved = (m) => m !== null && m > 5;

const leftMovedOff = moveOf(beforeOff, afterOff, 0);
d.check(
  moved(leftMovedOff),
  `…and the LEFT pane really moved — the pan works at all (${leftMovedOff ?? "no ink"} px)`,
);
/**
 * ⚠⚠ THE CONTROL. If the right pane moved here, the check below would pass on a
 * viewport that simply follows the window size, and sync would be untested.
 */
d.check(
  stayed(moveOf(beforeOff, afterOff, 1)),
  `⚠ with sync OFF the RIGHT pane did NOT move (${moveOf(beforeOff, afterOff, 1) ?? "no ink"} px)`,
);

/* ── §511 Synchronize Page — the view follows, the page does not ─────────── */

d.check(await viewMenu("Synchronize Page"), "View ▸ Synchronize Page was clicked");

const beforeOn = await paneInk();
/**
 * ⚠⚠ **The SAME direction, not back.** The first version panned back by the
 * amount the negative control had panned forward — so the leader returned to
 * where it started, which is exactly where the follower still was, and a
 * PERFECTLY working follower measured **zero movement**. The bug looked like
 * sync being dead; the mechanism was fine and the probe was asking the one
 * question that could not tell success from failure.
 */
d.check(await panLeftPane(120), "the LEFT pane was panned FURTHER the same way");
const afterOn = await paneInk();

const leftMovedOn = moveOf(beforeOn, afterOn, 0);
const rightMovedOn = moveOf(beforeOn, afterOn, 1);
d.check(moved(leftMovedOn), `the LEFT pane moved (${leftMovedOn ?? "no ink"} px)`);
/** ⚠⚠ THE CHECK THIS PROBE EXISTS FOR. */
d.check(
  moved(rightMovedOn),
  `§511 the RIGHT pane FOLLOWED it (${rightMovedOn ?? "no ink"} px, against ${moveOf(beforeOff, afterOff, 1) ?? "no ink"} with sync off)`,
);
/**
 * ⚠⚠ **They end up in the SAME PLACE — that is what "synchronised" means.**
 *
 * ⚠ The first version compared the two panes' DELTAS and failed, correctly: the
 * follower spent the negative-control phase not moving, so when sync came on it
 * had to CATCH UP — the leader moved 34 px further while the follower travelled
 * 220 px to reach it. Equal deltas is the wrong invariant whenever the panes
 * start apart. Equal POSITION is the right one, and it is what a reader sees.
 */
const both = afterOn[0]?.ink && afterOn[1]?.ink;
const apart = both ? Math.abs(afterOn[0].ink.cy - afterOn[1].ink.cy) : null;
d.check(
  apart !== null && apart < 12,
  `…and the two panes are now LOOKING AT THE SAME PLACE (${apart === null ? "no ink" : Math.round(apart)} px apart)`,
);

/* ── turning it off again stops the following ────────────────────────────── */

d.check(await viewMenu("Synchronize Page"), "Synchronize Page was clicked again to turn it OFF");
const beforeAgain = await paneInk();
await panLeftPane(120);
const afterAgain = await paneInk();
d.check(
  stayed(moveOf(beforeAgain, afterAgain, 1)),
  `⚠ the toggle REVERSES — the right pane stopped following (${moveOf(beforeAgain, afterAgain, 1) ?? "no ink"} px)`,
);

d.check((await d.error()) === "", `no error banner (${await d.error()})`);

process.exit(await d.report("§511 view sync — one pane follows the other, and stops when told"));
