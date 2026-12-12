import { test } from "node:test";
import assert from "node:assert/strict";
import { LETTER, MEDIA } from "./job.ts";
import { TILE_MARGIN_PT, cutMarks, tileLabel, tilePage } from "./tile.ts";

/**
 * Tiling — `spec_hard.md` §H3.3's gate: *"A 36×24 sheet tiles to 6 letter pages
 * that reassemble with no gap at the seams."*
 *
 * ⚠⚠ **"No gap at the seams" is the whole test, and it is the one a plausible
 * implementation fails.** Tiles step by `cell − overlap`, not by `cell`, because
 * each tile repeats a strip of its neighbour. Step by the full cell and every
 * seam loses a stripe exactly `overlapPt` wide: each individual tile still looks
 * correct, the tile COUNT is still plausible, and the drawing is missing a band
 * wherever two sheets meet. Nothing about one tile reveals it — only the
 * relationship between adjacent tiles does, which is what these assertions check.
 */

/** ARCH D landscape: 36" × 24" at 72 pt/inch. */
const ARCH_D_LANDSCAPE = { widthPt: 36 * 72, heightPt: 24 * 72 };

test("⚠⚠ THE GATE — a 36×24 sheet tiles onto letter, and the tiles OVERLAP", () => {
  const layout = tilePage(ARCH_D_LANDSCAPE, LETTER, 18);
  // Adjacent tiles must share a strip, not merely touch. Touching is the
  // failure mode: it means the step used the full cell.
  const t0 = layout.tiles.find((t) => t.col === 0 && t.row === 0)!;
  const t1 = layout.tiles.find((t) => t.col === 1 && t.row === 0)!;
  assert.ok(t1.x < t0.x + t0.width, `column seam has a GAP: tile 1 starts at ${t1.x}, tile 0 ends at ${t0.x + t0.width}`);
  assert.ok(Math.abs((t0.x + t0.width) - t1.x - 18) < 1e-6, "the shared strip should be exactly the overlap");
});

test("⚠⚠ §H3.3's gate says SIX letter pages, and six is arithmetically impossible", () => {
  /**
   * ⚠⚠ **The spec's number is wrong, and this test records the measurement
   * rather than contorting the implementation to reach it.** `spec_hard.md`
   * §H3.3 reads *"A 36×24 sheet tiles to 6 letter pages"*. A 36×24 sheet is
   * 864 in²; a letter sheet is 93.5 in². The ratio is **9.24**, so at 1:1 the
   * drawing cannot fit on fewer than **ten** sheets however they are packed —
   * before any margin or overlap is spent. Measured with margins and an 18 pt
   * overlap it is 5 × 3 = **15**, and with zero margin and zero overlap still
   * 15.
   *
   * ⚠ Tiling is fixed at 1:1 by §H3.2 itself (*"keeping the scale is the reason
   * to tile"*), so there is no reading of the spec on which 6 is reachable —
   * it is not a margin or overlap disagreement.
   *
   * What the gate was reaching for — that the sheets **reassemble with no gap**
   * — is the real claim and is tested above and below. The count is a detail the
   * prose got wrong. `spec_hard.md` is the owner's WIP and is not edited here.
   */
  const areaRatio = (36 * 24) / (8.5 * 11);
  assert.ok(areaRatio > 9, `the premise moved: ratio is now ${areaRatio}`);
  const { tiles, cols, rows } = tilePage(ARCH_D_LANDSCAPE, LETTER, 18);
  assert.equal(cols, 5);
  assert.equal(rows, 3);
  assert.equal(tiles.length, 15);
  assert.ok(tiles.length >= Math.ceil(areaRatio), "no packing can beat the area ratio");
});

test("⚠⚠ the tiles COVER the page — every point lands on at least one sheet", () => {
  /**
   * The direct statement of "no gap", checked over the whole page rather than
   * one seam: sample a lattice and assert each point is inside some tile. This
   * is what catches a step that is too large anywhere, including at the ragged
   * last row and column.
   */
  for (const media of [LETTER, MEDIA.find((m) => m.name === "A4")!]) {
    for (const overlap of [0, 18, 36]) {
      const { tiles } = tilePage(ARCH_D_LANDSCAPE, media, overlap);
      for (let x = 0; x <= ARCH_D_LANDSCAPE.widthPt; x += 37) {
        for (let y = 0; y <= ARCH_D_LANDSCAPE.heightPt; y += 41) {
          const covered = tiles.some(
            (t) => x >= t.x - 1e-6 && x <= t.x + t.width + 1e-6 &&
                   y >= t.y - 1e-6 && y <= t.y + t.height + 1e-6,
          );
          assert.ok(covered, `${media.name} overlap ${overlap}: (${x}, ${y}) falls in no tile`);
        }
      }
    }
  }
});

test("⚠ no tile reads PAST the page — that would print blank paper as if it were drawing", () => {
  const { tiles } = tilePage(ARCH_D_LANDSCAPE, LETTER, 18);
  for (const t of tiles) {
    assert.ok(t.x >= -1e-6 && t.y >= -1e-6, `tile ${t.index} starts off-page at (${t.x}, ${t.y})`);
    assert.ok(t.x + t.width <= ARCH_D_LANDSCAPE.widthPt + 1e-6, `tile ${t.index} runs past the right edge`);
    assert.ok(t.y + t.height <= ARCH_D_LANDSCAPE.heightPt + 1e-6, `tile ${t.index} runs past the top`);
    assert.ok(t.width > 0 && t.height > 0, `tile ${t.index} is empty`);
  }
});

test("⚠ reading order is TOP-LEFT first, even though canonical Y grows UP", () => {
  // Someone laying sheets on a table works top-left to bottom-right. Row 0 is
  // therefore the HIGHEST y, which is the sign error worth pinning.
  const { tiles, cols } = tilePage(ARCH_D_LANDSCAPE, LETTER, 18);
  const first = tiles[0];
  assert.equal(first.index, 1);
  assert.equal(first.col, 0);
  assert.equal(first.row, 0);
  const below = tiles.find((t) => t.col === 0 && t.row === 1);
  if (below) assert.ok(below.y < first.y, "row 1 should sit BELOW row 0 on the page");
  // Indices run across each row before stepping down.
  assert.equal(tiles[1].index, 2);
  if (cols > 1) assert.equal(tiles[1].row, 0, "index 2 is still on the first row");
});

test("⚠ a page that already fits produces exactly ONE tile", () => {
  // The control. Without it a change that always tiled would pass everything
  // above, and printing a letter page would emit four sheets.
  const { tiles, cols, rows } = tilePage({ widthPt: 500, heightPt: 700 }, LETTER, 18);
  assert.equal(tiles.length, 1);
  assert.equal(cols, 1);
  assert.equal(rows, 1);
});

test("⚠ an absurd overlap is clamped rather than tiling forever", () => {
  // overlap >= cell makes the step zero or negative. A hang in a print dialog
  // is worse than a coarse layout, so it is clamped to leave real progress.
  const { tiles } = tilePage(ARCH_D_LANDSCAPE, LETTER, 100000);
  assert.ok(tiles.length > 0 && tiles.length < 500, `clamp failed: ${tiles.length} tiles`);
});

test("⚠ the tile index survives without a sheet name", () => {
  // Six unlabelled letter sheets off an ARCH D drawing are genuinely hard to
  // reassemble; the label costs nothing.
  const { tiles } = tilePage(ARCH_D_LANDSCAPE, LETTER, 18);
  assert.equal(tileLabel(tiles[1], tiles.length, "A-101"), `A-101 — tile 2/${tiles.length}`);
  assert.equal(tileLabel(tiles[1], tiles.length), `tile 2/${tiles.length}`);
});

test("⚠ cut marks sit on the printable CELL, not the sheet edge", () => {
  // Trimming to the sheet edge would cut off the overlap that makes the seam
  // work — the marks have to name what you actually trim to.
  const marks = cutMarks(LETTER);
  assert.equal(marks.length, 8, "an L at each of four corners");
  const xs = marks.map((m) => m.x1);
  const ys = marks.map((m) => m.y1);
  assert.ok(xs.includes(TILE_MARGIN_PT) && xs.includes(LETTER.widthPt - TILE_MARGIN_PT));
  assert.ok(ys.includes(TILE_MARGIN_PT) && ys.includes(LETTER.heightPt - TILE_MARGIN_PT));
  // Every arm points OFF the cell, into the margin, so it is trimmed away.
  for (const m of marks) {
    const outX = m.x2 < TILE_MARGIN_PT || m.x2 > LETTER.widthPt - TILE_MARGIN_PT;
    const outY = m.y2 < TILE_MARGIN_PT || m.y2 > LETTER.heightPt - TILE_MARGIN_PT;
    assert.ok(outX || outY, `a mark arm points into the drawing: ${JSON.stringify(m)}`);
  }
});
