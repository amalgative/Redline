/**
 * User-added shortcuts — the two things `settings.shortcuts` cannot express.
 *
 * ⚠⚠ The rebinding editor is keyed `id → chord`, so it holds exactly ONE chord
 * per tool, and `toolChords()` emits no row at all for a tool that ships without
 * a key. Measured 2026-09-08: **18 of the 38 enabled tools have no key**, so
 * half the toolbox could not be given one and no tool could have two.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assignableTools,
  chordIndex,
  conflictsWithExtras,
  effectiveChords,
  toolChords,
  type Binding,
} from "./keymap.ts";

const BINDINGS: Binding[] = [
  { id: "select", label: "Select", group: "Navigation", chord: "V" },
  { id: "pen", label: "Pen", group: "Draw", chord: "P" },
];

test("a second chord reaches a tool that already has one", () => {
  const idx = chordIndex(BINDINGS, {}, [{ toolId: "pen", chord: "Mod+P" }]);
  assert.equal(idx.get("P"), "pen", "the built-in key still fires");
  assert.equal(idx.get("Mod+P"), "pen", "and so does the added one");
});

test("⚠ the shape this replaces cannot hold both", () => {
  // The rebinding map is id→chord: one entry per tool, so the second is lost.
  const eff = effectiveChords(BINDINGS, { pen: "Mod+P" });
  assert.equal(eff.get("pen"), "Mod+P");
  assert.equal(eff.size, 2, "no room for a tool's second chord — hence chordIndex");
});

test("a tool that ships with NO key can be given one", () => {
  // `highlight` is not in BINDINGS at all, exactly as toolChords() omits it.
  const idx = chordIndex(BINDINGS, {}, [{ toolId: "highlight", chord: "H" }]);
  assert.equal(idx.get("H"), "highlight");
});

test("an override still beats the default, and extras stack on top", () => {
  const idx = chordIndex(BINDINGS, { select: "S" }, [{ toolId: "select", chord: "Mod+1" }]);
  assert.equal(idx.get("S"), "select");
  assert.equal(idx.get("Mod+1"), "select");
  assert.equal(idx.get("V"), undefined, "the overridden default is gone");
});

test("⚠ an extra never displaces a chord that is already bound", () => {
  const idx = chordIndex(BINDINGS, {}, [{ toolId: "pen", chord: "V" }]);
  assert.equal(idx.get("V"), "select", "Select keeps V; the editor refuses to create this");
});

test("…and that collision is REPORTED rather than hidden", () => {
  const clashes = conflictsWithExtras(BINDINGS, {}, [{ toolId: "pen", chord: "V" }]);
  assert.deepEqual(clashes, [{ chord: "V", ids: ["pen", "select"] }]);
});

test("a non-parsing extra is skipped per-entry, leaving the rest working", () => {
  const idx = chordIndex(BINDINGS, {}, [
    { toolId: "pen", chord: "!!nonsense!!" },
    { toolId: "highlight", chord: "H" },
  ]);
  assert.equal(idx.get("H"), "highlight", "one bad line must not discard the others");
  assert.equal(idx.get("P"), "pen", "and the default is untouched");
});

test("chords are normalised on the way in, so casing cannot smuggle a duplicate", () => {
  const idx = chordIndex(BINDINGS, {}, [{ toolId: "highlight", chord: "mod+shift+h" }]);
  assert.equal(idx.get("Mod+Shift+H"), "highlight");
});

test("⚠⚠ assignableTools() covers the tools toolChords() cannot", () => {
  const keyed = new Set(toolChords().map((b) => b.id));
  const all = assignableTools();
  const keyless = all.filter((t) => !keyed.has(t.id));
  assert.ok(all.length > keyed.size, "the picker must offer more than the keyed tools");
  assert.ok(keyless.length > 0, "there are keyless tools, and they are the point of the feature");
  // Every binding the rebinding editor knows must also be assignable, or a tool
  // could be rebindable but not extendable — two lists disagreeing about tools.
  for (const id of keyed) {
    assert.ok(all.some((t) => t.id === id), `${id} is bindable but missing from the picker`);
  }
});
