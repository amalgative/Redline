import type { Bitmap } from "../ocr/deskew";
import { MAX_SKEW_DEG, calculateSkewAngle, rotateBilinear } from "../ocr/deskew";
import { removeSpeckles } from "../ocr/despeckle";
import { isNearlyIdentity, suggestSize, warpQuad, type Quad } from "./perspective";

/**
 * `spec_hard.md` §H5 Phase 1 — the CAPTURE PIPELINE.
 *
 * §H5.2's chain: **correct → deskew → threshold**. Perspective removes the
 * projective distortion, §H4a's deskew removes the residual rotation, and
 * despeckle removes the grain a phone sensor adds in poor light.
 *
 * ⚠ Every step is OPTIONAL and every one REPORTS what it did, because a
 * pipeline that silently skips a step and one that silently fails at it look
 * identical from the outside. {@link ScanReport} is the difference.
 *
 * ## ⚠⚠⚠ ONE DISAGREEMENT WITH §H5.2, STATED RATHER THAN SMUGGLED
 *
 * **§H5.2 ends the chain with "threshold" and this pipeline does not offer one,
 * because for THIS product's main case thresholding destroys the subject.**
 *
 * §H5.2's own scenario is *"people photograph a marked-up print on site"*. A
 * marked-up print is a black-and-white drawing **plus coloured redline** — that
 * is the entire reason the photograph is being taken. Binarising it to black and
 * white throws the redline away: a red cloud and a black grid line both become
 * ink, and a yellow highlight becomes white paper. **The one thing the user
 * photographed is the one thing a threshold cannot keep.**
 *
 * ⚠ Thresholding is right for the case §H5.2 inherits it from — §H4b's OCR
 * preprocessing, where the input is a SCAN of an unmarked sheet and colour
 * carries nothing. It is right for Phase 2's scanner `mode: "lineart"` too. It
 * is wrong here, and the difference is what the paper has on it.
 *
 * ⚠⚠ **A global threshold would be wrong even without that argument.** A
 * photograph has uneven illumination — one side of a sheet under a window is
 * brighter than the other — so a single cutoff blows out one half and fills in
 * the other. ▶ **An adaptive threshold is not built here** — Sauvola or similar
 * is the correct tool, and that is a real piece of work rather than a line. It
 * is not pretended to be built either.
 *
 * ▶ **`spec_hard.md` §H5.2 should be amended**, not this file. `CLAUDE.md`'s rule
 * where two documents disagree: the higher one wins, and tell somebody — so this
 * is the telling, and the amendment is owed.
 *
 * ## ⛔⛔ DESKEW CANNOT BE TRUSTED ALONE ON A CAMERA FRAME — MEASURED
 *
 * §H4a's ±15° range is right for a SCANNER, where a sheet is held by rollers. A
 * handheld phone easily exceeds it. Measured 2026-09-10 against
 * `calculateSkewAngle`, ruled fixtures at 120×120:
 *
 * | true skew | measured | |
 * |---|---|---|
 * | 13° | 13° | accurate |
 * | 15° | 15° | accurate, and at the limit |
 * | 16° | **15°** | saturated — detectable |
 * | 17° | **15°** | saturated — detectable |
 * | 18° | **−2.6°** | ⛔ small, confident, WRONG |
 * | 20° | **2.3°** | ⛔ |
 * | 22° | **1.2°** | ⛔ |
 * | 25° | **−0.2°** | ⛔ |
 *
 * ⚠⚠⚠ **Beyond about 18° it does not saturate — it returns a small number with
 * no sign that anything is wrong.** A page tilted 25° measures −0.2° and this
 * pipeline would call it *"already straight"*. There is no value-based test that
 * can catch that, so none is pretended; `pipeline.test.ts` PINS the behaviour
 * instead, so a future change to §H4a's range surfaces as a failure here rather
 * than as a silent improvement nobody notices.
 *
 * ▶ **What actually protects the user is the PERSPECTIVE step**, and this is the
 * second reason the order is fixed: four corners dragged onto the sheet produce
 * an upright image whatever the phone was doing, leaving deskew a residual
 * correction of a degree or two — inside the range where it is accurate.
 * **Deskew is a refinement here, never the primary straightener**, and a dialog
 * offering it as an ALTERNATIVE to dragging the corners would be offering
 * something that silently fails on exactly the photographs this feature exists
 * for.
 *
 * ## ⚠⚠ DESPECKLE IS OFF BY DEFAULT, AND THAT IS THE SAME ARGUMENT
 *
 * `removeSpeckles` erases small dark components. On a scan they are sensor
 * grain. On a photographed drawing they are **dimension ticks, hatch dots,
 * decimal points and the dot of a hand-drawn revision cloud**. §H4a's despeckle
 * ships defaulting to single pixels only, which is conservative — but on a
 * capture that is already below 150 DPI a decimal point IS a single dark pixel.
 * ⚠ Offered, defaulted off, and the report says whether it ran.
 */

/** What the user asked for. ⚠ Every field defaults to the conservative answer. */
export interface ScanPostProcess {
  /** Rectify using the quad. Ignored when no quad is given. */
  perspective?: boolean;
  /** §H4a's skew correction, on the rectified pixels. */
  deskew?: boolean;
  /**
   * Remove single-pixel dark specks.
   *
   * ⚠ Default OFF — see the header. On a low-DPI capture a decimal point is a
   * single dark pixel, and this cannot tell one from sensor grain.
   */
  despeckle?: boolean;
}

/**
 * Where a finished capture goes — §H5.3's `ScanTarget`.
 *
 * ⚠ Mirrored from the spec rather than invented, so Phase 2's scanner and Phase
 * 1's camera hand their output to the same place. Nothing in this file consumes
 * it; the dialog does.
 */
export type ScanTarget =
  | { kind: "new-document" }
  | { kind: "insert-pages"; after: number }
  | { kind: "image-markup"; page: number };

/** What each step actually did. ⚠ Reported, never inferred from the output. */
export interface ScanReport {
  /** `null` when no quad was given or the caller turned it off. */
  perspective: { applied: boolean; reason?: string; width: number; height: number } | null;
  deskew: { applied: boolean; degrees: number; reason?: string } | null;
  despeckle: { applied: boolean; removed: number } | null;
}

export interface ScanResult {
  image: Bitmap;
  report: ScanReport;
}

/**
 * A skew this small is not worth a full resample.
 *
 * ⚠ `deskew.ts` measures in 0.1° steps, so anything under that is measurement
 * noise rather than a rotation — and rotating by it costs every pixel an
 * interpolation between its neighbours for no visible change.
 */
export const MIN_DESKEW_DEG = 0.1;

/**
 * Run a captured frame through the chain.
 *
 * ⚠⚠ **The order is not adjustable and the reason is geometric.** Deskew
 * measures a dominant text/line angle; on a frame that still carries perspective
 * there IS no single dominant angle — the top of the sheet and the bottom
 * converge — so measuring before rectifying gives a confident answer to the
 * wrong question. Rectify first, always.
 *
 * ⚠ Each step feeds the next, and a step that refuses passes the image through
 * untouched with a REASON rather than failing the run. A capture that came back
 * slightly crooked is worth having; a capture that came back as an error is not.
 */
export function runCameraScan(frame: Bitmap, quad: Quad | null, opts: ScanPostProcess = {}): ScanResult {
  let image = frame;
  const report: ScanReport = { perspective: null, deskew: null, despeckle: null };

  if (quad !== null && opts.perspective !== false) {
    const size = suggestSize(quad);
    if (isNearlyIdentity(quad, { width: frame.width, height: frame.height })) {
      /* ⚠ The handles were never moved. A full projective resample here would
         interpolate every pixel between its neighbours to reproduce the frame
         it started from — softer, slower, and identical in intent. */
      report.perspective = {
        applied: false,
        reason: "the corners are the frame's own — nothing to correct",
        width: frame.width,
        height: frame.height,
      };
    } else {
      const warped = warpQuad(frame, quad, size);
      if (warped === null) {
        /* ⚠⚠ `warpQuad` refuses a degenerate quad rather than returning garbage
           — see `perspective.ts`. Passing the frame through is the right
           degradation: the user still gets their photograph. */
        report.perspective = {
          applied: false,
          reason: "those four corners do not make a quadrilateral — three of them are in a line",
          width: frame.width,
          height: frame.height,
        };
      } else {
        image = warped;
        report.perspective = { applied: true, width: warped.width, height: warped.height };
      }
    }
  }

  if (opts.deskew) {
    const deg = calculateSkewAngle(image);
    if (!Number.isFinite(deg)) {
      report.deskew = { applied: false, degrees: 0, reason: "no dominant angle could be measured" };
    } else if (Math.abs(deg) < MIN_DESKEW_DEG) {
      report.deskew = { applied: false, degrees: deg, reason: "already straight" };
    } else if (Math.abs(deg) >= MAX_SKEW_DEG) {
      /*
       * ⚠⚠⚠ SATURATED. §H4a's search is bounded to ±15°, so a reading AT the
       * limit means "at least 15°, and possibly far more" — it is the range's
       * edge, not a measurement. Rotating by 15° a page that is really tilted 17
       * leaves it crooked and reports success.
       *
       * ⚠⚠ **A `> MAX_SKEW_DEG` TEST STOOD HERE AND WAS DEAD CODE.** A bounded
       * search cannot return more than its own bound, so the branch was
       * unreachable — the same category as `perspective.ts`'s winding reversal,
       * found the same way, on the same day. `>=` is the reachable form, and a
       * true 16° is what reaches it.
       */
      report.deskew = {
        applied: false,
        degrees: deg,
        reason: `measured at the ±${MAX_SKEW_DEG}° limit of what this can see — the real angle may be larger`,
      };
    } else {
      image = rotateBilinear(image, deg);
      report.deskew = { applied: true, degrees: deg };
    }
  }

  if (opts.despeckle) {
    const r = removeSpeckles(image);
    image = r.image;
    report.despeckle = { applied: true, removed: r.removed };
  }

  return { image, report };
}

/**
 * The chain, in words, for the dialog's summary line.
 *
 * ⚠⚠ **A step that was SKIPPED says so and says why.** A summary listing only
 * what happened makes a refused perspective correction and an unrequested one
 * look the same, and the first is something the user needs to fix by moving a
 * handle.
 */
export function describeScan(report: ScanReport): string {
  const parts: string[] = [];
  if (report.perspective) {
    parts.push(
      report.perspective.applied
        ? `Rectified to ${report.perspective.width}×${report.perspective.height}.`
        : `Not rectified — ${report.perspective.reason}.`,
    );
  }
  if (report.deskew) {
    parts.push(
      report.deskew.applied
        ? `Straightened by ${report.deskew.degrees.toFixed(1)}°.`
        : `Not straightened — ${report.deskew.reason}.`,
    );
  }
  if (report.despeckle) parts.push(`Removed ${report.despeckle.removed} speck(s).`);
  return parts.length === 0 ? "Captured as photographed." : parts.join(" ");
}
