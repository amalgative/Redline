import { test } from "node:test";
import assert from "node:assert/strict";
import { ReorderMarkupsCommand, RestoreCommitCommand } from "./markupCommands.ts";
import { DeletePagesCommand, PastePagesCommand } from "./pageCommands.ts";
import { usePageModelStore, identityModel } from "../../state/pageModelStore.ts";
import { useSceneStore } from "../../state/sceneStore.ts";
import { useDocumentsStore } from "../../state/documentsStore.ts";
import { useCalibrationStore } from "../../state/calibrationStore.ts";
import { buildClip } from "../pages/pageClipboard.ts";
import type { Markup } from "../scene/markup.ts";

/**
 * §H12.2 — **⌘Z must not delete somebody else's markup.**
 *
 * ## ⚠⚠⚠ WHAT THESE ASSERT THAT THE UNIT TESTS CANNOT
 *
 * `markupReconcile.test.ts` proves the FUNCTION leaves a foreign markup alone.
 * These prove the three commands that used to write a stale array actually
 * REACH it — which is a different question, and the one a refactor gets wrong:
 * a helper can be perfect and called from nowhere.
 *
 * ⚠ Every test here injects the foreign markup **between the `do` and the
 * `undo`**, because that is the only window in which the old code was wrong.
 * Injecting it before construction would put it in the snapshot, and the test
 * would pass against the code it is meant to catch.
 *
 * ⚠⚠ The "foreign" markup stands in for a remote op. Nothing dials a room yet —
 * but `flatten/flattenRun.ts` and `state/eraseStore.ts` already write the scene
 * outside the undo stack, so a second writer is not hypothetical even today.
 */

const DOC = "doc-collab-undo";

const m = (id: string, page = 0, over: Partial<Markup> = {}): Markup =>
  ({
    id, page, layerId: null, type: "rectangle",
    x: 10, y: 20, width: 30, height: 40,
    strokeColor: "#ff3b30", strokeWidth: 2, strokeOpacity: 1,
    fillColor: null, fillOpacity: 0.2, lineStyle: "solid",
    author: "dev", createdAt: 0, subject: "Rectangle",
    ...over,
  }) as Markup;

function setup(pageCount: number, markups: Markup[]) {
  useDocumentsStore.setState({
    documents: [{
      id: DOC, path: null, amedPath: null, name: "set.pdf",
      pageCount, currentPage: 0, schemaVersion: null,
    }],
    activeDocId: DOC,
  });
  usePageModelStore.getState().setModel(DOC, identityModel(pageCount));
  useSceneStore.getState().createScene(DOC);
  useSceneStore.getState().setMarkups(DOC, markups);
  useCalibrationStore.getState().setDoc(DOC, { default: null, pages: {}, regions: [] });
}

const idsNow = () => useSceneStore.getState().scenes[DOC].markups.map((x) => x.id);

/** A remote op arriving: somebody else's markup, written straight to the store. */
const remoteDraws = (id: string, page = 0) =>
  useSceneStore.getState().addMarkup(DOC, m(id, page, { author: "sam" }));

/* ── z-order ─────────────────────────────────────────────────────────────── */

test("⚠⚠⚠ undoing a z-order change keeps a markup drawn since", () => {
  const before = [m("a"), m("b"), m("c")];
  setup(1, before);
  const after = [m("c"), m("a"), m("b")];
  const cmd = new ReorderMarkupsCommand(DOC, before, after);

  cmd.do();
  assert.deepEqual(idsNow(), ["c", "a", "b"]);

  remoteDraws("sam1");
  cmd.undo();

  assert.ok(idsNow().includes("sam1"), `sam1 must survive: ${idsNow().join(",")}`);
  assert.deepEqual(idsNow(), ["a", "b", "c", "sam1"], "and the owned order is restored");
});

/* ── §H2.6 version checkout ──────────────────────────────────────────────── */

/**
 * ⚠⚠ **A checkout means "make THESE markups look like that version".** It is
 * the case where deleting the foreign one is most tempting to call correct —
 * the user did ask for a whole-document state. It is still wrong: they asked
 * about their own history, not about a colleague's live drawing.
 */
test("⚠⚠ undoing a version restore keeps a markup drawn since", () => {
  const before = [m("a"), m("b")];
  setup(1, before);
  const after = [m("a", 0, { x: 500 })];
  const cmd = new RestoreCommitCommand(DOC, before, after, "v3");

  cmd.do();
  assert.deepEqual(idsNow(), ["a"], "the checkout dropped `b`, which is its job");

  remoteDraws("sam2");
  cmd.undo();

  assert.ok(idsNow().includes("sam2"), `sam2 must survive: ${idsNow().join(",")}`);
  assert.ok(idsNow().includes("b"), "and `b` comes back");
});

test("⚠ and the checkout itself does not delete a markup in neither version", () => {
  const before = [m("a")];
  setup(1, before);
  remoteDraws("sam3");
  new RestoreCommitCommand(DOC, before, [m("a", 0, { x: 500 })], "v3").do();
  assert.ok(idsNow().includes("sam3"), `a checkout is not a document wipe: ${idsNow().join(",")}`);
});

/* ── page commands, which is where the shared `restore()` lives ──────────── */

test("⚠⚠⚠ undoing a page DELETE brings its markups back AND keeps one drawn since", () => {
  setup(3, [m("p0", 0), m("p1", 1), m("p2", 2)]);
  const cmd = new DeletePagesCommand(DOC, [1]);

  cmd.do();
  assert.deepEqual(idsNow().sort(), ["p0", "p2"], "page 1's markup goes with the page");

  remoteDraws("sam4", 0);
  cmd.undo();

  assert.ok(idsNow().includes("sam4"), `sam4 must survive: ${idsNow().join(",")}`);
  for (const id of ["p0", "p1", "p2"]) {
    assert.ok(idsNow().includes(id), `${id} must come back: ${idsNow().join(",")}`);
  }
});

/**
 * ⚠⚠ **THE ONE PAGE COMMAND THAT CREATES MARKUPS, and the one that needed an
 * `undo` override.** A reconcile removes nothing it was not told about — so
 * without the override, undoing a page paste would leave its ink behind on a
 * page that no longer exists. This is the test that fails if that override is
 * deleted, and no other test in the repo notices.
 */
test("⚠⚠ undoing a page PASTE removes what it pasted, and only that", () => {
  setup(2, [m("p0", 0), m("p1", 1)]);
  const clip = buildClip(
    DOC, [1], usePageModelStore.getState().modelOf(DOC),
    useSceneStore.getState().scenes[DOC].markups,
    useCalibrationStore.getState().ofDoc(DOC).pages, "copy",
  );
  const cmd = new PastePagesCommand(DOC, clip, 2);

  cmd.do();
  const afterPaste = idsNow();
  assert.equal(afterPaste.length, 3, `the paste added one markup: ${afterPaste.join(",")}`);
  const pastedId = afterPaste.find((id) => id !== "p0" && id !== "p1");
  assert.ok(pastedId, "the pasted markup has a FRESH id, which is why it must be recorded");

  remoteDraws("sam5", 0);
  cmd.undo();

  assert.ok(!idsNow().includes(pastedId), `the pasted markup must go: ${idsNow().join(",")}`);
  assert.ok(idsNow().includes("sam5"), `sam5 must survive: ${idsNow().join(",")}`);
  assert.deepEqual(idsNow().sort(), ["p0", "p1", "sam5"]);
});

/**
 * ⚠⚠ **THE REDO CONTROL.** `pasteMarkups` mints fresh ids on every run, so a
 * command that recorded them once and reused the record would fail to remove
 * the SECOND paste — leaving a markup behind on a page that undo removed.
 */
test("⚠⚠ redo then undo removes the SECOND paste's markups, not the first's", () => {
  setup(2, [m("p0", 0), m("p1", 1)]);
  const clip = buildClip(
    DOC, [1], usePageModelStore.getState().modelOf(DOC),
    useSceneStore.getState().scenes[DOC].markups,
    useCalibrationStore.getState().ofDoc(DOC).pages, "copy",
  );
  const cmd = new PastePagesCommand(DOC, clip, 2);

  cmd.do();
  const first = idsNow().find((id) => id !== "p0" && id !== "p1");
  cmd.undo();
  cmd.do();
  const second = idsNow().find((id) => id !== "p0" && id !== "p1");
  assert.notEqual(first, second, "THE CONTROL — a fresh paste mints a fresh id, or this proves nothing");
  cmd.undo();
  assert.deepEqual(idsNow().sort(), ["p0", "p1"], `nothing left behind: ${idsNow().join(",")}`);
});
