import { fitPlan, toPreview, type StitchPlan } from "../pages/stitchCompose";

/**
 * The stitched LAYOUT preview (Feature_list.md §279, §1742).
 *
 * ⚠ **This is not the composed drawing.** It draws where each sheet's region
 * lands and which seams are joined — enough to see whether a layout is right —
 * and deliberately does not rasterize the pages. The full-fidelity output has to
 * render N sheets and paint each region through its transform, and that is the
 * one part this harness cannot verify at all (HANDOFF trap 11 parks the render
 * loop, so a raster neither resolves nor rejects). Shipping the schematic first
 * means the layout is checkable now and the raster is a separate, thin step.
 *
 * Drawn with a recording context in the tests rather than screenshotted, for the
 * same reason (`legendDraw.test.ts` is the precedent).
 */

export interface StitchPreviewTheme {
  /** Region outline. */
  stroke: string;
  /** Region wash, so overlapping sheets are visible as overlap. */
  fill: string;
  /** A matchline that is paired — a real join. */
  seamJoined: string;
  /** A matchline with no partner: a loose edge, drawn dashed. */
  seamLoose: string;
  text: string;
}

export const STITCH_PREVIEW_THEME: StitchPreviewTheme = {
  stroke: "#00a2ff",
  fill: "rgba(0,162,255,0.10)",
  seamJoined: "#00c878",
  seamLoose: "#ffb020",
  text: "#c8c8c8",
};

export function drawStitchPreview(
  ctx2d: CanvasRenderingContext2D,
  plan: StitchPlan,
  opts: { width: number; height: number; theme?: StitchPreviewTheme },
): void {
  const theme = opts.theme ?? STITCH_PREVIEW_THEME;
  const f = fitPlan(plan.bounds, opts.width, opts.height);
  const P = (p: { x: number; y: number }) => toPreview(p, f, opts.height);

  ctx2d.save();

  for (const r of plan.regions) {
    if (r.placed.length < 3) continue;
    ctx2d.beginPath();
    const first = P(r.placed[0]);
    ctx2d.moveTo(first.x, first.y);
    for (let i = 1; i < r.placed.length; i++) {
      const q = P(r.placed[i]);
      ctx2d.lineTo(q.x, q.y);
    }
    ctx2d.closePath();
    ctx2d.fillStyle = theme.fill;
    ctx2d.fill();
    ctx2d.strokeStyle = theme.stroke;
    ctx2d.lineWidth = 1.5;
    ctx2d.stroke();

    // Label the sheet inside its own region, so a layout with sheets in an
    // unexpected order is readable rather than just "wrong-looking".
    const cx = r.placed.reduce((s, p) => s + p.x, 0) / r.placed.length;
    const cy = r.placed.reduce((s, p) => s + p.y, 0) / r.placed.length;
    const c = P({ x: cx, y: cy });
    ctx2d.fillStyle = theme.text;
    ctx2d.font = "11px system-ui, sans-serif";
    ctx2d.textAlign = "center";
    ctx2d.fillText(`Page ${r.page + 1}`, c.x, c.y);
  }

  // Seams last, so a join is never hidden under the next sheet's wash.
  for (const s of plan.seams) {
    const a = P(s.a);
    const b = P(s.b);
    ctx2d.beginPath();
    ctx2d.moveTo(a.x, a.y);
    ctx2d.lineTo(b.x, b.y);
    // ⚠ Joined vs loose is the whole point of looking at this: an unpaired
    // matchline is why a sheet is missing from the view, and it must not look
    // the same as a working seam.
    ctx2d.strokeStyle = s.joined ? theme.seamJoined : theme.seamLoose;
    ctx2d.lineWidth = 2;
    ctx2d.setLineDash(s.joined ? [] : [5, 4]);
    ctx2d.stroke();
    ctx2d.setLineDash([]);
  }

  ctx2d.restore();
}
