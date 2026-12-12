/**
 * The read-only gate — `state/readOnlyStore.ts`, `spec.md` §63.6. The history refuses edits,
 * undo and redo on the ACTIVE read-only document and says why; a drawing tool armed there
 * falls back to Select; looking tools stay; and nothing is refused on any other document.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { History, history } from "../engine/commands/history.ts";
import { LOOKING_TOOLS, setReadOnly, useReadOnlyStore } from "./readOnlyStore.ts";
import { useDocumentsStore } from "./documentsStore.ts";
import { useSceneStore } from "./sceneStore.ts";
import { useAppStore } from "./store.ts";
import { roomReadOnly } from "../ui/huddleSession.ts";

const doc = (id: string) => ({ id, path: null, amedPath: null, name: `${id}.pdf`, pageCount: 1, currentPage: 0, schemaVersion: null });

test("⚠⚠ the history refuses edits, undo AND redo on the active read-only document — and says why", () => {
  useDocumentsStore.setState({ documents: [doc("d1"), doc("d2")], activeDocId: "d1" });
  let n = 0;
  const cmd = { label: "draw", do: () => { n++; }, undo: () => { n--; } };
  history.clear();
  history.execute(cmd);
  assert.equal(n, 1, "the control — an open document takes edits");
  setReadOnly("d1", { reason: "locked", message: "This document is locked in the Huddle — you can look, not mark up." });
  history.execute(cmd);
  assert.equal(n, 1, "⚠⚠ an edit ran on a read-only document");
  assert.match(useAppStore.getState().notice ?? "", /locked/, "the refusal did not say why");
  history.undo();
  assert.equal(n, 1, "⚠ UNDO changed a read-only document — it would make an op the server refuses");
  useDocumentsStore.setState({ activeDocId: "d2" });
  history.execute(cmd);
  assert.equal(n, 2, "⚠ another document was refused because a DIFFERENT one is read-only");
  setReadOnly("d1", null);
  useDocumentsStore.setState({ activeDocId: "d1" });
  history.undo();
  assert.equal(n, 1, "lifting the lock lets undo run again");
  history.clear();
});

test("⚠⚠ a command that NAMES its document is judged by that document, not by the focused tab", () => {
  useDocumentsStore.setState({ documents: [doc("mine"), doc("frozen")], activeDocId: "frozen" });
  setReadOnly("frozen", { reason: "finished", message: "This Huddle was finished by ann — you can look, not mark up." });
  history.clear();
  let mine = 0;
  const intoMine = { label: "carry back", targetDocId: "mine", do: () => { mine++; }, undo: () => { mine--; } };
  assert.equal(history.execute(intoMine), true, "⚠⚠ an edit to a WRITABLE copy was refused because the focused tab is frozen");
  assert.equal(mine, 1);
  history.undo();
  assert.equal(mine, 0, "⚠ its undo was refused for the same wrong reason");
  history.redo();
  assert.equal(mine, 1);
  useDocumentsStore.setState({ activeDocId: "mine" });
  let frozen = 0;
  const intoFrozen = { label: "edit", targetDocId: "frozen", do: () => { frozen++; }, undo: () => { frozen--; } };
  assert.equal(history.execute(intoFrozen), false, "⚠⚠ an edit AIMED at the frozen copy got through from another tab");
  assert.equal(frozen, 0);
  setReadOnly("frozen", null);
  history.clear();
});

test("a History with no guard is untouched — the settings history must never be gated", () => {
  const h = new History();
  let n = 0;
  h.execute({ label: "x", do: () => { n++; }, undo: () => { n--; } });
  assert.equal(n, 1);
});

test("⚠ a drawing tool armed on a read-only document falls back to Select; a looking tool stays", () => {
  useDocumentsStore.setState({ documents: [doc("d1")], activeDocId: "d1" });
  setReadOnly("d1", { reason: "view", message: "You are in this Huddle as View — you can look, not mark up." });
  useSceneStore.getState().setActiveTool("pan");
  assert.equal(useSceneStore.getState().activeTool, "pan", "a looking tool was taken away");
  useSceneStore.getState().setActiveTool("rectangle" as never);
  assert.equal(useSceneStore.getState().activeTool, "select", "⚠⚠ a drawing tool stayed armed on a read-only document");
  setReadOnly("d1", null);
  useSceneStore.getState().setActiveTool("rectangle" as never);
  assert.equal(useSceneStore.getState().activeTool, "rectangle", "the control — once open again, it arms");
  assert.ok(LOOKING_TOOLS.has("select") && !LOOKING_TOOLS.has("eraser"), "the eraser deletes — it is not a looking tool");
  assert.deepEqual(useReadOnlyStore.getState().docs, {});
});

test("roomReadOnly: a frozen Huddle outranks the document's status, which outranks the role", () => {
  const huddle = (state: string, role: string) => ({ t: "huddleState", huddleId: "h-abcdefghijklmnop", title: "T", state, round: 1, role, mode: "invite", documents: [], attendees: [{ name: "ann@x", role: "host", verified: false }] }) as never;
  const room = (readOnly: boolean, reason?: string) => ({ localDocId: "l", state: { phase: "idle" }, readOnly, ...(reason ? { reason } : {}), peers: [] }) as never;
  assert.equal(roomReadOnly(huddle("finishing", "markup"), room(true, "locked"))?.reason, "finishing");
  assert.match(roomReadOnly(huddle("finished", "markup"), room(false))?.message ?? "", /finished by ann@x/, "a freeze names the host");
  assert.equal(roomReadOnly(huddle("open", "view"), room(true, "locked"))?.reason, "locked");
  assert.equal(roomReadOnly(huddle("open", "view"), room(false))?.reason, "view");
  assert.equal(roomReadOnly(huddle("open", "markup"), room(false)), null);
  assert.doesNotMatch(roomReadOnly(huddle("open", "markup"), room(true, "locked"))?.message ?? "", /by /, "⚠ a lock must not name a person the server never named");
});
