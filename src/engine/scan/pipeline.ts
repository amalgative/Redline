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

export type ScanFilter = "original" | "enhance" | "grayscale" | "bw";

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
  /** Color / contrast treatment. Defaults to `"original"` to preserve colored redlines. */
  filter?: ScanFilter;
  /** Brightness offset (-100 .. +100). */
  brightness?: number;
  /** Contrast offset (-100 .. +100). */
  contrast?: number;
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
  filter?: { mode: ScanFilter; applied: boolean } | null;
}

function clampByte(v: number): number {
  return v <= 0 ? 0 : v >= 255 ? 255 : Math.round(v);
}

function otsuThreshold(hist: Uint32Array, total: number): number {
  if (total <= 0) return 128;
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i]!;
  let sumB = 0;
  let wB = 0;
  let maxVar = -1;
  let best = 128;
  for (let t = 0; t < 256; t++) {
    wB += hist[t]!;
    if (wB === 0) continue;
    const wF = total - wB;
    if (wF === 0) break;
    sumB += t * hist[t]!;
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > maxVar) {
      maxVar = between;
      best = t;
    }
  }
  return best;
}

/**
 * Apply scan tone/color filter and optional brightness/contrast adjustments (-100..100).
 * `"original"` with zero adjustments returns `frame` unchanged.
 */
export function applyScanFilter(
  frame: Bitmap,
  filter: ScanFilter = "original",
  brightness = 0,
  contrast = 0,
): Bitmap {
  const bOff = Math.max(-100, Math.min(100, brightness)) * 1.28;
  const cFactor = Math.pow(2, Math.max(-100, Math.min(100, contrast)) / 50);
  if (filter === "original" && bOff === 0 && cFactor === 1) return frame;

  const { width, height, data } = frame;
  const pxCount = width * height;
  const out = new Uint8ClampedArray(data.length);

  // Sample luminance histogram for enhance / bw auto-levels
  const hist = new Uint32Array(256);
  const step = Math.max(1, Math.floor(pxCount / 16384));
  let sampled = 0;
  for (let i = 0; i < pxCount; i += step) {
    const o = i * 4;
    const l = clampByte(0.2126 * data[o]! + 0.7152 * data[o + 1]! + 0.0722 * data[o + 2]!);
    hist[l]! += 1;
    sampled += 1;
  }

  let lo = 0;
  let hi = 255;
  if (filter === "enhance" && sampled > 0) {
    let acc = 0;
    for (let v = 0; v < 256; v++) {
      acc += hist[v]!;
      if (acc / sampled <= 0.04) lo = v;
      if (acc / sampled >= 0.88) {
        hi = v;
        break;
      }
    }
    if (hi - lo < 24) {
      lo = 0;
      hi = 255;
    }
  }
  const blackFloor = lo * 0.4;
  const enhanceSpan = Math.max(24, hi - blackFloor);
  const threshold = filter === "bw" ? clampByte((otsuThreshold(hist, sampled) - 128) / cFactor + 128 - bOff / cFactor) : 128;

  for (let i = 0; i < pxCount; i++) {
    const o = i * 4;
    let r = data[o]!;
    let g = data[o + 1]!;
    let b = data[o + 2]!;
    const a = data[o + 3]!;

    if (filter === "enhance") {
      // Lift paper to white while preserving RGB chroma differences on colored redlines
      const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const targetLuma = clampByte(((luma - blackFloor) / enhanceSpan) * 255);
      const delta = targetLuma - luma;
      r += delta;
      g += delta;
      b += delta;
    }

    r = (r - 128) * cFactor + 128 + bOff;
    g = (g - 128) * cFactor + 128 + bOff;
    b = (b - 128) * cFactor + 128 + bOff;

    if (filter === "grayscale") {
      const y = clampByte(0.2126 * r + 0.7152 * g + 0.0722 * b);
      out[o] = y;
      out[o + 1] = y;
      out[o + 2] = y;
    } else if (filter === "bw") {
      const lumaRaw = 0.2126 * data[o]! + 0.7152 * data[o + 1]! + 0.0722 * data[o + 2]!;
      const bw = lumaRaw <= threshold ? 0 : 255;
      out[o] = bw;
      out[o + 1] = bw;
      out[o + 2] = bw;
    } else {
      out[o] = clampByte(r);
      out[o + 1] = clampByte(g);
      out[o + 2] = clampByte(b);
    }
    out[o + 3] = a;
  }

  return { width, height, data: out };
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

  const filterMode: ScanFilter = opts.filter ?? "original";
  const bAdj = opts.brightness ?? 0;
  const cAdj = opts.contrast ?? 0;
  if (filterMode !== "original" || bAdj !== 0 || cAdj !== 0) {
    image = applyScanFilter(image, filterMode, bAdj, cAdj);
    report.filter = { mode: filterMode, applied: true };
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
  if (report.filter?.applied) parts.push(`Filter: ${report.filter.mode}.`);
  return parts.length === 0 ? "Captured as photographed." : parts.join(" ");
}
