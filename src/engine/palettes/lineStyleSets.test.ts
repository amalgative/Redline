import test from "node:test";
import assert from "node:assert/strict";
import {
  MAX_STYLE_ELEMENTS,
  MAX_STYLES_PER_SET,
  addElement,
  addLineStyle,
  allCustomLineStyles,
  createLineStyleSet,
  deleteLineStyle,
  deleteLineStyleSet,
  editElement,
  lineStylePreview,
  newElement,
  normalizeElement,
  normalizeStyle,
  removeElement,
  renameLineStyle,
  renameLineStyleSet,
  type LineStyleSet,
} from "./lineStyleSets.ts";

/**
 * ## ⚠⚠ SIZE FIRST, EVERY TIME
 *
 * CLAUDE.md records two vacuous passes found on one day, both written by
 * somebody being careful: *"an assertion whose operands can both be EMPTY passes
 * by vacuity, and a vacuous pass is indistinguishable from a real one"*. Several
 * assertions below walk a list of elements. Each one asserts the list is
 * non-empty before it asserts anything about its contents.
 */

const seeded = (): LineStyleSet[] => addLineStyle(createLineStyleSet([], "Mine"), "ls-1", "Double");

test("⚠⚠ a new style is NOT empty — a style with no elements draws nothing", () => {
  const list = seeded();
  assert.equal(list.length, 1);
  assert.equal(list[0].styles.length, 1);
  assert.ok(list[0].styles[0].elements.length > 0, "a new style came with no elements; its preview is a blank box");
  assert.equal(list[0].styles[0].elements[0].kind, "line");
});

test("§725's three nouns are three element kinds, and each one CONSTRUCTS", () => {
  const style = seeded()[0].styles[0];
  const kinds = (["line", "text", "vector"] as const).map((k) => newElement(style, k));
  assert.deepEqual(kinds.map((e) => e.kind), ["line", "text", "vector"]);
  // ⚠ Each default must survive its own validator, or Add produces an element
  // the very next load path drops.
  for (const e of kinds) assert.ok(normalizeElement(e) !== null, `the default ${e.kind} element does not validate`);
  // ⚠ And each must DRAW. A default of zero anywhere renders as nothing, which
  // reads as a broken Add button rather than an element awaiting numbers.
  const asStyle = { id: "s", name: "s", elements: kinds };
  const pv = lineStylePreview(asStyle, 120);
  assert.equal(pv.strokes.length, 1);
  assert.ok(pv.marks.length >= 2, `the text and vector defaults placed ${pv.marks.length} marks over 120 pt`);
});

test("⚠ ids are unique within a style — two identical lines at two offsets stay two things", () => {
  let list = seeded();
  list = addElement(list, "ls-1", "ls-1-st-1", "line");
  list = addElement(list, "ls-1", "ls-1-st-1", "line");
  const ids = list[0].styles[0].elements.map((e) => e.id);
  assert.equal(ids.length, 3);
  assert.equal(new Set(ids).size, 3, `duplicate element ids: ${ids.join(", ")}`);
});

test("normalizeElement refuses rather than repairing", () => {
  const base = { id: "e1", offset: 0 };
  const refused: unknown[] = [
    null,
    "line",
    { ...base, kind: "line", width: 1 }, // no dash array at all
    { ...base, kind: "line", width: 1, dash: [0, 0] }, // never advances
    { ...base, kind: "line", width: 0, dash: [] }, // a zero-width line draws nothing
    { ...base, kind: "line", width: Number.NaN, dash: [] },
    { ...base, kind: "line", width: 1, dash: ["6", 4] }, // a string is not a length
    { ...base, kind: "text", text: "   ", size: 6, interval: 12 },
    { ...base, kind: "text", text: "GAS", size: 6, interval: 0 }, // never advances
    { ...base, kind: "vector", points: [[0, 0]], interval: 12 }, // one point is not a polyline
    { ...base, kind: "vector", points: [[0, 0], [1, "x"]], interval: 12 },
    { kind: "line", offset: 0, width: 1, dash: [] }, // no id
    { ...base, kind: "elephant" },
  ];
  assert.ok(refused.length > 10, "the refusal population is too small to mean anything");
  for (const r of refused) assert.equal(normalizeElement(r), null, `accepted ${JSON.stringify(r)}`);

  // The control: a good one of each kind is ACCEPTED, so the assertions above
  // are not passing because the function refuses everything.
  assert.ok(normalizeElement({ ...base, kind: "line", width: 1, dash: [] }));
  assert.ok(normalizeElement({ ...base, kind: "line", width: 1, dash: [6, 4] }));
  assert.ok(normalizeElement({ ...base, kind: "text", text: "GAS", size: 6, interval: 12 }));
  assert.ok(normalizeElement({ ...base, kind: "vector", points: [[0, 0], [2, 2]], interval: 12 }));
});

test("⚠ an EMPTY dash is solid and is accepted; an ALL-ZERO dash is refused", () => {
  const e = { id: "e", offset: 0, kind: "line", width: 1 };
  assert.deepEqual(normalizeElement({ ...e, dash: [] })?.kind, "line");
  assert.equal(normalizeElement({ ...e, dash: [0, 0, 0] }), null);
});

test("⚠⚠⚠ a style loses one element and the WHOLE style goes — it is not a palette", () => {
  const ok = { id: "e1", kind: "line", offset: 0, width: 1, dash: [6, 4] };
  const bad = { id: "e2", kind: "line", offset: 0, width: 1, dash: [0] };
  assert.ok(normalizeStyle({ id: "s", name: "Double", elements: [ok] }), "a good style was refused");
  assert.equal(
    normalizeStyle({ id: "s", name: "Double", elements: [ok, bad] }),
    null,
    "a style kept going with an unreadable element — what survives is a DIFFERENT style that still looks like one",
  );
  assert.equal(normalizeStyle({ id: "s", name: "Empty", elements: [] }), null);
  assert.equal(normalizeStyle({ id: "s", name: "  ", elements: [ok] }), null);
  assert.equal(normalizeStyle({ name: "No id", elements: [ok] }), null);
});

test("editElement REFUSES a patch that would not validate — the field is text and text makes NaN", () => {
  let list = seeded();
  const before = list[0].styles[0].elements[0];
  list = editElement(list, "ls-1", "ls-1-st-1", before.id, { width: Number.NaN });
  assert.deepEqual(list[0].styles[0].elements[0], before, "a NaN width was written into a saved style");
  list = editElement(list, "ls-1", "ls-1-st-1", before.id, { width: 3 });
  assert.equal((list[0].styles[0].elements[0] as { width: number }).width, 3, "a VALID patch was refused too");
});

test("removeElement is BY ID — an index captured in a closure names a different element", () => {
  let list = seeded();
  list = addElement(list, "ls-1", "ls-1-st-1", "text");
  const textId = list[0].styles[0].elements[1].id;
  list = removeElement(list, "ls-1", "ls-1-st-1", textId);
  assert.equal(list[0].styles[0].elements.length, 1);
  assert.equal(list[0].styles[0].elements[0].kind, "line");
});

test("⚠ the caps REFUSE rather than evicting something somebody authored", () => {
  let list = seeded();
  for (let i = 0; i < MAX_STYLE_ELEMENTS + 5; i++) list = addElement(list, "ls-1", "ls-1-st-1", "line");
  assert.equal(list[0].styles[0].elements.length, MAX_STYLE_ELEMENTS);
  const first = list[0].styles[0].elements[0].id;
  assert.equal(first, seeded()[0].styles[0].elements[0].id, "the cap evicted the FIRST element instead of refusing");

  let many = createLineStyleSet([], "Many");
  for (let i = 0; i < MAX_STYLES_PER_SET + 3; i++) many = addLineStyle(many, "ls-1", `s${i}`);
  assert.equal(many[0].styles.length, MAX_STYLES_PER_SET);
});

test("⚠⚠ a built-in set refuses every mutator — two doors, because hiding a control is not a rule", () => {
  const builtin: LineStyleSet[] = [{ id: "builtin:demo", name: "Built in", styles: [] }];
  assert.deepEqual(renameLineStyleSet(builtin, "builtin:demo", "Nope"), builtin);
  assert.deepEqual(deleteLineStyleSet(builtin, "builtin:demo"), builtin);
  assert.deepEqual(addLineStyle(builtin, "builtin:demo", "Nope"), builtin);
  assert.deepEqual(addElement(builtin, "builtin:demo", "x", "line"), builtin);
});

test("rename / delete at both levels", () => {
  let list = seeded();
  list = renameLineStyleSet(list, "ls-1", "  Renamed  ");
  assert.equal(list[0].name, "Renamed");
  list = renameLineStyle(list, "ls-1", "ls-1-st-1", "");
  assert.equal(list[0].styles[0].name, "Double", "an empty rename wiped the name instead of falling back");
  assert.equal(allCustomLineStyles(list).length, 1);
  list = deleteLineStyle(list, "ls-1", "ls-1-st-1");
  assert.equal(list[0].styles.length, 0);
  list = deleteLineStyleSet(list, "ls-1");
  assert.equal(list.length, 0);
});

test("lineStylePreview: marks are spaced by the interval and BOUNDED", () => {
  const style = {
    id: "s",
    name: "s",
    elements: [
      { kind: "line" as const, id: "a", dash: [6, 4], width: 1, offset: -2 },
      { kind: "line" as const, id: "b", dash: [], width: 1, offset: 2 },
      { kind: "text" as const, id: "c", text: "GAS", size: 6, interval: 20, offset: 0 },
    ],
  };
  const pv = lineStylePreview(style, 100);
  assert.equal(pv.strokes.length, 2, "both lines reached the preview — §725's 'multiple lines'");
  assert.deepEqual(pv.strokes.map((s) => s.offset), [-2, 2]);
  assert.equal(pv.marks.length, 5, `100 pt at 20 pt spacing is 5 marks, got ${pv.marks.length}`);
  assert.ok(pv.marks.every((m) => m.text === "GAS"));

  // ⚠ The bound is the reason a hostile interval is not a hung tab.
  const dense = { ...style, elements: [{ kind: "text" as const, id: "c", text: "x", size: 2, interval: 0.5, offset: 0 }] };
  const capped = lineStylePreview(dense, 100_000, 64);
  assert.equal(capped.marks.length, 64);
});

/**
 * ## ⚠⚠⚠ THE LOAD PATH, WHICH IS THE ONLY INSTRUMENT THAT CAN SEE THIS
 *
 * `9a728458` measured a survivor: `colorPalettes` was mutated to be DROPPED on
 * load and **the entire gate stayed green** — 4,793 unit tests and 34/34 probe —
 * because the settings store's `update()` never goes through the schema, so the
 * panel and the probe both read live in-session state and nothing anywhere asked
 * what a saved thing looks like after a RELOAD.
 *
 * ▶ These read `parseSettings`. A style the user authors and loses on restart is
 * the whole feature failing silently, and this is what fails when it does.
 */
test("⚠⚠⚠ a saved line-style set SURVIVES the load path", async () => {
  const { parseSettings } = await import("../settings/schema.ts");
  const saved = {
    id: "ls-1",
    name: "Mine",
    styles: [
      {
        id: "ls-1-st-1",
        name: "Double",
        elements: [
          { kind: "line", id: "e1", dash: [6, 4], width: 1, offset: -1 },
          { kind: "text", id: "e2", text: "GAS", size: 6, interval: 36, offset: 0 },
        ],
      },
    ],
  };
  const back = parseSettings({ lineStyleSets: [saved] }).lineStyleSets;
  assert.deepEqual(back, [saved], "an authored line-style set did not come back — it is lost on restart");
});

test("⚠ the load path drops an UNREADABLE style and keeps the set", async () => {
  const { parseSettings } = await import("../settings/schema.ts");
  const good = { id: "a", name: "Good", elements: [{ kind: "line", id: "e", dash: [], width: 1, offset: 0 }] };
  const back = parseSettings({
    lineStyleSets: [{ id: "ls-1", name: "Mine", styles: [good, { id: "b", name: "Bad", elements: [{ kind: "line", id: "e", dash: [0], width: 1, offset: 0 }] }] }],
  }).lineStyleSets;
  assert.equal(back.length, 1, "the whole SET was dropped over one bad style");
  assert.deepEqual(back[0].styles.map((s) => s.id), ["a"]);
});

test("the load path defaults to an empty list rather than throwing on rubbish", async () => {
  const { parseSettings } = await import("../settings/schema.ts");
  assert.deepEqual(parseSettings({}).lineStyleSets, []);
  assert.deepEqual(parseSettings({ lineStyleSets: "nonsense" }).lineStyleSets, []);
  assert.deepEqual(parseSettings({ lineStyleSets: [7, null, {}] }).lineStyleSets, []);
});
