import { test } from "node:test";
import { stripComments } from "../../engine/testing/stripComments.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * Two controls that were enabled, visible-looking, and did nothing.
 *
 * ⚠ Both are React render/effect behaviour, and this repo has no jsdom and no
 * React testing library — the constraint `aiApprovalStore` records. So these are
 * SOURCE SCANS, which are the weaker instrument, and each is paired with a
 * measurement taken in the built app on `:97` and written into the code beside
 * the thing it pins. A scan cannot prove a control renders; it can only stop the
 * fix being deleted without anyone noticing.
 */

const src = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

test("⚠⚠ the Version Control row buttons WRAP — 'Restore anyway' is the fourth", () => {
  // ✅ Measured: reachable at a 560px panel, CLIPPED ENTIRELY OUT OF VIEW at
  // ~313px with the identical error state. `.pnl-btnrow` is `display:flex` with
  // no wrap, and a flex item's default `min-width:auto` stops `flex: 1 1 0`
  // shrinking it below its own text — so the fourth button overflows the panel
  // rather than squeezing. The override for the most destructive verb in the
  // panel must not be width-dependent.
  const panel = src("./VersionPanel.tsx");
  const at = panel.indexOf('className="pnl-btnrow"');
  assert.notEqual(at, -1, "the row that holds Restore / Tag / Compare / Restore anyway is gone");
  const decl = panel.slice(at, panel.indexOf(">", at));
  assert.match(
    decl,
    /flexWrap:\s*"wrap"/,
    "the row no longer wraps — a fourth button is clipped out of the panel at its default width",
  );

  // Non-vacuous: the fourth button must still be in this row, or the test is
  // pinning wrapping on a row that no longer needs it.
  assert.match(panel, /Restore anyway/, "the override button is gone from VersionPanel");
});

test("⚠⚠ the Spaces panel forgets its selection when the document changes", () => {
  // ✅ Measured with NO document open, on the pixels rather than by eye: Rename
  // and Delete rendered at peak luminance 225 against the genuinely-disabled
  // Draw Space / Draw Polygon at 106. `disabled={!sel}` stayed false because
  // `sel` outlived its document; both handlers then find a stale id and do
  // nothing. That is this repo's §H7 rule inverted — a control enabled for no
  // reason that does nothing when pressed.
  const panel = src("./SpacesPanel.tsx");
  const at = panel.indexOf("useEffect(");
  assert.notEqual(at, -1, "SpacesPanel has no effect at all — the reset is gone");
  const body = panel.slice(at, panel.indexOf("}, [", at) + 40);
  assert.match(body, /setSel\(null\)/, "the selection is not cleared");
  // ⚠ The MENU too: it carries the Space it was opened on, so one left open
  // across a document switch would act on a Space from the other document.
  assert.match(body, /setMenu\(null\)/, "the row menu is not cleared");
  assert.match(body, /\}, \[activeDocId\]\)/, "the reset is not keyed on the active document");
});

/**
 * ⚠⚠ Defects 32 and 33 are both in code the engine tests cover; what they need
 * pinning here is that the PANELS CALL IT. That is this session's shape — a
 * correct function nothing reaches — so the scan below is about the call sites
 * and nothing else. Both panels are checked: they are the same code twice, and
 * only their default `view` differs.
 */
const TOOL_PANELS = ["./StampCollectionPanel.tsx", "./TakeoffHangerPanel.tsx"] as const;
const stripped = (rel: string) =>
  stripComments(src(rel));

for (const rel of TOOL_PANELS) {
  test(`⚠⚠ ${rel}: Rename shows the names before it edits one`, () => {
    // ✅ Measured on `:97`: Rename in Symbol view renders nothing — the inline
    // field is inside `{view === "detail" && …}`. The name row is behind the same
    // gate, so the field has nowhere to go and nothing to show.
    const panel = stripped(rel);
    const at = panel.indexOf('label: "Rename"');
    assert.notEqual(at, -1, "the Rename item is gone");
    const item = panel.slice(at, panel.indexOf("\n", at));
    assert.match(item, /revealToolNames\(/, "Rename does not reveal the name row it edits");
    assert.match(item, /setEditing\(/, "…and it must still start the edit");

    // Non-vacuous: pinning the call only helps while the gate is what hides the
    // field. If the field stopped being view-gated, this test would be pinning a
    // fix for a defect that had moved.
    assert.match(
      panel,
      /view === "detail" &&/,
      "the name row is no longer view-gated — re-read defect 32 before deleting the reveal",
    );
  });

  test(`⚠⚠ ${rel}: Delete asks first — defect 34`, () => {
    // ✅ Measured on `:97`: deleting a saved stamp presented nothing (24 frames,
    // mean screen brightness flat at 0.3514 — a ConfirmDialog dims the screen) and
    // there is no undo for settings. The Ctrl+Z a user reaches for next went past
    // it into the DOCUMENT history and removed two markups from the sheet.
    //
    // ⚠ A source scan, like the two above, and for the same reason: the store's
    // behaviour is tested in `confirmStore.test.ts`; what cannot be seen from
    // there is whether this menu item calls it.
    const panel = stripped(rel);
    const at = panel.indexOf('label: "Delete"');
    assert.notEqual(at, -1, "the Delete item is gone");
    const item = panel.slice(at, panel.indexOf("\n", at));
    assert.match(item, /delete(Stamp|Tool)\(tool\)/, "Delete calls deleteMyTool directly — the guard is gone");

    // The handler it names must be the one that asks, and it must only delete on
    // a true answer: `confirmAction` resolves FALSE for every unanswered request.
    const handler = panel.slice(panel.search(/const delete(Stamp|Tool) = async/));
    const body = handler.slice(0, handler.indexOf("};") + 2);
    assert.match(body, /await confirmAction\(/, "the delete handler does not ask");
    assert.match(body, /if \(ok\) deleteMyTool\(/, "it deletes without checking the answer");
  });

  test(`⚠⚠ ${rel}: Move Up/Down and their bounds read the SAME rendered list`, () => {
    // Defect 33: `moveMyTool` walked the panel partition while the panel renders
    // SECTIONS, so the last row of a section had an enabled Move Down that
    // silently reordered the file (AE 0 on screen). Both the swap and the greying
    // must come from the group the panel is drawing.
    const panel = stripped(rel);
    const ups = panel.match(/moveMyTool\([^)]*\)/g) ?? [];
    assert.equal(ups.length, 2, `expected Move Up and Move Down; found ${ups.length}`);
    for (const call of ups) {
      assert.match(call, /sibIds\)/, `${call} does not pass the rendered group`);
    }
    const down = panel.slice(panel.indexOf('label: "Move Down"'));
    assert.match(
      down.slice(0, down.indexOf("\n")),
      /disabled: index === siblings\.length - 1/,
      "Move Down's bound is not the rendered group's length",
    );
  });
}

test("⚠ and both controls are still gated on the selection", () => {
  // Clearing `sel` only helps while the gate is what reads it. If a later edit
  // gated these on something else, the reset above would be pinning a fix for a
  // defect that had moved.
  //
  // ⚠⚠ **Comments stripped first**, and this test is why the rule is worth
  // repeating: the docstring above — the one explaining the defect — names the
  // very expression being counted, so the first run measured 3 where the code
  // has 2 and failed on clean. `ApprovalDialog`'s className test records the
  // same trap. **A scan that includes the prose about the code is not a scan of
  // the code.**
  const panel = stripComments(src("./SpacesPanel.tsx"));
  const gated = (panel.match(/disabled=\{!sel\}/g) ?? []).length;
  assert.equal(gated, 2, `Rename and Delete should both be gated on the selection; found ${gated}`);
});
