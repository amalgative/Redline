/**
 * PROBE — per-run typography actually REACHES THE CANVAS.
 *
 * `engine/scene/textSpan.ts` (2026-09-19) gave `TextMarkup` and `CalloutMarkup`
 * a `spans` overlay: runs of characters inside one box, each able to override
 * the box's family, size, colour, bold, italic, underline and strikethrough.
 * `spec.md` §"text engine" and §24.0 were both blocked on it; `spec_interop.md`
 * §5.2 asserted it existed when it did not.
 *
 * ## ⚠⚠ WHAT `npm test` CANNOT SEE HERE, AND WHY THIS EXISTS
 *
 * The unit tests measure the MODEL and the LAYOUT — `wrapSpans` matches the
 * wrapper it replaced, a line's runs add up to the line, a 24 pt run widens what
 * it should. Not one of them renders. `MarkupRenderer.drawTextGlyphs` is the
 * only place that turns a run into `ctx.fillText`, it is in `src/ui`'s blind
 * spot for `tsc -p tsconfig.test.json`, and a version of it that read
 * `m.textColor` instead of `run.style.textColor` would pass the entire suite and
 * draw every text box in one colour. **That is the failure this probe is aimed
 * at**, and it is the same shape as the eight invented class names Rule 81 was
 * written after.
 *
 * ## The oracle: TWO COLOURS ON ONE TEXT BOX, against a ONE-COLOUR control
 *
 * ⚠⚠ **"Some ink appeared" proves nothing — the box always drew ink.** The
 * property is that the two halves of ONE box are drawn DIFFERENTLY, so the
 * measurement is a count of distinctly-coloured pixels on the markup layer:
 *
 *   - a box with `spans` of `#ff0000` then `#0000ff` → BOTH reds and blues
 *   - the SAME box with `spans` removed → reds only, blues zero
 *
 * ⚠ The control is not optional and must run FIRST. A markup layer that already
 * carried blue from something else would make the spanned reading meaningless,
 * and a probe that only ever draws the spanned case cannot tell the difference
 * between "runs are honoured" and "the box was blue all along".
 *
 * ⚠ Colour rather than glyph shape: the markup layer is transparent except where
 * a markup drew, so an exact RGB match needs no threshold and no font metrics —
 * `fillStyle` is set per run and lands on the pixels unmodified at
 * `globalAlpha = 1`, which `drawTextGlyphs` sets.
 *
 * ⚠ The third check is SIZE, because colour alone would survive a renderer that
 * honoured `textColor` per run and nothing else: a run at 3× the box size must
 * make the drawn block measurably taller than the same characters at 1×.
 *
 *   node tools/canvas-drive/probe-textspans.mjs      (see README.md for setup)
 */
import { open } from "./drive.mjs";

const d = await open();
const { page } = d;

/**
 * Put one text markup on the sheet, through the DEV store bridge.
 *
 * ⚠ `window.__amed.scene`, not a dynamic `import()` of the store module — that
 * yields a DIFFERENT instance with empty state, so the seed appears to work and
 * nothing renders. (`probe-controlpoint.mjs` pays for this note.)
 *
 * ⚠ `setMarkups` rather than `addMarkup`: every case below must start from an
 * empty layer, or the previous case's ink is counted as this one's.
 */
async function seed(spans) {
  return await page.evaluate((runs) => {
    const st = window.__amed?.scene?.getState();
    const id = window.__amed?.documents?.getState()?.activeDocId;
    if (!st || !id) return false;
    st.setMarkups(id, [
      {
        id: "probe-spans",
        type: "text",
        page: 0,
        layerId: null,
        x: 80,
        y: 560,
        width: 420,
        height: 90,
        // ⚠ The CHARACTERS live here and only here — `spans` is a style overlay
        // over this string (`engine/scene/textSpan.ts`). Seeding a markup whose
        // spans disagreed with it would be testing the repair path, not the
        // renderer.
        content: "AAAAAA BBBBBB",
        fontFamily: "Helvetica",
        fontSize: 20,
        // ⚠ The BOX colour is red, so the control below is red-only and the
        // blue is unambiguously a run's doing rather than a default.
        textColor: "#ff0000",
        bold: false,
        italic: false,
        underline: false,
        align: "left",
        lineHeight: 1.15,
        autoSize: false,
        strokeColor: "#ff0000",
        strokeWidth: 1,
        strokeOpacity: 1,
        fillColor: null,
        fillOpacity: 0,
        lineStyle: "solid",
        author: "probe",
        createdAt: 0,
        subject: "Text Box",
        ...(runs ? { spans: runs } : {}),
      },
    ]);
    return true;
  }, spans);
}

/**
 * Count exactly-coloured pixels on the MARKUP layer, and the vertical extent of
 * everything drawn on it.
 *
 * ⚠ The markup layer, not the composite — `CanvasStack` puts the raster
 * underneath and a probe reading `querySelector("canvas")` sees no markup at
 * all. `d.onLayers` splits them by role.
 *
 * ⚠ `a > 200` rather than `a > 0`: anti-aliased glyph edges are the same hue at
 * a fraction of the alpha, and counting them would let a single red run's
 * fringes read as a second colour under a loose RGB match.
 */
async function ink() {
  return await d.onLayers(
    new Function(
      "L",
      `const {w,h,markup}=L;
       let red=0, blue=0, top=-1, bottom=-1;
       for (let y=0; y<h; y++) for (let x=0; x<w; x++) {
         const i=(y*w+x)*4;
         const a=markup[i+3];
         if (a<=200) continue;
         if (top<0) top=y;
         bottom=y;
         const r=markup[i], g=markup[i+1], b=markup[i+2];
         if (r>200 && g<60 && b<60) red++;
         else if (b>200 && r<60 && g<60) blue++;
       }
       return { red, blue, top, bottom, height: bottom<0 ? 0 : bottom-top+1 };`,
    ).toString(),
  );
}

/* ── THE CONTROL, first: no spans, so the box draws in ONE colour ─────────── */

d.check(await seed(null), "the dev store bridge is reachable and the markup was seeded");
await page.waitForTimeout(900);
const plain = await ink();

d.check(!!plain, "the markup layer was found (CanvasStack's middle canvas)");
d.check(
  plain?.red > 200,
  `⚠ CONTROL — an UNSPANNED box draws its text in the box colour (${plain?.red} red px). ` +
    "If this is 0 nothing rendered and every reading below is vacuous.",
);
d.check(
  plain?.blue === 0,
  `⚠⚠ CONTROL — and NO blue anywhere on the layer (${plain?.blue} px). ` +
    "If blue is already present the spanned reading below measures nothing.",
);

/* ── the same box, with two runs ──────────────────────────────────────────── */

await seed([
  { text: "AAAAAA " },
  { text: "BBBBBB", textColor: "#0000ff" },
]);
await page.waitForTimeout(900);
const spanned = await ink();

d.check(
  spanned?.red > 100,
  `the first run kept the BOX colour — ${spanned?.red} red px (a run that names no colour inherits)`,
);
d.check(
  spanned?.blue > 100,
  `⚠⚠⚠ THE SECOND RUN IS DRAWN IN ITS OWN COLOUR — ${spanned?.blue} blue px, against ` +
    `${plain?.blue} on the identical box with no spans. A renderer reading \`m.textColor\` ` +
    "once per box scores 0 here and passes every unit test in the suite.",
);

/* ── size, which colour alone cannot prove ────────────────────────────────── */

await seed([
  { text: "AAAAAA " },
  { text: "BBBBBB", fontSize: 60 },
]);
await page.waitForTimeout(900);
const big = await ink();

d.check(
  big?.height > (plain?.height ?? 0) * 1.5,
  `⚠⚠ a 60 pt RUN inside a 20 pt box is drawn BIGGER — block height ${big?.height}px ` +
    `vs ${plain?.height}px unspanned. Per-run SIZE reaches the canvas, not just per-run colour.`,
);
d.check(
  big?.red > 100,
  `…and the 20 pt run beside it still drew — ${big?.red} red px (a line is not laid out at its tallest run's size throughout)`,
);

process.exit(await d.report("per-run typography reaches the canvas (engine/scene/textSpan.ts)"));
