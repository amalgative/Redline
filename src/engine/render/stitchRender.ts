import { fitPlan, type FitTransform, type StitchPlan } from "../pages/stitchCompose";

/**
 * The COMPOSED render (Feature_list.md §279, §1742) — the sheets themselves,
 * painted into one continuous view.
 *
 * `stitchPreview.ts` draws the schematic; this draws the drawing. The CALL
 * SEQUENCE is tested against a recording context — clip, transform, draw,
 * restore, once per placed region — so the ordering mistakes that would break it
 * are pinned without a browser.
 *
 * ⚠ **This file used to say the pixels "cannot be checked in this harness".
 * That was wrong, and believing it cost this module a session of being shipped
 * upside down.** Trap 11 parks the render loop only while nothing is painting;
 * patching `requestAnimationFrame` to a `setTimeout` shim unparks it, and the
 * composed view then rasterizes and can be read straight off the canvas with
 * `getImageData`. That is how the Y-flip below was finally caught — after the
 * call-sequence tests, the matrix oracle and all five gates passed it.
 *
 * ## Why each region is clipped
 *
 * A stitching region is the part of a sheet that belongs in the view: the plan
 * area without its title block, revision table or borders. Painting the whole
 * page and letting the next sheet cover it leaves whatever sticks out past the
 * last sheet — a title block stranded in the middle of the composed drawing.
 */

/** A page's raster, and the scale it was rendered at (device px per point). */
export interface PageRaster {
  bitmap: CanvasImageSource;
  scale: number;
  /**
   * The bitmap's size in DEVICE PIXELS.
   *
   * ⚠ Carried explicitly rather than read off `bitmap`, because
   * `CanvasImageSource` is a union — an `SVGImageElement` has no numeric
   * `height` at all — and because the composition genuinely needs the height to
   * flip the image the right way up (see below). A raster that cannot say how
   * tall it is cannot be oriented.
   */
  widthPx: number;
  heightPx: number;
}

export interface StitchRenderOptions {
  width: number;
  height: number;
  /** Paper, painted first so a gap between sheets reads as paper, not as void. */
  background?: string;
  /** Supplied per page; a page with no raster is SKIPPED and reported. */
  rasters: Map<number, PageRaster>;
}

export interface StitchRenderResult {
  /** Pages that were placed but had no raster to paint. */
  missing: number[];
  painted: number;
}

/**
 * Paint `plan` into `ctx2d`.
 *
 * ⚠ Returns what it could NOT do. A page whose raster failed is otherwise an
 * invisible hole in a drawing that looks finished — the same failure mode as a
 * dropped page, one layer down.
 */
export function renderStitched(
  ctx2d: CanvasRenderingContext2D,
  plan: StitchPlan,
  opts: StitchRenderOptions,
): StitchRenderResult {
  const f: FitTransform = fitPlan(plan.bounds, opts.width, opts.height);
  const missing: number[] = [];
  let painted = 0;

  if (opts.background) {
    ctx2d.save();
    ctx2d.fillStyle = opts.background;
    ctx2d.fillRect(0, 0, opts.width, opts.height);
    ctx2d.restore();
  }

  for (const r of plan.regions) {
    const raster = opts.rasters.get(r.page);
    if (!raster) {
      if (!missing.includes(r.page)) missing.push(r.page);
      continue;
    }
    if (r.placed.length < 3) continue;

    ctx2d.save();

    // 1. Clip to where this region LANDS, in composed→preview pixels.
    ctx2d.beginPath();
    for (let i = 0; i < r.placed.length; i++) {
      const p = r.placed[i];
      const x = p.x * f.scale + f.tx;
      // ⚠ Y flips here exactly as in the schematic: canonical is Y-up, a canvas
      // is Y-down. The clip and the image must flip the SAME way or the sheet is
      // drawn outside its own clip and nothing appears at all.
      const y = opts.height - (p.y * f.scale + f.ty);
      if (i === 0) ctx2d.moveTo(x, y);
      else ctx2d.lineTo(x, y);
    }
    ctx2d.closePath();
    ctx2d.clip();

    // 2. Compose: preview fit ∘ Y-flip ∘ page placement ∘ raster scale.
    //    Applied as one matrix rather than several drawImage arguments, because
    //    a placement carries a ROTATION and drawImage cannot express one.
    const { rot, dx, dy } = r.transform;
    const c = Math.cos(rot);
    const s = Math.sin(rot);
    // page point → composed: [c -s dx; s c dy]. Composed → preview: scale, then
    // flip Y about the canvas height. Folded together:
    ctx2d.setTransform(
      f.scale * c,
      -f.scale * s,
      -f.scale * s,
      -f.scale * c,
      f.scale * dx + f.tx,
      opts.height - (f.scale * dy + f.ty),
    );
    // The raster is in device px at `raster.scale`, so undo that to get points —
    // and FLIP Y while undoing it.
    //
    // ⚠ **The matrix above works in the page's own canonical space, which is
    // Y-UP (HANDOFF trap 3); a bitmap's space is Y-DOWN, with row 0 along the
    // sheet's TOP edge.** Undoing only the scale leaves those two disagreeing
    // and every sheet paints MIRRORED about its own middle — inside its clip, at
    // the right size, in the right place, the correct way round left-to-right.
    // Nothing looks wrong until you read the text on it, which is why this
    // survived to being watched on screen.
    //
    // ⚠ The matrix oracle in the tests cannot catch this on its own: it checks
    // where page POINTS land, and a bitmap's orientation is not a page point.
    // `an image row 0 lands on the sheet's TOP edge` is the test that does.
    const inv = 1 / raster.scale;
    ctx2d.scale(inv, -inv);
    // ⚠ Drawn at the ORIGIN of the page's own space — offset only by the flip.
    // The transform above already carries the placement; offsetting for it here
    // as well doubles it. In the flipped frame the image hangs DOWN from the
    // sheet's top edge, so its top-left sits at -heightPx.
    try {
      ctx2d.drawImage(raster.bitmap, 0, -raster.heightPx);
      painted++;
    } catch {
      // One unpaintable sheet must not abandon the whole composition.
      if (!missing.includes(r.page)) missing.push(r.page);
    }

    ctx2d.restore();
  }

  return { missing: missing.sort((a, b) => a - b), painted };
}
