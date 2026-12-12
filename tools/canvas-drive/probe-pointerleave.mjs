/**
 * PROBE — **leaving the canvas must not PLACE anything, and must still FINISH a drag.**
 *
 * ## ⚠⚠⚠ THE DEFECT, WHICH NO EXISTING INSTRUMENT COULD SEE
 *
 * `Viewport.onPointerLeave` synthesised a pointer-UP so a drag that runs off the
 * canvas still completes. `NoteTool` places on the up **alone** — no drag, no
 * matching down — so **moving the mouse off the canvas placed a note and opened
 * its editor, with no click at all.** Measured 2026-09-03: rows 0 → 1 on a bare
 * `mouse.move` out of the top edge, and the editor overlay then sat over the
 * MENU BAR intercepting every later click.
 *
 * ⚠⚠ **A synthetic `element.click()` cannot produce this gesture.** It never
 * crosses the canvas boundary, so `pointerleave` never fires. The defect was
 * found only when `probe-occlusion`'s menu clicks became REAL mouse movements
 * during the click-site sweep — *the old instrument was incapable of failing.*
 *
 * ## ⚠⚠ THE OVER-CORRECTION CHECK IS A REGRESSION GUARD, NOT A PROOF — measured
 *
 * The intent was to prove the guard could not break the thing the synthesis was
 * FOR: a drag running off the canvas still finishing. **It does not prove that,
 * and the mutation is what said so.** Disabling the leave→up path *entirely*
 * (`if (false && …)`) left the drag check PASSING — because the browser's
 * **implicit pointer capture** delivers the `pointerup` to the canvas even when
 * the pointer is outside it, so a mouse drag never depended on the synthesis.
 *
 * ▶ Kept, relabelled, for two reasons: it is real regression coverage for drags
 * that end off-canvas, and **it says what it cannot show**. ⚠ It would take a
 * gesture with no pointer capture — a cancelled or touch pointer — to exercise
 * the synthesis, and this harness cannot drive one.
 * ⚠⚠ *A check whose mutation survives is either vacuous or aimed at the wrong
 * path. This one reached the path and survived, so the LABEL was the thing that
 * was wrong.*
 *
 *   node tools/canvas-drive/probe-pointerleave.mjs   (see README.md for setup)
 */
import { open } from "./drive.mjs";
const d = await open();
const page = d.page;

const rows = () => d.countRows();
const editorOpen = () => page.evaluate(() => !!document.querySelector(".text-editor-overlay"));
const canvas = async () => await page.locator("canvas").first().boundingBox();

d.check((await rows()) === 0, `the sheet starts empty — the control for every count below (${await rows()})`);

/* ── the defect: a bare leave must place NOTHING ─────────────────────────── */
d.check(await d.arm("Note", { group: /^Annotate/ }), "the Note tool armed");
await page.waitForTimeout(400);
const cv = await canvas();
await page.mouse.move(cv.x + cv.width / 2, cv.y + cv.height / 2);
await page.waitForTimeout(250);
/* ⚠ Straight out of the TOP edge — the way the pointer travels to the menu bar,
   which is exactly the journey that placed a note over it. */
await page.mouse.move(cv.x + cv.width / 2, cv.y - 40);
await page.waitForTimeout(800);
d.check(
  (await rows()) === 0,
  `⚠⚠ MOVING OFF THE CANVAS PLACES NOTHING — no click was made (${await rows()} rows)`,
);
d.check(!(await editorOpen()), "…and no text editor opened over the chrome");

/*
 * ⚠⚠ And the consequence that made it more than untidy: the stray note's editor
 * covered the MENU BAR, so the menus stopped answering. This is the user-facing
 * half — the count above is the cause, this is the damage.
 */
await page.getByRole("button", { name: "Tools", exact: true }).click();
await page.waitForTimeout(400);
d.check(
  await page.locator(".menu-dropdown").first().isVisible().catch(() => false),
  "⚠⚠ …and the MENU still opens with Note armed — the damage the stray note did",
);
await page.keyboard.press("Escape");
await page.waitForTimeout(300);

/* ── the feature still works: a real click inside DOES place ─────────────── */
d.check(await d.arm("Note", { group: /^Annotate/ }), "the Note tool armed again");
await page.waitForTimeout(400);
await page.mouse.click(cv.x + cv.width / 2, cv.y + cv.height / 2);
await page.waitForTimeout(900);
d.check(
  (await rows()) === 1,
  `⚠ a real click INSIDE the canvas still places a note — the fix did not kill the tool (${await rows()})`,
);
await page.keyboard.press("Escape");
await page.waitForTimeout(400);

/* ── the over-correction check: a drag that leaves the canvas must FINISH ── */
const before = await rows();
d.check(await d.arm("Rectangle", { group: /^Markup/ }), "the Rectangle tool armed");
await page.waitForTimeout(400);
await page.mouse.move(cv.x + 120, cv.y + 120);
await page.mouse.down();
await page.mouse.move(cv.x + 260, cv.y + 220, { steps: 8 });
/* ⚠⚠ Release OUTSIDE the canvas. This is the gesture `onPointerLeave`'s
   synthesised up exists for, and a guard that is too broad silently loses it. */
await page.mouse.move(cv.x + 320, cv.y - 60, { steps: 8 });
await page.mouse.up();
await page.waitForTimeout(900);
d.check(
  (await rows()) === before + 1,
  `a DRAG that runs off the canvas still completes (${before} → ${await rows()}) — ⚠ regression coverage, NOT proof the guard is safe: implicit pointer capture delivers this up, so the check survives even with the leave path disabled entirely`,
);

/* ── the CLASS, not the instance ─────────────────────────────────────────── */
/*
 * ⚠⚠⚠ **`FlagTool` HAS `NoteTool`'S EXACT SHAPE** — an empty `onPointerDown` and
 * a `commitMarkup` on the up — so the same bare pointer-leave placed one of
 * these too. The fix went into `onPointerLeave` rather than into `NoteTool`
 * precisely so it would cover the shape and not the instance, and **that was an
 * inference until this block measured it.**
 *
 * ⚠ Note was found by accident: `probe-occlusion` happens to arm it 11th, and
 * the 12th iteration happened to walk to the menu bar. Nothing would have
 * surfaced Flag — *a defect found by accident is a defect class half-checked.*
 */
const beforeFlag = await rows();
/*
 * ⚠⚠ **Annotate, not Markup** — and `d.arm` RETURNED TRUE for the wrong group.
 * Its return says the menu path resolved, not that a tool armed; `getTool(id)`
 * falls back to Select silently (HANDOFF trap 12). The first version of this
 * block asked `d.arm` and believed it, then reported "a real click places
 * nothing" — **a probe bug wearing a product defect's clothes.**
 * ▶ So the arm is read off the RAIL, which is the same fact a user sees.
 */
await d.arm("Flag", { group: /^Annotate/ });
await page.waitForTimeout(500);
/*
 * ⚠⚠ The selector `probe-occlusion` paid for: `[role="toolbar"][aria-label="Tools"]`
 * and the `aria-LABEL`, not the title or textContent. `ActivityBar` and
 * `ToolsPanel` render identical `.tool-btn[aria-pressed]` markup, and a looser
 * read returns the Activity Bar. My own first attempt here read `title` and got
 * an empty string — a passing tool reported as unarmed.
 */
const flagArmed = await page.evaluate(
  () =>
    document
      .querySelector('[role="toolbar"][aria-label="Tools"] .tool-btn[aria-pressed="true"]')
      ?.getAttribute("aria-label") ?? "",
);
d.check(/Flag/.test(flagArmed), `the Flag tool armed — read off the rail (${JSON.stringify(flagArmed)})`);
await page.waitForTimeout(200);
await page.mouse.move(cv.x + cv.width / 2, cv.y + cv.height / 2);
await page.waitForTimeout(250);
await page.mouse.move(cv.x + cv.width / 2, cv.y - 40);
await page.waitForTimeout(800);
d.check(
  (await rows()) === beforeFlag,
  `⚠⚠ FLAG places nothing on a bare leave either — the fix covers the SHAPE (${beforeFlag} → ${await rows()})`,
);
/* ⚠ And it still works when actually used, the same control the Note half has. */
/* ⚠ Offset from the CENTRE, not a third across the canvas. `docPoint` returns
   null off the page, and the page does not fill the canvas — a third-of-canvas
   point placed nothing and read as a broken Flag tool until it was measured. */
await page.mouse.click(cv.x + cv.width / 2 + 70, cv.y + cv.height / 2 + 70);
await page.waitForTimeout(900);
d.check(
  (await rows()) === beforeFlag + 1,
  `…and a real click inside still places a flag (${beforeFlag} → ${await rows()})`,
);
await page.keyboard.press("Escape");
await page.waitForTimeout(300);

d.check(!(await d.error()), `no error banner (${await d.error()})`);
process.exit(await d.report("leaving the canvas — places nothing, finishes a drag"));
