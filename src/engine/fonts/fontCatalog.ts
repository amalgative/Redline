/**
 * `spec.md` §62.1-§62.2 — the computer's faces, as the picker and the export ask
 * about them: which FAMILIES there are, which styles each really has, and which
 * face draws a family bold or italic.
 */

/** One installed face, from either source (desktop list or Local Font Access). */
export interface CatalogFace {
  family: string;
  postScriptName: string;
  /** CSS weight, 1-1000. */
  weight: number;
  italic: boolean;
}

export interface FontFamilyEntry {
  name: string;
  /** §62.2 — a toggle is enabled only when the family HAS that face. */
  hasBold: boolean;
  hasItalic: boolean;
  hasBoldItalic: boolean;
}

/** At or above this a face counts as bold — CSS's own threshold for `bolder`. */
export const BOLD_WEIGHT = 600;

/**
 * The six names the picker offered before §62, first when installed (§62.2).
 * ⚠ Kept in this order because documents already use them, and a picker that
 * buried "Helvetica" among nine hundred families would read as losing it.
 */
export const DEFAULT_FAMILIES = ["Helvetica", "Arial", "Times New Roman", "Courier New", "Georgia", "Verdana"];

const norm = (s: string) => s.trim().toLowerCase();

/**
 * §62.3 — where a character a markup's own font lacks is borrowed from, broadest
 * coverage first, across the three platforms (a family not installed is skipped).
 * ⚠ A preference, not a measurement of what each OS's canvas picks: the screen's
 * fallback is the browser's own and is not observable from here.
 */
export const FALLBACK_FAMILIES = [
  "Arial Unicode MS",
  "Segoe UI Symbol",
  "Segoe UI",
  "Cambria Math",
  "Noto Sans",
  "Noto Sans Symbols",
  "Noto Sans Symbols 2",
  // ⚠ Fedora (Linux session, 2026-09-17, walking this chain over `fonts.rs`'s own
  // enumeration): only Noto Sans, Symbols and Symbols 2 above are installed. → comes
  // from Symbols, ✓ and ☃ from Symbols 2 — NOT the fonts their Unicode blocks
  // suggest — and ∑ from none of them. Math is here for ∑ and the other operators.
  // ⚠ Donors are a property of each font's charset on each host; never predict one
  // from the block a character lives in.
  "Noto Sans Math",
  "DejaVu Sans",
  "Apple Symbols",
  "Lucida Grande",
  "Arial",
  "Helvetica Neue",
];

/** The fallback families this computer has, in preference order. */
export function installedFallbacks(families: readonly FontFamilyEntry[]): string[] {
  const have = new Map(families.map((f) => [norm(f.name), f.name]));
  return FALLBACK_FAMILIES.flatMap((f) => (have.has(norm(f)) ? [have.get(norm(f))!] : []));
}

/**
 * §62.1 — a family the OS keeps for itself: a name starting with `.` (`.SF NS`,
 * `.New York`, `.LastResort`; macOS has ~90, measured 2026-09-30). Font menus hide
 * them and WebKit refuses the name in CSS, so one picked here drew in the fallback
 * font. ⚠ The desktop list is filtered in Rust (`src-tauri/src/fonts.rs`
 * `is_private_family`, which also keeps their files unreadable); this copy is the
 * web preview's, since a `.rs` and a `.ts` cannot share one.
 */
export function isPrivateFamily(family: string): boolean {
  return family.startsWith(".");
}

/** One row per family, alphabetical; the defaults that are installed come first. */
export function familiesOf(faces: readonly CatalogFace[]): FontFamilyEntry[] {
  const by = new Map<string, { name: string; faces: CatalogFace[] }>();
  for (const f of faces) {
    const k = norm(f.family);
    if (!k) continue;
    const e = by.get(k) ?? { name: f.family.trim(), faces: [] };
    e.faces.push(f);
    by.set(k, e);
  }
  const entries = [...by.values()].map(({ name, faces: fs }) => ({
    name,
    hasBold: fs.some((f) => f.weight >= BOLD_WEIGHT && !f.italic),
    hasItalic: fs.some((f) => f.weight < BOLD_WEIGHT && f.italic),
    hasBoldItalic: fs.some((f) => f.weight >= BOLD_WEIGHT && f.italic),
  }));
  const rank = (n: string) => {
    const i = DEFAULT_FAMILIES.findIndex((d) => norm(d) === norm(n));
    return i < 0 ? DEFAULT_FAMILIES.length : i;
  };
  return entries.sort((a, b) => rank(a.name) - rank(b.name) || a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
}

/**
 * §62.2 — whether the Bold and Italic toggles can be pressed for this family.
 *
 * ⚠⚠ **A toggle that is ON stays enabled**, so a style set before (or on another
 * computer) can always be turned OFF. Disabling it would trap the markup in a
 * style its family cannot draw.
 * ⚠ With no list (still loading, web preview without permission) or a family this
 * computer lacks (§62.4), NOTHING is known — both stay enabled, and export reports
 * whatever falls back.
 */
export function styleToggles(
  families: readonly FontFamilyEntry[] | null,
  family: string,
  bold: boolean,
  italic: boolean,
): { bold: boolean; italic: boolean } {
  const f = families?.find((e) => norm(e.name) === norm(family));
  if (!f) return { bold: true, italic: true };
  return {
    bold: bold || (italic ? f.hasBoldItalic : f.hasBold),
    italic: italic || (bold ? f.hasBoldItalic : f.hasItalic),
  };
}

/** The picker's filter: every word typed must appear in the name, in any order. */
export function filterFamilies(families: readonly FontFamilyEntry[], query: string): FontFamilyEntry[] {
  const words = norm(query).split(/\s+/).filter(Boolean);
  if (!words.length) return [...families];
  return families.filter((f) => words.every((w) => norm(f.name).includes(w)));
}

/**
 * The face that draws `family` at this weight and slant — or null when the family
 * has no such face (§62.2 disables that toggle; §62.3 falls back).
 *
 * ⚠⚠ **Null, never the nearest other slant or weight class.** Handing back the
 * regular face for a bold request would export regular text for a markup the user
 * sees as bold — a quieter version of the substitution §62 removes.
 * Within the class, the weight nearest 400 (regular) or 700 (bold) wins, lighter
 * on a tie — a family with 500 and 300 draws regular at 500's neighbour, 300.
 */
export function faceFor<F extends CatalogFace>(faces: readonly F[], family: string, bold: boolean, italic: boolean): F | null {
  const k = norm(family);
  const target = bold ? 700 : 400;
  let best: F | null = null;
  for (const f of faces) {
    if (norm(f.family) !== k || f.italic !== italic || f.weight >= BOLD_WEIGHT !== bold) continue;
    if (!best) {
      best = f;
      continue;
    }
    const d = Math.abs(f.weight - target) - Math.abs(best.weight - target);
    if (d < 0 || (d === 0 && f.weight < best.weight)) best = f;
  }
  return best;
}

/**
 * A Local Font Access `style` string ("Bold Italic", "SemiBold", "Condensed Light")
 * as a CSS weight and slant — the web preview's faces carry no numeric weight.
 * ⚠ Longest names first: "SemiBold" contains "Bold", "ExtraLight" contains "Light".
 */
export function parseStyleName(style: string): { weight: number; italic: boolean } {
  const s = style.toLowerCase().replace(/[\s_-]+/g, "");
  const italic = /italic|oblique/.test(s);
  const table: [RegExp, number][] = [
    [/(extra|ultra)light/, 200],
    [/(semi|demi)bold/, 600],
    [/(extra|ultra)bold/, 800],
    [/hairline|thin/, 100],
    [/light/, 300],
    [/medium/, 500],
    [/bold/, 700],
    [/black|heavy/, 900],
  ];
  for (const [re, w] of table) if (re.test(s)) return { weight: w, italic };
  return { weight: 400, italic };
}
