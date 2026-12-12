import type { HatchId } from "./hatch";
import type { CustomHatchPattern } from "../palettes/hatchSets";
import type { CustomLineStyle } from "../palettes/lineStyleSets";
import type { LegendMarkupFields } from "../measure/legendMarkup";
import type { TextSpan } from "./textSpan";

/**
 * Markup data model. All geometry is in the CANONICAL coordinate space
 * (PDF points, Y-up, origin bottom-left — plan.md §3). Renderers/tools convert
 * to screen via the viewport transform; nothing else re-flips.
 */
export type MarkupId = string;

/**
 * The version of the markup schema that crosses the collaboration wire.
 *
 * ## ⚠⚠⚠ THE EDITOR OWNS THIS. THE SERVERS REPO MIRRORS IT.
 *
 * Settled 2026-09-09 (`FAMILY_LOG.md`, `spec_hard.md` §H12.4). `CLAUDE.md`'s
 * schema-vendoring coupling (1) says **the editor owns the `Markup` schema and
 * `amalgative_editor_servers` vendors it** — so the version of that schema
 * belongs beside the schema, and
 * `packages/protocol/src/markup.ts`'s copy is the mirror.
 *
 * ▶ **It did not exist here until now, and the handshake required it.**
 * `messages.ts`'s `HelloSchema` demands `schemaVersion` and
 * `schemaCompatible()` compares its major — a client was obliged to declare a
 * version defined only in the other repo.
 *
 * ⚠⚠ **NOT `version/repo.ts`'s `CURRENT_SCHEMA_VERSION`.** That one versions
 * the `.amed` blob and that file says so itself. The two move for different
 * reasons; a change to an invariant markup field means bumping BOTH, in two
 * commits in two repos.
 *
 * ## ⚠⚠ WHEN TO BUMP THE MAJOR, AND IT IS NARROWER THAN IT LOOKS
 *
 * Only when old and new clients would disagree about what an **invariant**
 * field MEANS — `id`, `type`, `page`, `layerId`, the core style fields, and
 * `author` / `createdAt` / `subject`. Everything else is passed through
 * untouched by the server, so a new markup type or a new geometry field needs
 * **no bump and no server deploy**.
 *
 * ⚠⚠⚠ **A MAJOR BUMP LOCKS EVERY OLDER CLIENT OUT OF EVERY ROOM** — the
 * handshake refuses with `schema_mismatch`. Bumping it for a passthrough field
 * would evict people over a change they cannot see.
 */
export const SCHEMA_VERSION = "1.0.0";

/*
 * ⚠ **`SCHEMA_MAJOR` IS DELIBERATELY NOT EXPORTED HERE, THOUGH THE MIRROR HAS
 * ONE.** The major is what `schemaCompatible()` compares, and that lives
 * server-side — nothing in this repo uses it until a client actually
 * handshakes. Exporting it would add a symbol reachable only from its own drift
 * test, which is the exact shape `doorCensus.test.ts` exists to refuse, and it
 * fired on the first version of this line. `schemaVersionDrift.test.ts` derives
 * it from the string above instead.
 */
/**
 * **The line-style vocabulary, in the order every list shows it.**
 *
 * ⚠⚠ **THIS IS THE ONE PLACE IT IS WRITTEN.** It used to be six: this union,
 * `settings/schema.ts`'s `z.enum`, and a `{value,label}[]` in each of
 * `PropertiesBar.tsx`, `PropertiesPanel.tsx` and `SettingsPanel.tsx` — plus the
 * dash-pattern map next door in `render/dash.ts`.
 *
 * ⚠ **A search for `LINE_STYLE_OPTS` found TWO of them.** The third UI copy is
 * named `LINE_STYLE_OPTIONS`, so the sweep that named this item as "three UI
 * files plus the schema" was itself working from an undercount — the same
 * *"a duplicate in a different SHAPE is invisible to a search for the shape"*
 * rule that let a fourth dash array survive an hour longer than the other three.
 *
 * ⚠ And the copies had already DIVERGED: `SettingsPanel`'s list omitted `cloud`
 * while the schema accepts it, so a tool default the type permits could not be
 * chosen. That exclusion is now explicit — `ui/lineStyles.ts` — rather than
 * being the length of one array nobody was comparing.
 */
export const LINE_STYLES = [
  "solid",
  "dashed",
  "dotted",
  "dashdot",
  "longdash",
  "longdashdot",
  /**
   * Long-short: two DASHES of different length, no dot.
   *
   * ⚠⚠ **The one shape our vocabulary lacked**, added 2026-08-20 after Revu's
   * six were measured. Our other four-element patterns (`dashdot`,
   * `longdashdot`) both put a near-dot second; nothing here drew two substantial
   * marks, which is Revu's `Dashed 6` `[8 4 4 4]` and the drafting centre line.
   *
   * ⚠ In OUR proportions — `[12, 4, 6, 4]`, the long mark from `longdash` and
   * the short from `dashed` — deliberately NOT Revu's numbers. Matching those
   * would re-render markups already issued, which is the decision
   * `dashRevuMeasured.test.ts` holds open; a foreign `[8 4 4 4]` keeps its own
   * ink through `dashArray` and needs no name of ours to do it.
   */
  "dashdash",
  /** Revision cloud: the outline is drawn as outward scalloped arcs. */
  "cloud",
] as const;

/** ⚠ DERIVED — add a style to {@link LINE_STYLES} and it exists everywhere. */
export type LineStyle = (typeof LINE_STYLES)[number];
/** Arrow terminator style (Arrow tool). */
export type ArrowHead = "arrow" | "open" | "dot" | "bar" | "none";
/** End-tick style for a plain Length measurement. */
export type TickStyle = "tick" | "dot" | "none";
/** Terminator style for a Length Dimension leader's dimension line. */
export type DimEnd = "arrow" | "tick" | "dot" | "tickarrow" | "tickdash" | "none";
/** Where a measurement label sits relative to its (linear) geometry. */
export type LabelPos = "above" | "on" | "below";
/** Where a dimension's comment note sits relative to the value text. */
export type CommentPos = "before" | "after" | "above" | "below";

import type { SlopeSpec } from "../measure/slope";

/** A 2D point in canonical space. Defined here (no deps) to avoid import cycles. */
export interface Point {
  x: number;
  y: number;
}

export interface MarkupStyle {
  strokeColor: string;
  strokeWidth: number; // PDF points
  strokeOpacity: number; // 0..1
  fillColor: string | null; // null = hollow
  fillOpacity: number; // 0..1
  /**
   * §"Hatch / fill patterns" — the pattern painted over the fill, so takeoff
   * regions are told apart by PATTERN and not only by colour.
   *
   * ⚠⚠ **Optional, and absent means exactly what it always meant**: a flat
   * fill. Every markup written before this field existed, and every foreign
   * file, reads back unchanged — the same contract `dashScale` above keeps.
   * ⚠ It rides on `fillColor`: a hollow markup (`fillColor: null`) has nothing
   * to hatch, and the renderers skip it rather than inventing an ink colour.
   */
  hatch?: HatchId;
  /** Multiplier for the hatch cell (absent = 1). Clamped by `hatchCell`. */
  hatchScale?: number;
  /**
   * §796 — a CUSTOM hatch pattern, carried as a SNAPSHOT of the palette's pattern.
   *
   * ⚠⚠ **A snapshot, not a reference** — the owner's decision, 2026-10-02: copied into each markup. Whoever opens the file sees what was drawn, palette or no palette, and editing
   * the pattern in the palette changes NO markup already drawn.
   * ⚠ Present, it WINS over `hatch` — `dashArray`'s precedence rule — and rides on
   * `fillColor` the same way. Absent means exactly what it always meant.
   * ⚠ Read only through `customHatchOf` (`palettes/hatchSets.ts`), which re-validates it:
   * this arrives from files, Huddles and paste, never only from our own editor.
   */
  customHatch?: CustomHatchPattern;
  lineStyle: LineStyle;
  /** Multiplier for the dash pattern / revision-cloud scallop size (absent = 1). */
  dashScale?: number;
  /**
   * The dash pattern to draw VERBATIM, in canonical points — a foreign file's
   * own ink, kept rather than snapped to one of our five named styles.
   *
   * ⚠⚠ **Absent means behave exactly as before**: `lineStyle` names the pattern.
   * Present means the file said something our vocabulary cannot, and this is
   * what it said. Measured on `fixtures/BB_dashes.pdf`: all six of Revu's dash
   * styles changed on a round trip, and `[4,3,2,3]` and `[8,4,4,4]` — two
   * visibly different lines — **collapsed onto the same array of ours**. That is
   * rule R5 failing, not a convention we merely do not share.
   *
   * ⚠ It WINS over `lineStyle`, so the properties control must clear it when the
   * user picks a style — otherwise the dropdown draws nothing new and reads as
   * broken. `render/dash.ts` owns that precedence; nothing else may re-derive it.
   */
  dashArray?: number[];
  /**
   * §725 — a CUSTOM line style, carried as a SNAPSHOT of the palette's style (the owner's
   * copied into each markup, the owner's decision of 2026-10-02): rails at offsets, repeated text, repeated
   * symbols. Present on a line, polyline, polygon, rectangle or ellipse, it WINS over
   * `lineStyle` and `dashArray`; absent, nothing changes.
   * ⚠ Read only through `styledOutline` (`palettes/lineStylePath.ts`), which re-validates
   * it — it arrives from files, Huddles and paste.
   */
  customLine?: CustomLineStyle;
  /**
   * Blend mode for this markup's ink — absent means ordinary source-over.
   *
   * ⚠⚠ **Revu's Highlight TOOL is not a `/Highlight` annotation.** It writes
   * `/Ink` with `/BS /W 12` and **`/BM /Multiply`** — a fat freehand marker
   * stroke that multiplies against the sheet. We imported the geometry and the
   * 12 pt width and dropped the blend, so a consultant's highlight arrived as an
   * OPAQUE yellow band over the words it was meant to mark. Measured on
   * `fixtures/BB_tools.pdf`.
   *
   * ⚠ On `MarkupStyle` rather than on `PenMarkup`, because `/BM` is an
   * annotation-level PDF key and nothing about it is specific to ink. ⚠ Only
   * `multiply` is modelled: it is the one Revu writes, and a field that accepted
   * every PDF blend mode would be a promise the renderer does not keep.
   */
  blend?: "multiply";
  /** No outline — draw fill only (optional; absent = stroked). */
  noStroke?: boolean;
  /** Arrow terminator style (arrows only; absent = filled "arrow"). */
  arrowHead?: ArrowHead;
  /** Callout leader (line + arrowhead) colour, independent of the box outline
   *  (`strokeColor`); absent = falls back to `strokeColor`. */
  leaderColor?: string;
  /** Measurement label chip font size in px (measurements only; absent = 11). */
  labelSize?: number;
  /** End-tick style for a plain Length (absent = "tick"). */
  tickStyle?: TickStyle;
  /** Dimension-line terminator for a Length Dimension leader (absent = "arrow"). */
  dimEnd?: DimEnd;
  /** Dimension label text colour (absent = auto-contrast on the chip). */
  labelColor?: string;
  /** Dimension label chip/highlight colour, or null for no chip (absent = the
   *  markup's stroke colour). */
  labelBg?: string | null;
  /** Dimension label chip opacity (absent = 1). */
  labelBgOpacity?: number;
  /** Where the dimension label sits vs. the dim line (absent = "on"). */
  labelPos?: LabelPos;
  /** An extra note shown around the dimension value. */
  labelComment?: string;
  /** Where the note sits vs. the value (absent = "after"). */
  labelCommentPos?: CommentPos;
  /** Rotate the dimension label to run parallel to the dim line (absent = level). */
  labelRotate?: boolean;
  /** Manual drag offset of the value label from its default anchor (canonical
   *  pts, Y-up). Absent/0 = the default position. Applies to every measurement. */
  labelDx?: number;
  labelDy?: number;
  /** Break the dimension line with a gap behind the label (absent = continuous). */
  labelGap?: boolean;
  /** Multi-segment measurements: show a length label on each segment (absent =
   *  off). */
  showSegmentLabels?: boolean;
  /** Multi-segment measurements: show the overall total label (absent = shown). */
  showTotalLabel?: boolean;
}

/**
 * One message in a markup's comment thread.
 *
 * ⚠⚠ **A REVIEW STATE IS ONE OF THESE**, carrying `status` instead of `text` —
 * owner's call, 2026-08-20, and it is what the file says: ISO 32000-1 §12.5.6.4
 * expresses both as a `/Text` annotation with `/IRT` at what it answers, and
 * they differ only in `/StateModel` + `/State` versus text `/Contents`. One list
 * means a thread reads *"Bob: agreed · Alice: Accepted"* in the order it
 * happened, which is how a review actually reads.
 *
 * ⚠ **Measured in Revu 20 before any of this was written**
 * (`fixtures/BB_replies.pdf`, `docs/REPLIES.md`): Revu writes `/Text` + `/IRT`
 * and **no `/RT` at all**, `/F 28` rather than hidden, and a reply to a reply
 * points `/IRT` at the REPLY — so a thread is a genuine tree, which is why
 * `inReplyTo` exists rather than a flat array.
 */
export interface Reply {
  id: string;
  author: string;
  createdAt: number; // epoch ms
  /**
   * When the text was last edited, absent on a reply nobody has changed.
   *
   * ⚠⚠ **MEASURED** (`fixtures/BB_replies.pdf`, 2026-08-20): Revu writes BOTH
   * `/CreationDate` and `/M` on every reply and lets them DIFFER. When WE edit a
   * reply we do the same — `/M` moves, `/CreationDate` stays put — which is what
   * ISO 32000-1 §12.5.2 says the two keys mean.
   *
   * ⚠⚠ **But a differing `/M` does NOT prove a human edited the comment**, and
   * reading it that way was wrong. The `/Square` in that fixture has
   * `/CreationDate` == `/M` exactly, while all three replies trail their own
   * creation by 6–26 seconds — different instants, so not a save bumping them
   * together. It is the gap between creating the reply and committing its text:
   * TYPING time. An "edited" marker built on it read as a lie about three
   * comments nobody had edited, and was withdrawn — `MarkupsListPanel.tsx`.
   *
   * ⚠ So this exists for FIDELITY: `/M` is the file's, and dropping it is data
   * loss. Nothing in the UI interprets it.
   *
   * ⚠ Absent, not `=== createdAt`, on a reply carrying no `/M` of its own.
   */
  modifiedAt?: number;
  /** The comment. Empty on a reply that only carries a review `status`. */
  text: string;
  /**
   * The reply this one answers, when it is not the markup itself.
   *
   * ⚠ Absent = a reply to the MARKUP. Present = a reply to another reply, which
   * Revu produces and its Markups List indents. A flat list could not express
   * the `38R → 32R` measured in the fixture.
   */
  inReplyTo?: string;
  /** A review state this reply records (§12.5.6.4), e.g. `"Accepted"`. */
  status?: string;
}

export interface MarkupMeta {
  author: string;
  createdAt: number; // epoch ms
  subject: string;
  /**
   * The markup's comment thread, oldest first.
   *
   * ⚠⚠ Read-only for 1.0 — the owner's call: a consultant's reply is otherwise
   * unreadable here, which makes a review round trip one-way, but the reply box
   * and notifications are 1.1 beside `collab.client`. `docs/REPLIES.md`.
   *
   * ⚠ Absent means no thread, NOT an empty one. A markup that never had replies
   * must not gain an empty array on every save.
   */
  replies?: Reply[];
  /**
   * Review status for the Markups List (document-control workflow — spec §1.0
   * "Custom Statuses"). Optional so older saved markups load unchanged; an
   * absent/empty value means "no status" (rendered as "—"). Values are free-form
   * but MARKUP_STATUSES seeds the built-in set.
   */
  status?: string;
  /**
   * Values for user-defined custom Markups List columns, keyed by the column's
   * stable id (settings.markupCustomColumns[].id). Optional/serializable so older
   * markups load unchanged.
   */
  custom?: Record<string, string>;
  /** Locked markups can't be moved/resized/deleted on the canvas (status,
   *  checkmark, comments and the lock toggle itself stay editable). */
  locked?: boolean;
  /** Group id — markups sharing one are a GROUP: they select and move as a unit
   *  and their individual sizes are fixed (no resize grips), but each stays
   *  editable (e.g. double-click a text child). Set by Group / a composite stamp;
   *  cleared by Ungroup. Absent = ungrouped. */
  groupId?: string;
  /** Hidden markups aren't drawn on (or hit-testable from) the canvas — a view
   *  toggle from the Markups List. Still listed and still saved. */
  hidden?: boolean;
  /** Checklist checkmark for the Markups List (spec §1.0). */
  checked?: boolean;
  /** Free-text comments/notes shown in the Markups List Comments column. */
  comments?: string;
  /**
   * Takeoff perpendicular dimension, in the DISPLAY length unit (feet for
   * imperial, metres for metric) — user-entered, not derivable from 2D geometry.
   * For an AREA markup it's a thickness → Volume = area × depth; for a LINEAR
   * markup (length / lengthdim / polylength) it's a wall height → Wall Area =
   * length × depth. Optional/serializable.
   */
  depth?: number;
  /**
   * §1061 **Rise/Drop** — the total vertical run of a linear takeoff, in the
   * measurement's own length unit, **added to the length total**.
   *
   * > *"Allows for accurate measurements of materials that run up or down from
   * > one floor to the next, such as piping or conduit. The value entered here
   * > represents the total amount of rise and/or drop and will be added to the
   * > length total."*
   *
   * ⚠⚠ **This is NOT `measure/measurement.ts`'s `riseOf`.** That is
   * `(b.y − a.y) × scaleY` — the vertical component DERIVED from the drawn
   * geometry, which is §966's Slope on a section or profile. §1061 is a value a
   * person TYPES on a PLAN view, where a riser is a dot and geometry cannot
   * know it. Same word, two subsystems; a search for the name finds the wrong
   * one, which is how this feature was first mis-costed as "the maths already
   * ships, it just needs a toggle".
   *
   * ⚠ **Mutually exclusive with `depth`** — §1059 and §1061 each say so of the
   * other. Use `setRiseDrop` / `setDepth` in `measure/riseDrop.ts`; nothing
   * should write either field raw.
   */
  riseDrop?: number;
  /**
   * Declared slope of the plane this measurement lies on (§966) — the roof
   * pitch behind a plan-view takeoff. Scales length and area by
   * `slopeMultiplier`.
   *
   * ⚠ ASSERTED by the user, not measured from the drawing. It is unrelated to
   * `measurement.ts`'s `slopeOf`, which reads the gradient of a line actually
   * drawn on a section. Optional/serializable; absent = flat.
   */
  slope?: SlopeSpec;
  /**
   * This shape IS a measurement of the given kind.
   *
   * Revu models these the same way: `/IT` on an ordinary Circle, Polygon or
   * PolyLine says a Diameter, Radius or Angle measurement is what the shape
   * means. Modelling them as flags on the base geometry rather than as new
   * markup types means they inherit every tool, grip, hit-test and export path
   * that already works — only the label is new.
   */
  measureAs?: "diameter" | "radius" | "angle";
  /**
   * CONNECTOR attachment for a line-like markup: `[startId, endId]` — the markup
   * each end points at, or null for a free end.
   *
   * {@link CalloutMarkup.leaderAttach} generalised past callouts. Revu's "detail
   * callout" is a bubble, some text and a plain LINE joining them, with no
   * callout markup anywhere in it — so nothing knew which member was the
   * connector, and stretching the group dragged the bubble out of shape.
   *
   * Like a leader's tip, an attached end is DERIVED from the target's live
   * bounds ({@link resolveConnectors}), never stored: a stored end goes stale
   * the moment the bubble is moved or resized.
   */
  endAttach?: (string | null)[];
}

/**
 * Default review statuses (Bluebeam-style) that seed the user-customizable set
 * in settings (`settings.markupStatuses`). Free-form custom values are allowed.
 */
export const DEFAULT_MARKUP_STATUSES = [
  "Accepted",
  "Rejected",
  "Cancelled",
  "Completed",
] as const;

/**
 * Built-in review statuses including the empty "" = none option. Kept as the
 * fallback; the live set the Markups List shows comes from settings.
 */
export const MARKUP_STATUSES = ["", ...DEFAULT_MARKUP_STATUSES] as const;

interface BaseMarkup extends MarkupStyle, MarkupMeta {
  id: MarkupId;
  page: number; // 0-based page index
  layerId: string | null;
}

export interface RectangleMarkup extends BaseMarkup {
  type: "rectangle";
  /** Display rotation about the bbox centre (radians, canonical CCW). */
  rotation?: number;
  x: number; // min-corner (canonical)
  y: number;
  width: number;
  height: number;
}

/**
 * The four PDF **text markups** (§1426-1432), which share one geometry and
 * differ only in how they draw.
 *
 * ⚠⚠ **One type with a style, not four types.** `/Highlight`, `/Underline`,
 * `/StrikeOut` and `/Squiggly` are all text-quad annotations over the same
 * rotated box with the same text-run anchor; modelling them as siblings would
 * add three arms to every `switch (m.type)` in the renderer, hit-test, bounds,
 * grips, transform, both exporters and the importer, to express a difference
 * that is purely visual.
 *
 * ⚠ **Absent means `"highlight"`.** Every markup saved before this field
 * existed is a highlighter, so a default of anything else would silently
 * restyle every highlight in every saved file.
 */
export type TextMarkupStyle = "highlight" | "underline" | "strikeout" | "squiggly";

/** Highlighter: a translucent box drawn with a multiply blend so underlying
 *  content shows through (like a marker). Box geometry like a rectangle.
 *  ⚠ Also carries Underline / StrikeOut / Squiggly — see `TextMarkupStyle`. */
export interface HighlightMarkup extends BaseMarkup {
  type: "highlight";
  /** Which of the four text markups this is (absent = `"highlight"`). */
  textStyle?: TextMarkupStyle;
  x: number;
  y: number;
  width: number;
  height: number;
  /** Display rotation about the box centre (radians, canonical CCW) — set when
   *  highlighting rotated/vertical text so the box hugs the glyphs. */
  rotation?: number;
  /** The full text run this highlight covers: the fixed axis midpoint and max
   *  length. Endpoint edits are locked to this axis/angle and clamped to
   *  [0, maxWidth] — you can shorten (un-highlight) but not extend past the text. */
  anchorX?: number;
  anchorY?: number;
  maxWidth?: number;
}

export interface EllipseMarkup extends BaseMarkup {
  type: "ellipse";
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  angle: number; // radians, canonical (rotatable model — plan.md §3)
}

export interface LineMarkup extends BaseMarkup {
  type: "line";
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface ArrowMarkup extends BaseMarkup {
  type: "arrow";
  x1: number; // tail
  y1: number;
  x2: number; // head (arrowhead here)
  y2: number;
  /** Optional bend points between tail and head (canonical), making the arrow a
   *  polyline. Absent/empty = a straight tail→head arrow (back-compat). */
  waypoints?: Point[];
  /** Extra arrowhead branches: each is ≥1 canonical points whose LAST point is that
   *  branch's arrowhead tip (intermediate points are bends). Added after the fact
   *  ("Add leader"). Absent = a single-headed arrow. */
  branches?: Point[][];
  /** Per-branch origin (parallel to `branches`): null/absent → the branch starts
   *  at the tail (dynamic); a Point → a fixed origin, e.g. a break point it was
   *  added from. */
  branchOrigins?: (Point | null)[];
}

/**
 * A poly vertex that may be a CORNER or an ARC — Feature_list.md §722 Convert
 * Control Point: *"toggle between a corner and an arc; drag to control the arc
 * more precisely."*
 *
 * ⚠⚠ **`arc` marks the vertex, and the arc runs through it.** A vertex with
 * `arc: true` means the path from the PREVIOUS vertex, through this one, to the
 * NEXT one is a circular arc instead of two straight segments. That is why
 * "drag to control the arc more precisely" needs no extra handle: dragging the
 * vertex *is* dragging the arc's midpoint. It is the same three-point circle
 * `arcCircle` already fits for `ArcMarkup`, and it reuses the same solver
 * ({@link circleThrough}) rather than a second copy of the geometry.
 *
 * ⚠ **Absent means a corner**, so every polyline and polygon ever saved stays
 * exactly as it is and there is no migration. This repo's convention
 * (`autoSize`, `labelBg`, `dashScale`) and the reason this was affordable.
 *
 * ⚠⚠ **Structurally a `Point`.** `PolyVertex` only ADDS an optional field, so a
 * `PolyVertex[]` is assignable to `Point[]` and every existing consumer that
 * reads `.x`/`.y` keeps compiling untouched. That is what made per-vertex
 * storage cheaper than the parallel array it was weighed against — and it
 * removes the desync hazard outright, because a vertex and its curvature are
 * one object: `insertPolyVertex` and `removePolyVertex` cannot get them out of
 * step, having nothing to keep in step.
 *
 * ⚠ Only `polyline` and `polygon` carry it. Measurements are deliberately
 * excluded — a curved area is a different NUMBER from its straight-chord
 * polygon, and that lands on a bid. See `docs/CONTROL_POINT_COST.md`.
 */
export interface PolyVertex extends Point {
  /** true = the path bends through this vertex as a circular arc. */
  arc?: boolean;
}

export interface PolylineMarkup extends BaseMarkup {
  type: "polyline";
  rotation?: number;
  points: PolyVertex[]; // open chain; a vertex may be a corner or an arc (§722)
}

export interface PolygonMarkup extends BaseMarkup {
  type: "polygon";
  rotation?: number;
  points: PolyVertex[]; // closed, fillable; a vertex may be an arc (§722)
}

export interface PenMarkup extends BaseMarkup {
  type: "pen";
  rotation?: number;
  points: Point[]; // freehand path
}

/**
 * Measurement markups (Phase 2.3 takeoffs). These carry only geometry —
 * the real-world quantity is RECOMPUTED on render/list from the live page
 * calibration (`calibrationStore.resolve` at the markup's anchor), so a value
 * is never stale when the scale changes. See `engine/measure/measurement.ts`.
 */
export interface LengthMarkup extends BaseMarkup {
  type: "length";
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

/** Multi-segment measurement: open = Multi-Length, closed = Perimeter. */
export interface PolylengthMarkup extends BaseMarkup {
  type: "polylength";
  points: Point[];
  /** Closed adds the last→first segment (perimeter); open is a running length. */
  closed: boolean;
}

/** Area takeoff: a closed, fillable polygon whose value is its calibrated area. */
export interface AreaMarkup extends BaseMarkup {
  type: "area";
  points: Point[];
  /**
   * Voids subtracted from this measurement (§645, §647) — a stair opening, a
   * window, a lightwell. Each is a closed ring in canonical space; an ellipse
   * cutout is stored sampled, so there is one subtraction path.
   *
   * ⚠ A ring that is not wholly inside `points`, or that overlaps another, is
   * IGNORED at compute time rather than subtracted — see `measure/cutouts.ts`.
   * Editing the outer shape can invalidate a cutout that was fine when drawn,
   * and subtracting it anyway yields a plausible-looking wrong number.
   */
  cutouts?: Point[][];
  /**
   * §978 — draw the GEOMETRIC CENTRE of the measurement. Absent = off, matching
   * the spec's "When enabled".
   *
   * ⚠⚠ The point drawn is `measure/centroid.ts`'s `areaCentroid`, **not** this
   * file's `centroidOf`. `centroidOf` is the vertex MEAN and is deliberately
   * pinned that way as a label anchor (`measureLabelBase.test.ts`); drawing it
   * and calling it the centroid would put a wrong position on screen in a
   * takeoff tool. ⚠ The centre accounts for the VALID cutouts, by the same
   * rule `netArea` uses — the marker and the area number must describe one
   * shape.
   */
  showCentroid?: boolean;
}

/** Count takeoff: a single dropped marker. Each counts as 1; the Markups List
 *  tallies them (grouped by subject). */
export type CountStyle = "dot" | "checkmark" | "cross" | "star" | "triangle" | "square";

export interface CountMarkup extends BaseMarkup {
  type: "count";
  x: number;
  y: number;
  /**
   * The marker's shape (Revu's `/CountStyle`). Absent = our filled disc, which
   * is also the fallback for Revu's "Custom" style — that one draws a tool-chest
   * symbol from the appearance stream, which we can't reproduce yet, and a dot in
   * the right place is better than nothing in the right place.
   */
  countStyle?: CountStyle;
  /**
   * A bitmap marker, for Revu's "Custom" count style — a tool-chest symbol whose
   * shape exists only in the annotation's appearance stream. Rasterized on
   * import (see `import/apRaster.ts`); `symbolWidth`/`symbolHeight` are its size
   * in canonical points, so it scales with the sheet rather than the screen.
   *
   * Takes precedence over `countStyle`: if we have the real symbol, drawing a
   * stand-in glyph instead would be a downgrade.
   */
  symbolSrc?: string;
  symbolWidth?: number;
  symbolHeight?: number;
}

/**
 * Length Dimension: an architectural dimension of the A→B span, drawn as a
 * dimension line OFFSET perpendicularly by `offset` (canonical pts, signed) with
 * witness/extension lines back to the measured points and arrowheads at each end.
 * The measured value is the A→B distance (independent of the offset).
 */
export interface LengthDimMarkup extends BaseMarkup {
  type: "lengthdim";
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  offset: number;
  /** Manual (annotation) dimension: the label shows `manualText` instead of a
   *  calibration-computed length. Created by the Draw ▸ Dimension tool. */
  manual?: boolean;
  /** User-entered label text for a manual dimension (edited inline). */
  manualText?: string;
}

/**
 * Circular arc through three points: two endpoints (x1,y1)/(x2,y2) and a point
 * the arc passes through (mx,my) that sets the curvature. Falls back to a
 * straight chord when the three are collinear.
 */
export interface ArcMarkup extends BaseMarkup {
  type: "arc";
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  mx: number;
  my: number;
  rotation?: number;
}

export interface TextMarkup extends BaseMarkup {
  type: "text";
  /** Display rotation about the bbox centre (radians, canonical CCW). */
  rotation?: number;
  x: number; // canonical min-corner + size (box, like rectangle)
  y: number;
  width: number;
  height: number;
  content: string;
  fontFamily: string;
  fontSize: number; // canonical points
  textColor: string;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  align: "left" | "center" | "right";
  lineHeight: number;
  /** true/absent = the box auto-sizes to fit content; false = keep the user-drawn
   *  box size (click-dragged boxes). Overridden on by settings.text.fitToText. */
  autoSize?: boolean;
  /**
   * Draw the box's outline.
   *
   * Opt-IN rather than derived from `noStroke`, because our own text markups have
   * always carried a `strokeWidth` while drawing no border — inferring it would
   * put a frame around every text box in every existing document. Set by the PDF
   * importer when a FreeText has a real `/BS` width, which is how Revu's Text Box
   * and Keynote tools record their frame.
   */
  boxed?: boolean;
  /**
   * Vertical placement inside the box. Absent/"top" is the PDF default and what
   * every text markup has always done.
   *
   * "middle" exists for imported tool-chest stamps: the label of a bubble or
   * keynote sits in a box that FRAMES it, and Revu composes the glyph centred.
   * A one-character stamp label isn't a paragraph, so the dictionary's `/Q`
   * (paragraph alignment) doesn't describe where it belongs.
   */
  vAlign?: "top" | "middle";
  /**
   * Per-run typography over `content` — see {@link ../scene/textSpan.TextSpan}.
   *
   * ⚠⚠ **ABSENT MEANS ONE RUN AT THE BOX STYLE**, which is what every text
   * markup written before this field existed already is. Nothing migrates;
   * `spansOf()` answers for both cases and is the only place that decides.
   * ⚠ `content` stays the one home of the CHARACTERS — this is a style overlay
   * over it, and `content` wins any disagreement. `textSpan.ts`'s header says
   * why at length; the short version is that twenty modules read `m.content`
   * and none of them should have to learn about runs.
   * ⚠ Written only while the box is genuinely non-uniform (`compactSpans`), so a
   * text box nobody styled per-run gains no key.
   */
  spans?: TextSpan[];
}

/**
 * Callout: a text box (like {@link TextMarkup}) plus one or more leaders — each a
 * chain of canonical points ending at an arrow tip. The leader's start is
 * auto-derived from the box edge toward its first point (so it tracks the box on
 * move/resize); extra points before the tip are bends, and multiple leaders are
 * branches (spec §Annotate). Value-less: pure annotation geometry.
 */
export interface CalloutMarkup extends BaseMarkup {
  type: "callout";
  x: number; // text box canonical min-corner + size (like rectangle/text)
  y: number;
  width: number;
  height: number;
  content: string;
  fontFamily: string;
  fontSize: number; // canonical points
  textColor: string;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  align: "left" | "center" | "right";
  lineHeight: number;
  /** Per-run typography over `content` — see {@link TextMarkup.spans}, which
   *  this mirrors exactly. A callout's text box is a text box. */
  spans?: TextSpan[];
  /** One or more leaders; each is ≥1 canonical points whose LAST point is the
   *  arrowhead tip. The start attaches to the box edge (auto). */
  leaders: Point[][];
  /** Per-leader origin (parallel to `leaders`): null/absent → the leader starts at
   *  the box edge (dynamic); a Point → a fixed origin, e.g. a break point it was
   *  added from. */
  leaderOrigins?: (Point | null)[];
  /**
   * What the leader draws at its tip. Absent ⇒ `"arrow"` (a filled head), which
   * is what our own Callout tool has always drawn.
   *
   * Read from `/LE` on import, and it matters more than it sounds: Revu's
   * **Cloud+ has no `/LE`**, so its leader is a plain line, while its ordinary
   * Callout uses `/OpenArrow`. Drawing a filled head on both put a heavy solid
   * arrow on every cloud leader in an imported file.
   */
  leaderEnd?: "arrow" | "open" | "dot" | "bar" | "none";
  /**
   * Per-leader ATTACHMENT (parallel to `leaders`): the id of a markup this
   * leader points AT, or null/absent for a free tip.
   *
   * Revu's Cloud+ is a cloud plus a callout that point at each other; its
   * "detail callout" is a bubble plus a leader. Move or stretch the cloud and
   * the leader follows it — because in Revu the leader is attached, not merely
   * ending near it.
   *
   * The tip is **derived** from the target's current bounds, never stored — the
   * same call this codebase makes for Spaces tagging, and for the same reason:
   * a stored tip goes stale the moment either end moves, and a leader pointing
   * at where the cloud used to be is worse than no leader at all.
   */
  leaderAttach?: (string | null)[];
  /**
   * The FRAME shape drawn around the text, when it isn't a rectangle.
   *
   * Standard PDF has no such concept — a `/FreeText` frame is a rectangle — but
   * Revu records one in a private `/Shape` key, and a triangle callout imported
   * without it draws as a box. Held as Revu's RAW name ("Triangle") rather than
   * an enum of ours so a shape we don't draw still round-trips to Revu as
   * itself; {@link ../render/calloutFrame} decides what a given name looks like
   * and falls back to a rectangle for anything it doesn't know.
   */
  frameShape?: string;
  /**
   * How far the frame extends beyond the text box, as FRACTIONS of the text
   * box's own width and height.
   *
   * Fractions rather than points so the frame is parametric: resizing the
   * callout rescales the frame with it, and moving or rotating it needs no
   * special case at all — which is why none of the transform code has to know
   * this field exists.
   */
  frameInset?: { left: number; bottom: number; right: number; top: number };
}

/**
 * Symbol / stamp: a library glyph (keynote, elevation mark, detail bubble,
 * electrical / plumbing symbol) placed in a box, like a rectangle. `symbolId`
 * keys into the symbol registry (engine/symbols); `label` is the optional
 * editable text some symbols show (a keynote number, an elevation value).
 */
export interface SymbolMarkup extends BaseMarkup {
  type: "symbol";
  symbolId: string;
  x: number; // canonical min-corner + size (box, like rectangle)
  y: number;
  width: number;
  height: number;
  /** Editable text drawn inside the glyph (only for symbols with a label slot). */
  label?: string;
  /** Display rotation about the box centre (radians, canonical CCW). */
  rotation?: number;
}

/**
 * Image / snapshot: a raster placed in a box (Insert Image, or a Capture of a
 * page region). `src` is a self-contained data URL (png/jpeg) so it round-trips
 * in the markup JSON and bakes into the PDF on export.
 */
export interface ImageMarkup extends BaseMarkup {
  type: "image";
  src: string;
  x: number; // canonical min-corner + size (box, like rectangle)
  y: number;
  width: number;
  height: number;
  rotation?: number;
}

/**
 * **A 3D model WINDOW** — the frame an existing `/3D` or `/RichMedia`
 * annotation occupies on the page. `Feature_list.md:354`, second clause.
 *
 * ⚠⚠⚠ **THIS MARKUP IS A PROXY FOR SOMETHING THE FILE ALREADY OWNS, AND IT IS
 * NEVER PERSISTED.** It is re-derived from the PDF on every open by
 * `engine/model3d/window.ts`, which is also the only thing that writes it back —
 * by setting the annotation's `/Rect` in place and touching nothing else. Read
 * that module's header before changing anything here; the short version is:
 *
 * - `id` **is** the annotation's `/NM`, so the two can find each other.
 * - It must be filtered OUT of every annotation writer. A `model3d` reaching
 *   `addMarkupAnnotations` makes `keptAfterReplacing` DELETE the real
 *   annotation — model stream and all — because a markup claiming that `/NM`
 *   means "we represent it now". That is a file-destroying bug and the filter in
 *   `exportAnnotatedPdf` is what prevents it.
 * - It is not in the `.amed` payload and must not be added to it: the `/Rect` is
 *   the only copy a third-party viewer honours, so a second one could only
 *   disagree.
 *
 * ⚠⚠ **NOT ROTATABLE, and that is a property of PDF rather than a shortcut.** An
 * annotation's `/Rect` is *axis-aligned by definition* (ISO 32000-2 12.5.2), so
 * there is nowhere to persist a rotation — a turned window would look right on
 * screen, save as its bounding box, and come back square. `isRotatable` omits it
 * on purpose; do not "finish" the type by adding it.
 */
export interface Model3DMarkup extends BaseMarkup {
  type: "model3d";
  /** Which PDF construct frames it — `/3D` (PRC/U3D) or `/RichMedia` (glTF). */
  carrier: "3D" | "RichMedia";
  x: number; // canonical min-corner + size (box, like rectangle)
  y: number;
  width: number;
  height: number;
}

/**
 * Sticky note: a small anchored icon carrying a body of text that is NOT drawn
 * on the sheet — the point is to annotate without covering the drawing. The
 * text shows in a bubble while the note is selected, and edits through the same
 * inline text editor the Text/Callout tools use.
 *
 * `width`/`height` exist so the note reuses the shared box paths (bounds,
 * hit-test, translate/reflect/scale), but the icon is drawn at a fixed
 * canonical size — a note is a marker, not a shape you size to taste.
 */
export interface NoteMarkup extends BaseMarkup {
  type: "note";
  x: number; // canonical min-corner + size (box, like rectangle)
  y: number;
  width: number;
  height: number;
  /** The note body. Empty is legal — a freshly placed note starts blank. */
  content: string;
  /** Collapsed = icon only; expanded also draws the bubble when unselected. */
  expanded?: boolean;
}

/**
 * Page flag: a signature-tab marker used to mark a sheet for follow-up. Like a
 * note it is a fixed-size anchored marker, but it carries a short one-line
 * `label` instead of a body, and it is what the Flags panel lists and navigates
 * to. This markup exists only for a LINKED flag (Feature_list.md §1572-1588) —
 * an unlinked flag is panel-only and has no markup (engine/flags/flags.ts).
 */
export interface FlagMarkup extends BaseMarkup {
  type: "flag";
  x: number; // canonical min-corner + size (box, like rectangle)
  y: number;
  width: number;
  height: number;
  /** Short caption shown beside the tab and in the Flags panel. */
  label?: string;
}

/**
 * A region MARKED for redaction (Feature_list.md §348-352, §866-871).
 *
 * This is a mark, not a removal. Applying a redaction means purging text, paths,
 * images and annotations from the page's byte stream (§179 "deep structural
 * sanitization") — which SHIPPED 2026-08-31 as `applyRedactions`, and is a
 * separate, destructive action the user has to take.
 *
 * ⚠⚠ **So a redaction MARKUP is still never evidence that the content underneath
 * is gone**: while the markup exists, the purge has not been applied to it. It
 * draws as an opaque box with a hatched border precisely so it does not look
 * like a finished, secure redaction.
 */
export interface RedactionMarkup extends BaseMarkup {
  type: "redaction";
  x: number; // canonical min-corner + size (box, like rectangle)
  y: number;
  width: number;
  height: number;
  /** Optional overlay text drawn on the box, e.g. "CONFIDENTIAL". */
  overlayText?: string;
  /** The text this mark covers, captured when marked from a text selection
   *  (§350 Mark Text for Redaction) — shown in the panel so a reviewer can see
   *  WHAT is queued for removal without hunting for it on the sheet. */
  coveredText?: string;
}

/** Canonical on-sheet size of a note icon, in PDF points. */
export const NOTE_SIZE = 22;
/** Canonical on-sheet size of a flag's signature tab, in PDF points — a wide,
 *  short rectangle (a stick-on "sign here" tab), not a square. */
export const FLAG_WIDTH = 34;
export const FLAG_HEIGHT = 15;
/** Fraction of the tab's width taken by the triangular notch cut into its end. */
export const FLAG_NOTCH = 0.28;

/**
 * Where a flag's caption goes: INSIDE the tab when the tab is big enough to
 * hold it, otherwise beside it.
 *
 * Revu's Flag tool writes a banner sized to contain its own text — the one in
 * `BB_test.pdf` is 144pt wide for a 4-character caption — and drawing
 * that caption outside would leave a wide empty chip with a word floating off
 * its edge. Our own 34pt tabs keep the outside placement whenever the caption
 * can't fit, so nothing gets clipped; a short caption that DOES fit now sits in
 * the chip, which is what a signature tab looks like.
 *
 * Deliberately geometric rather than a stored flag, so it holds for a tab the
 * user resizes as well as an imported one. Both the canvas renderer and the PDF
 * bake call this — they must agree or a saved file won't match the screen.
 * Width is estimated from the caption's length: measuring properly needs a
 * canvas, which the export path doesn't have, and the estimate only has to be
 * good enough to choose between two placements.
 */
export function flagLabelInside(m: FlagMarkup): boolean {
  if (!m.label) return false;
  const size = flagLabelSize(m.height);
  // The notch eats into one end, and the caption needs breathing room.
  const usable = m.width * (1 - FLAG_NOTCH) - size * 0.6;
  return usable >= m.label.length * size * AVG_GLYPH;
}

/** Caption size for a tab of this height, in the same units as the height. */
export const flagLabelSize = (height: number): number => Math.max(9, height * 0.72);

/** Rough mean glyph width as a fraction of font size, for a bold sans caption. */
const AVG_GLYPH = 0.55;

/**
 * How far a flag's caption reaches PAST the tab when it does not fit inside.
 *
 * ⚠⚠ **A caption drawn beside the tab was absent from every saved file.** The
 * appearance stream's `/BBox` is `markupBounds` inflated by `padFor`, and a
 * viewer clips the appearance to it — `decorationReach` had no `flag` case, so
 * the pad was half a stroke width and the label, drawn at `x + w + 4`, fell
 * outside it. Found 2026-08-26 by `render/renderCoverage.test.ts`: 40 px of ink
 * up to 10 pt past the box. Same family as the arrow that lost its head and the
 * length that lost both ticks (`decorationReach`'s own docstring).
 *
 * ⚠ It lives HERE, beside `flagLabelInside` and `flagLabelSize`, because those
 * two already own where the caption goes and how big it is. A reach computed in
 * `pdfAnnots.ts` would be a second copy of that arithmetic, and this file has
 * already paid for exactly that (`flagLabelSize` was written out a second time
 * in the renderer, in the wrong units).
 *
 * ⚠ An upper bound in EVERY direction, matching how `decorationReach` is used —
 * `padFor` returns ONE scalar and it is applied on all four sides.
 *
 * ⚠⚠ **A vertical term was written here and then removed, because mutation
 * testing proved it could never bind.** A tab shorter than the caption's 9 pt
 * floor really does let half a line escape above and below — that part is
 * real — but the horizontal run always covers it. Deleting
 * `Math.max(horizontal, size / 2 - m.height / 2)` down to `horizontal` failed
 * **no test**, including one written specifically to reach it (a 6 pt tab), and
 * the algebra says why: vertical wins only if
 * `size/2 − h/2 > GAP + len·size·AVG_GLYPH`, i.e. `size·(0.5 − 0.55) > GAP + h/2`,
 * and the left side is negative for every size. **Unsatisfiable.** Rule 12: a
 * mutation that changes nothing is a result — here the answer was "redundant",
 * not "untested", and the short-tab test stays as the proof that one scalar
 * still covers the vertical escape.
 */
export function flagLabelOutsideReach(m: FlagMarkup): number {
  if (!m.label || flagLabelInside(m)) return 0;
  return FLAG_LABEL_GAP + m.label.length * flagLabelSize(m.height) * AVG_GLYPH;
}

/** Gap between the tab's edge and a caption that sits beside it. */
export const FLAG_LABEL_GAP = 4;

/**
 * §141 / §1814 — a legend PLACED on the sheet (owner, 2026-10-02: "Legend as a placed markup").
 * Its rows are never stored — see `measure/legendMarkup.ts`.
 */
export interface LegendMarkup extends BaseMarkup, LegendMarkupFields {
  type: "legend";
}

export type Markup =
  | LegendMarkup
  | NoteMarkup
  | RedactionMarkup
  | FlagMarkup
  | RectangleMarkup
  | EllipseMarkup
  | LineMarkup
  | ArrowMarkup
  | PolylineMarkup
  | PolygonMarkup
  | PenMarkup
  | TextMarkup
  | CalloutMarkup
  | LengthMarkup
  | PolylengthMarkup
  | AreaMarkup
  | CountMarkup
  | LengthDimMarkup
  | ArcMarkup
  | HighlightMarkup
  | SymbolMarkup
  | ImageMarkup
  | Model3DMarkup;
export type MarkupType = Markup["type"];

/**
 * Sample an Arc into a canonical polyline. Shared by the renderer, hit-test and
 * bounds so they agree. Returns the chord when the three points are collinear.
 */
/**
 * The circle an {@link ArcMarkup}'s three points lie on, with the signed sweep
 * that passes through the middle one. `null` when they are collinear — there is
 * no circle, and the arc degenerates to its chord.
 *
 * ⚠ Lifted out of {@link arcPoints} so the PDF WRITER can reach it. Revu models
 * an arc as an inscribed ellipse plus `/Angle1` / `/Angle2`, so exporting one
 * means naming its centre, radius and two angles — the same numbers this
 * already computes to draw it. Two implementations of "the circle through these
 * three points" would be two chances to disagree about a shape.
 */
export interface ArcCircle {
  cx: number;
  cy: number;
  r: number;
  /** Start angle at (x1,y1), radians, canonical CCW from +x. */
  start: number;
  /** Signed sweep to (x2,y2); NEGATIVE when the arc runs clockwise. */
  sweep: number;
}

/**
 * The circle through three points: `a` (start), `b` (end), `c` (a point the arc
 * passes through, between them). Returns null when they are collinear.
 *
 * ⚠ Extracted from `arcCircle` for §722, which needs the identical solve for a
 * poly vertex's neighbours. The docstring above already forbids a second
 * implementation — *"two implementations of 'the circle through these three
 * points' would be two chances to disagree about a shape"* — so this is the
 * one, and `arcCircle` is now a thin caller of it.
 */
export function circleThrough(a: Point, b: Point, c: Point): ArcCircle | null {
  const d = 2 * (a.x * (b.y - c.y) + b.x * (c.y - a.y) + c.x * (a.y - b.y));
  if (Math.abs(d) < 1e-6) return null;
  const a2 = a.x * a.x + a.y * a.y;
  const b2 = b.x * b.x + b.y * b.y;
  const c2 = c.x * c.x + c.y * c.y;
  const cx = (a2 * (b.y - c.y) + b2 * (c.y - a.y) + c2 * (a.y - b.y)) / d;
  const cy = (a2 * (c.x - b.x) + b2 * (a.x - c.x) + c2 * (b.x - a.x)) / d;
  const r = Math.hypot(a.x - cx, a.y - cy);
  const twoPi = Math.PI * 2;
  const norm = (t: number) => ((t % twoPi) + twoPi) % twoPi;
  const start = Math.atan2(a.y - cy, a.x - cx);
  const e = Math.atan2(b.y - cy, b.x - cx);
  const mid = Math.atan2(c.y - cy, c.x - cx);
  const dccw = norm(e - start);
  // Signed sweep from start to end that passes through the mid point.
  const sweep = norm(mid - start) <= dccw ? dccw : dccw - twoPi;
  return { cx, cy, r, start, sweep };
}

export function arcCircle(m: ArcMarkup): ArcCircle | null {
  return circleThrough({ x: m.x1, y: m.y1 }, { x: m.x2, y: m.y2 }, { x: m.mx, y: m.my });
}

export function arcPoints(m: ArcMarkup, segments = 64): Point[] {
  const c = arcCircle(m);
  if (!c) return [{ x: m.x1, y: m.y1 }, { x: m.x2, y: m.y2 }];
  const twoPi = Math.PI * 2;
  const n = Math.max(2, Math.min(256, Math.ceil((Math.abs(c.sweep) / twoPi) * segments) + 1));
  const out: Point[] = [];
  for (let i = 0; i <= n; i++) {
    const t = c.start + c.sweep * (i / n);
    out.push({ x: c.cx + c.r * Math.cos(t), y: c.cy + c.r * Math.sin(t) });
  }
  return out;
}

/** Half-size (canonical pts) of a count marker's bounds, for selection/hit-test. */
export const COUNT_BOUND = 5;

/**
 * The radius the count MARKER is actually drawn at — larger than `COUNT_BOUND`,
 * which is the hit/selection box.
 *
 * ⚠⚠ **Named because the two differ and the difference clipped the marker in
 * half.** `exportPdf.ts` drew `drawCircle({ size: 9 })` as a literal while
 * `markupBounds` reported ±5, and the annotation appearance's BBox is sized from
 * those bounds — so a saved count came out as a small SQUARE, the middle 10 pt
 * of an 18 pt disc. Two numbers describing one circle, in different files, with
 * nothing tying them together.
 */
export const COUNT_MARKER_RADIUS = 9;

/** The four canonical points of a Length Dimension: measured a/b and the
 *  offset dimension-line endpoints ap/bp (a/b shifted along the unit normal). */
export function lengthDimPoints(m: LengthDimMarkup): { a: Point; b: Point; ap: Point; bp: Point } {
  const dx = m.x2 - m.x1;
  const dy = m.y2 - m.y1;
  const len = Math.hypot(dx, dy) || 1;
  const ox = (-dy / len) * m.offset;
  const oy = (dx / len) * m.offset;
  return {
    a: { x: m.x1, y: m.y1 },
    b: { x: m.x2, y: m.y2 },
    ap: { x: m.x1 + ox, y: m.y1 + oy },
    bp: { x: m.x2 + ox, y: m.y2 + oy },
  };
}

/**
 * Does a callout draw its box OUTLINE? Off when the border is switched off
 * (`noStroke`) **or its width is 0** — `Feature_list.md` §1783: *"A setting of
 * 0 effectively renders the line invisible."*
 *
 * ⚠⚠ **The FILL is not decided here and never was.** Fill and border are
 * independent: a callout with no outline still paints its fill. Measured
 * 2026-09-27 on the canvas and in both export modes, when the fill was reported
 * missing — it was a white fill on white paper with nothing drawing its edge.
 *
 * ⚠ Width 0 used to draw a HAIRLINE: the canvas clamps every line to ≥ 0.5 px
 * and a PDF `0 w` is the thinnest line the device can make, so "0" printed.
 * The canvas, the bake and the annotation appearance all ask this ONE function,
 * so the three cannot disagree about it.
 *
 * ⚠ Scoped to the callout on purpose. A Revu shape can arrive with `/BS /W 0`
 * and NO fill, its artwork living in the `/AP`; applying "0 draws nothing" to
 * every box type would bake such a polygon as nothing — the failure
 * `docs/INVISIBLE_MARKUPS.md` records. The text box already had this rule
 * (`boxed && !noStroke && strokeWidth > 0`).
 */
export function calloutDrawsBorder(m: CalloutMarkup): boolean {
  return !m.noStroke && m.strokeWidth > 0;
}

/**
 * Does a callout draw its LEADERS? Not at width 0 — the leader is drawn at the
 * markup's `strokeWidth`, so a zero is a line of no width, which §1783 says is
 * invisible. ⚠ Independent of `noStroke`: switching the box outline off keeps
 * the leader, which is the point of having the leader at all.
 */
export function calloutDrawsLeaders(m: CalloutMarkup): boolean {
  return m.strokeWidth > 0;
}

/**
 * The frame's own box: the text box grown by `frameInset`.
 *
 * The inset is stored as FRACTIONS of the text box (see {@link CalloutMarkup}),
 * so this is the one place that turns them back into geometry.
 */
export function calloutFrameBox(m: CalloutMarkup): {
  x: number;
  y: number;
  width: number;
  height: number;
} {
  const i = m.frameInset;
  if (!i) return { x: m.x, y: m.y, width: m.width, height: m.height };
  return {
    x: m.x - i.left * m.width,
    y: m.y - i.bottom * m.height,
    width: m.width * (1 + i.left + i.right),
    height: m.height * (1 + i.bottom + i.top),
  };
}

/**
 * The callout's frame outline as a closed polygon, in canonical space.
 *
 * ## Why every consumer must call this
 *
 * Canvas, the PDF export bake, hit-testing and bounds all need the same
 * outline. `engine/render/cloud.ts` was extracted for precisely this reason
 * after canvas and export drifted apart on revision clouds and saved files
 * stopped matching the screen. Same hazard here, same remedy.
 *
 * ## Which shapes are drawn
 *
 * Only **Triangle** — the one value verified against a real Revu file
 * (`BB_test.pdf` page 1, `/Shape /Triangle`). Any other name falls back
 * to a rectangle, which is what all callouts drew before frames existed, so an
 * unknown shape is never worse than the old behaviour; and since
 * {@link CalloutMarkup.frameShape} keeps Revu's raw name untouched, it still
 * exports back as itself rather than being flattened to a box. Adding a shape
 * is a case in this function and nothing else.
 *
 * Always returns a polygon — a plain rectangular callout gets its four corners —
 * so callers have one drawing path instead of a shape branch in each of them.
 */
export function calloutFramePoints(m: CalloutMarkup): Point[] {
  const b = calloutFrameBox(m);
  const x1 = b.x + b.width;
  const y1 = b.y + b.height;

  if (m.frameShape && /^triangle$/i.test(m.frameShape)) {
    // Apex centred on the top edge, base along the bottom — how Revu builds it:
    // on the fixture the text box's two TOP corners land exactly on the slanted
    // edges, putting the text in the widest part of the triangle it can occupy.
    return [
      { x: (b.x + x1) / 2, y: y1 },
      { x: b.x, y: b.y },
      { x: x1, y: b.y },
    ];
  }
  return [
    { x: b.x, y: b.y },
    { x: x1, y: b.y },
    { x: x1, y: y1 },
    { x: b.x, y: y1 },
  ];
}

/** Where a callout leader visually attaches to the box: the intersection of the
 *  ray from the box centre toward `target` with the box rectangle edge. */
export function calloutBoxAnchor(m: CalloutMarkup, target: Point): Point {
  const cx = m.x + m.width / 2;
  const cy = m.y + m.height / 2;
  const dx = target.x - cx;
  const dy = target.y - cy;
  const hw = m.width / 2 || 1;
  const hh = m.height / 2 || 1;
  if (dx === 0 && dy === 0) return { x: cx, y: cy };
  // Scale the direction so the larger normalized component lands on ±1 (the edge).
  const scale = 1 / Math.max(Math.abs(dx) / hw, Math.abs(dy) / hh);
  return { x: cx + dx * scale, y: cy + dy * scale };
}

/**
 * Where a leader should meet a markup it is ATTACHED to: the point on that
 * markup's bounding box along the ray from its centre toward `from`.
 *
 * The same construction as {@link calloutBoxAnchor}, applied to the target
 * instead of the callout — so the leader lands ON the cloud's edge facing the
 * callout rather than at its centre or a fixed corner.
 */
export function attachAnchor(target: Markup, from: Point): Point {
  const b = markupBounds(target);
  const cx = (b.minX + b.maxX) / 2;
  const cy = (b.minY + b.maxY) / 2;
  const dx = from.x - cx;
  const dy = from.y - cy;
  const hw = (b.maxX - b.minX) / 2 || 1;
  const hh = (b.maxY - b.minY) / 2 || 1;
  if (dx === 0 && dy === 0) return { x: cx, y: cy };
  const scale = 1 / Math.max(Math.abs(dx) / hw, Math.abs(dy) / hh);
  return { x: cx + dx * scale, y: cy + dy * scale };
}

/**
 * The full polyline of a callout leader `i`: its origin (a fixed break point if
 * set, else the box-edge attach point) followed by the leader's own points.
 *
 * When the leader is ATTACHED (see {@link CalloutMarkup.leaderAttach}) and a
 * `resolve` is supplied, the TIP is recomputed from the target's live bounds
 * rather than read from storage — so moving or stretching the cloud drags the
 * leader with it. Callers with no access to the page's markups pass nothing and
 * get the stored tip, which is the correct fallback for a free leader.
 */
export function calloutLeaderChain(
  m: CalloutMarkup,
  i: number,
  resolve?: (id: string) => Markup | undefined,
): Point[] {
  const leader = m.leaders[i];
  if (!leader || leader.length === 0) return [];
  const origin = m.leaderOrigins?.[i] ?? calloutBoxAnchor(m, leader[0]);
  const pts = leader.slice();
  const attachId = m.leaderAttach?.[i];
  if (attachId && resolve) {
    const target = resolve(attachId);
    // A target that has been deleted falls back to the stored tip rather than
    // collapsing the leader to nothing.
    if (target && target.id !== m.id) {
      const from = pts.length > 1 ? pts[pts.length - 2] : origin;
      pts[pts.length - 1] = attachAnchor(target, from);
    }
  }
  return [origin, ...pts];
}

/** Flatten a callout's leader points to a stable (leader, pt) index list — the
 *  order the `L${i}` grips use. */
export function calloutLeaderPointRefs(m: CalloutMarkup): { leader: number; pt: number }[] {
  const out: { leader: number; pt: number }[] = [];
  m.leaders.forEach((ld, li) => ld.forEach((_, pi) => out.push({ leader: li, pt: pi })));
  return out;
}

/** The full polyline of an arrow branch `i`: its origin (a fixed break point if
 *  set, else the shared tail) followed by the branch's own points. */
export function arrowBranchChain(m: ArrowMarkup, i: number): Point[] {
  const branch = m.branches?.[i];
  if (!branch) return [];
  const origin = m.branchOrigins?.[i] ?? { x: m.x1, y: m.y1 };
  return [origin, ...branch];
}

/** Flatten an arrow's branch points to a stable (branch, pt) index list — the
 *  order the `B${i}` grips use. */
export function arrowBranchPointRefs(m: ArrowMarkup): { branch: number; pt: number }[] {
  const out: { branch: number; pt: number }[] = [];
  (m.branches ?? []).forEach((br, bi) => br.forEach((_, pi) => out.push({ branch: bi, pt: pi })));
  return out;
}

function centroidOf(pts: Point[]): Point {
  if (pts.length === 0) return { x: 0, y: 0 };
  let sx = 0;
  let sy = 0;
  for (const p of pts) {
    sx += p.x;
    sy += p.y;
  }
  return { x: sx / pts.length, y: sy / pts.length };
}

/** The DEFAULT (un-offset) canonical anchor of a measurement's value label:
 *  the offset dim-line midpoint for a Length Dimension, the line midpoint for a
 *  Length, or the centroid for a poly/area. Null for non-labelled markups. */
export function measureLabelBase(m: Markup): Point | null {
  // A Diameter / Radius / Angle is an ordinary shape flagged as a measurement
  // (see `measureAs`), so its label anchors off the geometry rather than the
  // type: the centre for a diameter, the path's midpoint for a radius, and the
  // VERTEX for an angle — which is the one point an angle is actually about.
  if (m.measureAs) {
    if (m.measureAs === "diameter" && m.type === "ellipse") return { x: m.cx, y: m.cy };
    const pts = "points" in m && Array.isArray(m.points) ? (m.points as Point[]) : [];
    if (m.measureAs === "angle" && pts.length >= 3) return pts[1];
    if (pts.length >= 2) return { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
    return null;
  }
  switch (m.type) {
    case "lengthdim": {
      const { ap, bp } = lengthDimPoints(m);
      return { x: (ap.x + bp.x) / 2, y: (ap.y + bp.y) / 2 };
    }
    case "length":
      return { x: (m.x1 + m.x2) / 2, y: (m.y1 + m.y2) / 2 };
    case "polylength":
    case "area":
      return centroidOf(m.points);
    default:
      return null;
  }
}

/** A measurement's value-label centre = its base anchor + the manual drag offset
 *  (labelDx/labelDy). Shared by the renderer and the label grip so they align. */
export function measureLabelAnchor(m: Markup): Point | null {
  const base = measureLabelBase(m);
  if (!base) return null;
  return { x: base.x + (m.labelDx ?? 0), y: base.y + (m.labelDy ?? 0) };
}

/** Canonical centre of a Length Dimension's label (typed convenience). */
export function lengthDimLabelAnchor(m: LengthDimMarkup): Point {
  return measureLabelAnchor(m)!;
}

/** Markups defined by a vertex array (share editing/rendering paths). */
export type PolyMarkup = PolylineMarkup | PolygonMarkup | PenMarkup | PolylengthMarkup | AreaMarkup;
export const isPolyMarkup = (m: Markup): m is PolyMarkup =>
  m.type === "polyline" ||
  m.type === "polygon" ||
  m.type === "pen" ||
  m.type === "polylength" ||
  m.type === "area";

/**
 * **The chain of points a poly markup DRAWS as** — the single owner of that
 * question, for the renderer, both exporters and the hit-test alike.
 *
 * Today it is the identity: every poly draws as its own vertices, so this
 * returns `m.points` and nothing behaves differently. It exists as a **seam**
 * for §722 Convert Control Point, which makes a vertex a corner *or an arc*:
 * a curved polyline's drawn chain will then be its flattened curve while its
 * `points` stay the control vertices.
 *
 * ## ⚠⚠ Why a seam and not a split
 *
 * `polyline` and `pen` share one `case` body in **three** places —
 * `render/MarkupRenderer.ts`, `export/exportPdf.ts` and `geometry/hitTest.ts`.
 * `docs/CONTROL_POINT_COST.md` originally said to *split all three or none*,
 * reasoning that curvature applied to a shared body would reach Pen (which is
 * out of scope), while splitting and missing one file would leave a poly that
 * **draws curved and hit-tests straight**.
 *
 * ⚠ That hazard is real and the remedy was wrong: splitting means three
 * duplicated bodies, and a second copy of a rule is the defect this repo keeps
 * paying for (`TEXT_PAD`; the `markupText` exclusion list, same day). Routing
 * every site through ONE function removes the hazard outright — a poly cannot
 * draw and hit-test differently, because there is only one answer to read.
 * The per-type difference lives here, once.
 *
 * ⚠ `arcPoints` above is the same pattern already shipped: `case "arc"` gets a
 * flattened chain and strokes it exactly like a polyline.
 *
 * ⚠ Callers that need the CONTROL vertices — grips, vertex insert/remove,
 * `nearestPolyVertex` — must keep reading `m.points`. This is the *drawn*
 * chain, and after §722 the two stop being the same array.
 */
export function polyChain(m: PolyMarkup, segments = 64): Point[] {
  const pts = m.points as PolyVertex[];
  const n = pts.length;
  // Only polyline/polygon carry curvature, and an arc needs three points.
  if (n < 3 || (m.type !== "polyline" && m.type !== "polygon")) return pts;
  if (!pts.some((v) => v.arc)) return pts; // the overwhelmingly common case

  const closed = m.type === "polygon";
  const at = (k: number): PolyVertex => pts[((k % n) + n) % n];
  const flat = (v: Point): Point => ({ x: v.x, y: v.y });

  const out: Point[] = [flat(pts[0])];
  // Segments to traverse: a polygon closes back onto its first vertex.
  const total = closed ? n : n - 1;
  let i = 0;
  let done = 0;
  while (done < total) {
    const b = at(i + 1);
    // An arc consumes TWO segments (prev→this and this→next), so it needs two
    // left. ⚠ On an OPEN chain the last vertex has no `next`, so it cannot be
    // an arc and stays a corner — deliberately, not an oversight: there is no
    // third point to fit a circle through.
    // ⚠ `arcInterior` returns null when the three points are COLLINEAR, and the
    // fall-through matters: an arc consumes two segments, so treating a
    // degenerate one as an arc anyway would emit `at(i+2)` and silently DROP
    // the middle vertex. Visually identical — and one vertex short in
    // `/Vertices` and every other exporter. Caught by its own test.
    const interior = b.arc && done + 2 <= total ? arcInterior(at(i), b, at(i + 2), segments) : null;
    if (interior) {
      out.push(...interior, flat(at(i + 2)));
      i += 2;
      done += 2;
    } else {
      out.push(flat(b));
      i += 1;
      done += 1;
    }
  }
  // A polygon's walk returns to its first vertex; the renderer closes the path,
  // so emitting it twice would double the seam.
  if (closed) out.pop();
  return out;
}

/**
 * The INTERIOR samples of the arc a→b→c — both endpoints excluded, because the
 * caller already has them and a duplicated point is a zero-length segment that
 * some stroke joins render as a pip.
 *
 * ⚠ Collinear points return **null**, and the caller then treats the vertex as
 * an ordinary corner. A vertex marked as an arc but dragged into line with its
 * neighbours IS a straight line — the correct picture, not an error. ⚠⚠ Null
 * rather than an empty array on purpose: an empty interior still looks like a
 * successful arc to the caller, which would consume two segments and drop the
 * middle vertex.
 */
function arcInterior(a: Point, b: Point, c: Point, segments: number): Point[] | null {
  const circ = circleThrough(a, c, b); // a→c passing through b
  if (!circ) return null;
  const twoPi = Math.PI * 2;
  const steps = Math.max(
    2,
    Math.min(256, Math.ceil((Math.abs(circ.sweep) / twoPi) * segments) + 1),
  );
  const out: Point[] = [];
  for (let k = 1; k < steps; k++) {
    const t = circ.start + circ.sweep * (k / steps);
    out.push({ x: circ.cx + circ.r * Math.cos(t), y: circ.cy + circ.r * Math.sin(t) });
  }
  return out;
}

export const DEFAULT_STYLE: MarkupStyle = {
  strokeColor: "#ff3b30",
  strokeWidth: 2,
  strokeOpacity: 1,
  fillColor: null,
  fillOpacity: 0.2,
  lineStyle: "solid",
};

export const newId = (): MarkupId => crypto.randomUUID();

/** A z-order operation for the markups array (later in the array = drawn on top). */
export type ZOrderOp = "front" | "back" | "forward" | "backward";

/** Return a new markups array with markup `id` moved per `op`. "front"/"back"
 *  move to the array end/start; "forward"/"backward" swap past the next/previous
 *  markup ON THE SAME PAGE (so cross-page order is untouched). */
export function reorderForZ(markups: Markup[], id: MarkupId, op: ZOrderOp): Markup[] {
  const i = markups.findIndex((m) => m.id === id);
  if (i < 0) return markups;
  const m = markups[i];
  const arr = markups.filter((_, idx) => idx !== i);
  if (op === "front") return [...arr, m];
  if (op === "back") return [m, ...arr];
  if (op === "forward") {
    let j = i; // first same-page markup now at/after i
    while (j < arr.length && arr[j].page !== m.page) j++;
    if (j >= arr.length) return [...arr, m];
    arr.splice(j + 1, 0, m);
    return arr;
  }
  // backward
  let j = i - 1;
  while (j >= 0 && arr[j].page !== m.page) j--;
  if (j < 0) return [m, ...arr];
  arr.splice(j, 0, m);
  return arr;
}

export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

function pointsBounds(points: Point[]): Bounds {
  if (points.length === 0) return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  let minX = points[0].x;
  let minY = points[0].y;
  let maxX = points[0].x;
  let maxY = points[0].y;
  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY };
}

/** Markups that support a display rotation about their centre. */
export function isRotatable(m: Markup): boolean {
  return (
    m.type === "rectangle" ||
    m.type === "text" ||
    m.type === "ellipse" ||
    m.type === "polygon" ||
    m.type === "polyline" ||
    m.type === "pen" ||
    m.type === "arc" ||
    m.type === "symbol" ||
    m.type === "image"
  );
}

/** A markup's display rotation (radians, canonical CCW); 0 if not rotated.
 *  Ellipse uses its own `angle`; the rest use an optional `rotation`. */
export function markupRotation(m: Markup): number {
  if (m.type === "ellipse") return m.angle;
  return (m as { rotation?: number }).rotation ?? 0;
}

/** Set a markup's display rotation (writes `angle` for ellipse, else `rotation`). */
export function setMarkupRotation(m: Markup, r: number): Markup {
  if (m.type === "ellipse") return { ...m, angle: r };
  return { ...m, rotation: r } as Markup;
}

/** Rotate a point about a centre by `a` radians (canonical CCW). */
export function rotatePoint(p: Point, c: Point, a: number): Point {
  const cos = Math.cos(a);
  const sin = Math.sin(a);
  const dx = p.x - c.x;
  const dy = p.y - c.y;
  return { x: c.x + dx * cos - dy * sin, y: c.y + dx * sin + dy * cos };
}

/** Axis-aligned canonical bounds (rotation ignored for the P1 ellipse AABB). */
export function markupBounds(m: Markup): Bounds {
  switch (m.type) {
    case "rectangle":
    case "redaction":
    case "text":
    case "highlight":
    case "symbol":
    case "image":
    case "model3d":
    case "legend":
    case "note":
    case "flag":
      return { minX: m.x, minY: m.y, maxX: m.x + m.width, maxY: m.y + m.height };
    case "ellipse": {
      const ax = Math.abs(m.rx);
      const ay = Math.abs(m.ry);
      return { minX: m.cx - ax, minY: m.cy - ay, maxX: m.cx + ax, maxY: m.cy + ay };
    }
    case "arrow":
      return pointsBounds([
        { x: m.x1, y: m.y1 },
        ...(m.waypoints ?? []),
        { x: m.x2, y: m.y2 },
        ...(m.branches ?? []).flat(),
      ]);
    case "line":
    case "length":
      return {
        minX: Math.min(m.x1, m.x2),
        minY: Math.min(m.y1, m.y2),
        maxX: Math.max(m.x1, m.x2),
        maxY: Math.max(m.y1, m.y2),
      };
    case "polyline":
    case "polygon":
    case "pen":
    case "polylength":
    case "area":
      return pointsBounds(m.points);
    case "count":
      return { minX: m.x - COUNT_BOUND, minY: m.y - COUNT_BOUND, maxX: m.x + COUNT_BOUND, maxY: m.y + COUNT_BOUND };
    case "lengthdim": {
      const { a, b, ap, bp } = lengthDimPoints(m);
      return pointsBounds([a, b, ap, bp]);
    }
    case "arc":
      return pointsBounds(arcPoints(m));
    case "callout":
      // The FRAME, not the text box: a triangle frame reaches well outside the
      // text it wraps, and bounding only the text would leave the selection
      // outline cutting through the callout the user can see.
      return pointsBounds([...calloutFramePoints(m), ...m.leaders.flat()]);
  }
}

/** Centre of a markup's (unrotated) bounding box — the pivot for rotation. */
export function markupCenter(m: Markup): Point {
  const b = markupBounds(m);
  return { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 };
}

/** Ids of every markup in the same group as `id` (just `[id]` if it's ungrouped
 *  or missing). Used to expand a click/marquee selection to the whole group. */
export function groupSiblingIds(markups: readonly Markup[], id: string): string[] {
  const m = markups.find((x) => x.id === id);
  if (!m || !m.groupId) return [id];
  return markups.filter((x) => x.groupId === m.groupId).map((x) => x.id);
}

/**
 * Recompute every attached connector endpoint from its target's live bounds.
 *
 * Applied ONCE where a page's markups are read for drawing, hit-testing or
 * baking, so every consumer downstream sees resolved geometry without a resolver
 * threaded through it. Returns the input array unchanged when nothing is
 * attached, which is the case for all but a handful of markups on a real sheet.
 */
export function resolveConnectors(markups: readonly Markup[]): Markup[] {
  let touched = false;
  const byId = new Map(markups.map((m) => [m.id, m]));
  const out = markups.map((m) => {
    if (!m.endAttach || (m.type !== "line" && m.type !== "arrow")) return m;
    const startT = m.endAttach[0] ? byId.get(m.endAttach[0]) : undefined;
    const endT = m.endAttach[1] ? byId.get(m.endAttach[1]) : undefined;
    if ((!startT || startT.id === m.id) && (!endT || endT.id === m.id)) return m;
    const a = { x: m.x1, y: m.y1 };
    const b = { x: m.x2, y: m.y2 };
    // Each end aims at the OTHER end, so the line meets each shape on the side
    // facing its partner rather than at a fixed corner.
    const na = startT && startT.id !== m.id ? attachAnchor(startT, b) : a;
    const nb = endT && endT.id !== m.id ? attachAnchor(endT, na) : b;
    if (na.x === a.x && na.y === a.y && nb.x === b.x && nb.y === b.y) return m;
    touched = true;
    return { ...m, x1: na.x, y1: na.y, x2: nb.x, y2: nb.y } as Markup;
  });
  return touched ? out : (markups as Markup[]);
}

/**
 * Is this group a COMPOSITE — parts joined by a leader, rather than one drawing?
 *
 * Revu's Cloud+ is a cloud and a callout grouped: in Revu you resize the cloud,
 * move the caption, and the leader follows. A tool-chest stamp (Door Tag,
 * Equipment Tag) is the opposite — one drawing whose pieces have no business
 * moving relative to each other, and the whole reason grouping was added was to
 * stop such a stamp importing as loose parts.
 *
 * Holding a `callout` is what tells them apart: a callout exists to point at
 * something, so a group containing one is parts-plus-connector by construction.
 *
 * The group is KEPT either way — it still round-trips, still lists together, and
 * still moves as a unit when you select the whole thing. What this changes is
 * that a composite's parts can be selected, moved and resized on their own,
 * which is what Revu does and what a rigid group cannot express.
 */
export function isCompositeGroup(markups: readonly Markup[], groupId: string | undefined): boolean {
  if (!groupId) return false;
  return markups.some(
    (m) =>
      m.groupId === groupId &&
      // A callout points at something by definition. An attached line has been
      // identified as the connector of a bubble-and-text composite — Revu's
      // "detail callout", which contains no callout markup at all.
      //
      // ⚠ The type check is not redundant. `endAttach` lives on the shared meta,
      // so without it a stray value on any shape would silently promote its
      // group to a composite — and this predicate drives three behaviours at
      // once (part-vs-group selection, own grips, spread-vs-scale).
      (m.type === "callout" ||
        ((m.type === "line" || m.type === "arrow") && (m.endAttach?.some(Boolean) ?? false))),
  );
}
