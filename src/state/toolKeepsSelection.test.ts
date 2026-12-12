import { test } from "node:test";
import assert from "node:assert/strict";
import { ACTS_ON_SELECTION, useSceneStore, type ToolId } from "./sceneStore.ts";
import { getTool } from "../engine/tools/tools.ts";
import type { Markup } from "../engine/scene/markup.ts";

/**
 * ARMING A TOOL THAT WORKS ON THE SELECTION MUST NOT CLEAR THE SELECTION.
 *
 * ⛔⛔ `cutoutTools.ts` prefers the SELECTED Area as a cutout's target — and
 * `cutoutTools.test.ts` proves it, with a tool context built by hand. On screen that
 * branch was unreachable: every route that arms a tool goes through `setActiveTool`,
 * which cleared the selection. *A capability with a passing test and no way for a person
 * to reach it* — the shape `StartScreen.tsx` records three other times.
 *
 * What this cannot see: that the Viewport hands the tool the store's selection, and that
 * a real menu click leaves it intact. `tools/canvas-drive/probe-cutouts.mjs` does both,
 * with one Area nested inside another.
 */

const DOC = "keeps-selection";
const AREA = {
  id: "area-1", type: "area", page: 0, layerId: null, author: "t", createdAt: 0, subject: "Area",
  points: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }],
  strokeColor: "#ff0000", strokeWidth: 2, strokeOpacity: 1, fillColor: null, fillOpacity: 1, lineStyle: "solid",
} as unknown as Markup;

function fresh() {
  const s = useSceneStore.getState();
  s.destroyScene(DOC);
  s.createScene(DOC);
  s.setActiveTool("select");
  s.addMarkup(DOC, AREA);
  s.setSelection(DOC, [AREA.id]);
  assert.deepEqual(useSceneStore.getState().scenes[DOC].selection, [AREA.id], "the control: one markup is selected");
}
const selection = () => useSceneStore.getState().scenes[DOC].selection;

test("⛔⛔ arming a cutout tool KEEPS the selected Area — it is what the tool is about to cut", () => {
  for (const tool of ["polygoncutout", "ellipsecutout"] as ToolId[]) {
    fresh();
    useSceneStore.getState().setActiveTool(tool);
    assert.equal(useSceneStore.getState().activeTool, tool);
    assert.deepEqual(selection(), [AREA.id], `${tool} cleared the selection it works on`);
  }
});

test("⚠ a DRAWING tool still clears it — the quick-settings bar shows the new tool's defaults", () => {
  // The rule the cutout tools are an exception TO. If this stopped holding, the test above
  // would pass because nothing clears anything.
  for (const tool of ["rectangle", "area", "dynamicfill", "text"] as ToolId[]) {
    fresh();
    useSceneStore.getState().setActiveTool(tool);
    assert.deepEqual(selection(), [], `${tool} kept the selection`);
  }
});

test("Select keeps it, as it always did", () => {
  fresh();
  useSceneStore.getState().setActiveTool("select");
  assert.deepEqual(selection(), [AREA.id]);
});

test("⚠ every tool in ACTS_ON_SELECTION is a REAL tool — not a name `getTool` answers with Select", () => {
  // `getTool` falls back to Select silently (trap 12), so a misspelt id in the set would
  // keep the selection for a tool that does not exist and this file would never know.
  assert.ok(ACTS_ON_SELECTION.size >= 2);
  for (const id of ACTS_ON_SELECTION) {
    assert.equal(getTool(id).id, id, `${id} is not registered`);
    assert.notEqual(id, "select");
  }
  // And the set stays small on purpose: a drawing tool here would show the wrong properties.
  for (const id of ["rectangle", "area", "text", "callout", "dynamicfill"]) {
    assert.ok(!ACTS_ON_SELECTION.has(id as ToolId), `${id} draws its own markup and must not keep the selection`);
  }
});
