/**
 * PROBE — **§328's Lasso: "Draws a free-form shape to select one or more
 * markups."**
 *
 * ## The oracle, and why a count is not enough
 *
 * The Markups List marks selected rows, so "how many are selected" is readable.
 * But a lasso that selected EVERYTHING would satisfy any count that only grew,
 * and a lasso that selected the wrong markup would satisfy one that expected 1.
 * So the sheet is set up with **three rectangles in a row**, the loop is drawn
 * around the middle one, and the assertion names WHICH.
 *
 * ⚠⚠ The decisive check is the pair: the enclosed one selected AND its two
 * neighbours not. `lasso.ts` chooses enclosing over crossing, and the difference
 * between those two rules is invisible unless something just outside the loop is
 * there to stay unselected.
 *
 *   node tools/canvas-drive/probe-lasso.mjs      (see README.md for setup)
 */
import { open, PAGE } from "./drive.mjs";

const d = await open();
const { page } = d;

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
  const __item = page.locator(".menu-dropdown .menu-item:not(.disabled)", {
    has: page.getByText(label, { exact: true }),
  }).first();
  const ok = await __item.isVisible().catch(() => false);
  if (ok) await __item.click();
  await page.waitForTimeout(400);
  return ok;
}

/** Which Markups List rows are currently selected, by their row number. */
const selectedRows = () =>
  page.locator("tbody tr").evaluateAll((rows) =>
    rows
      // ⚠ `mk-selected`, the class `MarkupsListPanel` actually writes. A guess at
      // "sel" or `aria-selected` matches nothing and reads as "the lasso
      // selected nothing" — an instrument reporting the app as broken.
      .map((r, i) => ({ i, sel: r.classList.contains("mk-selected") }))
      .filter((r) => r.sel)
      .map((r) => r.i),
  );

/* ── three rectangles in a row, so "which" is answerable ──────────────────── */

/**
 * ⚠⚠ Re-armed before EVERY box. `revertToSelectAfterDraw` defaults to TRUE, so
 * the tool goes back to Select the moment a markup lands — arming once and
 * dragging three times drew one rectangle and then rubber-band selected twice,
 * which the probe reported as "three rectangles are on the sheet (1 rows)".
 */
const BOXES = [
  { x: 80, y: 500, w: 90, h: 70 },  // row 0 — left, outside the loop
  { x: 250, y: 500, w: 90, h: 70 }, // row 1 — middle, INSIDE the loop
  { x: 420, y: 500, w: 90, h: 70 }, // row 2 — right, outside the loop
];
for (const b of BOXES) {
  d.check(await arm("Rectangle", "Draw"), "the Rectangle tool armed");
  await d.dragCanonical(b.x, b.y, b.x + b.w, b.y + b.h, { size: PAGE });
  await page.waitForTimeout(600);
}
d.check((await d.countRows()) === 3, `three rectangles are on the sheet (${await d.countRows()} rows)`);

/* ── the lasso itself ─────────────────────────────────────────────────────── */

d.check(await arm("Lasso", "Navigation"), "the Lasso tool armed from its menu item");

/**
 * A free-form loop that ENCLOSES the middle rectangle and **cuts through the
 * left one**.
 *
 * ⚠⚠ **The overlap is the whole experiment, and the first version of this probe
 * did not have it.** That loop sat clear of both neighbours, so a CROSSING rule
 * and an ENCLOSING rule selected exactly the same markup — the probe passed
 * unchanged when `lassoSelect` was mutated to `some()`, which is a check that
 * cannot fail for the property it claims to test. Measured by that mutation, not
 * reasoned about. With the loop's left edge inside the left rectangle, crossing
 * selects two and enclosing selects one.
 */
const RING = [
  [120, 470], [250, 452], [380, 470], [396, 535],
  [380, 600], [250, 618], [120, 600], [104, 535],
];
const first = await d.toClient(RING[0][0], RING[0][1], PAGE);
await page.mouse.move(first.x, first.y);
await page.mouse.down();
for (let i = 1; i <= RING.length; i++) {
  const [cx, cy] = RING[i % RING.length];
  const a = RING[i - 1];
  // Interpolate so the tool receives a stroke rather than eight jumps.
  for (let s = 1; s <= 5; s++) {
    const p = await d.toClient(a[0] + ((cx - a[0]) * s) / 5, a[1] + ((cy - a[1]) * s) / 5, PAGE);
    await page.mouse.move(p.x, p.y);
    await page.waitForTimeout(15);
  }
}
await page.mouse.up();
await page.waitForTimeout(1000);

const sel = await selectedRows();
d.check(
  sel.length === 1 && sel[0] === 1,
  `THE LASSO ENCLOSES: the middle rectangle is caught and the left one — which the loop CUTS THROUGH — is not (rows ${JSON.stringify(sel)})`,
);
d.check(!sel.includes(0), "the partly-overlapped rectangle stayed unselected, which is what separates enclosing from crossing");
d.check(!sel.includes(2), "and the untouched rectangle was never in question");

/* ── and a loop that encloses nothing catches nothing ─────────────────────── */

d.check(await arm("Lasso", "Navigation"), "the Lasso re-armed");
const BAND = [[60, 520], [540, 520], [540, 545], [60, 545]];
const bandStart = await d.toClient(BAND[0][0], BAND[0][1], PAGE);
await page.mouse.move(bandStart.x, bandStart.y);
await page.mouse.down();
for (let i = 1; i <= BAND.length; i++) {
  const [cx, cy] = BAND[i % BAND.length];
  const a = BAND[i - 1];
  for (let s = 1; s <= 6; s++) {
    const p = await d.toClient(a[0] + ((cx - a[0]) * s) / 6, a[1] + ((cy - a[1]) * s) / 6, PAGE);
    await page.mouse.move(p.x, p.y);
    await page.waitForTimeout(15);
  }
}
await page.mouse.up();
await page.waitForTimeout(1000);
d.check((await selectedRows()).length === 0, "a thin band through all three encloses none, and catches none");

process.exit(await d.report("§328 lasso select"));
