/**
 * **Custom colour palettes — saved sets of markup colours.**
 *
 * ## ⚠⚠ WHAT THE SPEC ACTUALLY SAYS, AND WHAT IT DOES NOT
 *
 * `Feature_list.md` is the *what* authority for this repo, and **it does not
 * contain the word "palette" anywhere** (measured 2026-09-20 over all 2,094
 * lines). What it specifies under the same panel is two other things:
 *
 * - §725 *"custom line styles … a line style editor allowing you to create your
 *   own line styles … can contain multiple lines, text and vector content …
 *   collected in sets"*
 * - §796 *"a hatch pattern editor allowing users to create their own patterns …
 *   AutoCAD patterns (.pat files) may be imported … collected in sets"*
 *
 * **Colour palettes come from `ROADMAP.md` row 18 and from the panel register's
 * own `reason` line, not from `Feature_list.md`.** That matters for scope: this
 * module implements the one of the three things that has no spec section behind
 * it. ▶ **The two that DO have one are now built** — `lineStyleSets.ts` (§725)
 * and `hatchSets.ts` + `patFile.ts` (§796), 2026-09-20 — and all three share
 * `sets.ts`'s list rules. ⚠ One clause of each section remains: applying a
 * custom line-style or hatch pattern to a markup is not built. `sourceHygiene.test.ts` holds
 * that claim with a probe that fires the day it ships.
 *
 * ⚠ Recording the absence rather than inventing a spec for it: this repo shipped
 * "Flag" as complete from a one-line ROADMAP entry while `Feature_list.md`
 * §1554-1625 specified about twice as much. A ROADMAP line is a pointer, never a
 * scope.
 *
 * ## ⚠⚠ THE BUILT-IN PALETTES ARE A STARTING POINT, NOT A SPECIFIED SET
 *
 * Nothing in `Feature_list.md` or `spec_hard.md` names a single colour. These
 * three exist because a palette panel that is empty on first run cannot show
 * what a palette IS — the same argument `settings/schema.ts` makes for
 * `bookmarkStructures` (*"usable before anyone has authored anything"*) — and
 * they are **read-only** so no user edit is ever silently lost to a future
 * change of this table. ⚠ Do not read them as a claim about what AEC review
 * colours ought to be.
 *
 * ## ⚠ PURE ON PURPOSE — NO STORE, NO REACT
 *
 * Every function here takes the palette list and returns a new one. The
 * settings store is called by the panel. That is what makes the rules below
 * unit-testable and mutation-provable at all; a module that reached into
 * Zustand could only be tested by rendering.
 */

import { cleanSetName, deleteSet, editableSet, isBuiltinId, newSetId, renameSet } from "./setRules";

/** A saved set of colours. `colors` are normalised `#rrggbb`, lower-case. */
export interface ColorPalette {
  id: string;
  name: string;
  colors: string[];
}

/**
 * The cap on one palette.
 *
 * ⚠ Not a taste decision: `settings/schema.ts` slices to this on load, so a
 * hand-edited settings file cannot make the panel render an unbounded grid.
 * Both sides read THIS constant — a second literal in the schema is the
 * duplicated-rule shape CLAUDE.md records three instances of.
 */
export const MAX_PALETTE_COLORS = 48;

/** ⚠ Six digits, lower-case, `#`-prefixed. The one spelling anything stores. */
export const HEX6 = /^#[0-9a-f]{6}$/;

/**
 * ⚠ Read-only starting points — see the header. Their ids are prefixed so
 * {@link isBuiltinPalette} is a string test rather than a second list to keep in
 * step with this one.
 */
export const BUILTIN_PALETTES: readonly ColorPalette[] = [
  {
    id: "builtin:review",
    name: "Markup review",
    colors: ["#e53935", "#fb8c00", "#fdd835", "#43a047", "#1e88e5", "#8e24aa"],
  },
  {
    id: "builtin:takeoff",
    name: "Trade takeoff",
    colors: ["#c62828", "#ef6c00", "#2e7d32", "#0277bd", "#4527a0", "#00838f", "#5d4037"],
  },
  {
    id: "builtin:print",
    name: "Print greys",
    colors: ["#000000", "#404040", "#7f7f7f", "#bfbfbf", "#ffffff"],
  },
];

/** Is this one of the read-only palettes? ⚠ A prefix test, not a second list. */
export const isBuiltinPalette = (id: string): boolean => isBuiltinId(id);

/**
 * Normalise a colour to `#rrggbb`, or `null` if it is not one.
 *
 * ⚠⚠ **Three-digit form expands, because `<input type="color">` is not the only
 * source.** A user pasting `#f00` and a settings file written by hand both reach
 * here, and storing two spellings of red would make the dedupe in
 * {@link addPaletteColor} miss.
 * ⚠ Lower-cased, for the same reason: `#FF0000` and `#ff0000` are one colour.
 */
export function normalizeHex(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim().toLowerCase();
  if (HEX6.test(s)) return s;
  const m = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(s);
  return m ? `#${m[1]}${m[1]}${m[2]}${m[2]}${m[3]}${m[3]}` : null;
}

/**
 * A palette id that no existing palette holds.
 *
 * ⚠ Counter-based rather than random — see {@link newSetId}, which now holds
 * the rule for all three of the panel's collections.
 */
export function newPaletteId(existing: readonly ColorPalette[]): string {
  return newSetId(existing, "pal");
}

/** Trim and bound a palette name. ⚠ Empty falls back — a nameless row is unclickable prose. */
export function cleanPaletteName(name: string, fallback = "Palette"): string {
  return cleanSetName(name, fallback);
}

/**
 * Append a new, empty palette.
 *
 * ⚠ Empty and not seeded with a colour: the next thing the user does is add one,
 * and a phantom first swatch they did not choose is a value they have to notice
 * and delete.
 */
export function createPalette(list: readonly ColorPalette[], name: string): ColorPalette[] {
  return [...list, { id: newPaletteId(list), name: cleanPaletteName(name), colors: [] }];
}

/**
 * ⚠⚠ **Every mutator below is a NO-OP on a built-in id, and that is the guard,
 * not a convenience.** `BUILTIN_PALETTES` is a module constant: a mutator that
 * "worked" on one would edit a frozen table for the session and lose the change
 * on reload, which is worse than refusing. The panel also hides the controls —
 * two doors, because hiding a control is not a rule.
 *
 * ⚠ The rule itself now lives in `sets.ts` as {@link editableSet}, because §725
 * and §796 need exactly the same one and a third copy is how the first goes
 * wrong. This alias is kept so the reasoning above stays where the mutators are.
 */
const editable = (list: readonly ColorPalette[], id: string): boolean => editableSet(list, id);

export function renamePalette(list: readonly ColorPalette[], id: string, name: string): ColorPalette[] {
  return renameSet(list, id, name);
}

export function deletePalette(list: readonly ColorPalette[], id: string): ColorPalette[] {
  return deleteSet(list, id);
}

/**
 * Add a colour to a palette.
 *
 * ⚠ Silently ignores a colour the palette already holds — adding red twice is
 * not an error the user needs told about, and two identical swatches are a
 * control that cannot be told apart.
 * ⚠ And refuses past {@link MAX_PALETTE_COLORS} rather than dropping the oldest:
 * evicting a colour somebody saved is a loss they would not see.
 */
export function addPaletteColor(list: readonly ColorPalette[], id: string, hex: unknown): ColorPalette[] {
  const c = normalizeHex(hex);
  if (c === null || !editable(list, id)) return [...list];
  return list.map((p) =>
    p.id === id && !p.colors.includes(c) && p.colors.length < MAX_PALETTE_COLORS
      ? { ...p, colors: [...p.colors, c] }
      : p,
  );
}

/** Remove one colour by its value. ⚠ By VALUE, not index: the grid is rebuilt on
 *  every render and an index captured in a closure can name a different swatch. */
export function removePaletteColor(list: readonly ColorPalette[], id: string, hex: unknown): ColorPalette[] {
  const c = normalizeHex(hex);
  if (c === null || !editable(list, id)) return [...list];
  return list.map((p) => (p.id === id ? { ...p, colors: p.colors.filter((x) => x !== c) } : p));
}

/** Built-ins first, then the user's, in authored order — what the panel renders. */
export function allPalettes(user: readonly ColorPalette[]): ColorPalette[] {
  return [...BUILTIN_PALETTES, ...user];
}
