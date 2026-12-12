/**
 * PROBE — an outline edit that STOPS a void being subtracted must SAY SO.
 *
 * ⚠⚠ **The engine half is tested and mutation-proved; this is the half that is
 * not.** `measure/cutoutDisabled.ts` decides, and `App.tsx` subscribes to the
 * scene and calls `setError`. Those ten lines of wiring are exercised by no
 * unit test — and this repo's record is that three shipping defects lived in
 * exactly that gap, found by opening the app while fifteen commits of green
 * gates missed them.
 *
 * What can only be proven here: that the subscription fires at all, that it
 * reads the ACTIVE document, that the message reaches the banner, and that it
 * stays quiet when nothing has been disabled.
 *
 * ⚠ The negative check is the load-bearing one. A subscription that reported on
 * every scene change would pass a "did the message appear" test while making
 * the app shout on every edit — so drawing the void must produce NO message,
 * and only the outline edit that strands it may.
 *
 *   URL=http://localhost:1421/ node tools/canvas-drive/probe-cutoutdisabled.mjs
 *
 * ⚠⚠ **VERIFY THE SERVER IS THIS REPO'S FIRST.** `localhost:1420` is also where
 * a sibling app's dev server has to live, and this one answers **200 with
 * index.html for every path**, including nonsense — so a status code proves
 * nothing. Check `/proc/<pid>/cwd`, or fetch a Redline-only module and read the
 * BODY. A probe run against the wrong app looks entirely healthy.
 */
import { open, RECT } from "./drive.mjs";

const d = await open({ measurementColumn: true });

/* ── an Area with a void in it ────────────────────────────────────────────── */

d.check(await d.arm("Dynamic Fill"), "Dynamic Fill armed");
await d.clickCanonical(RECT.x + RECT.w / 2, RECT.y + RECT.h / 2);
await d.page.waitForTimeout(9000);

const filled = await d.measurementOf(0);
d.check(filled !== null && filled > 1000, `an Area to cut from: ${filled} pt²`);

// A void in the TOP-RIGHT quadrant, so shrinking that corner can strand it.
const V = { x: RECT.x + RECT.w * 0.55, y: RECT.y + RECT.h * 0.55, w: 40, h: 30 };

d.check(await d.arm("Polygon Cutout"), "Polygon Cutout armed");
await d.clickCanonical(V.x, V.y);
await d.clickCanonical(V.x + V.w, V.y);
await d.clickCanonical(V.x + V.w, V.y + V.h);
await d.doubleClickCanonical(V.x, V.y + V.h);
await d.page.waitForTimeout(3000);

const withVoid = await d.measurementOf(0);
d.check(withVoid !== null && withVoid < filled, `the void is being subtracted (${filled} → ${withVoid} pt²)`);

/* ── ⚠ the NEGATIVE: drawing a valid void must say NOTHING ────────────────── */

d.check(
  (await d.error()).trim() === "",
  `no message for an ordinary, valid cutout — got: ${JSON.stringify(await d.error())}`,
);

/* ── the outline edit that strands it ─────────────────────────────────────── */

await d.dismissError();
d.check(await d.arm("Select", { group: /^Tools|^Select|^Measure/ }), "Select armed");
await d.clickCanonical(RECT.x + RECT.w * 0.2, RECT.y + RECT.h * 0.2);
await d.page.waitForTimeout(800);

// Drag the top-right region of the outline inward, past the void.
await d.dragCanonical(
  RECT.x + RECT.w - 2,
  RECT.y + RECT.h - 2,
  RECT.x + RECT.w * 0.35,
  RECT.y + RECT.h * 0.35,
);
await d.page.waitForTimeout(2000);

const after = await d.measurementOf(0);
const msg = await d.error();
console.log(`   [diag] measurement ${withVoid} → ${after}; banner=${JSON.stringify(msg)}`);

d.check(
  /cutout|void|measurement/i.test(msg),
  `the banner explains that the void stopped counting — got: ${JSON.stringify(msg)}`,
);

process.exit(await d.report("cutout disabled by an outline edit"));
