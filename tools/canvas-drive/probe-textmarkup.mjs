/**
 * PROBE — the four text markups (§1426-1432), applied from Search ▸ Check
 * Options and measured against the glyphs they mark.
 *
 * These shipped with their line weights and the squiggle's amplitude/period
 * **chosen, not verified** — HANDOFF said so in as many words — and they are not
 * in `BB_test.pdf`, so no fixture test could reach them. What that leaves
 * unchecked is not the model (`textMarkupChecked.ts` has its own tests) but the
 * only thing that matters about a decoration: WHERE IT LANDS ON THE TEXT.
 *
 * ## ⚠⚠ The oracle: an underline and a strikethrough must be TELLABLE APART
 *
 * Not "does it draw something" — it always drew something, and that is why this
 * went unnoticed. Measured 2026-08-11, the underline for "Sheet" sat 6.5px ABOVE
 * a baseline 50px below the cap line: it crossed the letterforms, so it WAS a
 * strikethrough, and a probe asserting "a rule appeared" would have passed on
 * it. The property is positional and mutually exclusive:
 *
 *   - an UNDERLINE's rule sits below the glyph ink (the word has no descenders)
 *   - a STRIKEOUT's rule sits inside it
 *   - a SQUIGGLY sits below it like an underline, and oscillates
 *
 * Cause, for whoever breaks it next: a search rect stops at the BASELINE
 * (`getPageTextRuns` builds a run at `y = transform[5]`, height the em), while
 * the renderer's 0.92/0.55 placement fractions are written against a quad
 * spanning descender to ascender — what `/QuadPoints` means to every other
 * reader. Two producers of a text-markup box disagreed about what the box meant.
 *
 * ⚠ "Sheet" on sample.pdf p1 is the target BECAUSE it has no descenders: the ink
 * block's bottom is then the baseline itself, and "below the ink" needs no font
 * metrics to mean "below the baseline".
 *
 *   node tools/canvas-drive/probe-textmarkup.mjs      (see README.md for setup)
 */
import { open } from "./drive.mjs";

const TERM = "Sheet";
const d = await open();
const { page } = d;

/* ── apply one style to every hit, through the real menu ───────────────────── */

/**
 * ⚠ Click the "Search" BUTTON, and check the result list's own <mark>. Pressing
 * Enter in the field did not re-run the search: the input read the new term
 * while the previous term's results stayed on screen, so a second pass re-marked
 * the FIRST term's hits and still reported "11 markups applied". A probe that
 * trusted that count photographed one word twice and called it two.
 */
async function search(term) {
  // ⚠ `d.accel`, not a literal — on macOS Find is ⌘F and this probe reported
  // the search broken while it worked. See `drive.mjs`'s `accel`.
  await page.keyboard.press(`${d.accel}+f`);
  await page.waitForTimeout(600);
  await page.keyboard.press(`${d.accel}+a`);
  await page.keyboard.type(term);
  await page.locator("button", { hasText: /^Search$/ }).first().click();
  await page.waitForTimeout(3000);
  const mark = await page.evaluate(
    () => document.querySelector(".pnl-search-text mark")?.textContent?.trim() ?? "",
  );
  return mark.toLowerCase() === term.toLowerCase();
}

/** A row-menu item. The four styles live here, not in the Check Options dropdown. */
async function rowMenu(re) {
  await page.locator(".pnl-search-hit").first().click({ button: "right" });
  await page.waitForTimeout(500);
  const item = page.locator(".context-menu .uisel-option", { hasText: re }).first();
  if (!(await item.count())) return null;
  if ((await item.getAttribute("aria-disabled")) === "true") return null;
  const label = (await item.innerText()).trim();
  await item.click();
  await page.waitForTimeout(800);
  return label;
}

/**
 * ⚠ CLEAR the search before measuring. The ACTIVE hit paints its own wash over
 * exactly the rect the markup occupies, and its bottom edge is a horizontal dark
 * line that reads precisely like a rule. The first run of this probe measured
 * the search overlay and reported the markup as correct.
 */
let zoomed = false;

async function applyAndSettle(style) {
  /**
   * ⚠⚠ THE LAYER MUST BE EMPTY FIRST. An earlier version measured one style per
   * PAGE RELOAD — and a reload does not clear the scene, so by the third style
   * the markup layer held all three at once and the bbox was their union. It
   * read as the squiggly sitting 5px above the baseline when it sits 6px below.
   * The standalone runs were clean only because each used a fresh browser.
   */
  d.check((await d.countRows()) === 0, `${style}: the scene starts empty`);
  d.check(await search(TERM), `the search for "${TERM}" actually re-ran`);
  d.check(!!(await rowMenu(/^Check all/)), "Check all");
  const applied = await rowMenu(new RegExp(`^${style} Checked`));
  d.check(!!applied, `${style} Checked is offered and enabled — "${applied}"`);
  await page.locator(".pnl-search-hit").first().click();
  await page.waitForTimeout(800);
  await page.locator("button", { hasText: /^Clear$/ }).first().click();
  await page.waitForTimeout(600);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(400);
  // Once only — zoom persists, and re-zooming per style would compound it.
  if (!zoomed) {
    for (let i = 0; i < 6; i++) {
      await page.evaluate(() => {
        [...document.querySelectorAll("button")].find((x) => x.innerText.trim() === "+")?.click();
      });
      await page.waitForTimeout(400);
    }
    zoomed = true;
  }
  await page.waitForTimeout(2000);
}

/** Undo the whole application, so the next style measures its own marks alone. */
async function clearScene(style) {
  for (let i = 0; i < 15 && (await d.countRows()) > 0; i++) {
    await page.keyboard.press("Control+z");
    await page.waitForTimeout(700);
  }
  d.check((await d.countRows()) === 0, `${style}: undone, leaving nothing behind`);
}

/* ── measure the mark against the line it marks ────────────────────────────── */

function measure({ w: W, h: H, raster, markup }) {
  const painted = (x, y) => markup[(y * W + x) * 4 + 3] > 24;
  let left = W, right = -1, top = H, bottom = -1;
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      if (!painted(x, y)) continue;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      if (y > bottom) bottom = y;
    }
  if (right < 0) return null;

  // Per-column centreline: flat for a rule, oscillating for a squiggle.
  const mids = [];
  for (let x = left; x <= right; x++) {
    let t = -1, b = -1;
    for (let y = 0; y < H; y++) {
      if (!painted(x, y)) continue;
      if (t < 0) t = y;
      b = y;
    }
    if (t >= 0) mids.push((t + b) / 2);
  }
  let reversals = 0;
  for (let i = 2; i < mids.length; i++) {
    const a = Math.sign(mids[i - 1] - mids[i - 2]);
    const b = Math.sign(mids[i] - mids[i - 1]);
    if (a && b && a !== b) reversals++;
  }

  /**
   * The marked line, as an ink BLOCK in the markup's own columns rather than a
   * fixed window. ⚠ A fixed band cannot serve both cases: on p1 the neighbouring
   * text is 231px away, in p10's paragraph the next line is ~22px away, and a
   * band wide enough for the first swallowed the second — the "descender"
   * measured was the following line's ascender.
   */
  const ink = (x, y) => {
    const i = (y * W + x) * 4;
    return raster[i + 3] > 24 && (raster[i] < 200 || raster[i + 1] < 200 || raster[i + 2] < 200);
  };
  const paper = (x, y) => {
    const i = (y * W + x) * 4;
    return raster[i + 3] > 24 && raster[i] > 200 && raster[i + 1] > 200 && raster[i + 2] > 200;
  };
  const inkRow = [];
  for (let y = 0; y < H; y++) {
    inkRow[y] = false;
    for (let x = left; x <= right; x++) {
      if (!ink(x, y)) continue;
      // Only ink that is ON the sheet — the app's surround is dark too.
      let onSheet = false;
      for (let k = y - 1; k >= Math.max(0, y - 80); k--) if (paper(x, k)) { onSheet = true; break; }
      if (onSheet) { inkRow[y] = true; break; }
    }
  }
  const runs = [];
  for (let y = 0; y < H; y++) {
    if (!inkRow[y]) continue;
    const s = y;
    while (y + 1 < H && inkRow[y + 1]) y++;
    runs.push({ top: s, bottom: y });
  }
  const c = (top + bottom) / 2;
  const near = (r) => (c < r.top ? r.top - c : c > r.bottom ? c - r.bottom : 0);
  const glyphs = runs.sort((p, q) => near(p) - near(q))[0] ?? null;
  return {
    top,
    bottom,
    centre: c,
    reversals,
    /** How far the centreline wanders: 0 for a rule, the wave height for a squiggle. */
    swing: mids.length ? +(Math.max(...mids) - Math.min(...mids)).toFixed(1) : 0,
    glyphs,
    /**
     * ⚠ The only cross-style comparable. Absolute canvas y is NOT: the view
     * re-centres on the hit between styles, and comparing raw centres called a
     * correct underline and a correct strikeout identical at y=341 because the
     * page had scrolled 30px between the two measurements.
     */
    belowBaseline: glyphs ? +(c - glyphs.bottom).toFixed(1) : null,
  };
}

async function shape(style) {
  await applyAndSettle(style);
  // ⚠ `measure` is serialized into the page — it must stay self-contained.
  const m = await d.onLayers(measure);
  d.check(!!m, `${style}: something was actually drawn on the markup layer`);
  if (m) d.check(!!m.glyphs, `${style}: the marked line was located on the page`);
  return m;
}

/* ── one style at a time, each undone before the next ──────────────────────── */

const only = process.env.STYLE ? [process.env.STYLE] : ["Underline", "Strikethrough", "Squiggly"];
const results = {};
for (const s of only) {
  results[s] = await shape(s);
  await clearScene(s);
}

/* ── the fourth style: a HIGHLIGHT must let the words read through ─────────── */

/**
 * ⚠⚠ A highlight is a MARKER, not a block. It is painted with a canvas
 * `multiply`, which needs a destination to multiply with — and on the markup
 * layer, whose destination is transparent, multiply degenerates to source-over
 * and the wash came out flatly OPAQUE over the words it highlighted. The fix is
 * `CanvasStack`'s `wash` layer, which carries a CSS `mix-blend-mode: multiply`.
 *
 * So this composites the layers the way the screen does — raster, then wash
 * MULTIPLIED, then markup — and asserts the glyphs survive it. That also covers
 * the export snapshot path, which does the same composite by hand.
 *
 * ⚠ It separately asserts the markup layer is EMPTY where the wash is. The first
 * attempt drew the wash on both layers: blended underneath, opaque on top. The
 * screen looked exactly as broken as before, and only "who painted this pixel"
 * told the two apart.
 */
if (!process.env.STYLE) {
  await applyAndSettle("Highlight");
  const h = await d.onLayers(({ w: W, h: H, raster, wash, markup }) => {
    if (!wash) return { noWashLayer: true };
    const lum = (a, i) => 0.299 * a[i] + 0.587 * a[i + 1] + 0.114 * a[i + 2];
    let washPx = 0, markupOverWash = 0, darkUnderWash = 0, litUnderWash = 0;
    for (let p = 0; p < W * H; p++) {
      const i = p * 4;
      if (wash[i + 3] <= 24) continue;
      washPx++;
      if (markup[i + 3] > 24) markupOverWash++;
      /**
       * raster × wash (multiply), THEN the markup layer over it (source-over) —
       * the whole stack, in order. ⚠ The markup step is not optional: without it
       * this read "the words show through" while an opaque duplicate on the
       * markup layer was hiding them, and only the pixel-ownership check above
       * failed. Modelling the full stack makes this assertion the end-to-end one.
       */
      const blended = lum(raster, i) * (lum(wash, i) / 255);
      const a = markup[i + 3] / 255;
      const c = blended * (1 - a) + lum(markup, i) * a;
      if (c < 120) darkUnderWash++;
      else if (c > 200) litUnderWash++;
    }
    return { washPx, markupOverWash, darkUnderWash, litUnderWash };
  });
  d.check(!h?.noWashLayer, "there IS a wash layer (a canvas with mix-blend-mode: multiply)");
  if (h && !h.noWashLayer) {
    d.check(h.washPx > 500, `the highlight painted a wash — ${h.washPx} px`);
    d.check(
      h.markupOverWash === 0,
      `and painted NOTHING opaque over it — ${h.markupOverWash} markup px inside the wash` +
        ` (a double-draw looks identical to the original bug)`,
    );
    d.check(
      h.darkUnderWash > 100,
      `THE WORDS READ THROUGH — ${h.darkUnderWash} px of glyph ink survive the wash` +
        ` (an opaque block leaves none)`,
    );
    d.check(h.litUnderWash > 100, `and the wash is actually there — ${h.litUnderWash} px of lit paper under it`);
  }
  await clearScene("Highlight");
}

const u = results.Underline;
const s = results.Strikethrough;
const q = results.Squiggly;

if (u?.glyphs) {
  d.check(
    u.belowBaseline > 0,
    `UNDERLINE is below the glyphs — ${u.belowBaseline}px past where "${TERM}" ink ends` +
      ` (it was 6.5px ABOVE the baseline, i.e. a strikethrough)`,
  );
}
if (s?.glyphs) {
  d.check(
    s.centre > s.glyphs.top && s.centre < s.glyphs.bottom,
    `STRIKETHROUGH crosses the glyphs — centre sits ${-s.belowBaseline}px above the baseline, inside the letters`,
  );
}
if (u?.glyphs && s?.glyphs) {
  // The bug in one line: these two were BOTH inside the letters — same kind of
  // mark, drawn twice. If they ever stop separating, they are not two styles.
  d.check(
    u.belowBaseline > s.belowBaseline,
    `and the two are distinguishable — underline ${u.belowBaseline}px below the baseline, strikeout ${s.belowBaseline}px`,
  );
}
if (q?.glyphs) {
  d.check(q.belowBaseline > 0, `SQUIGGLY is below the glyphs — ${q.belowBaseline}px past where the ink ends`);
  /**
   * ⚠ Amplitude, not the reversal count. Reversals are noisy — the same squiggle
   * measured 7 and then 4 across two runs, because a flat column pair scores no
   * sign change — so a threshold near the noise would flake. The centreline's
   * total swing is ~13px for a squiggle and exactly 0 for a rule.
   */
  d.check(q.swing > 4, `SQUIGGLY actually oscillates — centreline swings ${q.swing}px (a rule swings 0)`);
  d.check(u ? q.swing > u.swing * 4 : true, `and a rule does not — underline swings ${u?.swing}px`);
}

process.exit(await d.report("the four text markups, measured against the glyphs they mark"));
