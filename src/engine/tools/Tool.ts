import type { Markup } from "../scene/markup";
import type { Point } from "../geometry/hitTest";
import type { ViewportState } from "../viewport/ViewportTransform";

export type { Point };

/**
 * The context a tool operates in. Built fresh per event by the Viewport so
 * tools stay stateless about the surrounding app (points arrive already in
 * canonical document coordinates).
 */
export interface ToolContext {
  vp: ViewportState;
  pageHeight: number;
  /** Modifier keys held during the current pointer event (e.g. Alt = insert a
   *  bend on a selected arrow/callout leader; Shift = move a callout box AND its
   *  leaders together instead of stretching the leaders; Shift/Ctrl = multi-select). */
  modifiers?: { alt: boolean; shift: boolean; ctrl?: boolean };
  /** 0-based index of the page this viewport is showing (markups bind to it). */
  page: number;
  /** The document being drawn in (for scale resolution during a measure ghost). */
  docId: string | null;
  activeLayerId: string | null;
  /** Commit a new markup through the history engine (AddMarkupCommand). */
  commitMarkup: (m: Markup) => void;
  /** Commit several new markups as ONE undoable step (composite-stamp group). */
  commitMarkups: (ms: Markup[]) => void;
  /** Hit-test topmost markup at a canonical point. */
  hitTest: (p: Point) => Markup | null;
  setSelection: (ids: string[]) => void;
  /** Currently selected markups (snapshot). */
  getSelectedMarkups: () => Markup[];
  /** All selectable (non-hidden) markups on this pane's page — for marquee
   *  (rubber-band) selection. */
  pageMarkups: () => Markup[];
  /** Effective lock: the markup's own `locked` flag OR its layer being locked.
   *  Tools consult this (not `m.locked`) so layer lock blocks move/resize too. */
  isLocked: (m: Markup) => boolean;
  /** Live-replace a markup (no history) — used during a move/resize drag. */
  replaceMarkup: (m: Markup) => void;
  /** Push a completed move/resize as one undoable step. */
  pushModify: (before: Markup[], after: Markup[]) => void;
  /**
   * Remove markups as ONE undoable step (§556 Eraser).
   *
   * ⚠⚠ One call per GESTURE, never per markup. A sweep that crosses five
   * strokes is one action to the user, and five commands would take five undos
   * to put back — the kind of undo history that makes people stop trusting it.
   * ⚠ Locked markups are skipped by `DeleteMarkupsCommand` itself, so a caller
   * that wants its preview to match must filter them BEFORE promising.
   *
   * ⚠⚠ **REQUIRED, unlike the `begin*` callbacks above, and deliberately.** Those
   * are optional because a host that does not implement one simply cannot offer
   * that tool; this one would fail SILENTLY — an eraser whose `deleteMarkups?.()`
   * resolves to `undefined` arms from the menu, sweeps, draws its ghost and
   * deletes nothing, with no error anywhere. That is HANDOFF trap 12 wearing a
   * safe-looking `?.`, and it is the same shape as the `unlisten?.()` that hid
   * the AI listener race. ⚠ It costs nothing: the Viewport is the only real
   * construction site, and both tests build theirs with `as unknown as
   * ToolContext`.
   */
  deleteMarkups: (ids: string[]) => void;
  /** Ask the Viewport to repaint the interaction (ghost) layer. */
  requestRedrawGhost: () => void;
  /** Open the DOM text editor at a canonical anchor (screen top-left of the box);
   *  pass markupId to edit an existing text markup, or `width`+`height` (canonical)
   *  for a click-dragged box (fixed size, text wraps to the width). */
  beginText?: (opts: { x: number; y: number; markupId?: string; width?: number; height?: number }) => void;
  /** Open the inline note editor over a Length Dimension's label (double-click)
   *  to edit its `labelComment`. */
  beginDimNote?: (opts: { markupId: string }) => void;
  /** Callout tool placed the leader (box-side → tip) + box location — open the
   *  text editor to type the callout's content (created on commit). `leader` is
   *  ≥1 canonical points ending at the arrow tip. */
  beginCallout?: (opts: { boxAnchor: Point; leader: Point[] }) => void;
  /** Composite stamp carries `promptFields` — collect user values before placing. */
  beginPromptedStamp?: (opts: { at: Point; tool: import("../settings/schema").CustomTool }) => void;
  /** Set Scale tool finished measuring a known distance (two canonical points) —
   *  open the calibration dialog. `regionRect` (canonical bounds) present →
   *  calibrating a per-region Viewport rather than the page/set. */
  /**
   * §43.1.1 — the Set Origin tool's result: where 0,0 is, and optionally a second
   * point giving +X. The VIEWPORT decides the rest — which calibration it belongs to
   * (a region under the point, else the page), what "along the sheet as displayed"
   * means on a rotated page, and whether it must be refused — because the tool
   * cannot see any of those.
   */
  setOrigin?: (opts: { point: Point; toward: Point | null }) => void;
  beginCalibrate?: (opts: {
    a: Point;
    b: Point;
    regionRect?: { minX: number; minY: number; maxX: number; maxY: number };
  }) => void;
  /** Label-region tool finished dragging a rectangle (canonical bounds) — hand it
   *  to the app to create page labels from the text inside that region. */
  beginLabelRegion?: (rect: { minX: number; minY: number; maxX: number; maxY: number }) => void;
  /** Title-block-region tool finished dragging a rectangle (canonical bounds) —
   *  hand it to the Save a Tagged Copy flow (Phase 3). */
  beginTitleBlockRegion?: (rect: { minX: number; minY: number; maxX: number; maxY: number }) => void;
  /** Schedule-region tool finished dragging a rectangle (canonical bounds) —
   *  hand it to the Schedule Extractor dialog. */
  beginScheduleRegion?: (rect: { minX: number; minY: number; maxX: number; maxY: number }) => void;
  /** AI-region tool finished dragging a rectangle (canonical bounds) — crop it
   *  at high DPI and attach it to the AI Assistant. */
  beginAiRegion?: (rect: { minX: number; minY: number; maxX: number; maxY: number }) => void;
  /** Snapshot-region tool finished dragging a rectangle (canonical bounds) — hand
   *  it to the app as an unlinked flag's Snapshot View target. */
  beginSnapshotRegion?: (rect: { minX: number; minY: number; maxX: number; maxY: number }) => void;
  /** Hyperlink tool finished dragging a rectangle (canonical bounds) — hand it to
   *  the app to create a clickable link area. */
  beginHyperlink?: (rect: { minX: number; minY: number; maxX: number; maxY: number }) => void;
  /** Space tool finished dragging a rectangle (canonical bounds) — hand it to the
   *  app to define a room/zone. */
  beginSpace?: (rect: { minX: number; minY: number; maxX: number; maxY: number }) => void;
  /** Space tool closed a POLYGON — an L-shaped room the rectangle tool cannot
   *  express, though the model has always stored one. */
  beginSpacePolygon?: (points: { x: number; y: number }[]) => void;
  /** Dynamic Fill clicked a point (§649) — the app floods the drawing from it. */
  beginDynamicFill?: (p: { x: number; y: number }) => void;
  /** §171 — one registration point picked on the current sheet. */
  beginRegistrationPoint?: (p: { x: number; y: number }) => void;
  /** §1742 — a matchline was dragged: the edge this sheet continues across.
   *  ⚠ `a` and `b` are AS DRAWN. `alignMatchlines` joins start to start, so the
   *  order carries meaning and must not be normalised on the way through. */
  beginMatchline?: (seg: { a: { x: number; y: number }; b: { x: number; y: number } }) => void;
  /** §1742 — a stitching region: the part of this sheet that appears in the
   *  composed view. */
  beginStitchRegion?: (rect: { minX: number; minY: number; maxX: number; maxY: number }) => void;
  /** A cutout was drawn on an existing Area measurement (§645, §647). The tool
   *  only collects geometry; the app validates it against the shape, applies it
   *  and reports a refusal, so the rules stay in `measure/cutouts.ts`. */
  beginCutout?: (opts: {
    markupId: string;
    ring?: { x: number; y: number }[];
    ellipse?: { cx: number; cy: number; rx: number; ry: number };
  }) => void;
  /** Crop Pages (§261) — the dragged rectangle becomes the page's visible area. */
  beginCropPage?: (rect: { minX: number; minY: number; maxX: number; maxY: number }) => void;
  /**
   * Erase Content (`Feature_list.md:340`) — the dragged rectangle's text,
   * vectors and images leave the page's content stream.
   *
   * ⚠⚠ **DESTRUCTIVE, and unlike every other rectangle in this list it changes
   * the DOCUMENT rather than adding to the scene.** The tool collects geometry
   * only; the app runs it, keeps the previous bytes and reports what went — so
   * a tool that is armed and never dragged has cost nothing.
   */
  beginEraseRegion?: (rect: { minX: number; minY: number; maxX: number; maxY: number }) => void;
  /** §45.1 — a click on the page's own text, to edit it. Canonical page space. */
  beginEditText?: (p: Point) => void;
  /** §45.2 — a click on a LINE of the page's text; `shift` adds or removes it. Canonical page space. */
  beginEditParagraph?: (p: Point, shift: boolean) => void;
  /** Click-to-place target for `Edit ▸ PDF Content ▸ Insert Text Block…`. Canonical page space. */
  beginInsertText?: (p: Point) => void;
  /** Drag finished for the `formfield` tool — place a form field there (§587-599). */
  beginFormField?: (rect: { minX: number; minY: number; maxX: number; maxY: number }) => void;
  /** Visual Search picked the region holding the symbol to look for (§1376). */
  beginVisualRegion?: (rect: { minX: number; minY: number; maxX: number; maxY: number }) => void;
  /** Insert Image: open a file picker and decode → data URL + natural pixel size. */
  pickImage?: () => Promise<{ src: string; w: number; h: number } | null>;
  /** Capture: snapshot a canonical rectangle of the rendered page (raster +
   *  markups) to a PNG data URL, for placement as an image markup. */
  captureRegion?: (rect: { minX: number; minY: number; maxX: number; maxY: number }) => string | null;
  /**
   * Adjust a drag translation so one of the moved markups' own characteristic
   * points lands on a snap target. Tools that MOVE existing geometry call this
   * instead of receiving a pre-snapped pointer, because the Select tool must
   * hit-test the true cursor position. Returns the delta unchanged when
   * snapping is off or nothing is in range.
   */
  snapDelta?: (movers: readonly Markup[], dx: number, dy: number) => { dx: number; dy: number };
}

/** A tool is a small interaction state machine over pointer events. */
export interface Tool {
  readonly id: string;
  /** Stay active after committing (e.g. Count drops many) — the Viewport skips
   *  the revert-to-Select behavior for these. */
  readonly repeatable?: boolean;
  onPointerDown(p: Point, ctx: ToolContext): void;
  onPointerMove(p: Point, ctx: ToolContext): void;
  onPointerUp(p: Point, ctx: ToolContext): void;
  /** Draw the in-progress preview onto the interaction layer. */
  drawGhost(ctx2d: CanvasRenderingContext2D, ctx: ToolContext): void;
  cancel(): void;
  /** Optional: commit an in-progress multi-step shape (e.g. Enter finishes a poly). */
  complete?(ctx: ToolContext): void;
  /**
   * §138 — the point a typed distance is measured FROM, or null when this tool
   * is not mid-draw.
   *
   * ⚠⚠ **Its presence is what OFFERS precision input.** A tool that does not
   * implement this pair simply does not accept typed dimensions, which is why
   * they are optional rather than thrown stubs: the Viewport asks, gets null,
   * and the keystroke falls through to whatever it meant before. Nothing has to
   * be edited to keep a tool out.
   */
  precisionAnchor?(): Point | null;
  /**
   * §138 — the direction the gesture currently points, in degrees CCW from +x
   * in canonical (Y-up) space, or null when the cursor has not left the anchor.
   *
   * ⚠⚠ **THIS IS WHAT A DISTANCE WITH NO ANGLE FOLLOWS.** `12'-6"` on its own
   * means *"that far, the way I am already pointing"*, and without it
   * `projectNextPoint` has nothing to aim along. ⚠ It returns null rather than
   * 0 when there is no direction — 0 is due EAST, a line of exactly the length
   * asked for pointing somewhere nobody chose, and the same silent wrong answer
   * `parsePrecisionInput` refuses `@abc` to avoid.
   */
  precisionDirection?(): number | null;
  /**
   * §138 — accept an exact next point, as though the user had clicked there.
   *
   * ⚠ Per tool, deliberately, because "the next point" is not one gesture: a
   * `ShapeTool` finishes its shape on the second point while a `PolyTool` adds a
   * vertex and carries on. The Viewport computing a point and then guessing
   * which of those to invoke is how a typed dimension would silently commit the
   * wrong thing.
   */
  precisionCommit?(p: Point, ctx: ToolContext): void;
  /**
   * §43.1 — accept an exact FIRST point, typed from the page's origin, as though
   * the user had clicked there to begin.
   *
   * ⚠ Separate from {@link precisionCommit} because a first point and a next point
   * are different gestures to a tool: a `ShapeTool` begins waiting for its second
   * corner, a `PolyTool` places its first vertex. ⚠ A tool already mid-draw
   * ignores it — the Viewport uses `precisionCommit` then — so a stray call can
   * never throw away a gesture in progress.
   */
  precisionStart?(p: Point, ctx: ToolContext): void;
}
