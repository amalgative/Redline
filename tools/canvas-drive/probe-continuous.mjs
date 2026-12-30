/**
 * TODO C6 — **Scroll Through Pages actually shows a COLUMN.**
 *
 * ⚠⚠ **The oracle is ink from TWO PAGES on ONE canvas, and nothing weaker would
 * do.** The mode has shipped since before 2026-08-05 stepping one page per
 * wheel notch while its menu item and the spec promised "all pages in a single
 * column" (`docs/TODO.md` F1) — so every check of the form "the toggle is on",
 * "the page number changed" or "something is painted" passed on the behaviour
 * this replaces. `sample.pdf` draws page 1 in RED and page 2 in BLUE, so the
 * question "are two sheets on screen at once?" has a pixel answer that single
 * mode cannot fake.
 *
 * ⚠ The negative control runs FIRST, in single mode, and is the reason to trust
 * the rest: blue must be ABSENT there. A colour test that never sees its own
 * colour missing is a check that cannot fail (house rule 4, and three probes
 * written last session were exactly that).
 *
 * ⚠ Page 2 is 792×612 where page 1 is 612×792 — trap 2, the mismatch that
 * scaled every length the harness measured for an hour. Here it is load-bearing
 * rather than a hazard: a column that left-aligned its pages would put the
 * landscape sheet off to one side, so the two sheets' measured centres are an
 * assertion.
 */
import { open, PAGE_2 } from "./drive.mjs";

const d = await open();

const waitFrames = (n = 2) =>
  d.page.evaluate(
    (count) =>
      new Promise((resolve) => {
        let left = count;
        const tick = () => (--left <= 0 ? resolve() : requestAnimationFrame(tick));
        requestAnimationFrame(tick);
      }),
    n,
  );

const waitUntil = async (fn, predicate, timeoutMs = 10000) => {
  const deadline = Date.now() + timeoutMs;
  let last = await fn();
  while (!predicate(last) && Date.now() < deadline) {
    await waitFrames(3);
    last = await fn();
  }
  return last;
};

/**
 * ⚠ The Markups List's Page column, found by its HEADER. This probe read it as cell 6 until
 * 2026-10-03, when the Label column was added before it: every "which page was it filed
 * against" check then read the DATE cell and failed on correct behaviour. A position is a
 * key that expires the next time anybody adds a column; `probe-markupsroom` already looks its
 * column up by label, and this is that.
 */
const PAGE_COL = await d.page.locator(".mk-table thead tr th").evaluateAll((ths) => ths.findIndex((t) => (t.textContent ?? "").trim() === "Page"));
d.check(PAGE_COL > 2, `the Markups List has a Page column to read (column ${PAGE_COL})`);

/**
 * Red (page 1's ink) and blue (page 2's ink) on the RASTER canvas.
 *
 * ⚠ Found by "which canvas has paper on it", not by "the largest". `CanvasStack`
 * stacks four canvases of IDENTICAL size — raster, wash, markup, interaction —
 * so sorting by area picks whichever the sort happens to leave first, and three
 * of the four are transparent. This probe's first draft did that and reported
 * one paper run where there are two.
 */
const ink = () =>
  d.page.evaluate(() => {
    const canvases = [...document.querySelectorAll("canvas")];
    for (const c of canvases) {
      const ctx = c.getContext("2d", { willReadFrequently: true });
      if (!ctx || !c.width) continue;
      const img = ctx.getImageData(0, 0, c.width, c.height).data;
      let red = 0, blue = 0, paper = 0;
      for (let i = 0; i < img.length; i += 4) {
        const [r, g, b, a] = [img[i], img[i + 1], img[i + 2], img[i + 3]];
        if (a < 8) continue;
        if (r > 200 && g > 200 && b > 200) paper++;
        // The same bounds `probe-stitching.mjs` uses, for the same two inks.
        else if (r > 150 && g < 130 && b < 130 && r - g > 60 && r - b > 60) red++;
        else if (b > 150 && r < 130 && b - r > 60 && b - g > 40) blue++;
      }
      if (paper > 500) return { red, blue, paper };
    }
    return { red: 0, blue: 0, paper: 0 };
  });

/** The page the chrome says we are on, from the status bar's own label. */
const shownPage = async () => {
  const t = await d.page.locator(".sb-pagelabel").first().innerText().catch(() => "");
  const m = t.match(/(\d+)\s*\/\s*(\d+)/);
  return m ? Number(m[1]) : null;
};

/* ── the negative control, in single mode ─────────────────────────────────── */

const single = await ink();
d.check(single.red > 100, `single mode: page 1's red ink is on screen (${single.red} px)`);
d.check(
  single.blue < 20,
  `single mode: page 2's BLUE is absent — the colour test can tell them apart (${single.blue} px)`,
);
d.check((await shownPage()) === 1, "single mode: the chrome says page 1");

/* ── switch to the column, through the menu a person uses ─────────────────── */

await d.page.getByRole("button", { name: "View", exact: true }).click();
// ⚠⚠ A LOCATOR, not a `.click()` inside `evaluate` — the raw form reports
// success from having found *an* element and clicks it sighted or not.
const scrollItem = d.page.locator("button", { hasText: /^Scroll Through Pages/ }).first();
await scrollItem.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
const switched = await scrollItem.isVisible().catch(() => false);
if (switched) await scrollItem.click();
d.check(switched, "View ▸ Scroll Through Pages exists and was clicked");
// Every page's size is fetched before the column can be laid out at all.
await d.page.waitForFunction(
  () => document.querySelectorAll("canvas").length >= 4,
  null,
  { timeout: 10000 },
);
await waitFrames(4);

await d.page.locator('button[aria-label="Fit page"]').click();
await waitUntil(ink, (x) => x.red > 100, 8000);

/**
 * The RASTER canvas's own client rect, and the scale from its backing pixels to
 * client px.
 *
 * ⚠⚠ Not `locator("canvas").last()`. The app has a **0×0** canvas after the
 * viewport's four, so `.last()` yields a degenerate box and every wheel event
 * this probe sent went to `(0, 1014)` — outside the window. The column scrolled
 * for none of them and the probe reported "the chrome never left page 1", which
 * is a finding about the probe wearing the app's clothes.
 */
const surface = await d.page.evaluate(() => {
  const all = [...document.querySelectorAll("canvas")];
  for (let idx = 0; idx < all.length; idx++) {
    const c = all[idx];
    if (c.width < 100) continue;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    const img = ctx.getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 0; i < img.length; i += 400) if (img[i] > 200 && img[i + 1] > 200 && img[i + 2] > 200) n++;
    if (n < 20) continue;
    const r = c.getBoundingClientRect();
    // ⚠ The INDEX too. The anchor search and the check that follows the zoom
    // must read the SAME canvas: `CanvasStack` layers four of identical size,
    // and a "first canvas with enough opaque pixels" rule can pick the raster
    // for one and the markup layer for the other. Comparing a pixel on one
    // canvas with a pixel on another is an instrument that reports motion where
    // there is none.
    return { idx, x: r.x, y: r.y, w: r.width, h: r.height, k: r.height / c.height };
  }
  return null;
});
d.check(surface != null, "the raster canvas was found (and it is not the 0×0 one)");
const centre = { x: surface.x + surface.w / 2, y: surface.y + surface.h / 2 };
await d.page.mouse.move(centre.x, centre.y);

/**
 * Scroll down until the SEAM is in view — both inks at once.
 *
 * ⚠ Adaptive rather than a fixed number of notches. The first draft scrolled a
 * chosen amount and landed on page 3, then reported "the chrome says 3" as a
 * failure of the app; `sample.pdf` has more than two pages, which the probe's
 * author did not know and the fixed number silently encoded.
 */
let seam = await ink();
let steps = 0;
while (steps < 40 && !(seam.red > 100 && seam.blue > 100)) {
  await d.page.mouse.wheel(0, 90);
  await waitFrames(3);
  seam = await ink();
  steps++;
}
d.check(
  seam.red > 100 && seam.blue > 100,
  `THE COLUMN: page 1 (red) and page 2 (blue) are on screen TOGETHER after ${steps} notches — ${seam.red} red, ${seam.blue} blue`,
);
// ⚠ Not vacuous: single mode reaches this state for NO amount of scrolling,
// which is exactly what the negative control above established.
d.check((await shownPage()) === 1, "and page 1 still covers most of the pane, so the chrome still says 1");

/* ── the two sheets are CENTRED on each other, not left-aligned ───────────── */

const measureRuns = () =>
  d.page.evaluate(() => {
  const c = [...document.querySelectorAll("canvas")].find((x) => {
    const ctx = x.getContext("2d", { willReadFrequently: true });
    if (!ctx || !x.width) return false;
    const img = ctx.getImageData(0, 0, x.width, x.height).data;
    let n = 0;
    for (let i = 0; i < img.length; i += 4000) if (img[i] > 200 && img[i + 1] > 200 && img[i + 2] > 200) n++;
    return n > 20;
  });
  if (!c) return [];
  const ctx = c.getContext("2d", { willReadFrequently: true });
  const { width: W, height: H } = c;
  const img = ctx.getImageData(0, 0, W, H).data;
  const isPaper = (x, y) => {
    const i = (y * W + x) * 4;
    return img[i] > 200 && img[i + 1] > 200 && img[i + 2] > 200;
  };
  const out = [];
  let cur = null;
  for (let y = 0; y < H; y++) {
    let min = -1, max = -1;
    for (let x = 0; x < W; x += 2) {
      if (!isPaper(x, y)) continue;
      if (min < 0) min = x;
      max = x;
    }
    // ⚠ A row is a SHEET row only if it is mostly paper. A row crossing the gap
    // still catches a few light pixels of chrome, and treating those as paper
    // is what merges two sheets into one run.
    if (min >= 0 && max - min > W * 0.15) {
      if (!cur) out.push((cur = { cs: [], ws: [], y0: y }));
      cur.cs.push((min + max) / 2);
      cur.ws.push(max - min);
      cur.y1 = y;
    } else cur = null;
  }
  const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
  return out
    .filter((r) => r.cs.length > 8)
    .map((r) => ({ centre: mean(r.cs), width: mean(r.ws), y0: r.y0, y1: r.y1 }));
  });

const runs = await measureRuns();
d.check(runs.length >= 2, `two separate sheets are measurable, with the GAP between them (${runs.length} runs)`);
if (runs.length >= 2) {
  const [a, b] = runs;
  d.check(
    Math.abs(a.centre - b.centre) < 14,
    `the sheets are CENTRED on each other, not left-aligned (centres ${a.centre.toFixed(0)} vs ${b.centre.toFixed(0)} px)`,
  );
  // ⚠ And they are genuinely different widths, so centring was a real question.
  // Two equal sheets agree on their centre however they are aligned — trap 2
  // wearing the probe's own clothes.
  d.check(
    Math.abs(a.width - b.width) > 20,
    `and they are DIFFERENT widths, so centring had something to get wrong (${a.width.toFixed(0)} vs ${b.width.toFixed(0)} px)`,
  );
}

/* ── ⚠⚠ a text selection DRAGGED ACROSS a page boundary ───────────────────── */

/**
 * **The thing one text layer could not do.** The column shipped with a single
 * overlay on the active page, so a reader could see two sheets and select text
 * on only one of them — a drag that crossed the gap simply stopped. One host per
 * visible page is what a DOM `Range` needs in order to span two, because pdf.js
 * lays its spans out in ONE page's coordinate space and no single host can
 * cover two sheets.
 *
 * ⚠ The oracle is the two markups' PAGE COLUMN, not the count. Two highlights
 * is what a working selection produces AND what a selection that quietly landed
 * both boxes on the same sheet produces; only the pages tell those apart, and
 * the second is the failure that looks right on screen.
 */
/**
 * ⚠⚠ **This runs BEFORE the drawing and scrolling checks, and the order is
 * load-bearing** — but the REASON is now known, and it is not the order.
 *
 * ⚠⚠ **A text drag cannot extend while a markup is SELECTED.** Measured
 * 2026-08-21 across six preambles: scrolling alone is harmless; drawing a
 * rectangle breaks it wherever on the sheet it is drawn; drawing one and then
 * pressing Escape works. The drawing checks below leave their markup selected,
 * which is the whole of it.
 *
 * ⚠ The old note here said a stale pointer capture was ruled out *"because a
 * rectangle drawn first does not reproduce it"*. **It does.** See
 * `probe-textdrag.mjs`, which pins the defect, its control, and everything the
 * measurements now rule out.
 */
await d.page.locator('button[aria-label="Fit page"]').click();
await waitUntil(ink, (x) => x.red > 100, 8000);
await d.page.mouse.move(centre.x, centre.y);
// One notch OUT (~3.3×), so page 1's text and page 2's text are on screen together.
await d.page.keyboard.down("Control");
await d.page.mouse.wheel(0, 120);
await d.page.keyboard.up("Control");
await d.page.waitForFunction(
  () => [0, 1].every((pg) => {
    const h = document.querySelector(`.text-layer[data-page="${pg}"]`);
    return !!h && [...h.querySelectorAll("span")].some((x) => x.textContent?.trim());
  }),
  null,
  { timeout: 10000 },
).catch(() => {});

const armedHl = await d.arm("Highlight", { group: /^Annotate/ });
d.check(armedHl, "the Highlight tool armed");
await waitFrames(3);

/** The lowest text run on page 1 and the highest on page 2, in client px. */
const ends = await d.page.evaluate(() => {
  const mid = (el) => {
    const b = el.getBoundingClientRect();
    return { x: b.x + b.width / 2, y: b.y + b.height / 2, t: el.textContent.trim().slice(0, 20) };
  };
  const of = (pg) => {
    const h = document.querySelector(`.text-layer[data-page="${pg}"]`);
    if (!h) return null;
    const spans = [...h.querySelectorAll("span")].filter((x) => x.textContent.trim());
    return spans.length ? spans.map(mid) : null;
  };
  const a = of(0);
  const b = of(1);
  if (!a || !b) return null;
  return { from: a[a.length - 1], to: b[0] };
});
d.check(ends != null, "both pages have their OWN text overlay — two hosts, not one");

if (ends) {
  /**
   * ⚠ Inside the CANVAS, not merely inside the window. The first version tested
   * the window, so a run that had scrolled up behind the toolbar passed as
   * "reachable" — and the drag that followed started on the toolbar and selected
   * nothing on page 1. A probe's precondition has to be the precondition.
   */
  const onCanvas = (p) =>
    p.x > surface.x && p.x < surface.x + surface.w && p.y > surface.y && p.y < surface.y + surface.h;
  d.check(
    onCanvas(ends.from) && onCanvas(ends.to),
    `both runs are inside the canvas, so a drag can reach them — "${ends.from.t}" at y=${Math.round(ends.from.y)} and "${ends.to.t}" at y=${Math.round(ends.to.y)}`,
  );
  /*
   * ⚠⚠ NO DRAG-AND-DROP MAY HIJACK A TEXT SELECTION. Measured on Chromium 1228
   * (Linux), 2026-09-16: the first extension made a real selection under a held
   * button, the browser started a native DRAG of that text (`dragstart`,
   * `pointercancel`), and the selection was cleared. Chromium 1243 never fires it,
   * so "no dragstart was seen" alone passes here without testing anything.
   * So both: every NATIVE dragstart during the drag must be cancelled, and a
   * SYNTHETIC, cancellable one dispatched mid-drag must be cancelled too — which
   * exercises the guard on every host, whether or not its browser would start a drag.
   */
  await d.page.evaluate(() => {
    window.__dnd = { native: [], synthetic: null };
    window.addEventListener("dragstart", (e) => {
      if (e.isTrusted) setTimeout(() => window.__dnd.native.push(e.defaultPrevented), 0);
    }, true);
  });
  await d.page.mouse.move(ends.from.x, ends.from.y);
  await d.page.mouse.down();
  for (let i = 1; i <= 12; i++) {
    await d.page.mouse.move(
      ends.from.x + ((ends.to.x - ends.from.x) * i) / 12,
      ends.from.y + ((ends.to.y - ends.from.y) * i) / 12,
    );
    await d.page.waitForTimeout(30);
    if (i === 6) {
      await d.page.evaluate((p) => {
        const target = document.elementFromPoint(p.x, p.y) || document.body;
        const ev = new DragEvent("dragstart", { bubbles: true, cancelable: true });
        target.dispatchEvent(ev);
        window.__dnd.synthetic = ev.defaultPrevented;
      }, { x: ends.from.x + ((ends.to.x - ends.from.x) * 6) / 12, y: ends.from.y + ((ends.to.y - ends.from.y) * 6) / 12 });
    }
  }
  await d.page.mouse.up();
  const dnd = await d.page.evaluate(() => window.__dnd);
  d.check(
    dnd.synthetic === true,
    `⚠⚠ a dragstart DURING a text drag is CANCELLED — dispatched mid-drag so the guard is tested on every host (${JSON.stringify(dnd)})`,
  );
  d.check(
    dnd.native.every((prevented) => prevented === true),
    `…and every NATIVE dragstart the browser raised was cancelled too (${dnd.native.length} raised on this host)`,
  );
  await d.page.waitForFunction(
    () => [...document.querySelectorAll("tbody tr")].filter((r) => r.innerText.split("\t")[2]?.trim() === "Highlight").length >= 2,
    null,
    { timeout: 5000 },
  ).catch(() => {});

  const rows = await d.page.locator("tbody tr").evaluateAll((rs) =>
    rs.map((r) => r.innerText.split("\t").map((x) => x.trim())),
  );
  const pages = rows.filter((r) => r[2] === "Highlight").map((r) => r[PAGE_COL]);
  d.check(
    pages.length >= 2,
    `the selection crossed the gap and produced highlights on both sheets (${pages.length} rows)`,
  );
  d.check(
    new Set(pages).size >= 2,
    `AND THEY ARE ON DIFFERENT PAGES — the half on page 2 was not filed against page 1 (pages ${JSON.stringify(pages)})`,
  );

  /*
   * ⚠⚠ A TEXT DRAG OUTLIVES THE CANVAS. Until 51a7eccd, `onPointerLeave` finished any
   * gesture as a release, so a text drag that strayed past the canvas edge ended
   * there — its selection cut short and its highlights COMMITTED mid-gesture. The
   * drag below goes out above the canvas and comes back to finish on page 2.
   */
  const highlightRows = async () =>
    (await d.page.locator("tbody tr").evaluateAll((rs) => rs.map((r) => r.innerText.split("\t").map((x) => x.trim()))))
      .filter((r) => r[2] === "Highlight");
  const beforeExcursion = (await highlightRows()).length;
  const outside = { x: ends.from.x, y: surface.y - 12 };
  const outsideIsOff = await d.page.evaluate((p) => {
    const el = document.elementFromPoint(p.x, p.y);
    return !!el && !el.closest(".viewport");
  }, outside);
  d.check(outsideIsOff, `PRECONDITION — the excursion point (${Math.round(outside.x)},${Math.round(outside.y)}) is OFF the viewport`);

  await d.page.mouse.move(ends.from.x, ends.from.y);
  await d.page.mouse.down();
  await d.page.mouse.move(ends.from.x + 4, ends.from.y + 6);
  await waitFrames(2);
  for (let i = 1; i <= 6; i++) {
    await d.page.mouse.move(ends.from.x, ends.from.y + ((outside.y - ends.from.y) * i) / 6);
    await d.page.waitForTimeout(30);
  }
  await waitFrames(4);
  const midway = await d.page.evaluate(() => ({ collapsed: window.getSelection()?.isCollapsed ?? true }));
  const rowsWhileOutside = (await highlightRows()).length;
  d.check(
    rowsWhileOutside === beforeExcursion,
    `⚠⚠ leaving the canvas mid-drag COMMITS NOTHING — the gesture is not over (${beforeExcursion} → ${rowsWhileOutside} highlight rows)`,
  );
  d.check(!midway.collapsed, `…and the selection is still alive while the pointer is off the canvas (${JSON.stringify(midway)})`);
  for (let i = 1; i <= 10; i++) {
    await d.page.mouse.move(outside.x + ((ends.to.x - outside.x) * i) / 10, outside.y + ((ends.to.y - outside.y) * i) / 10);
    await d.page.waitForTimeout(30);
  }
  await d.page.mouse.up();
  await d.page.waitForFunction(
    (prev) => [...document.querySelectorAll("tbody tr")].filter((r) => r.innerText.split("\t")[2]?.trim() === "Highlight").length >= prev + 2,
    beforeExcursion,
    { timeout: 5000 },
  ).catch(() => {});
  const addedRows = (await highlightRows()).slice(beforeExcursion).map((r) => r[PAGE_COL]);
  d.check(
    addedRows.length >= 2 && new Set(addedRows).size >= 2,
    `⚠⚠ back on the sheet and released on page 2, the drag highlights BOTH sheets — it survived the excursion (new rows on pages ${JSON.stringify(addedRows)})`,
  );
}

/* ── ⚠⚠ a markup lands on the sheet under the POINTER, not on `currentPage` ── */

/**
 * **The assertion this probe exists for.** Everything above can pass on a
 * viewport that merely PAINTS a column while every click still belongs to
 * `currentPage` — which is what ~20 call sites in `Viewport.tsx` assumed, and
 * the failure is invisible: the markup appears exactly where it was drawn and
 * is filed against the wrong sheet.
 *
 * ⚠ The chrome says page 1 here (checked above), so "the page under the
 * pointer" and "the current page" give DIFFERENT answers. A probe that drew on
 * page 2 while page 2 was also the current page could not tell them apart.
 */
// ⚠ Back to the seam and re-measured: the text check above scrolled and zoomed,
// so `runs` describes a view that is gone. Reusing it would aim this drag at
// wherever those canvas coordinates now happen to fall.
//
// ⚠ Fit page alone — no "First page" click. That button is DISABLED on page 1,
// which is where the text check leaves this pane, and Playwright waits 30s on a
// disabled control before failing with a timeout that reads like a hung app.
await d.page.locator('button[aria-label="Fit page"]').click();
await waitUntil(ink, (x) => x.red > 100, 8000);
await d.page.mouse.move(centre.x, centre.y);
{
  let seen = await ink();
  let n = 0;
  while (n < 40 && !(seen.red > 100 && seen.blue > 100)) {
    await d.page.mouse.wheel(0, 90);
    await waitFrames(3);
    seen = await ink();
    n++;
  }
}
await waitFrames(4);
/**
 * ⚠ Keep scrolling until page 2's band is big enough to DRAW in. The ink test
 * above is satisfied by a 13 px sliver of page 2 — enough blue to prove the
 * column, nowhere near enough to hold a rectangle — and a drag that starts
 * above such a band starts in the GAP, where the app correctly refuses to
 * retarget. A precondition the check needs is a precondition the check must
 * establish, not one it may inherit.
 */
let bands = await measureRuns();
for (let n = 0; n < 20 && (bands.length < 2 || bands[1].y1 - bands[1].y0 < 60); n++) {
  await d.page.mouse.wheel(0, 90);
  await waitFrames(3);
  bands = await measureRuns();
}
d.check(
  bands.length >= 2 && bands[1].y1 - bands[1].y0 >= 60,
  `back at the seam with a page-2 band big enough to draw in (${bands.length} runs, ${
    bands[1] ? Math.round(bands[1].y1 - bands[1].y0) : 0
  } px tall)`,
);
if (bands.length >= 2) {
  const second = bands[1];
  /**
   * ⚠⚠ The drag must START well INSIDE page 2's band, and the first version did
   * not: it began 15 px above the band's centre, which on a shallow sliver of
   * page 2 is in the GAP. `retargetFromPointer` correctly refuses there — a
   * click between two sheets belongs to neither — so the active page stayed
   * where it was and the markup was filed against page 1. The probe then
   * reported the app doing exactly what this check exists to catch.
   */
  const bandTop = surface.y + second.y0 * surface.k;
  const bandBot = surface.y + second.y1 * surface.k;
  const y = (bandTop + bandBot) / 2;
  const x = surface.x + second.centre * surface.k;
  const dy = Math.min(15, (bandBot - bandTop) / 4);
  const armed = await d.arm("Rectangle", { group: /^Draw/ });
  d.check(armed, "the Rectangle tool armed");
  if (armed) {
    await d.page.mouse.move(x - 40, y - dy);
    await d.page.mouse.down();
    for (let i = 1; i <= 8; i++) {
      await d.page.mouse.move(x - 40 + (80 * i) / 8, y - dy + (2 * dy * i) / 8);
      await d.page.waitForTimeout(25);
    }
    await d.page.mouse.up();
    await d.page.waitForFunction(
      () => [...document.querySelectorAll("tbody tr")].some((r) => r.innerText.split("\t")[2]?.trim() === "Rectangle"),
      null,
      { timeout: 5000 },
    ).catch(() => {});
    // ⚠ The RECTANGLE's row, not row 1. The text check above has already put two
    // highlights in this list, and `.first()` reads one of those — which reported
    // "filed against page 1" about a markup this check never drew.
    const rect = await d.page.locator("tbody tr").evaluateAll((rs) =>
      rs.map((r) => r.innerText.split("\t").map((x) => x.trim())).filter((c) => c[2] === "Rectangle"),
    );
    d.check(rect.length === 1, `exactly one Rectangle is in the list (${rect.length})`);
    d.check(
      rect[0]?.[PAGE_COL] === "2",
      `THE MARKUP IS FILED AGAINST THE SHEET IT WAS DRAWN ON, not the current page — page column "${rect[0]?.[PAGE_COL] ?? "?"}", drawn inside the band y=${Math.round(bandTop)}…${Math.round(bandBot)}`,
    );
  }
}

/* ── the page number follows the scroll, with nothing clicked ─────────────── */

await d.page.mouse.move(centre.x, centre.y);
let seen = await shownPage();
let more = 0;
while (more < 40 && seen === 1) {
  await d.page.mouse.wheel(0, 160);
  await waitFrames(3);
  seen = await shownPage();
  more++;
}
d.check(seen === 2, `scrolling ALONE moved the chrome to page 2 (reads "Page ${seen}")`);

/* ── ⚠ what this probe does NOT check, and why ────────────────────────────── */

/**
 * **Cursor-anchored zoom is NOT checked here, and the reason is a finding about
 * the instrument rather than about the app.**
 *
 * `docs/TODO.md` C6 names "anchoring across a zoom change" as one of the two
 * timing failures. A pixel oracle for it was written and thrown away: anchor on
 * a blue pixel of page 2, zoom, assert that pixel is still blue. It failed, and
 * the app was correct.
 *
 * ⚠ **One Playwright wheel notch is `deltaY = -120`, which through
 * `wheelZoomSpeed` is a 3.3× zoom — three notches is 36×.** At that zoom a
 * ±8 px window is a fifth of a source pixel. But the tolerance was not the real
 * problem: at fit zoom this fixture's line work is THINNER THAN A PIXEL, so
 * almost every "blue" pixel on the canvas is a downscaled BLEND of a stroke and
 * the paper beside it. Zoom in and the blend resolves to the paper. The check
 * was measuring the fixture's line weight.
 *
 * ⚠⚠ What was measured instead, and it is decisive: the wheel handler's own
 * inputs and outputs were logged, and `offset' = c − (c − offset)·f` held **to
 * the decimal on both axes** — while `drawStack` places every sheet at exactly
 * `offset + scale · box`. Those two together ARE anchoring; there is nothing
 * left for a pixel to disagree with. The check above that a markup lands on the
 * sheet under the pointer covers the column-aware mapping from the other side.
 *
 * ⚠ The rest of that failure mode — what the column looks like WHILE the raster
 * catches up, and whether a raster for a page that scrolled away is cancelled —
 * is not judgeable from pixels after the fact. **It needs a human at a screen**,
 * which is what C6 said from the start.
 */

/* ── the END STOPS: a column's scroll must not run off the document ──────── */

/**
 * ⚠⚠ **This state shipped, and every check in this file walked straight past
 * it.** The probe scrolls the column and asserts what lands on screen, but it
 * never scrolled PAST the last sheet — so the one gesture that breaks the view
 * was outside the coverage. Rule 22, in the probe rather than in the app.
 *
 * Measured before the fix, on the 21-sheet architectural set: twelve notches put
 * the raster canvas **100% transparent**, and it stayed 100% through +10 s,
 * through further notches, and through scrolling all the way back to page 1 —
 * because the way back is as unbounded as the way out, and the reader cannot see
 * how far past the end they are. Only Fit page recovered it. Nothing threw.
 *
 * ⚠ The oracle is "is there any paper on the raster canvas", not a page number.
 * The chrome reported **Page 1/21 while the window was empty**, so the page
 * indicator is exactly the thing that cannot see this.
 */
const paperPct = () =>
  d.page.evaluate(() => {
    const c = document.querySelector("canvas");
    const px = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
    let drawn = 0;
    for (let i = 3; i < px.length; i += 4) if (px[i] !== 0) drawn++;
    return Math.round((drawn / (px.length / 4)) * 100);
  });

await d.page.mouse.move(centre.x, centre.y);
for (let i = 0; i < 30; i++) await d.page.mouse.wheel(0, 1200);
const atBottom = await waitUntil(paperPct, (p) => p > 20, 6000);
d.check(atBottom > 20, `scrolling far past the LAST sheet leaves paper on screen (${atBottom}% drawn)`);

for (let i = 0; i < 40; i++) await d.page.mouse.wheel(0, -1200);
const atTop = await waitUntil(paperPct, (p) => p > 20, 6000);
d.check(atTop > 20, `…and scrolling far past the FIRST sheet does too (${atTop}% drawn)`);

/**
 * ⚠ The control. A clamp that pinned the offset to one end would pass both
 * checks above while making the column unscrollable — so this asserts the view
 * still MOVES between the two extremes. Without it, `return Math.min(slack, 0)`
 * (snap to the near end) is a green mutation here.
 */
const topShot = await d.page.evaluate(() => {
  const c = document.querySelector("canvas");
  return c.getContext("2d").getImageData(0, 0, c.width, Math.min(60, c.height)).data.join(",").length;
});
for (let i = 0; i < 6; i++) await d.page.mouse.wheel(0, 1200);
const movedShot = await waitUntil(
  () =>
    d.page.evaluate(() => {
      const c = document.querySelector("canvas");
      return c.getContext("2d").getImageData(0, 0, c.width, Math.min(60, c.height)).data.join(",").length;
    }),
  (len) => len !== topShot,
  6000,
);
d.check(topShot !== movedShot, "…and the column still SCROLLS between the two ends — the clamp is not a pin");


/* ── ⚠⚠⚠ LAST, and zoomed out: text selection below the drag-select threshold ── */
/* ⚠ At the END because zooming out this far cannot be undone exactly near the
   minimum zoom: the first version sat inside the text section, and a later check
   ("scrolling alone moved the chrome to page 2") then read "Page 3". */
d.check(await d.arm("Highlight", { group: /^Annotate/ }), "the Highlight tool armed again, for the zoomed-out drag");
await waitFrames(3);
/* The scroll checks above leave the column anywhere, so start from the TOP: page 1
   and page 2 must both have text layers before the drag can mean anything. */
await d.page.mouse.move(centre.x, centre.y);
for (let i = 0; i < 40; i++) await d.page.mouse.wheel(0, -1200);
await waitUntil(ink, (x) => x.red > 100, 6000);
await d.page.locator('button[aria-label="Fit page"]').click();
await waitUntil(ink, (x) => x.red > 100, 6000);

/*
 * ⚠⚠⚠ ZOOMED OUT, ON PURPOSE — and the precondition is the SCALE, not the zoom.
 * Measured 2026-09-16: a browser's native drag-select stops starting when the
 * text is small on screen (text-layer scale 0.2335 failed, 0.2449 worked). The
 * check above only met that threshold BY ACCIDENT, after `07e40369`'s reserved
 * bar shrank the fitted page — so a later layout change could lift the default
 * back over it and this probe would stop testing the defect without a word.
 * This drag asserts it is BELOW the threshold before it asserts anything else.
 */
const before = (await d.page.locator("tbody tr").evaluateAll((rs) =>
  rs.map((r) => r.innerText.split("\t").map((x) => x.trim())),
)).filter((r) => r[2] === "Highlight").length;
await d.page.mouse.move(centre.x, centre.y);
await d.page.keyboard.down("Control");
for (let i = 0; i < 2; i++) await d.page.mouse.wheel(0, 120);
await d.page.keyboard.up("Control");
await d.page.waitForFunction(
  () => {
    const h = document.querySelector('.text-layer[data-page="0"]');
    const m = h && /matrix\(([^,]+)/.exec(getComputedStyle(h).transform);
    return !!m && Number(m[1]) < 0.2;
  },
  null,
  { timeout: 8000 },
).catch(() => {});
/* Nudge down until BOTH sheets have text on screen — zoomed out, a few notches at most. */
for (let n = 0; n < 20; n++) {
  const both = await d.page.evaluate(() =>
    [0, 1].every((pg) => {
      const h = document.querySelector(`.text-layer[data-page="${pg}"]`);
      return !!h && [...h.querySelectorAll("span")].some((x) => x.textContent.trim());
    }),
  );
  if (both) break;
  await d.page.mouse.wheel(0, 90);
  await waitFrames(4);
}
const small = await d.page.evaluate(() => {
  const scaleOf = (pg) => {
    const h = document.querySelector(`.text-layer[data-page="${pg}"]`);
    const m = h && /matrix\(([^,]+)/.exec(getComputedStyle(h).transform);
    return m ? Number(m[1]) : null;
  };
  const mid = (el) => {
    const b = el.getBoundingClientRect();
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  };
  const runs = (pg) => {
    const h = document.querySelector(`.text-layer[data-page="${pg}"]`);
    const sp = h ? [...h.querySelectorAll("span")].filter((x) => x.textContent.trim()) : [];
    return sp.length ? sp.map(mid) : null;
  };
  const a = runs(0);
  const b = runs(1);
  return { scale: scaleOf(0), from: a && a[a.length - 1], to: b && b[0] };
});
d.check(
  small.scale !== null && small.scale < 0.2 && !!small.from && !!small.to,
  `PRECONDITION — zoomed out, the text layer is BELOW the measured drag-select threshold (scale ${small.scale}), with text on both sheets`,
);
if (small.from && small.to) {
  await d.page.mouse.move(small.from.x, small.from.y);
  await d.page.mouse.down();
  for (let i = 1; i <= 12; i++) {
    await d.page.mouse.move(
      small.from.x + ((small.to.x - small.from.x) * i) / 12,
      small.from.y + ((small.to.y - small.from.y) * i) / 12,
    );
    await d.page.waitForTimeout(30);
  }
  await d.page.mouse.up();
  await d.page.waitForFunction(
    (prev) => [...document.querySelectorAll("tbody tr")].filter((r) => r.innerText.split("\t")[2]?.trim() === "Highlight").length >= prev + 2,
    before,
    { timeout: 5000 },
  ).catch(() => {});
  const rows2 = await d.page.locator("tbody tr").evaluateAll((rs) =>
    rs.map((r) => r.innerText.split("\t").map((x) => x.trim())),
  );
  const pages2 = rows2.filter((r) => r[2] === "Highlight").map((r) => r[PAGE_COL]);
  const added = pages2.slice(before);
  d.check(
    added.length >= 2 && new Set(added).size >= 2,
    `⚠⚠ ZOOMED OUT, the cross-sheet drag STILL selects and highlights both sheets — the drag is extended by the app, not left to the browser (new rows on pages ${JSON.stringify(added)})`,
  );
}

process.exit(await d.report("continuous scroll"));
