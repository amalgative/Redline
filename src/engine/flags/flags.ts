import type { FlagMarkup, MarkupAudio, MarkupId, MarkupPhoto, MarkupVideo } from "../scene/markup";

/**
 * Flags (Feature_list.md §1554-1651). A flag is a navigation bookmark listed in
 * the Flags panel. It is NOT necessarily a markup:
 *
 * - **Linked** — backed by a `flag` markup that is visible on the sheet and in
 *   the Markups List. Its Action is fixed: jump to the markup's location.
 * - **Unlinked** — panel-only. No markup, invisible on the sheet, and its Action
 *   is user-configurable (default: jump to the page it was added on).
 *
 * Because a linked flag IS a markup, it stays owned by the scene (undo, delete,
 * move, layers all keep working unchanged) and the panel DERIVES its row from
 * the markup. Only the panel-only state — unlinked records, per-linked-flag text
 * style, and the display order across both kinds — lives in {@link DocFlags}.
 * That split means there is no flag/markup sync to keep correct.
 */

/** The six configurable Actions of an unlinked flag (§1619-1641), plus the fixed
 *  `location` action every LINKED flag has (§1615, not user-selectable). */
export type FlagActionKind =
  | "location"
  | "jumpPage"
  | "jumpPlace"
  | "jumpSpace"
  | "snapshot"
  | "hyperlink"
  | "openFile";

/** How a jump sets the zoom on arrival (§1625). */
export type FlagZoom = "inherit" | "fitPage" | "actualSize" | "fitWidth";

export interface FlagRect {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface FlagAction {
  kind: FlagActionKind;
  /** jumpPage / snapshot: the target page (0-based LOGICAL index). */
  page?: number;
  /** jumpPage: zoom on arrival. */
  zoom?: FlagZoom;
  /** snapshot: the canonical (PDF-point) rectangle on `page` to fit the view to. */
  rect?: FlagRect;
  /** jumpSpace: the Space's NAME. Deleting that Space converts this action to a
   *  Snapshot View rather than breaking it (§1634) — see engine/spaces. */
  space?: string;
  /** jumpPlace: the Place's NAME. Places join by name, not id — §1725 says
   *  moving a Place keeps links working while renaming one breaks them. */
  place?: string;
  /** hyperlink: the URL to open. */
  url?: string;
  /** openFile: the PDF to open. */
  path?: string;
}

/** Panel text style — bold/italic in the Flags panel ONLY (§1609). For a linked
 *  flag this deliberately does not touch the markup's own font. */
export interface FlagStyle {
  bold?: boolean;
  italic?: boolean;
}

/** An UNLINKED flag: the whole flag, since there is no markup behind it. */
export interface FlagRecord extends FlagStyle {
  id: string;
  title: string;
  color: string;
  /** The page it was added on — the default Action's target (§1614). */
  page: number;
  action: FlagAction;
  photos?: MarkupPhoto[];
  audioNotes?: MarkupAudio[];
  videos?: MarkupVideo[];
}

/** A document's panel-only flag state (persisted in the markups payload). */
export interface DocFlags {
  /** Unlinked flags, in creation order (display order lives in `order`). */
  unlinked: FlagRecord[];
  /** Panel text style for LINKED flags, keyed by their markup id. */
  linkedStyle: Record<MarkupId, FlagStyle>;
  /** Display order as flag KEYS (see {@link flagKey}); unknown keys are ignored
   *  and unlisted flags append in natural order, so a saved order survives new
   *  flags and deletions. */
  order: string[];
}

export const EMPTY_DOC_FLAGS: DocFlags = Object.freeze({
  unlinked: [],
  linkedStyle: {},
  order: [],
}) as DocFlags;

/** Default appearance of a new flag, before Settings ▸ flag defaults apply. */
export const FLAG_DEFAULT_COLOR = "#e53935"; // red — the other signature-tab colour is green
export const FLAG_GREEN = "#2e9e4f";

/** Stable key for a flag row, disjoint across the two kinds. */
export const flagKey = (linked: boolean, id: string): string => (linked ? `m:${id}` : `u:${id}`);

/** One row in the Flags panel — a linked and an unlinked flag flattened to the
 *  same shape so the panel, its toolbar and its dialogs handle them uniformly. */
export interface FlagView {
  key: string;
  linked: boolean;
  /** Markup id (linked) or record id (unlinked). */
  id: string;
  title: string;
  color: string;
  bold: boolean;
  italic: boolean;
  /** The page the flag lives on (linked) or targets by default (unlinked). */
  page: number;
  action: FlagAction;
  photos?: MarkupPhoto[];
  audioNotes?: MarkupAudio[];
  videos?: MarkupVideo[];
}

/** The title shown for a linked flag with no label set (§1599 gives unlinked
 *  flags the page number as their default title; an unlabelled markup follows
 *  the same idea rather than showing an empty row). */
export const untitledFlag = (page: number): string => `Page ${page + 1}`;

/** Flatten a linked flag markup into a panel row. */
function viewOfMarkup(m: FlagMarkup, style: FlagStyle | undefined): FlagView {
  return {
    key: flagKey(true, m.id),
    linked: true,
    id: m.id,
    title: m.label?.trim() || untitledFlag(m.page),
    color: m.strokeColor,
    bold: !!style?.bold,
    italic: !!style?.italic,
    page: m.page,
    // Fixed and not editable (§1615) — jump to the markup's own location.
    action: { kind: "location" },
    ...(m.photos?.length ? { photos: m.photos } : {}),
    ...(m.audioNotes?.length ? { audioNotes: m.audioNotes } : {}),
    ...(m.videos?.length ? { videos: m.videos } : {}),
  };
}

/** Flatten an unlinked record into a panel row. */
function viewOfRecord(r: FlagRecord): FlagView {
  return {
    key: flagKey(false, r.id),
    linked: false,
    id: r.id,
    title: r.title || untitledFlag(r.page),
    color: r.color,
    bold: !!r.bold,
    italic: !!r.italic,
    page: r.page,
    action: r.action,
    ...(r.photos?.length ? { photos: r.photos } : {}),
    ...(r.audioNotes?.length ? { audioNotes: r.audioNotes } : {}),
    ...(r.videos?.length ? { videos: r.videos } : {}),
  };
}

/**
 * The Flags panel list: linked flags (from the scene) + unlinked records, in the
 * saved display order. Flags absent from `order` sort naturally — by page, then
 * down-the-sheet for linked ones — and append after the ordered ones, so a
 * newly-drawn flag shows up without invalidating a hand-arranged order.
 */
export function flagViews(flags: DocFlags, markups: readonly FlagMarkup[]): FlagView[] {
  const natural: FlagView[] = [
    ...markups
      .slice()
      .sort((a, b) => a.page - b.page || b.y - a.y || a.x - b.x)
      .map((m) => viewOfMarkup(m, flags.linkedStyle[m.id])),
    ...flags.unlinked.map(viewOfRecord),
  ];
  if (!flags.order.length) return natural;
  const byKey = new Map(natural.map((v) => [v.key, v]));
  const out: FlagView[] = [];
  const seen = new Set<string>();
  for (const key of flags.order) {
    const v = byKey.get(key);
    if (v && !seen.has(key)) {
      out.push(v);
      seen.add(key);
    }
  }
  for (const v of natural) if (!seen.has(v.key)) out.push(v);
  return out;
}

/** Move `key` to sit at index `to` of the current view order (drag-reorder,
 *  §1647). Returns the full key order to persist. */
export function reorderedKeys(views: readonly FlagView[], key: string, to: number): string[] {
  const keys = views.map((v) => v.key);
  const from = keys.indexOf(key);
  if (from < 0) return keys;
  keys.splice(from, 1);
  keys.splice(Math.max(0, Math.min(keys.length, to)), 0, key);
  return keys;
}

/** A fresh unlinked flag on `page` with the given defaults (§1599). */
export function newFlagRecord(
  id: string,
  page: number,
  defaults: { color: string; bold?: boolean; italic?: boolean },
): FlagRecord {
  return {
    id,
    title: untitledFlag(page),
    color: defaults.color,
    bold: defaults.bold,
    italic: defaults.italic,
    page,
    // §1614: an unlinked flag defaults to jumping to the page it was set on.
    action: { kind: "jumpPage", page, zoom: "inherit" },
  };
}

/** Human label for an action kind (panel row hint + the Action dialog). */
export const FLAG_ACTION_LABELS: Record<FlagActionKind, string> = {
  location: "Jump to the flag's location",
  jumpPage: "Jump to Page",
  jumpPlace: "Jump to Place",
  jumpSpace: "Jump to Space",
  snapshot: "Snapshot View",
  hyperlink: "Hyperlink",
  openFile: "Open",
};

/**
 * Action kinds that are NOT selectable yet, with why — **empty today**.
 *
 * ⚠⚠ This used to say Places and Spaces were "whole subsystems (their panels
 * are unbuilt stubs), so their actions would be dead menu entries". Both ship:
 * `jumpSpace` resolves through `engine/spaces` (a polygon model, the
 * `spacepoly` tool, Dynamic Fill), and `jumpPlace` joins by NAME per §1725 so
 * a moved Place still resolves. The map was emptied when they landed and the
 * sentence above it was not — the `sets.ts` shape, a docstring outliving the
 * state it describes, sitting directly on top of the constant that disproves
 * it. Corrected 2026-08-26.
 *
 * ⚠ Kept rather than deleted: it is the mechanism for listing an action
 * DISABLED **with its reason** instead of hiding it, which is how this app
 * states a gap. `runFlagAction.test.ts` asserts it is empty, so re-adding a
 * kind is a deliberate update to that sweep rather than a silent regression.
 */
export const FLAG_ACTION_DEFERRED: Partial<Record<FlagActionKind, string>> = {};

/** One-line description of a configured action, for the panel row. */
export function describeFlagAction(a: FlagAction): string {
  switch (a.kind) {
    case "location":
      return "Jumps to the flag on the sheet";
    case "jumpPage":
      return `Jumps to page ${(a.page ?? 0) + 1}`;
    case "jumpPlace":
      return a.place ? `Jumps to “${a.place}”` : "Jumps to a Place (none set)";
    case "jumpSpace":
      return a.space ? `Jumps to the “${a.space}” space` : "Jumps to a Space (none set)";
    case "snapshot":
      return `Snapshot view on page ${(a.page ?? 0) + 1}`;
    case "hyperlink":
      return a.url ? `Opens ${a.url}` : "Opens a URL (none set)";
    case "openFile":
      return a.path
        ? a.page !== undefined
          ? `Opens ${a.path} (page ${a.page + 1})`
          : `Opens ${a.path}`
        : "Opens a file (none set)";
    default:
      return FLAG_ACTION_LABELS[a.kind];
  }
}

/** Normalize an arbitrary parsed value into DocFlags (save-payload reader). */
export function parseDocFlags(raw: unknown): DocFlags | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const unlinked = Array.isArray(o.unlinked)
    ? (o.unlinked as unknown[]).filter(
        (r): r is FlagRecord =>
          !!r && typeof r === "object" && typeof (r as FlagRecord).id === "string",
      )
    : [];
  return {
    unlinked: unlinked.map((r) => ({
      ...r,
      title: typeof r.title === "string" ? r.title : untitledFlag(r.page ?? 0),
      color: typeof r.color === "string" ? r.color : FLAG_DEFAULT_COLOR,
      page: Number.isFinite(r.page) ? r.page : 0,
      action: r.action && typeof r.action === "object" ? r.action : { kind: "jumpPage", page: r.page ?? 0 },
    })),
    linkedStyle:
      o.linkedStyle && typeof o.linkedStyle === "object"
        ? (o.linkedStyle as Record<string, FlagStyle>)
        : {},
    order: Array.isArray(o.order) ? (o.order as unknown[]).filter((k): k is string => typeof k === "string") : [],
  };
}

/** True when a document has nothing panel-only to save. */
export const isEmptyDocFlags = (f: DocFlags): boolean =>
  !f.unlinked.length && !f.order.length && !Object.keys(f.linkedStyle).length;
