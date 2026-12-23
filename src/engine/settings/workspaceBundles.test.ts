import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SETTINGS } from "./schema.ts";
import {
  parseShortcutsBundle,
  parseToolbarBundle,
  serializeShortcutsBundle,
  serializeToolbarBundle,
} from "./workspaceBundles.ts";

test("shortcuts bundle round-trips valid bindings, normalizes chords, and drops invalid ids", () => {
  const json = serializeShortcutsBundle({ line: "Ctrl+Shift+L" }, [{ toolId: "rectangle", chord: "Alt+R" }]);
  const parsed = parseShortcutsBundle(json);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.equal(parsed.shortcuts.line, "Mod+Shift+L");
  assert.deepEqual(parsed.extraShortcuts, [{ toolId: "rectangle", chord: "Alt+R" }]);
  assert.equal(parsed.droppedCount, 0);

  const dirty = parseShortcutsBundle(
    JSON.stringify({
      schema: "amalgative.keys.v1",
      shortcuts: { line: "G", nonexistentTool: "Q" },
      extraShortcuts: [{ toolId: "nope", chord: "X" }],
    }),
  );
  assert.equal(dirty.ok, true);
  if (!dirty.ok) return;
  assert.equal(dirty.droppedCount, 2);
  assert.equal(dirty.shortcuts.line, "G");

  assert.equal(parseShortcutsBundle("not json").ok, false);
  assert.equal(parseShortcutsBundle(JSON.stringify({ schema: "unknown.v9" })).ok, false);
});

test("toolbar bundle round-trips custom toolbars and layout preferences", () => {
  const layout = {
    ...DEFAULT_SETTINGS.layout,
    toolbarColumns: "auto" as const,
    activityBarColumns: "auto" as const,
    toolbarButtonSize: "xlarge" as const,
    customToolbars: [{ id: "ct-1", label: "Site Walk", visible: true, items: ["tool:flag", "cmd:cmd:undo"] }],
  };
  const json = serializeToolbarBundle(layout);
  const parsed = parseToolbarBundle(json);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.equal(parsed.patch.toolbarColumns, "auto");
  assert.equal(parsed.patch.activityBarColumns, "auto");
  assert.equal(parsed.patch.toolbarButtonSize, "xlarge");
  assert.deepEqual(parsed.patch.customToolbars, layout.customToolbars);
  assert.equal(parseToolbarBundle("{bad").ok, false);
});
