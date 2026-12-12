import { test } from "node:test";
import assert from "node:assert/strict";
import { getTool } from "./tools.ts";
import { TOOL_GROUPS, isEnabled } from "../../ui/toolList.ts";

/**
 * **Which tools stay armed after a use, and which drop back to the cursor.**
 *
 * ## The mechanism, because it is not one flag
 *
 * `behavior.revertToSelectAfterDraw` (default **true**) makes a commit return to
 * Select. A tool declaring `repeatable` opts out and stays armed regardless.
 * ⚠ A third class exists and is easy to miss: tools that never call
 * `commitMarkup` at all — the eraser sweeps, and the text-selection tools
 * (Highlight, Select Redact) write through `AddMarkupsCommand` directly. **They
 * stay armed without any flag**, and nothing here or in `tools.ts` says so
 * except in prose.
 *
 * ## ⚠⚠ THE REPORT THIS PINS
 *
 * The owner, 2026-09-08: the redaction tool dropped back to the cursor after every
 * mark. Measured: `Select Redact` already stayed armed and `Rectangle Redact`
 * did not — **the two halves of one feature behaved differently**, and the drag
 * one was the odd one out. Marking is not destructive (Apply Redactions is), so
 * staying armed costs nothing and reverting costs a click per region.
 */

test("⚠⚠⚠ BOTH redaction tools stay armed — you do not mark one region and stop", () => {
  assert.equal(
    getTool("redaction").repeatable,
    true,
    "Rectangle Redact reverts to the cursor after each mark, while Select Redact stays armed — " +
      "the same feature behaving two ways",
  );
});

test("⚠ the repeatable set is SMALL and deliberate — this pins which tools are in it", () => {
  /**
   * ⚠ Not a floor and not a ceiling: an exact list. A tool quietly gaining
   * `repeatable` changes how the app feels for everyone who has the default
   * setting on, and a tool quietly losing it is the bug above. Either direction
   * should be a decision somebody made, so either direction fails here.
   */
  const repeatable = TOOL_GROUPS.flatMap((g) =>
    g.tools.filter((t) => isEnabled(t) && getTool(t.id).repeatable).map((t) => t.id),
  ).sort();
  assert.deepEqual(repeatable, ["count", "flag", "note", "redaction", "stamp"]);
});

test("⚠ the ordinary drawing tools still revert — the default is not quietly inverted", () => {
  // The control. If `repeatable` defaulted to true, every test above still
  // passes and the whole app changes behaviour.
  for (const id of ["rectangle", "ellipse", "line", "polyline", "text"]) {
    assert.equal(getTool(id).repeatable ?? false, false, `${id} became repeatable`);
  }
});
