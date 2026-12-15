import { test } from "node:test";
import assert from "node:assert/strict";
import type { Point } from "../../engine/geometry/hitTest";
import type { Layer } from "../../engine/scene/layer";
import type { Markup } from "../../engine/scene/markup";
import type { Tool, ToolContext } from "../../engine/tools/Tool";
import {
  alignMenuItems,
  buildMarkupContextItems,
  insertHereItems,
  selectedIdsFor,
  type ViewportContextMenuDeps,
} from "./viewportContextMenu";

const baseRect = (id: string, extra: Record<string, unknown> = {}): Markup =>
  ({
    id,
    page: 0,
    layerId: null,
    type: "rectangle",
    x: 10,
    y: 20,
    width: 100,
    height: 50,
    strokeColor: "#f00",
    strokeWidth: 1,
    strokeOpacity: 1,
    fillColor: null,
    fillOpacity: 1,
    lineStyle: "solid",
    author: "",
    createdAt: 0,
    subject: "",
    ...extra,
  }) as Markup;

function makeDeps(overrides: Partial<ViewportContextMenuDeps> = {}): {
  deps: ViewportContextMenuDeps;
  dispatched: { cmd: string; args: Record<string, unknown> }[];
  panels: string[];
} {
  const dispatched: { cmd: string; args: Record<string, unknown> }[] = [];
  const panels: string[] = [];
  const noop = () => {};
  const deps: ViewportContextMenuDeps = {
    docId: "doc-1",
    scale: 1,
    scene: () => ({ layers: [], markups: [], selection: [] }),
    formatBrushActive: () => false,
    dispatch: (cmd, args) => dispatched.push({ cmd, args }),
    execute: noop,
    emitPanelOpen: (id) => panels.push(id),
    emitLegendEdit: noop,
    getTool: () => ({ id: "select", cursor: "default", onPointerDown: noop, onPointerMove: noop, onPointerUp: noop }) as unknown as Tool,
    makeToolCtx: () => ({}) as ToolContext,
    openTextEditor: noop,
    openCalloutEditor: noop,
    openDimTextEditor: noop,
    openDimNoteEditor: noop,
    copySelection: noop,
    cutSelection: noop,
    promptFlagLabel: () => null,
    ...overrides,
  };
  return { deps, dispatched, panels };
}

test("alignMenuItems includes Distribute only when 3+ markups are selected", () => {
  const calls: { cmd: string; args: Record<string, unknown> }[] = [];
  const two = alignMenuItems(2, "d1", (cmd, args) => calls.push({ cmd, args }));
  assert.equal(two.some((i) => typeof i.label === "string" && i.label.startsWith("Distribute")), false);
  assert.ok(two.some((i) => i.label === "Align Left"));
  assert.ok(two.some((i) => i.label === "Group"));

  const three = alignMenuItems(3, "d1", (cmd, args) => calls.push({ cmd, args }));
  assert.ok(three.some((i) => i.label === "Distribute Horizontally"));
  assert.ok(three.some((i) => i.label === "Distribute Vertically"));

  three.find((i) => i.label === "Group")!.onClick();
  assert.deepEqual(calls, [{ cmd: "markup.group", args: { docId: "d1" } }]);
});

test("selectedIdsFor uses multi-selection only when hit belongs to it", () => {
  const m1 = baseRect("m1");
  const m2 = baseRect("m2");
  const m3 = baseRect("m3");
  assert.deepEqual(selectedIdsFor([m1.id, m2.id], m1), ["m1", "m2"]);
  assert.deepEqual(selectedIdsFor([m1.id, m2.id], m3), ["m3"]);
  assert.deepEqual(selectedIdsFor([m1.id], m1), ["m1"]);
});

test("buildMarkupContextItems shows Unlock/Properties for locked markup and names locked layer", () => {
  const lockedMarkup = baseRect("m-lock", { locked: true });
  const { deps, dispatched, panels } = makeDeps({
    scene: () => ({ layers: [], markups: [lockedMarkup], selection: [lockedMarkup.id] }),
  });
  const items = buildMarkupContextItems(lockedMarkup, { x: 15, y: 25 }, deps);
  assert.deepEqual(
    items.map((i) => i.label),
    ["Unlock", "Properties"],
  );
  items[0].onClick();
  items[1].onClick();
  assert.deepEqual(dispatched, [{ cmd: "markup.lock", args: { docId: "doc-1", ids: ["m-lock"], unlock: true } }]);
  assert.deepEqual(panels, ["properties"]);

  const layer: Layer = { id: "layer-1", name: "Structural", visible: true, locked: true, printable: true };
  const layerLockedMarkup = baseRect("m-layer", { layerId: "layer-1" });
  const { deps: layerDeps } = makeDeps({
    scene: () => ({ layers: [layer], markups: [layerLockedMarkup], selection: [layerLockedMarkup.id] }),
  });
  const layerItems = buildMarkupContextItems(layerLockedMarkup, { x: 15, y: 25 }, layerDeps);
  assert.equal(layerItems.length, 2);
  assert.equal(layerItems[0].label, "Locked by layer “Structural”");
  assert.equal(layerItems[0].disabled, true);
  assert.equal(layerItems[1].label, "Properties");
});

test("buildMarkupContextItems for unlocked markup covers format painter and selection-aware Lock", () => {
  const m1 = baseRect("m1");
  const m2 = baseRect("m2");
  const { deps, dispatched } = makeDeps({
    scene: () => ({ layers: [], markups: [m1, m2], selection: ["m1", "m2"] }),
    formatBrushActive: () => false,
  });
  const withoutPaste = buildMarkupContextItems(m1, { x: 20, y: 30 }, deps);
  const labels = withoutPaste.map((i) => i.label);
  for (const expected of ["Flip Horizontal", "Copy", "Copy Format", "Bring to Front", "Lock", "Properties"]) {
    assert.ok(labels.includes(expected), `expected menu item ${expected}`);
  }
  assert.equal(labels.includes("Paste Format"), false);

  withoutPaste.find((i) => i.label === "Lock")!.onClick();
  assert.deepEqual(dispatched, [{ cmd: "markup.lock", args: { docId: "doc-1", ids: ["m1", "m2"] } }]);

  const { deps: brushDeps } = makeDeps({
    scene: () => ({ layers: [], markups: [m1], selection: ["m1"] }),
    formatBrushActive: () => true,
  });
  const withPaste = buildMarkupContextItems(m1, { x: 20, y: 30 }, brushDeps);
  assert.ok(withPaste.some((i) => i.label === "Paste Format"));
});

test("insertHereItems drops silent-fallback tools and drives pointerDown+pointerUp on matches", () => {
  const events: string[] = [];
  const pt: Point = { x: 50, y: 60 };
  const fakeCtx = { tag: "ctx" } as unknown as ToolContext;
  const getTool = (id: string): Tool =>
    ({
      id: id === "stamp" ? "select" : id, // simulate missing stamp falling back to select
      cursor: "crosshair",
      onPointerDown: (p: Point) => events.push(`${id}:down:${p.x},${p.y}`),
      onPointerMove: () => {},
      onPointerUp: (p: Point) => events.push(`${id}:up:${p.x},${p.y}`),
    }) as unknown as Tool;

  const items = insertHereItems(pt, true, getTool, () => fakeCtx);
  assert.deepEqual(
    items.map((i) => i.label),
    ["Add note here", "Add count here", "Add flag here", "Insert image here…"],
  );
  assert.equal(items[0].separatorBefore, true);
  assert.equal(items[1].separatorBefore, false);

  items[0].onClick();
  assert.deepEqual(events, ["note:down:50,60", "note:up:50,60"]);
});
