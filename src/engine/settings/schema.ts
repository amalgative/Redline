import { z } from "zod";
import { DEFAULT_MARKUP_STATUSES } from "../scene/markup";
import { LINE_STYLES } from "../scene/markup";
import { DEFAULT_STRUCTURE } from "../bookmarks/structures";
import type { BookmarkStructure, StructureNode } from "../bookmarks/structures";
import { HEX6, MAX_PALETTE_COLORS } from "../palettes/palettes";
import { MAX_SET_NAME } from "../palettes/setRules";
import { MAX_STYLES_PER_SET, normalizeStyle } from "../palettes/lineStyleSets";
import { MAX_PATTERNS_PER_SET, normalizePattern } from "../palettes/hatchSets";
import { HATCH_IDS, type HatchId } from "../scene/hatch";

const DEFAULT_STATUSES = [...DEFAULT_MARKUP_STATUSES];

/**
 * Portable user settings template. Human-readable JSON that stores drawing
 * defaults, text/dimension styles, the user signature, and custom tools. It can
 * be exported/imported across machines. Every field uses `.catch(...)` so a
 * malformed or outdated file degrades to defaults per-field instead of failing
 * (spec §settings validation — `spec.md:149`, `## settings - todo`).
 *
 * ## ⚠⚠⚠ THE POLICY'S DOMAIN, WHICH WAS NEVER STATED
 *
 * The spec requires three things: *"strip that key, **log a warning**, and apply
 * the system default … rather than crashing the entire application."* This file
 * implemented strip-and-default and **never implemented the warning**, so a
 * replacement was invisible — and `App.tsx`'s autosave then wrote the degraded
 * value back over the user's file 800 ms later. One malformed key cost the whole
 * file, permanently, on disk. `parseSettingsChecked` below is that missing
 * clause; the boot loader refuses to overwrite what it could not read.
 *
 * ⚠⚠ **The policy is not wrong; its DOMAIN was never stated.** The spec reasoned
 * about *"user typed 'five' instead of 5 for line weight"* — a hand-edited SCALAR
 * PREFERENCE, where the default is as good as the value it replaced. That
 * reasoning was then applied to 180 fields, including content nothing can
 * reconstruct. So, stated as a domain rather than an exception list, because a
 * list goes stale the first time somebody adds a field and a domain tells them
 * how to classify the one they are adding:
 *
 * ▶ **`.catch` is for PREFERENCES** — orderings, toggles, sizes, colours, style
 *   defaults — where losing the value costs a click and the default is as good.
 * ▶ **`.catch` is NOT for CONTENT the user authored** — a dictionary, saved
 *   presets, a built structure — which nothing in the app can reconstruct, and
 *   whose silent replacement is indistinguishable from a user who never had one.
 * ▶ ⚠⚠ **And there is a third class: CONTENT THAT LEAVES THE BUILDING.**
 *   `signature.name` is the author of every markup (`tools/tools.ts`) and is
 *   written to `/T` on exported annotations (`export/pdfAnnots.ts`, §12.5.2). A
 *   silent replacement there is not unrecoverable-in-practice but
 *   unrecoverable-in-principle: the wrong value is already in documents other
 *   people hold. **That is what justifies failing loudly rather than logging.**
 *
 * ⚠ Element-wise filtering (one bad word costing one word rather than the whole
 * dictionary) is NOT implemented — measured: one bad entry currently discards the
 * entire collection. Deferred to its own commit; see `docs/SETTINGS_CATCH_AUDIT.md`.
 *
 * Pattern: each section has a base `*Object` (a ZodObject, so `.partial()` works
 * for overrides) plus a `*Schema` = `Object.default({})` used where a whole
 * section may be missing.
 */

/** ⚠ DERIVED from `scene/markup.ts`'s `LINE_STYLES` — see the note there. */
export const LineStyleSchema = z.enum(LINE_STYLES);


/**
 * An array whose BAD ELEMENTS ARE DROPPED, rather than costing the collection.
 *
 * ## ⚠⚠⚠ WHY: `.catch([])` ON AN ARRAY IS ALL-OR-NOTHING
 *
 * Measured 2026-09-07: `spellUserWords: ["arris", 42, "mullion"]` did not lose
 * the bad entry — **it lost all three.** One fat-fingered word in a hand-edited
 * file cost the entire dictionary; one malformed preset cost every preset. That
 * is the loss Draft challenged, and it is larger than the field that broke.
 *
 * ## ⚠⚠ WHERE THIS IS RIGHT, AND WHERE IT IS NOT — the decision, not a sweep
 *
 * ▶ **Element-wise is right where the elements are INDEPENDENT** — a dictionary,
 *   saved presets, custom columns, saved scales. Two words are strictly better
 *   than none, and no word's meaning depends on the others.
 * ▶ ⛔ **Element-wise is WRONG where the collection is a STRUCTURE whose meaning
 *   depends on being complete** — an ORDERING (`toolGroupOrder`,
 *   `activityPanelOrder`, `categoryOrder`), a visibility list, or the node TREE
 *   inside a Structure. An ordering with a hole is not a partial success; it is
 *   a different ordering nobody chose, and resetting to the default is the more
 *   honest failure. Those keep plain `.catch`.
 *
 * ⚠ The dropped element is NOT silent: the array comes back shorter, and
 * `replacedFields` reports the path with both lengths — `array[3] -> array[2]`
 * is distinguishable from `array[3] -> array[0]`. The boot loader treats any
 * report as a degraded load, so **a single dropped word still suppresses the
 * write-back**: the file on disk still contains something we could not read, and
 * overwriting it would still lose it. That is deliberate, not inherited.
 */
const survivors = <T extends z.ZodTypeAny>(item: T) =>
  z.array(z.unknown()).transform((a) =>
    a
      .map((v) => item.safeParse(v))
      .filter((r) => r.success)
      .map((r) => (r as { data: z.infer<T> }).data),
  );

const StyleObject = z.object({
  strokeColor: z.string().catch("#ff3b30"),
  strokeWidth: z.number().positive().catch(2),
  strokeOpacity: z.number().min(0).max(1).catch(1),
  fillColor: z.string().nullable().catch(null),
  fillOpacity: z.number().min(0).max(1).catch(0.2),
  lineStyle: LineStyleSchema.catch("solid"),
  /** Dash / revision-cloud scale multiplier. */
  dashScale: z.number().positive().catch(1),
  /** No outline — draw fill only. */
  noStroke: z.boolean().catch(false),
  /** Arrow terminator style (used by the Arrow tool). */
  arrowHead: z.enum(["arrow", "open", "dot", "bar", "none"]).catch("arrow"),
  /** Callout leader colour (independent of the box outline); absent = stroke. */
  leaderColor: z.string().optional(),
  /** Measurement label font size (px). */
  labelSize: z.number().positive().catch(11),
  /** End-tick style for a plain Length. */
  tickStyle: z.enum(["tick", "dot", "none"]).catch("tick"),
  /** Length Dimension terminator. */
  dimEnd: z.enum(["arrow", "tick", "dot", "tickarrow", "tickdash", "none"]).catch("arrow"),
  /** Dimension label styling. */
  labelColor: z.string().optional(),
  labelBg: z.string().nullable().optional(),
  labelBgOpacity: z.number().min(0).max(1).catch(1),
  labelPos: z.enum(["above", "on", "below"]).catch("on"),
  labelComment: z.string().catch(""),
  labelCommentPos: z.enum(["before", "after", "above", "below"]).catch("after"),
  /** Rotate the dimension label parallel to the dim line. */
  labelRotate: z.boolean().catch(false),
  /** Break the dimension line with a gap behind the label. */
  labelGap: z.boolean().catch(false),
  /** Multi-segment: show a length label on each segment. */
  showSegmentLabels: z.boolean().catch(false),
  /** Multi-segment: show the overall total label. */
  showTotalLabel: z.boolean().catch(true),
  /**
   * §978 Area: draw the measurement's geometric centre. Defaults OFF, per the
   * spec's "When enabled".
   *
   * ⚠ This object is a plain `z.object`, so it STRIPS unknown keys: without an
   * entry here `setToolShape({ showCentroid })` would be silently discarded on
   * the next parse and the tool default would never stick — a control that
   * appears to work and forgets. The neighbouring `showTotalLabel` is the
   * pattern; note the inverted default.
   */
  showCentroid: z.boolean().catch(false),
  /**
   * §"Hatch / fill patterns" as a TOOL DEFAULT. ⛔⛔ **These were missing until 2026-10-02**,
   * and this object strips what it does not name — so choosing a hatch with nothing selected
   * set the armed tool's default for the session and was DISCARDED on the next parse: the
   * `showCentroid` note above, met again. Found while adding the custom pattern beside them.
   * ⚠ Optional, absent = a flat fill; an unknown name is dropped, not guessed.
   */
  hatch: z
    .custom<HatchId>((v) => typeof v === "string" && (HATCH_IDS as readonly string[]).includes(v))
    .optional()
    .catch(undefined),
  hatchScale: z.number().positive().optional().catch(undefined),
  /** §725 — a custom line style's SNAPSHOT as a tool default, through its own validator or not at all. */
  customLine: z
    .unknown()
    .transform((v) => (v === undefined ? undefined : (normalizeStyle(v) ?? undefined)))
    .optional(),
  /** §796 — a custom pattern's SNAPSHOT, through the palette's own validator or not at all. */
  customHatch: z
    .unknown()
    .transform((v) => (v === undefined ? undefined : (normalizePattern(v) ?? undefined)))
    .optional(),
});
export const StyleDefaultsSchema = StyleObject.default({});
export type StyleDefaults = z.infer<typeof StyleObject>;

const TextObject = z.object({
  fontFamily: z.string().catch("Helvetica"),
  fontSize: z.number().positive().catch(12),
  color: z.string().catch("#111111"),
  bold: z.boolean().catch(false),
  italic: z.boolean().catch(false),
  underline: z.boolean().catch(false),
  lineHeight: z.number().positive().catch(1.2),
  align: z.enum(["left", "center", "right"]).catch("left"),
  /** Default text-box highlight colour, or null for none. */
  highlight: z.string().nullable().catch(null),
  /** When on, every text box auto-sizes to fit its content (height, and width for
   *  short lines). Off (default) = a click-dragged box keeps the size you drew. */
  fitToText: z.boolean().catch(false),
});
export const TextDefaultsSchema = TextObject.default({});
export type TextDefaults = z.infer<typeof TextObject>;

export const UnitSystemSchema = z.enum(["imperial", "metric", "pixel"]);
export const ImperialUnitSchema = z.enum(["feet-inches", "inches", "feet-decimal"]);
export const MetricUnitSchema = z.enum(["millimeter", "centimeter", "meter", "kilometer"]);

export const FractionalPrecisionSchema = z.union([
  z.literal(2),
  z.literal(4),
  z.literal(8),
  z.literal(16),
  z.literal(32),
  z.literal(64),
]);

/** Global measurement units, consumed by the measurement/takeoff engine (P2).
 *  These are the DEFAULTS for new calibrations; the display format derives from
 *  system + imperialUnit/metricUnit (spec §26 FormatSettings). */
const UnitsObject = z.object({
  system: UnitSystemSchema.catch("imperial"),
  imperialUnit: ImperialUnitSchema.catch("feet-inches"),
  metricUnit: MetricUnitSchema.catch("millimeter"),
  /** Denominator for architectural fractions (1/2"…1/64"). */
  fractionalPrecision: FractionalPrecisionSchema.catch(16),
  /** Decimal places for decimal styles. */
  decimalPlaces: z.number().int().min(0).max(6).catch(2),
  /** Append unit symbols (', ", m, SF, …). */
  showUnits: z.boolean().catch(true),
});
export const UnitsSchema = UnitsObject.default({});
export type Units = z.infer<typeof UnitsObject>;

const DimensionObject = z.object({
  dimensionType: z.enum(["linear", "aligned", "angular", "radial", "diameter"]).catch("linear"),
  color: z.string().catch("#111111"),
  lineWidth: z.number().positive().catch(1),
  arrowStyle: z.enum(["arrow", "tick", "dot"]).catch("arrow"),
  textStyle: TextDefaultsSchema,
  precision: z.number().int().min(0).max(8).catch(2),
  showUnits: z.boolean().catch(true),
  // "auto" inherits the global units; otherwise override per dimension style.
  unitSystem: z.enum(["auto", "imperial", "metric", "pixel"]).catch("auto"),
  imperialUnit: ImperialUnitSchema.catch("feet-inches"),
  metricUnit: MetricUnitSchema.catch("millimeter"),
});
export const DimensionStyleSchema = DimensionObject.default({});
export type DimensionStyle = z.infer<typeof DimensionObject>;

const SignatureObject = z.object({
  name: z.string().catch(""),
  title: z.string().catch(""),
  imageDataUrl: z.string().nullable().catch(null),
});
export const SignatureSchema = SignatureObject.default({});
export type SignatureSettings = z.infer<typeof SignatureObject>;

export const CustomToolSchema = z.object({
  id: z.string(),
  name: z.string().catch("Tool"),
  baseTool: z
    .enum([
      "line", "rectangle", "ellipse", "arrow", "text", "polyline", "polygon", "symbol",
      // Measurement / takeoff base tools — a preset carries a subject/label so an
      // estimator's runs land pre-tagged and roll up in the Markups List.
      "length", "multilength", "perimeter", "area", "count",
      // A composite stamp: places the markups in `markups[]` as a locked group.
      "group",
    ])
    .catch("rectangle"),
  style: StyleObject.partial().catch({}),
  text: TextObject.partial().optional(),
  /** For a `symbol` base: which library glyph this tool places (engine/symbols). */
  symbolId: z.string().optional(),
  /** For a `group` base (composite stamp): the captured markups, normalised so the
   *  group's min-corner is at the origin. Placement drops copies at the click with
   *  a fresh shared groupId. Stored loosely (markups aren't zod-modelled). */
  markups: z.array(z.any()).optional(),
  /** For a measurement base: the default Subject applied to markups this tool
   *  draws (so quantities group by trade/item in the Markups List). */
  subject: z.string().optional(),
  /** For a measurement base: an optional short Label shown on the markup. */
  label: z.string().optional(),
  /** For a measurement base: a default takeoff Depth (display length unit) — a
   *  linear run's material width (Wall Area = length × depth) or an area's
   *  thickness (Volume = area × depth). Lets a preset ship a "custom width". */
  depth: z.number().optional(),
  /** Name of the user-created My Tools section this tool lives in (absent =
   *  ungrouped, shown directly under My Tools). */
  section: z.string().optional(),
});
export type CustomTool = z.infer<typeof CustomToolSchema>;

const ToolDefaultsObject = z.object({
  global: StyleDefaultsSchema,
  line: StyleObject.partial().catch({}),
  rectangle: StyleObject.partial().catch({}),
  ellipse: StyleObject.partial().catch({}),
  arrow: StyleObject.partial().catch({}),
  /** Polyline / polygon style overrides — so a Toolbox tool of either base can
   *  carry its own appearance (resolveToolStyle keys by tool id). */
  polyline: StyleObject.partial().catch({}),
  polygon: StyleObject.partial().catch({}),
  /** Symbol-placement style (stroke colour/width for library glyphs). */
  symbol: StyleObject.partial().catch({}),
  /** Shared style override for ALL measurement tools (length/area/count/…) — so
   *  takeoff markups read distinctly from annotations. Seeded a measurement blue;
   *  unset fields fall back to `global`. */
  measure: StyleObject.partial().catch({}).default({ strokeColor: "#1e88e5" }),
});
export const ToolDefaultsSchema = ToolDefaultsObject.default({});
export type ToolDefaults = z.infer<typeof ToolDefaultsObject>;

export type OverridableTool = "line" | "rectangle" | "ellipse" | "arrow";

/** Tool ids that share the `measure` style override. */
export const MEASURE_TOOL_IDS = new Set([
  "length",
  "multilength",
  "perimeter",
  "area",
  "count",
  "lengthdim",
  "dimension",
  // §1022 — "Dynamic Fills have no properties of their own. Instead, they have
  // the properties of the measurement they are used to create." A fill is built
  // with `resolveToolStyle(settings, "area")`, i.e. the `measure` slot, so
  // Dynamic Fill has to resolve to that slot too. Without it, arming the tool
  // showed and wrote the GLOBAL slot: you set a colour and the fill came out a
  // different one, with the quick-settings bar reporting the colour you chose.
  "dynamicfill",
]);

const AppObject = z.object({
  autoSaveInterval: z.number().min(0).max(600).catch(5), // seconds; 0 = off (document autosave)
  /**
   * Commit to the `.amed` version history on every autosave (`spec_hard.md`
   * §H2.5).
   *
   * ⚠ **Default OFF, and that is the decision, not a placeholder.** Autosave
   * writes markup deltas continuously; committing on that tick produces
   * thousands of meaningless `v0.00.NNN` entries "that hides the four revisions
   * anyone cares about". A commit is an explicit act. See
   * `engine/version/cadence.ts`.
   */
  autoCommit: z.boolean().catch(false),
});
export const AppSchema = AppObject.default({});
export type AppSettings = z.infer<typeof AppObject>;

/**
 * UI theme. `preset` picks a built-in palette (dark/light/oled); `colors` holds
 * the effective/last-edited palette so a "custom" theme (any hand-edited color)
 * persists. Defaults mirror the built-in Dark palette (theme/themes.ts).
 */
export const ThemePresetSchema = z.enum(["dark", "light", "oled", "custom"]);
const ThemeColorsObject = z.object({
  bgApp: z.string().catch("#0f1013"),
  bgPanel: z.string().catch("#16181d"),
  bgElev: z.string().catch("#1c1f26"),
  border: z.string().catch("#2a2e37"),
  text: z.string().catch("#e6e8ec"),
  textDim: z.string().catch("#9aa0ab"),
  accent: z.string().catch("#00a2ff"),
  selection: z.string().catch("#00a2ff"),
  grip: z.string().catch("#ffffff"),
  danger: z.string().catch("#ff5c5c"),
});
const ThemeObject = z.object({
  preset: ThemePresetSchema.catch("dark"),
  colors: ThemeColorsObject.default({}),
  /** Interface size multiplier for the chrome (not the PDF canvas). */
  scale: z.number().min(0.75).max(1.75).catch(1),
  /** Selection grab-point (grip) size, in screen px. */
  gripSize: z.number().min(2).max(12).catch(4),
});
export const ThemeSchema = ThemeObject.default({});
export type ThemeSettings = z.infer<typeof ThemeObject>;

const BehaviorObject = z.object({
  revertToSelectAfterDraw: z.boolean().catch(true),
  /**
   * §358 — words the user accepted via **Add to Dictionary**.
   *
   * ⚠ In the portable settings rather than beside the document, deliberately: a
   * drafter's own vocabulary (a firm's name, a product, a local street) is
   * theirs across every sheet they open, and storing it per-document would ask
   * them the same question again on the next drawing.
   */
  spellUserWords: survivors(z.string()).catch([]),
  /**
   * §1826 **Properties Mode**. When true (the default) a captured tool stores
   * only the markup's APPEARANCE; when false — the spec's "Drawing Mode" — it
   * also stores the markup itself, so placing the tool reproduces its
   * dimensions and text rather than only its look.
   *
   * ⚠⚠ **The app was permanently in the true branch and said so NOWHERE.** The
   * toolbox engine's own docstring called itself *"the Properties Mode
   * flavour"*, so a user who saved a dimensioned callout as a tool got its
   * colour back and silently lost its size — an unstated choice, not a missing
   * feature, and the same class as §1235's revision `stackBy`.
   *
   * ⚠ Defaulted TRUE so no tool already in anyone's settings changes meaning.
   *
   * ⚠ **Scoped wider than the spec, deliberately.** §1826 lists this under the
   * Recent Tools properties menu, because Revu's Recent Tools auto-captures
   * every markup you DRAW. Ours records tools you APPLY (`applyTool` pushes to
   * `useRecentToolsStore`), so a Recent-Tools-only switch would govern nothing
   * a user recognises. It governs capture instead — the question the spec is
   * actually asking.
   */
  toolboxPropertiesMode: z.boolean().catch(true),
  /** Mouse-wheel zoom sensitivity multiplier (1 = baseline; higher = faster,
   *  up to 20×). */
  wheelZoomSpeed: z.number().min(0.25).max(20).catch(4),
  /** Zoom on a plain wheel (no Ctrl/Cmd); when false, plain wheel pans and
   *  Ctrl/Cmd+wheel zooms. */
  wheelZoomNoModifier: z.boolean().catch(false),
  /** Marquee (rubber-band) select box colours + direction. Window = fully-enclosed,
   *  crossing = anything touched. `marqueeFlip` swaps which drag direction is which
   *  (default: left→right = window, right→left = crossing, per AutoCAD). */
  marqueeWindowColor: z.string().catch("#00a2ff"),
  marqueeCrossingColor: z.string().catch("#00c878"),
  marqueeFlip: z.boolean().catch(false),
  /** Page view mode: "single" (one page, pan with the wheel) or "continuous"
   *  (the wheel steps a page at a time).
   *
   *  ⚠⚠ **`"continuous"` is NOT Feature_list §483's "Continuous Mode"**, which
   *  shows *all pages in a single column*. This renders ONE page and changes
   *  what the wheel does; `layoutPages` is still called with a single page.
   *  The UI is labelled "Scroll Through Pages" for that reason. §483 is tracked
   *  as F1 in `docs/TODO.md` — the page-stack engine it needs
   *  (`viewport/pageLayout.ts`, `stackTransform.ts`) is complete and unused.
   *  ⚠ The enum VALUE stays `"continuous"`: it is persisted in user settings,
   *  so renaming it would silently reset everyone to single-page. */
  pageViewMode: z.enum(["single", "continuous"]).catch("single"),
  /**
   * §485 **Side-by-Side** — two pages per row.
   *
   * ⚠⚠ A SEPARATE key from `pageViewMode` on purpose. The spec's four view
   * options are the cross product of "how many pages in a row" and "does the
   * stack scroll" (Single Page, Side-by-Side, Continuous, Continuous
   * Side-by-Side), and `Viewport.tsx` branches on `pageViewMode ===
   * "continuous"` in eight places where it means *"is this a scrolling
   * stack?"* — still true of Continuous Side-by-Side. Folding spreads into
   * that enum would have taken six of those branches down the wrong path.
   */
  pageSideBySide: z.boolean().catch(false),
  /**
   * §509 / §511 — sync the viewing windows across MultiView splits.
   *
   * ⚠ One key, not two booleans: §509 is *"by page index"* and §511 is
   * *"without regard to page index"*, so "both on" has no meaning and two
   * booleans would make it representable.
   */
  viewSync: z.enum(["off", "document", "page"]).catch("off"),
  /** §489 Show Cover Page in Side-by-Side — page 1 alone, shifting every pair
   *  after it so page 2 faces page 3 as it does in print. Only meaningful
   *  while `pageSideBySide` is on. */
  pageShowCoverPage: z.boolean().catch(false),
  /** Highlight tool: a click highlights the whole text run ("line") or just the
   *  word under the cursor ("word"). */
  highlightClickMode: z.enum(["line", "word"]).catch("line"),
  /**
   * §543 *Always Show Reply Indicators* — mark a markup that carries a comment
   * thread on the SHEET, not only in the Markups List.
   *
   * ⚠ Default ON, and that is the point of the feature: a consultant's reply is
   * otherwise invisible unless the Markups List happens to be open and scrolled
   * to the right row, which is how a review round trip stays one-way in practice
   * even after the thread imports correctly.
   *
   * ⚠ VIEW-only. Nothing about the indicator is written to the file — it is not
   * an interop surface, which is why it is the one reply behaviour here NOT
   * measured against Revu first.
   */
  alwaysShowReplyIndicators: z.boolean().catch(true),
  /** Sheet display — `invertPageColors` (dark sheets) and `screenDim` are the two
   *  halves of ONE mutually-exclusive control (Normal · Dim 25/50/75% · Invert).
   *  Both are VIEW-only (never saved/exported); always write them together via
   *  `applySheetDisplay` so they can't both be on.
   *
   *  Invert the PDF page raster to reduce eye strain — a smart-invert filter on
   *  the raster canvas only, so markups keep their true colours. */
  invertPageColors: z.boolean().catch(false),
  /** Black veil over the WHOLE viewport to cut glare on bright sheets; 0 = off.
   *  Rulers + crosshair are drawn on top of it. */
  screenDim: z.union([z.literal(0), z.literal(0.25), z.literal(0.5), z.literal(0.75)]).catch(0),
  /** Show horizontal + vertical rulers along the viewport's top/left edges,
   *  ticked in the document's display units (honours calibration + zoom + page
   *  rotation). VIEW-only overlay. */
  showRulers: z.boolean().catch(false),
  /** §141 — the live summary table over the sheet. A VIEW aid: recomputed each
   *  paint, so it cannot go stale, and not part of the saved document. */
  showLegend: z.boolean().catch(false),
  /**
   * Shade each Space (§137) in its own colour, under the markups.
   *
   * ⚠ **Defaults ON** — it is the reader `Space.color` never had (defect 25),
   * and a rendering that ships switched off is the same dead weight in a new
   * costume. A user who does not want it has View ▸ Show Spaces; a user who
   * never sees it has no reason to believe the colour does anything.
   */
  showSpaces: z.boolean().catch(true),
  /** Ruler tick units. "auto" is scale-aware (calibrated → real drawing units,
   *  uncalibrated → points); the explicit units are PAPER units read straight off
   *  the page geometry (72 pt = 1 in) and deliberately ignore any scale. */
  rulerUnit: z.enum(["auto", "pt", "in", "mm", "cm"]).catch("auto"),
  /** Show full-width/height crosshair guide lines that track the cursor, for
   *  aligning markups by eye. VIEW-only overlay. */
  showCrosshair: z.boolean().catch(false),
  /** Crosshair guide-line colour. */
  crosshairColor: z.string().catch("#00a2ff"),
  /** Rotate View — a VIEW-ONLY quarter-turn composed on top of each page's own
   *  `rotate` from the page model. Deliberately NOT persisted to the document:
   *  it never reaches exportPdf, so a saved/printed PDF keeps its true
   *  orientation. Use Document ▸ Rotate for a real, baked page rotation. */
  viewRotation: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]).catch(0),
  /** Draw every markup stroke at hairline width regardless of its strokeWidth,
   *  so dense takeoffs stay readable when zoomed out. VIEW-only — export and
   *  print keep real weights. */
  disableLineWeights: z.boolean().catch(false),
  /** Draw the snap grid. Independent of `snapToGrid` — you can snap to an
   *  invisible grid, or show one purely as a visual guide. */
  showGrid: z.boolean().catch(false),
  /** Grid pitch in canonical PDF points (72 pt = 1 in). */
  gridSpacing: z.number().positive().catch(36),
  /** Snap new/moved geometry to the grid lattice. */
  snapToGrid: z.boolean().catch(false),
  /** Snap to other markups' ends / midpoints / centres / corners. */
  snapToMarkup: z.boolean().catch(false),
  /** Snap to the PDF's own vector geometry (needs the content index). */
  snapToContent: z.boolean().catch(false),
  /**
   * Which kinds of snapping were on when snapping was last turned OFF — what the status
   * bar's Snap button turns back on. Never the live state: that is the three flags above
   * (`engine/settings/snapToggle.ts` says why there is no master switch).
   */
  snapRemembered: z
    .object({ grid: z.boolean().catch(false), markup: z.boolean().catch(false), content: z.boolean().catch(false) })
    .catch({ grid: false, markup: false, content: false })
    .default({}),
  /** Snap catch radius in SCREEN pixels — converted to canonical units by the
   *  live zoom so snapping feels identical at every magnification. */
  snapTolerance: z.number().positive().catch(10),
  /** §649 Dynamic Fill — how wide a gap in a boundary to seal before flooding,
   *  in POINTS. A doorway is a deliberate gap and a line that doesn't quite meet
   *  is an accidental one; the fill cannot tell them apart and both leak, so
   *  this is the knob `FILL_FAILURE_TEXT.leaked` tells the user to reach for.
   *  ⚠ Points, NOT the engine's raster pixels — `gapClosePixels` converts, so a
   *  saved setting keeps meaning the same physical gap if FILL_SCALE changes.
   *  ⚠ The bounds are `DEFAULT_GAP_CLOSE_PTS` / `MAX_GAP_CLOSE_PTS` in
   *  `measure/dynamicFillRun.ts`, duplicated here because this schema must not
   *  import that module (it would pull pdf.js into settings). A test marries
   *  them; change both together. */
  dynamicFillGapClose: z.number().min(0).max(4).catch(1),
});
export const BehaviorSchema = BehaviorObject.default({});

/**
 * §138 / `spec.md` §43.0 — **Sketch to Scale: drawing to typed dimensions.**
 *
 * Typing a digit, `@`, `d`, `r`, `.` or `'` while a drawing tool is mid-gesture
 * opens a field at the cursor; Enter commits the exact point. The grammar and
 * the projection live in `engine/measure/precisionInput.ts`.
 */
const SketchToScaleSchema = z
  .object({
    /**
     * Constrain a typed segment to the nearest quarter turn.
     *
     * ⚠ A persistent MODE, because that is what §43.0 calls it (*"Ortho Mode …
     * if ortho is enabled"*) and because a run of walls wants it left on.
     * ⚠⚠ **Shift INVERTS it for one segment** rather than enabling it — see
     * `effectiveOrtho`. Holding Shift with ortho already on must FREE the angle,
     * or the mode becomes a trap you have to visit Settings to escape.
     */
    ortho: z.boolean().catch(false),
  })
  .default({});

export const EdgeSchema = z.enum(["left", "right", "top", "bottom"]);
export type Edge = z.infer<typeof EdgeSchema>;
/**
 * Where the interface rails/drawers dock. The activity bar and tool bar pin to an
 * edge; the preview drawers (Pages/Bookmarks/Layers) open just inside their edge,
 * between the rail and the document (VS Code style). `quickSettings` is a
 * placeholder — the top quick-settings bar isn't implemented yet.
 */
const LayoutObject = z.object({
  activityBar: EdgeSchema.catch("left"),
  drawers: EdgeSchema.catch("left"),
  toolbar: EdgeSchema.catch("right"),
  /** The quick-settings / properties bar edge (top/bottom horizontal strip,
   *  left/right vertical strip), or hidden. */
  quickSettings: z.enum(["top", "bottom", "left", "right", "off"]).catch("top"),
  /** Keep the quick-settings bar visible even with a nav tool and no selection
   *  (it then edits the global default style). Off = auto-hide (default). */
  quickSettingsAlways: z.boolean().catch(false),
  /** Reserve the quick-settings bar's space when it auto-hides (renders it
   *  invisibly instead of removing it) so the rest of the layout — the activity
   *  bar, tool bar, and document — doesn't jump as it appears/disappears.
   *  ⚠ ON by default since 2026-09-14 — the owner: "it makes the UI jump around a
   *  lot". It was off, so every select and deselect moved the document by the bar's
   *  height. A setting already SAVED as false keeps winning (no migration). */
  quickSettingsReserveSpace: z.boolean().catch(true),
  /** Per tool-group visibility on the toolbar, keyed by group id (Navigation/
   *  Annotate/Attach/Draw/Measure). Absent id → visible (groups show by
   *  default; only hidden groups are recorded). */
  toolGroups: z.record(z.string(), z.boolean()).catch({}),
  /** Custom order of tool-group ids on the toolbar. Unlisted ids keep their
   *  natural order after the listed ones; empty → the default order. */
  toolGroupOrder: z.array(z.string()).catch([]),
  /** Tool-chest width in icons: a single column (default) or two. */
  toolbarColumns: z.union([z.literal(1), z.literal(2)]).catch(1),
  /** Per activity-bar panel visibility, keyed by panel id (Files/Pages/…).
   *  Absent id → visible (panels show by default; only hidden ones recorded). */
  activityPanels: z.record(z.string(), z.boolean()).catch({}),
  /** Custom order of activity-bar panel ids. Unlisted ids keep their natural
   *  order after the listed ones; empty → the default (owner) order. */
  activityPanelOrder: z.array(z.string()).catch([]),
  /** Custom order of the Settings ▸ Tools sub-tabs (drag-reorder). Unlisted keep
   *  their natural order after the listed ones; empty → the default order. */
  toolsSubOrder: z.array(z.string()).catch([]),
  /** Which drawer opens automatically on launch (none = start closed). */
  startupPanel: z.enum(["none", "pages", "bookmarks", "layers"]).catch("none"),
  /** Per-element visibility of the footer status bar (Settings ▸ Interface ▸
   *  Status Bar). The page-nav stays centred; hidden elements simply drop out. */
  statusBar: z
    .object({
      markupList: z.boolean().catch(true),
      viewport: z.boolean().catch(true),
      layout: z.boolean().catch(true),
      pages: z.boolean().catch(true),
      zoom: z.boolean().catch(true),
      snap: z.boolean().catch(true),
      scale: z.boolean().catch(true),
      cursorLocation: z.boolean().catch(false),
      fileName: z.boolean().catch(false),
    })
    .default({}),
});
export const LayoutSchema = LayoutObject.default({});
export type LayoutSettings = z.infer<typeof LayoutObject>;

export const AiProviderSchema = z.enum([
  "anthropic",
  "openai",
  "gemini",
  "ollama",
  "lmstudio",
  "custom",
]);
export type AiProvider = z.infer<typeof AiProviderSchema>;

/**
 * AI/LLM config (portable). NOTE: API keys are secrets and are stored SEPARATELY
 * (state/secretsStore + secrets.json) so they never travel in the exported
 * settings template. Only non-secret provider/model/endpoint config lives here.
 */
const AiObject = z.object({
  enabled: z.boolean().catch(false),
  provider: AiProviderSchema.catch("anthropic"),
  model: z.string().catch(""),
  baseUrl: z.string().catch(""),
  /**
   * MCP bridge: when enabled, the app connects out (as a WebSocket client) to
   * the standalone MCP server process (see `mcp-server/`), publishes the
   * conductor's tool manifest, and answers dispatch requests. Lets an external
   * AI client drive the app through the same schema-validated actions the GUI
   * uses. Off by default (opt-in, local only).
   */
  mcpBridge: z
    .object({
      enabled: z.boolean().catch(false),
      url: z.string().catch("ws://127.0.0.1:8787"),
    })
    .catch({ enabled: false, url: "ws://127.0.0.1:8787" }),
});
export const AiSchema = AiObject.default({});
export type AiConfig = z.infer<typeof AiObject>;

/**
 * One saved collaboration room — §H12, `docs/COLLAB_CLIENT.md`.
 *
 * ## ⚠⚠⚠ THE JOIN CODE IS IN PLAIN SETTINGS, DELIBERATELY, AND THAT IS A CHOICE
 *
 * §H1.6 gate 5 says *"the key string never appears in a webview-reachable
 * object"*, and `state/secretsStore.ts` records the defect that produced it — a
 * store of API keys that in the browser fallback went to `localStorage`, where a
 * canary read straight back. **There is no `secretGet` in this app**, on
 * purpose: a key is written to Rust and only NAMES come back.
 *
 * ⚠⚠ So the secrets path is closed to this by construction — the webview builds
 * the `hello` frame and must have the credential in hand. **But it is not a key
 * of that class.** The servers repo is explicit: *"Clients present a join CODE;
 * the server itself must hold a valid license."* A join code is room-scoped and
 * server-issued — nearer a shared meeting link than an account credential.
 *
 * ▶ **What must be said out loud, because it is the whole access control on a
 * self-hosted server:** `CLAUDE.md` coupling 5 records that `hello.identity` is
 * a string the CLIENT declares, with only the room code behind it. Anyone
 * holding the code is in the room, as whoever they say they are. That sentence
 * belongs in front of the user, and since H1.9 `ui/huddles/huddlesModel.ts`'s `NAME_NOT_PROOF`
 * puts it there (the saved-rooms model that did before was deleted with its list).
 *
 * ⚠ Cloud is different and already has the answer: the identity is signed into
 * the connect ticket by the control plane. When cloud sessions land, a ticket
 * minted in Rust is the upgrade path — and then the secrets discipline applies
 * again, because a ticket is not a shared link.
 */
const CollabRoomObject = z.object({
  /** Stable local id. ⚠ Not the room id — two saved entries may name one room. */
  id: z.string(),
  /** What the user calls it. Empty is allowed; the panel falls back to the room. */
  label: z.string().catch(""),
  /** `ws://…` or `wss://…`. */
  url: z.string().catch(""),
  /** `doc:<projectId>/<docId>` or `project:<projectId>` — see `parseRoomId`. */
  room: z.string().catch(""),
  /** The join code. ⚠ Plain on disk — see the note above. */
  code: z.string().catch(""),
  /** ⚠ On self-hosted this is DECLARED, not proven. See the note above. */
  identity: z.string().catch(""),
});
export type CollabRoom = z.infer<typeof CollabRoomObject>;

/**
 * One Huddle this computer has joined or hosted — `spec.md` §63.5 "My Huddles".
 *
 * ⚠ The join CODE and, for a host, the HOST KEY are kept here in plain text, like a saved
 * room's join code (`JOIN_CODE_WARNING`): the host key is what makes this computer the host
 * (§63.2), so without it a reinstall would lose the role. The panel says so beside it.
 * ⚠ The DEVICE TOKEN proves an invited address (§A3.3); it is scoped to one Huddle and one
 * address, and dies when the host takes the address off the list.
 */
const HuddleEntryObject = z.object({
  huddleId: z.string().regex(/^h-[a-z2-7]{16}$/),
  /** The server's HTTP base, as `huddleClient.serverBase` normalised it. */
  server: z.string().min(1),
  title: z.string().catch(""),
  code: z.string().catch(""),
  identity: z.string().catch(""),
  hostKey: z.string().catch(""),
  deviceToken: z.string().catch(""),
  /** The role and state at the last join — a list hint only; the server's answer rules. */
  role: z.string().catch(""),
  state: z.string().catch(""),
  lastJoinedAt: z.number().catch(0),
  /** The round at the last join or state frame — which round's final markups an offer means. */
  round: z.number().int().min(0).catch(0),
  /**
   * The delete date as last SEEN on a live frame: a number, `null` = "keep until the host
   * deletes it", absent = never learned (a join does not carry it) — and then My Huddles
   * says only "Finished", never a keep-forever it does not know.
   */
  purgeAt: z.number().int().positive().nullable().optional().catch(undefined),
  /**
   * §63.10 — each document this computer has SEEN in the Huddle, by content hash: how a copy
   * opened later is recognised as "a drawing from this Huddle" (the match is by content, not
   * name). Recorded when the host uploads it and when anyone fetches it.
   */
  docs: z.array(z.object({ docId: z.string(), name: z.string().catch(""), sha256: z.string().regex(/^[0-9a-f]{64}$/) })).catch([]),
  /**
   * §63.5 "how many people are in it now" — as last SEEN: OTHER people connected (never
   * counting this person), from a join or the live frame, and when (`hereAt`, epoch ms).
   * ⚠ My Huddles rows are not connected, so this is shown as "when you last looked" and
   * never as live. Absent = never learned.
   */
  here: z.number().int().min(0).optional().catch(undefined),
  hereAt: z.number().int().positive().optional().catch(undefined),
  /**
   * §63.5 "the host" — who hosts it, as last LEARNED: from a join reply or live frame's
   * `host` (servers 1.2.0+), or, on an older server, from seeing the person holding the
   * Host role connected. ⚠ A declared name, not proof (§63.9). Absent = never learned, and
   * then the row says nothing about the host rather than guessing. ⚠ When THIS person is
   * the host it holds their own name; `hostLabel` then says nothing — the role does.
   */
  host: z.string().min(1).optional().catch(undefined),
});
export type HuddleEntry = z.infer<typeof HuddleEntryObject>;
/** What a caller supplies to `rememberHuddle` — `round` and `docs` are kept from before when absent. */
export type HuddleEntryInput = Omit<HuddleEntry, "round" | "docs"> & Partial<Pick<HuddleEntry, "round" | "docs">>;

/**
 * One Plan Room this computer has joined or created — `spec.md` §64, "My Plan Rooms".
 *
 * ⚠ The join CODE and, for a host, the HOST KEY are kept in plain text, on a Huddle entry's
 * reasoning (above): the host key IS the host role, so a reinstall without it loses the role.
 * ⚠ The role is a list hint only; the server re-resolves it on every call.
 */
const PlanroomEntryObject = z.object({
  planroomId: z.string().regex(/^pr-[a-z2-7]{16}$/),
  /** The server's HTTP base, as `huddleClient.serverBase` normalised it. */
  server: z.string().min(1),
  title: z.string().catch(""),
  code: z.string().catch(""),
  identity: z.string().catch(""),
  hostKey: z.string().catch(""),
  role: z.string().catch(""),
  lastJoinedAt: z.number().catch(0),
});
export type PlanroomEntry = z.infer<typeof PlanroomEntryObject>;

/**
 * Saved collaboration rooms, and whether the client may dial at all.
 *
 * ⚠ `enabled` is off by default and is a separate switch from having rooms
 * saved: `mcpBridge` above takes the same shape, and for its reason — a feature
 * that dials out of the user's machine is opt-in, not implied by configuration.
 */
const CollabObject = z.object({
  /**
   * ⚠⚠ **RETIRED 2026-09-23 — NOTHING READS IT, AND IT MUST STAY IN THE SCHEMA.** Up to
   * 0.7.2 this was "Enable collaboration". H1.9 gave the switch a different job (§63.10's
   * background check), and the owner chose to START EVERYONE OFF rather than carry an old
   * tick into a new meaning, so the switch now lives in {@link backgroundCheck}.
   * ⚠ Why not delete it: `replacedFields` reports every key PRESENT in a file that the
   * parse dropped, and every 0.7.2 settings file carries this one (defaults are written
   * back) — so deleting it would put a red "settings replaced" banner on every upgrader's
   * first launch and suspend settings saving for that session (`App.tsx`'s boot load).
   */
  enabled: z.boolean().catch(false),
  /**
   * §63.10 — ask a remembered Huddle's server, in the background, whether it has finished,
   * so the on-document carry-back offer can appear. Off by default: a feature that dials
   * out on its own is opt-in. ⚠ A NEW key on purpose — see `enabled` above.
   */
  backgroundCheck: z.boolean().catch(false),
  rooms: survivors(CollabRoomObject).catch([]).default([]),
  /** §63.5 — every Huddle this computer has joined or hosted. */
  huddles: survivors(HuddleEntryObject).catch([]).default([]),
  /** §64 — every Plan Room this computer has joined or created. */
  planrooms: survivors(PlanroomEntryObject).catch([]).default([]),
  /** The entry the panel last had selected. ⚠ May name a deleted room. */
  lastRoomId: z.string().catch(""),
});
export const CollabSchema = CollabObject.default({});

/**
 * In-app updates — `updates.md` §5, ported from Draft 2026-09-14.
 *
 * ⚠⚠ `autoCheck` is ON by default — owner's call, 2026-09-14 ("on by default, can
 * turn off"). A silent check asks dl.amalgative.com at launch and every 4 hours
 * (`CHECK_INTERVAL_MS`). The request is a GET for
 * `redline/<channel>/<os>-<arch>.json` with the plugin's own User-Agent
 * (`tauri-plugin-updater/<version>`) — measured in the plugin source: it does NOT
 * send the app's version or anything about the user — plus, as any request does,
 * the IP address. The privacy page on amalgative.com says so; if
 * this default or what is sent changes, that page changes in the same breath.
 * ⚠ Off stops only the SILENT check; Help ▸ Check for Updates… still asks when told.
 */
const UpdatesObject = z.object({
  autoCheck: z.boolean().catch(true),
});
export const UpdatesSchema = UpdatesObject.default({});
export type CollabConfig = z.infer<typeof CollabObject>;

/**
 * A Bookmark Structure node, recursively (§1463).
 *
 * ⚠ `z.lazy` because the tree is self-referencing; the explicit type annotation
 * is required — zod cannot infer a recursive schema's own type and without it
 * every consumer sees `any`, which is how a tree schema stops checking anything.
 */
const StructureNodeSchema: z.ZodType<StructureNode> = z.lazy(() =>
  z.object({
    id: z.string(),
    name: z.string().catch(""),
    // ⚠ Defaults to STATIC, as the spec does: a static object that should have
    // been dynamic makes a visible duplicate, while the reverse silently
    // renames a standard heading.
    dynamic: z.boolean().catch(false),
    children: z.array(StructureNodeSchema).catch([]).default([]),
  }),
) as z.ZodType<StructureNode>;

/**
 * ⚠ Annotated as `ZodType<BookmarkStructure>` rather than left to inference.
 * A recursive `z.lazy` infers its children as `unknown[]`, so every consumer of
 * `settings.bookmarkStructures` would have seen a tree the compiler could not
 * check — which is the opposite of what putting it in the schema is for.
 */
const BookmarkStructureSchema: z.ZodType<BookmarkStructure> = z.object({
  id: z.string(),
  title: z.string().catch("Structure"),
  leafColor: z.string().catch(""),
  nodes: z.array(StructureNodeSchema).catch([]).default([]),
}) as z.ZodType<BookmarkStructure>;

const UserSettingsObject = z.object({
  version: z.number().int().catch(1),
  app: AppSchema,
  theme: ThemeSchema,
  layout: LayoutSchema,
  behavior: BehaviorSchema,
  /**
   * §138 Sketch to Scale — precision keyboard input.
   *
   * ⚠⚠⚠ **A GROUP OF ITS OWN, AND THE REASON IS MEASURED.** `ortho` lived under
   * `behavior` beside the snap toggles, which reads fine and left the feature
   * INVISIBLE: `tools/command-census.mjs` takes the settings surface from the
   * TOP-LEVEL KEYS of this schema, so a feature buried inside `behavior` has no
   * name anywhere in the product. The Command Register reported Sketch to Scale
   * **Absent** on 2026-09-01 — correctly, by its own definition (*"nothing in
   * the product refers to it at all"*) — while the feature shipped that morning.
   * ⚠ The precedent is `bates`, and the register records that it exists for the
   * same reason: a settings group is how a CAPABILITY that is not a command
   * becomes findable. **Naming it here is not bookkeeping; it is the surface.**
   */
  sketchToScale: SketchToScaleSchema,
  ai: AiSchema,
  collab: CollabSchema,
  updates: UpdatesSchema,
  units: UnitsSchema,
  toolDefaults: ToolDefaultsSchema,
  text: TextDefaultsSchema,
  dimension: DimensionStyleSchema,
  signature: SignatureSchema,
  customTools: survivors(CustomToolSchema).catch([]).default([]),
  /** Takeoff Hanger panel view prefs (id kept `toolbox` so pre-split saved
   *  settings + dock layout don't break). `view` toggles Symbol (swatch grid)
   *  vs Detail (named rows); `iconSize` scales the tool swatches (px). */
  toolbox: z
    .object({
      view: z.enum(["symbol", "detail"]).catch("detail").default("detail"),
      iconSize: z.number().min(20).max(64).catch(32).default(32),
      /** Section keys hidden from the panel (e.g. "tko-electrical", "default"). */
      hiddenSections: z.array(z.string()).catch([]).default([]),
      /** User-created My Tools sections, in display order. */
      sections: z.array(z.string()).catch([]).default([]),
      /** Catalog category keys in display order (drag-reorder in Settings). */
      categoryOrder: z.array(z.string()).catch([]).default([]),
      /**
       * §1826 **Maximum Recents** — how many tools the Recent Tools set keeps.
       * Was `MAX_RECENTS = 12`, a hardcoded constant where the spec makes it a
       * user setting.
       *
       * ⚠ Defaulted to **12**, the old constant, so nobody's Recents behave
       * differently until they say so.
       *
       * ⚠⚠ **This caps the Toolbox's Recent Tools, and only its own —
       * `push` applies it PER PANEL.** Measured before it was: `recents` is one
       * shared array holding hanger tools and stamps alike, so placing 12 stamps
       * emptied Recent Tools completely — and the Stamp Collection panel has no
       * Recents section, so those 12 entries were displayed NOWHERE while
       * evicting everything that was. A cap on a list the user cannot see is not
       * the setting §1826 describes.
       *
       * ⚠ It lives on `toolbox` and not on `stampCollection` deliberately: the
       * two prefs objects are otherwise mirrors, but only this panel shows a
       * Recent Tools set, and a control that governs nothing visible is the
       * thing rule 22 is about.
       */
      maxRecents: z.number().int().min(1).max(50).catch(12).default(12),
    })
    .catch({ view: "detail", iconSize: 32, hiddenSections: [], sections: [], categoryOrder: [], maxRecents: 12 })
    .default({ view: "detail", iconSize: 32, hiddenSections: [], sections: [], categoryOrder: [], maxRecents: 12 }),
  /** Stamp Collection panel view prefs — mirrors `toolbox` for the split-out
   *  symbol/stamp library. Hydrates from defaults for pre-split saved settings. */
  stampCollection: z
    .object({
      view: z.enum(["symbol", "detail"]).catch("symbol").default("symbol"),
      iconSize: z.number().min(20).max(64).catch(32).default(32),
      hiddenSections: z.array(z.string()).catch([]).default([]),
      sections: z.array(z.string()).catch([]).default([]),
      categoryOrder: z.array(z.string()).catch([]).default([]),
    })
    .catch({ view: "symbol", iconSize: 32, hiddenSections: [], sections: [], categoryOrder: [] })
    .default({ view: "symbol", iconSize: 32, hiddenSections: [], sections: [], categoryOrder: [] }),
  /**
   * **The user's custom colour palettes** — the Palettes panel (`color-palettes`).
   *
   * ⚠⚠ **USER palettes only.** `BUILTIN_PALETTES` is a module constant in
   * `engine/palettes/palettes.ts` and is deliberately NOT written here: a
   * built-in copied into a settings file would freeze at whatever this release
   * shipped, so a later correction would reach nobody who had ever opened the
   * panel. `allPalettes()` joins the two for display.
   *
   * ⚠ In SETTINGS and not in the document, on `bookmarkStructures`' precedent: a
   * palette is a standard that outlives any one file, and the colours it applies
   * go into the document as ordinary markup style.
   *
   * ⚠⚠ **`colors` FILTERS rather than validating, and that is the difference
   * between losing one colour and losing the palette.** `survivors()` drops a
   * whole entry that fails to parse, so a strict `z.array(z.string().regex(…))`
   * would let one hand-edited typo delete a set somebody authored. A transform
   * that filters cannot throw. ⚠ It slices to {@link MAX_PALETTE_COLORS} for the
   * same reason the adder refuses past it — read from that constant, never a
   * second literal.
   */
  colorPalettes: survivors(
    z.object({
      id: z.string().min(1),
      name: z.string().min(1).max(60),
      colors: z
        .array(z.unknown())
        .catch([])
        .transform((a) => a.filter((c): c is string => typeof c === "string" && HEX6.test(c)).slice(0, MAX_PALETTE_COLORS)),
    }),
  )
    .catch([])
    .default([]),
  /**
   * **§725's custom LINE STYLE sets** — the Palettes panel's second collection.
   *
   * ⚠⚠ **A style is validated ALL-OR-NOTHING, which is NOT what `colorPalettes`
   * above does, and the difference is the point.** A palette's colours are
   * independent: one hand-edited typo costs a swatch, and the gap is visible.
   * §725's elements are *"multiple lines, text and vector content"* composed
   * into ONE mark — drop the second line of a double line and what survives is a
   * single line, a different style that still looks like a style. Nobody reads
   * that as damage. `normalizeStyle` therefore refuses the whole style, and
   * `survivors()` drops it, so what the user sees is a name missing from a list.
   *
   * ⚠ The rules live in `engine/palettes/lineStyleSets.ts` and this reads them.
   * A second zod spelling of `LineStyleElement` here would be a copy of a shape
   * the editor also has to agree with, and the two would drift the first time an
   * element gained a field.
   */
  lineStyleSets: survivors(
    z.object({
      id: z.string().min(1),
      name: z.string().min(1).max(MAX_SET_NAME),
      styles: z
        .array(z.unknown())
        .catch([])
        .transform((a) =>
          a
            .map((st) => normalizeStyle(st))
            .filter((st): st is NonNullable<typeof st> => st !== null)
            .slice(0, MAX_STYLES_PER_SET),
        ),
    }),
  )
    .catch([])
    .default([]),
  /**
   * **§796's custom HATCH PATTERN sets**, including anything imported from a
   * `.pat` file.
   *
   * ⚠⚠ Same all-or-nothing rule as `lineStyleSets`, for the same reason one
   * clause over: crosshatch is two line families, and a crosshatch that lost one
   * renders as single diagonals. See `engine/palettes/hatchSets.ts`, whose
   * `normalizePattern` this calls rather than restating.
   */
  hatchPatternSets: survivors(
    z.object({
      id: z.string().min(1),
      name: z.string().min(1).max(MAX_SET_NAME),
      patterns: z
        .array(z.unknown())
        .catch([])
        .transform((a) =>
          a
            .map((p) => normalizePattern(p))
            .filter((p): p is NonNullable<typeof p> => p !== null)
            .slice(0, MAX_PATTERNS_PER_SET),
        ),
    }),
  )
    .catch([])
    .default([]),
  /**
   * §1463 **Bookmark Structures** — predefined bookmark trees a user applies to
   * a drawing set instead of retyping the same headings.
   *
   * ⚠ Defaulted to the one pre-installed Structure the spec describes (§1471),
   * so the feature is usable before anyone has authored anything — and so no
   * saved settings file changes meaning by gaining the key.
   *
   * ⚠⚠ Stored in SETTINGS, not in the document. A Structure is a naming
   * standard that outlives any one file — that is the whole reason it exists —
   * and the bookmarks it creates go into the document as ordinary bookmarks.
   * ⚠ The spec also stores them as shareable XML files; import/export is not
   * built and is costed in `docs/TODO.md` F5 rather than half-done.
   */
  bookmarkStructures: survivors(BookmarkStructureSchema)
    .catch([DEFAULT_STRUCTURE])
    .default([DEFAULT_STRUCTURE]),
  /** User-customizable Markups List review statuses (the "" = none option is
   *  always available implicitly and is not stored here). */
  markupStatuses: survivors(z.string()).catch(DEFAULT_STATUSES).default(DEFAULT_STATUSES),
  /** User-defined Markups List columns. Each markup stores its per-column value
   *  in `markup.custom[id]`. */
  markupCustomColumns: survivors(z.object({ id: z.string(), name: z.string().catch("") }))
    .catch([])
    .default([]),
  /**
   * Saved views of the Markups List (`ui/panels/markupViews.ts`): named arrangements of its
   * columns, sort, grouping and search. Column ids are kept as written — a view naming a
   * column that no longer exists simply does not show it.
   */
  markupListViews: survivors(
    z.object({
      id: z.string(),
      name: z.string().catch(""),
      colVis: z.record(z.boolean()).catch({}),
      colOrder: z.array(z.string()).catch([]),
      sortCol: z.string().nullable().catch(null),
      sortDir: z.union([z.literal(1), z.literal(-1)]).catch(1),
      groupBy: z.string().nullable().catch(null),
      search: z.string().catch(""),
    }),
  )
    .catch([])
    .default([]),
  /** The view last applied or saved — the one the menu ticks. Null = none. */
  markupListActiveView: z.string().nullable().catch(null).default(null),
  /**
   * The Markups List's arrangement as it was last left — columns, order, sort, grouping —
   * put back at start (`ui/panels/markupListMemory.ts`). Null = never arranged. ⚠ No search:
   * a filter restored at start would hide rows with nothing on screen to say why.
   */
  markupListArrangement: z
    .object({
      colVis: z.record(z.boolean()).catch({}),
      colOrder: z.array(z.string()).catch([]),
      sortCol: z.string().nullable().catch(null),
      sortDir: z.union([z.literal(1), z.literal(-1)]).catch(1),
      groupBy: z.string().nullable().catch(null),
    })
    .nullable()
    .catch(null)
    .default(null),
  /** Scale-preset customization (Settings ▸ Defaults ▸ Scales): built-in preset
   *  ids the user has hidden from the Measurements dropdown, plus their own saved
   *  scales. Custom scales store the calibration directly. */
  scalePresets: z
    .object({
      hidden: z.array(z.string()).catch([]).default([]),
      custom: survivors(
          z.object({
            id: z.string(),
            name: z.string(),
            scaleX: z.number(),
            scaleY: z.number(),
            unit: z.string(),
            isAnisotropic: z.boolean().catch(false).default(false),
          }),
        )
        .catch([])
        .default([]),
    })
    .catch({ hidden: [], custom: [] })
    .default({ hidden: [], custom: [] }),
  /** Bates numbering config for the {bates} dynamic-stamp token: a prefix/suffix
   *  around a zero-padded sequence number that advances on each stamp placed. */
  bates: z
    .object({
      prefix: z.string().catch(""),
      suffix: z.string().catch(""),
      next: z.number().int().min(0).catch(1),
      digits: z.number().int().min(1).max(12).catch(6),
    })
    .catch({ prefix: "", suffix: "", next: 1, digits: 6 })
    .default({ prefix: "", suffix: "", next: 1, digits: 6 }),
  /** Auto-increment stamp counters: `{count}` (next integer) and `{alpha}` (next
   *  0-based letter index — 0=A, 25=Z, 26=AA). Advanced once per placement of a
   *  stamp whose text embeds the token. */
  counters: z
    .object({
      count: z.number().int().min(0).catch(1),
      alpha: z.number().int().min(0).catch(0),
    })
    .catch({ count: 1, alpha: 0 })
    .default({ count: 1, alpha: 0 }),
  /**
   * How markups are written into a saved PDF.
   *
   * - `annotations` (default): real PDF annotations with `/AP` appearance
   *   streams, and nothing burned into the page. Bluebeam Revu and Acrobat are
   *   both annotation-native — this is what makes a markup selectable, movable
   *   and deletable there.
   * - `both`: annotations AND drawn into the page content. Only for consumers
   *   that IGNORE annotations (some print pipelines, thumbnailers, basic mobile
   *   viewers). The cost is real: every markup exists twice, so moving one in
   *   Revu leaves the flattened copy behind and deleting one can't remove it at
   *   all — plus translucent markups double in darkness.
   * - `content`: drawn only, the pre-2026-07 behaviour (permanently flattened).
   */
  pdfMarkupOutput: z.enum(["annotations", "both", "content"]).catch("annotations").default("annotations"),
  /**
   * ⌨ Keyboard overrides, `binding id → chord` (`engine/input/keymap.ts`).
   *
   * ⚠⚠ Only the DIFFERENCES from the built-in keymap are stored. Writing the
   * whole map would freeze a user's file against every future default: a tool
   * added next year would arrive unbound for everybody who had ever opened this
   * panel, and nothing would say why.
   *
   * ⚠ Chords are stored as `Mod+Shift+S`, never `Ctrl+`/`Cmd+`. This file is
   * explicitly portable between machines (see the header), and a
   * platform-spelled modifier would mean something different on the other one.
   *
   * ⚠⚠ **Plain `.catch({})`, NOT element-wise, and that is the same decision
   * `toolGroupOrder` records.** A keymap with a HOLE is worse than one that
   * reset: the user has a tool that silently stops responding to its key and no
   * way to tell that from a bug. Resetting the overrides is visible, recoverable
   * in a few keystrokes, and honest. ▶ An override that does not PARSE is
   * ignored per-entry by `effectiveChords`, which is a different thing: the
   * default survives, and the map is not discarded for one bad line.
   */
  shortcuts: z.record(z.string(), z.string()).catch({}),
  /**
   * Shortcuts the user ADDED, on top of whatever a tool ships with — Settings ▸
   * Shortcuts ▸ "Add a shortcut".
   *
   * ⚠⚠ **A LIST, not a record, and that is the point.** `shortcuts` above is
   * keyed by tool id, so it holds exactly ONE chord per tool; a tool with two
   * keys is inexpressible there. It also cannot reach a tool that ships with no
   * key at all — 18 of the 38 enabled tools, measured — because `toolChords()`
   * never emits a row for one. This carries both.
   *
   * ⚠ Same portable `Mod+Shift+S` spelling as `shortcuts`, and the same
   * whole-value `.catch([])` for the same reason: a keymap with a HOLE is worse
   * than one that reset. An entry that does not parse is skipped per-entry by
   * `chordIndex`, which is the different, gentler case.
   */
  extraShortcuts: z
    .array(z.object({ toolId: z.string(), chord: z.string() }))
    .catch([])
    .default([]),
  /**
   * Saved signature PICTURES — Fill-&-Sign, not cryptography.
   *
   * ⚠⚠ **These prove nothing.** A saved signature is an image the user drew,
   * typed or imported, stamped on a page as an ordinary image markup. Real
   * signing (`redline.sign.digitalIds`) needs a certificate stack this app does
   * not have, and the signature FIELDS the Signatures panel places are a third,
   * separate thing. Nothing here may be worded as if it were either.
   *
   * ⚠ `src` is a self-contained data URL, so a settings file carries the picture
   * with it and a signature survives being copied to another machine — which is
   * the whole point of saving one.
   *
   * ⚠⚠ **`survivors`, NOT a plain `.catch([])`, and this file's own domain note
   * is why.** A saved signature is CONTENT THE USER AUTHORED — they drew it —
   * and nothing in the app can reconstruct one. Plain `.catch` on the array is
   * all-or-nothing: one malformed entry in a hand-edited file would discard
   * every signature, which is indistinguishable from a user who never made one.
   * Element-wise is right here for the reason the note gives — the entries are
   * INDEPENDENT, and two surviving signatures are strictly better than none.
   */
  signatures: survivors(
    z.object({
      id: z.string(),
      label: z.string(),
      src: z.string(),
      w: z.number(),
      h: z.number(),
    }),
  )
    .catch([])
    .default([]),
  /** Which saved signature the Signature tool stamps. ⚠ Empty = none chosen. */
  activeSignatureId: z.string().catch("").default(""),
  /** Saved cryptographic signature appearance templates (Bluebeam Manage Appearances style). */
  signatureAppearances: survivors(
    z.object({
      id: z.string(),
      name: z.string(),
      graphicId: z.string(),
      graphicLayout: z.enum(["left", "top", "background", "only"]),
      showName: z.boolean(),
      showDate: z.boolean(),
      showReason: z.boolean(),
      showLocation: z.boolean(),
      showLabels: z.boolean(),
      showBorder: z.boolean(),
    }),
  )
    .catch([])
    .default([]),
  /** Active signature appearance template id, or `""` for built-in default. */
  activeSignatureAppearanceId: z.string().catch("").default(""),
  /**
   * Believe the operating system's root certificates as well as the ones the
   * user imported — `spec_hard.md` §H6.6.
   *
   * ## ⚠⚠ ON BY DEFAULT, AND THAT IS A JUDGEMENT WORTH STATING
   *
   * Off, every commercial certificate reads *"signer's identity is unknown"* —
   * which is true, useless, and the common case for a consultant's sealed
   * drawing. Bluebeam Revu validates against the Windows Certificate Store by
   * default and so does nearly everything else.
   *
   * ⚠⚠ **The OS store is a TLS root program.** Those CAs were audited to vouch
   * for web servers; Adobe's AATL exists because vouching for a DOCUMENT
   * signature is a different undertaking. So the verdict carries WHICH source
   * vouched (`CryptoFindings.trustedVia`) and the panel says so — the setting
   * is on by default, and the difference is reported rather than hidden.
   *
   * ⚠ A firm that only accepts certificates it has vetted turns this off and
   * gets the previous behaviour exactly.
   */
  trustSystemRoots: z.boolean().catch(true).default(true),
  /**
   * DocuSign's integration key (client ID) — `spec_hard.md` §H6b.2.
   *
   * ## ⚠⚠ THIS IS NOT A SECRET, AND SAYING SO MATTERS
   *
   * In an Authorization Code + PKCE flow the client ID is **public by design**:
   * it ships inside every desktop binary and anyone can read it out. PKCE is
   * what replaces the secret a desktop app cannot keep. So it belongs in
   * settings, where the user can see and change it — and ⚠ **moving it to the
   * keychain would be security theatre that makes it harder to configure.**
   *
   * ⚠⚠ The REFRESH TOKEN is the opposite and must never come here: it is a
   * bearer credential that can send envelopes, and this file is deliberately
   * copyable between machines (`MySignatures` puts pictures in it).
   *
   * ⚠ Empty means no DocuSign account can be connected. The owner obtains this
   * from a DocuSign developer account; nothing in the app can generate one.
   */
  docusignIntegrationKey: z.string().catch("").default(""),
  /**
   * Talk to DocuSign's PRODUCTION environment rather than the demo one.
   *
   * ⚠⚠⚠ **DEMO BY DEFAULT, AND THIS IS THE SAFE DIRECTION.** Production sends
   * real email to real clients; demo does not. A default of `true` would make
   * the first experimental send a letter to somebody's customer, and both
   * report success. Turning it on is a deliberate act.
   */
  docusignProduction: z.boolean().catch(false).default(false),
  /**
   * A timestamp authority (RFC 3161) to ask for the signing time — `spec_hard.md`
   * §H6.3 Phase 4. ⚠ Empty means none, which is the default.
   *
   * ⚠ This line USED to say "revocation and LTV are not built"; both shipped on
   * 2026-09-09, revocation over OCSP and then over a CRL. It is corrected here
   * rather than deleted because the claim was load-bearing — it is why this
   * setting exists on its own instead of inside a revocation block.
   *
   * ## ⚠⚠ WHAT IT CHANGES, IN ADOBE'S OWN WORDS
   *
   * Without one, Acrobat tells every recipient *"Signing time is from the clock
   * on the signer's computer"* — the date is a claim by the person who benefits
   * from it. With one, a third party signs the time.
   * ▶ Measured 2026-09-09 against Acrobat: `dateTrusted` goes **false → true**.
   *
   * ⚠⚠ **A PREFERENCE, so `.catch` and not `survivors`** — this is a setting a
   * user typed, not authored content, and a corrupt value should fall back to
   * "no timestamp" rather than take the settings file down with it.
   *
   * ⚠ Falling back to empty means falling back to signing WITHOUT a timestamp,
   * which is a real behaviour change and not a silent one: the panel shows what
   * is configured, and a signing run whose configured TSA fails REFUSES rather
   * than quietly producing an untimestamped signature.
   */
  timestampUrl: z.string().catch("").default(""),
  /** Default appearance of a NEW unlinked flag — written by Flag Properties ▸
   *  Set as Default (Feature_list.md §1610-1612, which is explicit that this
   *  applies to unlinked flags only; a linked flag takes its colour from the
   *  markup's tool defaults like any other markup). */
  flagDefaults: z
    .object({
      color: z.string().catch("#e53935"),
      bold: z.boolean().catch(false),
      italic: z.boolean().catch(false),
    })
    .catch({ color: "#e53935", bold: false, italic: false })
    .default({ color: "#e53935", bold: false, italic: false }),
  /** Free-form values behind the non-counting dynamic-stamp tokens. `rev` is the
   *  current revision string ({rev}) — typed once per issue and stamped across a
   *  set, so it lives here rather than being re-entered per stamp. */
  stampVars: z
    .object({
      rev: z.string().catch(""),
    })
    .catch({ rev: "" })
    .default({ rev: "" }),
});
export type CustomScalePreset = z.infer<typeof UserSettingsObject>["scalePresets"]["custom"][number];
export type MarkupCustomColumn = z.infer<typeof UserSettingsObject>["markupCustomColumns"][number];
export type SignatureAppearanceTemplate = z.infer<typeof UserSettingsObject>["signatureAppearances"][number];
export const UserSettingsSchema = UserSettingsObject.default({});
export type UserSettings = z.infer<typeof UserSettingsObject>;

/** Fully-populated defaults (produced by parsing an empty object). */
export const DEFAULT_SETTINGS: UserSettings = UserSettingsObject.parse({});

/** One value the schema replaced: it was present in the file and did not survive. */
export interface ReplacedField {
  /** Dotted path from the root of the settings file, e.g. `behavior.spellUserWords`. */
  path: string;
  was: unknown;
  now: unknown;
}

/**
 * Paths PRESENT in `raw` whose parsed value differs — i.e. the schema replaced them.
 *
 * ## ⚠⚠⚠ WHY A DIFF AND NOT INSTRUMENTED `.catch` SITES
 *
 * `spec.md:149` requires *"strip that key, **log a warning**, and apply the system
 * default"*. This file implements strip-and-default across **180 `.catch` sites**
 * and has never implemented the warning — so a replacement is invisible, and
 * `App.tsx`'s autosave then writes the degraded value back over the user's file.
 *
 * zod 3.25 does support `.catch(fn)`, so instrumenting each site is possible. It
 * was rejected: 180 hand-edits to the one file governing every user's stored
 * state, each needing a path string that is silently wrong when mistyped, to
 * obtain something obtainable for free.
 *
 * ▶ Comparing the input against the output needs **no schema change at all**,
 * reports the path from the ROOT (a `.catch` site only knows its own subtree),
 * and covers any `.catch` added later without anyone remembering to instrument
 * it.
 *
 * ⚠ Only paths PRESENT in the input are walked, so `.default()` filling an absent
 * key is correctly not a replacement. Measured 2026-09-07: a clean realistic file
 * and a full `DEFAULT_SETTINGS` round-trip both report `[]` — the harshest
 * over-report tests available — while one bad word names
 * `behavior.spellUserWords` and a malformed `signature` names all three
 * casualties.
 *
 * ⚠ It reports a REPLACEMENT, not a diagnosis. A value the schema legitimately
 * normalises would also appear; none currently does, and the tests pin that.
 */
export function replacedFields(raw: unknown, parsed: unknown, path = "", out: ReplacedField[] = []): ReplacedField[] {
  if (raw === null || typeof raw !== "object") {
    if (JSON.stringify(raw) !== JSON.stringify(parsed)) out.push({ path, was: raw, now: parsed });
    return out;
  }
  if (Array.isArray(raw)) {
    if (!Array.isArray(parsed) || parsed.length !== raw.length) {
      out.push({ path, was: `array[${raw.length}]`, now: Array.isArray(parsed) ? `array[${parsed.length}]` : typeof parsed });
      return out;
    }
    raw.forEach((v, i) => replacedFields(v, (parsed as unknown[])[i], `${path}[${i}]`, out));
    return out;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    out.push({ path, was: "object", now: parsed === null ? "null" : typeof parsed });
    return out;
  }
  for (const k of Object.keys(raw as Record<string, unknown>)) {
    replacedFields(
      (raw as Record<string, unknown>)[k],
      (parsed as Record<string, unknown>)[k],
      path ? `${path}.${k}` : k,
      out,
    );
  }
  return out;
}

/**
 * Parse, and say what did not survive.
 *
 * ⚠⚠ **A caller that ignores `replaced` is choosing the old behaviour.** The boot
 * path in `App.tsx` must not: an unnoticed replacement there is written back over
 * the user's file 800 ms later, which turns a one-session degradation into
 * permanent loss.
 *
 * ⚠ `parseSettings` below is deliberately UNCHANGED and still returns bare
 * `UserSettings`. `profilesStore` has two callers with different needs — a
 * snapshot of live settings that should never degrade, and applying an old
 * profile where degradation is expected and must not block — and neither is a
 * boot load. Changing the shared signature to fix the boot path would have made
 * both of them decide something they have no stake in.
 */
export function parseSettingsChecked(raw: unknown): { settings: UserSettings; replaced: ReplacedField[] } {
  const input = raw ?? {};
  const result = UserSettingsObject.safeParse(input);
  const settings = result.success ? result.data : DEFAULT_SETTINGS;
  return { settings, replaced: replacedFields(input, settings) };
}

/** Validate/normalize an arbitrary parsed JSON value into UserSettings. */
export function parseSettings(raw: unknown): UserSettings {
  return parseSettingsChecked(raw).settings;
}

/** Effective style for a drawing tool = global defaults + per-tool override.
 *  Measurement tools share the `measure` override; tools without one (poly, pen,
 *  …) fall back to global. */
export function resolveToolStyle(settings: UserSettings, tool: string): StyleDefaults {
  const overrides = settings.toolDefaults as unknown as Record<
    string,
    Partial<StyleDefaults> | undefined
  >;
  const key = MEASURE_TOOL_IDS.has(tool) ? "measure" : tool;
  return { ...settings.toolDefaults.global, ...(overrides[key] ?? {}) };
}

/**
 * The `settings.toolDefaults` slot a tool's style override is WRITTEN to — the
 * write-side counterpart of {@link resolveToolStyle}'s read.
 *
 * ## ⚠⚠ MOVED HERE 2026-09-20 FROM `PropertiesBar.tsx`, WHERE IT WAS THE ONLY COPY
 *
 * It is the same rule `resolveToolStyle` reads, in the same file, and it lived
 * in a component. The Palettes panel needs it to set the armed tool's colour
 * when nothing is selected, and CLAUDE.md's rule is explicit: *"when a rule is
 * duplicated, count the copies before fixing one"* — three instances in one day,
 * each found only when the last copy broke something. A second hand-rolled
 * `toolSlot` in a panel would be the fourth.
 *
 * ⚠ **The asymmetry with `resolveToolStyle` is real and deliberate, not drift.**
 * The reader falls back to `global` for any tool with no override; the WRITER
 * must name a slot that exists, so a tool outside the five named ones writes to
 * `global`. Reading `overrides[key] ?? {}` and writing `global` are the same
 * policy seen from two ends.
 */
export function toolSlot(tool: string): "measure" | "line" | "rectangle" | "ellipse" | "arrow" | "global" {
  if (MEASURE_TOOL_IDS.has(tool)) return "measure";
  if (tool === "line" || tool === "rectangle" || tool === "ellipse" || tool === "arrow") return tool;
  return "global";
}
