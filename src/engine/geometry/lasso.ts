import { markupBounds, type Markup, type Point } from "../scene/markup";

/**
 * §328 — **Lasso: "Draws a free-form shape to select one or more markups."**
 *
 * The marquee in `SelectTool` already answers "which markups did that shape
 * catch?" for a RECTANGLE, with a convention this repo took from AutoCAD:
 * left→right encloses, right→left crosses. A lasso has no left→right — a loop
 * has no reading order — so that convention cannot carry over and a decision has
 * to be made rather than inherited.
 *
 * ⚠⚠ **A lasso ENCLOSES.** You draw a loop AROUND the things you want; the
 * gesture's whole shape is the statement "these, inside here". A crossing lasso
 * would select everything the stroke brushed past on its way round, which for a
 * freeform path is most of what it enclosed *plus* whatever sat under the pen —
 * the two would be nearly indistinguishable and the user could not aim either.
 *
 * ⚠ The `marqueeFlip` setting is deliberately NOT consulted. Its own docstring
 * defines it as swapping the left→right rule, and a loop has no such direction:
 * reusing the flag would mean one preference silently governing two different
 * questions, and a user who set it for marquees would find lassos changed too.
 *
 * ⚠ Bounds, not exact geometry — the same approximation `boundsWithin` makes for
 * the marquee. A markup counts as caught when its whole bounding box is inside
 * the loop. Testing true shape containment would let a lasso drawn tightly
 * inside a large ring-shaped polygon "catch" it, which reads as a bug however
 * defensible the mathematics.
 */

/**
 * Is `p` inside the closed ring `ring`?
 *
 * Ray casting, counting crossings of a horizontal ray. ⚠ `ring.length < 3`
 * here is likewise an early-out — a degenerate ring reports outside anyway.
 * ⚠ The `(yi > p.y) !== (yj > p.y)` form is the standard guard against counting
 * a vertex twice: a ray
 * that grazes a vertex would otherwise cross both of its edges and flip parity
 * back, reporting an inside point as outside. This repo has a rule about
 * boundaries being claimed by exactly one owner (`pageAtPoint`'s half-open
 * test); this is the same hazard in a different shape.
 */
export function pointInPolygon(p: Point, ring: readonly Point[]): boolean {
  if (ring.length < 3) return false;
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i].x;
    const yi = ring[i].y;
    const xj = ring[j].x;
    const yj = ring[j].y;
    if (yi > p.y !== yj > p.y && p.x < ((xj - xi) * (p.y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/**
 * The markups a lasso caught: those whose bounding box lies wholly inside the
 * loop.
 *
 * ⚠ The caller supplies the markups already filtered to the page and to what is
 * selectable — hidden and locked markups are not the lasso's business, exactly
 * as they are not the marquee's.
 *
 * ⚠⚠ The `ring.length < 3` test is an EARLY-OUT, not a correctness guard, and
 * saying so is the point. Removing it changes no answer: with fewer than three
 * points the ray cast below flips parity zero or twice and reports every point
 * outside, so a click already catches nothing. **Measured by mutation** —
 * deleting it failed no test, which is how a "guard" that guards nothing gets
 * mistaken for one that does. It stays because skipping the markup loop on a
 * stray click is worth one comparison; it is not evidence of anything.
 */
export function lassoSelect(ring: readonly Point[], markups: readonly Markup[]): string[] {
  if (ring.length < 3) return [];
  const out: string[] = [];
  for (const m of markups) {
    const b = markupBounds(m);
    const corners: Point[] = [
      { x: b.minX, y: b.minY },
      { x: b.maxX, y: b.minY },
      { x: b.maxX, y: b.maxY },
      { x: b.minX, y: b.maxY },
    ];
    if (corners.every((c) => pointInPolygon(c, ring))) out.push(m.id);
  }
  return out;
}
