import test from "node:test";
import assert from "node:assert/strict";
import {
  BUILTIN_PALETTES,
  MAX_PALETTE_COLORS,
  addPaletteColor,
  allPalettes,
  cleanPaletteName,
  createPalette,
  deletePalette,
  isBuiltinPalette,
  newPaletteId,
  normalizeHex,
  removePaletteColor,
  renamePalette,
  type ColorPalette,
} from "./palettes.ts";

/**
 * ⚠⚠ **SIZE FIRST.** Every assertion below operates on a list, and a list that
 * is empty makes a `.every()` and a `.filter().length === 0` pass over nothing.
 * CLAUDE.md records two vacuous passes found in one day, both written by
 * somebody being careful.
 */
test("⚠⚠ the population is real — the built-in table is not empty", () => {
  assert.ok(BUILTIN_PALETTES.length >= 3, `only ${BUILTIN_PALETTES.length} built-in palettes`);
  assert.ok(
    BUILTIN_PALETTES.every((p) => p.colors.length > 0),
    "a built-in palette with no colours renders as a heading and nothing else",
  );
});

test("every built-in colour is already normalised — the panel never re-spells a stored value", () => {
  const bad: string[] = [];
  for (const p of BUILTIN_PALETTES) for (const c of p.colors) if (normalizeHex(c) !== c) bad.push(`${p.id}:${c}`);
  assert.deepEqual(bad, [], `built-in colours that are not #rrggbb lower-case: ${bad.join(", ")}`);
});

test("⚠ built-in ids are recognised, and a user id is not", () => {
  for (const p of BUILTIN_PALETTES) assert.ok(isBuiltinPalette(p.id), `${p.id} is not recognised as built-in`);
  assert.equal(isBuiltinPalette("pal-1"), false);
  // The control: a name that merely CONTAINS the prefix is not a built-in.
  assert.equal(isBuiltinPalette("my builtin:review"), false);
});

test("normalizeHex: expands 3-digit, lower-cases, trims, and refuses everything else", () => {
  assert.equal(normalizeHex("#F00"), "#ff0000");
  assert.equal(normalizeHex("  #AbCdEf "), "#abcdef");
  assert.equal(normalizeHex("#abcdef"), "#abcdef");
  for (const junk of ["", "red", "#12345", "#1234567", "1e88e5", null, undefined, 16, {}]) {
    assert.equal(normalizeHex(junk), null, `accepted ${JSON.stringify(junk)}`);
  }
});

test("⚠ the SAME colour in two spellings is one colour — otherwise dedupe misses", () => {
  let list = createPalette([], "Mine");
  const id = list[0].id;
  list = addPaletteColor(list, id, "#F00");
  list = addPaletteColor(list, id, "#ff0000");
  list = addPaletteColor(list, id, "  #Ff0000  ");
  assert.deepEqual(list[0].colors, ["#ff0000"]);
});

test("newPaletteId avoids every id already taken, including gaps", () => {
  assert.equal(newPaletteId([]), "pal-1");
  const mk = (id: string): ColorPalette => ({ id, name: id, colors: [] });
  assert.equal(newPaletteId([mk("pal-1"), mk("pal-3")]), "pal-2");
  assert.equal(newPaletteId([mk("pal-1"), mk("pal-2")]), "pal-3");
});

test("cleanPaletteName trims, bounds and refuses to produce an empty name", () => {
  assert.equal(cleanPaletteName("  Takeoff  "), "Takeoff");
  assert.equal(cleanPaletteName("   "), "Palette");
  assert.equal(cleanPaletteName("", "Keep me"), "Keep me");
  assert.equal(cleanPaletteName("x".repeat(200)).length, 60);
});

test("create / rename / delete round-trip on a user palette", () => {
  let list = createPalette([], "Trades");
  assert.equal(list.length, 1);
  assert.deepEqual(list[0].colors, [], "a new palette is empty — no phantom first swatch");
  const id = list[0].id;
  list = renamePalette(list, id, "  Trades v2 ");
  assert.equal(list[0].name, "Trades v2");
  list = deletePalette(list, id);
  assert.deepEqual(list, []);
});

/**
 * ⚠⚠ **THE GUARD THIS FILE EXISTS FOR.** `BUILTIN_PALETTES` is a module
 * constant. A mutator that appeared to work on one would edit a table that is
 * re-created from source on every load, so the change would vanish silently —
 * which is worse than refusing. The panel also hides the controls; that is a
 * second door, not this rule.
 */
test("⚠⚠ every mutator REFUSES a built-in palette, and none of them mutate in place", () => {
  const before = JSON.stringify(BUILTIN_PALETTES);
  const list = allPalettes([]);
  const id = BUILTIN_PALETTES[0].id;
  assert.deepEqual(renamePalette(list, id, "Hijacked"), list, "rename touched a built-in");
  assert.deepEqual(deletePalette(list, id), list, "delete removed a built-in");
  assert.deepEqual(addPaletteColor(list, id, "#123456"), list, "a colour was added to a built-in");
  assert.deepEqual(removePaletteColor(list, id, BUILTIN_PALETTES[0].colors[0]), list, "a built-in colour was removed");
  assert.equal(JSON.stringify(BUILTIN_PALETTES), before, "⚠⚠ the built-in table itself was mutated");
});

test("⚠ a mutator naming a palette that does not exist changes nothing and still returns a NEW array", () => {
  const list = createPalette([], "Mine");
  for (const next of [
    renamePalette(list, "pal-99", "x"),
    deletePalette(list, "pal-99"),
    addPaletteColor(list, "pal-99", "#123456"),
    removePaletteColor(list, "pal-99", "#123456"),
  ]) {
    assert.deepEqual(next, list, "an unknown id changed the list");
    assert.notEqual(next, list, "returned the SAME array — a store that compares by identity would not repaint");
  }
});

test("addPaletteColor refuses junk without disturbing the palette", () => {
  const list = createPalette([], "Mine");
  const id = list[0].id;
  assert.deepEqual(addPaletteColor(list, id, "not a colour")[0].colors, []);
  assert.deepEqual(addPaletteColor(list, id, null)[0].colors, []);
});

test("⚠ the cap REFUSES rather than evicting — a saved colour is never dropped silently", () => {
  let list = createPalette([], "Big");
  const id = list[0].id;
  // ⚠ Distinct colours, so nothing is lost to the dedupe instead of the cap and
  // the two rules cannot be confused for each other.
  for (let i = 0; i < MAX_PALETTE_COLORS + 5; i++) {
    list = addPaletteColor(list, id, `#${i.toString(16).padStart(6, "0")}`);
  }
  assert.equal(list[0].colors.length, MAX_PALETTE_COLORS);
  assert.equal(list[0].colors[0], "#000000", "the FIRST colour was evicted — the cap is dropping, not refusing");
});

test("removePaletteColor removes by VALUE and tolerates a colour that is not there", () => {
  let list = createPalette([], "Mine");
  const id = list[0].id;
  for (const c of ["#111111", "#222222", "#333333"]) list = addPaletteColor(list, id, c);
  list = removePaletteColor(list, id, "#222222");
  assert.deepEqual(list[0].colors, ["#111111", "#333333"]);
  list = removePaletteColor(list, id, "#999999");
  assert.deepEqual(list[0].colors, ["#111111", "#333333"]);
});

test("allPalettes puts the built-ins first and keeps the user's authored order", () => {
  const user = [
    { id: "pal-1", name: "A", colors: ["#111111"] },
    { id: "pal-2", name: "B", colors: ["#222222"] },
  ];
  const all = allPalettes(user);
  assert.equal(all.length, BUILTIN_PALETTES.length + 2);
  assert.deepEqual(all.slice(0, BUILTIN_PALETTES.length).map((p) => p.id), BUILTIN_PALETTES.map((p) => p.id));
  assert.deepEqual(all.slice(BUILTIN_PALETTES.length).map((p) => p.id), ["pal-1", "pal-2"]);
});

/**
 * ## ⚠⚠⚠ THIS BLOCK CLOSES A MEASURED SURVIVOR, NOT A HYPOTHETICAL ONE
 *
 * Measured 2026-09-20. `settings/schema.ts`'s palette entry was mutated so that
 * every SAVED palette fails to parse and `survivors()` drops it — proved to
 * reach the path (`parseSettings({colorPalettes:[{…}]})` returned `[]`) — and
 * **the whole gate stayed green**: 4,793 unit tests passed and
 * `probe-palettes.mjs` passed 34/34.
 *
 * ⚠ Both instruments were pointed the same way, which is the shape CLAUDE.md
 * records: the store's `update()` never goes through the schema, so the panel
 * and the probe both read live in-session state. **Nothing anywhere asked what
 * a palette looks like after a RELOAD** — and a palette the user saves and
 * loses on restart is the whole feature failing, silently, with every gate
 * green.
 *
 * ▶ These three read the LOAD path, which is the only thing that can see it.
 */
test("⚠⚠⚠ a saved palette SURVIVES the load path — the store's update() never goes through the schema", async () => {
  const { parseSettings } = await import("../settings/schema.ts");
  const saved = { id: "pal-1", name: "Probe set", colors: ["#123456", "#abcdef"] };
  const back = parseSettings({ colorPalettes: [saved] }).colorPalettes;
  assert.deepEqual(back, [saved], "a palette written to settings did not come back — it is lost on restart");
});

test("⚠ one bad colour costs the COLOUR, never the palette — `survivors()` drops a whole entry", () => {
  // The reason `colors` filters instead of validating: a strict schema would let
  // one hand-edited typo delete a set somebody authored.
  return import("../settings/schema.ts").then(({ parseSettings }) => {
    const back = parseSettings({
      colorPalettes: [{ id: "pal-1", name: "Mine", colors: ["#123456", "nonsense", 7, null, "#ABCDEF"] }],
    }).colorPalettes;
    assert.equal(back.length, 1, "the palette was dropped over a bad colour");
    // ⚠ `#ABCDEF` is NOT kept: the stored spelling is lower-case, and the load
    // path filters rather than normalising. The panel only ever writes the
    // normalised form, so this is a hand-edited file degrading, not a round trip.
    assert.deepEqual(back[0].colors, ["#123456"]);
  });
});

test("⚠ the load path bounds a hand-edited file to the same cap the adder refuses past", async () => {
  const { parseSettings } = await import("../settings/schema.ts");
  const colors = Array.from({ length: MAX_PALETTE_COLORS + 20 }, (_, i) => `#${i.toString(16).padStart(6, "0")}`);
  const back = parseSettings({ colorPalettes: [{ id: "pal-1", name: "Huge", colors }] }).colorPalettes;
  assert.equal(back[0].colors.length, MAX_PALETTE_COLORS);
});
