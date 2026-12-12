/**
 * PROBE — Dynamic Fill (§649), driven end to end with a REAL mouse click.
 *
 * ⚠⚠ This exists because HANDOFF.md trap 10 is not universally true. That trap
 * says synthetic pointer events never reach the canvas AND that real clicks
 * don't either, so canvas tools "can be wired and unit-tested but not driven end
 * to end here" — which is why Dynamic Fill spent two sessions as "the ONE thing
 * never seen working", and why §171's picks were declared undrivable.
 *
 * A real Chromium under Playwright DOES deliver the click. Everything trap 10
 * describes still holds for the harness it was written about; it is a fact about
 * that harness, not about the app. See README.md.
 *
 * Dynamic Fill is the reference case: one click with a visible result on both
 * halves of the feature (an Area markup AND a Space), so it fails loudly if any
 * link in the chain — pointer plumbing, `fill:pointPicked`, the raster, the
 * engine, the canonical mapping, the two commands — breaks.
 *
 *   node tools/canvas-drive/probe-dynamicfill.mjs      (see README.md for setup)
 */
import { open, PAGE, RECT } from "./drive.mjs";

/** What a takeoff wants: the clear area inside the stroked wall. */
const INSIDE = (RECT.w - RECT.stroke) * (RECT.h - RECT.stroke);

const d = await open({ measurementColumn: true });
const rowsBefore = await d.countRows();

/**
 * NEGATIVE CONTROL, FIRST. A probe that can only pass proves nothing — and the
 * refusal is the half that matters most anyway: App.tsx says a fill that goes
 * wrong is REPORTED, because "nothing happened" is indistinguishable from a
 * broken tool. Nobody had ever driven that path.
 *
 * The seed is the open sheet inside the red border, which encloses ~90% of the
 * page — well past `maxFraction` (0.6), so the engine must call it a leak and
 * make NO markup rather than hand back a confident, plausible, wrong area.
 */
d.check(await d.arm("Dynamic Fill"), "Dynamic Fill armed");
// ⚠ The control's visible text is "Gap"; "Gap Close" is its aria-label only.
// Probing for the visible string reports an armed tool as unarmed, which is the
// "suspect your probe first" trap in the shape it actually arrives in.
d.check((await d.page.getByLabel("Gap Close").count()) > 0, "the Gap Close control is up — the tool is really armed");

await d.clickCanonical(PAGE.w / 2, 650);
await d.page.waitForTimeout(4000);

const leak = await d.error();
d.check(/fill escaped/i.test(leak), `a leaking fill SAYS SO: "${leak.slice(0, 50)}…"`);
d.check((await d.countRows()) === rowsBefore, `a leaking fill makes no markup (still ${rowsBefore} rows)`);

// Dismiss it, so a stale banner cannot stand in for a message the next step owes.
await d.dismissError();

/* ── the fill that must work ──────────────────────────────────────────────── */

d.check(await d.arm("Dynamic Fill"), "the tool re-armed for the fill that should succeed");
await d.clickCanonical(RECT.x + RECT.w / 2, RECT.y + RECT.h / 2);
await d.page.waitForTimeout(9000);

const rowsAfter = await d.countRows();
d.check(rowsAfter > rowsBefore, `the Markups List grew (${rowsBefore} → ${rowsAfter} rows)`);

const rowText = await d.page.locator("tbody tr").first().innerText().catch(() => "");
d.check(/Area/.test(rowText), "the new row is typed Area (§1021 — a fill has no markup type of its own)");

const area = await d.measurementOf(0);
d.check(area !== null, `the row carries a measured area${area === null ? "" : `: ${area} pt²`}`);
d.check((await d.error()) === "", "a fill that worked reports no error");

// §649 — "creates Spaces AND measurement markups". Both halves, one click.
// ⚠ Last, because opening a panel moves the page (see drive.mjs `pageBox`).
d.check(await d.openPanel("Spaces"), "the Spaces panel opened");
d.check(/Space\s*1/.test(await d.text()), "it shows Space 1 — the fill made a zone too");

if (area !== null) {
  const delta = area - INSIDE;
  const a = RECT.w - RECT.stroke;
  const b = RECT.h - RECT.stroke;
  const inset = (a + b - Math.sqrt((a + b) ** 2 + 4 * delta)) / 4;
  console.log("\nAccuracy against the fixture's own geometry:");
  console.log(`  path centreline : ${(RECT.w * RECT.h).toFixed(1)} pt²`);
  console.log(`  inside the ink  : ${INSIDE.toFixed(1)} pt²   <- what a takeoff wants`);
  console.log(`  fill reported   : ${area.toFixed(1)} pt²`);
  console.log(`  delta           : ${delta.toFixed(1)} pt²  (${((delta / INSIDE) * 100).toFixed(2)}%)`);
  console.log(`  implied inset   : ${inset.toFixed(3)} pt  = ${(inset * 2).toFixed(2)} raster px at FILL_SCALE 2`);
}

process.exit(await d.report("Dynamic Fill — a real click, both halves of §649, and the refusal"));
