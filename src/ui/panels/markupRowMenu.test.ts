import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { LIKE_KEYS, markupsLike, reorderMany, rowMenuExtras, type RowMenuDeps } from "./markupRowMenu.ts";
import { labelPatch } from "../../engine/scene/markupLabel.ts";
import { stripComments } from "../../engine/testing/stripComments.ts";
import type { ContextMenuItem } from "../common/ContextMenu.tsx";
import type { Markup } from "../../engine/scene/markup.ts";

/** Markups List row menu — what it offers and when. The menu on screen is `probe-markupmenus.mjs`. */

const mk = (id: string, over: Partial<Markup> = {}): Markup =>
  ({ id, type: "rectangle", page: 0, subject: "", layerId: "L1", ...over }) as Markup;
const labelled = (id: string, label: string, over: Partial<Markup> = {}): Markup => {
  const m = mk(id, over);
  return { ...m, ...labelPatch(m, label) } as Markup;
};

const a = labelled("a", "Door", { subject: "North wall" });
const b = labelled("b", "Window", { subject: "North wall", page: 1 });
const c = labelled("c", "Door", { subject: "South wall", type: "ellipse" } as Partial<Markup>);
const d = mk("d", { subject: " North wall ", page: 1 });
const all = [a, b, c, d];

/** Deps that record every call, so a test can say what a click DID. */
function deps(markups: Markup[] = all, over: Partial<RowMenuDeps> = {}) {
  const calls: unknown[][] = [];
  const rec =
    (name: string) =>
    (...args: unknown[]) => {
      calls.push([name, ...args]);
    };
  const d: RowMenuDeps = {
    markups,
    layers: [
      { id: "L1", name: "Default" },
      { id: "L2", name: "Electrical" },
    ],
    statusValues: ["", "Open", "Closed"],
    typeOf: (m) => m.type,
    rename: rec("rename"),
    editLabel: rec("editLabel"),
    setStatus: rec("setStatus"),
    openProperties: rec("openProperties"),
    copy: rec("copy"),
    duplicate: rec("duplicate"),
    moveToLayer: rec("moveToLayer"),
    group: rec("group"),
    ungroup: rec("ungroup"),
    reorder: rec("reorder"),
    select: rec("select"),
    ...over,
  };
  return { d, calls };
}
const text = (it: ContextMenuItem) => String(it.label);
const find = (items: ContextMenuItem[], label: string) => {
  const it = items.find((x) => text(x) === label);
  assert.ok(it, `no "${label}" among ${JSON.stringify(items.map(text))}`);
  return it;
};

test("⛔ 'like this' selects the rows Group by would put under one heading", () => {
  const t = (m: Markup) => m.type;
  assert.deepEqual(markupsLike(all, a, "label", t), ["a", "c"]);
  // Trimmed the way a group key is: " North wall " is the same subject.
  assert.deepEqual(markupsLike(all, a, "subject", t), ["a", "b", "d"]);
  assert.deepEqual(markupsLike(all, c, "type", t), ["c"]);
  assert.deepEqual(markupsLike(all, b, "page", t), ["b", "d"]);
  // An unlabelled row's "same label" is the other unlabelled rows — the "(none)" group.
  assert.deepEqual(markupsLike(all, d, "label", t), ["d"]);
});

test("⚠ several markups go to the front or the back TOGETHER, in their own order", () => {
  const ids = (ms: Markup[]) => ms.map((m) => m.id).join("");
  assert.equal(ids(reorderMany(all, ["a", "c"], "front")), "bdac");
  assert.equal(ids(reorderMany(all, ["b", "d"], "back")), "bdac", "moved one at a time these would arrive reversed");
  assert.equal(ids(reorderMany(all, ["c", "a"], "back")), "acbd", "the order they were picked in does not matter");
  // One markup is the canvas menu's own rule, unchanged.
  assert.equal(ids(reorderMany(all, ["a"], "front")), "bcda");
  // A single step has no meaning for several; nothing moves, and the SAME array says so.
  assert.equal(reorderMany(all, ["a", "c"], "forward"), all);
  assert.equal(reorderMany(all, ["zz"], "front"), all);
});

test("⛔ every verb calls the panel's handler with the rows the menu is acting on", () => {
  const { d: dp, calls } = deps();
  // ⚠ The row clicked is the SECOND of the two selected: a menu that read "the first target"
  // where it meant "this row" would pass on the first and rename the wrong markup.
  const x = rowMenuExtras(c, [a, c], dp);
  x.properties.onClick();
  find(x.edit, "Rename").onClick();
  find(x.edit, "Edit Label (2)").onClick();
  find(find(x.edit, "Set Status (2)").submenu!, "Closed").onClick();
  find(x.clipboard, "Copy (2)").onClick();
  find(x.clipboard, "Duplicate (2)").onClick();
  find(find(x.arrange, "Move to Layer (2)").submenu!, "Electrical").onClick();
  find(x.arrange, "Group (2)").onClick();
  find(find(x.arrange, "Order (2)").submenu!, "Send to Back").onClick();
  find(x.select.submenu!, "Same Label (2)").onClick();
  assert.deepEqual(calls, [
    ["openProperties", ["a", "c"]],
    // ⚠ Rename is the ROW's, whatever is selected; a label is for all of them.
    ["rename", c],
    ["editLabel", c, ["a", "c"]],
    ["setStatus", [a, c], "Closed"],
    ["copy", ["a", "c"]],
    ["duplicate", ["a", "c"]],
    ["moveToLayer", ["a", "c"], "L2"],
    ["group", ["a", "c"]],
    ["reorder", [a, c, b, d]],
    ["select", ["a", "c"]],
  ]);
});

test("the labels say how many rows — and one row says nothing", () => {
  const one = rowMenuExtras(a, [a], deps().d);
  assert.deepEqual(
    [...one.edit, ...one.clipboard, ...one.arrange].map(text),
    ["Rename", "Edit Label", "Set Status", "Copy", "Duplicate", "Move to Layer", "Group", "Ungroup", "Order"],
  );
  assert.deepEqual(one.select.submenu!.map(text), ["Same Subject (3)", "Same Label (2)", "Same Type (3)", "Same Page (2)"]);
  assert.equal(one.select.submenu!.length, LIKE_KEYS.length);
});

test("⚠ the tick is on the status and the layer the rows SHARE — and on none when they differ", () => {
  const open = mk("o", { status: "Open", layerId: "L2" });
  const shut = mk("s", { status: "Closed", layerId: "L2" });
  const ticks = (it: ContextMenuItem) => it.submenu!.filter((s) => s.checked).map(text);
  const one = rowMenuExtras(open, [open], deps([open, shut]).d);
  assert.deepEqual(ticks(find(one.edit, "Set Status")), ["Open"]);
  assert.deepEqual(ticks(find(one.arrange, "Move to Layer")), ["Electrical"]);
  const two = rowMenuExtras(open, [open, shut], deps([open, shut]).d);
  assert.deepEqual(ticks(find(two.edit, "Set Status (2)")), [], "two statuses: neither is 'the' status");
  assert.deepEqual(ticks(find(two.arrange, "Move to Layer (2)")), ["Electrical"]);
  // No status at all is the "(none)" choice, and it is ticked like any other.
  assert.deepEqual(ticks(find(rowMenuExtras(a, [a], deps().d).edit, "Set Status")), ["(none)"]);
  // Every choice carries a tick state, or the menu would draw no tick column.
  assert.ok(find(one.edit, "Set Status").submenu!.every((s) => s.checked !== undefined));
});

test("⛔ a LOCKED markup takes no edit — greyed, with the reason — but can be looked at, copied and selected", () => {
  const lk = mk("k", { locked: true });
  const x = rowMenuExtras(lk, [lk], deps([lk, a]).d);
  for (const it of [...x.edit, ...x.arrange]) {
    assert.equal(it.disabled, true, `${text(it)} is offered on a locked markup`);
    assert.match(it.title ?? "", /Locked/, `${text(it)} is greyed without saying why`);
  }
  for (const it of [x.properties, ...x.clipboard, x.select]) assert.ok(!it.disabled, `${text(it)} is not an edit`);
  // One locked row among several stops the edits for all of them — but Rename is the clicked row's alone.
  const mixed = rowMenuExtras(a, [a, lk], deps([lk, a]).d);
  assert.ok(!find(mixed.edit, "Rename").disabled);
  assert.equal(find(mixed.edit, "Edit Label (2)").disabled, true);
});

test("Group needs two, Ungroup needs a group, a single step needs ONE markup — each says so", () => {
  const one = rowMenuExtras(a, [a], deps().d);
  assert.equal(find(one.arrange, "Group").disabled, true);
  assert.match(find(one.arrange, "Group").title ?? "", /two or more/);
  assert.equal(find(one.arrange, "Ungroup").disabled, true);
  assert.deepEqual(find(one.arrange, "Order").submenu!.filter((s) => s.disabled).map(text), []);

  const g = mk("g", { groupId: "G" } as Partial<Markup>);
  const two = rowMenuExtras(a, [a, g], deps([a, g]).d);
  assert.ok(!find(two.arrange, "Group (2)").disabled);
  assert.ok(!find(two.arrange, "Ungroup").disabled, "one grouped row among the selection is enough to ungroup");
  assert.deepEqual(find(two.arrange, "Order (2)").submenu!.filter((s) => s.disabled).map(text), ["Bring Forward", "Send Backward"]);

  const none = rowMenuExtras(a, [a], deps(all, { layers: [] }).d);
  assert.equal(find(none.arrange, "Move to Layer").disabled, true);
});

test("⚠⚠ the panel hands over the app's OWN handlers — not a second copy of any verb", () => {
  const src = readFileSync(new URL("./MarkupsListPanel.tsx", import.meta.url), "utf8");
  const at = src.indexOf("const rowMenuDeps");
  assert.ok(at > 0, "the panel no longer builds rowMenuDeps");
  const block = stripComments(src.slice(at, src.indexOf("\n  };", at)));
  assert.ok(block.length > 400 && block.length < 3000, `rowMenuDeps read as ${block.length} chars — the slice is wrong`);
  for (const must of [
    'conductor.dispatch("markup.duplicate"',
    'conductor.dispatch("markup.group"',
    'conductor.dispatch("markup.ungroup"',
    "AssignMarkupsToLayerCommand",
    "ReorderMarkupsCommand",
    "copySelection()",
    'bus.emit("panel:open", { id: "properties" })',
    "setStatusFor",
    "startEdit(",
  ]) {
    assert.ok(block.includes(must), `the row menu no longer goes through ${must}`);
  }
  const menu = stripComments(src.slice(src.indexOf("const rowMenuItems"), src.indexOf("const [headMenu")));
  for (const part of ["more.properties", "more.edit", "more.clipboard", "more.arrange", "more.select"]) {
    assert.ok(menu.includes(part), `${part} is built and never put in the menu`);
  }
});
