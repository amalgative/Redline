/**
 * The macOS menu bar is BUILT FROM the in-window tree, so what this file guards
 * is the translation — not a second menu.
 *
 * ⚠⚠ The failure this whole design avoids is two menus that disagree. The one
 * remaining way to reintroduce it is a bad TRANSLATION: an accelerator that says
 * ⌘S and fires something else, a row that looks live and does nothing, two rows
 * sharing an id so one runs the other's action. Those are what is asserted here.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { escapeMnemonic, serialiseMenus, toAccelerator } from "./nativeMenu.ts";

test("accelerators translate to Tauri's portable spelling", () => {
  assert.equal(toAccelerator("⌘+N"), "CmdOrCtrl+N");
  assert.equal(toAccelerator("Ctrl+O"), "CmdOrCtrl+O");
  assert.equal(toAccelerator("⌘+Shift+S"), "CmdOrCtrl+Shift+S");
  assert.equal(toAccelerator("Shift+F"), "Shift+F");
  assert.equal(toAccelerator("K"), "K");
});

test("⚠⚠ anything not fully understood yields NO accelerator, never a guess", () => {
  // A wrong accelerator is worse than none: the menu would advertise a key that
  // does something else — the Stamp defect, in the system menu bar.
  assert.equal(toAccelerator(undefined), undefined);
  assert.equal(toAccelerator(""), undefined);
  assert.equal(toAccelerator("Hyper+K"), undefined, "unknown modifier");
  assert.equal(toAccelerator("⌘+Mouse4"), undefined, "unknown key name");
});

test("the tree keeps labels, nesting and separators", () => {
  const { tree } = serialiseMenus([
    {
      label: "Document",
      items: [
        { label: "Rotate", children: [{ label: "Clockwise", action: () => {} }] },
        { label: "Crop…", action: () => {}, separatorBefore: true },
      ],
    },
  ]);
  assert.equal(tree.length, 1);
  assert.equal(tree[0].label, "Document");
  assert.equal(tree[0].items[0].label, "Rotate");
  assert.equal(tree[0].items[0].children[0].label, "Clockwise");
  assert.equal(tree[0].items[1].separatorBefore, true);
});

test("ids are the label PATH, so a click is traceable and stable", () => {
  const { tree } = serialiseMenus([
    { label: "Document", items: [{ label: "Rotate", children: [{ label: "Clockwise", action: () => {} }] }] },
  ]);
  assert.equal(tree[0].items[0].children[0].id, "Document/Rotate/Clockwise");
});

test("a click id runs THAT row's action", () => {
  let ran = "";
  const { tree, actions } = serialiseMenus([
    {
      label: "File",
      items: [
        { label: "Open…", action: () => (ran = "open") },
        { label: "Close", action: () => (ran = "close") },
      ],
    },
  ]);
  actions.get(tree[0].items[1].id)?.();
  assert.equal(ran, "close");
});

test("⚠⚠ duplicate labels do NOT share an id — one row must never run another's action", () => {
  let ran = "";
  const { tree, actions } = serialiseMenus([
    {
      label: "Automate",
      items: [
        { label: "Print…", action: () => (ran = "batch") },
        { label: "Print…", action: () => (ran = "second") },
      ],
    },
  ]);
  const [a, b] = tree[0].items;
  assert.notEqual(a.id, b.id, "two identical labels produced one id");
  actions.get(b.id)?.();
  assert.equal(ran, "second");
});

test("⚠ a disabled row is disabled, and carries no action", () => {
  const { tree, actions } = serialiseMenus([
    { label: "Document", items: [{ label: "Repair PDF…", action: () => {}, disabled: true }] },
  ]);
  assert.equal(tree[0].items[0].enabled, false);
  assert.equal(actions.has(tree[0].items[0].id), false, "a disabled row must not be clickable");
});

test("⚠⚠ a row with NO action is not enabled — macOS would show a live row that does nothing", () => {
  // `soon()` items are exactly this: a label with no action and disabled: true,
  // but the guard must hold even for one that forgot the flag.
  const { tree } = serialiseMenus([{ label: "Automate", items: [{ label: "OCR…" }] }]);
  assert.equal(tree[0].items[0].enabled, false);
});

test("a parent with children stays enabled even though it has no action", () => {
  const { tree } = serialiseMenus([
    { label: "Document", items: [{ label: "Rotate", children: [{ label: "CW", action: () => {} }] }] },
  ]);
  assert.equal(tree[0].items[0].enabled, true, "a submenu parent must open");
});

test("checked is carried ONLY for rows that have it — unchecked ≠ not checkable", () => {
  const { tree } = serialiseMenus([
    {
      label: "View",
      items: [
        { label: "Toolbar", checked: true, action: () => {} },
        { label: "Grid", checked: false, action: () => {} },
        { label: "Zoom In", action: () => {} },
      ],
    },
  ]);
  assert.equal(tree[0].items[0].checked, true);
  assert.equal(tree[0].items[1].checked, false);
  assert.equal("checked" in tree[0].items[2], false, "an ordinary row must not become a checkbox");
});

test("⚠⚠ an ampersand SURVIVES — it is a mnemonic marker to the native menu", () => {
  // Measured in the built app: "Headers & Footers" arrived as "Headers  Footers".
  assert.equal(escapeMnemonic("Headers & Footers"), "Headers && Footers");
  const { tree } = serialiseMenus([
    { label: "Document", items: [{ label: "Headers & Footers", children: [{ label: "Add…", action: () => {} }] }] },
  ]);
  assert.equal(tree[0].items[0].label, "Headers && Footers");
  // ⚠ The ID keeps the RAW label — it is an identity, not a display string, and
  // doubling it there would break nothing visibly but would drift from the path.
  assert.equal(tree[0].items[0].children[0].id, "Document/Headers & Footers/Add…");
});

test("⚠ a header becomes a separator — macOS has no caption row", () => {
  const { tree } = serialiseMenus([
    { label: "Tools", items: [{ label: "Annotate", header: true }, { label: "Pen", action: () => {} }] },
  ]);
  assert.equal(tree[0].items[0].separatorBefore, true);
  assert.equal(tree[0].items[0].label, "", "a caption rendered as a row would look like a broken command");
});
