/**
 * PROBE — §485 **Side-by-Side**, and §489 Show Cover Page.
 *
 * ⚠⚠ **The oracle is the two inks' RELATIVE POSITION, and nothing weaker would
 * do.** `sample.pdf` draws page 1 in RED and page 2 in BLUE. "Both colours are
 * on screen" is already true of Scroll Through Pages at the seam, so it cannot
 * tell side-by-side from the column that shipped before it. What separates them
 * is the AXIS: in a spread the two sheets sit **beside** each other — red's
 * centroid left of blue's, and their vertical ranges overlapping — where the
 * column puts them one above the other with the same centre x.
 *
 * ⚠ Both negative controls run FIRST: single mode (blue absent) proves the
 * colour test can fail at all, and continuous mode proves the AXIS test can —
 * a "they are side by side" check that never sees them stacked is a check that
 * cannot fail (house rule 4).
 *
 * ⚠ Page 2 is 792×612 where page 1 is 612×792 (trap 2). Load-bearing again: the
 * rows are centred vertically, so the two sheets' measured centres are an
 * assertion rather than a hazard.
 *
 *   node tools/canvas-drive/probe-sidebyside.mjs   (see README.md)
 */
import { open } from "./drive.mjs";

const d = await open();

/**
 * Each ink's pixel count and bounding box, in CLIENT coordinates.
 *
 * ⚠ The raster canvas is found by "which one has paper on it", not by size or
 * order — `CanvasStack` layers four canvases of identical size and three are
 * transparent. `probe-continuous.mjs` records what picking the wrong one costs.
 */
const inkBoxes = () =>
  d.page.evaluate(() => {
    for (const c of [...document.querySelectorAll("canvas")]) {
      const ctx = c.getContext("2d", { willReadFrequently: true });
      if (!ctx || !c.width) continue;
      const img = ctx.getImageData(0, 0, c.width, c.height).data;
      const acc = {
        red: { n: 0, x0: 1e9, x1: -1e9, y0: 1e9, y1: -1e9 },
        blue: { n: 0, x0: 1e9, x1: -1e9, y0: 1e9, y1: -1e9 },
      };
      let paper = 0;
      for (let i = 0; i < img.length; i += 4) {
        const [r, g, b, a] = [img[i], img[i + 1], img[i + 2], img[i + 3]];
        if (a < 8) continue;
        const px = (i / 4) % c.width;
        const py = Math.floor(i / 4 / c.width);
        if (r > 200 && g > 200 && b > 200) { paper++; continue; }
        // The same bounds probe-continuous and probe-stitching use.
        let k = null;
        if (r > 150 && g < 130 && b < 130 && r - g > 60 && r - b > 60) k = "red";
        else if (b > 150 && r < 130 && b - r > 60 && b - g > 40) k = "blue";
        if (!k) continue;
        const t = acc[k];
        t.n++;
        if (px < t.x0) t.x0 = px;
        if (px > t.x1) t.x1 = px;
        if (py < t.y0) t.y0 = py;
        if (py > t.y1) t.y1 = py;
      }
      if (paper > 500) {
        const rect = c.getBoundingClientRect();
        const sx = rect.width / c.width;
        const sy = rect.height / c.height;
        const map = (t) => (t.n === 0 ? null : {
          n: t.n,
          cx: rect.x + ((t.x0 + t.x1) / 2) * sx,
          cy: rect.y + ((t.y0 + t.y1) / 2) * sy,
          left: rect.x + t.x0 * sx,
          right: rect.x + t.x1 * sx,
          top: rect.y + t.y0 * sy,
          bottom: rect.y + t.y1 * sy,
        });
        return {
          red: map(acc.red),
          blue: map(acc.blue),
          paper,
          view: { left: rect.x, right: rect.x + rect.width },
        };
      }
    }
    return { red: null, blue: null, paper: 0 };
  });

/**
 * Click a View-menu item by the text a person reads.
 *
 * ⚠⚠ **A CHECKED item's text starts with "✓", not with its label.** `MenuBar`
 * renders `<span class="menu-check">✓</span>` INSIDE the button, so `innerText`
 * for a ticked item is `"✓ Show Cover Page in Side-by-Side"`. Matching on
 * `startsWith(label)` therefore worked on every item **until it was switched
 * on**, and this probe could turn a toggle on but never off. The leading
 * non-alphanumerics are stripped before matching.
 *
 * ⚠ `startsWith` after stripping, not `includes`: "Side-by-Side" appears inside
 * "Continuous Side-by-Side", and `includes` would click whichever came first.
 *
 * ⚠ Escape on a miss. The first version left the menu OPEN when it found
 * nothing, so the next call's click on "View" merely closed it and that check
 * failed too — one wrong match reported as three broken features.
 */
async function viewMenu(label) {
  await d.page.getByRole("button", { name: "View", exact: true }).click();
  await d.page.waitForTimeout(350);
  // ⚠⚠ A LOCATOR, not a `.click()` inside `evaluate`. The raw form clicks
  // whatever matched FIRST in document order, sighted or not, and reports success
  // from having found *an* element. Sweep of 2026-09-03.
  // ⚠ `[^A-Za-z0-9]*` preserves the old `norm()`, which stripped the leading tick
  // a toggled menu row carries. No trailing `$` — this one matched with
  // `startsWith`, so the anchor stays one-sided on purpose.
  const __b = d.page.locator("button:not([disabled])", {
    hasText: new RegExp("^\\s*[^A-Za-z0-9]*" + label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
  }).first();
  const hit = await __b.isVisible().catch(() => false);
  if (hit) await __b.click();
  if (!hit) {
    await d.page.keyboard.press("Escape");
    await d.page.waitForTimeout(250);
    return false;
  }
  // Every page's size is fetched before a multi-page layout can be built.
  await d.page.waitForTimeout(4500);
  return true;
}

const fit = async () => {
  await d.page.locator('button[aria-label="Fit page"]').click();
  await d.page.waitForTimeout(1200);
};

/** Put the pointer over the sheet so wheel events reach the viewport. */
async function overSheet() {
  const at = await d.page.evaluate(() => {
    for (const c of [...document.querySelectorAll("canvas")]) {
      if (c.width < 100) continue;
      const r = c.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    }
    return null;
  });
  if (at) await d.page.mouse.move(at.x, at.y);
  return !!at;
}

/**
 * Scroll down in steps, sampling the two inks at each one.
 *
 * ⚠⚠ **The measure is how many frames show BLUE WITHOUT RED.** In a 1-up column
 * pages 1 and 2 are sequential, so scrolling passes through a long run of
 * "page 2 only". In a 2-up column they share a ROW and therefore enter and
 * leave together, and that run does not exist. That difference is the whole
 * assertion, and it does not depend on page 3's colour — which is just as well,
 * since page 3 is 1728×2592 and nothing here knows what it is drawn in.
 */
/**
 * Wind the view back to the top.
 *
 * ⚠⚠ **A sweep leaves the column scrolled, and that is not local.** The first
 * version of this probe swept the 1-up column and then carried straight on: the
 * view was still 4480 pt down, so `Fit page` fitted whatever row the ACTIVE
 * page had become and every later check measured a sheet with no red or blue
 * ink on it. Six checks failed and one — "the column actually scrolled off the
 * first row" — **passed for the wrong reason**, because it had never been on it.
 */
async function toTop() {
  await overSheet();
  for (let i = 0; i < 30; i++) {
    await d.page.mouse.wheel(0, -600);
    await d.page.waitForTimeout(50);
  }
  await d.page.waitForTimeout(500);
}

async function sweep(steps = 14, dy = 320) {
  const frames = [];
  for (let i = 0; i < steps; i++) {
    frames.push(await inkBoxes());
    await d.page.mouse.wheel(0, dy);
    await d.page.waitForTimeout(160);
  }
  const has = (t) => (t?.n ?? 0) > 200;
  return {
    frames,
    blueWithoutRed: frames.filter((f) => has(f.blue) && !has(f.red)).length,
    bothGone: frames.filter((f) => !has(f.blue) && !has(f.red)).length,
  };
}

/* ── negative control 1: single mode shows ONE page ───────────────────────── */

let seen = await inkBoxes();
d.check((seen.red?.n ?? 0) > 100, `single mode: page 1's RED is on screen (${seen.red?.n ?? 0} px)`);
d.check(
  (seen.blue?.n ?? 0) < 20,
  `single mode: page 2's BLUE is ABSENT — the colour test can fail (${seen.blue?.n ?? 0} px)`,
);

/* ── negative control 2: the column stacks them VERTICALLY ────────────────── */

d.check(await viewMenu("Scroll Through Pages"), "View ▸ Scroll Through Pages was clicked");
await fit();
// Scroll to the seam so both inks are on one screen.
const surface = await d.page.evaluate(() => {
  for (const c of [...document.querySelectorAll("canvas")]) {
    if (c.width < 100) continue;
    const r = c.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  }
  return null;
});
if (surface) {
  await d.page.mouse.move(surface.x, surface.y);
  for (let i = 0; i < 40; i++) {
    const s = await inkBoxes();
    if ((s.red?.n ?? 0) > 60 && (s.blue?.n ?? 0) > 60) break;
    await d.page.mouse.wheel(0, 220);
    await d.page.waitForTimeout(120);
  }
}
seen = await inkBoxes();
const stacked = seen.red && seen.blue;
d.check(!!stacked, `the column can show both inks at the seam (r=${seen.red?.n} b=${seen.blue?.n})`);
/**
 * ⚠⚠ **This is the check that makes the side-by-side assertion mean something.**
 * In a COLUMN the two sheets share a centre x and are separated in y. If this
 * ever reported "side by side", the test below would pass on the old behaviour.
 */
d.check(
  !stacked || seen.blue.cy - seen.red.cy > 40,
  `the column stacks them VERTICALLY (Δy=${stacked ? Math.round(seen.blue.cy - seen.red.cy) : "?"})`,
);

/**
 * ⚠⚠ **Negative control for the spread-column check further down.** In a 1-up
 * column pages 1 and 2 are sequential, so scrolling MUST pass through frames
 * showing page 2 with no page 1. If this ever measured zero, the assertion
 * below would pass on the plain column and prove nothing.
 */
await fit();
await overSheet();
const oneUp = await sweep();
d.check(
  oneUp.blueWithoutRed > 0,
  `the 1-up column has frames of page 2 ALONE — the spread check can fail (${oneUp.blueWithoutRed}/${oneUp.frames.length})`,
);
await toTop(); // ⚠ see toTop's note — without this the rest of the probe measures a blank row.

/* ── §485 the spread: the two sheets sit BESIDE each other ────────────────── */

d.check(await viewMenu("Side-by-Side"), "View ▸ Side-by-Side exists and was clicked");
await fit();
seen = await inkBoxes();

d.check((seen.red?.n ?? 0) > 60, `the spread shows page 1's RED (${seen.red?.n ?? 0} px)`);
d.check((seen.blue?.n ?? 0) > 60, `…and page 2's BLUE at the same time (${seen.blue?.n ?? 0} px)`);

const both = seen.red && seen.blue;
/** ⚠⚠ §485: "the even page on the right and the odd page on the left." */
d.check(
  !!both && seen.red.cx < seen.blue.cx,
  `page 1 is on the LEFT and page 2 on the RIGHT (${Math.round(seen.red?.cx ?? -1)} < ${Math.round(seen.blue?.cx ?? -1)})`,
);
/** ⚠ Beside, not merely both-present: their vertical ranges must OVERLAP. */
d.check(
  !!both && seen.red.top < seen.blue.bottom && seen.blue.top < seen.red.bottom,
  "…and they overlap vertically, so they are on ONE row rather than stacked",
);

/**
 * ⚠⚠ **Fit Page must fit the SPREAD, not the active page.** The first build
 * fitted page 1 and left page 2 hanging off the right edge at 81% zoom, and
 * every check above still passed. Found by LOOKING at a screenshot.
 *
 * ⚠⚠ **The obvious check for it is VACUOUS and was written that way first:**
 * *"page 2's right edge is inside the canvas"* **can never fail**, because ink
 * past the canvas is never drawn and so is never measured — the clipped page
 * simply reports an edge flush with the boundary. Mutation-measured: clipped
 * ends at **1571** against a 1572 window, fitted at **1361**. So the signal is
 * a MARGIN, not containment, and the threshold is set from those two numbers
 * rather than from taste.
 */
const margin = both ? seen.view.right - seen.blue.right : -1;
d.check(
  margin > 8,
  `after Fit Page the whole spread has ROOM to spare — not clipped flush (${Math.round(margin)} px; clipped measures ~1)`,
);
d.check(!!both && seen.red.left - seen.view.left > 8, "…and page 1 has room on the left too");

/* ── §489 Show Cover Page shifts the pairing ──────────────────────────────── */

/**
 * ⚠⚠ The observable difference is that page 2 STOPS facing page 1. With the
 * cover on, page 1 is alone in its row — so blue must leave the screen without
 * red leaving with it. That distinguishes the implemented reading from the
 * rejected one (in which page 2 would merely move to its own row and the pairs
 * below would not shift); `pageLayout.test.ts` pins the arithmetic, this shows
 * the setting reaching the screen at all.
 */
/**
 * ⚠⚠ **No `fit()` after this toggle, deliberately.** The first draft fitted the
 * page here and the check passed even with the layout-invalidation effect
 * REMOVED — because pressing Fit recomputes the layout by itself, so the probe
 * was measuring its own button press. Without it this measures what the menu
 * item alone does, which is the thing a user actually experiences.
 */
d.check(await viewMenu("Show Cover Page in Side-by-Side"), "View ▸ Show Cover Page was clicked");
await d.page.waitForTimeout(1200);
seen = await inkBoxes();
d.check((seen.red?.n ?? 0) > 60, `the cover still shows page 1's RED (${seen.red?.n ?? 0} px)`);
d.check(
  (seen.blue?.n ?? 0) < 20,
  `…and page 2's BLUE is no longer beside it — page 1 is ALONE (${seen.blue?.n ?? 0} px)`,
);

/* ── §487 Continuous Side-by-Side — a column of SPREADS ───────────────────── */

/**
 * ⚠ The cover is still on from the section above, which pairs 2|3 rather than
 * 1|2. Turned off first, and its reversal is itself worth a check: a toggle
 * that only works once is a toggle nobody can trust.
 */
d.check(await viewMenu("Show Cover Page in Side-by-Side"), "Show Cover Page was turned back OFF");
await d.page.waitForTimeout(1200);
seen = await inkBoxes();
d.check(
  (seen.blue?.n ?? 0) > 60,
  `…and page 2 came back beside page 1 — the toggle REVERSES (${seen.blue?.n ?? 0} px)`,
);

d.check(await viewMenu("Continuous Side-by-Side"), "View ▸ Continuous Side-by-Side was clicked");
await fit();
seen = await inkBoxes();
const pair = seen.red && seen.blue;
d.check(!!pair, `the first row shows both sheets (r=${seen.red?.n} b=${seen.blue?.n})`);
d.check(
  !!pair && seen.red.cx < seen.blue.cx && seen.red.top < seen.blue.bottom && seen.blue.top < seen.red.bottom,
  "…side by side on ONE row, exactly as the non-scrolling spread does",
);

await toTop();
await fit();
/** ⚠ Asserted, not assumed: the sweep below is meaningless if row 1 is not what
 *  it starts on — that is precisely how the first version passed 14/14. */
const atTop = await inkBoxes();
d.check(
  (atTop.red?.n ?? 0) > 200 && (atTop.blue?.n ?? 0) > 200,
  `the sweep STARTS on row 1, with both sheets showing (r=${atTop.red?.n ?? 0} b=${atTop.blue?.n ?? 0})`,
);
await overSheet();
const twoUp = await sweep();

/**
 * ⚠⚠ **THE CHECK THIS SECTION EXISTS FOR.** Pages 1 and 2 share a row, so they
 * leave together: there is no scroll position showing page 2 without page 1.
 * The 1-up sweep above measured that same quantity as non-zero, which is what
 * makes this one mean something.
 */
d.check(
  twoUp.blueWithoutRed === 0,
  `scrolling moves by ROWS — never page 2 without page 1 (${twoUp.blueWithoutRed}/${twoUp.frames.length}; the 1-up column had ${oneUp.blueWithoutRed})`,
);
/**
 * ⚠ And it genuinely SCROLLED. Without this, a view that ignored the wheel
 * entirely would report zero blue-without-red frames and pass the check above
 * for the worst possible reason.
 */
d.check(
  twoUp.bothGone > 0,
  `…and the column actually scrolled off the first row (${twoUp.bothGone}/${twoUp.frames.length} frames past it)`,
);

d.check((await d.error()) === "", `no error banner (${await d.error()})`);

process.exit(await d.report("§485/§487 Side-by-Side — one spread, and a column of them"));
