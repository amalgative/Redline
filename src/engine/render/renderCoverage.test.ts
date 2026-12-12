import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderMarkup } from "../testing/canvasHarness.ts";
import { SHAPES, SHAPE_BASE } from "../testing/shapes.ts";
import { flagLabelInside, flagLabelSize, markupBounds, type Markup } from "../scene/markup.ts";
import { padFor } from "../export/pdfAnnots.ts";
import { StandardFontEmbedder, StandardFonts } from "pdf-lib";

/**
 * **Every markup type, drawn — and does its ink stay inside the box the SAVED
 * FILE will clip it to?**
 *
 * ## The gap this closes
 *
 * Before `testing/canvasHarness.ts` existed, **20 of the 21 types `drawMarkup`
 * can draw had never had a single pixel rendered in a test.** The only way to
 * see this renderer was a 25-30 minute probe suite behind a licence gate, so
 * render changes shipped on typechecks. That is rule 22's shape — *"28 of 34
 * live tools had never been armed by any probe"* — and this repo's render bugs
 * hide there: a highlight covering the text it marked shipped with 2,880 tests
 * green, and a filled polygon saved as a bare outline.
 *
 * ## The invariant, and why it is worth more than "something was drawn"
 *
 * An annotation's appearance is a Form XObject whose `/BBox` is `markupBounds`
 * inflated by `padFor`, **and a viewer CLIPS the appearance to it**. So ink the
 * canvas draws outside that box is simply GONE from the saved file — silently,
 * with the markup still present and still looking right on screen.
 *
 * That is not hypothetical. `decorationReach`'s own docstring records the
 * measurement: rasterising `BB_test.pdf`'s 72 markups as annotations and again
 * baked into content, **34 of 72 differed** — an arrow lost its head entirely,
 * a length lost both end ticks, a count came out a small square (the middle
 * 10 pt of an 18 pt disc). `markupOutput: "annotations"` is the DEFAULT, so
 * that is what a saved file normally contains.
 *
 * ⚠⚠ **RULE 57 IS THE TRAP HERE, and it is why the canvas is oversized.** The
 * natural check — *"is the ink inside the box?"* — is **vacuous if the canvas
 * is the box**: ink drawn past a canvas edge is never rasterized, so the
 * measured extent can never exceed the boundary and a clipped shape reports an
 * edge flush against it. Every markup is therefore drawn with a wide margin of
 * canvas around its own bounds, so out-of-bounds ink is genuinely visible and
 * the assertion can fail. The margin is asserted, not assumed.
 */

const MARGIN = 80;

/**
 * ⚠⚠ Each markup is FRAMED to its own clip box rather than everything sharing
 * one viewport — the first version used a fixed offset and page height, and
 * `pdfToScreen` flips Y about `pageHeight`, so every shape landed off the
 * bottom of the canvas and **19 of 22 types reported "drew NOTHING"**. That
 * reads exactly like nineteen broken renderers. Rule 13: an instrument can
 * manufacture the number that blocks a decision.
 */
const PAGE_H = 1000;

function frame(m: Markup) {
  const c = clipRect(m);
  return {
    width: Math.ceil(c.maxX - c.minX) + 2 * MARGIN,
    height: Math.ceil(c.maxY - c.minY) + 2 * MARGIN,
    pageHeight: PAGE_H,
    // Put the box's top-left at (MARGIN, MARGIN), leaving MARGIN of bare canvas
    // on every side so ink drawn outside the box is genuinely visible.
    vp: { offsetX: MARGIN - c.minX, offsetY: MARGIN - PAGE_H + c.maxY, scale: 1 },
  };
}

function markupOf(type: string): Markup {
  return { ...SHAPE_BASE, ...SHAPES[type], id: `m-${type}`, type } as unknown as Markup;
}

/** Screen-space rect of the appearance BBox: bounds inflated by the pad. */
function clipRect(m: Markup) {
  const b = markupBounds(m);
  const p = padFor(m);
  return { minX: b.minX - p, minY: b.minY - p, maxX: b.maxX + p, maxY: b.maxY + p };
}

/**
 * ⚠ Types that cannot render in this harness, each with a REASON — never a
 * silent skip. A list of exemptions is a set of claims (rule 16), so each one
 * says what would have to change for it to come back.
 */
const CANNOT_RENDER: Record<string, string> = {
  image: "needs a decoded bitmap in `imageStore`; the src here is a 4-byte stub and `imageFor` returns nothing to draw",
  symbol: "needs a registered symbol in `symbols.ts`; `getSymbol('s')` finds none, so the type draws its fallback only",
};

test("⚠⚠ the registry covers EVERY type drawMarkup can draw", () => {
  // Without this, a new markup type is added, nothing renders it, and this
  // whole file goes on passing while covering one fewer case than it claims.
  const src = readFileSync(
    fileURLToPath(new URL("./MarkupRenderer.ts", import.meta.url)),
    "utf8",
  );
  const drawn = [...src.matchAll(/^\s*case "([a-z]+)":/gm)].map((x) => x[1]);
  const uniq = [...new Set(drawn)].sort();
  assert.ok(uniq.length >= 20, `parsed only ${uniq.length} draw cases — the regex missed the switch`);
  const missing = uniq.filter((t) => !(t in SHAPES));
  assert.deepEqual(missing, [], "these types are drawn but have no fixture in testing/shapes.ts");
});

for (const type of Object.keys(SHAPES)) {
  test(`⚠ ${type}: draws ink, and it stays inside the box the saved file clips to`, () => {
    // ⚠ Checked BEFORE rendering: `image` does not merely draw nothing, it
    // THROWS (`Image is not defined` — the global does not exist off-browser),
    // so a skip placed after the render never runs.
    const why = CANNOT_RENDER[type];
    if (why) {
      // ⚠ Stated, not skipped silently: a run that checked nothing must not
      // read like a run that checked everything (rule 70).
      console.log(`      ↳ ${type}: not rendered — ${why}`);
      return;
    }

    const m = markupOf(type);
    const f = frame(m);
    const r = renderMarkup(m, f);

    assert.ok(r.inkCount() > 0, `${type} drew NOTHING — 0 inked pixels`);

    const c = clipRect(m);
    // The margin has to be REAL, or the containment check below cannot fail —
    // ink past a canvas edge is never rasterized (rule 57).
    const tl = r.at(c.minX, c.maxY);
    const br = r.at(c.maxX, c.minY);
    assert.ok(
      tl.x >= MARGIN - 1 && tl.y >= MARGIN - 1 &&
      br.x <= f.width - MARGIN + 1 && br.y <= f.height - MARGIN + 1,
      `${type}: the clip box is not surrounded by canvas (${JSON.stringify({ tl, br, f: [f.width, f.height] })}) — ` +
        "out-of-bounds ink would fall off the canvas and this check would be vacuous",
    );

    // Anything inked outside the box is ink the saved annotation loses.
    const outside = inkOutside(r, tl, br, f.width, f.height);
    assert.equal(
      outside.count, 0,
      `${type}: ${outside.count} px drawn OUTSIDE the appearance BBox, furthest ` +
        `${outside.worst}px past it at ${JSON.stringify(outside.at)} — a viewer clips the ` +
        "appearance to that box, so this ink is absent from the saved file",
    );
  });
}

/** Inked pixels beyond the clip rect, with the worst offender for the message. */
function inkOutside(
  r: ReturnType<typeof renderMarkup>,
  tl: { x: number; y: number },
  br: { x: number; y: number },
  w: number,
  h: number,
) {
  let count = 0;
  let worst = 0;
  let at = { x: 0, y: 0 };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const inBox = x >= tl.x - 1 && x <= br.x + 1 && y >= tl.y - 1 && y <= br.y + 1;
      if (inBox || !r.inkAtPixel(x, y)) continue;
      count++;
      const d = Math.max(tl.x - x, x - br.x, tl.y - y, y - br.y);
      if (d > worst) { worst = d; at = { x, y }; }
    }
  }
  return { count, worst, at };
}

/**
 * ⚠⚠ **The defect this sweep found, pinned by name so it is not guarded only
 * by a loop.**
 *
 * A flag's caption goes INSIDE the tab when it fits and BESIDE it when it does
 * not (`flagLabelInside`, shared by the canvas and the bake so the two
 * placements cannot disagree). Nothing made room for the outside case: the
 * appearance `/BBox` is `markupBounds` inflated by `padFor`, `decorationReach`
 * had no `flag` branch, and the caption was therefore **clipped out of every
 * saved file** — on screen and in a flatten, absent from the default
 * `markupOutput: "annotations"` save.
 *
 * ⚠ Both directions are asserted. A fix that simply padded every flag would
 * also pass "the caption survives", while inflating the `/Rect` of every tab
 * whose caption was never in danger — and an over-large `/Rect` is its own
 * defect (`padFor`'s note: the sticky note that grew 18×20 → 22×24 over five
 * saves because each generation re-read its own pad).
 */
test("⚠⚠ a flag caption drawn BESIDE the tab is inside the box the file keeps", () => {
  const narrow = { ...SHAPE_BASE, id: "f1", type: "flag", x: 40, y: 40, width: 20, height: 20, label: "RFI-12" } as unknown as Markup;
  assert.equal(flagLabelInside(narrow as never), false, "fixture: this caption must NOT fit inside");
  assert.ok(padFor(narrow) > 4, `the pad makes no room for the caption (${padFor(narrow)})`);
});

/**
 * ⚠⚠⚠ **Measured in the FILE's font, not the host's — and that is the fix.**
 *
 * This used to be asserted with canvas ink from `renderMarkup`, which draws the
 * caption in whatever `600 sans-serif` the HOST has. The file draws it in
 * Helvetica-Bold (`drawMarkup`). On this Mac the host font is NARROWER — "RFI-12"
 * 37.7 px against Helvetica-Bold's 44.0 — so the check passed with slack the file
 * did not have; on CI's Linux it is WIDER, and the check failed 13 px outside on
 * a file that was fine. Neither answer was about the file.
 * ▶ Measured in the file's font, it found what both missed: all-capital captions
 * were CLIPPED out of saved files — "HOLD" by 8.1 pt (2026-09-14).
 * ⚠ The draw position (`x + width + 3`) is `exportPdf.ts`'s, restated here.
 */
test("⚠⚠⚠ wide CAPITAL captions fit the saved box too — measured in Helvetica-Bold, the font the file draws", () => {
  const bold = StandardFontEmbedder.for(StandardFonts.HelveticaBold as unknown as Parameters<typeof StandardFontEmbedder.for>[0]);
  const labels = ["RFI-12", "HOLD", "MW-01", "VOID", "WWWW", "ASI 004", "1", "rev a"];
  let widest = 0;
  for (const label of labels) {
    const m = { ...SHAPE_BASE, id: `cap-${label}`, type: "flag", x: 40, y: 40, width: 20, height: 20, label } as unknown as Markup;
    assert.equal(flagLabelInside(m as never), false, `fixture: "${label}" must sit BESIDE the tab`);
    const inkRight = 40 + 20 + 3 + bold.widthOfTextAtSize(label, flagLabelSize(20));
    const boxRight = markupBounds(m).maxX + padFor(m);
    widest = Math.max(widest, inkRight - 60);
    assert.ok(inkRight <= boxRight, `"${label}" inks to x=${inkRight.toFixed(1)} but the saved box ends at ${boxRight.toFixed(1)} — ${(inkRight - boxRight).toFixed(1)} pt CLIPPED`);
  }
  /* SIZE FIRST, after the fact: the set must include a caption the 0.55 estimate under-reaches. */
  assert.ok(widest > 50, `no caption in the set is wide enough to test the estimate (${widest.toFixed(1)})`);
});

test("⚠ …and a tab whose caption FITS gets no extra pad — the fix is not a blanket", () => {
  const wide = { ...SHAPE_BASE, id: "f2", type: "flag", x: 40, y: 40, width: 200, height: 20, label: "OK" } as unknown as Markup;
  assert.equal(flagLabelInside(wide as never), true, "fixture: this caption must fit inside");
  // Half the stroke, which is what every undecorated markup gets.
  assert.equal(padFor(wide), 1, `a flag needing no room was padded anyway (${padFor(wide)})`);
});

/**
 * ⚠⚠ **This test exists because a mutation changed NOTHING.**
 *
 * Deleting the vertical term from `flagLabelOutsideReach` left all 24 checks
 * green — rule 12: either the term is dead, or no fixture reaches it, and those
 * need different answers. It is not dead. `flagLabelSize` has a **floor of 9**,
 * so a tab shorter than 9 pt gets a caption TALLER THAN ITSELF, and half a line
 * escapes above and below the tab's own bounds. Every other fixture here is 20
 * pt tall, where the floor never binds and the horizontal run dominates.
 *
 * ⚠ A short tab is not a contrived shape — it is what a dense sheet of
 * signature tabs looks like.
 */
test("⚠⚠ a tab SHORTER than its caption's 9pt floor makes room above and below", () => {
  const short = { ...SHAPE_BASE, id: "f3", type: "flag", x: 40, y: 40, width: 12, height: 6, label: "A" } as unknown as Markup;
  assert.equal(flagLabelInside(short as never), false, "fixture: the caption must sit outside");
  assert.ok(flagLabelSize(6) > 6, "fixture: the caption must be taller than the tab, or this proves nothing");

  const f = frame(short);
  const r = renderMarkup(short, f);
  const c = clipRect(short);
  const tl = r.at(c.minX, c.maxY);
  const br = r.at(c.maxX, c.minY);
  assert.equal(inkOutside(r, tl, br, f.width, f.height).count, 0, "caption ink escapes above or below the BBox");
});
