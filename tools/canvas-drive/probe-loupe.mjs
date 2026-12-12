/**
 * PROBE — the LOUPE: a lens that follows the cursor and MAGNIFIES.
 *
 * ⚠⚠⚠ **THE ORACLE IS THE MAGNIFICATION RATIO, MEASURED IN PIXELS.** "The lens
 * appeared" is the dialog-closed check wearing a new hat: a loupe rendering at
 * 1× — a window showing the sheet at its own size — passes it completely. So
 * this measures the RENDERED THICKNESS of a known stroke in the main raster and
 * again inside the lens, and asserts the ratio is `LOUPE_FACTOR`.
 *
 * ⚠⚠ **Thickness, not width, and that is not a detail.** The first design
 * measured `RECT`'s WIDTH in both. It cannot work: the lens shows a small region
 * around the cursor, so the rectangle is CLIPPED inside it and you cannot
 * measure the width of a feature you can only see part of. A clipped shape still
 * has a full-thickness EDGE.
 *
 * ⚠⚠ **And the red-presence check IS the region anchor.** A lens over the wrong
 * part of the sheet shows blank paper — no red pixels at all — so it fails for
 * the right reason instead of passing on a correct ratio over the wrong content.
 * A naive ratio check alone cannot tell those apart.
 *
 * ⚠ Pixels are read with `getImageData` from the CANVASES. The loupe renders
 * THROUGH `renderPageRegion`, so asking the renderer what it drew would be one
 * instrument pointed at itself — a `renderScale` bug would satisfy both sides.
 *
 * ⚠ `LOUPE_FACTOR` is imported from the app rather than written as `4`: a probe
 * pinned to a literal has to be edited to make a product change pass, and an
 * oracle you edit to pass is not an oracle.
 *
 * ## ⚠⚠ WHAT THIS PROBE CANNOT SEE — measured, not guessed
 *
 * **It measures MAGNIFICATION, not RESOLUTION.** Dropping the factor from
 * `loupeRenderScale` — so the region is rendered at a quarter of the pixels and
 * stretched to fill the lens — **survives every check here** (3.95×, passes).
 * The lens would be visibly blurry and this probe would call it healthy. That
 * was PREDICTED before the run and confirmed: the bitmap is drawn stretched to
 * the lens, so on-screen magnification follows the region SPAN and is blind to
 * the render scale. A resolution oracle would need a sharpness measure, which
 * this is not.
 *
 * ## ⚠⚠⚠ AND THE RULE THAT CAME OUT OF BUILDING IT
 *
 * **When a mutation's blast radius contradicts your prediction, suspect the
 * INSTRUMENT before the code.** Predicting `LOUPE_FACTOR` 4→2 would take the
 * ratio to 2, and reading **10**, is what exposed that the oracle was measuring
 * "the longest red run on the row" — a thickness only while the longest run
 * happens to be the stroke under the cursor. Had the prediction matched, an
 * oracle that reports 10× as a pass would have shipped.
 * ▶ A prediction that comes TRUE confirms the mutation reached the path; a
 * prediction that comes FALSE is usually the instrument, not the code. Both
 * directions pay, and only one of them looks like good news at the time.
 *
 *   URL=http://localhost:1441/ node tools/canvas-drive/probe-loupe.mjs
 */
import { open, RECT } from "./drive.mjs";

const d = await open();
const page = d.page;

/**
 * The width of the red run that PASSES THROUGH a given point — a stroke's
 * rendered thickness where the row crosses it.
 *
 * ⚠⚠ **THIS WAS "THE LONGEST RED RUN ON THE ROW" AND THAT MEASURED THE WRONG
 * THING.** A row crossing a HORIZONTAL edge returns that edge's LENGTH, not its
 * thickness — so the number was a thickness only when the longest run on the row
 * happened to be the vertical stroke under the cursor. It was, at 4×; at 2× the
 * lens covers four times the area, the middle row met something longer, and the
 * probe reported a magnification of 10× on a lens that was working correctly.
 * ▶ Measuring the run **through a known x** is targeted: the cursor sits on the
 * rectangle's left edge, so the lens centre is on that stroke by construction.
 *
 * ⚠ Anti-aliasing softens both ends, so a run varies by about a pixel between
 * renders. The assertion uses a tolerance, stated where it is used.
 */
const RUN = `(img, y, x0) => {
  // Redness as a FRACTION per pixel, not a yes/no. An anti-aliased edge pixel is
  // partly red, and counting it as a whole one is what quantised the old
  // measurement into half-steps on a 2px denominator: a true 4x read 4.50 and a
  // true 3x would have read 3.50, inside the tolerance. Summing coverage gives a
  // sub-pixel thickness and takes the systematic bias out.
  const cov = (x) => {
    const i = (y * img.width + x) * 4;
    const a = img.data[i + 3] / 255;
    if (a <= 0.15) return 0;
    const r = img.data[i], g = img.data[i + 1], b = img.data[i + 2];
    // How far this pixel is from white, along the red axis: white -> 0, pure red -> 1.
    const f = (255 - Math.max(g, b)) / 255;
    return f > 0.15 && r > Math.max(g, b) ? f * a : 0;
  };
  let c = -1;
  for (let d = 0; d <= 8 && c < 0; d++) {
    if (x0 - d >= 0 && cov(x0 - d) > 0.5) c = x0 - d;
    else if (x0 + d < img.width && cov(x0 + d) > 0.5) c = x0 + d;
  }
  if (c < 0) return 0;
  let sum = cov(c);
  for (let x = c - 1; x >= 0 && cov(x) > 0.02; x--) sum += cov(x);
  for (let x = c + 1; x < img.width && cov(x) > 0.02; x++) sum += cov(x);
  return sum;
}`;

/**
 * The base raster canvas is the one CanvasStack gives zIndex 1.
 *
 * ⚠⚠ **IT AIMS AT A MEASURED VERTICAL STROKE, NOT AT "THE LEFTMOST RED PIXEL".**
 * The first version took the red bounding box and pointed at its left edge — but
 * that box spans EVERY red shape on the sheet, so its edge is whatever happens
 * to be furthest left, which on `sample.pdf` is not the rectangle and need not
 * be a vertical line at all. Pointing at it put the cursor on a curve, and the
 * horizontal run through the lens centre then measured nothing.
 * ▶ Finding the column with the longest UNBROKEN VERTICAL red run identifies a
 * vertical stroke by its shape rather than by its position, which is what the
 * thickness measurement needs and what makes the aim reproducible.
 */
const rasterMetrics = () =>
  page.evaluate(`(() => {
    const longestRun = ${RUN};
    const c = [...document.querySelectorAll("canvas")].find((e) => e.style.zIndex === "1");
    if (!c) return null;
    const img = c.getContext("2d").getImageData(0, 0, c.width, c.height);
    const isRed = (x, y) => {
      const i = (y * img.width + x) * 4;
      return img.data[i + 3] > 40 && img.data[i] > 120 && img.data[i + 1] < 110 && img.data[i + 2] < 110;
    };
    /**
     * The tallest continuous red column - a vertical stroke - searched only in
     * the MIDDLE HALF of the canvas.
     *
     * WARNING: away from the page edges, and that is not tidiness. loupeRegion
     * clamps near an edge by SHIFTING the region rather than shrinking it, so
     * the lens stops following the cursor there and its centre is no longer the
     * point under the pointer. The tallest stroke on sample.pdf sits at page
     * x~17pt, inside that clamp, and the probe read 0px at the lens centre
     * against a lens working exactly as designed: the app's cursor point
     * measured 17.61pt against a stroke at 16.99pt, dead on.
     * => The probe was defeated by the product's own correct edge behaviour.
     * A centre-sample assumption is only valid where the region is unclamped.
     * (No backticks in here: this block lives inside a template literal.)
     */
    let bestX = -1, bestLen = 0, bestTop = 0;
    for (let x = Math.floor(img.width * 0.25); x < Math.floor(img.width * 0.75); x++) {
      let run = 0;
      for (let y = 0; y < img.height; y++) {
        if (isRed(x, y)) {
          run++;
          if (run > bestLen) { bestLen = run; bestX = x; bestTop = y - run + 1; }
        } else run = 0;
      }
    }
    if (bestX < 0) return { found: false };
    const midY = bestTop + Math.floor(bestLen / 2);
    const rect = c.getBoundingClientRect();
    const sx = rect.width / c.width, sy = rect.height / c.height;
    // A point with NO red anywhere near it and on WHITE PAPER - the second
    // cursor position. Near-white is what keeps it on the sheet: everything
    // outside the page is the app's darker background, and a lens parked there
    // shows no ink for the wrong reason.
    const white = (x, y) => {
      const i = (y * img.width + x) * 4;
      return img.data[i] > 230 && img.data[i + 1] > 230 && img.data[i + 2] > 230;
    };
    let blank = null;
    for (let y = 80; y < img.height - 80 && !blank; y += 24) {
      for (let x = 80; x < img.width - 80; x += 24) {
        if (!white(x, y)) continue;
        let clean = true;
        for (let yy = y - 60; yy <= y + 60 && clean; yy += 6)
          for (let xx = x - 60; xx <= x + 60; xx += 6)
            if (isRed(xx, yy) || !white(xx, yy)) { clean = false; break; }
        if (clean) { blank = { x, y }; break; }
      }
    }
    return {
      found: true, strokeX: bestX, strokeLen: bestLen, midY,
      thickness: longestRun(img, midY, bestX),
      clientX: rect.left + (bestX + 0.5) * sx,
      clientY: rect.top + (midY + 0.5) * sy,
      blankClientX: blank ? rect.left + (blank.x + 0.5) * sx : null,
      blankClientY: blank ? rect.top + (blank.y + 0.5) * sy : null,
    };
  })()`);

/**
 * The lens: how much red it holds, and the THICKNESS of the most prominent
 * vertical stroke inside it - found by shape, wherever it happens to sit.
 *
 * WARNING: this deliberately does NOT sample the lens CENTRE. Three runs were
 * lost to that assumption. The centre is the point under the cursor only while
 * the region is unclamped; loupeRegion shifts rather than shrinks near a page
 * edge, so at the edge the centre is NOT the cursor and a centre sample reads 0
 * on a lens that is working. Measuring the tallest vertical red run makes the
 * oracle independent of WHERE in the lens the stroke lands, which is the part
 * the probe kept getting wrong while the product kept being right.
 */
const lensMetrics = () =>
  page.evaluate(`(() => {
    const longestRun = ${RUN};
    const c = document.querySelector("canvas[data-loupe]");
    if (!c) return null;
    const img = c.getContext("2d").getImageData(0, 0, c.width, c.height);
    const isRed = (x, y) => {
      const i = (y * img.width + x) * 4;
      return img.data[i + 3] > 40 && img.data[i] > 120 && img.data[i + 1] < 110 && img.data[i + 2] < 110;
    };
    let red = 0, bestX = -1, bestLen = 0, bestTop = 0;
    for (let x = 0; x < img.width; x++) {
      let run = 0;
      for (let y = 0; y < img.height; y++) {
        if (isRed(x, y)) {
          red++; run++;
          if (run > bestLen) { bestLen = run; bestX = x; bestTop = y - run + 1; }
        } else run = 0;
      }
    }
    if (bestX < 0) return { red, thickness: 0, w: c.width, h: c.height };
    const midY = bestTop + Math.floor(bestLen / 2);
    return { red, thickness: longestRun(img, midY, bestX), strokeLen: bestLen, w: c.width, h: c.height };
  })()`);

/* ══ the factor, from the app rather than from a literal ═══════════════════ */

const FACTOR = await page.evaluate(
  `import("/src/engine/render/loupe.ts").then((m) => m.LOUPE_FACTOR)`,
);

/** Zoom steps before the denominator is measured — see the note at the measurement. */
const ZOOM_STEPS = 2;
d.check(typeof FACTOR === "number" && FACTOR > 1, `LOUPE_FACTOR imported from the app (${FACTOR})`);

/* ══ arm the loupe FIRST — see the layout-shift note below ════════════════ */

/**
 * ⚠ The DISCRIMINATOR was decided before this ran: `[data-loupe]` exists only
 * while the loupe is the active tool, so its presence proves the arm. The
 * quick-properties label was rejected — an accessible name can carry a chevron
 * or a shortcut and read as "never built" when the feature is fine.
 */
const armed = await d.arm("Loupe", { group: /^Navigation/ });
d.check(armed, "Tools ▸ Navigation ▸ Loupe resolved and was clicked");
d.check(!(await lensMetrics()), "THE CONTROL — no lens on screen before the pointer moves");

/* ══ THE DENOMINATOR, OBSERVED — AND ONLY NOW ═════════════════════════════
 *
 * ⚠⚠ **MEASURED AFTER ARMING, AND THE ORDER IS THE WHOLE POINT.** Arming a tool
 * shows the quick-properties bar, which moves the viewport down and shrinks it:
 * measured **28,62 1544x692 before → 28,92 1544x662 after**. Measuring the sheet
 * first and pointing at it afterwards aims **30px off**, and the lens then shows
 * the right magnification of the wrong place.
 * ▶ That cost a defect report against the PRODUCT before it was traced here. The
 * loupe was never misaligned; the probe was measuring one layout and clicking in
 * another. *A screen coordinate is only valid for the layout it was taken in.*
 */

/* ══ ZOOM IN BEFORE MEASURING — AND NEVER LOWER THE FLOOR ═════════════════
 *
 * ⚠⚠ **The `>= 1.5` floor below is a GUARD, not a target.** A stroke thinner than
 * that is mostly antialiasing, and dividing the lens reading by it inflates the
 * apparent magnification — which is exactly how this probe failed on 2026-09-16:
 * `7.16px / 1.49px = 4.82×, want 4×`, with BOTH failures caused by the one
 * undersized denominator.
 *
 * ⛔ **The loupe was not broken and the floor was right.** `07e40369` and
 * `d86dd67e` (2026-09-14) made the quick-properties bar and the tab strip keep
 * their space, so the viewport is permanently ~28 px shorter and fit-to-height
 * renders the sheet smaller: the stroke measured **1.788 px** before and
 * **1.486 px** after — 616 px of stroke height became 588 px, and 616 − 588 = 28,
 * the strip's exact height.
 *
 * ▶ So the fix is to give the measurement a stroke it can actually measure, not
 * to move the bar it has to clear. **Anyone tempted to change `1.5` should read
 * this paragraph first**: a lower floor would make this probe green and destroy
 * the only thing that noticed a shell-layout change had moved every page
 * measurement in the suite.
 *
 * ⚠ Zoomed AFTER arming and BEFORE `rasterMetrics()`, because both matter: the
 * bar moves the viewport when a tool is armed (see the note above), and every
 * coordinate below is read from this measurement.
 */
for (let i = 0; i < ZOOM_STEPS; i++) {
  await page.keyboard.press(`${d.accel}+=`);
  await page.waitForTimeout(250);
}

const base = await rasterMetrics();
d.check(!!base && base.found, "the sheet's red line-work is on the raster canvas to measure against");
d.check(base.thickness >= 1.5, `THE DENOMINATOR — the stroke measures ${base.thickness.toFixed(2)}px of red coverage in the main canvas`);
/* ⚠ Fixture cross-check, not the measurement: `RECT` is 171.36pt wide with a
   2pt stroke, so a red bbox far narrower than it is tall would mean the scan
   found something else entirely. */
d.check(base.strokeLen > base.thickness * 8, `and it is a real vertical stroke, not a stray mark (${base.strokeLen}px tall, ${base.thickness}px thick; RECT is ${RECT.h}pt tall)`);

/* ══ point at the stroke ══════════════════════════════════════════════════ */

await page.mouse.move(base.clientX, base.clientY);
await page.waitForTimeout(1200);
/**
 * ⚠ A second move, DOWN THE SAME EDGE rather than across it. The lens must
 * TRACK, not just appear once — but the stroke is 2px on screen, so nudging
 * sideways by a pixel steps OFF it and the centre sample reads 0. Measured:
 * `+1` on x gave `0px / 2px = 0.00×` on a lens that was working.
 */
await page.mouse.move(base.clientX, base.clientY + 6);
await page.waitForTimeout(2500);

const lens = await lensMetrics();
d.check(!!lens, "the lens is on screen once the pointer is over the sheet");

/* ⚠⚠ THE REGION ANCHOR. Blank paper has no red at all, so this fails when the
   lens is over the wrong part of the sheet — which a ratio check cannot see. */
d.check(lens && lens.red > 0, `⚠⚠ THE REGION — the lens is over the line-work (${lens?.red ?? 0} red px)`);

/* ⚠⚠ THE ORACLE. */
const ratio = lens && base.thickness ? lens.thickness / base.thickness : 0;
/**
 * ⚠⚠ **THE TOLERANCE, MEASURED RATHER THAN CHOSEN.**
 *
 * A true 4x reads **4.13**, three consecutive runs, **zero variance** — headless
 * rendering here is deterministic, so the slack does not cover flake, it covers
 * one systematic bias: anti-aliasing on a ~1.8px denominator.
 *
 * ⚠ It was 0.75 against a binary pixel count that read **4.50** for a true 4x.
 * That band accepted a true 3x (which would read 3.50) — it discriminated
 * "magnified" from "not magnified", which is weaker than `ratio === FACTOR`
 * implies. Summing sub-pixel COVERAGE instead of counting whole red pixels cut
 * the bias from +0.50 to +0.13 and made the tighter band honest.
 *
 * ▶ 0.4 is ~3x the measured bias and under half the distance to the nearest
 * wrong answer: a 3x lens reads 3.13 (0.87 away) and a 5x lens reads 5.13
 * (1.13 away). Both are mutation-proved below the header's claim, not assumed.
 * ⚠ Do not tighten this until a run fails; it is sized to a measurement, and a
 * number tuned until it looks right is not a tolerance.
 */
d.check(
  Math.abs(ratio - FACTOR) <= 0.4,
  `⚠⚠ THE ORACLE — the lens MAGNIFIES by LOUPE_FACTOR (${(lens?.thickness ?? 0).toFixed(2)}px / ${base.thickness.toFixed(2)}px = ${ratio.toFixed(2)}×, want ${FACTOR}×)`,
);

/* ══ ⚠⚠ DOES IT ACTUALLY FOLLOW THE CURSOR? ═══════════════════════════════
 *
 * ⚠⚠ **ADDED BECAUSE A MUTATION SURVIVED.** Pinning the region to the page
 * ORIGIN — a lens that ignores the cursor completely — passed every check above,
 * including the one labelled THE REGION: there is red line-work near the origin
 * of `sample.pdf` too, so "the lens is over the line-work" was satisfied by the
 * WRONG region. *Red-presence at one position cannot distinguish a lens that
 * follows the cursor from one that does not,* and "follows the cursor" is the
 * whole of the ruling this feature implements.
 * ▶ Two positions can: over blank paper the lens must show NOTHING. A fixed
 * region keeps showing its ink and fails here.
 */
d.check(
  base.blankClientX !== null,
  `a blank patch of sheet was found to move to (${base.blankClientX === null ? "none" : "ok"})`,
);
if (base.blankClientX !== null) {
  await page.mouse.move(base.blankClientX, base.blankClientY);
  await page.waitForTimeout(2500);
  const overBlank = await lensMetrics();
  d.check(
    !!overBlank && overBlank.red === 0,
    `⚠⚠ THE LENS FOLLOWS THE CURSOR — over blank paper it shows no ink (${overBlank?.red ?? "no lens"} red px)`,
  );
}

/* ⚠ `report()` adds the page-error check itself — do not duplicate it here. */
process.exit(await d.report("the loupe magnifies the sheet under the cursor by LOUPE_FACTOR"));
