/**
 * PROBE — **§556 / §905's Eraser: "Removes pen and highlighter markups."**
 *
 * Rule 81: no UI ships without a probe in the same commit. `tsc` does not know
 * about CSS, the unit tests do not render, and `geometry/eraser.ts`'s 14 tests
 * prove the ARITHMETIC — none of them can tell you the tool armed, that the
 * gesture reached it, or that the delete landed on the sheet.
 *
 * ## The oracle, and the two ways a green run would mean nothing
 *
 * ⚠⚠ **"Fewer rows than before" is not an oracle.** An eraser that deleted
 * EVERYTHING satisfies it, and so does one that deleted the wrong markup. So the
 * sheet carries **two pen strokes and a POLYLINE**, the sweep crosses all
 * three, and the assertions name what must go and what must survive.
 * ⚠⚠⚠ The polyline is the load-bearing one: it is the SAME CURVE as a pen
 * stroke and differs only by `type`, so it is the difference between "erases
 * ink" and "erases".
 * ⚠⚠ **AND THERE IS DELIBERATELY NO RECTANGLE ON THIS SHEET, WHICH IS THE
 * OPPOSITE OF WHAT YOU WOULD EXPECT.** An earlier version drew one as a second
 * survivor; with the ink-only filter deleted the probe then failed with **21
 * page errors** instead of an over-erasure, because `polyChain` reads `.points`
 * and a rectangle has none — the tool CRASHED before it could delete the wrong
 * thing. The run went red for the wrong reason and the survivor check proved
 * nothing. Breadth over the non-poly types is `eraser.test.ts`'s job; this sheet
 * holds only shapes the mutation can actually get through.
 *
 * ⚠⚠ **AND ONE UNDO IS THE OTHER HALF.** A sweep across two strokes is ONE
 * action to the user. If the tool pushed a command per stroke, a single Ctrl+Z
 * would bring back one stroke and leave the other gone — which no count of
 * "did it erase" can see. The probe erases two and presses undo ONCE.
 *
 *   node tools/canvas-drive/probe-eraser.mjs      (see README.md for setup)
 */
import { open, PAGE } from "./drive.mjs";

const d = await open();
const { page } = d;

/**
 * Arm from inside the Tools dropdown.
 *
 * ⚠ Not `d.arm` — it resolves page-wide, and the group is matched on
 * `.menu-label` rather than `innerText`, because a checked item renders a `✓`
 * before its label. Both notes are `probe-occlusion`'s, paid for there.
 */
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

/** How many Markups List rows carry this type name. */
const countOf = (type) =>
  page.locator("tbody tr").evaluateAll(
    (rows, t) => rows.map((r) => r.innerText.split("\t")[2]?.trim()).filter((x) => x === t).length,
    type,
  );

/** Click each vertex, double-click the last — what a poly tool expects. */
async function poly(pts) {
  for (const [x, y] of pts) {
    await d.clickCanonical(x, y, { size: PAGE });
    await page.waitForTimeout(200);
  }
  const [lx, ly] = pts[pts.length - 1];
  await d.doubleClickCanonical(lx, ly, { size: PAGE });
  await page.waitForTimeout(500);
}

/** A pressed path of many small moves — what a freehand tool expects. */
async function stroke(ax, ay, bx, by, steps = 14) {
  const a = await d.toClient(ax, ay, PAGE);
  const b = await d.toClient(bx, by, PAGE);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  // ⚠ Intermediate moves are not optional: down→up with one jump reads as a
  // CLICK, and a freehand tool sees no movement at all.
  for (let i = 1; i <= steps; i++) {
    await page.mouse.move(a.x + ((b.x - a.x) * i) / steps, a.y + ((b.y - a.y) * i) / steps);
    await page.waitForTimeout(20);
  }
  await page.mouse.up();
  await page.waitForTimeout(500);
}

/* ── the sheet: two pen strokes and a rectangle, all crossed by one sweep ─── */

/**
 * ⚠⚠ Re-armed before EVERY markup. `revertToSelectAfterDraw` defaults to TRUE,
 * so the tool returns to Select the moment one lands — arming once and drawing
 * three times draws one and then rubber-band selects twice. `probe-lasso` paid
 * for this one.
 */
d.check(await arm("Pen", "Annotate"), "the Pen tool armed");
await stroke(120, 620, 120, 460);                       // pen A — vertical, left
d.check(await arm("Pen", "Annotate"), "the Pen tool re-armed");
await stroke(260, 620, 260, 460);                       // pen B — vertical, middle
/**
 * ⚠⚠⚠ THE POLYLINE IS THE SURVIVOR THAT MATTERS, AND MUTATION IS WHY IT IS HERE.
 * With only a rectangle to guard, deleting the ink-only filter made this probe
 * fail with **21 page errors** — `polyChain` reads `.points`, a rectangle has
 * none, and the tool CRASHED instead of over-erasing. The run went red for the
 * wrong reason, and "the rectangle survived" proved nothing.
 * A polyline is the same curve as a pen stroke and differs only by `type`, so an
 * eraser that lost its filter deletes it quietly — which is the failure a user
 * would actually meet, and the one this probe now catches.
 */
d.check(await arm("Polyline", "Draw"), "the Polyline tool armed");
await poly([[380, 620], [380, 540], [380, 460]]);       // vertical, crossed by the sweep
await page.waitForTimeout(600);

const penBefore = await countOf("Pen");
const polyBefore = await countOf("Polyline");
d.check(penBefore === 2, `two pen strokes are on the sheet (${penBefore})`);
d.check(polyBefore === 1, `and one polyline (${polyBefore})`);
d.check((await d.countRows()) === 3, "three markups in the Markups List");

/* ── one horizontal sweep across all three ───────────────────────────────── */

d.check(await arm("Eraser", "Annotate"), "the ERASER armed from its menu item");

/**
 * ⚠⚠ `getTool` falls back to Select SILENTLY for an unregistered id (HANDOFF
 * trap 12), so an eraser that never reached the registry would arm from the
 * menu, behave as Select, erase nothing and raise no error. The check above only
 * proves the MENU ITEM exists; the sweep below is what proves the TOOL does.
 */
await stroke(80, 540, 460, 540, 20);                    // straight through all three
await page.waitForTimeout(800);

const penAfter = await countOf("Pen");
const polyAfter = await countOf("Polyline");
d.check(penAfter === 0, `both pen strokes the sweep crossed are GONE (${penBefore} → ${penAfter})`);
d.check(
  polyAfter === 1,
  `⚠⚠ THE POLYLINE UNDER THE SAME SWEEP SURVIVED (${polyBefore} → ${polyAfter}) — the same curve ` +
    `as a pen stroke, differing only by type, and §556 says pen and highlighter markups`,
);

/* ── ONE undo puts the whole sweep back ──────────────────────────────────── */

await page.keyboard.press("Control+z");
await page.waitForTimeout(700);
const penUndone = await countOf("Pen");
d.check(
  penUndone === 2,
  `⚠⚠ ONE undo restored BOTH strokes (${penAfter} → ${penUndone}) — a command per stroke would ` +
    `have brought back exactly one and left the user pressing undo again`,
);
d.check((await d.countRows()) === 3, "the sheet is back to three markups");

/* ── a sweep over blank paper changes nothing AND costs no history ───────── */

/**
 * ⚠⚠ THE SUBTLE HALF. An eraser that pushed an EMPTY delete command would look
 * identical here by row count — the sheet is unchanged either way. What it would
 * really have done is eat a step of the user's undo history, so the next Ctrl+Z
 * appears to do nothing. That is only visible by pressing undo AGAIN and naming
 * what must come off: the RECTANGLE, the last thing actually drawn.
 */
d.check(await arm("Eraser", "Annotate"), "the Eraser re-armed");
await stroke(80, 200, 540, 200, 20);                    // empty paper, far below
await page.waitForTimeout(700);
d.check((await d.countRows()) === 3, "a sweep over blank paper removed nothing");

await page.keyboard.press("Control+z");
await page.waitForTimeout(700);
const afterSecondUndo = await countOf("Polyline");
d.check(
  afterSecondUndo === 0,
  `⚠ the next undo removed the POLYLINE (${polyAfter} → ${afterSecondUndo}) — the last thing ` +
    `actually drawn, so the blank sweep pushed no command; had it pushed an empty one, this undo ` +
    `would have consumed that instead and the polyline would still be here`,
);

process.exit(await d.report("§556/§905 eraser"));
