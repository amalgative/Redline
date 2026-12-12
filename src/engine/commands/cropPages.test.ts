import { test } from "node:test";
import assert from "node:assert/strict";
import { CropPagesCommand } from "./pageCommands.ts";
import { usePageModelStore, identityModel } from "../../state/pageModelStore.ts";
import { useSceneStore } from "../../state/sceneStore.ts";
import { useDocumentsStore } from "../../state/documentsStore.ts";
import type { Markup } from "../scene/markup.ts";

/**
 * Crop Pages (§261), specifically the part that fails silently.
 *
 * Canonical space is anchored to the bottom-left of the DISPLAYED, cropped page,
 * so cropping moves the origin. If markups aren't shifted with it they all slide
 * by the crop offset and land off the content they annotate — the page looks
 * cropped and the review looks scrambled, with nothing to point at.
 */

const DOC = "doc-crop-test";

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

const markup = (id: string, page: number, x = 100, y = 200): Markup => ({
  id, page, layerId: null, type: "rectangle",
  x, y, width: 30, height: 40,
  strokeColor: "#ff3b30", strokeWidth: 2, strokeOpacity: 1,
  fillColor: null, fillOpacity: 0.2, lineStyle: "solid",
  author: "dev", createdAt: 0, subject: "Review note",
} as Markup);

const modelOf = () => usePageModelStore.getState().modelOf(DOC);
const markupsOf = () => useSceneStore.getState().scenes[DOC].markups;
const byId = (id: string) => markupsOf().find((m) => m.id === id) as Markup & { x: number; y: number };

const CROP = { x0: 60, y0: 150, x1: 400, y1: 600 };

test("a crop lands on the page entry", () => {
  setup(2, []);
  new CropPagesCommand(DOC, [0], CROP).do();
  assert.deepEqual(modelOf()[0].crop, CROP);
  assert.equal(modelOf()[1].crop, undefined, "other pages untouched");
});

test("markups on the cropped page shift by the crop origin", () => {
  setup(2, [markup("m0", 0), markup("m1", 1)]);
  new CropPagesCommand(DOC, [0], CROP).do();
  // 100,200 was 40 right and 50 above the crop's corner — it must stay there.
  assert.deepEqual({ x: byId("m0").x, y: byId("m0").y }, { x: 40, y: 50 });
  // A markup on an uncropped page must not move at all.
  assert.deepEqual({ x: byId("m1").x, y: byId("m1").y }, { x: 100, y: 200 });
});

test("undo restores both the crop and the markup positions", () => {
  setup(1, [markup("m0", 0)]);
  const cmd = new CropPagesCommand(DOC, [0], CROP);
  cmd.do();
  assert.deepEqual({ x: byId("m0").x, y: byId("m0").y }, { x: 40, y: 50 });
  cmd.undo();
  assert.equal(modelOf()[0].crop, undefined, "the crop is gone");
  assert.deepEqual({ x: byId("m0").x, y: byId("m0").y }, { x: 100, y: 200 }, "and so is the shift");
});

test("re-cropping shifts by the DIFFERENCE, not the new origin", () => {
  // The case a naive implementation gets wrong: cropping twice must not apply
  // the second origin on top of the first.
  setup(1, [markup("m0", 0)]);
  new CropPagesCommand(DOC, [0], CROP).do();
  assert.deepEqual({ x: byId("m0").x, y: byId("m0").y }, { x: 40, y: 50 });

  new CropPagesCommand(DOC, [0], { x0: 80, y0: 170, x1: 400, y1: 600 }).do();
  // Origin moved a further (20, 20), so the markup moves by exactly that.
  assert.deepEqual({ x: byId("m0").x, y: byId("m0").y }, { x: 20, y: 30 });
});

test("clearing a crop puts the markups back where they were", () => {
  setup(1, [markup("m0", 0)]);
  new CropPagesCommand(DOC, [0], CROP).do();
  new CropPagesCommand(DOC, [0], null).do();
  assert.equal(modelOf()[0].crop, undefined);
  assert.deepEqual(
    { x: byId("m0").x, y: byId("m0").y },
    { x: 100, y: 200 },
    "a crop and its removal cancel out exactly",
  );
});

test("cropping several pages at once shifts each of them", () => {
  setup(3, [markup("a", 0), markup("b", 1), markup("c", 2)]);
  new CropPagesCommand(DOC, [0, 2], CROP).do();
  assert.deepEqual({ x: byId("a").x, y: byId("a").y }, { x: 40, y: 50 });
  assert.deepEqual({ x: byId("b").x, y: byId("b").y }, { x: 100, y: 200 }, "page 1 not cropped");
  assert.deepEqual({ x: byId("c").x, y: byId("c").y }, { x: 40, y: 50 });
});

test("a crop at the origin moves nothing", () => {
  // Cropping only the top/right edges leaves the origin alone, so no markup
  // should move — a shift here would mean the delta is being ignored.
  setup(1, [markup("m0", 0)]);
  new CropPagesCommand(DOC, [0], { x0: 0, y0: 0, x1: 300, y1: 400 }).do();
  assert.deepEqual({ x: byId("m0").x, y: byId("m0").y }, { x: 100, y: 200 });
});
