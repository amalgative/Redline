import type { SetEntry } from "./sets";

/**
 * Sets Tags (Feature_list.md §1281-1301).
 *
 * A Tag is a named field a sheet carries — Sheet Number, Sheet Name, Discipline
 * — which the Set can sort, group and filter by. Some come from the file, and
 * §1296-1301 says three of them can be **extrapolated from the sheet number**
 * instead: Revision, Discipline and Sheet Type.
 *
 * That extrapolation is the only part with real logic in it, and it rests on the
 * US National CAD Standard sheet-number anatomy: `A-101` is discipline `A`,
 * sheet type `1` (plans), sheet `01`. ⚠ That convention is an ASSUMPTION —
 * written down here because a set numbered some other way will extrapolate
 * nonsense, and the user needs the option to turn it off rather than wonder why
 * every sheet says "Plans".
 */

/** §1289 — a custom tag's type. */
export type TagType = "text" | "number" | "date";

/** The tags §1287 calls "standard", i.e. offered on the Default tab. */
export type StandardTag =
  | "sheetNumber"
  | "sheetName"
  | "fileName"
  | "discipline"
  | "sheetType"
  | "revision";

export interface SetTag {
  id: string;
  name: string;
  type: TagType;
  /** Set when this is one of the standard tags, which have derived values. */
  standard?: StandardTag;
}

export interface TagOptions {
  /** §1293 — order is the display order, changed by dragging. */
  tags: SetTag[];
  /** §1296-1301 — extrapolate from the Sheet Number. */
  autoRevision: boolean;
  autoDiscipline: boolean;
  autoSheetType: boolean;
  /** Per-sheet overrides, keyed as `path#page` then tag id. */
  values: Record<string, Record<string, string>>;
}

export const STANDARD_TAGS: Record<StandardTag, { name: string; type: TagType }> = {
  sheetNumber: { name: "Sheet Number", type: "text" },
  sheetName: { name: "Sheet Name", type: "text" },
  fileName: { name: "File Name", type: "text" },
  discipline: { name: "Discipline", type: "text" },
  sheetType: { name: "Sheet Type", type: "text" },
  revision: { name: "Revision", type: "text" },
};

const std = (s: StandardTag): SetTag => ({ id: s, name: STANDARD_TAGS[s].name, type: STANDARD_TAGS[s].type, standard: s });

export const DEFAULT_TAG_OPTIONS: TagOptions = {
  /**
   * ⚠ Empty by default, deliberately. §1282 says tags are "added or removed, as
   * desired", and the Set row ALREADY shows the file name and page label via
   * `SetShowOptions` — seeding Sheet Number and File Name here printed both of
   * them twice on every row, which is what the first live check showed. The
   * auto options add exactly the tags they need (§1299), so the useful path
   * still needs no setup.
   */
  tags: [],
  autoRevision: false,
  autoDiscipline: false,
  autoSheetType: false,
  values: {},
};

export const tagKey = (e: SetEntry): string => `${e.path ?? e.fileName}#${e.pageIndex}`;

/**
 * The sheet-type digits of the US National CAD Standard.
 *
 * ⚠ A convention, not a law. It is the one an AEC set almost always follows,
 * and naming the digits is far more useful than showing a bare "3" — but a set
 * numbered differently will read wrong, which is why the extrapolation is
 * opt-in per §1296.
 */
export const SHEET_TYPES: Record<string, string> = {
  "0": "General",
  "1": "Plans",
  "2": "Elevations",
  "3": "Sections",
  "4": "Large-scale views",
  "5": "Details",
  "6": "Schedules and diagrams",
  "7": "User defined",
  "8": "User defined",
  "9": "3D representations",
};

/**
 * Split a sheet number into its parts.
 *
 * `A-101` → discipline `A`, type `1`. `AV-201` → `AV`, `2`. A number that
 * doesn't fit the convention yields nothing rather than a guess.
 */
export function parseSheetNumber(sheet: string): { discipline: string; sheetType: string } | null {
  const m = /^\s*([A-Za-z]{1,2})\s*[-_. ]?\s*(\d)/.exec(sheet ?? "");
  if (!m) return null;
  return { discipline: m[1].toUpperCase(), sheetType: m[2] };
}

/**
 * §1296 — "If the drawing's sheet number already exists within the Set, app
 * assumes it is the NEXT REVISION of that sheet."
 *
 * So a revision number is a sheet's position among the entries sharing its sheet
 * number, in the Set's own order: the first occurrence is revision 1, the next 2.
 *
 * ⚠ Position, not a number parsed from anywhere. That is what the spec says and
 * it is the only thing that works when the revision isn't written down — which
 * is the case this option exists for.
 */
export function revisionOf(entry: SetEntry, entries: readonly SetEntry[]): string {
  const sheet = (entry.pageLabel ?? "").trim().toUpperCase();
  if (!sheet) return "";
  let n = 0;
  for (const e of entries) {
    if ((e.pageLabel ?? "").trim().toUpperCase() !== sheet) continue;
    n++;
    if (e === entry) return String(n);
  }
  return "";
}

/**
 * Every tag's value for one sheet.
 *
 * A per-sheet override always wins: a tag the user typed is data, and
 * recomputing over it would make the field unusable.
 */
export function tagValues(
  entry: SetEntry,
  opts: TagOptions,
  entries: readonly SetEntry[],
): Record<string, string> {
  const overrides = opts.values[tagKey(entry)] ?? {};
  const sheet = (entry.pageLabel ?? "").trim();
  const parsed = parseSheetNumber(sheet);
  const out: Record<string, string> = {};

  for (const tag of opts.tags) {
    if (overrides[tag.id] !== undefined) {
      out[tag.id] = overrides[tag.id];
      continue;
    }
    switch (tag.standard) {
      case "sheetNumber":
        out[tag.id] = sheet;
        break;
      case "sheetName":
        out[tag.id] = entry.sheetName ?? "";
        break;
      case "fileName":
        out[tag.id] = entry.fileName ?? "";
        break;
      case "discipline":
        out[tag.id] = opts.autoDiscipline ? parsed?.discipline ?? "" : "";
        break;
      case "sheetType":
        out[tag.id] = opts.autoSheetType
          ? parsed
            ? SHEET_TYPES[parsed.sheetType] ?? ""
            : ""
          : "";
        break;
      case "revision":
        out[tag.id] = opts.autoRevision ? revisionOf(entry, entries) : "";
        break;
      default:
        // A custom tag has no derived value — it is whatever the user typed.
        out[tag.id] = "";
    }
  }
  return out;
}

const has = (opts: TagOptions, s: StandardTag) => opts.tags.some((t) => t.standard === s);

/**
 * §1296-1301: "This option is only available when the Sheet Number and X tags
 * are enabled. **If either is not currently included in the list of tags being
 * used, enabling this option adds it automatically.**"
 *
 * ⚠ That second sentence is the whole reason this is a function rather than a
 * checkbox bound straight to a boolean. Without it, switching the option on does
 * nothing visible — the tag it populates isn't in the list — and the user
 * concludes the feature is broken.
 */
export function enableAuto(
  opts: TagOptions,
  which: "revision" | "discipline" | "sheetType",
  on: boolean,
): TagOptions {
  const next: TagOptions = { ...opts, tags: [...opts.tags] };
  if (which === "revision") next.autoRevision = on;
  if (which === "discipline") next.autoDiscipline = on;
  if (which === "sheetType") next.autoSheetType = on;
  if (!on) return next;
  for (const needed of ["sheetNumber", which] as StandardTag[]) {
    if (!has(next, needed)) next.tags.push(std(needed));
  }
  return next;
}

/** Add a tag, refusing a duplicate name — two "Discipline" columns are useless. */
export function addTag(opts: TagOptions, tag: SetTag): TagOptions {
  const name = tag.name.trim().toLowerCase();
  if (!name || opts.tags.some((t) => t.name.trim().toLowerCase() === name)) return opts;
  return { ...opts, tags: [...opts.tags, tag] };
}

export function removeTag(opts: TagOptions, id: string): TagOptions {
  const tag = opts.tags.find((t) => t.id === id);
  const next: TagOptions = { ...opts, tags: opts.tags.filter((t) => t.id !== id) };
  // Removing the tag an auto option feeds must switch that option off, or it
  // stays "on" with nowhere to put its value.
  if (tag?.standard === "revision") next.autoRevision = false;
  if (tag?.standard === "discipline") next.autoDiscipline = false;
  if (tag?.standard === "sheetType") next.autoSheetType = false;
  // Sheet Number feeds all three.
  if (tag?.standard === "sheetNumber") {
    next.autoRevision = false;
    next.autoDiscipline = false;
    next.autoSheetType = false;
  }
  return next;
}

/** §1293 — drag to reorder. */
export function moveTag(opts: TagOptions, from: number, to: number): TagOptions {
  if (from === to || from < 0 || from >= opts.tags.length) return opts;
  const tags = [...opts.tags];
  const [t] = tags.splice(from, 1);
  tags.splice(Math.max(0, Math.min(to, tags.length)), 0, t);
  return { ...opts, tags };
}
