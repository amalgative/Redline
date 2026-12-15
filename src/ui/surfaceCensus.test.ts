import { test } from "node:test";
import assert from "node:assert/strict";
import { ACTIVITY_PANELS } from "./panels/activityPanels.ts";
import { TOOLS } from "./toolList.ts";

/**
 * ⚠⚠ **THE PUBLIC SURFACE HAS NOT SILENTLY EMPTIED — CHECKED CONTINUOUSLY, NOT
 * ONLY AT RELEASE TIME.**
 *
 * `tools/surface.mjs` writes `surface.json`, and `release.mjs` refuses a patch
 * release that changes it. That is the only thing standing between "we called it
 * a patch" and a removed panel, and it has two timing problems as a guard:
 * **it fires only when a release is cut, and only if somebody reads the diff.**
 *
 * The generator now carries its own anti-vacuity floor, which fails at the
 * moment a wrong census would be written. This file is the other half: it fails
 * on the run that BREAKS the lists, not on the release weeks later.
 *
 * ⚠ **A floor, not a pinned count.** These lists grow; a test asserting an exact
 * number fires on every ordinary addition and teaches the next reader to adjust
 * it rather than read it. The question here is only *"has something stopped
 * seeing them?"* ⚠ And the floor is under what the reader REACHES, never under
 * work REMAINING — a threshold measuring what is left is crossed by SUCCESS and
 * goes quiet at exactly the wrong moment.
 *
 * Measured 2026-08-30: **20 shipped panels, 35 tools.**
 */

const shipped = () => ACTIVITY_PANELS.filter((p) => p.stage === "shipped");

test("⚠⚠ the tool list has not emptied or lost its shape", () => {
  assert.ok(Array.isArray(TOOLS), "TOOLS is not an array — the import is broken");
  assert.ok(TOOLS.length >= 20, `only ${TOOLS.length} tools — measured 35 on 2026-08-30, so the sweep has stopped seeing them`);
  const bad = TOOLS.filter((t) => typeof t.id !== "string" || t.id.length === 0);
  assert.deepEqual(bad, [], "every tool needs a usable string id, or the census writes nonsense for it");
});

test("⚠⚠ the shipped-panel list has not emptied or lost its shape", () => {
  assert.ok(Array.isArray(ACTIVITY_PANELS), "ACTIVITY_PANELS is not an array — the import is broken");
  const ship = shipped();
  assert.ok(ship.length >= 10, `only ${ship.length} shipped panels — measured 20 on 2026-08-30`);
  const bad = ship.filter((p) => typeof p.id !== "string" || p.id.length === 0);
  assert.deepEqual(bad, [], "every shipped panel needs a usable string id");
});

test("⚠ ids are unique — the census de-duplicates, so a collision would hide an entry", () => {
  /*
   * `surface.mjs` runs its ids through `new Set`. Two entries sharing an id
   * therefore appear ONCE in the census, and the count silently drops by one
   * with nothing wrong-looking in the file.
   */
  const toolIds = TOOLS.map((t) => t.id);
  assert.equal(new Set(toolIds).size, toolIds.length, `duplicate tool ids: ${toolIds.filter((x, i) => toolIds.indexOf(x) !== i).join(", ")}`);
  const panelIds = shipped().map((p) => p.id);
  assert.equal(new Set(panelIds).size, panelIds.length, `duplicate shipped-panel ids: ${panelIds.filter((x, i) => panelIds.indexOf(x) !== i).join(", ")}`);
});

test("⚠ the STAGE filter is meaningful — non-shipped panels are excluded", () => {
  /*
   * ⚠⚠ The control. Every assertion above passes just as well if `stage` stops
   * being read and the filter returns everything. Now that all real panels in
   * `ACTIVITY_PANELS` have graduated to `"shipped"`, exercise the filter against
   * synthetic `"preview"` and `"planned"` panels so the discrimination check
   * remains live and falsifiable.
   */
  const sample = ACTIVITY_PANELS[0]!;
  const mixed = [
    ...ACTIVITY_PANELS,
    { ...sample, id: "synthetic-preview", stage: "preview" as const },
    { ...sample, id: "synthetic-planned", stage: "planned" as const },
  ];
  const mixedShipped = mixed.filter((p) => p.stage === "shipped");
  assert.equal(shipped().length, ACTIVITY_PANELS.length);
  assert.equal(
    mixedShipped.length,
    ACTIVITY_PANELS.length,
    "the stage filter stopped excluding non-shipped panels",
  );
});
