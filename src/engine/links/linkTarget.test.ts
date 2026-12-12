import { test } from "node:test";
import assert from "node:assert/strict";
import { useLinksStore } from "../../state/linksStore.ts";
import type { FlagAction } from "../flags/flags.ts";

/**
 * §1664 — hyperlinking to a file from the Folder panel.
 *
 * The rectangle is drawn by the ordinary hyperlink tool, which knows nothing
 * about files; the TARGET is parked in the links store between arming the tool
 * and the pick landing. These tests cover that hand-off, which is the only new
 * state the feature introduces and the only place it can go wrong silently.
 */

const store = useLinksStore;

function reset() {
  store.setState({ byDoc: {}, pendingLinkFile: null });
}

/** What App does when a hyperlink pick lands. */
function actionForPick(page: number): { action: FlagAction; title?: string } {
  const target = store.getState().pendingLinkFile;
  const out = {
    action: (target ? { kind: "openFile", path: target.path } : { kind: "jumpPage", page }) as FlagAction,
    ...(target ? { title: target.name } : {}),
  };
  store.getState().setPendingLinkFile(null);
  return out;
}

test("with no target a link keeps the harmless self-page default", () => {
  reset();
  const { action, title } = actionForPick(4);
  assert.deepEqual(action, { kind: "jumpPage", page: 4 });
  assert.equal(title, undefined);
});

test("an armed target makes the link OPEN THAT FILE", () => {
  reset();
  store.getState().setPendingLinkFile({ path: "/plans/A-102.pdf", name: "A-102.pdf" });
  const { action, title } = actionForPick(0);
  assert.deepEqual(action, { kind: "openFile", path: "/plans/A-102.pdf" });
  assert.equal(title, "A-102.pdf", "the row reads as the file, not as coordinates");
});

test("⚠ the target is CLEARED once the link lands", () => {
  // A target that outlived its pick would silently attach itself to the next
  // link anybody drew — a link to the wrong file, created by someone who never
  // asked for one.
  reset();
  store.getState().setPendingLinkFile({ path: "/a.pdf", name: "a.pdf" });
  actionForPick(0);
  assert.equal(store.getState().pendingLinkFile, null);
  const second = actionForPick(7);
  assert.deepEqual(second.action, { kind: "jumpPage", page: 7 }, "the next link is ordinary");
});

test("arming twice keeps the LAST file picked", () => {
  reset();
  store.getState().setPendingLinkFile({ path: "/a.pdf", name: "a.pdf" });
  store.getState().setPendingLinkFile({ path: "/b.pdf", name: "b.pdf" });
  assert.equal(actionForPick(0).action.path, "/b.pdf");
});

test("a target can be abandoned without creating anything", () => {
  reset();
  store.getState().setPendingLinkFile({ path: "/a.pdf", name: "a.pdf" });
  store.getState().setPendingLinkFile(null);
  assert.deepEqual(actionForPick(2).action, { kind: "jumpPage", page: 2 });
});

test("the store starts with no target", () => {
  reset();
  assert.equal(store.getState().pendingLinkFile, null);
});
