import { distanceToSegment, type Point } from "./hitTest";
import { markupCenter, markupRotation, polyChain, rotatePoint, type Markup } from "../scene/markup";

/**
 * §556 / §905 — **Eraser: "Removes pen and highlighter markups."**
 *
 * One line of specification, repeated verbatim in two toolbar listings, and the
 * whole of what is written down. Everything below is a decision, so each one
 * says what it rests on.
 *
 * ## ⚠⚠ "PEN AND HIGHLIGHTER" IS **ONE** TYPE IN THIS MODEL, AND THAT IS MEASURED
 *
 * It looks like two targets and is one. §905 defines Highlight as *"a
 * semi-transparent line simulating a highlighter"* — a drawn stroke — and this
 * repo has already measured what such a stroke IS: **Revu's highlighter is an
 * `/Ink` annotation** (`revuSymmetry.test.ts`: *"the census's 'Highlight 1' is a
 * `/Subj` name on an __/Ink__ annotation — Revu's highlighter pen"*), and
 * (⚠ `__` there, not `**`: `**` immediately before a slash CLOSES THIS COMMENT,
 * which cost a compile and is invisible in prose review)
 * `pdfAnnotImport.ts` maps every `/Ink` to `type: "pen"`. A highlighter differs
 * from a pen by **width and translucency**, not by kind —
 * `highlightRevu.test.ts` says so outright: *"the marker WIDTH is what makes it
 * read as a highlighter rather than a pen."*
 *
 * ⚠⚠⚠ **AND THE NEAR-MISS THAT WOULD HAVE MADE THIS TOOL DESTRUCTIVE:** this
 * codebase HAS a markup called `"highlight"`, and **it is not a highlighter.**
 * `tools.ts` says it in as many words — *"'highlight' is a TEXT-highlight tool
 * handled by the Viewport (it selects PDF text via the text layer and creates
 * highlight boxes) — not a shape tool"* — and `markup.ts` calls it *"a
 * translucent box"* carrying `textStyle` for underline / strikeout / squiggly.
 * **Matching the spec's word `highlighter` to our type name `highlight` would
 * have wired an ink eraser to delete a reviewer's text markup**, which is the
 * one thing on the sheet an eraser has no business touching. *Two different
 * things wearing the same word — and the type name is the wrong instrument for
 * telling them apart.*
 *
 * ## ⚠⚠ WHY SEGMENT-TO-SEGMENT, NOT POINT-TO-SEGMENT
 *
 * Pointer events are SPARSE. A fast sweep delivers samples tens of points
 * apart, so testing only the sampled POSITIONS leaves gaps the width of a
 * gesture, and a thin stroke crossing the sweep BETWEEN two samples is missed —
 * the eraser passes straight over a line and it survives, on a drag the user
 * cannot repeat exactly. It is intermittent by construction, which is the worst
 * kind of report to receive. The eraser's own SEGMENTS are what get tested, so
 * the swept path is continuous however fast it was drawn.
 *
 * ## ⚠ WHY WHOLE MARKUPS
 *
 * The spec says *"removes … markups"* — objects, not parts of them. Splitting a
 * stroke where an eraser crossed it would invent geometry the user never drew
 * and turn one markup into several, each needing its own id, author and
 * timestamp. Not refused on principle; simply not what the line says, and the
 * bigger feature should not be smuggled in under the smaller one's name.
 */

/**
 * Shortest distance between two segments.
 *
 * ⚠ The crossing case is why this is not just four point-to-segment tests: two
 * segments that INTERSECT are at distance zero, and every one of their four
 * endpoints can be far from the other segment — an X of two long strokes is the
 * ordinary case, and endpoint-only distance reports it as a miss.
 */
export function segmentDistance(a1: Point, a2: Point, b1: Point, b2: Point): number {
  if (segmentsCross(a1, a2, b1, b2)) return 0;
  return Math.min(
    distanceToSegment(a1, b1, b2),
    distanceToSegment(a2, b1, b2),
    distanceToSegment(b1, a1, a2),
    distanceToSegment(b2, a1, a2),
  );
}

/** Orientation sign of the triple (a, b, c); 0 when collinear. */
const cross = (a: Point, b: Point, c: Point): number =>
  (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);

/**
 * Do the two segments properly cross?
 *
 * ⚠ STRICT signs on both sides, so touching and collinear-overlapping cases
 * report FALSE here — they are distance zero anyway and are caught by the
 * endpoint tests above. Letting them through this branch instead would make the
 * degenerate zero-length segment (a click, where `a1 === a2`) depend on a
 * collinearity test rather than on a plain distance, which is where this kind of
 * predicate usually goes wrong.
 */
function segmentsCross(a1: Point, a2: Point, b1: Point, b2: Point): boolean {
  const d1 = cross(b1, b2, a1);
  const d2 = cross(b1, b2, a2);
  const d3 = cross(a1, a2, b1);
  const d4 = cross(a1, a2, b2);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

/**
 * The ids of the ink strokes a swept eraser touches.
 *
 * `stroke` is the eraser's path in CANONICAL coordinates; `radius` is the nib,
 * likewise canonical (the caller divides a screen radius by the zoom, so the nib
 * stays the same size on screen at every scale).
 *
 * ⚠ **A ONE-POINT STROKE IS A TAP AND MUST STILL ERASE.** A click delivers a
 * down and an up with no move between them, and an implementation that iterates
 * `i < n - 1` over the samples does nothing at all for it — a tool that works
 * when dragged and silently ignores a click. The degenerate segment is tested
 * explicitly.
 *
 * ⚠⚠ **A ROTATED STROKE IS TESTED IN ITS OWN FRAME**, exactly as
 * `hitTestMarkup` does. A pen markup can carry `rotation`, and its stored points
 * are then NOT where it is drawn; testing against them would leave the eraser
 * working over the stroke's old position and doing nothing where the user can
 * see it — silently, and only for rotated ink.
 *
 * ⚠ Locking and visibility are deliberately NOT consulted here. This module is
 * geometry; the tool filters, so that what the ghost promises and what the
 * delete does come from the same list. A geometry function that quietly knew
 * about locks would give the two callers different answers.
 */
export function erasedByStroke(
  stroke: readonly Point[],
  radius: number,
  markups: readonly Markup[],
): string[] {
  if (stroke.length === 0) return [];
  const hit: string[] = [];
  for (const m of markups) {
    /* ⚠ INK ONLY. See the header: a rectangle, a measurement or a text markup
       under the sweep must survive, or an eraser aimed at a scribble takes the
       takeoff with it. */
    if (m.type !== "pen") continue;
    const chain = polyChain(m);
    if (chain.length === 0) continue;
    const rot = markupRotation(m);
    const c = rot ? markupCenter(m) : null;
    const path = c ? stroke.map((p) => rotatePoint(p, c, -rot)) : stroke;
    if (touches(path, radius, chain)) hit.push(m.id);
  }
  return hit;
}

/** Does the swept path come within `radius` of the chain? */
function touches(path: readonly Point[], radius: number, chain: readonly Point[]): boolean {
  const single = chain.length === 1;
  for (let i = 0; i < path.length; i++) {
    // ⚠ The last sample is tested against itself, which is what makes a TAP work
    // and also catches the very end of a drag.
    const a1 = path[i];
    const a2 = i + 1 < path.length ? path[i + 1] : path[i];
    if (single) {
      if (distanceToSegment(chain[0], a1, a2) <= radius) return true;
      continue;
    }
    for (let j = 0; j + 1 < chain.length; j++) {
      if (segmentDistance(a1, a2, chain[j], chain[j + 1]) <= radius) return true;
    }
  }
  return false;
}
