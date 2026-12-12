import type { Point } from "../scene/markup";
import type { StitchStyle } from "./stitchStyle";

/**
 * Stitching (Feature_list.md §279, §1742-1760) — the layout solver.
 *
 * > The Stitching panel provides an overview of all sheets within your PDF that
 * > you intend to combine. You can view the regions and matchlines across your
 * > PDF. … The Match to dropdown allows you to select a matchline on another
 * > page.
 *
 * A drawing set splits one large plan across several sheets, each carrying a
 * MATCHLINE that says "this edge continues on sheet 4". Stitching places the
 * sheets so paired matchlines coincide, producing one continuous view.
 *
 * This module is the placement maths: pairings in, a transform per page out. It
 * is pure, because the failure mode is a page silently landing in the wrong
 * place — plausible-looking, and invisible until someone measures across a seam.
 *
 * ## The transform is decided by the matchline, not by the page
 *
 * Each pairing gives two segments that must end up on top of each other. That
 * fixes a rotation (align the directions) and a translation (bring the starts
 * together) — a rigid motion, never a scale. ⚠ **Sheets are never scaled to
 * fit.** Two sheets plotted at different scales cannot be stitched into one
 * measurable drawing, and quietly resizing one would corrupt every measurement
 * taken across the join; a mismatch is reported instead.
 *
 * ## Why a graph walk
 *
 * Sheet 2 joins sheet 1, sheet 3 joins sheet 2, and so on: a page's placement
 * depends on the one it was matched to. So placement is a breadth-first walk
 * from a root, composing transforms along the way — and the interesting cases
 * are the ones a naive loop gets wrong: a page reachable by two different
 * chains, and a page reachable by none.
 */

/** A rigid motion: rotate by `rot` (radians, CCW) about the origin, then translate. */
export interface StitchTransform {
  rot: number;
  dx: number;
  dy: number;
}

export const IDENTITY_TRANSFORM: StitchTransform = Object.freeze({ rot: 0, dx: 0, dy: 0 }) as StitchTransform;

/** A matchline: a named segment on a page (canonical points). */
export interface Matchline {
  id: string;
  page: number;
  name: string;
  a: Point;
  b: Point;
  /**
   * How it LOOKS on the sheet (§1762-1785) — only what differs from the default. The
   * solver never reads it; `stitchStyle.ts` is the one reader.
   */
  style?: Partial<StitchStyle>;
}

/** One matchline paired with another, on a different page. */
export interface StitchPair {
  fromId: string;
  toId: string;
}

export type StitchProblem =
  | { kind: "unknown-matchline"; id: string }
  | { kind: "same-page"; pair: StitchPair; page: number }
  | { kind: "length-mismatch"; pair: StitchPair; from: number; to: number }
  | { kind: "conflicting-placement"; page: number }
  | { kind: "unreachable"; page: number };

export const STITCH_PROBLEM_TEXT: Record<StitchProblem["kind"], string> = {
  "unknown-matchline": "A pairing refers to a matchline that no longer exists.",
  "same-page":
    "A matchline can only be matched to one on a DIFFERENT page — a sheet cannot continue into itself.",
  "length-mismatch":
    "These matchlines are different lengths, so the sheets are probably at different scales. Stitching never resizes a sheet: doing so would corrupt every measurement taken across the join.",
  "conflicting-placement":
    "This page is reachable by two chains of matchlines that disagree about where it goes. Remove one pairing.",
  unreachable:
    "This page has no matchline connecting it to the others, so there is nowhere to put it.",
};

/**
 * Which page(s) a problem should be reported against.
 *
 * ⚠⚠ THIS EXISTS BECAUSE `length-mismatch` WAS SILENTLY DROPPED ON THE FLOOR.
 * The panel resolved a problem's page with `"page" in p ? p.page : <find by
 * p.id>` — and `length-mismatch` carries NEITHER: it names the `pair`. So it
 * fell through both branches and `continue`d, and the most useful message in
 * `STITCH_PROBLEM_TEXT` ("different lengths… probably at different scales") had
 * never once reached a screen. What the user saw instead was `unreachable` —
 * "this page has no matchline connecting it to the others" — which is FALSE
 * when a pairing exists and was refused, and points at the wrong fix: they go
 * looking for a missing matchline instead of a scale difference.
 *
 * Every kind resolves through here so the next one added cannot repeat it: a
 * problem that names a pair reports against BOTH sheets, because a length
 * mismatch is a statement about the two of them together and the user may be
 * looking at either row.
 */
export function stitchProblemPages(
  problem: StitchProblem,
  matchlines: readonly Matchline[],
): number[] {
  const pageOf = (id: string) => matchlines.find((m) => m.id === id)?.page;
  switch (problem.kind) {
    case "unreachable":
    case "conflicting-placement":
    case "same-page":
      return [problem.page];
    case "unknown-matchline": {
      const p = pageOf(problem.id);
      return p == null ? [] : [p];
    }
    case "length-mismatch": {
      // ⚠ Deduplicated: `same-page` is refused before this check, but a future
      // caller could hand both ids on one sheet and the row would say it twice.
      const pages = [pageOf(problem.pair.fromId), pageOf(problem.pair.toId)];
      return [...new Set(pages.filter((p): p is number => p != null))];
    }
  }
}

export interface StitchLayout {
  /** Where each page lands. Pages with problems are absent. */
  placement: Map<number, StitchTransform>;
  problems: StitchProblem[];
}

const TAU = Math.PI * 2;
const len = (m: Matchline) => Math.hypot(m.b.x - m.a.x, m.b.y - m.a.y);
const angle = (m: Matchline) => Math.atan2(m.b.y - m.a.y, m.b.x - m.a.x);

/** Apply a transform to a point. */
export function applyStitch(t: StitchTransform, p: Point): Point {
  const c = Math.cos(t.rot);
  const s = Math.sin(t.rot);
  return { x: p.x * c - p.y * s + t.dx, y: p.x * s + p.y * c + t.dy };
}

/** `b` after `a` — the composition used when walking a chain of pairings. */
export function composeStitch(a: StitchTransform, b: StitchTransform): StitchTransform {
  const moved = applyStitch(a, { x: b.dx, y: b.dy });
  return { rot: norm(a.rot + b.rot), dx: moved.x, dy: moved.y };
}

function norm(r: number): number {
  let x = r % TAU;
  if (x > Math.PI) x -= TAU;
  if (x < -Math.PI) x += TAU;
  return x;
}

/**
 * The rigid motion that lays `moving` onto `fixed`.
 *
 * ⚠ The two segments are matched START to START. A matchline is drawn along the
 * seam, and the pairing says which end is which; matching end-to-start instead
 * would flip the joining sheet end-for-end, which reads as a plausible layout
 * and puts every room on the wrong side of the seam.
 */
export function alignMatchlines(fixed: Matchline, moving: Matchline): StitchTransform {
  const rot = norm(angle(fixed) - angle(moving));
  const spun = applyStitch({ rot, dx: 0, dy: 0 }, moving.a);
  return { rot, dx: fixed.a.x - spun.x, dy: fixed.a.y - spun.y };
}

/** Are two placements the same, within tolerance? */
function sameTransform(a: StitchTransform, b: StitchTransform, tol = 1e-6): boolean {
  return (
    Math.abs(norm(a.rot - b.rot)) < tol && Math.abs(a.dx - b.dx) < tol && Math.abs(a.dy - b.dy) < tol
  );
}

/**
 * Place every page, walking outward from `rootPage` through the pairings.
 *
 * ⚠ Every failure is REPORTED and the page left unplaced, never guessed at. A
 * stitched view is measured across; a sheet in roughly the right place is worse
 * than a sheet visibly missing, because only one of those gets noticed.
 */
export function solveStitch(
  matchlines: readonly Matchline[],
  pairs: readonly StitchPair[],
  rootPage: number,
  options: { lengthTolerance?: number } = {},
): StitchLayout {
  /*
   * ⚠⚠⚠ **PROPORTIONAL, NOT A FLAT 0.5pt — AND THE FLAT ONE MADE THE FEATURE
   * UNUSABLE BY A PERSON.**
   *
   * Matchlines are stored EXACTLY AS DRAWN; nothing snaps them. Measured
   * 2026-09-09 by driving the real UI: two matchlines dragged intending 580pt
   * each were stored as **571.89** and **576.93** — 5pt apart, against a 0.5pt
   * tolerance. A mouse cannot do better, so **no pair a human draws could ever
   * be accepted**. The refusal was arithmetically correct and practically
   * fatal, and `probe-stitching` had been reporting it as a solver bug.
   *
   * ⚠⚠ **The two cases separate on DIFFERENT AXES, which is why an absolute
   * tolerance cannot tell them apart.** Hand-drawing error is a few points
   * whatever the length; a SCALE difference — the thing this check exists to
   * refuse — is a RATIO. A 1:100 sheet against a 1:50 one differs by a factor
   * of two: the probe's own deliberate mismatch is 290 against 580, which this
   * rule still refuses by a factor of twenty-five.
   *
   * ⚠ The floor matters as much as the percentage: on a SHORT matchline 2% is
   * less than a pixel, and a 20pt seam mark drawn twice by hand would be
   * refused all over again.
   */
  const ABS_FLOOR = 2;
  const PROPORTION = 0.02;
  const tolFor = (a: number, b: number) =>
    options.lengthTolerance ?? Math.max(ABS_FLOOR, PROPORTION * Math.max(a, b));
  const byId = new Map(matchlines.map((m) => [m.id, m]));
  const problems: StitchProblem[] = [];

  // Adjacency: page → [{ fixedOnThisPage, movingOnOther, otherPage }]
  const links = new Map<number, { fixed: Matchline; moving: Matchline; other: number }[]>();
  const add = (page: number, e: { fixed: Matchline; moving: Matchline; other: number }) => {
    const list = links.get(page);
    if (list) list.push(e);
    else links.set(page, [e]);
  };

  for (const pair of pairs) {
    const from = byId.get(pair.fromId);
    const to = byId.get(pair.toId);
    if (!from) {
      problems.push({ kind: "unknown-matchline", id: pair.fromId });
      continue;
    }
    if (!to) {
      problems.push({ kind: "unknown-matchline", id: pair.toId });
      continue;
    }
    if (from.page === to.page) {
      problems.push({ kind: "same-page", pair, page: from.page });
      continue;
    }
    const lf = len(from);
    const lt = len(to);
    // ⚠ Per PAIR, from the lengths actually in front of it — a tolerance
    // computed once for the document would use whichever pair came first.
    if (Math.abs(lf - lt) > tolFor(lf, lt)) {
      problems.push({ kind: "length-mismatch", pair, from: lf, to: lt });
      continue;
    }
    // A pairing is symmetric: either sheet can be the one already placed.
    add(from.page, { fixed: from, moving: to, other: to.page });
    add(to.page, { fixed: to, moving: from, other: from.page });
  }

  const placement = new Map<number, StitchTransform>();
  placement.set(rootPage, IDENTITY_TRANSFORM);
  const queue = [rootPage];
  const conflicted = new Set<number>();

  while (queue.length) {
    const page = queue.shift() as number;
    const here = placement.get(page) as StitchTransform;
    for (const link of links.get(page) ?? []) {
      // The moving sheet's matchline must land on the fixed one AS ALREADY
      // PLACED, so the local alignment is composed with where this page ended up.
      const local = alignMatchlines(link.fixed, link.moving);
      const world = composeStitch(here, local);
      const existing = placement.get(link.other);
      if (!existing) {
        placement.set(link.other, world);
        queue.push(link.other);
      } else if (!sameTransform(existing, world) && !conflicted.has(link.other)) {
        // ⚠ Two chains disagree. Keeping the first is a silent wrong answer, so
        // the page is removed and reported instead.
        conflicted.add(link.other);
      }
    }
  }

  for (const page of conflicted) {
    placement.delete(page);
    problems.push({ kind: "conflicting-placement", page });
  }

  // Anything with a matchline but no route to the root cannot be placed.
  const pages = new Set(matchlines.map((m) => m.page));
  for (const page of pages) {
    if (!placement.has(page) && !conflicted.has(page)) {
      problems.push({ kind: "unreachable", page });
    }
  }

  return { placement, problems };
}

/** A stitched region's outline, in the composed view's coordinates. */
export function placeRegion(points: readonly Point[], t: StitchTransform): Point[] {
  return points.map((p) => applyStitch(t, p));
}

/** Bounds of the whole composed view, for fitting it on screen. */
export function stitchBounds(
  regions: readonly { page: number; points: Point[] }[],
  layout: StitchLayout,
): { minX: number; minY: number; maxX: number; maxY: number } | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const r of regions) {
    const t = layout.placement.get(r.page);
    // A region on an unplaced page contributes nothing — it is not in the view.
    if (!t) continue;
    for (const p of placeRegion(r.points, t)) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
  }
  return minX === Infinity ? null : { minX, minY, maxX, maxY };
}
