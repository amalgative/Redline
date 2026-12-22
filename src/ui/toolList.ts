import type { ToolId } from "../state/sceneStore";

/**
 * A single tool entry for the toolbar + Tools menu. `enabled: false` renders a
 * greyed-out "coming soon" placeholder (its `id` is a slug, not a live ToolId) —
 * so the full tool taxonomy is visible and signposts future work, the way the
 * activity bar showed Layers before it shipped. Keys per keymap.md.
 */
export interface ToolDef {
  id: string;
  label: string;
  key?: string;
  /** Default true. false = not yet built (disabled placeholder). */
  enabled?: boolean;
  /** A short usage description shown under the label in the tool's tooltip (for
   *  multi-step tools whose gesture isn't obvious). */
  hint?: string;
}

export interface ToolGroup {
  id: string;
  label: string;
  tools: ToolDef[];
}

/**
 * Tool taxonomy, grouped by purpose. NAVIGATION tools drive the viewport (no
 * scene mutation); the rest create/edit markups. Measure lands with Phase 2
 * (calibration + units engine), so those are placeholders for now.
 */
export const TOOL_GROUPS: ToolGroup[] = [
  {
    id: "navigate",
    label: "Navigation",
    tools: [
      { id: "select", label: "Select", key: "V" },
      { id: "lasso", label: "Lasso", key: "⇧V" },
      { id: "textselect", label: "Text Select", key: "K" },
      { id: "pan", label: "Pan", key: "H" },
      {
        id: "zoom",
        label: "Zoom",
        key: "Z",
        hint: "Click to zoom in, Ctrl/Alt-click to zoom out, or drag a box to zoom to that region.",
      },
      /**
       * ⚠⚠ **THIS ENTRY IS THE REGISTER ROW.** `command-census.mjs:43` reads
       * `TOOL_GROUPS` and emits `{label, shipped: isEnabled(t)}`; the register's
       * `Loupe / magnifier` row matches on `["loupe","magnif"]`. So the LABEL
       * here is the evidence, and `enabled: false` would emit `shipped:false`
       * and move the row to **Signposted** — a disabled menu entry that reads as
       * progress and is not. It ships enabled or not at all (the owner, 2026-09-07).
       *
       * ⚠ No shortcut: the owner ruled the BEHAVIOUR (a lens following the cursor, at
       * a fixed factor) and not a binding, and every free letter here would be
       * an invented product decision. `Lasso` has none either.
       */
      {
        id: "loupe",
        label: "Loupe",
        key: "W",
        hint: "Magnifies the sheet under the cursor at a fixed 4×.",
      },
    ],
  },
  {
    id: "annotate",
    label: "Annotate",
    tools: [
      { id: "text", label: "Text", key: "T" },
      { id: "pen", label: "Pen", key: "N" },
      { id: "highlight", label: "Highlight" },
      {
        id: "eraser",
        label: "Eraser",
        key: "X",
        enabled: true,
        hint: "Drag over pen ink strokes to erase them (pen markups only).",
      },
      {
        id: "callout",
        label: "Callout",
        key: "C",
        hint: "Click the arrow target, click to add bends, then double-click or Enter to place the text box.",
      },
      {
        id: "note",
        label: "Note",
        key: "O",
        enabled: true,
        hint: "Click to drop a sticky note (visible on selection).",
      },
      /**
       * ⚠⚠ **TWO GESTURES, ONE MARK.** Both produce the identical
       * `type: "redaction"` markup — the Redaction panel collects by that type
       * (`m.type === "redaction"`) and Apply purges every one of them the same
       * way, so nothing downstream can tell which tool drew it. That is the
       * point: a second tool must not be a second kind of redaction.
       *
       * ⚠ **"Mark" stays in both hints, verbatim.** The owner chose the shorter
       * labels on 2026-09-08; the sentence that a mark COVERS and does not
       * REMOVE until Apply is the one thing a user must not learn late, and it
       * now lives only in the hint.
       */
      {
        id: "redaction",
        label: "Rectangle Redact",
        key: "⇧X",
        enabled: true,
        hint: "Drag to MARK a region for redaction (not removed until Apply Redactions).",
      },
      {
        id: "redactselect",
        label: "Select Redact",
        enabled: true,
        hint: "Select text to MARK it for redaction (not removed until Apply Redactions).",
      },
      {
        id: "flag",
        label: "Flag",
        key: "⇧F",
        enabled: true,
        hint: "Click to place a linked flag on the sheet.",
      },
    ],
  },
  {
    id: "attach",
    label: "Attach",
    tools: [
      { id: "stamp", label: "Stamp", key: "M", enabled: true, hint: "Place the active stamp from Stamp Collection." },
      { id: "takeoff", label: "Takeoff", enabled: true, hint: "Re-arm the last Takeoff Hanger tool." },
      { id: "image", label: "Insert Image", key: "I", enabled: true },
      {
        id: "signature",
        label: "Signature",
        key: "⇧S",
        enabled: true,
        hint: "Place a saved signature image (not a cryptographic signature).",
      },
      { id: "capture", label: "Capture", key: "G", enabled: true },
    ],
  },
  {
    id: "draw",
    label: "Draw",
    tools: [
      { id: "line", label: "Line", key: "L" },
      {
        id: "arrow",
        label: "Arrow",
        key: "A",
        hint: "Click arrowhead, add bends, double-click/Enter for tail (or drag). Right-click to add leader.",
      },
      { id: "polyline", label: "Polyline", key: "P" },
      { id: "rectangle", label: "Rectangle", key: "R" },
      { id: "ellipse", label: "Ellipse", key: "E" },
      { id: "polygon", label: "Polygon", key: "⇧G" },
      { id: "arc", label: "Arc", key: "⇧R" },
      { id: "dimension", label: "Dimension", key: "D" },
    ],
  },
  {
    id: "measure",
    label: "Measure",
    tools: [
      { id: "setscale", label: "Set Scale", key: "S" },
      { id: "regionscale", label: "Region Scale" },
      {
        // §43.1 — where typed coordinates (10,20) are measured from.
        id: "setorigin",
        label: "Set Origin",
        hint: "Click 0,0 origin, then click +X axis (or Enter for horizontal).",
      },
      { id: "length", label: "Length", key: "⇧L" },
      { id: "multilength", label: "Multi-Length", key: "⇧M" },
      { id: "perimeter", label: "Perimeter", key: "⇧P" },
      { id: "area", label: "Area", key: "⇧A" },
      {
        // §645 — click the corners of a void inside an existing Area; double-click
        // to close. Creates no markup of its own, it modifies the one it is on.
        id: "polygoncutout",
        label: "Polygon Cutout",
        key: "⇧E",
        enabled: true,
        hint: "Click inside an Area measurement to cut a void out of it.",
      },
      {
        // §647 — the same, dragged as an ellipse.
        id: "ellipsecutout",
        label: "Ellipse Cutout",
        enabled: true,
        hint: "Drag inside an Area measurement to cut an elliptical void out of it.",
      },
      {
        // §649 — click inside a room and the drawing's own linework becomes the
        // boundary. Not a shape tool: it creates an Area, and §1021 says a fill
        // has no properties of its own, only the measurement's.
        id: "dynamicfill",
        label: "Dynamic Fill",
        key: "F",
        enabled: true,
        hint: "Click inside an enclosed area on the drawing to measure it.",
      },
      { id: "count", label: "Count", key: "⇧C" },
      { id: "lengthdim", label: "Length Dimension", key: "⇧D" },
    ],
  },
];

/** Flat list of all tool entries (both groups' tools, in order). */
export const TOOLS: ToolDef[] = TOOL_GROUPS.flatMap((g) => g.tools);

/**
 * Apply a user-defined id order to {@link TOOL_GROUPS}. Listed ids come first
 * (in order); groups not in the list keep their natural order after them (so a
 * new group still appears even if the saved order predates it). Empty → default.
 */
export function orderToolGroups(order: readonly string[]): ToolGroup[] {
  if (!order.length) return TOOL_GROUPS;
  const byId = new Map(TOOL_GROUPS.map((g) => [g.id, g]));
  const seen = new Set<string>();
  const out: ToolGroup[] = [];
  for (const id of order) {
    const g = byId.get(id);
    if (g && !seen.has(id)) {
      out.push(g);
      seen.add(id);
    }
  }
  for (const g of TOOL_GROUPS) if (!seen.has(g.id)) out.push(g);
  return out;
}

/** Whether a tool entry is live (has a working implementation). */
export const isEnabled = (t: ToolDef): boolean => t.enabled !== false;

/** Narrow an enabled tool's id to a live ToolId (safe: only call for enabled). */
export const toolIdOf = (t: ToolDef): ToolId => t.id as ToolId;
