/**
 * **The set-list rules the Palettes panel's three collections share.**
 *
 * ⚠⚠ **NAMED `setRules.ts`, NOT `sets.ts`, AND THE REASON IS MEASURED.** It was
 * `sets.ts` for an hour, and `pathCitations.test.ts` went red: `src/engine/sets/`
 * (document SETS, an unrelated feature) already owns that basename, and this
 * repo's `file:line` pins resolve by basename — *"2 pins resolve to no unique
 * file in the tree"* became 4, breaking two citations in `sourceHygiene.test.ts`
 * that had nothing to do with this work. A basename is an identifier here.
 *
 * ## ⚠⚠ WHY THIS FILE EXISTS: THE THIRD COPY IS HOW THE FIRST ONE GOES WRONG
 *
 * `Feature_list.md` says *"collected in sets"* twice — §725 for line styles and
 * §796 for hatch patterns — and `palettes.ts` had already written the same five
 * rules for colours: a fresh id that nothing holds, a trimmed and bounded name,
 * a built-in that refuses every mutator, rename, delete. Writing them a second
 * and third time would be the shape CLAUDE.md records three same-day instances
 * of (*"when a rule is duplicated, COUNT the copies before fixing one — there
 * are always more than the two you can see"*), and the copies there were found
 * only when the last one broke something.
 *
 * ⚠ `palettes.ts` keeps its own names (`newPaletteId`, `cleanPaletteName`,
 * `renamePalette`, …) and is implemented over this. Its exported behaviour is
 * unchanged — the tests written against it in `9a728458` pass untouched, which
 * is the only reason a refactor beneath a shipped feature is safe to make.
 *
 * ## ⚠ THE BUILT-IN PREFIX IS A STRING TEST, NOT A SECOND LIST
 *
 * `builtin:` is checked with `startsWith`, so a table of built-ins is never
 * duplicated as a list of ids that has to be kept in step with it.
 */

/** Anything the panel lists as a named set. */
export interface NamedSet {
  id: string;
  name: string;
}

const BUILTIN_PREFIX = "builtin:";

/** Is this a read-only, engine-owned set? ⚠ A prefix test, not a second list. */
export const isBuiltinId = (id: string): boolean => id.startsWith(BUILTIN_PREFIX);

/**
 * An id under `prefix` that nothing in `existing` holds.
 *
 * ⚠ Counter-based rather than random: a deterministic id is what lets a probe
 * and a test name the thing they just created. Collisions are excluded by
 * checking, not assumed away.
 */
export function newSetId(existing: readonly { id: string }[], prefix: string): string {
  const taken = new Set(existing.map((p) => p.id));
  for (let n = 1; ; n++) {
    const id = `${prefix}-${n}`;
    if (!taken.has(id)) return id;
  }
}

/** The longest a set or member name may be. ⚠ Read by the schema too. */
export const MAX_SET_NAME = 60;

/** Trim and bound a name. ⚠ Empty falls back — a nameless row is unclickable prose. */
export function cleanSetName(name: unknown, fallback: string): string {
  const s = (typeof name === "string" ? name : "").trim().slice(0, MAX_SET_NAME);
  return s.length ? s : fallback;
}

/**
 * ⚠⚠ **Every mutator is a NO-OP on a built-in id, and that is the guard, not a
 * convenience.** A built-in table is a module constant: a mutator that "worked"
 * on one would edit a frozen table for the session and lose the change on
 * reload, which is worse than refusing. The panel also hides the controls — two
 * doors, because hiding a control is not a rule.
 */
export const editableSet = (list: readonly NamedSet[], id: string): boolean =>
  !isBuiltinId(id) && list.some((p) => p.id === id);

export function renameSet<T extends NamedSet>(list: readonly T[], id: string, name: unknown): T[] {
  if (!editableSet(list, id)) return [...list];
  return list.map((p) => (p.id === id ? { ...p, name: cleanSetName(name, p.name) } : p));
}

export function deleteSet<T extends NamedSet>(list: readonly T[], id: string): T[] {
  if (!editableSet(list, id)) return [...list];
  return list.filter((p) => p.id !== id);
}

/**
 * Replace one set in the list, if it is editable.
 *
 * ⚠ The one door every member-level mutator below goes through — adding a style
 * to a set, removing a pattern, editing an element. Each of those otherwise
 * repeats the built-in guard and the `map` in its own body, which is the same
 * duplication this file exists to stop, one level down.
 */
export function updateSet<T extends NamedSet>(list: readonly T[], id: string, fn: (s: T) => T): T[] {
  if (!editableSet(list, id)) return [...list];
  return list.map((p) => (p.id === id ? fn(p) : p));
}

/**
 * A finite number in `[min, max]`, or `null`.
 *
 * ⚠⚠ **`parseFloat` is NOT usable for this and that is the whole point.** It
 * reads `"1abc"` as `1` and `".5.5"` as `0.5` — a silent partial parse, which is
 * `precisionInput.ts`'s rule (*"a mis-parse is silent and it draws"*) failing in
 * the one place a drawing's geometry comes from. Everything here that turns
 * text or stored JSON into geometry goes through this.
 */
export function finiteIn(v: unknown, min: number, max: number): number | null {
  const n = typeof v === "number" ? v : NaN;
  return Number.isFinite(n) && n >= min && n <= max ? n : null;
}

/**
 * A number written as TEXT, matched WHOLE — or `null`.
 *
 * ## ⚠⚠⚠ `parseFloat` IS A SILENT PREFIX PARSE AND MUST NOT BE USED FOR GEOMETRY
 *
 * It reads `"1abc"` as `1`, `"1,5"` as `1` and `".5.5"` as `0.5`, taking what it
 * understands and discarding the rest without a word. Everything reached from
 * here — a `.pat` field, a dash length typed into the editor, a vector point —
 * is geometry that ends up on a drawing, so a prefix parse is a line drawn from
 * numbers nobody wrote. `precisionInput.ts`: *"a mis-parse is silent and it
 * draws"*.
 *
 * ⚠ A leading `+`, a bare `.5`, a trailing `1.` and an exponent are accepted,
 * because those are real spellings in real files and refusing something we CAN
 * read is its own kind of wrong.
 *
 * ⚠⚠ **This is the ONE spelling of that rule.** `patFile.ts`'s `patNumber` is
 * this function under the name its format uses, not a second regex — the
 * duplicated-rule shape CLAUDE.md records three same-day instances of, where
 * each copy was found only when the last one broke something.
 */
export function strictNumber(field: string): number | null {
  const s = field.trim();
  if (!/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/**
 * A whitespace- or comma-separated list of numbers, every one of which must
 * parse and lie in range — or `null` for the WHOLE list.
 *
 * ⚠ All-or-nothing, like everything else here: a list that drops the field it
 * could not read gives a dash pattern with a missing gap, which draws and is
 * wrong. ⚠ An empty string is an empty list, which is a legitimate value (a
 * solid line); a caller that needs at least one entry checks the length.
 */
export function parseNumberList(text: string, min: number, max: number, maxItems: number): number[] | null {
  const parts = String(text ?? "")
    .split(/[\s,]+/)
    .filter((p) => p.length > 0);
  if (parts.length > maxItems) return null;
  const out: number[] = [];
  for (const p of parts) {
    const n = strictNumber(p);
    if (n === null || n < min || n > max) return null;
    out.push(n);
  }
  return out;
}
