import { test, beforeEach } from "node:test";
import { stripComments } from "../testing/stripComments.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { useSettingsStore } from "../../state/settingsStore.ts";
import { useUndoScopeStore } from "../../state/undoScopeStore.ts";
import { DEFAULT_SETTINGS } from "./schema.ts";
import type { CustomTool } from "./schema.ts";
import { settingsHistory, settingsEdit, __testing } from "./settingsHistory.ts";
import { history, type Command } from "../commands/history.ts";
import {
  activeHistory, canUndoActive, redoActive, undoActive, undoLabel,
} from "../commands/undoRouting.ts";
import {
  addMyToolsSection,
  addToFavorites,
  addToMyTools,
  deleteMyTool,
  deleteMyToolsSection,
  moveMyTool,
  renameMyTool,
  FAVORITES_SECTION,
} from "../toolbox/toolbox.ts";

/**
 * The SETTINGS undo stack, and the routing that decides which stack `Ctrl+Z`
 * reaches.
 *
 * ⚠⚠ **The defect this is built against was measured on `:97`, not reasoned
 * about**: delete a saved stamp, press `Ctrl+Z`, and **two markups left the
 * sheet** (Markups List 4 → 2). The settings change was on no stack, so undo
 * skipped it and reversed the newest thing that was. So the load-bearing test
 * here is not "undo restores the stamp" — it is **"undo restores the stamp AND
 * the document is untouched"**, because a build that restored the stamp and
 * *also* ate a markup would pass the obvious half.
 *
 * ⚠ the owner ruled on 2026-08-14, choosing a separate stack over blocking undo.
 */

/** Comments out, then scan — `state/confirmStore.test.ts` carries the why. */
const codeOnly = (text: string) =>
  stripComments(text);

const mk = (name: string, baseTool = "line", extra: Partial<CustomTool> = {}): CustomTool =>
  ({ id: "", name, baseTool, style: {}, ...extra }) as CustomTool;

/** A document command that counts, standing in for a markup edit. */
class Marks implements Command {
  static count = 0;
  readonly label = "Draw";
  do() { Marks.count++; }
  undo() { Marks.count--; }
}

beforeEach(() => {
  useSettingsStore.setState({ settings: { ...DEFAULT_SETTINGS, customTools: [] } });
  settingsHistory.clear();
  history.clear();
  Marks.count = 0;
  useUndoScopeStore.setState({ scope: "document" });
});

const tools = () => useSettingsStore.getState().settings.customTools;
const names = () => tools().map((t) => t.name);

// ── The flagship: the measured defect, both halves ───────────────────────────

test("Ctrl+Z after deleting a stamp restores the stamp and leaves the document alone", () => {
  history.execute(new Marks());
  history.execute(new Marks());
  assert.equal(Marks.count, 2, "two document edits on the document stack");

  const stamp = addToMyTools(mk("Two Boxes", "group"));
  assert.deepEqual(names(), ["Two Boxes"]);
  deleteMyTool(stamp.id);
  assert.deepEqual(names(), [], "gone, as the confirm promised");

  // The scope followed the change — this is what points Ctrl+Z at the settings.
  assert.equal(useUndoScopeStore.getState().scope, "settings");
  undoActive();

  assert.deepEqual(names(), ["Two Boxes"], "the stamp came back");
  // ⚠⚠ THE HALF THE OLD BUILD FAILED. 4 → 2 on the sheet was the whole defect.
  assert.equal(Marks.count, 2, "the document was not touched");
  assert.equal(history.canUndo(), true, "the document stack still has its edits");
});

test("a second Ctrl+Z stays in the settings scope — it does NOT fall through", () => {
  history.execute(new Marks());
  const a = addToMyTools(mk("A"));
  deleteMyTool(a.id);

  undoActive(); // restores A
  assert.deepEqual(names(), ["A"]);
  undoActive(); // undoes the add — still settings
  assert.deepEqual(names(), []);
  undoActive(); // ⚠ nothing left in this scope: it must do NOTHING
  assert.equal(Marks.count, 1, "an exhausted settings stack must not reach the document");
  assert.equal(canUndoActive(), false);
});

test("redo re-applies the settings edit, and the scope does not move on undo/redo", () => {
  const a = addToMyTools(mk("A"));
  deleteMyTool(a.id);
  undoActive();
  assert.deepEqual(names(), ["A"]);
  assert.equal(useUndoScopeStore.getState().scope, "settings", "undo must not re-point the scope");
  redoActive();
  assert.deepEqual(names(), [], "redo deletes it again");
});

// ── Touching a surface re-points the scope ───────────────────────────────────

test("working in the document again points Ctrl+Z back at it", () => {
  const a = addToMyTools(mk("A"));
  deleteMyTool(a.id);
  assert.equal(useUndoScopeStore.getState().scope, "settings");

  // What the viewport's pointerdown does — and then a draw.
  useUndoScopeStore.getState().setScope("document");
  history.execute(new Marks());
  undoActive();

  assert.equal(Marks.count, 0, "the drawing was undone");
  assert.deepEqual(names(), [], "and the deleted stamp stayed deleted");
});

test("the Edit menu says which stack it will undo", () => {
  assert.equal(undoLabel("document"), "Undo");
  assert.equal(undoLabel("settings"), "Undo Tool Change");
  assert.equal(activeHistory("settings"), settingsHistory);
  assert.equal(activeHistory("document"), history);
});

// ── Only the changed leaves are restored ─────────────────────────────────────

test("undoing a tool edit does not revert an unrelated preference changed since", () => {
  const a = addToMyTools(mk("A"));
  settingsHistory.clear();
  deleteMyTool(a.id);

  // ⚠ `iconSize` and `view` are deliberately NOT undoable (see `applyTool`). A
  // whole-object snapshot would drag them back and nobody would know why.
  useSettingsStore.getState().update((s) => ({
    ...s,
    stampCollection: { ...s.stampCollection, iconSize: 62, view: "symbol" },
  }));

  undoActive();

  assert.deepEqual(names(), ["A"], "the tool came back");
  const sc = useSettingsStore.getState().settings.stampCollection;
  assert.equal(sc.iconSize, 62, "the Size slider stayed where the user put it");
  assert.equal(sc.view, "symbol", "and so did the view");
});

test("a section edit restores its own sub-key without disturbing its neighbours", () => {
  addMyToolsSection("Doors", "stampCollection");
  settingsHistory.clear();
  deleteMyToolsSection("Doors", "stampCollection");
  useSettingsStore.getState().update((s) => ({
    ...s,
    stampCollection: { ...s.stampCollection, iconSize: 48 },
  }));

  undoActive();
  const sc = useSettingsStore.getState().settings.stampCollection;
  assert.deepEqual(sc.sections, ["Doors"], "the section came back");
  assert.equal(sc.iconSize, 48, "iconSize lives on the same object and must not follow it");
});

test("diffPaths walks to the changed leaf and treats an array as one", () => {
  const before = { a: { b: 1, c: [1, 2] }, d: 9 };
  const after = { a: { b: 1, c: [2, 1] }, d: 9 };
  const patches = __testing.diffPaths(before, after);
  assert.deepEqual(patches.map((p) => p.path.join(".")), ["a.c"]);
  assert.deepEqual(patches[0].before, [1, 2]);
});

// ── No entry for an edit that changed nothing ────────────────────────────────

test("a no-op settings edit pushes no undo entry", () => {
  addMyToolsSection("Doors", "toolbox");
  settingsHistory.clear();

  addMyToolsSection("Doors", "toolbox"); // duplicate — the store returns `s`
  assert.equal(settingsHistory.canUndo(), false, "a duplicate section is not an edit");

  const a = addToMyTools(mk("A"));
  settingsHistory.clear();
  moveMyTool(a.id, 1, [a.id]); // last of its group — nothing to trade with
  assert.equal(settingsHistory.canUndo(), false, "an undo that appears to do nothing is worse than none");
});

test("settingsEdit with an empty body records nothing", () => {
  settingsEdit("Nothing", () => {});
  assert.equal(settingsHistory.canUndo(), false);
});

// ── Nesting: one verb, one step ──────────────────────────────────────────────

test("Add to Favorites is ONE undo step and leaves no empty section behind", () => {
  const a = addToMyTools(mk("Blue Line"));
  settingsHistory.clear();

  addToFavorites(a);
  const after = useSettingsStore.getState().settings;
  assert.deepEqual(after.toolbox.sections, [FAVORITES_SECTION]);
  assert.equal(after.customTools[0].section, FAVORITES_SECTION);

  undoActive();

  const back = useSettingsStore.getState().settings;
  assert.equal(back.customTools[0].section, undefined, "unpinned");
  // ⚠ The reason nesting records at the OUTERMOST call. Two entries would undo
  // to a state the user never saw: the section created, nothing in it.
  assert.deepEqual(back.toolbox.sections, [], "the section it created went with it");
  assert.equal(settingsHistory.canUndo(), false, "one verb, one step");
});

test("a rename is undoable", () => {
  const a = addToMyTools(mk("Rectangle", "group"));
  renameMyTool(a.id, "One Box");
  assert.deepEqual(names(), ["One Box"]);
  undoActive();
  assert.deepEqual(names(), ["Rectangle"]);
});

// ── The panels are what CALL it, and the engine cannot see that ─────────────

/**
 * ⚠⚠ **This day's recurring shape is "the code was right and nothing ever
 * called it"** — a key written and never read, an effect on one store of six.
 * Everything above passes with both panels unwired: the scope would simply
 * never become `"settings"` when a user works in one, and `Ctrl+Z` would go
 * back to eating markups with the whole suite green.
 */
test("⚠⚠ both toolbox panels CLAIM the settings undo scope", () => {
  const panels = ["StampCollectionPanel", "TakeoffHangerPanel"];
  for (const p of panels) {
    const src = codeOnly(readFileSync(new URL(`../../ui/panels/${p}.tsx`, import.meta.url), "utf8"));
    assert.match(src, /onPointerDownCapture=\{claimSettingsUndo\}/, `${p} does not claim the undo scope`);
  }
});

test("⚠ neither delete confirmation still promises it cannot be undone", () => {
  // ⚠ Comments stripped first: the docstring recording WHY that sentence went
  // away quotes it. A scan that includes the prose about the code is not a scan
  // of the code — `confirmStore.test.ts` paid for that lesson.
  for (const p of ["StampCollectionPanel", "TakeoffHangerPanel"]) {
    const src = codeOnly(readFileSync(new URL(`../../ui/panels/${p}.tsx`, import.meta.url), "utf8"));
    assert.doesNotMatch(src, /cannot be undone/, `${p}'s dialog states something that is no longer true`);
    assert.match(src, /\$\{UNDO_HINT\}/, `${p} should tell the user how to undo it`);
  }
});

test("⚠ …and that stripper does not eat a real message", () => {
  // The same both-directions check the confirm ban carries: a stripper that
  // removed too much would make the scan above pass on a panel that still says
  // it, which is the invisible failure.
  const fixture = ['// message: "This cannot be undone."', 'message: `Delete? This cannot be undone.`'].join("\n");
  const stripped = codeOnly(fixture);
  assert.match(stripped, /Delete\? This cannot be undone/, "the stripper ate a real message");
  assert.equal((stripped.match(/cannot be undone/g) ?? []).length, 1, "the prose copy survived");
});

test("a reorder is undoable, and it restores the ORDER not just the members", () => {
  const a = addToMyTools(mk("A"));
  const b = addToMyTools(mk("B"));
  settingsHistory.clear();
  moveMyTool(a.id, 1, [a.id, b.id]);
  assert.deepEqual(names(), ["B", "A"]);
  undoActive();
  assert.deepEqual(names(), ["A", "B"]);
});
