/**
 * PROBE — the Space pick tools (§1683-1700), driven by real canvas input.
 *
 * Two gestures that trap 10 said could not be driven, and they are the two
 * shapes every other pick tool in the app is built from:
 *
 *  - **Draw Polygon** (`spacepoly`, a `PolygonPickTool`) — click each corner,
 *    DOUBLE-CLICK to close. The double-click close is the interesting half: a
 *    close that registered as an ordinary click leaves the ring open and the tool
 *    armed, which is indistinguishable from a click that never arrived.
 *  - **Draw Space** (a `RegionPickTool`) — press, drag, release. A drag with no
 *    intermediate moves is delivered as a click and the tool sees no movement.
 *
 * ⚠ Both are armed from the Spaces PANEL's own toolbar, not the Tools menu — so
 * this probe opens a panel and then clicks, which the modelled canvas mapping
 * could not survive (see drive.mjs `pageBox`). It is the case that mapping was
 * rebuilt for.
 *
 * The oracle is the TAGGING, not just the row: a Space's whole purpose is that
 * markups inside it are counted with it, and the panel computes that live from
 * geometry. So the probe puts a real Area on the sheet first and asserts the
 * space it draws around it reports "1 markup inside" — while one drawn over bare
 * paper reports 0. A Space with the right name and the wrong geometry passes any
 * check that only counts rows.
 *
 *   node tools/canvas-drive/probe-spaces.mjs      (see README.md for setup)
 */
import { open, RECT } from "./drive.mjs";

const d = await open();

/* ── a markup for the Spaces to tag ───────────────────────────────────────── */

d.check(await d.arm("Dynamic Fill"), "Dynamic Fill armed");
await d.clickCanonical(RECT.x + RECT.w / 2, RECT.y + RECT.h / 2);
await d.page.waitForTimeout(9000);
d.check((await d.countRows()) === 1, "an Area is on the sheet for the Spaces to tag");

// §649 gives that fill a Space of its own, so the count starts at 1, not 0.
d.check(await d.openPanel("Spaces"), "the Spaces panel opened");
const rows = () => d.page.locator(".pnl-flag-row");
const spacesAtStart = await rows().count();
d.check(spacesAtStart === 1, `the fill's own Space is there to begin with (${spacesAtStart})`);

/* ── Draw Polygon: four clicks and a double-click close ───────────────────── */

await d.page.locator(".pnl-toolbar").getByRole("button", { name: "Polygon", exact: true }).first().click();
await d.page.waitForTimeout(400);

// A quadrilateral that CONTAINS the filled rectangle, with room to spare.
const pad = 12;
await d.clickCanonical(RECT.x - pad, RECT.y - pad);
await d.clickCanonical(RECT.x + RECT.w + pad, RECT.y - pad);
await d.clickCanonical(RECT.x + RECT.w + pad, RECT.y + RECT.h + pad);
await d.doubleClickCanonical(RECT.x - pad, RECT.y + RECT.h + pad);
await d.page.waitForTimeout(2500);

const afterPoly = await rows().count();
d.check(afterPoly === spacesAtStart + 1, `the double-click CLOSED the polygon into a Space (${spacesAtStart} → ${afterPoly})`);

// ⚠ The count is the assertion, not the row. The panel derives it live from
// geometry, so "1 markup inside" is the only evidence the ring landed where it
// was drawn rather than somewhere plausible-looking.
const polyRow = await rows().nth(afterPoly - 1).innerText();
d.check(/\b1\s*·/.test(polyRow), `and it TAGS the Area inside it: "${polyRow.replace(/\n/g, " ")}"`);

/* ── Draw Space: a drag, over bare paper ──────────────────────────────────── */

await d.page.locator(".pnl-toolbar").getByRole("button", { name: "Rectangle", exact: true }).first().click();
await d.page.waitForTimeout(400);
await d.dragCanonical(330, 560, 480, 680);
await d.page.waitForTimeout(2500);

const afterDrag = await rows().count();
d.check(afterDrag === afterPoly + 1, `a dragged Space landed too (${afterPoly} → ${afterDrag})`);

const dragRow = await rows().nth(afterDrag - 1).innerText();
d.check(/\b0\s*·/.test(dragRow), `and it tags NOTHING, because nothing is inside it: "${dragRow.replace(/\n/g, " ")}"`);

d.check((await d.error()) === "", "no errors were raised along the way");

process.exit(await d.report("Spaces — polygon (click ×3 + double-click) and region (drag)"));
