/**
 * PROBE — **§533's SECOND behaviour: snap guidelines.**
 *
 * §533 states two related behaviours for Snap to Markup: the cursor snaps to
 * *points* on other markups, and *"app will also show—and the cursor will snap
 * to—guidelines that are based on lines in nearby markups."* Only the first
 * existed (`docs/PROJECT_STATE.md` §8: `grep -rni "guideline\|alignment
 * guide\|snapGuide" src` → **0**). This drives the second.
 *
 * ## Two oracles, because the spec states two things
 *
 * **SNAPS** — numeric, from the Markups List's Measurement column. A short
 * Length is drawn STRADDLING the extension of a rectangle's left edge, far below
 * the rectangle itself: one end a few points to its left, the other a few points
 * to its right. With the guideline working both ends land on the edge's line, so
 * the span is exactly vertical and reads its true height; without it the span is
 * diagonal and reads noticeably longer.
 *
 * ⚠⚠ The span is deliberately SHORT. A snap can only move a point by the
 * tolerance, so against a long span the difference is a fraction of a percent —
 * an oracle that cannot separate "snapped" from "clicked slightly straighter".
 * Against a 20-point span the same correction is a third of the answer.
 *
 * **SHOWS** — pixels. The guideline is drawn dashed in the snap colour on the
 * interaction layer, so hovering near it must paint pixels of that colour that
 * are not there when Snap to Markup is off.
 *
 * ⚠ Both halves carry their negative control in the same run, with the setting
 * toggled through the real menu. A guideline test that never sees the
 * un-guided answer cannot tell a working guide from a steady hand.
 *
 *   node tools/canvas-drive/probe-snapguides.mjs      (see README.md for setup)
 */
import { open, PAGE } from "./drive.mjs";

/**
 * ⚠ `measurementColumn: true`. A measurement is drawn on the CANVAS, so it is
 * unreadable from the DOM until the Markups List's takeoff column is switched
 * on — without it every reading here is `null`, which reads as the tool not
 * measuring rather than as the column being absent.
 */
const d = await open({ measurementColumn: true });
const { page } = d;

/** Toggle a View ▸ Grid & Snap item by its label, and report its new state. */
async function toggleSnap(label) {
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

/* ── a rectangle whose left edge becomes the guideline ────────────────────── */

const RECT = { x: 200, y: 600, w: 160, h: 90 }; // canonical, page 1
d.check(await arm("Rectangle", "Draw"), "the Rectangle tool armed");
await d.dragCanonical(RECT.x, RECT.y, RECT.x + RECT.w, RECT.y + RECT.h, { size: PAGE });
await page.waitForTimeout(800);

/**
 * The probe span: 20 points tall, straddling x = RECT.x, and 400 points BELOW
 * the rectangle — nowhere near any of its corners, so only the edge's extension
 * can explain a snap.
 */
const OFF = 7; // canonical points either side of the edge's line
const SPAN_H = 20;
/**
 * ⚠⚠ Each span is drawn at its OWN height, and that is not tidiness. Drawing the
 * guided span where the control span already is makes the CONTROL'S OWN
 * ENDPOINTS the nearest snap target — and a characteristic point beats a
 * guideline by design, so the second span latched onto the first and reproduced
 * its diagonal exactly. The probe then reported the guideline as doing nothing
 * while it was working correctly and being outranked.
 */
const drawProbeSpan = async (xLine, yTop) => {
  await arm("Length", "Measure");
  await d.dragCanonical(xLine + OFF, yTop, xLine - OFF, yTop - SPAN_H, { size: PAGE });
  await page.waitForTimeout(900);
  return lastLength();
};

/* ── control first: Snap to Markup is OFF by default ──────────────────────── */

const unguided = await drawProbeSpan(RECT.x, 200);
const diagonal = Math.hypot(OFF * 2, SPAN_H);
d.check(
  unguided != null && Math.abs(unguided - diagonal) < 2.5,
  `CONTROL: with Snap to Markup OFF the span stays diagonal — ${unguided} pt, geometry says ${diagonal.toFixed(1)}`,
);

/* ── now turn it on and draw the same span again ──────────────────────────── */

const t = await toggleSnap("Snap to Markup");
d.check(t.clicked && t.was === false, `Snap to Markup was off and is now on (was ${t.was})`);

const guided = await drawProbeSpan(RECT.x, 380);
d.check(
  guided != null && Math.abs(guided - SPAN_H) < 1.5,
  `THE GUIDELINE SNAPPED IT: both ends landed on the edge's line, so the span is exactly vertical — ${guided} pt against a true height of ${SPAN_H}`,
);
d.check(
  guided != null && unguided != null && guided < unguided - 3,
  `and it is measurably shorter than the un-guided span (${guided} < ${unguided})`,
);

/* ── §533's other half: the app SHOWS the guideline ───────────────────────── */

/**
 * Count pixels of the snap colour on the INTERACTION canvas while the cursor
 * hovers on the guideline, far from the rectangle.
 *
 * ⚠ The interaction layer specifically — the guideline is an aid and must never
 * reach the markup layer or an export. Counting on the wrong canvas would pass
 * on a guideline baked into the drawing, which is the opposite of correct.
 */
const guideInk = () =>
  page.evaluate(() => {
    const cs = [...document.querySelectorAll("canvas")].filter((c) => c.width > 100);
    // The interaction canvas is the topmost of CanvasStack's four.
    const c = cs[cs.length - 1];
    const ctx = c.getContext("2d", { willReadFrequently: true });
    const img = ctx.getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 0; i < img.length; i += 4) {
      // The default snap/crosshair colour is a saturated cyan-blue.
      const [r, g, b, a] = [img[i], img[i + 1], img[i + 2], img[i + 3]];
      if (a > 8 && b > 140 && b - r > 60) n++;
    }
    return n;
  });

await arm("Length", "Measure");
const hover = await d.toClient(RECT.x + 2, 300, PAGE);
await page.mouse.move(hover.x, hover.y);
await page.waitForTimeout(900);
const shown = await guideInk();

await toggleSnap("Snap to Markup"); // back off — the control for the pixels
await arm("Length", "Measure");
await page.mouse.move(hover.x + 3, hover.y + 3);
await page.waitForTimeout(900);
const hidden = await guideInk();

d.check(
  shown > 60,
  `THE APP SHOWS IT: hovering on the guideline paints it on the interaction layer (${shown} px)`,
);
d.check(
  hidden < shown / 3,
  `and with Snap to Markup off there is nothing to show (${hidden} px against ${shown})`,
);

process.exit(await d.report("§533 snap guidelines"));
