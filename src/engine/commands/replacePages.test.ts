import { test } from "node:test";
import assert from "node:assert/strict";
import { ReplacePagesCommand } from "./pageCommands.ts";
import { usePageModelStore, identityModel, SELF_SOURCE } from "../../state/pageModelStore.ts";
import { useSceneStore } from "../../state/sceneStore.ts";
import { useDocumentsStore } from "../../state/documentsStore.ts";
import type { Markup } from "../scene/markup.ts";

/**
 * Replace Pages, per Feature_list.md §257: *"Replaces the content of the page
 * while keeping the markup information."*
 *
 * That sentence is the whole feature — slip-sheeting. A new revision of a
 * drawing arrives underneath the review already on it, so the markups must NOT
 * move, vanish, or follow the old content out of the document. The mechanism is
 * that each page entry keeps its stable `id`; these tests pin that down, since
 * "replace the entry" would look equivalent and silently drop every markup.
 */

const DOC = "doc-replace-test";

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
}

const markup = (id: string, page: number): Markup => ({
  id, page, layerId: null, type: "rectangle",
  x: 10, y: 20, width: 30, height: 40,
  strokeColor: "#ff3b30", strokeWidth: 2, strokeOpacity: 1,
  fillColor: null, fillOpacity: 0.2, lineStyle: "solid",
  author: "dev", createdAt: 0, subject: "Review note",
} as Markup);

const modelOf = () => usePageModelStore.getState().modelOf(DOC);
const markupsOf = () => useSceneStore.getState().scenes[DOC].markups;

test("§257 the markups stay on the page whose content was replaced", () => {
  setup(3, [markup("m-p0", 0), markup("m-p1", 1), markup("m-p2", 2)]);
  const idsBefore = modelOf().map((e) => e.id);

  new ReplacePagesCommand(DOC, [{ index: 1, source: "aux-1", sourceIndex: 7 }]).do();

  const after = markupsOf();
  assert.equal(after.length, 3, "no markup was lost");
  assert.deepEqual(
    after.map((m) => `${m.id}@${m.page}`).sort(),
    ["m-p0@0", "m-p1@1", "m-p2@2"],
    "every markup is still on its own page — including the replaced one",
  );
  // The mechanism: the entry kept its identity.
  assert.deepEqual(modelOf().map((e) => e.id), idsBefore, "page ids are unchanged");
});

test("the page's content really did change", () => {
  setup(3, []);
  new ReplacePagesCommand(DOC, [{ index: 1, source: "aux-1", sourceIndex: 7 }]).do();
  const e = modelOf()[1];
  assert.equal(e.source, "aux-1", "points at the replacement file");
  assert.equal(e.sourceIndex, 7, "and at the right page of it");
  // Untouched neighbours.
  assert.equal(modelOf()[0].source, SELF_SOURCE);
  assert.equal(modelOf()[2].source, SELF_SOURCE);
});

test("the page label survives but the rotation does not", () => {
  setup(2, []);
  usePageModelStore.getState().setModel(DOC, [
    { ...identityModel(2)[0], label: "A-101", rotate: 90 },
    identityModel(2)[1],
  ]);

  new ReplacePagesCommand(DOC, [{ index: 0, source: "aux-1", sourceIndex: 0 }]).do();

  const e = modelOf()[0];
  // The label names the sheet SLOT, so a revision keeps it…
  assert.equal(e.label, "A-101", "label rides with the slot");
  // …but a rotation was a correction for the OLD content, and carrying it would
  // turn a correctly-oriented replacement the wrong way.
  assert.equal(e.rotate, 0, "rotation resets");
});

test("undo restores both the content and the markups", () => {
  setup(2, [markup("m-a", 0), markup("m-b", 1)]);
  const cmd = new ReplacePagesCommand(DOC, [{ index: 0, source: "aux-1", sourceIndex: 3 }]);
  cmd.do();
  assert.equal(modelOf()[0].source, "aux-1");

  cmd.undo();
  assert.equal(modelOf()[0].source, SELF_SOURCE, "content is back");
  assert.equal(modelOf()[0].sourceIndex, 0);
  assert.deepEqual(markupsOf().map((m) => `${m.id}@${m.page}`).sort(), ["m-a@0", "m-b@1"]);
});

test("replacing several pages at once pairs them in order", () => {
  setup(4, []);
  new ReplacePagesCommand(DOC, [
    { index: 1, source: "aux-1", sourceIndex: 0 },
    { index: 2, source: "aux-1", sourceIndex: 1 },
  ]).do();
  assert.deepEqual(
    modelOf().map((e) => `${e.source}:${e.sourceIndex}`),
    [`${SELF_SOURCE}:0`, "aux-1:0", "aux-1:1", `${SELF_SOURCE}:3`],
  );
});

test("replacing a blank page gives it real content", () => {
  setup(2, []);
  usePageModelStore.getState().setModel(DOC, [
    { id: "p0", source: SELF_SOURCE, sourceIndex: 0, rotate: 0, blank: { width: 612, height: 792 } },
    identityModel(2)[1],
  ]);
  new ReplacePagesCommand(DOC, [{ index: 0, source: "aux-1", sourceIndex: 2 }]).do();
  const e = modelOf()[0];
  assert.equal(e.blank, undefined, "no longer a synthesized blank");
  assert.equal(e.source, "aux-1");
});
