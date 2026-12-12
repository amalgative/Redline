import { useEffect, useRef, useState } from "react";
import {
  deviceToPaper,
  pageToSheet,
  paperToDevice,
  sheetOriginOnPage,
  type PlotPlacement,
  zoomAt,
  type PaperArea,
  type PaperPoint,
  type PreviewCamera,
} from "./plotCamera";
import {
  renderFailure,
  type PageImage,
  type PageRender,
  type PageRenderer,
  type PlotText,
} from "./plotHost";
import {
  stampPlacement,
  stampText,
  type PlotStamp,
  type PlotStampValues,
} from "./plotStamp";

/**
 * The picture in a plot dialog: a piece of paper, the sheet on it, and a
 * camera — PORTABLE.
 *
 * ⚠⚠ **What this owns is the PAGE, and what the host owns is the DRAWING.**
 * The paper, where the sheet sits on it, the clip at its edge, the pan and the
 * zoom, the rubber band and the three things a render can come back as are all
 * the same in every application that plots. What is not the same is how a sheet
 * becomes pixels, and that arrives as `render`.
 *
 * ⚠⚠ **Where the sheet sits on the paper is computed HERE, from the output
 * scale the shared model produced.** It was computed in two places for a day
 * and they disagreed: the preview painted an ARCH-D sheet clean off the ARCH-A
 * paper it was showing, and a drafter saw a blank white page under a footer
 * reading "This is what will be written".
 *
 * ⚠ **A pending render is not an empty one.** The first paint says so in words,
 * because a page with nothing on it is exactly what a plot of an empty sheet
 * looks like — see `PageRender` for the same argument at greater length.
 */

/** How far one wheel notch zooms. */
const WHEEL_STEP = 1.15;

/** What was drawn last, and the sheet region it covered. */
interface Held {
  readonly image: PageImage;
  readonly area: PaperArea;
  readonly widthPx: number;
  readonly heightPx: number;
}

export function PlotPreviewSurface({
  page,
  sheet,
  outputScale,
  placement,
  renderKey,
  render,
  camera,
  onCamera,
  onResize,
  picking = false,
  onPicked,
  stamp,
  stampValues,
  text,
  surfaceColor = "#2a2a2e",
  paperColor = "#ffffff",
  inkColor = "#1c1c1e",
  errorColor = "#b3403f",
}: {
  /**
   * ⚠ Every word this surface shows. PORTABLE — it may import nothing outside
   * `ui/common`, so the host hands it words. See `PlotText` in `plotHost.ts`.
   *
   * ⚠⚠ It shows exactly ONE, and it is DRAWN ON THE CANVAS rather than in the
   * DOM — which is why no guard in `src/i18n/` could ever have named it, and
   * why it sat in English behind all three of them.
   */
  text: PlotText;
  /** The rectangle this plot produces, in paper units. */
  page: PaperArea | null;
  /** The sheet's own rectangle, in the same units. Placed centred on the page. */
  sheet: PaperArea | null;
  /** From the shared model. ⚠ The OUTPUT scale — never a drawing scale. */
  outputScale: number;
  /**
   * WHERE ON THE PAPER the plot sits (added 2026-08-12).
   *
   * ⚠⚠ **The picture has to move with it.** An offset the file honoured while
   * this kept centring would be the paper control's blank page in a milder
   * form: a correct picture of a different plot, under a footer promising it is
   * what will be written. Absent is CENTRED, which is what this always did.
   */
  placement?: PlotPlacement;
  /**
   * ⚠ **The host names its own changes.** Anything that would make `render`
   * draw differently — the sheet, the ink, a window — belongs in this string.
   * The renderer itself is read through a ref, so a host that rebuilds its
   * callback every render does not spin.
   */
  renderKey: string;
  render: PageRenderer;
  camera: PreviewCamera | null;
  onCamera: (camera: PreviewCamera) => void;
  /** The box's size in CSS pixels, whenever it changes. The host frames it. */
  onResize: (width: number, height: number) => void;
  /** While true, a drag draws a rectangle instead of panning. */
  picking?: boolean;
  /** ⚠ In the SHEET's own coordinates, whatever paper it is sitting on. */
  onPicked?: (area: PaperArea) => void;
  /**
   * §13.1a's plot stamp, shown exactly as the file will carry it.
   *
   * ⚠ Absent means no stamp, which is every host that has not asked for one —
   * so this component draws what it always did unless told otherwise.
   */
  stamp?: PlotStamp;
  /** ⚠ The HOST formats these; see `PlotStampValues` on why the date is a string. */
  stampValues?: PlotStampValues;
  surfaceColor?: string;
  paperColor?: string;
  inkColor?: string;
  errorColor?: string;
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const dragRef = useRef<{ x: number; y: number } | null>(null);
  const pickRef = useRef<PaperPoint | null>(null);
  const [band, setBand] = useState<PaperArea | null>(null);

  /** The last good picture, kept across a re-render so a pan does not flash. */
  const heldRef = useRef<Held | null>(null);
  const [result, setResult] = useState<PageRender | null>(null);
  const [pending, setPending] = useState(true);

  /** ⚠ Through a ref, so `render`'s identity cannot drive the effect below. */
  const renderRef = useRef(render);
  renderRef.current = render;

  /**
   * ⚠ Same reason, and it matters more here: the host memoises `text` on the
   * LANGUAGE, so depending on it would re-run the render effect — refetching
   * every page — each time the language changed. The effect only needs whatever
   * the sentence is at the moment a render throws.
   */
  const textRef = useRef(text);
  textRef.current = text;

  const factor = Number.isFinite(outputScale) && outputScale > 0 ? outputScale : 1;

  // The box's size, reported up so the host can frame the page. A ResizeObserver
  // rather than a window listener: the modal's own layout changes this without
  // the window changing at all.
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const tell = () => onResize(host.clientWidth, host.clientHeight);
    tell();
    const observer = new ResizeObserver(tell);
    observer.observe(host);
    return () => observer.disconnect();
    // ⚠ `onResize` is deliberately absent: a host passing an inline arrow would
    // otherwise tear down and rebuild the observer on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * What to ask for: the visible part of the sheet, at screen resolution.
   *
   * ⚠ Null when the sheet is off screen entirely — which is not "empty" and not
   * "failed", and must not be reported as either.
   */
  const want = visibleSheetArea(camera, page, sheet, factor, placement);
  const wantKey = want
    ? `${renderKey}|${round(want.area.min.x)},${round(want.area.min.y)},` +
      `${round(want.area.max.x)},${round(want.area.max.y)}|${want.widthPx}×${want.heightPx}`
    : null;

  useEffect(() => {
    if (!want || !wantKey) return;
    const controller = new AbortController();
    let live = true;
    setPending(true);
    void (async () => {
      let outcome: PageRender;
      try {
        outcome = await renderRef.current({
          area: want.area,
          widthPx: want.widthPx,
          heightPx: want.heightPx,
          signal: controller.signal,
        });
      } catch (error) {
        // ⚠ A host that throws must not blank the dialog. It becomes the one
        // state that says what went wrong.
        outcome = renderFailure(error, textRef.current.previewCouldNotBeDrawn);
      }
      // ⚠⚠ The signal is checked HERE rather than trusted to the host. A
      // superseded render is this component's own business: it moved on, so
      // whatever arrives is stale by definition — including an error the host
      // raised because we aborted it.
      if (!live || controller.signal.aborted) return;
      if (outcome.kind === "drawn") {
        heldRef.current = {
          image: outcome.image,
          area: want.area,
          widthPx: outcome.widthPx,
          heightPx: outcome.heightPx,
        };
      }
      else heldRef.current = null;
      setResult(outcome);
      setPending(false);
    })();
    return () => {
      live = false;
      controller.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantKey]);

  // The paint. Everything it reads is in the list, so a control that changed
  // nothing on screen is a missing entry here rather than a silent failure.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !camera || !page) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.max(1, Math.round(camera.width * dpr));
    canvas.height = Math.max(1, Math.round(camera.height * dpr));
    canvas.style.width = `${camera.width}px`;
    canvas.style.height = `${camera.height}px`;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    ctx.fillStyle = surfaceColor;
    ctx.fillRect(0, 0, camera.width, camera.height);

    const tl = paperToDevice(camera, { x: page.min.x, y: page.max.y });
    const br = paperToDevice(camera, { x: page.max.x, y: page.min.y });
    ctx.fillStyle = paperColor;
    ctx.fillRect(tl.x, tl.y, br.x - tl.x, br.y - tl.y);

    // Clipped to the PAPER, which is the media box: geometry off the page does
    // not reach the file either, and a preview showing it would be a picture of
    // a drawing nobody will hold.
    ctx.save();
    ctx.beginPath();
    ctx.rect(tl.x, tl.y, br.x - tl.x, br.y - tl.y);
    ctx.clip();
    const held = heldRef.current;
    if (held && sheet) {
      // ⚠ Placed by the area it was DRAWN for, not by the one just asked for —
      // so a pan shows the last picture in the right place until the next
      // arrives, rather than sliding it or blanking the page.
      const at = deviceRectOf(camera, page, sheet, factor, held.area, placement);
      /**
       * ⚠⚠ **One image pixel to one canvas pixel whenever it can be.** The
       * image was rendered for a whole number of pixels and this rectangle is
       * fractional, so blitting it to fit RESAMPLES the whole picture — driving
       * measured about a thousand ink pixels turning to intermediate grey, a
       * softening of every line in a surface whose own hint promises that "a
       * hairline stays a hairline". Half a pixel of placement error is the
       * cheaper of the two, and it is invisible.
       *
       * ⚠ The stretch is kept for the frame or two mid-gesture when the camera
       * has moved and the next render has not arrived: there the image really
       * is the wrong size, and the honest thing is to show it at the size it
       * now covers.
       */
      const exact =
        Math.abs(at.width - held.widthPx) < 1 && Math.abs(at.height - held.heightPx) < 1;
      if (exact) ctx.drawImage(held.image, Math.round(at.x), Math.round(at.y));
      else ctx.drawImage(held.image, at.x, at.y, at.width, at.height);
    }
    ctx.restore();

    /**
     * §13.1a's PLOT STAMP, drawn on the paper exactly as the PDF draws it.
     *
     * ⚠⚠ **The same two functions decide it here and in `plotPdf.ts`** —
     * `stampText` for the words and `stampPlacement` for the corner. This
     * surface's oldest and most expensive defect shape is *two producers of one
     * thing*, and a stamp is a particularly bad one to get wrong: the picture is
     * what a drafter checks BEFORE committing paper, so a preview that showed a
     * stamp the file does not carry would be believed.
     *
     * ⚠ **Only the WIDTH is measured locally**, and deliberately: a canvas
     * measures whatever the webview resolved and pdf-lib measures the embedded
     * face, so the two genuinely differ. Anchoring at the corner and running the
     * text inward is what makes that difference harmless — see `stampPlacement`.
     *
     * ⚠ Drawn AFTER the sheet and outside the clip, as the PDF draws it last:
     * a stamp under a border is a stamp nobody reads.
     */
    const stampWords = stamp ? stampText(stamp, stampValues ?? {}) : "";
    if (stamp && stampWords) {
      const at = stampPlacement(stamp, page.max.x - page.min.x, page.max.y - page.min.y);
      // The placement is relative to the PAGE's own corner, so it is offset by
      // where the page sits rather than assuming the page starts at zero.
      const anchor = paperToDevice(camera, {
        x: page.min.x + at.x,
        y: page.min.y + at.y,
      });
      const px = at.height * camera.scale;
      /**
       * ⚠⚠ **DRAWN HOWEVER SMALL IT GETS, and this was `>= 1` first.**
       *
       * Dropping it below a pixel looked like the screen's version of
       * `PLOT_MIN_TEXT_POINTS`. It is not: that constant is about what reaches
       * PAPER, and this is about what a drafter is shown. Measured while
       * driving — a 1/8" stamp on a 36 × 24 sheet zoomed to fit comes out at
       * **1.02 px**, so the threshold sat right against the ordinary case and a
       * larger sheet would have crossed it. The preview would then have omitted
       * a stamp the file still carries, at the one zoom the dialog OPENS on.
       *
       * ⚠ A smudge that is there beats an absence: it is honestly how big the
       * stamp is on that paper, and a drafter can zoom. **This surface's
       * promise is that the picture is the file.**
       */
      if (px > 0) {
        ctx.save();
        ctx.font = `${px}px sans-serif`;
        ctx.textAlign = at.hAlign;
        ctx.textBaseline = at.vAlign === "top" ? "top" : "alphabetic";
        ctx.fillStyle = inkColor;
        ctx.fillText(stampWords, anchor.x, anchor.y);
        ctx.restore();
      }
    }

    // The page's own edge, so white paper is visible against a light surface.
    ctx.strokeStyle = "rgba(0, 0, 0, 0.35)";
    ctx.lineWidth = 1;
    ctx.strokeRect(tl.x + 0.5, tl.y + 0.5, br.x - tl.x - 1, br.y - tl.y - 1);

    const message =
      result && result.kind !== "drawn"
        ? { text: result.reason, bad: result.kind === "failed" }
        : !held && pending
          ? // ⚠⚠ Said in words. A blank page and a page that has not been drawn
            // yet are the same picture, and one of them is a plot of an empty
            // sheet — which is a thing a drafter may genuinely be about to do.
            { text: text.drawingThePreview, bad: false }
          : null;
    if (message) {
      ctx.font = "13px sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = message.bad ? errorColor : inkColor;
      ctx.fillText(message.text, (tl.x + br.x) / 2, (tl.y + br.y) / 2, Math.abs(br.x - tl.x) - 16);
    }

    // The rubber band, over everything and only while picking. Chrome rather
    // than plot — nothing a drafter is still choosing can reach the file.
    if (band) {
      const a = paperToDevice(camera, { x: band.min.x, y: band.max.y });
      const b = paperToDevice(camera, { x: band.max.x, y: band.min.y });
      ctx.save();
      ctx.strokeStyle = "#4f9bd9";
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 3]);
      ctx.strokeRect(a.x, a.y, b.x - a.x, b.y - a.y);
      ctx.restore();
    }
  }, [
    camera,
    page,
    sheet,
    factor,
    /**
     * ⚠⚠ **`placement` is read by `deviceRectOf` and was missing from this
     * list**, which is exactly what the comment above this effect warns about.
     * It very nearly did not matter: moving the plot usually changes the
     * visible area too, so `wantKey` changes, a new `result` arrives and the
     * paint re-runs for a different reason. It stops being true the moment the
     * whole sheet is on screen — zoomed to fit, which is how the dialog OPENS —
     * because then the visible area is the whole sheet whatever the offset is.
     * The file would have moved and the picture would not.
     */
    placement,
    /**
     * ⚠ The stamp is read by the paint and changes NOTHING the renderer draws,
     * so `wantKey` never moves for it — it is `placement`'s case with no
     * accidental rescue at all. Ticking a field with the sheet zoomed to fit
     * would simply do nothing on screen while changing the file.
     *
     * ⚠ `stampValues` too: the date is a string the host re-formats, and a
     * stamp showing yesterday's run is the one thing a stamp must not do.
     */
    stamp,
    stampValues,
    result,
    pending,
    band,
    surfaceColor,
    paperColor,
    inkColor,
    errorColor,
  ]);

  /** Pointer position in canvas pixels. */
  const localPoint = (e: { clientX: number; clientY: number }): PaperPoint => {
    const rect = canvasRef.current?.getBoundingClientRect();
    return rect ? { x: e.clientX - rect.left, y: e.clientY - rect.top } : { x: 0, y: 0 };
  };

  const onPointerDown = (e: React.PointerEvent) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    if (picking && camera) {
      const at = deviceToPaper(camera, localPoint(e));
      pickRef.current = at;
      setBand({ min: at, max: at });
      return;
    }
    dragRef.current = { x: e.clientX, y: e.clientY };
  };

  const onPointerMove = (e: React.PointerEvent) => {
    if (!camera) return;
    if (picking) {
      const from = pickRef.current;
      if (!from) return;
      setBand({ min: from, max: deviceToPaper(camera, localPoint(e)) });
      return;
    }
    const from = dragRef.current;
    if (!from) return;
    // Paper moves WITH the cursor, so the camera centre moves against it — and
    // the Y term is negated because the canvas axis is the other way up.
    onCamera({
      ...camera,
      center: {
        x: camera.center.x - (e.clientX - from.x) / camera.scale,
        y: camera.center.y + (e.clientY - from.y) / camera.scale,
      },
    });
    dragRef.current = { x: e.clientX, y: e.clientY };
  };

  const endDrag = () => {
    dragRef.current = null;
    if (!picking) return;
    const from = pickRef.current;
    pickRef.current = null;
    const drawn = band;
    setBand(null);
    if (!from || !drawn || !page || !sheet) return;
    // A click rather than a drag leaves picking ARMED rather than setting a
    // zero-area page: refusing and staying in the mode is what a drafter who
    // mis-clicked wants, and a rectangle with no area is not a page.
    if (!(Math.abs(drawn.max.x - drawn.min.x) > 0) || !(Math.abs(drawn.max.y - drawn.min.y) > 0)) {
      return;
    }
    /**
     * ⚠⚠ **Converted out of PAGE coordinates and into the SHEET's.** The drag
     * happened on a piece of paper the sheet may be sitting on at 1:3; reading
     * those numbers as sheet coordinates crops the plot to a rectangle nobody
     * drew, and it looks like a plausible one.
     */
    const a = pageToSheet(page, sheet, factor, drawn.min);
    const b = pageToSheet(page, sheet, factor, drawn.max);
    onPicked?.({
      min: { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y) },
      max: { x: Math.max(a.x, b.x), y: Math.max(a.y, b.y) },
    });
  };

  return (
    <div
      ref={hostRef}
      style={{
        flex: 1,
        minWidth: 0,
        minHeight: 320,
        overflow: "hidden",
        background: surfaceColor,
        cursor: picking ? "crosshair" : "grab",
      }}
      onWheel={(e) => {
        if (!camera) return;
        e.preventDefault();
        onCamera(zoomAt(camera, localPoint(e), e.deltaY < 0 ? WHEEL_STEP : 1 / WHEEL_STEP));
      }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
    >
      <canvas ref={canvasRef} style={{ display: "block" }} />
    </div>
  );
}

/** Sizes as a key, without floating-point noise re-rendering on every frame. */
const round = (n: number): number => Math.round(n * 1000) / 1000;

/** Where a region of the sheet lands on the canvas. */
function deviceRectOf(
  cam: PreviewCamera,
  page: PaperArea,
  sheet: PaperArea,
  factor: number,
  area: PaperArea,
  placement?: PlotPlacement,
): { x: number; y: number; width: number; height: number } {
  const origin = sheetOriginOnPage(page, sheet, factor, placement);
  const onPage = (p: PaperPoint) => ({
    x: origin.x + (p.x - sheet.min.x) * factor,
    y: origin.y + (p.y - sheet.min.y) * factor,
  });
  const tl = paperToDevice(cam, onPage({ x: area.min.x, y: area.max.y }));
  const br = paperToDevice(cam, onPage({ x: area.max.x, y: area.min.y }));
  return { x: tl.x, y: tl.y, width: br.x - tl.x, height: br.y - tl.y };
}

/**
 * The part of the sheet worth drawing, and how many pixels of it are on screen.
 *
 * ⚠ The visible part, at screen resolution — never the whole sheet at some
 * capped size. See `PageRenderRequest.area`.
 */
function visibleSheetArea(
  cam: PreviewCamera | null,
  page: PaperArea | null,
  sheet: PaperArea | null,
  factor: number,
  placement?: PlotPlacement,
): { area: PaperArea; widthPx: number; heightPx: number } | null {
  if (!cam || !page || !sheet) return null;
  const view = {
    min: deviceToPaper(cam, { x: 0, y: cam.height }),
    max: deviceToPaper(cam, { x: cam.width, y: 0 }),
  };
  const origin = sheetOriginOnPage(page, sheet, factor, placement);
  const sheetOnPage = {
    min: origin,
    max: {
      x: origin.x + (sheet.max.x - sheet.min.x) * factor,
      y: origin.y + (sheet.max.y - sheet.min.y) * factor,
    },
  };
  // ⚠ Against the PAGE as well as the view: everything off the paper is clipped
  // away, so rendering it is pixels nobody will ever see.
  const min = {
    x: Math.max(view.min.x, page.min.x, sheetOnPage.min.x),
    y: Math.max(view.min.y, page.min.y, sheetOnPage.min.y),
  };
  const max = {
    x: Math.min(view.max.x, page.max.x, sheetOnPage.max.x),
    y: Math.min(view.max.y, page.max.y, sheetOnPage.max.y),
  };
  if (!(max.x > min.x) || !(max.y > min.y)) return null;

  const widthPx = Math.max(1, Math.round((max.x - min.x) * cam.scale));
  const heightPx = Math.max(1, Math.round((max.y - min.y) * cam.scale));
  const area = {
    min: pageToSheet(page, sheet, factor, min),
    max: pageToSheet(page, sheet, factor, max),
  };
  return { area, widthPx, heightPx };
}
