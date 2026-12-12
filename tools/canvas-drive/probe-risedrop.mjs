/**
 * PROBE — §1061 **Rise/Drop**, and its exclusion with §1059 Depth.
 *
 * ⚠⚠ **The exclusion is the part that needs driving.** The arithmetic (added to
 * the length total, after the slope multiplier, only when calibrated, never on
 * an area) is unit-tested and mutation-proved in `measure/riseDrop.test.ts` —
 * five mutants, five caught. What no unit test can see is whether the two
 * FIELDS in the panel actually clear each other, because that is a round trip
 * through `markup.modify`, the store and a re-render.
 *
 * ⚠ §1059 and §1061 each declare the exclusion of the other, so it is checked in
 * BOTH directions. A one-way check passes against an implementation where the
 * last field edited silently wins.
 *
 *   node tools/canvas-drive/probe-risedrop.mjs   (see README.md for setup)
 */
import { open } from "./drive.mjs";

const d = await open();

d.check(await d.arm("Length"), "the Length tool armed");
await d.dragCanonical(120, 620, 320, 620);
await d.page.waitForTimeout(900);

d.check(await d.openPanel("Measurements"), "the Measurements panel opened");
await d.page.waitForTimeout(700);

/** A field in the Measurements panel, by its visible label. */
const field = (label) =>
  d.page.locator(".pnl-field").filter({ hasText: label }).locator("input").first();

const valueOf = async (label) => {
  const f = field(label);
  return (await f.count()) ? await f.inputValue() : null;
};

d.check((await field("Rise/Drop").count()) > 0, "§1061 — the panel offers a Rise/Drop field");
d.check((await field("Depth").count()) > 0, "…beside §1059's Depth");

/**
 * ⚠ THE CONTROL, and it is a STATE rather than an unbuilt feature: both fields
 * start EMPTY. Without it, "setting one clears the other" passes against a
 * panel that never shows a value at all.
 */
d.check((await valueOf("Rise/Drop")) === "", "THE CONTROL — Rise/Drop starts empty");
d.check((await valueOf("Depth")) === "", "…and so does Depth");

/* ── a depth, then a rise: the rise must take the depth away ──────────────── */

await field("Depth").fill("4");
await field("Depth").blur();
await d.page.waitForTimeout(800);
d.check((await valueOf("Depth")) === "4", "a depth was accepted");

await field("Rise/Drop").fill("9");
await field("Rise/Drop").blur();
await d.page.waitForTimeout(900);
d.check((await valueOf("Rise/Drop")) === "9", "a rise was accepted");
d.check((await valueOf("Depth")) === "", "⚠⚠ setting a Rise/Drop CLEARED the Depth (§1061 excludes it)");

/* ── and the other direction, which a one-way check would miss ────────────── */

await field("Depth").fill("6");
await field("Depth").blur();
await d.page.waitForTimeout(900);
d.check((await valueOf("Depth")) === "6", "a depth was accepted again");
d.check((await valueOf("Rise/Drop")) === "", "⚠⚠ setting a Depth CLEARED the Rise/Drop (§1059 excludes it)");

/* ── a DROP is negative — half the feature, and easy to refuse by accident ── */

await field("Rise/Drop").fill("-5");
await field("Rise/Drop").blur();
await d.page.waitForTimeout(900);
d.check((await valueOf("Rise/Drop")) === "-5",
  "a DROP is accepted — the field is signed, unlike Depth's min=0");

d.check(!(await d.error()), `no error banner (${await d.error()})`);

process.exit(await d.report("§1061 Rise/Drop — the field, and the exclusion both ways"));
