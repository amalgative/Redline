import { test } from "node:test";
import assert from "node:assert/strict";
import { drawMarkup } from "./MarkupRenderer.ts";
import type { Markup } from "../scene/markup.ts";

/**
 * **Everything the canvas draws must scale with the zoom.**
 *
 * ⚠⚠ **This defect class has now bitten four times**, and every one was found by
 * hand, months apart:
 *
 * 1. three arrowhead floors applied in screen pixels (`arrowHead.ts`'s header —
 *    *"a floor applied in SCREEN pixels on the canvas cannot agree with a floor
 *    applied in POINTS in the bake at any zoom but one"*);
 * 2. the dimension end DOT at a fixed 3 screen pixels while every terminator
 *    beside it scaled;
 * 3. the dimension witness-line overshoot at a fixed `4` screen pixels — and the
 *    bake had none at all, so a dimension had extension tails on screen and none
 *    in the file (2026-08-05);
 * 4. `cloudRadius`'s nominal, caught when the bake was written.
 *
 * A constant in screen pixels is a *shrinking* mark as you zoom in and a growing
 * one as you zoom out, and — the expensive half — it can never be matched by the
 * bake, which has no zoom. It looks right at exactly one zoom level, usually the
 * one it was eyeballed at.
 *
 * ⚠ **The oracle needs no bake and no PDF.** Draw the same markup at scale 1 and
 * at scale 2 and every geometric number must double. Anything that stays put is
 * a screen-space constant, named by the operation and argument that produced it.
 * That is a far cheaper question than "does the canvas agree with the file", and
 * it catches the cause rather than the symptom.
 */

/**
 * Which arguments of each 2D-context call are GEOMETRY, and so must scale.
 *
 * ⚠ An explicit table rather than "every number", because several arguments
 * legitimately do not scale: `arc`'s two angles, `ellipse`'s rotation and
 * angles, and the string argument of `fillText`. Treating an angle as geometry
 * would report every arc and every rounded corner as a defect.
 */
const GEOMETRIC: Record<string, "all" | number[]> = {
  moveTo: "all",
  lineTo: "all",
  rect: "all",
  fillRect: "all",
  strokeRect: "all",
  clearRect: "all",
  bezierCurveTo: "all",
  quadraticCurveTo: "all",
  arcTo: "all",
  translate: "all",
  /** x, y, radius — NOT startAngle/endAngle/anticlockwise. */
  arc: [0, 1, 2],
  /** x, y, radiusX, radiusY — NOT rotation or the angles. */
  ellipse: [0, 1, 2, 3],
  /** The string is argument 0. */
  fillText: [1, 2],
  strokeText: [1, 2],
};


/**
 * Values that legitimately do NOT scale, each with the reason it is device
 * space rather than drawing space.
 *
 * ⚠⚠ An exemption is a claim, and this repo has audited twelve allow-lists and
 * found eight wrong. So both entries are checked below: each must still FIRE
 * (a dead exemption reads exactly like a live one) and each must still be the
 * shape its reason describes.
 *
 * ⚠ The test is not "does it look like chrome" — it is **does the bake draw
 * it**. Anything the bake draws is ink and must scale, because a PDF has no
 * zoom for a constant to be constant against.
 */
const EXEMPT: { match: (key: string, sample: string) => boolean; reason: string }[] = [
  {
    match: (key, sample) => sample === "count" && /stroke\.lineWidth/.test(key),
    reason:
      "the count marker's contrast RING. `exportPdf.ts` draws a plain filled disc with no border, " +
      "so the ring never becomes ink — it exists to keep the mark visible against the sheet, which is " +
      "a device-space job. The disc itself IS ink and does scale (COUNT_MARKER_RADIUS).",
  },
  {
    match: (key) => /fillText\[2\]/.test(key),
    reason:
      "the half-pixel glyph-row nudge in `measureLabel.ts`, applied only in yDown (canvas) mode and " +
      "explicitly NOT in the PDF — its own comment says so. It aligns text rows to the device pixel " +
      "grid, which is the one thing that should be constant in device pixels. Residual is exactly 0.5.",
  },
];

const exemptFor = (key: string, sample: string) => EXEMPT.find((e) => e.match(key, sample));

interface Call { op: string; args: unknown[]; lineWidth: number; font: string }

/**
 * A recording 2D context.
 *
 * ⚠ `measureText` is font-sensitive, copied from `tools/bake-audit/probe-canvas.ts`
 * for the reason recorded there: a constant width collapses every wrap, centre
 * and chip-width branch to one answer, which would silently disable exactly the
 * text geometry this file is trying to measure.
 *
 * ⚠⚠ `translate`, `rotate`, `scale` and `setTransform` are RECORDED AND REFUSED
 * — see the assertion below. A markup that transformed the context would make
 * every later coordinate relative to it, and a screen-pixel constant could hide
 * behind that. The samples are all unrotated, so nothing should transform.
 */
function recorder(): { calls: Call[]; ctx: CanvasRenderingContext2D } {
  const calls: Call[] = [];
  const state: Record<string, unknown> = { font: "12px Helvetica", lineWidth: 1 };
  const target: Record<string, unknown> = {
    measureText(s: string) {
      const px = parseFloat(String(state.font).match(/(\d+(?:\.\d+)?)px/)?.[1] ?? "12");
      return { width: s.length * px * 0.5, actualBoundingBoxAscent: px * 0.7, actualBoundingBoxDescent: px * 0.2 };
    },
    createLinearGradient: () => ({ addColorStop() {} }),
    createPattern: () => null,
    getLineDash: () => (state.__dash as number[]) ?? [],
    setLineDash(d: number[]) { state.__dash = d; },
    canvas: { width: 4000, height: 4000 },
  };
  const proxy = new Proxy(target, {
    get(t, k: string) {
      if (k in t) return (t as Record<string, unknown>)[k];
      if (k in state) return state[k];
      return (...args: unknown[]) => {
        calls.push({ op: k, args, lineWidth: state.lineWidth as number, font: String(state.font) });
      };
    },
    set(_t, k: string, v) { state[k] = v; return true; },
  });
  return { calls, ctx: proxy as unknown as CanvasRenderingContext2D };
}

const PAGE_H = 1000;
const vp = (scale: number) => ({ scale, offsetX: 0, offsetY: 0 }) as never;

/** Draw one markup at a zoom and return the call log. */
function drawAt(m: Markup, scale: number, opts?: Record<string, unknown>): Call[] {
  const { calls, ctx } = recorder();
  drawMarkup(ctx, m, vp(scale), PAGE_H, opts as never);
  return calls;
}

const BASE = {
  page: 0, layerId: null, strokeColor: "#ff0000", strokeWidth: 2, strokeOpacity: 1,
  fillColor: "#00ff00", fillOpacity: 0.4, lineStyle: "solid" as const,
  author: "t", createdAt: 0, subject: "t",
};
const TEXT = {
  content: "Hello world", fontFamily: "Helvetica", fontSize: 12, textColor: "#000000",
  bold: false, italic: false, underline: false, align: "left" as const, lineHeight: 1.2,
};
const P = (...xy: number[]) => {
  const out: { x: number; y: number }[] = [];
  for (let i = 0; i < xy.length; i += 2) out.push({ x: xy[i], y: xy[i + 1] });
  return out;
};

/**
 * One sample per drawable type.
 *
 * ⚠ All UNROTATED. `drawMarkup` transforms the context for a rotated markup, and
 * a coordinate emitted after `ctx.translate` is relative to it — so a rotated
 * sample would make every later number look like it failed to scale. Rotation is
 * therefore out of scope here and named rather than silently absent.
 */
const SAMPLES: Record<string, Markup> = {
  rectangle: { ...BASE, id: "r", type: "rectangle", x: 100, y: 100, width: 80, height: 40 },
  ellipse: { ...BASE, id: "e", type: "ellipse", cx: 200, cy: 200, rx: 40, ry: 25 },
  line: { ...BASE, id: "l", type: "line", x1: 50, y1: 50, x2: 250, y2: 120 },
  arrow: { ...BASE, id: "a", type: "arrow", x1: 50, y1: 300, x2: 260, y2: 300 },
  polyline: { ...BASE, id: "pl", type: "polyline", points: P(40, 40, 120, 90, 200, 40) },
  polygon: { ...BASE, id: "pg", type: "polygon", points: P(40, 400, 140, 400, 90, 480) },
  pen: { ...BASE, id: "pen", type: "pen", points: P(10, 10, 40, 60, 90, 20, 140, 70) },
  text: { ...BASE, ...TEXT, id: "t", type: "text", x: 60, y: 600, width: 160, height: 40 },
  note: { ...BASE, id: "n", type: "note", x: 300, y: 300, width: 22, height: 22, content: "hi" },
  count: { ...BASE, id: "c", type: "count", x: 400, y: 400 },
  length: { ...BASE, id: "len", type: "length", points: P(60, 700, 300, 700) },
  polylength: { ...BASE, id: "plen", type: "polylength", points: P(60, 750, 200, 780, 320, 750) },
  area: { ...BASE, id: "ar", type: "area", points: P(400, 600, 520, 600, 460, 700) },
  lengthdim: { ...BASE, id: "ld", type: "lengthdim", x1: 60, y1: 850, x2: 320, y2: 850, offset: 20 },
  callout: {
    ...BASE, ...TEXT, id: "co", type: "callout", x: 400, y: 100, width: 120, height: 40,
    leaders: [P(300, 60, 400, 110)],
  },
  /**
   * ⚠⚠ **This sample used to carry `content: "F"` and the renderer reads
   * `label`** — so the caption branch (`if (m.label && w > 10)`) never ran and
   * the flag's font size was never in the log. The type says `label`; the sample
   * said `content`; nothing objected, because an extra property on a markup is
   * not an error and a branch that does not run emits no numbers to check.
   * A sample that exercises less than its name suggests is the same vacuity as
   * an exemption for a file the scan never reads.
   */
  flag: { ...BASE, id: "f", type: "flag", x: 600, y: 300, width: 90, height: 18, label: "F" },
  /**
   * ⚠⚠ **A SMALL flag, and the size is the assertion.** `flagLabelSize` floors
   * at 9, so the floor only engages below ~12.5 units of tab height — the sample
   * above is 18 and sails over it at both zooms. This one is 10, so a floor
   * applied in the wrong space shows up as a caption that goes 9 → 14 instead of
   * 9 → 18. That is exactly the defect found on 2026-08-19, and with only the
   * tall sample the oracle watched it happen and said nothing.
   */
  flagSmall: { ...BASE, id: "fs", type: "flag", x: 600, y: 340, width: 90, height: 10, label: "F" },
  highlight: { ...BASE, id: "h", type: "highlight", x: 600, y: 500, width: 120, height: 16 },
  /**
   * ⚠⚠ **Four types the renderer draws and this table had NO sample for at
   * all** — added 2026-08-19. `arc`, `image`, `redaction` and `symbol` each have
   * a `case` in `drawMarkup` and had never been through this oracle, so the
   * class it exists to catch had never been asked about them.
   *
   * ⚠ Found by counting `case "…"` labels against the keys here. A sample table
   * is an allow-list wearing different clothes: what it omits is invisible, and
   * nothing else in the suite compares the two lists.
   */
  arc: { ...BASE, id: "arcm", type: "arc", x1: 260, y1: 500, x2: 360, y2: 500, mx: 310, my: 545 },
  redaction: { ...BASE, id: "red", type: "redaction", x: 200, y: 250, width: 90, height: 30, overlayText: "REDACTED" },
  symbol: { ...BASE, id: "sym", type: "symbol", symbolId: "keynote", x: 700, y: 200, width: 44, height: 52, label: "1" },
  /**
   * ⚠⚠ **A STYLED count — `count` above only ever drew the default disc.**
   * `countStyle` selects a stroked glyph on a separate branch
   * (`drawCountGlyph`), and its line width was `Math.max(1.5, strokeWidth)` with
   * no `vp.scale` while the radius beside it was scaled: the checkmark grew and
   * the line drawing it did not. One sample per TYPE is not one sample per
   * BRANCH, and the branches here are chosen by a property the sample omitted.
   */
  countStyled: { ...BASE, id: "cs", type: "count", x: 430, y: 430, countStyle: "checkmark" },
} as unknown as Record<string, Markup>;

/** Terminators drawn only when `dimEnd` asks for them — each needs its own pass. */
const DIM_ENDS = ["arrow", "tick", "dot", "tickarrow", "tickdash"] as const;

test("⚠ the recorder is not vacuous — every sample really draws something", () => {
  // A sample that threw, or drew nothing, would pass every scaling check below
  // by having no numbers to compare.
  for (const [name, m] of Object.entries(SAMPLES)) {
    const calls = drawAt(m, 1, { measureLabel: "4'-5\"" });
    assert.ok(calls.length >= 2, `${name} produced ${calls.length} context calls`);
    const geo = calls.filter((c) => c.op in GEOMETRIC);
    assert.ok(geo.length >= 1, `${name} emitted no geometry at all`);
  }
});

test("⚠ nothing transforms the context — a transform would hide a screen-space constant", () => {
  // Every coordinate after `ctx.translate`/`rotate`/`scale` is relative to it,
  // so a constant could ride inside one and still look like it scaled. The
  // samples are unrotated; if this ever fires, the sample gained a rotation or
  // the renderer gained a transform, and the oracle below needs rethinking.
  for (const [name, m] of Object.entries(SAMPLES)) {
    const bad = drawAt(m, 1, { measureLabel: "4'-5\"" })
      .filter((c) => ["translate", "rotate", "scale", "setTransform", "transform"].includes(c.op));
    assert.deepEqual(bad.map((c) => c.op), [], `${name} transformed the context: ${bad.map((c) => c.op).join(", ")}`);
  }
});

/** Every geometric number in the log, tagged by where it came from. */
function geometry(calls: Call[]): { key: string; v: number }[] {
  const out: { key: string; v: number }[] = [];
  calls.forEach((c, i) => {
    const spec = GEOMETRIC[c.op];
    if (spec) {
      const idx = spec === "all" ? c.args.map((_, k) => k) : spec;
      for (const k of idx) {
        const v = c.args[k];
        if (typeof v === "number" && Number.isFinite(v)) out.push({ key: `#${i} ${c.op}[${k}]`, v });
      }
    }
    /**
     * The stroke width and the font size are geometry too — a hairline that
     * stays one device pixel at every zoom is the same defect wearing a
     * different hat.
     *
     * ⚠⚠ **Attributed only to the ops that CONSUME them**, which is the mistake
     * the first draft made: it read `font` on every `stroke` and `fill`, and the
     * recorder's default `12px Helvetica` never moves — so it reported a
     * screen-space font on nine markup types that draw no text at all. Nine
     * confident false rows, from one line. `tools/bake-audit/probe-canvas.ts`
     * records the same lesson about the same context.
     */
    /**
     * ⚠⚠ **`strokeRect` STROKES, and this only listed `stroke`.** The redaction
     * warning border is a `strokeRect` whose `lineWidth` is `Math.max(2,
     * strokeWidth)` with no `vp.scale` — a screen-space constant that this
     * oracle could not see, because the width was never attributed to any op.
     * Found 2026-08-19 while adding the four missing samples. A canvas op that
     * consumes `lineWidth` and is not named here is a blind spot the shape of
     * that op.
     */
    if (c.op === "stroke" || c.op === "strokeText" || c.op === "strokeRect") {
      out.push({ key: `#${i} ${c.op}.lineWidth`, v: c.lineWidth });
    }
    if (c.op === "fillText" || c.op === "strokeText") {
      const px = parseFloat(c.font.match(/(\d+(?:\.\d+)?)px/)?.[1] ?? "NaN");
      if (Number.isFinite(px)) out.push({ key: `#${i} ${c.op}.fontPx`, v: px });
    }
  });
  return out;
}

test("⚠⚠ EVERY geometric number doubles when the zoom doubles", () => {
  /**
   * The oracle. At `offsetX/offsetY = 0` the transform is `screen = canonical ×
   * scale`, so doubling the zoom must double every coordinate, radius, width and
   * font size. A value that comes back unchanged is expressed in screen pixels.
   *
   * ⚠ Near-zero values are skipped: a coordinate that happens to be 0 doubles to
   * 0 and says nothing, and dividing by it says nonsense.
   */
  const failures: string[] = [];
  for (const [name, m] of Object.entries(SAMPLES)) {
    const one = geometry(drawAt(m, 1, { measureLabel: "4'-5\"" }));
    const two = geometry(drawAt(m, 2, { measureLabel: "4'-5\"" }));
    if (one.length !== two.length) {
      failures.push(`${name}: ${one.length} geometric values at 1×, ${two.length} at 2× — the draw took a different path`);
      continue;
    }
    for (let i = 0; i < one.length; i++) {
      if (Math.abs(one[i].v) < 1e-6) continue;
      const ratio = two[i].v / one[i].v;
      if (Math.abs(ratio - 2) > 1e-6 && !exemptFor(one[i].key, name)) {
        failures.push(`${name} ${one[i].key}: ${one[i].v} → ${two[i].v} (×${ratio.toFixed(4)}, expected ×2)`);
      }
    }
  }
  assert.deepEqual(
    failures.slice(0, 25),
    [],
    `these do not scale with the zoom — a constant in SCREEN PIXELS cannot be matched by the bake:\n  ${failures.slice(0, 25).join("\n  ")}`,
  );
});

test("⚠⚠ …including every dimension TERMINATOR, which is where three of the four hid", () => {
  /**
   * `dimEnd` selects the terminator, so the default pass above only ever
   * exercises the arrow. The dot was a fixed 3 screen pixels, the witness
   * overshoot a fixed 4, and the arrowhead floors were three more — every one of
   * them on this code path.
   */
  const failures: string[] = [];
  for (const end of DIM_ENDS) {
    const m = { ...SAMPLES.lengthdim, dimEnd: end } as Markup;
    const one = geometry(drawAt(m, 1, { measureLabel: "4'-5\"" }));
    const two = geometry(drawAt(m, 2, { measureLabel: "4'-5\"" }));
    assert.equal(one.length, two.length, `dimEnd=${end} drew a different shape at 2×`);
    assert.ok(one.length > 4, `dimEnd=${end} drew almost nothing — this check is vacuous`);
    for (let i = 0; i < one.length; i++) {
      if (Math.abs(one[i].v) < 1e-6) continue;
      const ratio = two[i].v / one[i].v;
      if (Math.abs(ratio - 2) > 1e-6 && !exemptFor(one[i].key, "lengthdim")) {
        failures.push(`dimEnd=${end} ${one[i].key}: ${one[i].v} → ${two[i].v} (×${ratio.toFixed(4)})`);
      }
    }
  }
  assert.deepEqual(failures.slice(0, 20), [], `terminator geometry that does not scale:\n  ${failures.slice(0, 20).join("\n  ")}`);
});

test("⚠ the check would actually FAIL on a screen-pixel constant — proven, not assumed", () => {
  /**
   * ⚠⚠ Mutation test. Every assertion above passes if `geometry()` silently
   * returns nothing, or if the ratio arithmetic is wrong — so the oracle is run
   * against a log that CONTAINS a screen-space constant and must reject it.
   *
   * This is the shape the witness overshoot had: a coordinate offset by a fixed
   * `4` that does not move when the zoom does.
   */
  const fake = (scale: number): Call[] => [
    { op: "moveTo", args: [10 * scale, 20 * scale], lineWidth: scale, font: `${12 * scale}px H` },
    // ⚠ The defect: `+ 4` in screen pixels, not `+ 4 * scale`.
    { op: "lineTo", args: [10 * scale + 4, 20 * scale], lineWidth: scale, font: `${12 * scale}px H` },
  ];
  const one = geometry(fake(1));
  const two = geometry(fake(2));
  const offenders = one
    .map((o, i) => ({ key: o.key, ratio: two[i].v / o.v }))
    .filter((r) => Math.abs(r.ratio - 2) > 1e-6);
  assert.equal(offenders.length, 1, `the oracle found ${offenders.length} offenders in a log with exactly one`);
  assert.match(offenders[0].key, /lineTo\[0\]/, "it caught the wrong argument");
});

test("⚠ every EXEMPT entry still FIRES, and is still the shape its reason claims", () => {
  /**
   * The allow-list discipline. A dead exemption reads exactly like a live one,
   * and a reason nobody re-checks becomes folklore — twelve of this repo's
   * allow-lists were audited and eight were wrong.
   */
  const fired = new Set<number>();
  for (const [name, m] of Object.entries(SAMPLES)) {
    const one = geometry(drawAt(m, 1, { measureLabel: "4'-5\"" }));
    const two = geometry(drawAt(m, 2, { measureLabel: "4'-5\"" }));
    for (let i = 0; i < Math.min(one.length, two.length); i++) {
      if (Math.abs(one[i].v) < 1e-6) continue;
      if (Math.abs(two[i].v / one[i].v - 2) <= 1e-6) continue;
      const idx = EXEMPT.findIndex((e) => e.match(one[i].key, name));
      assert.notEqual(idx, -1, `unexempted and unscaled: ${name} ${one[i].key}`);
      fired.add(idx);
      // ⚠ The glyph nudge's reason names an exact residual — check it, or the
      // exemption would silently cover a real drift that happened to land on
      // the same operation.
      if (/fillText\[2\]/.test(one[i].key)) {
        assert.equal(
          two[i].v - one[i].v * 2, -0.5,
          `the fillText nudge is ${two[i].v - one[i].v * 2}, not the documented half pixel — this exemption is covering something else`,
        );
      }
    }
  }
  const dead = EXEMPT.map((e, i) => (fired.has(i) ? null : e.reason)).filter(Boolean);
  assert.deepEqual(dead, [], `these exemptions no longer fire — delete them:\n  ${dead.join("\n  ")}`);
});
