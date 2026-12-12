/**
 * PROBE (not a test) — the CANVAS half of the canvas-vs-bake sweep.
 *
 * Same oracle, other side: draw the same markup twice varying one style
 * property, and record every 2D-context call. An identical recording means the
 * canvas did not read that property either — so the bake ignoring it is
 * "inapplicable", not a divergence.
 *
 * ⚠ The recording context is a stub, and a stub that returns the wrong thing
 * produces confident nonsense (this file's own HANDOFF lesson). So:
 *   - `measureText` returns a width derived from the string AND the current
 *     font, because wrapping and centring both depend on it — a constant would
 *     silently disable every text-metric branch.
 *   - property WRITES are recorded as well as calls: `fillStyle`,
 *     `globalAlpha`, `font`, `lineWidth` and `setLineDash` are where most of
 *     the style actually lands.
 *   - the determinism check below must pass, or nothing here is trustworthy.
 */
import { drawMarkup } from "../../src/engine/render/MarkupRenderer.ts";
import type { Markup } from "../../src/engine/scene/markup.ts";

// ⚠ The real shape: { scale, offsetX, offsetY }. The first stub used
// { scale, tx, ty }, so pdfToScreen returned NaN and EVERY draw call recorded
// null coordinates — which would have reported every geometry-affecting
// property as unread. Caught by eyeballing one recording, not by any assertion.
/**
 * ⚠ `imageFor` in `MarkupRenderer` constructs an `Image()` to decode a data URL,
 * and node has no such global — the `image` case threw before this existed. The
 * stub never fires `onload`, so `imageFor` returns undefined and the renderer
 * takes its **placeholder** branch. That is the honest thing for this sweep to
 * measure: it asks which STYLE properties reach the drawing, and the pixels of a
 * decoded raster are not one of them. ⚠ It does mean the loaded-image branch
 * (`ctx.drawImage` + `strokeOpacity`) is NOT swept — named here rather than
 * silently missing, per the README's "not covered" list.
 */
class StubImage {
  src = "";
  width = 1;
  height = 1;
  complete = false;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
}
(globalThis as unknown as { Image: unknown }).Image ??= StubImage;

const VP = { scale: 1, offsetX: 0, offsetY: 0 } as never;
const PAGE_H = 300;

function recorder(raw = false): { log: string[]; ctx: CanvasRenderingContext2D } {
  const log: string[] = [];
  const num = (v: unknown) => (typeof v === "number" ? +v.toFixed(4) : v);
  const state: Record<string, unknown> = { font: "12px Helvetica" };
  const target: Record<string, unknown> = {
    measureText(s: string) {
      // ⚠ Font-sensitive on purpose. A constant width would make every wrap,
      // centre and chip-width branch collapse to the same answer, and the sweep
      // would report `align`/`fontSize`/`fontFamily` as unread when they are.
      const px = parseFloat(String(state.font).match(/(\d+(?:\.\d+)?)px/)?.[1] ?? "12");
      const mono = /Courier|mono/i.test(String(state.font)) ? 0.6 : 0.5;
      return { width: s.length * px * mono, actualBoundingBoxAscent: px * 0.7, actualBoundingBoxDescent: px * 0.2 };
    },
    createLinearGradient: () => ({ addColorStop() {} }),
    createPattern: () => null,
    getLineDash: () => (state.__dash as number[]) ?? [],
    setLineDash(d: number[]) {
      // ⚠ Not logged, for the same reason as any other assignment — it is
      // attributed to the stroke ops that consume it.
      state.__dash = d;
    },
    canvas: { width: 800, height: 600 },
  };
  // ⚠⚠ **State is recorded WHERE IT IS CONSUMED, not where it is set** — and
  // only the state the op in question actually uses.
  //
  // Recording every assignment produced four false rows that stood in this
  // file's own findings for several commits. `MarkupRenderer.drawMarkup` sets
  // `ctx.lineWidth` and calls `applyLineDash` in its PREAMBLE, unconditionally,
  // for every markup — so varying `strokeWidth` or `lineStyle` moved the
  // recording even for `count` (a filled disc that never strokes) and for an
  // unboxed `text` (glyphs only). The sweep read that as "the canvas honours it
  // and the bake does not", which is exactly backwards: nothing was honouring
  // it, because nothing stroked.
  //
  // A `fill` consumes `fillStyle` and `globalAlpha`; a `stroke` consumes
  // `strokeStyle`, `lineWidth`, the dash and `globalAlpha`; `fillText` consumes
  // `font` and `fillStyle`. Attributing each op only what it reads makes the
  // comparison say what it claims to say.
  const CONSUMES: Record<string, string[]> = {
    stroke: ["strokeStyle", "lineWidth", "__dash", "globalAlpha", "lineJoin", "lineCap"],
    strokeRect: ["strokeStyle", "lineWidth", "__dash", "globalAlpha", "lineJoin", "lineCap"],
    strokeText: ["strokeStyle", "lineWidth", "globalAlpha", "font"],
    fill: ["fillStyle", "globalAlpha"],
    fillRect: ["fillStyle", "globalAlpha"],
    fillText: ["fillStyle", "globalAlpha", "font", "textAlign", "textBaseline"],
    drawImage: ["globalAlpha"],
  };
  const proxy = new Proxy(target, {
    get(t, k: string) {
      if (k in t) return (t as Record<string, unknown>)[k];
      if (k in state) return state[k];
      return (...args: unknown[]) => {
        // ⚠ `raw` mode logs the ARGUMENTS of every call, state attribution off —
        // `drawBox` needs the coordinates, and the consumed-state suffix would
        // put stroke widths and alphas into the number list.
        if (raw) { log.push(`${k}(${JSON.stringify(args.map(num))})`); return; }
        const used = CONSUMES[k];
        const ctxState = used
          ? " {" + used.map((n) => `${n}=${JSON.stringify(num(state[n]))}`).join(",") + "}"
          : "";
        log.push(`${k}(${JSON.stringify(args.map(num))})${ctxState}`);
      };
    },
    set(_t, k: string, v) {
      // ⚠ Assignments update the state and are NOT logged. See above: a logged
      // assignment is a property the canvas touched, not one it used.
      state[k] = v;
      return true;
    },
  });
  return { log, ctx: proxy as unknown as CanvasRenderingContext2D };
}

/**
 * The bounding box of every coordinate the renderer hands the context, in
 * CANONICAL space.
 *
 * ⚠ The sweep answers "did this path READ the property". It cannot answer "did
 * the two paths agree on the ANSWER" — a property both sides honour can still be
 * honoured differently, and placement is the family that has bitten twice (a
 * stamp label that moved on commit, a rotated redaction that covered the wrong
 * content). A box is a crude oracle and a decisive one: it needs no per-op
 * pairing, and a shape drawn in the wrong PLACE or at the wrong SIZE cannot hide
 * from it.
 *
 * The recorder runs at `scale: 1, offset: 0`, so screen→canonical is just the
 * y-flip about `PAGE_H`.
 */
function drawBox(m: Markup, opts?: Record<string, unknown>): { minX: number; minY: number; maxX: number; maxY: number } | null {
  const { log, ctx } = recorder(true);
  try {
    drawMarkup(ctx, m, VP, PAGE_H, opts as never);
  } catch {
    return null;
  }
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const line of log) {
    // ⚠ Only ops that take x,y PAIRS. `lineWidth`, `globalAlpha` and the like
    // are numbers that are not positions, and folding them in would produce a
    // box that grows with the stroke width.
    const m2 = /^(moveTo|lineTo|rect|fillRect|strokeRect|arc|ellipse|quadraticCurveTo|bezierCurveTo|fillText|strokeText|drawImage)\((.*)\)/.exec(line);
    if (!m2) continue;
    const nums = (JSON.parse(m2[2]) as unknown[]).filter((v): v is number => typeof v === "number");
    // ⚠⚠ **`rect` and friends take (x, y, W, H), not two points.** Reading them
    // as point pairs turns a 120×80 box at (50,50) into points (50,50) and
    // (120,80) — a box of the wrong size in the wrong place, for every
    // box-shaped type at once. `arc` is (cx, cy, r, …), so it is expanded from
    // its centre and radius rather than paired.
    const pts: [number, number][] = [];
    if (/^(rect|fillRect|strokeRect|drawImage)$/.test(m2[1])) {
      const [x, y, w, h] = m2[1] === "drawImage" ? nums.slice(-4) : nums;
      if ([x, y, w, h].every(Number.isFinite)) { pts.push([x, y], [x + w, y + h]); }
    } else if (m2[1] === "arc") {
      const [cx, cy, r] = nums;
      if ([cx, cy, r].every(Number.isFinite)) { pts.push([cx - r, cy - r], [cx + r, cy + r]); }
    } else if (m2[1] === "ellipse") {
      // (cx, cy, rx, ry, rotation, start, end) — its own convention again.
      const [cx, cy, rx, ry] = nums;
      if ([cx, cy, rx, ry].every(Number.isFinite)) { pts.push([cx - rx, cy - ry], [cx + rx, cy + ry]); }
    } else {
      for (let i = 0; i + 1 < nums.length; i += 2) pts.push([nums[i], nums[i + 1]]);
    }
    for (const [px, py] of pts) {
      const x = px;
      const y = PAGE_H - py;
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    }
  }
  return Number.isFinite(minX) ? { minX, minY, maxX, maxY } : null;
}

function draw(m: Markup, opts?: Record<string, unknown>): string {
  const { log, ctx } = recorder();
  try {
    drawMarkup(ctx, m, VP, PAGE_H, opts as never);
  } catch (e) {
    return `THREW: ${(e as Error).message}`;
  }
  return log.join("\n");
}

export { draw, drawBox, PAGE_H };
