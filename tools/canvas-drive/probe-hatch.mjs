/**
 * PROBE — **§"Hatch / fill patterns": the control, and that choosing one CHANGES THE INK.**
 *
 * ## ⚠⚠⚠ THE ROW THIS CLOSES SAID *ABSENT*
 *
 * `COMMAND_REGISTER.html`: *"Hatch / fill patterns — distinguishing takeoff
 * regions by pattern, not only colour — Revu — **Absent**"*. The engine, the
 * save path, the XFDF twin and a real PDF tiling pattern are covered by unit
 * tests; **what only a probe can answer is whether a user can reach it.**
 *
 * ⚠⚠ That is the whole reason this file exists rather than one more assertion in
 * `hatchBake.test.ts`. On 2026-09-03 this repo found FOUR capabilities that were
 * written, unit-tested and unreachable — §138, Preflight, `recentFilesStore.remove`
 * and `addTag`/`moveTag`. **A test is a caller; it is not a door.**
 *
 * ## ⚠⚠ THE CHECK IS INK ON THE MARKUP LAYER, NOT THE SELECT'S VALUE
 *
 * Reading the dropdown back after setting it proves the dropdown works. The
 * claim is that the SHEET changes, so the measurement is pixels on the markup
 * canvas: a hatched rectangle must carry materially more ink than the same
 * rectangle solid, and must return to its old count when set back to Solid.
 *
 *   node tools/canvas-drive/probe-hatch.mjs   (see README.md for setup)
 */
import { open } from "./drive.mjs";
const d = await open();
const page = d.page;

const patternCtl = () => page.locator('[aria-label="Hatch / fill pattern"]');
/**
 * The markup layer's COLOUR, not merely its coverage.
 *
 * ⚠⚠ **Counting alpha-positive pixels cannot see this feature at all**, and the
 * first version of this probe did exactly that: it reported `36034 → 36034` and
 * read as a hatch that never rendered. A hatch is drawn INSIDE a region that is
 * already filled, so it changes no pixel's *presence* — only its colour.
 * ▶ *An oracle that measures coverage is blind to a change in ink.* The same
 * shape as `hatchBake.test.ts`'s scanline, which was blind to horizontal
 * stripes because it ran along them.
 *
 * ⚠ `sum` is the discriminator; `n` is kept because a pattern that somehow
 * erased the fill would keep the sum plausible while coverage collapsed.
 */
const ink = () =>
  d.onLayers(({ w, h, markup }) => {
    let n = 0;
    let sum = 0;
    for (let i = 0; i < markup.length; i += 4) {
      if (markup[i + 3] > 16) n++;
      sum += markup[i] + markup[i + 1] + markup[i + 2];
    }
    return { n, sum, w, h };
  });

d.check(await d.arm("Rectangle", { group: /^Markup/ }), "the Rectangle tool armed");
await page.waitForTimeout(400);

/*
 * ⚠⚠ THE MUST-MISS, and it is checked FIRST so it cannot be satisfied by a
 * control that simply has not rendered yet. A hollow markup has no fill to
 * pattern and the engine skips it — so a Fill pattern control offered here
 * would be a picker whose every choice does nothing.
 */
d.check(
  (await patternCtl().count()) === 0,
  `with NO fill there is no Fill pattern control — it would do nothing (${await patternCtl().count()})`,
);

/* Give the tool a fill, through its own control. */
await page.locator('[aria-label="Fill colour"]').first().click();
await page.waitForTimeout(400);
const swatch = page.locator(".colorfield-sw").first();
d.check(await swatch.isVisible(), "the Fill colour field offers swatches");
await swatch.click();
await page.waitForTimeout(500);

d.check(
  (await patternCtl().count()) === 1,
  `⚠⚠ …and ONCE THERE IS A FILL the Fill pattern control appears — the row's door (${await patternCtl().count()})`,
);
/*
 * ⚠ `Select` is this app's own combobox — a `<button role="combobox">` over a
 * listbox — not a native `<select>`. `selectOption` fails on it outright, which
 * is the good kind of failure: it says so rather than silently doing nothing.
 */
async function choosePattern(label) {
  await patternCtl().click();
  await page.waitForTimeout(300);
  const opt = page.getByRole("option", { name: label, exact: true }).first();
  const there = await opt.isVisible().catch(() => false);
  if (there) await opt.click();
  await page.waitForTimeout(700);
  return there;
}

await patternCtl().click();
await page.waitForTimeout(400);
const options = await page.getByRole("option").allTextContents();
await page.keyboard.press("Escape");
await page.waitForTimeout(300);
d.check(
  options.includes("Solid") && options.length >= 7,
  `…offering Solid plus every pattern (${options.join(" · ")})`,
);

/* Draw the rectangle the pattern will be applied to. */
await d.dragCanonical(120, 120, 380, 320);
await page.waitForTimeout(900);
const solid = await ink();
d.check(solid.n > 0, `a filled rectangle is on the sheet (${solid.n} px)`);

/* ── the effect ──────────────────────────────────────────────────────────── */
d.check(await choosePattern("Diagonal"), "Diagonal is choosable from the list");
const hatched = await ink();
d.check(
  Math.abs(hatched.sum - solid.sum) > solid.sum * 0.001,
  `⚠⚠ CHOOSING A PATTERN CHANGES THE SHEET — the markup layer's ink changed (sum ${solid.sum} → ${hatched.sum}, coverage ${solid.n} → ${hatched.n})`,
);
d.check(
  Math.abs(hatched.n - solid.n) <= Math.max(4, solid.n * 0.02),
  `…and it did NOT change the region's extent — the pattern paints inside the fill, it does not resize it (${solid.n} → ${hatched.n})`,
);

/*
 * ⚠ And back. A one-way check passes for an implementation that paints a hatch
 * and can never remove it, which is a worse defect than never painting one.
 */
d.check(await choosePattern("Solid"), "…and Solid is choosable again");
const back = await ink();
d.check(
  Math.abs(back.sum - solid.sum) <= Math.max(64, solid.sum * 0.0005),
  `…and Solid puts the ink back, so the pattern is not a one-way door (sum ${hatched.sum} → ${back.sum}, was ${solid.sum})`,
);

/* ── the SCALE, which shipped for one commit with no door at all ─────────── */
/*
 * ⚠⚠⚠ `hatchScale` was in the model, on both persistence paths and in
 * `markupPatch` — settable by the ASSISTANT and by nobody else. **A fifth
 * capability with no door**, built in the same session as the census that
 * names the pattern, and Preflight's shape exactly: the browser build has no
 * AI transport, so a user without an API key could not reach it.
 *
 * ⚠ Checked in BOTH directions, because the gate is the interesting half: the
 * control must be ABSENT while the fill is solid — a cell size with no pattern
 * to size is a control whose every value does nothing.
 */
const scaleCtl = () => page.locator('[aria-label="Hatch scale"]');
d.check(await choosePattern("Solid"), "back to Solid for the scale gate's control");
d.check(
  (await scaleCtl().count()) === 0,
  `with NO pattern there is no Hatch scale control — it would size nothing (${await scaleCtl().count()})`,
);
d.check(await choosePattern("Crosshatch"), "Crosshatch chosen, so a scale now has something to size");
d.check(
  (await scaleCtl().count()) === 1,
  `⚠⚠ …and the Hatch scale control APPEARS with the pattern — the door it shipped without (${await scaleCtl().count()})`,
);

const atOne = await ink();
await scaleCtl().fill("2.5");
await page.waitForTimeout(900);
const atBig = await ink();
d.check(
  Math.abs(atBig.sum - atOne.sum) > atOne.sum * 0.0005,
  `⚠⚠ …and CHANGING IT CHANGES THE SHEET — a bigger cell is fewer, wider stripes (sum ${atOne.sum} → ${atBig.sum})`,
);

d.check(!(await d.error()), `no error banner (${await d.error()})`);
process.exit(await d.report("Hatch / fill patterns — the control, its scale, and their ink"));
