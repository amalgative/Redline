import { test } from "node:test";
import assert from "node:assert/strict";
import { IDLE, indicatorLabel, type UpdateStage, type UpdateState } from "../updater/core/policy";
import { DEFAULT_UPDATER_TEXT } from "../updater/defaultText";
import { startScreenUpdateLabel } from "./startScreenUpdateOffer";

/**
 * THE START SCREEN'S UPDATE BUTTON — when it is there, and what it says.
 *
 * The owner, 2026-10-01: a blue button beside New PDF… / Open… when a new version is offered.
 * ⚠ What this CANNOT see is the button: that it is on screen, on top, blue and opens the
 * panel is `tools/canvas-drive/probe-startscreen-update.mjs`. This pins the decision.
 */

/**
 * ⚠ Every stage, spelled out against the TYPE: `satisfies` on a `Record<UpdateStage, …>` makes
 * a stage added to `policy.ts` a compile error here, so the list cannot fall behind silently.
 */
const SHOWN = {
  idle: false,
  checking: false,
  available: true,
  downloading: true,
  ready: true,
  error: false,
} satisfies Record<UpdateStage, boolean>;
const STAGES = Object.keys(SHOWN) as UpdateStage[];

const at = (stage: UpdateStage, version: string | null, bytesDone = 0, bytesTotal: number | null = null) =>
  startScreenUpdateLabel({ stage, version, bytesDone, bytesTotal });

test("the button says what it does, and names the version it would install", () => {
  assert.equal(at("available", "0.7.5"), "Update to 0.7.5");
  assert.equal(at("ready", "0.7.5"), "Restart to update");
  // ⚠ A feed that names no version still gets a button with WORDS — never "Update to null".
  assert.equal(at("available", null), "Update available");
});

test("⛔⛔ a download shows the VERSION and the PERCENT DONE (the owner, 2026-10-01: \"both\")", () => {
  assert.equal(at("downloading", "0.7.5", 4, 10), "Downloading 0.7.5… 40%");
  assert.equal(at("downloading", "0.7.5", 0, 10), "Downloading 0.7.5… 0%", "0% is a real answer once the total is known");
  assert.equal(at("downloading", "0.7.5", 10, 10), "Downloading 0.7.5… 100%");
  assert.equal(at("downloading", null, 4, 10), "Downloading update… 40%");
  // ⚠ The SAME rounding as the status bar, so the two never show different numbers at once.
  for (const [done, total] of [[1, 3], [2, 3], [199, 400], [999, 1000]] as const) {
    const bar = indicatorLabel({ ...IDLE, stage: "downloading", version: "0.7.5", bytesDone: done, bytesTotal: total }, DEFAULT_UPDATER_TEXT);
    const pct = /(\d+)%/.exec(at("downloading", "0.7.5", done, total) ?? "")?.[1];
    assert.ok(pct !== undefined && bar?.includes(`${pct}%`), `${done}/${total}: the button says ${pct}%, the bar says ${JSON.stringify(bar)}`);
  }
});

test("⛔ no total, no percentage — never NaN%, Infinity% or 104%", () => {
  // A feed that omits the length is normal; the label then says what it knows.
  assert.equal(at("downloading", "0.7.5", 500, null), "Downloading 0.7.5…");
  assert.equal(at("downloading", "0.7.5", 500, 0), "Downloading 0.7.5…");
  assert.equal(at("downloading", "0.7.5", Number.NaN, 10), "Downloading 0.7.5…");
  assert.equal(at("downloading", null, 0, null), "Downloading update…");
  // A server that sends more than it declared.
  assert.equal(at("downloading", "0.7.5", 104, 100), "Downloading 0.7.5… 100%");
  for (const [done, total] of [[5, null], [5, 0], [Number.NaN, 10], [104, 100], [-1, 10], [1, Number.POSITIVE_INFINITY]] as const) {
    const label = at("downloading", "0.7.5", done, total) ?? "";
    assert.doesNotMatch(label, /NaN|Infinity/, `${done}/${total}: ${label}`);
    const shown = /(-?\d+)%/.exec(label)?.[1];
    if (shown !== undefined) assert.ok(Number(shown) >= 0 && Number(shown) <= 100, `${done}/${total}: ${label}`);
  }
  // ⚠ The percentage belongs to a DOWNLOAD: byte counts left over in another stage add nothing.
  assert.equal(at("available", "0.7.5", 4, 10), "Update to 0.7.5");
  assert.equal(at("ready", "0.7.5", 10, 10), "Restart to update");
});

test("⛔ no offer, no button — idle, a check in flight and a failed check are all silent", () => {
  for (const stage of STAGES) {
    const label = at(stage, "0.7.5");
    assert.equal(label !== null, SHOWN[stage], `${stage}: ${JSON.stringify(label)}`);
  }
  // ⚠ The control: the table has both answers in it, or the loop above proves nothing.
  assert.deepEqual([...new Set(Object.values(SHOWN))].sort(), [false, true]);
});

test("⛔⛔ it is offered in EXACTLY the stages the status bar's indicator is", () => {
  /*
   * Two surfaces for one offer. If they disagreed, the start screen would offer an update the
   * bar denied (or the reverse) — and the bar is the only one left once a document is open.
   */
  for (const stage of STAGES) {
    for (const version of ["0.7.5", null]) {
      const state: UpdateState = { ...IDLE, stage, version };
      assert.equal(
        startScreenUpdateLabel(state) !== null,
        indicatorLabel(state, DEFAULT_UPDATER_TEXT) !== null,
        `${stage} / ${version}: the start screen and the status bar disagree about whether there is an offer`,
      );
    }
  }
});
