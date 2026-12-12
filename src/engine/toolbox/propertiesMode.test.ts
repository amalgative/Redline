/**
 * §1826 **Properties Mode** — what a captured tool remembers.
 *
 * ⚠⚠ **This was an UNSTATED CHOICE, not a missing feature — the §1235 class.**
 * The engine was permanently in the properties-only branch and its own docstring
 * said so, but nothing in the UI did. A user who saved a dimensioned callout as
 * a tool got its colour back and silently lost its size, and there was no
 * control anywhere that would have told them or changed it.
 *
 * ⚠ The default is unchanged (`true`), so no tool already in anyone's settings
 * means anything different than it did.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { captureTool } from "./toolbox";
import { useSettingsStore } from "../../state/settingsStore";
import type { Markup } from "../scene/markup";

/** A rectangle with a size worth keeping, at a position worth normalising away. */
const RECT = {
  id: "m1",
  type: "rectangle",
  page: 0,
  x: 120,
  y: 240,
  width: 80,
  height: 40,
  strokeColor: "#e53935",
  strokeWidth: 2,
  subject: "Door",
} as unknown as Markup;

const setMode = (on: boolean) =>
  useSettingsStore.getState().update((s) => ({ ...s, behavior: { ...s.behavior, toolboxPropertiesMode: on } }));

test("⚠ the DEFAULT is properties-only — no existing tool changes meaning", () => {
  assert.equal(useSettingsStore.getState().settings.behavior.toolboxPropertiesMode, true);
});

test("Properties Mode ON: the tool keeps the appearance and NOT the geometry", () => {
  setMode(true);
  const tool = captureTool(RECT);
  assert.ok(tool);
  assert.equal(tool.style?.strokeColor, "#e53935");
  assert.equal(tool.markups, undefined, "no geometry is stored — this is the properties-only branch");
});

test("⚠⚠ Properties Mode OFF: the tool keeps the DIMENSIONS, which is the whole point", () => {
  setMode(false);
  const tool = captureTool(RECT);
  assert.ok(tool);
  assert.equal(tool.markups?.length, 1, "the markup itself is stored");
  const m = tool.markups?.[0] as unknown as { width: number; height: number };
  assert.equal(m.width, 80, "…at its captured width");
  assert.equal(m.height, 40, "…and height");
  // The appearance is still carried, because §1826 says Drawing Mode saves
  // "appearance properties AND other details", not the details instead.
  assert.equal(tool.style?.strokeColor, "#e53935");
  setMode(true);
});

test("⚠ a captured markup is normalised to the ORIGIN, like a composite stamp", () => {
  /**
   * Placing a tool drops its markups at the click, so a tool that remembered
   * `x: 120, y: 240` would place its copy 120 pt right and 240 pt down of
   * wherever the user clicked — and only on a page big enough to show it. This
   * reuses `captureGroupStamp`'s normalisation rather than repeating it.
   */
  setMode(false);
  const tool = captureTool(RECT);
  const m = tool?.markups?.[0] as unknown as { x: number; y: number };
  assert.equal(m.x, 0);
  assert.equal(m.y, 0);
  setMode(true);
});

test("⚠⚠ the mode is read at CAPTURE time, not at apply time", () => {
  /**
   * The guard against the tempting alternative — storing geometry always and
   * deciding at placement. That would make an existing tool's behaviour change
   * under a user who flipped the switch long after saving it, which is exactly
   * the silent reinterpretation this whole item exists to remove. A tool is
   * whatever it was captured as.
   */
  setMode(false);
  const drawing = captureTool(RECT);
  setMode(true);
  const properties = captureTool(RECT);
  assert.equal(drawing?.markups?.length, 1, "captured in Drawing Mode: still carries geometry");
  assert.equal(properties?.markups, undefined, "captured in Properties Mode: still does not");
});

test("a measurement tool keeps its takeoff tagging in BOTH modes", () => {
  // Subject/label/depth are not part of the properties-vs-drawing question —
  // they were always saved, and turning the mode off must not drop them.
  const LEN = {
    id: "m2", type: "polylength", page: 0, closed: false,
    points: [{ x: 0, y: 0 }, { x: 100, y: 0 }],
    subject: "2in Waste", label: "W1", depth: 3, strokeColor: "#1e88e5",
  } as unknown as Markup;
  setMode(true);
  assert.equal(captureTool(LEN)?.subject, "2in Waste");
  setMode(false);
  const off = captureTool(LEN);
  assert.equal(off?.subject, "2in Waste");
  assert.equal(off?.label, "W1");
  assert.equal(off?.depth, 3);
  setMode(true);
});
