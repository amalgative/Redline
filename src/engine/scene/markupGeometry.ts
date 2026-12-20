import type {
  ArcMarkup,
  ArrowMarkup,
  CalloutMarkup,
  LengthDimMarkup,
  Markup,
  MarkupId,
  Point,
  PolyMarkup,
  PolyVertex,
  ZOrderOp,
} from "./markup";
/**
 * Sample an Arc into a canonical polyline. Shared by the renderer, hit-test and
 * bounds so they agree. Returns the chord when the three points are collinear.
 */
/**
 * The circle an {@link ArcMarkup}'s three points lie on, with the signed sweep
 * that passes through the middle one. `null` when they are collinear — there is
 * no circle, and the arc degenerates to its chord.
 *
 * ⚠ Lifted out of {@link arcPoints} so the PDF WRITER can reach it. Revu models
 * an arc as an inscribed ellipse plus `/Angle1` / `/Angle2`, so exporting one
 * means naming its centre, radius and two angles — the same numbers this
 * already computes to draw it. Two implementations of "the circle through these
 * three points" would be two chances to disagree about a shape.
 */
export interface ArcCircle {
  cx: number;
  cy: number;
  r: number;
  /** Start angle at (x1,y1), radians, canonical CCW from +x. */
  start: number;
  /** Signed sweep to (x2,y2); NEGATIVE when the arc runs clockwise. */
  sweep: number;
}

/**
 * The circle through three points: `a` (start), `b` (end), `c` (a point the arc
 * passes through, between them). Returns null when they are collinear.
 *
 * ⚠ Extracted from `arcCircle` for §722, which needs the identical solve for a
 * poly vertex's neighbours. The docstring above already forbids a second
 * implementation — *"two implementations of 'the circle through these three
 * points' would be two chances to disagree about a shape"* — so this is the
 * one, and `arcCircle` is now a thin caller of it.
 */
export function circleThrough(a: Point, b: Point, c: Point): ArcCircle | null {
  const d = 2 * (a.x * (b.y - c.y) + b.x * (c.y - a.y) + c.x * (a.y - b.y));
  if (Math.abs(d) < 1e-6) return null;
  const a2 = a.x * a.x + a.y * a.y;
  const b2 = b.x * b.x + b.y * b.y;
  const c2 = c.x * c.x + c.y * c.y;
  const cx = (a2 * (b.y - c.y) + b2 * (c.y - a.y) + c2 * (a.y - b.y)) / d;
  const cy = (a2 * (c.x - b.x) + b2 * (a.x - c.x) + c2 * (b.x - a.x)) / d;
  const r = Math.hypot(a.x - cx, a.y - cy);
  const twoPi = Math.PI * 2;
  const norm = (t: number) => ((t % twoPi) + twoPi) % twoPi;
  const start = Math.atan2(a.y - cy, a.x - cx);
  const e = Math.atan2(b.y - cy, b.x - cx);
  const mid = Math.atan2(c.y - cy, c.x - cx);
  const dccw = norm(e - start);
  // Signed sweep from start to end that passes through the mid point.
  const sweep = norm(mid - start) <= dccw ? dccw : dccw - twoPi;
  return { cx, cy, r, start, sweep };
}

export function arcCircle(m: ArcMarkup): ArcCircle | null {
  return circleThrough({ x: m.x1, y: m.y1 }, { x: m.x2, y: m.y2 }, { x: m.mx, y: m.my });
}

export function arcPoints(m: ArcMarkup, segments = 64): Point[] {
  const c = arcCircle(m);
  if (!c) return [{ x: m.x1, y: m.y1 }, { x: m.x2, y: m.y2 }];
  const twoPi = Math.PI * 2;
  const n = Math.max(2, Math.min(256, Math.ceil((Math.abs(c.sweep) / twoPi) * segments) + 1));
  const out: Point[] = [];
  for (let i = 0; i <= n; i++) {
    const t = c.start + c.sweep * (i / n);
    out.push({ x: c.cx + c.r * Math.cos(t), y: c.cy + c.r * Math.sin(t) });
  }
  return out;
}

/** Half-size (canonical pts) of a count marker's bounds, for selection/hit-test. */
export const COUNT_BOUND = 5;

/**
 * The radius the count MARKER is actually drawn at — larger than `COUNT_BOUND`,
 * which is the hit/selection box.
 *
 * ⚠⚠ **Named because the two differ and the difference clipped the marker in
 * half.** `exportPdf.ts` drew `drawCircle({ size: 9 })` as a literal while
 * `markupBounds` reported ±5, and the annotation appearance's BBox is sized from
 * those bounds — so a saved count came out as a small SQUARE, the middle 10 pt
 * of an 18 pt disc. Two numbers describing one circle, in different files, with
 * nothing tying them together.
 */
export const COUNT_MARKER_RADIUS = 9;

/** The four canonical points of a Length Dimension: measured a/b and the
 *  offset dimension-line endpoints ap/bp (a/b shifted along the unit normal). */
export function lengthDimPoints(m: LengthDimMarkup): { a: Point; b: Point; ap: Point; bp: Point } {
  const dx = m.x2 - m.x1;
  const dy = m.y2 - m.y1;
  const len = Math.hypot(dx, dy) || 1;
  const ox = (-dy / len) * m.offset;
  const oy = (dx / len) * m.offset;
  return {
    a: { x: m.x1, y: m.y1 },
    b: { x: m.x2, y: m.y2 },
    ap: { x: m.x1 + ox, y: m.y1 + oy },
    bp: { x: m.x2 + ox, y: m.y2 + oy },
  };
}

/**
 * Does a callout draw its box OUTLINE? Off when the border is switched off
 * (`noStroke`) **or its width is 0** — `Feature_list.md` §1783: *"A setting of
 * 0 effectively renders the line invisible."*
 *
 * ⚠⚠ **The FILL is not decided here and never was.** Fill and border are
 * independent: a callout with no outline still paints its fill. Measured
 * 2026-09-27 on the canvas and in both export modes, when the fill was reported
 * missing — it was a white fill on white paper with nothing drawing its edge.
 *
 * ⚠ Width 0 used to draw a HAIRLINE: the canvas clamps every line to ≥ 0.5 px
 * and a PDF `0 w` is the thinnest line the device can make, so "0" printed.
 * The canvas, the bake and the annotation appearance all ask this ONE function,
 * so the three cannot disagree about it.
 *
 * ⚠ Scoped to the callout on purpose. A Revu shape can arrive with `/BS /W 0`
 * and NO fill, its artwork living in the `/AP`; applying "0 draws nothing" to
 * every box type would bake such a polygon as nothing — the failure
 * `docs/INVISIBLE_MARKUPS.md` records. The text box already had this rule
 * (`boxed && !noStroke && strokeWidth > 0`).
 */
export function calloutDrawsBorder(m: CalloutMarkup): boolean {
  return !m.noStroke && m.strokeWidth > 0;
}

/**
 * Does a callout draw its LEADERS? Not at width 0 — the leader is drawn at the
 * markup's `strokeWidth`, so a zero is a line of no width, which §1783 says is
 * invisible. ⚠ Independent of `noStroke`: switching the box outline off keeps
 * the leader, which is the point of having the leader at all.
 */
export function calloutDrawsLeaders(m: CalloutMarkup): boolean {
  return m.strokeWidth > 0;
}

/**
 * The frame's own box: the text box grown by `frameInset`.
 *
 * The inset is stored as FRACTIONS of the text box (see {@link CalloutMarkup}),
 * so this is the one place that turns them back into geometry.
 */
export function calloutFrameBox(m: CalloutMarkup): {
  x: number;
  y: number;
  width: number;
  height: number;
} {
  const i = m.frameInset;
  if (!i) return { x: m.x, y: m.y, width: m.width, height: m.height };
  return {
    x: m.x - i.left * m.width,
    y: m.y - i.bottom * m.height,
    width: m.width * (1 + i.left + i.right),
    height: m.height * (1 + i.bottom + i.top),
  };
}

/**
 * The callout's frame outline as a closed polygon, in canonical space.
 *
 * ## Why every consumer must call this
 *
 * Canvas, the PDF export bake, hit-testing and bounds all need the same
 * outline. `engine/render/cloud.ts` was extracted for precisely this reason
 * after canvas and export drifted apart on revision clouds and saved files
 * stopped matching the screen. Same hazard here, same remedy.
 *
 * ## Which shapes are drawn
 *
 * Only **Triangle** — the one value verified against a real Revu file
 * (`BB_test.pdf` page 1, `/Shape /Triangle`). Any other name falls back
 * to a rectangle, which is what all callouts drew before frames existed, so an
 * unknown shape is never worse than the old behaviour; and since
 * {@link CalloutMarkup.frameShape} keeps Revu's raw name untouched, it still
 * exports back as itself rather than being flattened to a box. Adding a shape
 * is a case in this function and nothing else.
 *
 * Always returns a polygon — a plain rectangular callout gets its four corners —
 * so callers have one drawing path instead of a shape branch in each of them.
 */
export function calloutFramePoints(m: CalloutMarkup): Point[] {
  const b = calloutFrameBox(m);
  const x1 = b.x + b.width;
  const y1 = b.y + b.height;

  if (m.frameShape && /^triangle$/i.test(m.frameShape)) {
    // Apex centred on the top edge, base along the bottom — how Revu builds it:
    // on the fixture the text box's two TOP corners land exactly on the slanted
    // edges, putting the text in the widest part of the triangle it can occupy.
    return [
      { x: (b.x + x1) / 2, y: y1 },
      { x: b.x, y: b.y },
      { x: x1, y: b.y },
    ];
  }
  return [
    { x: b.x, y: b.y },
    { x: x1, y: b.y },
    { x: x1, y: y1 },
    { x: b.x, y: y1 },
  ];
}

/** Where a callout leader visually attaches to the box: the intersection of the
 *  ray from the box centre toward `target` with the box rectangle edge. */
export function calloutBoxAnchor(m: CalloutMarkup, target: Point): Point {
  const cx = m.x + m.width / 2;
  const cy = m.y + m.height / 2;
  const dx = target.x - cx;
  const dy = target.y - cy;
  const hw = m.width / 2 || 1;
  const hh = m.height / 2 || 1;
  if (dx === 0 && dy === 0) return { x: cx, y: cy };
  // Scale the direction so the larger normalized component lands on ±1 (the edge).
  const scale = 1 / Math.max(Math.abs(dx) / hw, Math.abs(dy) / hh);
  return { x: cx + dx * scale, y: cy + dy * scale };
}

/**
 * Where a leader should meet a markup it is ATTACHED to: the point on that
 * markup's bounding box along the ray from its centre toward `from`.
 *
 * The same construction as {@link calloutBoxAnchor}, applied to the target
 * instead of the callout — so the leader lands ON the cloud's edge facing the
 * callout rather than at its centre or a fixed corner.
 */
export function attachAnchor(target: Markup, from: Point): Point {
  const b = markupBounds(target);
  const cx = (b.minX + b.maxX) / 2;
  const cy = (b.minY + b.maxY) / 2;
  const dx = from.x - cx;
  const dy = from.y - cy;
  const hw = (b.maxX - b.minX) / 2 || 1;
  const hh = (b.maxY - b.minY) / 2 || 1;
  if (dx === 0 && dy === 0) return { x: cx, y: cy };
  const scale = 1 / Math.max(Math.abs(dx) / hw, Math.abs(dy) / hh);
  return { x: cx + dx * scale, y: cy + dy * scale };
}

/**
 * The full polyline of a callout leader `i`: its origin (a fixed break point if
 * set, else the box-edge attach point) followed by the leader's own points.
 *
 * When the leader is ATTACHED (see {@link CalloutMarkup.leaderAttach}) and a
 * `resolve` is supplied, the TIP is recomputed from the target's live bounds
 * rather than read from storage — so moving or stretching the cloud drags the
 * leader with it. Callers with no access to the page's markups pass nothing and
 * get the stored tip, which is the correct fallback for a free leader.
 */
export function calloutLeaderChain(
  m: CalloutMarkup,
  i: number,
  resolve?: (id: string) => Markup | undefined,
): Point[] {
  const leader = m.leaders[i];
  if (!leader || leader.length === 0) return [];
  const origin = m.leaderOrigins?.[i] ?? calloutBoxAnchor(m, leader[0]);
  const pts = leader.slice();
  const attachId = m.leaderAttach?.[i];
  if (attachId && resolve) {
    const target = resolve(attachId);
    // A target that has been deleted falls back to the stored tip rather than
    // collapsing the leader to nothing.
    if (target && target.id !== m.id) {
      const from = pts.length > 1 ? pts[pts.length - 2] : origin;
      pts[pts.length - 1] = attachAnchor(target, from);
    }
  }
  return [origin, ...pts];
}

/** Flatten a callout's leader points to a stable (leader, pt) index list — the
 *  order the `L${i}` grips use. */
export function calloutLeaderPointRefs(m: CalloutMarkup): { leader: number; pt: number }[] {
  const out: { leader: number; pt: number }[] = [];
  m.leaders.forEach((ld, li) => ld.forEach((_, pi) => out.push({ leader: li, pt: pi })));
  return out;
}

/** The full polyline of an arrow branch `i`: its origin (a fixed break point if
 *  set, else the shared tail) followed by the branch's own points. */
export function arrowBranchChain(m: ArrowMarkup, i: number): Point[] {
  const branch = m.branches?.[i];
  if (!branch) return [];
  const origin = m.branchOrigins?.[i] ?? { x: m.x1, y: m.y1 };
  return [origin, ...branch];
}

/** Flatten an arrow's branch points to a stable (branch, pt) index list — the
 *  order the `B${i}` grips use. */
export function arrowBranchPointRefs(m: ArrowMarkup): { branch: number; pt: number }[] {
  const out: { branch: number; pt: number }[] = [];
  (m.branches ?? []).forEach((br, bi) => br.forEach((_, pi) => out.push({ branch: bi, pt: pi })));
  return out;
}

function centroidOf(pts: Point[]): Point {
  if (pts.length === 0) return { x: 0, y: 0 };
  let sx = 0;
  let sy = 0;
  for (const p of pts) {
    sx += p.x;
    sy += p.y;
  }
  return { x: sx / pts.length, y: sy / pts.length };
}

/** The DEFAULT (un-offset) canonical anchor of a measurement's value label:
 *  the offset dim-line midpoint for a Length Dimension, the line midpoint for a
 *  Length, or the centroid for a poly/area. Null for non-labelled markups. */
export function measureLabelBase(m: Markup): Point | null {
  // A Diameter / Radius / Angle is an ordinary shape flagged as a measurement
  // (see `measureAs`), so its label anchors off the geometry rather than the
  // type: the centre for a diameter, the path's midpoint for a radius, and the
  // VERTEX for an angle — which is the one point an angle is actually about.
  if (m.measureAs) {
    if (m.measureAs === "diameter" && m.type === "ellipse") return { x: m.cx, y: m.cy };
    const pts = "points" in m && Array.isArray(m.points) ? (m.points as Point[]) : [];
    if (m.measureAs === "angle" && pts.length >= 3) return pts[1];
    if (pts.length >= 2) return { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
    return null;
  }
  switch (m.type) {
    case "lengthdim": {
      const { ap, bp } = lengthDimPoints(m);
      return { x: (ap.x + bp.x) / 2, y: (ap.y + bp.y) / 2 };
    }
    case "length":
      return { x: (m.x1 + m.x2) / 2, y: (m.y1 + m.y2) / 2 };
    case "polylength":
    case "area":
      return centroidOf(m.points);
    default:
      return null;
  }
}

/** A measurement's value-label centre = its base anchor + the manual drag offset
 *  (labelDx/labelDy). Shared by the renderer and the label grip so they align. */
export function measureLabelAnchor(m: Markup): Point | null {
  const base = measureLabelBase(m);
  if (!base) return null;
  return { x: base.x + (m.labelDx ?? 0), y: base.y + (m.labelDy ?? 0) };
}

/** Canonical centre of a Length Dimension's label (typed convenience). */
export function lengthDimLabelAnchor(m: LengthDimMarkup): Point {
  return measureLabelAnchor(m)!;
}

export const isPolyMarkup = (m: Markup): m is PolyMarkup =>
  m.type === "polyline" ||
  m.type === "polygon" ||
  m.type === "pen" ||
  m.type === "polylength" ||
  m.type === "area";

/**
 * **The chain of points a poly markup DRAWS as** — the single owner of that
 * question, for the renderer, both exporters and the hit-test alike.
 *
 * Today it is the identity: every poly draws as its own vertices, so this
 * returns `m.points` and nothing behaves differently. It exists as a **seam**
 * for §722 Convert Control Point, which makes a vertex a corner *or an arc*:
 * a curved polyline's drawn chain will then be its flattened curve while its
 * `points` stay the control vertices.
 *
 * ## ⚠⚠ Why a seam and not a split
 *
 * `polyline` and `pen` share one `case` body in **three** places —
 * `render/MarkupRenderer.ts`, `export/exportPdf.ts` and `geometry/hitTest.ts`.
 * `docs/CONTROL_POINT_COST.md` originally said to *split all three or none*,
 * reasoning that curvature applied to a shared body would reach Pen (which is
 * out of scope), while splitting and missing one file would leave a poly that
 * **draws curved and hit-tests straight**.
 *
 * ⚠ That hazard is real and the remedy was wrong: splitting means three
 * duplicated bodies, and a second copy of a rule is the defect this repo keeps
 * paying for (`TEXT_PAD`; the `markupText` exclusion list, same day). Routing
 * every site through ONE function removes the hazard outright — a poly cannot
 * draw and hit-test differently, because there is only one answer to read.
 * The per-type difference lives here, once.
 *
 * ⚠ `arcPoints` above is the same pattern already shipped: `case "arc"` gets a
 * flattened chain and strokes it exactly like a polyline.
 *
 * ⚠ Callers that need the CONTROL vertices — grips, vertex insert/remove,
 * `nearestPolyVertex` — must keep reading `m.points`. This is the *drawn*
 * chain, and after §722 the two stop being the same array.
 */
export function polyChain(m: PolyMarkup, segments = 64): Point[] {
  const pts = m.points as PolyVertex[];
  const n = pts.length;
  // Only polyline/polygon carry curvature, and an arc needs three points.
  if (n < 3 || (m.type !== "polyline" && m.type !== "polygon")) return pts;
  if (!pts.some((v) => v.arc)) return pts; // the overwhelmingly common case

  const closed = m.type === "polygon";
  const at = (k: number): PolyVertex => pts[((k % n) + n) % n];
  const flat = (v: Point): Point => ({ x: v.x, y: v.y });

  const out: Point[] = [flat(pts[0])];
  // Segments to traverse: a polygon closes back onto its first vertex.
  const total = closed ? n : n - 1;
  let i = 0;
  let done = 0;
  while (done < total) {
    const b = at(i + 1);
    // An arc consumes TWO segments (prev→this and this→next), so it needs two
    // left. ⚠ On an OPEN chain the last vertex has no `next`, so it cannot be
    // an arc and stays a corner — deliberately, not an oversight: there is no
    // third point to fit a circle through.
    // ⚠ `arcInterior` returns null when the three points are COLLINEAR, and the
    // fall-through matters: an arc consumes two segments, so treating a
    // degenerate one as an arc anyway would emit `at(i+2)` and silently DROP
    // the middle vertex. Visually identical — and one vertex short in
    // `/Vertices` and every other exporter. Caught by its own test.
    const interior = b.arc && done + 2 <= total ? arcInterior(at(i), b, at(i + 2), segments) : null;
    if (interior) {
      out.push(...interior, flat(at(i + 2)));
      i += 2;
      done += 2;
    } else {
      out.push(flat(b));
      i += 1;
      done += 1;
    }
  }
  // A polygon's walk returns to its first vertex; the renderer closes the path,
  // so emitting it twice would double the seam.
  if (closed) out.pop();
  return out;
}

/**
 * The INTERIOR samples of the arc a→b→c — both endpoints excluded, because the
 * caller already has them and a duplicated point is a zero-length segment that
 * some stroke joins render as a pip.
 *
 * ⚠ Collinear points return **null**, and the caller then treats the vertex as
 * an ordinary corner. A vertex marked as an arc but dragged into line with its
 * neighbours IS a straight line — the correct picture, not an error. ⚠⚠ Null
 * rather than an empty array on purpose: an empty interior still looks like a
 * successful arc to the caller, which would consume two segments and drop the
 * middle vertex.
 */
function arcInterior(a: Point, b: Point, c: Point, segments: number): Point[] | null {
  const circ = circleThrough(a, c, b); // a→c passing through b
  if (!circ) return null;
  const twoPi = Math.PI * 2;
  const steps = Math.max(
    2,
    Math.min(256, Math.ceil((Math.abs(circ.sweep) / twoPi) * segments) + 1),
  );
  const out: Point[] = [];
  for (let k = 1; k < steps; k++) {
    const t = circ.start + circ.sweep * (k / steps);
    out.push({ x: circ.cx + circ.r * Math.cos(t), y: circ.cy + circ.r * Math.sin(t) });
  }
  return out;
}

/** Return a new markups array with markup `id` moved per `op`. "front"/"back"
 *  move to the array end/start; "forward"/"backward" swap past the next/previous
 *  markup ON THE SAME PAGE (so cross-page order is untouched). */
export function reorderForZ(markups: Markup[], id: MarkupId, op: ZOrderOp): Markup[] {
  const i = markups.findIndex((m) => m.id === id);
  if (i < 0) return markups;
  const m = markups[i];
  const arr = markups.filter((_, idx) => idx !== i);
  if (op === "front") return [...arr, m];
  if (op === "back") return [m, ...arr];
  if (op === "forward") {
    let j = i; // first same-page markup now at/after i
    while (j < arr.length && arr[j].page !== m.page) j++;
    if (j >= arr.length) return [...arr, m];
    arr.splice(j + 1, 0, m);
    return arr;
  }
  // backward
  let j = i - 1;
  while (j >= 0 && arr[j].page !== m.page) j--;
  if (j < 0) return [m, ...arr];
  arr.splice(j, 0, m);
  return arr;
}

export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

function pointsBounds(points: Point[]): Bounds {
  if (points.length === 0) return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  let minX = points[0].x;
  let minY = points[0].y;
  let maxX = points[0].x;
  let maxY = points[0].y;
  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY };
}

/** Markups that support a display rotation about their centre. */
export function isRotatable(m: Markup): boolean {
  return (
    m.type === "rectangle" ||
    m.type === "text" ||
    m.type === "ellipse" ||
    m.type === "polygon" ||
    m.type === "polyline" ||
    m.type === "pen" ||
    m.type === "arc" ||
    m.type === "symbol" ||
    m.type === "image"
  );
}

/** A markup's display rotation (radians, canonical CCW); 0 if not rotated.
 *  Ellipse uses its own `angle`; the rest use an optional `rotation`. */
export function markupRotation(m: Markup): number {
  if (m.type === "ellipse") return m.angle;
  return (m as { rotation?: number }).rotation ?? 0;
}

/** Set a markup's display rotation (writes `angle` for ellipse, else `rotation`). */
export function setMarkupRotation(m: Markup, r: number): Markup {
  if (m.type === "ellipse") return { ...m, angle: r };
  return { ...m, rotation: r } as Markup;
}

/** Rotate a point about a centre by `a` radians (canonical CCW). */
export function rotatePoint(p: Point, c: Point, a: number): Point {
  const cos = Math.cos(a);
  const sin = Math.sin(a);
  const dx = p.x - c.x;
  const dy = p.y - c.y;
  return { x: c.x + dx * cos - dy * sin, y: c.y + dx * sin + dy * cos };
}

/** Axis-aligned canonical bounds (rotation ignored for the P1 ellipse AABB). */
export function markupBounds(m: Markup): Bounds {
  switch (m.type) {
    case "rectangle":
    case "redaction":
    case "text":
    case "highlight":
    case "symbol":
    case "image":
    case "model3d":
    case "legend":
    case "note":
    case "flag":
      return { minX: m.x, minY: m.y, maxX: m.x + m.width, maxY: m.y + m.height };
    case "ellipse": {
      const ax = Math.abs(m.rx);
      const ay = Math.abs(m.ry);
      return { minX: m.cx - ax, minY: m.cy - ay, maxX: m.cx + ax, maxY: m.cy + ay };
    }
    case "arrow":
      return pointsBounds([
        { x: m.x1, y: m.y1 },
        ...(m.waypoints ?? []),
        { x: m.x2, y: m.y2 },
        ...(m.branches ?? []).flat(),
      ]);
    case "line":
    case "length":
      return {
        minX: Math.min(m.x1, m.x2),
        minY: Math.min(m.y1, m.y2),
        maxX: Math.max(m.x1, m.x2),
        maxY: Math.max(m.y1, m.y2),
      };
    case "polyline":
    case "polygon":
    case "pen":
    case "polylength":
    case "area":
      return pointsBounds(m.points);
    case "count":
      return { minX: m.x - COUNT_BOUND, minY: m.y - COUNT_BOUND, maxX: m.x + COUNT_BOUND, maxY: m.y + COUNT_BOUND };
    case "lengthdim": {
      const { a, b, ap, bp } = lengthDimPoints(m);
      return pointsBounds([a, b, ap, bp]);
    }
    case "arc":
      return pointsBounds(arcPoints(m));
    case "callout":
      // The FRAME, not the text box: a triangle frame reaches well outside the
      // text it wraps, and bounding only the text would leave the selection
      // outline cutting through the callout the user can see.
      return pointsBounds([...calloutFramePoints(m), ...m.leaders.flat()]);
  }
}

/** Centre of a markup's (unrotated) bounding box — the pivot for rotation. */
export function markupCenter(m: Markup): Point {
  const b = markupBounds(m);
  return { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 };
}

/** Ids of every markup in the same group as `id` (just `[id]` if it's ungrouped
 *  or missing). Used to expand a click/marquee selection to the whole group. */
export function groupSiblingIds(markups: readonly Markup[], id: string): string[] {
  const m = markups.find((x) => x.id === id);
  if (!m || !m.groupId) return [id];
  return markups.filter((x) => x.groupId === m.groupId).map((x) => x.id);
}

/**
 * Recompute every attached connector endpoint from its target's live bounds.
 *
 * Applied ONCE where a page's markups are read for drawing, hit-testing or
 * baking, so every consumer downstream sees resolved geometry without a resolver
 * threaded through it. Returns the input array unchanged when nothing is
 * attached, which is the case for all but a handful of markups on a real sheet.
 */
export function resolveConnectors(markups: readonly Markup[]): Markup[] {
  if (!markups.some((m) => m.endAttach && (m.type === "line" || m.type === "arrow"))) {
    return markups as Markup[];
  }
  let touched = false;
  const byId = new Map(markups.map((m) => [m.id, m]));
  const out = markups.map((m) => {
    if (!m.endAttach || (m.type !== "line" && m.type !== "arrow")) return m;
    const startT = m.endAttach[0] ? byId.get(m.endAttach[0]) : undefined;
    const endT = m.endAttach[1] ? byId.get(m.endAttach[1]) : undefined;
    if ((!startT || startT.id === m.id) && (!endT || endT.id === m.id)) return m;
    const a = { x: m.x1, y: m.y1 };
    const b = { x: m.x2, y: m.y2 };
    // Each end aims at the OTHER end, so the line meets each shape on the side
    // facing its partner rather than at a fixed corner.
    const na = startT && startT.id !== m.id ? attachAnchor(startT, b) : a;
    const nb = endT && endT.id !== m.id ? attachAnchor(endT, na) : b;
    if (na.x === a.x && na.y === a.y && nb.x === b.x && nb.y === b.y) return m;
    touched = true;
    return { ...m, x1: na.x, y1: na.y, x2: nb.x, y2: nb.y } as Markup;
  });
  return touched ? out : (markups as Markup[]);
}

/**
 * Is this group a COMPOSITE — parts joined by a leader, rather than one drawing?
 *
 * Revu's Cloud+ is a cloud and a callout grouped: in Revu you resize the cloud,
 * move the caption, and the leader follows. A tool-chest stamp (Door Tag,
 * Equipment Tag) is the opposite — one drawing whose pieces have no business
 * moving relative to each other, and the whole reason grouping was added was to
 * stop such a stamp importing as loose parts.
 *
 * Holding a `callout` is what tells them apart: a callout exists to point at
 * something, so a group containing one is parts-plus-connector by construction.
 *
 * The group is KEPT either way — it still round-trips, still lists together, and
 * still moves as a unit when you select the whole thing. What this changes is
 * that a composite's parts can be selected, moved and resized on their own,
 * which is what Revu does and what a rigid group cannot express.
 */
export function isCompositeGroup(markups: readonly Markup[], groupId: string | undefined): boolean {
  if (!groupId) return false;
  return markups.some(
    (m) =>
      m.groupId === groupId &&
      // A callout points at something by definition. An attached line has been
      // identified as the connector of a bubble-and-text composite — Revu's
      // "detail callout", which contains no callout markup at all.
      //
      // ⚠ The type check is not redundant. `endAttach` lives on the shared meta,
      // so without it a stray value on any shape would silently promote its
      // group to a composite — and this predicate drives three behaviours at
      // once (part-vs-group selection, own grips, spread-vs-scale).
      (m.type === "callout" ||
        ((m.type === "line" || m.type === "arrow") && (m.endAttach?.some(Boolean) ?? false))),
  );
}
