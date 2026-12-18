/**
 * PROBE — the cross-page text drag, and the state that breaks it.
 *
 * ✅ **FIXED 2026-09-16, and the check that pinned it is INVERTED, as below said to.**
 * The defect pinned here and the cross-sheet Highlight failure `probe-continuous`
 * caught are one phenomenon: the browser's native drag-select sometimes never
 * STARTS extending — with a markup selected, or with the page's text small on
 * screen (text-layer scale 0.2335 failed, 0.2449 worked). The app now extends a
 * text drag itself from the caret where it began (`Viewport.tsx` `textCaretAt`).
 * Proved as a change from the known state: with that extension mutated out, this
 * probe's pinned check PASSED again (the defect back) — and so did the defect's
 * controls fail on `main`, which the scale threshold had already broken.
 * ⚠ WHY the browser declines, in either case, is NOT established. The fix does not
 * depend on it, and the write-up below is kept as the record of what was measured.
 *
 * (Original note:) ⚠⚠ **THIS PINS A DEFECT THAT IS STILL OPEN.** It asserts the
 * CURRENT, WRONG behaviour on purpose, so the state is reproducible and the day
 * somebody fixes it this probe fails and says so. Rule 17 — measure a gap and pin
 * it before fixing it, so "we fixed it" is a change from a known state.
 *
 * ## What was known, and what of it was WRONG
 *
 * `HANDOFF.md` carried this for several sessions as *the one genuine unknown*:
 * run the cross-page text drag after the drawing and scrolling checks and the
 * identical gesture anchors correctly and then fails to extend. It listed as
 * ruled out: z-index, host `active` classes, `user-select`, both endpoints being
 * spans, and *"a stale pointer capture (a rectangle drawn first does not
 * reproduce it)"*.
 *
 * ⚠⚠ **That last one is FALSE. A rectangle drawn first is exactly what
 * reproduces it** — and the scrolling, which the write-up put first, has nothing
 * to do with it. Measured across six preambles, one drag each:
 *
 * | preamble                        | crosses pages |
 * |---------------------------------|---------------|
 * | none                            | ✅            |
 * | scroll only                     | ✅            |
 * | draw a rectangle                | ❌            |
 * | draw it FAR from the drag start  | ❌            |
 * | draw it, then Escape (deselect)  | ✅            |
 * | draw + scroll                   | ❌            |
 *
 * ## The trigger, in one line
 *
 * **A text drag cannot extend while a markup is SELECTED.** Not the drawing —
 * `drawfar` puts the rectangle in the opposite corner and still fails, and
 * `drawdeselect` draws the identical rectangle and then presses Escape and
 * works. Deselecting is the whole difference.
 *
 * ## What is now RULED OUT, by measurement rather than by reasoning
 *
 * - **The anchor is not detached.** No `.text-layer` host is removed and no
 *   spans change during the drag; the anchor node stays `isConnected`.
 * - **Nothing prevents the press.** `pointerdown`, `mousedown` and `selectstart`
 *   all reach the span with `defaultPrevented === false`, in both states.
 * - **Nothing re-renders.** A `MutationObserver` over the whole viewport subtree
 *   (childList + attributes + characterData) records **no mutations at all**
 *   during either drag.
 * - **It is not the host count, and not geometry.** The `both` preamble fails
 *   with three hosts; `drawfar` fails with the rectangle nowhere near the drag.
 * - **`user-select`, `pointer-events`, the host's `active` class,
 *   `elementFromPoint` and `document.activeElement` are IDENTICAL** in the
 *   failing and working states at drag-start time.
 *
 * ### ⚠⚠ A SECOND ROUND OF EXCLUSIONS (2026-08-21), ALL BY MEASUREMENT
 *
 * Instrumented the failing and working drags side by side. **Every one of these
 * is IDENTICAL in the two states**, sampled at the same moments:
 *
 * - **No Selection API call at all.** `removeAllRanges`, `collapse`,
 *   `collapseToStart/End`, `addRange`, `setBaseAndExtent`, `extend` and
 *   `HTMLElement.focus`/`blur` were patched to record every call with a stack:
 *   **zero calls** during either drag. The app is not collapsing it.
 * - **The MOVES are not prevented either.** 24 `pointermove`/`mousemove` per
 *   drag, `defaultPrevented === false` on all of them, `buttons === 1`
 *   throughout. (The press was already known not to be prevented; this is the
 *   check that was never made.)
 * - ⚠⚠ **POINTER CAPTURE IS GENUINELY RULED OUT NOW** — `hasPointerCapture` is
 *   false for every move in both states, and the move TARGETS are the same
 *   sequence (`p0:div … p1:div … p1:span`). ⚠ Note `releasePointerCapture` is
 *   never called anywhere in `src/`; the browser's implicit release on pointerup
 *   is doing that job. Worth knowing, but not this bug.
 * - **The path under the pointer is identical** — `elementFromPoint` at all 13
 *   waypoints matches between the two states.
 * - **Computed `user-select` mid-drag is identical**: span `text`, host /
 *   viewport / `#root` / body / html all `auto`, and the host's `active` class
 *   is true in both. Only `selection.isCollapsed` differs at that instant.
 * - **Escape does not rebuild the text layers.** Host and first-span identity
 *   survive it unchanged, so "deselect fixes it" is not "deselect re-creates the
 *   overlay". The earlier host-count difference was scroll position.
 *
 * ⚠ What remains: in the failing state every `selectionchange` during the drag
 * is a COLLAPSED caret — the browser processes each move and re-collapses rather
 * than extending — while nothing observable about the DOM, CSS, event delivery
 * or the Selection API differs from the working state. **The mechanism is still
 * not known.** ⚠ The one surface not patched is `Selection.prototype.modify`
 * (non-standard) and `document.execCommand`; start there, or look for state the
 * app changes that is not expressible in the DOM at all.
 *
 * ## ⚠ Reading this probe
 *
 * The oracle is the SELECTION TRACE, not the text left behind. `getSelection()`
 * is empty after mouseup in **both** states, because the release consumes the
 * selection into highlight boxes — a final-state oracle here cannot tell working
 * from broken, and that is most of why this took so long to characterise.
 *
 *   node tools/canvas-drive/probe-textdrag.mjs      (see README.md for setup)
 */
import { open } from "./drive.mjs";

const d = await open();

/** Drive one drag under `mode`, and report whether it spanned the page gap. */
async function runDrag(mode) {
  await d.page.getByRole("button", { name: "View", exact: true }).click();
  await d.page.waitForTimeout(300);
  const item = d.page.getByRole("menuitem", { name: /Scroll Through Pages/ }).first();
  if (!(await item.count())) return null;
  await item.click();
  await d.page.waitForTimeout(5000);
  await d.page.locator('button[aria-label="Fit page"]').click();
  await d.page.waitForTimeout(1200);

  const surface = await d.page.evaluate(() => {
    const cs = [...document.querySelectorAll("canvas")].map((c) => ({ r: c.getBoundingClientRect() }));
    const big = cs.filter((x) => x.r.width > 100 && x.r.height > 100).sort((a, b) => b.r.width * b.r.height - a.r.width * a.r.height)[0];
    return big ? { x: big.r.x, y: big.r.y, w: big.r.width, h: big.r.height } : null;
  });
  if (!surface) return null;
  const centre = { x: surface.x + surface.w / 2, y: surface.y + surface.h / 2 };

  if (mode !== "clean") {
    // ⚠ FAR from where the drag will start — this is what separates "drawing
    // broke it" from "the drag began on the markup the draw left selected".
    await d.arm("Rectangle", { group: /^Shapes|^Annotate/ }).catch(() => {});
    const x0 = surface.x + 40;
    const y0 = surface.y + 40;
    await d.page.mouse.move(x0, y0);
    await d.page.mouse.down();
    await d.page.mouse.move(x0 + 80, y0 + 70, { steps: 6 });
    await d.page.mouse.up();
    await d.page.waitForTimeout(1200);
    if (mode === "deselected") {
      await d.page.keyboard.press("Escape");
      await d.page.waitForTimeout(600);
    }
  }

  await d.page.locator('button[aria-label="Fit page"]').click();
  await d.page.waitForTimeout(1200);
  await d.page.mouse.move(centre.x, centre.y);
  await d.page.keyboard.down("Control");
  await d.page.mouse.wheel(0, 120);
  await d.page.keyboard.up("Control");
  await d.page.waitForTimeout(3000);
  if (!(await d.arm("Highlight", { group: /^Annotate/ }))) return null;
  await d.page.waitForTimeout(800);

  await d.page.evaluate(() => {
    window.__trace = [];
    const where = (n) => {
      if (!n) return "none";
      const el = n.nodeType === 1 ? n : n.parentElement;
      const host = el?.closest?.(".text-layer");
      return host ? `page${host.dataset.page}` : "outside";
    };
    document.addEventListener("selectionchange", () => {
      const s = getSelection();
      window.__trace.push({ collapsed: s.isCollapsed, anchor: where(s.anchorNode), focus: where(s.focusNode) });
    });
  });

  const ends = await d.page.evaluate(() => {
    const mid = (el) => { const b = el.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
    const of = (pg) => {
      const h = document.querySelector(`.text-layer[data-page="${pg}"]`);
      if (!h) return null;
      const spans = [...h.querySelectorAll("span")].filter((x) => x.textContent.trim());
      return spans.length ? spans.map(mid) : null;
    };
    const a = of(0), b = of(1);
    return a && b ? { from: a[a.length - 1], to: b[0] } : null;
  });
  if (!ends) return null;

  await d.page.mouse.move(ends.from.x, ends.from.y);
  await d.page.mouse.down();
  for (let i = 1; i <= 12; i++) {
    await d.page.mouse.move(
      ends.from.x + ((ends.to.x - ends.from.x) * i) / 12,
      ends.from.y + ((ends.to.y - ends.from.y) * i) / 12,
    );
    await d.page.waitForTimeout(30);
  }
  await d.page.mouse.up();
  await d.page.waitForTimeout(1500);

  const trace = await d.page.evaluate(() => window.__trace);
  return {
    /** Did the selection ever run from page 0 to page 1? */
    crossed: trace.some((e) => !e.collapsed && e.anchor === "page0" && e.focus === "page1"),
    /** Did it ever become non-collapsed at all? */
    extended: trace.some((e) => !e.collapsed),
    events: trace.length,
  };
}

/* ── the control: a clean view, where it has always worked ───────────────── */

const clean = await runDrag("clean");
d.check(clean != null, "the clean drag ran");
d.check(clean?.crossed === true, `from a clean view the drag spans the page gap (${JSON.stringify(clean)})`);

/* ── ⚠⚠ PINS THE DEFECT: a SELECTED markup stops it ──────────────────────── */

const selected = await runDrag("selected");
d.check(selected != null, "the selected-markup drag ran");
/**
 * ⚠⚠ **INVERTED 2026-09-16 — it pinned the defect; it now pins the fix.** The
 * rectangle is drawn in the opposite corner from the drag, so this is about the
 * markup being SELECTED and nothing else. Before the fix this asserted
 * `crossed === false && extended === false`, and with the fix mutated out it passes
 * in that form again.
 */
d.check(
  selected?.crossed === true && selected?.extended === true,
  `✅ FIXED: with a markup selected the drag now extends and crosses the pages (${JSON.stringify(selected)})`,
);

/* ── ⚠⚠ PINS THE FIX THAT IS NOT A FIX: deselecting restores it ──────────── */

const deselected = await runDrag("deselected");
d.check(deselected != null, "the deselected drag ran");
/**
 * ⚠⚠ **PINS THE DEFECT'S CONTROL.** Same rectangle, same place, plus one
 * Escape. If this ever fails, the trigger has moved and the whole write-up
 * above is stale — which matters more than the check itself.
 */
d.check(
  deselected?.crossed === true,
  `deselecting the markup restores the drag — the trigger is the SELECTION (${JSON.stringify(deselected)})`,
);

d.check((await d.error()) === "", `no error banner (${await d.error()})`);

process.exit(await d.report("cross-page text drag — a selected markup is the trigger"));
