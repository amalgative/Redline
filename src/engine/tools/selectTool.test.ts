import { test } from "node:test";
import assert from "node:assert/strict";
import { setGrip } from "../render/renderStyle.ts";
import { SelectTool } from "./selectTool.ts";
import type { ToolContext } from "./Tool.ts";
import type { Markup } from "../scene/markup.ts";

const rect = (id: string, x: number, extra: Record<string, unknown> = {}): Markup =>
  ({
    id,
    type: "rectangle",
    page: 0,
    layerId: null,
    author: "t",
    createdAt: 0,
    subject: "Rectangle",
    x,
    y: 50,
    width: 40,
    height: 40,
    strokeColor: "#000",
    strokeWidth: 1,
    strokeOpacity: 1,
    fillColor: null,
    fillOpacity: 1,
    lineStyle: "solid",
    ...extra,
  }) as unknown as Markup;

function makeHarness(markups: Markup[], initialSel: string[] = []) {
  let selection = [...initialSel];
  const ctx: ToolContext = {
    vp: { scale: 1, offsetX: 0, offsetY: 0 },
    pageHeight: 200,
    page: 0,
    docId: "d",
    activeLayerId: null,
    modifiers: { alt: false, shift: false, ctrl: false },
    commitMarkup: () => {},
    commitMarkups: () => {},
    hitTest: (p) => markups.find((m) => p.x >= (m as { x: number }).x && p.x <= (m as { x: number }).x + 40) ?? null,
    setSelection: (ids) => {
      selection = [...ids];
    },
    getSelectedMarkups: () => markups.filter((m) => selection.includes(m.id)),
    pageMarkups: () => markups,
    isLocked: () => false,
    replaceMarkup: () => {},
    pushModify: () => {},
    deleteMarkups: () => {},
    requestRedrawGhost: () => {},
  };
  return { ctx, getSel: () => selection };
}

test("SelectTool Shift+click and Ctrl+click add and toggle markups in selection", () => {
  const a = rect("a", 10);
  const b = rect("b", 100);
  const g1 = rect("g1", 200, { groupId: "grp" });
  const g2 = rect("g2", 250, { groupId: "grp" });
  const h = makeHarness([a, b, g1, g2], ["a"]);
  const tool = new SelectTool();

  // Shift+click adds `b` to existing selection `["a"]`.
  h.ctx.modifiers = { alt: false, shift: true, ctrl: false };
  tool.onPointerDown({ x: 115, y: 65 }, h.ctx);
  tool.onPointerUp({ x: 115, y: 65 }, h.ctx);
  assert.deepEqual(h.getSel(), ["a", "b"]);

  // Ctrl+click toggles `a` back off.
  h.ctx.modifiers = { alt: false, shift: false, ctrl: true };
  tool.onPointerDown({ x: 20, y: 65 }, h.ctx);
  tool.onPointerUp({ x: 20, y: 65 }, h.ctx);
  assert.deepEqual(h.getSel(), ["b"]);

  // Shift+click on a grouped member adds the whole group.
  h.ctx.modifiers = { alt: false, shift: true, ctrl: false };
  tool.onPointerDown({ x: 210, y: 65 }, h.ctx);
  tool.onPointerUp({ x: 210, y: 65 }, h.ctx);
  assert.deepEqual(h.getSel(), ["b", "g1", "g2"]);

  // Plain click replaces multi-selection with the clicked item.
  h.ctx.modifiers = { alt: false, shift: false, ctrl: false };
  tool.onPointerDown({ x: 20, y: 65 }, h.ctx);
  tool.onPointerUp({ x: 20, y: 65 }, h.ctx);
  assert.deepEqual(h.getSel(), ["a"]);
});

test("SelectTool resize hit tolerance scales up with configured gripSize", () => {
  const m = rect("r1", 20);
  // Bottom-right corner grip sits at (x=60, y=90). With standard 4px grip,
  // 10px away is outside hit tolerance (6px); with 10px grip (tol=12px), it hits.
  let modified = 0;
  const h = makeHarness([m], ["r1"]);
  h.ctx.pushModify = () => { modified += 1; };

  setGrip("#10b981", 4);
  const tSmall = new SelectTool();
  tSmall.onPointerDown({ x: 70, y: 90 }, h.ctx);
  tSmall.onPointerMove({ x: 80, y: 90 }, h.ctx);
  tSmall.onPointerUp({ x: 80, y: 90 }, h.ctx);
  assert.equal(modified, 0, "default 4px grip should not grab at 10px distance");

  setGrip("#10b981", 10);
  h.ctx.setSelection(["r1"]);
  const tLarge = new SelectTool();
  tLarge.onPointerDown({ x: 70, y: 90 }, h.ctx);
  tLarge.onPointerMove({ x: 80, y: 90 }, h.ctx);
  tLarge.onPointerUp({ x: 80, y: 90 }, h.ctx);
  assert.equal(modified, 1, "10px grip should resize cleanly when grabbed at 10px offset");

  setGrip("#10b981", 4);
});
