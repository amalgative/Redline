/**
 * Recover the PATH geometry from an annotation's appearance stream.
 *
 * ## Why this exists
 *
 * Some of what Revu draws is described nowhere in the annotation dictionary.
 * The page-1 callout in `BB_test.pdf` is the case that drove this: its
 * dictionary says `/Shape /Triangle`, which names the frame but gives no
 * geometry, and the triangle's three vertices exist only in the `/AP`.
 *
 * {@link apRaster} solves the same class of problem by rasterizing — right for a
 * Stamp, whose artwork we could never model. It is the wrong trade here: a
 * callout is a shape we CAN model, and freezing it into a bitmap would cost the
 * user a callout they can still edit. Reading the path back keeps it vector.
 *
 * ## What it understands
 *
 * The path-construction operators (`m` `l` `c` `v` `y` `re` `h`) under a `q`/`Q`
 * transform stack, and nothing else. Text, colour and clipping are stepped over
 * as opaque tokens. Beziers contribute their true extrema, not their control
 * points — an ellipse's control points sit well outside the curve, so using them
 * would report a frame noticeably larger than the one on screen.
 *
 * ## Its relationship to `edit/contentScan.ts`
 *
 * That module walks content streams too, and deliberately stays separate. It
 * scans a PAGE in order to rewrite it, so a mis-parsed inline image there
 * corrupts a document — which is why it is as strict as it is. This one reads an
 * appearance to measure it; the worst a mis-parse can do is report the wrong
 * bounds for a frame. Same shape of problem, different stakes, and merging them
 * would drag the cautious path into a job that doesn't need it.
 */

export interface Bounds {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** A 2×3 PDF matrix [a b c d e f]. */
type Mat = [number, number, number, number, number, number];

interface Pt {
  x: number;
  y: number;
}

const IDENTITY: Mat = [1, 0, 0, 1, 0, 0];

const mul = (m: Mat, n: Mat): Mat => [
  m[0] * n[0] + m[1] * n[2],
  m[0] * n[1] + m[1] * n[3],
  m[2] * n[0] + m[3] * n[2],
  m[2] * n[1] + m[3] * n[3],
  m[4] * n[0] + m[5] * n[2] + n[4],
  m[4] * n[1] + m[5] * n[3] + n[5],
];

const isWhite = (c: number) => c === 0 || c === 9 || c === 10 || c === 12 || c === 13 || c === 32;
const isDelim = (c: number) =>
  c === 0x28 || c === 0x29 || c === 0x3c || c === 0x3e || c === 0x5b ||
  c === 0x5d || c === 0x7b || c === 0x7d || c === 0x2f || c === 0x25;

/** Roots of at²+bt+c in the open interval (0,1) — where a cubic turns. */
function turningPoints(p0: number, p1: number, p2: number, p3: number): number[] {
  const a = -p0 + 3 * p1 - 3 * p2 + p3;
  const b = 2 * (p0 - 2 * p1 + p2);
  const c = -p0 + p1;
  const out: number[] = [];
  const keep = (t: number) => {
    if (t > 0 && t < 1) out.push(t);
  };
  if (Math.abs(a) < 1e-12) {
    if (Math.abs(b) > 1e-12) keep(-c / b);
    return out;
  }
  const disc = b * b - 4 * a * c;
  if (disc < 0) return out;
  const r = Math.sqrt(disc);
  keep((-b + r) / (2 * a));
  keep((-b - r) / (2 * a));
  return out;
}

const cubicAt = (t: number, p0: number, p1: number, p2: number, p3: number): number => {
  const u = 1 - t;
  return u * u * u * p0 + 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t * p3;
};

/** Accumulates points into a growing box. */
class Box {
  x0 = Infinity;
  y0 = Infinity;
  x1 = -Infinity;
  y1 = -Infinity;
  add(x: number, y: number) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (x < this.x0) this.x0 = x;
    if (y < this.y0) this.y0 = y;
    if (x > this.x1) this.x1 = x;
    if (y > this.y1) this.y1 = y;
  }
  get empty() {
    return !Number.isFinite(this.x0);
  }
  get value(): Bounds | null {
    return this.empty ? null : { x0: this.x0, y0: this.y0, x1: this.x1, y1: this.y1 };
  }
}

/**
 * The bounds of every CLOSED subpath in an appearance stream, or null when it
 * has none.
 *
 * Closed-ness is the whole discriminator, and it is not arbitrary: a callout's
 * frame is a closed figure (`h`, or an `re`), while its leader is an open
 * polyline that is only ever stroked. Taking the bounds of the whole stream
 * instead would include the leader, which reaches far outside the frame — on the
 * fixture, 34pt beyond its left edge.
 */
export function closedSubpathBounds(data: Uint8Array): Bounds | null {
  const box = new Box();

  // Graphics state: the current transform, and the q/Q stack behind it.
  let ctm: Mat = IDENTITY;
  const stack: Mat[] = [];

  // Path state. A path object holds SEVERAL subpaths — `m … m …` — and a fill
  // closes every one of them, so they are kept as a list rather than one
  // running subpath. Collapsing them would silently drop all but the last, which
  // for a two-part frame is most of the frame.
  let nums: number[] = [];
  let cur: { x: number; y: number } | null = null;
  let start: { x: number; y: number } | null = null;
  interface Sub { pts: { x: number; y: number }[]; closed: boolean }
  let subs: Sub[] = [];
  const tip = (): Sub | undefined => subs[subs.length - 1];

  const dev = (x: number, y: number) => ({
    x: ctm[0] * x + ctm[2] * y + ctm[4],
    y: ctm[1] * x + ctm[3] * y + ctm[5],
  });

  /** End the path object: every CLOSED subpath contributes its points. */
  const endPath = (closeAll: boolean) => {
    for (const s of subs) {
      if (!closeAll && !s.closed) continue;
      for (const p of s.pts) box.add(p.x, p.y);
    }
    subs = [];
    cur = null;
    start = null;
  };

  /** A cubic whose control points are ALREADY in device space. `v` and `y` are
   *  the same curve with one control point doubled up, so they route here too. */
  const curve = (c1: Pt, c2: Pt, p3: Pt) => {
    if (!cur) return;
    const p0 = cur;
    const s = tip();
    if (!s) return;
    s.pts.push(p3);
    // The curve can bulge past both endpoints, so its own extrema are what bound
    // it. Using the control points instead would over-report: on an ellipse they
    // sit outside the curve on every quadrant.
    for (const t of [
      ...turningPoints(p0.x, c1.x, c2.x, p3.x),
      ...turningPoints(p0.y, c1.y, c2.y, p3.y),
    ]) {
      s.pts.push({
        x: cubicAt(t, p0.x, c1.x, c2.x, p3.x),
        y: cubicAt(t, p0.y, c1.y, c2.y, p3.y),
      });
    }
    cur = p3;
  };

  let i = 0;
  const n = data.length;

  while (i < n) {
    const c = data[i];

    if (isWhite(c)) { i++; continue; }

    // Comment to end of line.
    if (c === 0x25) {
      while (i < n && data[i] !== 10 && data[i] !== 13) i++;
      continue;
    }

    // Literal string — skipped whole. Its bytes are text, not operators, and
    // parsing them would invent paths out of a caption.
    if (c === 0x28) {
      let depth = 1;
      i++;
      while (i < n && depth > 0) {
        const b = data[i];
        if (b === 0x5c) { i += 2; continue; }
        if (b === 0x28) depth++;
        else if (b === 0x29) depth--;
        i++;
      }
      continue;
    }

    // Hex string, or a `<<` dictionary opener.
    if (c === 0x3c) {
      if (data[i + 1] === 0x3c) { i += 2; continue; }
      while (i < n && data[i] !== 0x3e) i++;
      i++;
      continue;
    }

    // Name token — `/Fm0 Do`, `/Helv 12 Tf`. Never a path operand.
    if (c === 0x2f) {
      i++;
      while (i < n && !isWhite(data[i]) && !isDelim(data[i])) i++;
      continue;
    }

    if (c === 0x5b || c === 0x5d || c === 0x3e || c === 0x7b || c === 0x7d) { i++; continue; }

    const from = i;
    while (i < n && !isWhite(data[i]) && !isDelim(data[i])) i++;
    if (i === from) { i++; continue; }
    const tok = String.fromCharCode(...data.subarray(from, i));

    if (/^[-+.\d]/.test(tok)) {
      const v = parseFloat(tok);
      if (Number.isFinite(v)) nums.push(v);
      continue;
    }

    switch (tok) {
      case "q":
        stack.push(ctm);
        break;
      case "Q":
        ctm = stack.pop() ?? IDENTITY;
        break;
      case "cm":
        if (nums.length >= 6) ctm = mul(nums.slice(-6) as Mat, ctm);
        break;

      case "m": {
        if (nums.length >= 2) {
          const p = dev(nums[nums.length - 2], nums[nums.length - 1]);
          cur = p;
          start = p;
          subs.push({ pts: [p], closed: false });
        }
        break;
      }
      case "l": {
        const s = tip();
        if (nums.length >= 2 && cur && s) {
          const p = dev(nums[nums.length - 2], nums[nums.length - 1]);
          s.pts.push(p);
          cur = p;
        }
        break;
      }
      case "c":
        if (nums.length >= 6) {
          const [x1, y1, x2, y2, x3, y3] = nums.slice(-6);
          curve(dev(x1, y1), dev(x2, y2), dev(x3, y3));
        }
        break;
      case "v":
        // The first control point is the current point (PDF 8.5.2.2).
        if (nums.length >= 4 && cur) {
          const [x2, y2, x3, y3] = nums.slice(-4);
          curve(cur, dev(x2, y2), dev(x3, y3));
        }
        break;
      case "y":
        // The second control point is the final point.
        if (nums.length >= 4) {
          const [x1, y1, x3, y3] = nums.slice(-4);
          const p3 = dev(x3, y3);
          curve(dev(x1, y1), p3, p3);
        }
        break;
      case "re": {
        // A rectangle is a complete, already-closed subpath in one operator.
        if (nums.length >= 4) {
          const [x, y, w, h] = nums.slice(-4);
          const pts = ([[x, y], [x + w, y], [x + w, y + h], [x, y + h]] as const).map(
            ([px, py]) => dev(px, py),
          );
          subs.push({ pts, closed: true });
          // `re` leaves the current point at its origin (PDF 8.5.2.1).
          cur = pts[0];
          start = pts[0];
        }
        break;
      }
      case "h": {
        const s = tip();
        if (s && start) {
          s.pts.push(start);
          s.closed = true;
          cur = start;
        }
        break;
      }

      // Painting operators that close implicitly: `s` is `h S`, and a fill
      // closes EVERY open subpath before filling it (PDF 8.5.3.3).
      case "s":
        { const s = tip(); if (s && start) { s.pts.push(start); s.closed = true; } }
        endPath(false);
        break;
      case "f":
      case "F":
      case "f*":
      case "b":
      case "b*":
      case "B":
      case "B*":
        endPath(true);
        break;

      // `S` and `n` end the path without closing it — anything still open was a
      // leader or a loose stroke and contributes nothing.
      case "S":
      case "n":
        endPath(false);
        break;

      case "BI": {
        // Inline image: everything between ID and EI is arbitrary bytes.
        const idAt = findToken(data, i, 0x49, 0x44);
        if (idAt < 0) { i = n; break; }
        let j = idAt + 2;
        if (isWhite(data[j])) j++;
        const eiAt = findToken(data, j, 0x45, 0x49);
        i = eiAt < 0 ? n : eiAt + 2;
        break;
      }
      default:
        break;
    }
    nums = [];
  }

  return box.value;
}

/** Index of a whitespace-delimited two-byte token at or after `from`. */
function findToken(data: Uint8Array, from: number, a: number, b: number): number {
  for (let i = from; i < data.length - 1; i++) {
    if (data[i] === a && data[i + 1] === b) {
      const before = i === 0 || isWhite(data[i - 1]) || isDelim(data[i - 1]);
      const after = i + 2 >= data.length || isWhite(data[i + 2]) || isDelim(data[i + 2]);
      if (before && after) return i;
    }
  }
  return -1;
}
