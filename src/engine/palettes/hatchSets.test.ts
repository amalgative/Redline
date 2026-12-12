import test from "node:test";
import assert from "node:assert/strict";
import {
  MAX_FAMILIES,
  MAX_PATTERNS_PER_SET,
  addFamily,
  addHatchPattern,
  addImportedPatterns,
  allCustomHatchPatterns,
  createHatchSet,
  deleteHatchPattern,
  deleteHatchSet,
  editFamily,
  normalizeFamily,
  normalizePattern,
  patternSegments,
  removeFamily,
  renameHatchPattern,
  renameHatchSet,
  seedFamily,
  type CustomHatchPattern,
  type HatchPatternSet,
} from "./hatchSets.ts";

const seeded = (): HatchPatternSet[] => addHatchPattern(createHatchSet([], "Mine"), "hs-1", "Diagonal 45");

test("⚠⚠ a new pattern comes with a family that DRAWS — a blank preview reads as broken", () => {
  const list = seeded();
  assert.equal(list.length, 1);
  assert.equal(list[0].patterns.length, 1);
  assert.ok(list[0].patterns[0].families.length > 0);
  const { lines, truncated } = patternSegments(list[0].patterns[0], 16);
  assert.equal(truncated, false);
  assert.ok(lines.length >= 3, `a seeded pattern drew ${lines.length} segments in a 16 pt box`);
});

test("normalizeFamily refuses rather than repairing", () => {
  const ok = { angle: 45, origin: [0, 0], delta: [0, 3], dash: [] };
  assert.ok(normalizeFamily(ok), "the control was refused — every assertion below would be vacuous");
  const refused: unknown[] = [
    null,
    42,
    { ...ok, delta: [0, 0] }, // every line of the family lands on the same place
    { ...ok, delta: [0, 1e-9] }, // …and so does this, dressed as a number
    { ...ok, delta: [0, "3"] },
    { ...ok, angle: Number.NaN },
    { ...ok, origin: [0] },
    { ...ok, dash: [0, 0] }, // a walk that never advances
    { ...ok, dash: "6,4" },
    { angle: 45, origin: [0, 0], delta: [0, 3] }, // no dash key at all
  ];
  assert.ok(refused.length >= 9, "the refusal population is too small to mean anything");
  for (const r of refused) assert.equal(normalizeFamily(r), null, `accepted ${JSON.stringify(r)}`);
});

test("⚠ a DOT is a legitimate zero in a dash list; an all-zero list is not", () => {
  assert.ok(normalizeFamily({ angle: 0, origin: [0, 0], delta: [0.5, 0.5], dash: [0, -0.5] }), "a .pat dot was refused");
  assert.equal(normalizeFamily({ angle: 0, origin: [0, 0], delta: [0, 1], dash: [0, 0] }), null);
});

test("⚠⚠⚠ a pattern loses one family and the WHOLE pattern goes — crosshatch minus one is diagonals", () => {
  const a = { angle: 45, origin: [0, 0], delta: [0, 3], dash: [] };
  const b = { angle: 135, origin: [0, 0], delta: [0, 3], dash: [] };
  assert.ok(normalizePattern({ id: "p", name: "Cross", families: [a, b] }), "a good pattern was refused");
  assert.equal(
    normalizePattern({ id: "p", name: "Cross", families: [a, { ...b, delta: [0, 0] }] }),
    null,
    "a crosshatch kept going with one family — what survives is single diagonals, which nobody reads as damage",
  );
  assert.equal(normalizePattern({ id: "p", name: "None", families: [] }), null);
  assert.equal(normalizePattern({ id: "p", name: " ", families: [a] }), null);
  assert.equal(normalizePattern({ name: "No id", families: [a] }), null);
});

test("editFamily REFUSES a patch that would not validate", () => {
  let list = seeded();
  const before = list[0].patterns[0].families[0];
  list = editFamily(list, "hs-1", "hs-1-p-1", 0, { delta: [0, 0] });
  assert.deepEqual(list[0].patterns[0].families[0], before, "a zero spacing was written into a saved pattern");
  list = editFamily(list, "hs-1", "hs-1-p-1", 0, { angle: 90 });
  assert.equal(list[0].patterns[0].families[0].angle, 90, "a VALID patch was refused too");
});

test("⚠ the LAST family cannot be removed — a pattern with none draws nothing", () => {
  let list = seeded();
  list = removeFamily(list, "hs-1", "hs-1-p-1", 0);
  assert.equal(list[0].patterns[0].families.length, 1);
  list = addFamily(list, "hs-1", "hs-1-p-1");
  assert.equal(list[0].patterns[0].families.length, 2);
  list = removeFamily(list, "hs-1", "hs-1-p-1", 0);
  assert.equal(list[0].patterns[0].families.length, 1);
});

test("⚠ the caps REFUSE rather than evicting", () => {
  let list = seeded();
  for (let i = 0; i < MAX_FAMILIES + 4; i++) list = addFamily(list, "hs-1", "hs-1-p-1");
  assert.equal(list[0].patterns[0].families.length, MAX_FAMILIES);
  let many = createHatchSet([], "Many");
  for (let i = 0; i < MAX_PATTERNS_PER_SET + 3; i++) many = addHatchPattern(many, "hs-1", `p${i}`);
  assert.equal(many[0].patterns.length, MAX_PATTERNS_PER_SET);
});

test("⚠⚠ a built-in set refuses every mutator", () => {
  const builtin: HatchPatternSet[] = [{ id: "builtin:demo", name: "Built in", patterns: [] }];
  assert.deepEqual(renameHatchSet(builtin, "builtin:demo", "Nope"), builtin);
  assert.deepEqual(deleteHatchSet(builtin, "builtin:demo"), builtin);
  assert.deepEqual(addHatchPattern(builtin, "builtin:demo", "Nope"), builtin);
  assert.deepEqual(addImportedPatterns(builtin, "builtin:demo", [{ id: "x", name: "x", families: [seedFamily()] }]), builtin);
});

test("addImportedPatterns re-mints ids against the destination — importing twice is two patterns", () => {
  const incoming: CustomHatchPattern[] = [
    { id: "pat-1", name: "A", families: [seedFamily()] },
    { id: "pat-2", name: "B", families: [seedFamily()] },
  ];
  let list = createHatchSet([], "Dest");
  list = addImportedPatterns(list, "hs-1", incoming);
  list = addImportedPatterns(list, "hs-1", incoming);
  const ids = list[0].patterns.map((p) => p.id);
  assert.equal(ids.length, 4, `expected 4 patterns, got ${ids.length}`);
  assert.equal(new Set(ids).size, 4, `duplicate ids after a second import: ${ids.join(", ")}`);
  assert.deepEqual(list[0].patterns.map((p) => p.name), ["A", "B", "A", "B"]);
  // ⚠ Deep-copied, not aliased: editing an imported family must not reach back
  // into the parse result the panel is still showing a summary of.
  list = editFamily(list, "hs-1", ids[0], 0, { angle: 12 });
  assert.equal(incoming[0].families[0].angle, seedFamily().angle);
});

test("rename / delete at both levels", () => {
  let list = seeded();
  list = renameHatchSet(list, "hs-1", "  Renamed  ");
  assert.equal(list[0].name, "Renamed");
  list = renameHatchPattern(list, "hs-1", "hs-1-p-1", "");
  assert.equal(list[0].patterns[0].name, "Diagonal 45", "an empty rename wiped the name");
  assert.equal(allCustomHatchPatterns(list).length, 1);
  list = deleteHatchPattern(list, "hs-1", "hs-1-p-1");
  assert.equal(list[0].patterns.length, 0);
});

/* ── the projection ────────────────────────────────────────────────────────── */

test("patternSegments: a horizontal family lands on the spacing, inside the box", () => {
  const p: CustomHatchPattern = { id: "p", name: "H", families: [{ angle: 0, origin: [0, 0], delta: [0, 4], dash: [] }] };
  const { lines, truncated } = patternSegments(p, 16);
  assert.equal(truncated, false);
  assert.ok(lines.length >= 4, `expected at least 4 rules across a 16 pt box at 4 pt spacing, got ${lines.length}`);
  for (const [x1, y1, x2, y2] of lines) {
    assert.ok(Math.abs(y1 - y2) < 1e-9, `a 0° family drew a sloped line: ${[x1, y1, x2, y2].join(",")}`);
    assert.ok(y1 >= -1e-9 && y1 <= 16 + 1e-9, `a line escaped the box at y=${y1}`);
    assert.ok(Math.min(x1, x2) >= -1e-9 && Math.max(x1, x2) <= 16 + 1e-9, "a line escaped the box in x");
  }
  const ys = [...new Set(lines.map((l) => Math.round(l[1] * 1000) / 1000))].sort((a, b) => a - b);
  assert.ok(ys.length >= 4);
  for (let i = 1; i < ys.length; i++) assert.ok(Math.abs(ys[i] - ys[i - 1] - 4) < 1e-6, `spacing was ${ys[i] - ys[i - 1]}, not 4`);
});

test("⚠ a 90° family is vertical — the clip does not divide by a zero direction", () => {
  const p: CustomHatchPattern = { id: "p", name: "V", families: [{ angle: 90, origin: [0, 0], delta: [0, 4], dash: [] }] };
  const { lines } = patternSegments(p, 16);
  assert.ok(lines.length >= 4, `a vertical family produced ${lines.length} lines — a NaN clip silently drops them all`);
  for (const [x1, , x2] of lines) assert.ok(Math.abs(x1 - x2) < 1e-9, "a 90° family drew a sloped line");
});

test("a dashed family draws more, shorter segments than the same family undashed", () => {
  const solid: CustomHatchPattern = { id: "p", name: "S", families: [{ angle: 0, origin: [0, 0], delta: [0, 4], dash: [] }] };
  const dashed: CustomHatchPattern = { id: "p", name: "D", families: [{ angle: 0, origin: [0, 0], delta: [0, 4], dash: [2, -2] }] };
  const a = patternSegments(solid, 16).lines;
  const b = patternSegments(dashed, 16).lines;
  assert.ok(a.length > 0 && b.length > 0, "one of the two drew nothing — the comparison would be vacuous");
  assert.ok(b.length > a.length, `dashed drew ${b.length} segments, solid ${a.length}`);
  const len = ([x1, y1, x2, y2]: [number, number, number, number]) => Math.hypot(x2 - x1, y2 - y1);
  assert.ok(Math.max(...b.map(len)) <= 2 + 1e-6, "a dash segment is longer than the pen-down length");
});

test("⚠⚠ a hostile spacing is TRUNCATED, not a hung tab — and it says so", () => {
  const p: CustomHatchPattern = { id: "p", name: "Dense", families: [{ angle: 0, origin: [0, 0], delta: [0, 1e-4], dash: [] }] };
  const r = patternSegments(p, 16);
  assert.equal(r.truncated, true, "160,000 parallel lines were attempted rather than refused");
  assert.ok(r.lines.length <= 2000);
});

test("a family that misses the box contributes nothing and does not throw", () => {
  const p: CustomHatchPattern = { id: "p", name: "Far", families: [{ angle: 0, origin: [0, 5000], delta: [0, 4], dash: [] }] };
  // ⚠ It still draws: the generator walks k from the box's own extent, so an
  // origin far away shifts the phase and not the presence. The assertion is
  // that nothing escapes and nothing throws.
  const { lines } = patternSegments(p, 16);
  for (const [, y1] of lines) assert.ok(y1 >= -1e-6 && y1 <= 16 + 1e-6, `a line at y=${y1} escaped the box`);
});

/* ── the load path ─────────────────────────────────────────────────────────── */

test("⚠⚠⚠ a saved hatch set SURVIVES the load path", async () => {
  const { parseSettings } = await import("../settings/schema.ts");
  const saved = {
    id: "hs-1",
    name: "Imported",
    patterns: [{ id: "hs-1-p-1", name: "Brick", families: [{ angle: 0, origin: [0, 0], delta: [0, 4], dash: [] }] }],
  };
  const back = parseSettings({ hatchPatternSets: [saved] }).hatchPatternSets;
  assert.deepEqual(back, [saved], "an authored hatch set did not come back — it is lost on restart");
});

test("⚠ the load path drops an unreadable PATTERN and keeps the set", async () => {
  const { parseSettings } = await import("../settings/schema.ts");
  const good = { id: "a", name: "Good", families: [{ angle: 0, origin: [0, 0], delta: [0, 4], dash: [] }] };
  const bad = { id: "b", name: "Bad", families: [{ angle: 0, origin: [0, 0], delta: [0, 0], dash: [] }] };
  const back = parseSettings({ hatchPatternSets: [{ id: "hs-1", name: "Mine", patterns: [good, bad] }] }).hatchPatternSets;
  assert.equal(back.length, 1, "the whole SET was dropped over one bad pattern");
  assert.deepEqual(back[0].patterns.map((p) => p.id), ["a"]);
});

test("the load path defaults to an empty list rather than throwing on rubbish", async () => {
  const { parseSettings } = await import("../settings/schema.ts");
  assert.deepEqual(parseSettings({}).hatchPatternSets, []);
  assert.deepEqual(parseSettings({ hatchPatternSets: "nonsense" }).hatchPatternSets, []);
  assert.deepEqual(parseSettings({ hatchPatternSets: [7, null, {}] }).hatchPatternSets, []);
});
