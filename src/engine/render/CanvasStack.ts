import type { PageBox } from "../viewport/pageLayout";
import type { ViewportState } from "../viewport/ViewportTransform";
import type { RegionRaster, RenderedPage } from "./PdfRenderer";

/** One sheet to draw: a rendered raster and the box the layout gave its page. */
export interface StackSheet {
  box: PageBox;
  /**
   * The rasterised sheet, or absent while it is still being rendered.
   *
   * ⚠⚠ **Absent means "not yet", and it must still be DRAWN as something.** A
   * sheet skipped entirely leaves the column showing bare app background where
   * paper belongs — measured on a 21-sheet set, a fast scroll left 100% of this
   * canvas transparent. Painting the box and its hairline keeps the column's
   * shape honest while the bitmap catches up: the reader sees a sheet arriving,
   * not a hole.
   *
   * ⚠ Only the PAINT path passes these. Everything else in `Viewport.tsx` that
   * asks "which sheets are on screen" — text-layer hosts, markup drawing, raster
   * pruning — still uses the rastered-only list, because a placeholder is not
   * somewhere a markup or a text overlay can go.
   *
   * ⚠⚠ **THERE IS STILL NO PROBE FOR THIS, AFTER FOUR ATTEMPTS, AND THE REASON
   * MOVED EACH TIME.** Every version passed with this branch mutated away, so
   * every version was deleted rather than loosened until it looked meaningful
   * (rule 20). What each one ruled out is worth more than the checks were:
   *
   * 1-3. `fixtures/sample.pdf` has TWO pages; page 1's bitmap is cached from
   *    single mode before the column exists and page 2's lands before any
   *    gesture reaches it, so it cannot hold an un-rastered VISIBLE sheet.
   *    That produced `fixtures/multipage.pdf` — 16 sheets, generated, committed.
   * 4. On that fixture it STILL could not fail, and depth was not the missing
   *    property: a cheap vector page rasterises in milliseconds, so the sheets
   *    were cached before the harness could look. The generator grew a heavy
   *    shared layer (4,000 hatch segments, one Form XObject) — and it still
   *    could not fail.
   *
   * ⚠⚠ **Two measured findings came out of that, and they matter more than the
   * probe would have:**
   *
   * - **The instrument was part of the problem.** A full-canvas `getImageData`
   *   scan costs ~6 ms unthrottled and **~113 ms under the 20× CPU throttle the
   *   probe needs** — the throttle slows the SAMPLER as much as the app, and the
   *   window being measured is about that long. Narrowing to a 40 px band fixed
   *   the sampler and did not make the check fail, which is what rules the
   *   instrument out as the remaining cause.
   * - **The clamp probably closed most of this.** Before `clampPan`, a scroll
   *   ran off the end of the document and the window went 100% empty — that is
   *   the state the "0% → 62%" figure was caught in, by a single snapshot. With
   *   the column unable to leave the document, an un-rastered sheet is only ever
   *   a sliver of the view: re-measured on the real 21-sheet set with this
   *   branch mutated away, the emptiest reading is **58%**, not 0%.
   *
   * ⚠ So this branch is correct and cheap, its remaining benefit is smaller than
   * it first appeared, and **the honest state is that nothing guards it**. Do not
   * write a fifth probe without first making the state reproducible.
   */
  page?: RenderedPage;
}

/** The sharp-region overlay, tagged with the page it was rendered for.
 *  ⚠ The tag is not optional bookkeeping: a region drawn over the wrong sheet
 *  is a slice of another page's drawing, at the right zoom, in the right place. */
export interface StackRegion {
  page: number;
  raster: RegionRaster;
}

/**
 * Owns the four stacked canvases (plan.md A5): raster (PDF page), wash
 * (highlight fills, blended against the page — see the constructor), markup
 * (vector markups — Phase 1), interaction (ghosts/grips/snap — Phase 1).
 * Handles devicePixelRatio and container resizing. React mounts the container;
 * everything here is imperative to keep React out of the render hot path.
 */
export class CanvasStack {
  readonly raster: HTMLCanvasElement;
  readonly wash: HTMLCanvasElement;
  readonly markup: HTMLCanvasElement;
  readonly interaction: HTMLCanvasElement;

  private readonly container: HTMLElement;
  private dpr = window.devicePixelRatio || 1;

  constructor(container: HTMLElement) {
    this.container = container;
    this.raster = this.makeCanvas(1);
    /**
     * ⚠⚠ Highlight washes, and ONLY highlight washes, because a canvas
     * `multiply` needs something to multiply WITH. `MarkupRenderer` paints a
     * highlight with `globalCompositeOperation = "multiply"` so the page reads
     * through it like a marker; on the markup layer the destination is
     * transparent, multiply degenerates to source-over, and the wash came out
     * flatly opaque — a highlight that hid the words it highlighted. A CSS
     * blend mode composites against the RASTER beneath instead, which is the
     * one place the page actually is.
     *
     * ⚠ Its own layer rather than `mix-blend-mode` on the markup layer, which
     * would be one line. A REDACTION is an opaque cover — "so what's underneath
     * is hidden on screen" — and its colour is the user's: a white redaction
     * would multiply away to nothing and reveal exactly what it exists to hide.
     * Blend modes cannot be applied per-markup on a shared canvas, so the
     * markups that need one get a canvas.
     *
     * ⚠ Below the markup layer, so line-work stays crisp over a wash — and a
     * highlight therefore does NOT tint markups drawn before it, only the page.
     */
    this.wash = this.makeCanvas(2);
    this.wash.style.mixBlendMode = "multiply";
    this.markup = this.makeCanvas(3);
    this.interaction = this.makeCanvas(4);
    this.resize();
  }

  private makeCanvas(z: number): HTMLCanvasElement {
    const c = document.createElement("canvas");
    Object.assign(c.style, {
      position: "absolute",
      inset: "0",
      width: "100%",
      height: "100%",
      zIndex: String(z),
    } satisfies Partial<CSSStyleDeclaration>);
    this.container.appendChild(c);
    return c;
  }

  get cssSize(): { w: number; h: number } {
    return { w: this.container.clientWidth, h: this.container.clientHeight };
  }

  /** Match backing-store size to the container in device pixels. */
  resize(): void {
    this.dpr = window.devicePixelRatio || 1;
    const { w, h } = this.cssSize;
    for (const c of [this.raster, this.wash, this.markup, this.interaction]) {
      c.width = Math.max(1, Math.floor(w * this.dpr));
      c.height = Math.max(1, Math.floor(h * this.dpr));
    }
  }

  /**
   * Clear and paint the sheets under the current viewport transform. Each draws
   * its full-page base bitmap (the fast fallback, sharp enough at low/mid zoom);
   * one of them may carry an optional sharp `region` — a slice re-rasterized at
   * the on-screen density — anchored to its page in point space, so at deep zoom
   * the visible area is crisp without ever rendering the whole (huge) sheet.
   *
   * ⚠⚠ **A LIST, anchored at box origins, and that is the whole difference
   * between one page and a column.** This took a single `RenderedPage` and
   * drew it at the viewport origin, which is what made the pane single-page in
   * the raster layer specifically: there was nowhere to say WHERE a sheet goes.
   * Single mode is a list of one whose box is at the origin, so it is not a
   * special case here either.
   *
   * ⚠ A sheet's bitmap is drawn into its box's PRESENTED size. The renderer has
   * already turned the raster, so the box's `width`/`height` are the right
   * numbers and `sourceWidth`/`sourceHeight` would draw a rotated page into its
   * own unrotated footprint — squashed, and only on rotated pages.
   */
  drawStack(
    sheets: readonly StackSheet[],
    vp: ViewportState,
    region?: StackRegion | readonly StackRegion[],
  ): void {
    const regions = !region ? [] : Array.isArray(region) ? region : [region as StackRegion];
    const regionForPage = (pg: number) => regions.find((r) => r.page === pg);
    const ctx = this.raster.getContext("2d");
    if (!ctx) return;
    const { w, h } = this.cssSize;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0); // draw in CSS px
    ctx.clearRect(0, 0, w, h);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    for (const { box, page } of sheets) {
      // The sheet's own screen origin: the viewport's, shifted by its place in
      // the stack. Every anchored quantity below is this one substitution.
      const ox = vp.offsetX + box.x * vp.scale;
      const oy = vp.offsetY + box.y * vp.scale;
      const pageDrawable =
        !!page &&
        ((page.bitmap as { width?: number }).width ?? 1) > 0 &&
        ((page.bitmap as { height?: number }).height ?? 1) > 0;
      if (page && pageDrawable) {
        ctx.save();
        ctx.translate(ox, oy);
        ctx.scale(vp.scale, vp.scale);
        // The bitmap may be rasterized at any density (renderScale); drawing it into
        // the page's point-space box scales it to fit either way.
        ctx.drawImage(page.bitmap, 0, 0, box.width, box.height);
        ctx.restore();
      } else {
        /**
         * The sheet is still rendering. A mid-grey wash at low alpha reads as
         * paper-on-its-way on both light and dark, and — like the hairline
         * below — is ~unchanged by Dark Sheets' invert, so it cannot flip to a
         * bright block on an OLED background.
         */
        ctx.fillStyle = "rgba(128,128,128,0.12)";
        ctx.fillRect(ox, oy, box.width * vp.scale, box.height * vp.scale);
      }
      // Sharp region overlay: the region's page-point rect mapped to screen (CSS)
      // px under the current viewport. Anchored to the page, so it stays put as the
      // viewport pans/zooms (softening only until the next re-render).
      const matched = regionForPage(box.page);
      const regionDrawable =
        !!matched &&
        ((matched.raster.bitmap as { width?: number }).width ?? 1) > 0 &&
        ((matched.raster.bitmap as { height?: number }).height ?? 1) > 0;
      if (page && pageDrawable && matched && regionDrawable) {
        // Snap to the device-pixel grid so the (near-1:1) blit doesn't resample and
        // soften/alias the already-sharp region bitmap.
        const snap = (v: number) => Math.round(v * this.dpr) / this.dpr;
        const r = matched.raster;
        const rx = snap(ox + r.x * vp.scale);
        const ry = snap(oy + r.y * vp.scale);
        ctx.drawImage(r.bitmap, rx, ry, snap(r.w * vp.scale), snap(r.h * vp.scale));
      }
      // Page-edge hairline so the sheet boundary stays visible even when the sheet
      // is inverted (Dark Sheets) on a near-black (OLED) background. A mid-grey is
      // ~unchanged by the invert filter, so it reads on both light and dark.
      //
      // ⚠ In a column this stops being decoration: it is the only thing that
      // separates two white sheets whose gap has scrolled off screen.
      ctx.strokeStyle = "rgba(128,128,128,0.75)";
      ctx.lineWidth = 1;
      ctx.strokeRect(
        ox + 0.5,
        oy + 0.5,
        Math.round(box.width * vp.scale),
        Math.round(box.height * vp.scale),
      );
    }
  }

  /** Draw onto the wash, markup or interaction layer in CSS-px space (clears first). */
  withLayer(
    layer: "wash" | "markup" | "interaction",
    fn: (ctx: CanvasRenderingContext2D, size: { w: number; h: number }) => void,
  ): void {
    const canvas =
      layer === "wash" ? this.wash : layer === "markup" ? this.markup : this.interaction;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const size = this.cssSize;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, size.w, size.h);
    fn(ctx, size);
  }

  /**
   * Compose view-only raster filters for dark-sheets invert and Print Production
   * Output Preview (`grayscale`, `cmyk-soft`, `high-contrast`) without modifying markups or PDFs.
   */
  setPageFilter(invert: boolean, outputPreview: "none" | "grayscale" | "cmyk-soft" | "high-contrast" = "none"): void {
    const parts: string[] = [];
    if (invert) parts.push("invert(1) hue-rotate(180deg)");
    if (outputPreview === "grayscale") parts.push("grayscale(1)");
    else if (outputPreview === "cmyk-soft") parts.push("saturate(0.75) contrast(0.94)");
    else if (outputPreview === "high-contrast") parts.push("grayscale(1) contrast(1.65)");
    this.raster.style.filter = parts.join(" ");
  }

  /** Dark-sheets toggle: smart-invert the raster canvas only. */
  setInvert(on: boolean): void {
    this.setPageFilter(on, "none");
  }

  destroy(): void {
    for (const c of [this.raster, this.wash, this.markup, this.interaction]) c.remove();
  }
}
