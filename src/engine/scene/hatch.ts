/**
 * Hatch / fill patterns — §"distinguishing takeoff regions by pattern, not only
 * colour", the register's own words for the row this closes.
 *
 * ## ⚠⚠⚠ ONE GEOMETRY, TWO RENDERERS
 *
 * Every pattern is defined **once**, as segments in a unit cell, and both the
 * canvas painter and the PDF tiling pattern are derived from that single table.
 *
 * ⚠⚠ The alternative — a canvas table and a PDF table that "match" — is the
 * defect family this repo keeps paying for: two instruments pointed the same
 * way, agreeing with each other and not with the truth. A drifted pair would
 * mean **the takeoff you exported is not the takeoff you approved on screen**,
 * and nothing would report it, because each renderer is self-consistent.
 *
 * ## ⚠⚠ WHY A FIXED SET, NOW THAT AN EDITOR EXISTS
 *
 * ▶ **REWRITTEN 2026-09-20.** Pattern *authoring* shipped in the **Palettes**
 * panel (`engine/palettes/hatchSets.ts`, with `.pat` import in `patFile.ts`), so
 * the sentence this paragraph carried — *"which is 🔴 and guarded by
 * `sourceHygiene.test.ts`'s probe for a pattern-editor symbol"* — became FALSE
 * while the closed list it justified stayed right. CLAUDE.md: *"a right value
 * with a false reason is worse than a wrong value, because nothing fails and the
 * next reader inherits it."*
 *
 * **The closed list is still correct, for a DIFFERENT reason.** These six are the
 * BUILT-IN names a markup may carry in `hatch`, and both renderers switch on them. A
 * CUSTOM pattern does not widen this union: since 2026-10-02 it rides beside it as
 * `customHatch`, a snapshot drawn by `palettes/hatchSets.ts`'s one walk — which is how
 * the three-way agreement the drift below broke was kept, rather than by adding names here.
 * ⚠ So: still no authoring surface HERE, and never widen `HatchId` without this module,
 * `render/MarkupRenderer.ts` and `export/exportPdf.ts` together.
 */

/** The patterns offered. ⚠ Adding one is a register change — see `HATCH_LABEL`. */
export type HatchId = "diagonal" | "backDiagonal" | "cross" | "horizontal" | "vertical" | "dots";

export const HATCH_IDS: readonly HatchId[] = [
  "diagonal",
  "backDiagonal",
  "cross",
  "horizontal",
  "vertical",
  "dots",
];

export const HATCH_LABEL: Record<HatchId, string> = {
  diagonal: "Diagonal",
  backDiagonal: "Reverse diagonal",
  cross: "Crosshatch",
  horizontal: "Horizontal",
  vertical: "Vertical",
  dots: "Dots",
};

/**
 * The markup types that carry a hatch — **the one list both renderers answer to.**
 *
 * ## ⚠⚠⚠ WHY THIS EXISTS: THE DRIFT HAPPENED IMMEDIATELY
 *
 * The export was wired for all three and the canvas for `rectangle` alone, so a
 * hatched ellipse or polygon **exported patterned and rendered solid**. Measured
 * 2026-09-04, in the same commit as this module — whose own header warns about
 * exactly that drift. *The warning was written first and did not prevent it.*
 *
 * ⚠⚠ Nothing caught it: `hatchBake.test.ts` only reads the PDF and
 * `probe-hatch` only drives a rectangle, so **each instrument was self-consistent
 * and neither could see the other's gap.** Both sides now iterate this list —
 * `render/hatchCanvas.test.ts` on the canvas and `export/hatchBake.test.ts`
 * through pdf.js — so a type added to one renderer and not the other FAILS.
 *
 * ✅ **`area` JOINED THE LIST 2026-09-04, and it is the shape the row exists
 * for.** It was absent because the export did not bake an area's fill — *"a
 * live view overlay… must not be 'fixed'"* — so hatch, which follows fill, had
 * nowhere to go. ▶ the owner reversed that: the fill bakes now, on the precedent of
 * the measured LABEL, which had already left the same category because a
 * flatten destroys the markup and the ink becomes the only record.
 */
export const HATCHABLE = ["rectangle", "ellipse", "polygon", "area"] as const;

/**
 * The cell edge in PDF points at scale 1.
 *
 * ⚠ Not a free parameter. `CanvasStack` records that a dense region cost
 * **4,000 hatch segments** — the cell has to be big enough that a large takeoff
 * does not emit thousands of tiles. With a tiling pattern the *viewer* repeats
 * the cell, so the file carries ONE copy whatever the area; this constant is
 * about visual density, not file size.
 */
export const HATCH_CELL = 8;

/**
 * Segments in a UNIT cell (0..1 on both axes), multiplied by the cell size at
 * draw time.
 *
 * ⚠⚠ **The diagonals run corner to corner and are drawn TWICE, offset by one
 * cell.** A single corner-to-corner line tiles with a visible break at every
 * cell join, because the stroke is clipped at the BBox edge rather than
 * continuing into the neighbour. The second segment fills that join.
 */
const GEOMETRY: Record<HatchId, { lines: readonly (readonly [number, number, number, number])[]; dots?: readonly (readonly [number, number])[] }> = {
  diagonal: {
    lines: [
      [0, 0, 1, 1],
      [-0.5, 0.5, 0.5, 1.5],
      [0.5, -0.5, 1.5, 0.5],
    ],
  },
  backDiagonal: {
    lines: [
      [0, 1, 1, 0],
      [-0.5, 0.5, 0.5, -0.5],
      [0.5, 1.5, 1.5, 0.5],
    ],
  },
  cross: {
    lines: [
      [0, 0, 1, 1],
      [-0.5, 0.5, 0.5, 1.5],
      [0.5, -0.5, 1.5, 0.5],
      [0, 1, 1, 0],
      [-0.5, 0.5, 0.5, -0.5],
      [0.5, 1.5, 1.5, 0.5],
    ],
  },
  horizontal: { lines: [[0, 0.5, 1, 0.5]] },
  vertical: { lines: [[0.5, 0, 0.5, 1]] },
  dots: { lines: [], dots: [[0.5, 0.5]] },
};

/** The cell edge for a markup, honouring its scale. ⚠ Clamped: a cell at 0 is a
 *  divide-by-zero in every consumer, and an enormous one renders as blank. */
export const hatchCell = (scale = 1): number =>
  Math.max(2, Math.min(64, HATCH_CELL * (Number.isFinite(scale) && scale > 0 ? scale : 1)));

/**
 * The tiling pattern's content stream — the cell, in PDF operators.
 *
 * ⚠ `PaintType 1` (coloured), so the colour lives in the pattern and the page
 * only says "fill with /Pn". An uncoloured pattern would need the colour pushed
 * at every fill site and is a second thing to keep in step.
 */
export function hatchCellStream(
  id: HatchId,
  cell: number,
  rgb: readonly [number, number, number],
  lineWidth = 0.6,
): string {
  const g = GEOMETRY[id];
  const col = rgb.map((c) => c.toFixed(3)).join(" ");
  const out: string[] = [`${col} RG`, `${lineWidth} w`, "1 J"];
  for (const [x1, y1, x2, y2] of g.lines) {
    out.push(`${(x1 * cell).toFixed(3)} ${(y1 * cell).toFixed(3)} m ${(x2 * cell).toFixed(3)} ${(y2 * cell).toFixed(3)} l S`);
  }
  for (const [cx, cy] of g.dots ?? []) {
    const r = Math.max(0.4, cell * 0.08);
    const x = cx * cell;
    const y = cy * cell;
    // A filled circle, four Béziers. ⚠ `f` and not `S`: a dot is a mark, not a
    // ring, and a stroked circle at this size reads as a smudge.
    const k = r * 0.5523;
    out.push(`${col} rg`);
    out.push(`${(x + r).toFixed(3)} ${y.toFixed(3)} m`);
    out.push(`${(x + r).toFixed(3)} ${(y + k).toFixed(3)} ${(x + k).toFixed(3)} ${(y + r).toFixed(3)} ${x.toFixed(3)} ${(y + r).toFixed(3)} c`);
    out.push(`${(x - k).toFixed(3)} ${(y + r).toFixed(3)} ${(x - r).toFixed(3)} ${(y + k).toFixed(3)} ${(x - r).toFixed(3)} ${y.toFixed(3)} c`);
    out.push(`${(x - r).toFixed(3)} ${(y - k).toFixed(3)} ${(x - k).toFixed(3)} ${(y - r).toFixed(3)} ${x.toFixed(3)} ${(y - r).toFixed(3)} c`);
    out.push(`${(x + k).toFixed(3)} ${(y - r).toFixed(3)} ${(x + r).toFixed(3)} ${(y - k).toFixed(3)} ${(x + r).toFixed(3)} ${y.toFixed(3)} c`);
    out.push("f");
  }
  return out.join("\n");
}

/**
 * Paint the same cell onto a 2D context, for the on-screen rendering.
 *
 * ⚠⚠ Reads the SAME `GEOMETRY` table as the PDF above. If you are tempted to
 * tune one of these to "look better", tune the table — a change here alone
 * means the screen and the export disagree and nothing will tell you.
 *
 * ⚠ The y axis is flipped relative to PDF: canvas grows downward. Only the
 * mapping differs; the numbers do not.
 */
export function paintHatchCell(
  ctx: {
    beginPath(): void;
    moveTo(x: number, y: number): void;
    lineTo(x: number, y: number): void;
    stroke(): void;
    fill(): void;
    arc(x: number, y: number, r: number, a0: number, a1: number): void;
    /* ⚠ `unknown`, not `string`. A real `CanvasRenderingContext2D` types these
       as `string | CanvasGradient | CanvasPattern`, and a narrower structural
       type here makes the whole context unassignable — this module must not
       reach for DOM lib types just to describe two setters. */
    strokeStyle: unknown;
    fillStyle: unknown;
    lineWidth: number;
  },
  id: HatchId,
  cell: number,
  color: string,
  lineWidth = 0.6,
): void {
  const g = GEOMETRY[id];
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = lineWidth;
  for (const [x1, y1, x2, y2] of g.lines) {
    ctx.beginPath();
    ctx.moveTo(x1 * cell, (1 - y1) * cell);
    ctx.lineTo(x2 * cell, (1 - y2) * cell);
    ctx.stroke();
  }
  for (const [cx, cy] of g.dots ?? []) {
    ctx.beginPath();
    ctx.arc(cx * cell, (1 - cy) * cell, Math.max(0.4, cell * 0.08), 0, Math.PI * 2);
    ctx.fill();
  }
}

/** Every segment this pattern draws, in unit-cell coordinates — for tests that
 *  need to assert the two renderers read one table. */
export const hatchGeometry = (id: HatchId) => GEOMETRY[id];
