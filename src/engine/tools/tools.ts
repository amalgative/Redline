import type { Tool } from "./Tool";
import { EllipseCutoutTool, PolygonCutoutTool } from "./cutoutTools";
import { PolygonPickTool } from "./polygonPickTool";
import {
  ellipseMarkup,
  ERASER_RADIUS_PX,
  lengthMarkup,
  lineMarkup,
  rectMarkup,
  redactionMarkup,
  SUBJECT,
} from "./shared";
import { ArcTool, EraserTool, LassoTool, PenTool, PolyTool, ShapeTool } from "./drawingTools";
import { SelectTool } from "./selectTool";
import {
  ArrowTool,
  CalloutTool,
  FlagTool,
  InsertImageTool,
  NoteTool,
  SignatureTool,
  SymbolTool,
  TextTool,
} from "./annotationTools";
import {
  CalibrateRegionTool,
  CalibrateTool,
  CaptureTool,
  CountTool,
  LengthDimTool,
  LinePickTool,
  PointPickTool,
  RegionPickTool,
  SetOriginTool,
} from "./measureAndPickTools";

export { ERASER_RADIUS_PX, SUBJECT };

const registry: Record<string, Tool> = {
  select: new SelectTool(),
  lasso: new LassoTool(),
  setscale: new CalibrateTool(),
  setorigin: new SetOriginTool(),
  regionscale: new CalibrateRegionTool(),
  labelregion: new RegionPickTool("labelregion", (ctx, r) => ctx.beginLabelRegion?.(r)),
  titleblockregion: new RegionPickTool("titleblockregion", (ctx, r) => ctx.beginTitleBlockRegion?.(r)),
  scheduleregion: new RegionPickTool("scheduleregion", (ctx, r) => ctx.beginScheduleRegion?.(r)),
  airegion: new RegionPickTool("airegion", (ctx, r) => ctx.beginAiRegion?.(r)),
  snapshotregion: new RegionPickTool("snapshotregion", (ctx, r) => ctx.beginSnapshotRegion?.(r)),
  hyperlink: new RegionPickTool("hyperlink", (ctx, r) => ctx.beginHyperlink?.(r)),
  space: new RegionPickTool("space", (ctx, r) => ctx.beginSpace?.(r)),
  spacepoly: new PolygonPickTool("spacepoly", (ctx, ring) => ctx.beginSpacePolygon?.(ring)),
  // §1742 Stitching. ⚠ Both ids MUST be here: getTool falls back to Select
  // silently (HANDOFF trap 12), so a tool armed from a menu but never registered
  // behaves as Select — no error, nothing drawn, indistinguishable from broken.
  matchline: new LinePickTool("matchline", (ctx, seg) => ctx.beginMatchline?.(seg)),
  stitchregion: new RegionPickTool("stitchregion", (ctx, r) => ctx.beginStitchRegion?.(r)),
  dynamicfill: new PointPickTool("dynamicfill", (ctx, p) => ctx.beginDynamicFill?.(p)),
  registerpoint: new PointPickTool("registerpoint", (ctx, p) => ctx.beginRegistrationPoint?.(p)),
  polygoncutout: new PolygonCutoutTool(),
  ellipsecutout: new EllipseCutoutTool(),
  croppage: new RegionPickTool("croppage", (ctx, r) => ctx.beginCropPage?.(r)),
  // Erase Content (`Feature_list.md:340`, `:746`) — a dragged box whose content
  // is removed from the page. ⚠ The only region tool here that is DESTRUCTIVE:
  // it takes text, vectors and images out of the document's bytes. It leaves
  // annotations alone, which is what separates it from Mark for Redaction.
  eraseregion: new RegionPickTool("eraseregion", (ctx, r) => ctx.beginEraseRegion?.(r)),
  edittext: new PointPickTool("edittext", (ctx, p) => ctx.beginEditText?.(p)),
  // §45.2 — the same click, on a LINE; Shift is read off the pointer event that ended it.
  editparagraph: new PointPickTool("editparagraph", (ctx, p) => ctx.beginEditParagraph?.(p, !!ctx.modifiers?.shift)),
  editimage: new PointPickTool("editimage", () => {}),
  inserttext: new PointPickTool("inserttext", (ctx, p) => ctx.beginInsertText?.(p)),
  editvectors: new PointPickTool("editvectors", () => {}),
  formfield: new RegionPickTool("formfield", (ctx, r) => ctx.beginFormField?.(r)),
  visualregion: new RegionPickTool("visualregion", (ctx, r) => ctx.beginVisualRegion?.(r)),
  rectangle: new ShapeTool("rectangle", rectMarkup),
  // Mark for Redaction (§348, §869) — a dragged box marking content for removal.
  // It MARKS only; the purge is Apply Redactions (§179), a separate destructive
  // action on the Redaction panel that rewrites the document's bytes.
  /**
   * ⚠⚠ **REPEATABLE, and the pair was inconsistent without it.** Reported by
   * The owner 2026-09-08: the redaction tool dropped back to the cursor after every
   * mark. Redacting a sheet means marking several regions in a row, and a mark
   * is NOT destructive — Apply Redactions is — so staying armed costs nothing
   * and reverting costs a click per region.
   *
   * ▶ The measurement that settles it: **`Select Redact` already stayed armed**,
   * because `Viewport.tsx`'s `commitTextMarks` writes through
   * `AddMarkupsCommand` directly and never touches `activeTool`. So the two
   * redaction tools behaved differently from each other, and the drag one was
   * the odd one out.
   *
   * ⚠ Only FOUR tools were repeatable before this (Note, Flag, Stamp, Count) —
   * see the survey in `HANDOFF.md`. This does not change the other 33; whether
   * any of them should is the owner's call, not a sweep's.
   */
  redaction: new ShapeTool("redaction", redactionMarkup, true),
  signature: new SignatureTool(),
  // "highlight" is a TEXT-highlight tool handled by the Viewport (it selects PDF
  // text via the text layer and creates highlight boxes) — not a shape tool.
  ellipse: new ShapeTool("ellipse", ellipseMarkup),
  line: new ShapeTool("line", lineMarkup),
  arrow: new ArrowTool(),
  length: new ShapeTool("length", lengthMarkup),
  polyline: new PolyTool("polyline", false),
  polygon: new PolyTool("polygon", true),
  multilength: new PolyTool("multilength", false, "polylength"),
  perimeter: new PolyTool("perimeter", true, "polylength"),
  area: new PolyTool("area", true, "area"),
  count: new CountTool(),
  lengthdim: new LengthDimTool(),
  dimension: new LengthDimTool(true),
  arc: new ArcTool(),
  pen: new PenTool(),
  // §556, §905. ⚠ Registered here or `getTool` falls back to Select SILENTLY
  // (HANDOFF trap 12) — armed from the toolbar, behaving as Select, nothing
  // erased and no error anywhere.
  eraser: new EraserTool(),
  text: new TextTool(),
  callout: new CalloutTool(),
  stamp: new SymbolTool(),
  image: new InsertImageTool(),
  capture: new CaptureTool(),
  note: new NoteTool(),
  flag: new FlagTool(),
};

export function getTool(id: string): Tool {
  return registry[id] ?? registry.select;
}
