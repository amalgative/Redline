import { test } from "node:test";
import assert from "node:assert/strict";
import { PastePagesCommand } from "./pageCommands.ts";
import { usePageModelStore, identityModel, SELF_SOURCE } from "../../state/pageModelStore.ts";
import { useSceneStore } from "../../state/sceneStore.ts";
import { useDocumentsStore } from "../../state/documentsStore.ts";
import { useCalibrationStore } from "../../state/calibrationStore.ts";
import { buildClip } from "../pages/pageClipboard.ts";
import type { Markup } from "../scene/markup.ts";
import type { ScaleCalibration } from "../measure/calibration.ts";

/**
 * Paste Pages (§1881), at the command level.
 *
 * ⚠⚠ The reason this needs its own tests rather than riding on
 * `pageClipboard.test.ts`: {@link PastePagesCommand} is the one page command
 * whose markups **cannot** come from the base class. `applyModel` moves a
 * sheet's ink by matching page IDS old-to-new, which is exactly right for
 * reorder/insert/delete and useless for a page that did not exist before. If
 * that override were dropped, every one of these pages would paste as a blank
 * copy of a marked-up sheet — and the page model itself would be perfect.
 */

const DOC = "doc-paste-test";

function setup(pageCount: number, markups: Markup[], pages: Record<number, ScaleCalibration> = {}) {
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
  useCalibrationStore.getState().setDoc(DOC, { default: null, pages, regions: [] });
}

const markup = (id: string, page: number, over: Partial<Markup> = {}): Markup =>
  ({
    id, page, layerId: null, type: "rectangle",
    x: 10, y: 20, width: 30, height: 40,
    strokeColor: "#ff3b30", strokeWidth: 2, strokeOpacity: 1,
    fillColor: null, fillOpacity: 0.2, lineStyle: "solid",
    author: "dev", createdAt: 0, subject: "Review note",
    ...over,
  }) as Markup;

const SCALE = { pxPerUnit: 4, unit: "ft", precision: 2 } as unknown as ScaleCalibration;

const modelOf = () => usePageModelStore.getState().modelOf(DOC);
const markupsOf = () => useSceneStore.getState().scenes[DOC].markups;
const calOf = () => useCalibrationStore.getState().ofDoc(DOC);
const clipCurrent = (pages: number[]) =>
  buildClip(DOC, pages, modelOf(), markupsOf(), calOf().pages, "copy");

test("a pasted page lands where it was asked for and the model grows", () => {
  setup(3, []);
  const clip = clipCurrent([2]);
  new PastePagesCommand(DOC, clip, 1).do();

  assert.equal(modelOf().length, 4);
  assert.deepEqual(modelOf().map((e) => e.sourceIndex), [0, 2, 1, 2], "the copy of page 2 sits at index 1");
  assert.equal(useDocumentsStore.getState().documents[0].pageCount, 4, "the document's page count followed");
});

test("⚠⚠ THE PASTED SHEET BRINGS ITS MARKUPS — the base class cannot", () => {
  setup(3, [markup("a", 2), markup("b", 2), markup("z", 0)]);
  const clip = clipCurrent([2]);
  new PastePagesCommand(DOC, clip, 0).do();

  const onNewPage = markupsOf().filter((m) => m.page === 0);
  assert.equal(onNewPage.length, 2, "both markups arrived on the pasted sheet");
  assert.equal(
    onNewPage.some((m) => m.id === "a" || m.id === "b"),
    false,
    "and they are copies, not the originals moved",
  );
  // The originals followed their own sheet, which shifted to index 3.
  assert.deepEqual(
    markupsOf().filter((m) => m.id === "a" || m.id === "b").map((m) => m.page),
    [3, 3],
    "the source page's own markups moved with it",
  );
  assert.equal(markupsOf().length, 5, "3 originals + 2 copies");
});

test("⚠ the pasted page keeps the scale it was copied with", () => {
  // A sheet from a set at 1:50 pasted into a document defaulting to 1:100 must
  // still measure 1:50 — the override is the reason it rides along at all.
  setup(2, [], { 1: SCALE });
  const clip = clipCurrent([1]);
  new PastePagesCommand(DOC, clip, 0).do();

  assert.equal(calOf().pages[0], SCALE, "the pasted sheet at index 0 carries the override");
  assert.equal(calOf().pages[2], SCALE, "and the original, now at index 2, still has it");
});

test("⚠ a page with no scale override does not invent one", () => {
  setup(2, [], { 1: SCALE });
  const clip = clipCurrent([0]); // page 0 has no override
  new PastePagesCommand(DOC, clip, 0).do();
  assert.equal(calOf().pages[0], undefined, "the pasted sheet has none");
});

test("multiple pages paste in order, as one command", () => {
  setup(4, []);
  const clip = clipCurrent([1, 3]);
  new PastePagesCommand(DOC, clip, 0).do();
  assert.deepEqual(modelOf().map((e) => e.sourceIndex), [1, 3, 0, 1, 2, 3]);
});

test("⚠ undo restores the pages, the markups AND the calibration", () => {
  setup(3, [markup("a", 2)], { 2: SCALE });
  const before = { model: modelOf().length, markups: markupsOf().length };
  const cmd = new PastePagesCommand(DOC, clipCurrent([2]), 0);
  cmd.do();
  assert.equal(modelOf().length, before.model + 1);
  assert.equal(markupsOf().length, before.markups + 1);

  cmd.undo();

  assert.equal(modelOf().length, before.model, "the page went away");
  assert.equal(markupsOf().length, before.markups, "and so did its markup copy");
  assert.deepEqual(markupsOf().map((m) => `${m.id}@${m.page}`), ["a@2"], "the original is back where it was");
  assert.equal(calOf().pages[0], undefined, "no calibration was left behind on the freed index");
  assert.equal(calOf().pages[2], SCALE, "and the original page's scale is intact");
});

test("⚠ pasting past the end appends rather than throwing or dropping the pages", () => {
  setup(2, []);
  new PastePagesCommand(DOC, clipCurrent([0]), 999).do();
  assert.equal(modelOf().length, 3);
  assert.equal(modelOf()[2].sourceIndex, 0, "it landed at the end");
});

test("⚠ a pasted page is a NEW sheet — it shares no id with the one it copied", () => {
  // Two entries with one id would be one sheet as far as `applyModel` is
  // concerned: markups would be remapped onto both, and deleting either would
  // take the other's ink.
  setup(2, []);
  new PastePagesCommand(DOC, clipCurrent([0]), 0).do();
  const ids = modelOf().map((e) => e.id);
  assert.equal(new Set(ids).size, ids.length, "every page id is distinct");
});

test("⚠ pasting a page that came from an aux source keeps pointing at that source", () => {
  setup(2, []);
  usePageModelStore.getState().setModel(DOC, [
    { id: "p-0", source: SELF_SOURCE, sourceIndex: 0, rotate: 0 },
    { id: "p-1", source: "aux-7", sourceIndex: 5, rotate: 0 },
  ]);
  new PastePagesCommand(DOC, clipCurrent([1]), 0).do();
  assert.equal(modelOf()[0].source, "aux-7");
  assert.equal(modelOf()[0].sourceIndex, 5);
});

/* ── §43.1: a page's ORIGIN moves, copies and undoes with the page ────────── */

test("⚠⚠ a pasted page brings its ORIGIN, beside the scale it is measured at", async () => {
  const REAL: ScaleCalibration = { scaleX: 0.5, scaleY: 0.5, isAnisotropic: false, unit: "foot" };
  setup(3, [], { 2: REAL });
  useCalibrationStore.getState().setPageOrigin(DOC, 2, { point: { x: 7, y: 8 }, angleDeg: 15 });
  const clip = buildClip(DOC, [2], modelOf(), markupsOf(), calOf().pages, "copy", calOf().origins ?? {});
  new PastePagesCommand(DOC, clip, 0).do();
  assert.deepEqual(calOf().origins?.[0], { point: { x: 7, y: 8 }, angleDeg: 15 }, "the pasted sheet at index 0 has it");
  assert.deepEqual(calOf().pages[0], REAL, "and the scale that origin is measured at");
  assert.deepEqual(calOf().origins?.[3], { point: { x: 7, y: 8 }, angleDeg: 15 }, "the original, shifted from 2 to 3, kept it");
});

test("⚠⚠ deleting a page moves later origins down, and UNDO puts every origin back", async () => {
  const { DeletePagesCommand } = await import("./pageCommands.ts");
  setup(3, [], {});
  const o = (n: number) => ({ point: { x: n, y: n }, angleDeg: 0 });
  useCalibrationStore.getState().setPageOrigin(DOC, 0, o(0));
  useCalibrationStore.getState().setPageOrigin(DOC, 2, o(2));

  const del = new DeletePagesCommand(DOC, [0]);
  del.do();
  assert.deepEqual(calOf().origins, { 1: o(2) }, "page 0's origin went with it; page 2's is now at 1");

  del.undo();
  assert.deepEqual(
    calOf().origins,
    { 0: o(0), 2: o(2) },
    "the undo snapshot KEPT origins — the copy that listed fields by name would have lost both",
  );
});
