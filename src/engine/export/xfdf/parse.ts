import type { Markup, MarkupType, Point, PolyVertex } from "../../scene/markup";
import { TEXT_MARKUP_BY_TAG } from "../pdfAnnots";
import { parsePdfDate } from "../../pdfDate";
import { parseSpans } from "../../scene/textSpan";
import { normalizePattern } from "../../palettes/hatchSets";
import { normalizeStyle } from "../../palettes/lineStyleSets";
import {
  esc,
  LINE_END_BACK,
  mapPt,
  matrixFor,
  NO_CHIP,
  type PageSpace,
  type XfdfImportResult,
} from "./shared";
/** Reverses `measureLabelAttrs`. Absent stays absent — see that function. */
function readMeasureLabel(el: Element): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const get = (name: string) => el.getAttribute(`amed:${name}`);
  for (const name of ["tickStyle", "dimEnd", "labelColor", "labelPos", "labelComment", "labelCommentPos"]) {
    const v = get(name);
    if (v) out[name] = v;
  }
  for (const name of ["labelSize", "labelBgOpacity", "labelDx", "labelDy"]) {
    const v = get(name);
    if (v !== null && v !== "") out[name] = num(v);
  }
  for (const name of ["labelRotate", "labelGap", "showSegmentLabels", "showCentroid"]) {
    if (get(name) === "true") out[name] = true;
  }
  if (get("showTotalLabel") === "false") out.showTotalLabel = false;
  const bg = get("labelBg");
  if (bg === NO_CHIP) out.labelBg = null;
  else if (bg) out.labelBg = bg;
  return out;
}

// ── Import ───────────────────────────────────────────────────────────────────

const num = (s: string | null, fallback = 0): number => {
  const v = Number(s);
  return Number.isFinite(v) ? v : fallback;
};

/**
 * Geometry an `amed:type` may legitimately re-badge on import.
 *
 * ⚠ Deliberately a WHITELIST keyed on the element we actually parsed. A foreign
 * writer can put anything in an attribute, and trusting it blindly would let a
 * `<square amed:type="area">` become an area markup with no `points` — a markup
 * the renderer would then crash on. Only same-shape promotions are allowed.
 */
const AMED_TYPE_OK: Record<string, Set<string>> = {
  line: new Set(["length", "lengthdim"]),
  polyline: new Set(["polylength", "arc"]),
  // ⚠ `highlight` restores from `square` because a REGION highlight goes out as
  // one (item 5). A text-anchored highlight goes out as `<highlight>` and needs
  // no restoring — it is already itself.
  polygon: new Set(["area", "polylength"]),
  // ⚠⚠ KEYED ON THE BUILT MARKUP TYPE, NOT THE TAG. `<square>` builds a
  // `rectangle` and `<freetext>` builds a `text`, so keying these `square` /
  // `freetext` matched nothing and both silently came back demoted — a region
  // highlight as a rectangle, a callout as plain text. It compiled and ran.
  rectangle: new Set(["highlight"]),
  text: new Set(["callout"]),
};

/**
 * Restore the exact markup type our exporter recorded (Tier B).
 *
 * A measurement goes out as its standard geometry so foreign readers draw it;
 * `amed:type` is what tells OUR importer it was a measurement rather than a
 * plain polygon. Without this the round trip quietly demotes every takeoff.
 */
function restoreAmedType(m: Markup, el: Element, back: (p: Point) => Point): Markup {
  const want = el.getAttribute("amed:type");
  /**
   * ⚠⚠ **Restoration and FIELD recovery are two different questions**, and
   * folding them together was a real bug. The early return used to skip
   * everything below when the type had not changed — correct for a
   * `<polygon>` that is already a polygon, and wrong for a `<highlight>`,
   * which arrives already BEING a highlight and still needs its text anchor
   * read back. A text-anchored highlight round-tripped as a region one.
   */
  const restorable = !!want && want !== m.type && !!AMED_TYPE_OK[m.type]?.has(want);
  const next = (restorable ? { ...m, type: want } : m) as Markup;
  if (restorable) {
  // A polylength restored from a <polygon> was closed when it was written.
  if (want === "polylength" && m.type === "polygon") {
    (next as unknown as { closed: boolean }).closed = true;
  }
  /**
   * ⚠⚠ An arc's EXACT definition, not the flattening.
   *
   * The `<polyline>` is 64 chords so a foreign reader draws the right curve;
   * restoring from those points would give an arc whose three defining points
   * are two of the chords and a midpoint that is nearly-but-not the original.
   * Editing it afterwards would move the curve. `amed:arc` carries the six
   * numbers verbatim.
   */
  if (want === "arc") {
    const raw = (el.getAttribute("amed:arc") ?? "").split(",").map(Number);
    if (raw.length === 6 && raw.every(Number.isFinite)) {
      const [x1, y1, mx, my, x2, y2] = raw;
      Object.assign(next as unknown as Record<string, number>, { x1, y1, mx, my, x2, y2 });
      delete (next as unknown as { points?: unknown }).points;
    }
  }
  if (want === "callout") {
    const raw = el.getAttribute("amed:leaders");
    const leaders = (raw ?? "")
      .split("|")
      .map((L) => readVertices(L).map(back))
      .filter((L) => L.length > 0);
    if (leaders.length) (next as unknown as { leaders: Point[][] }).leaders = leaders;
    /**
     * ⚠⚠ **A callout at `width="0"` with NO recorded width is "outline off", not "no
     * leader"** — the PDF importer's rule (`calloutBorderOff`), which the XFDF importer
     * never had. A foreign sidecar, or one written before `amed:strokeWidth` existed,
     * carries the box's border and nothing about the leader; since 0.7.4 a callout at
     * width 0 draws NO leader, so reading that 0 literally would erase one the file's
     * author drew. It comes back at the model default, 2, as it does from a PDF.
     * ⚠ Only when the file never said: `amed:strokeWidth="0"` is an explicit zero and
     * stays one.
     * ⚠ No cloud exception here, unlike the PDF rule: nothing in XFDF tells a Cloud+
     * frame apart, and the PDF importer gives those a width of 1, which `width` carries.
     */
    const c = next as unknown as { strokeWidth: number; noStroke?: boolean };
    const recorded = el.getAttribute("amed:strokeWidth");
    if (c.strokeWidth === 0 && (recorded === null || recorded === "")) {
      c.noStroke = true;
      c.strokeWidth = 2;
    }
  }
  }
  if (next.type === "highlight") {
    /**
     * ⚠⚠ `Number(null)` is **0**, not NaN. Reading the attribute straight into
     * `Number` gave every REGION highlight `anchorX: 0` / `maxWidth: 0` on the
     * way back — and `pdfAnnots.ts`'s `isTextAnchored` tests for those keys
     * being defined, so the next PDF export would have written it as a
     * `/Highlight` with QuadPoints: a dragged box claiming a text selection,
     * through the very rule written to stop that. The absence check is the fix
     * and the reason it is spelled out.
     */
    const num6 = (k: string) => {
      const raw = el.getAttribute(k);
      if (raw === null || raw === "") return undefined;
      const v = Number(raw);
      return Number.isFinite(v) ? v : undefined;
    };
    const anchorX = num6("amed:anchorX");
    const anchorY = num6("amed:anchorY");
    const maxWidth = num6("amed:maxWidth");
    const t = next as unknown as Record<string, number | undefined>;
    if (anchorX !== undefined) t.anchorX = anchorX;
    if (anchorY !== undefined) t.anchorY = anchorY;
    if (maxWidth !== undefined) t.maxWidth = maxWidth;
  }
  return applySlope(next, el);
}

/** `amed:cutouts` → the §645/§647 rings, ignoring anything malformed. */
function applyCutouts(m: Markup, el: Element, back: (p: Point) => Point): Markup {
  if (m.type !== "area") return m;
  const raw = el.getAttribute("amed:cutouts");
  if (!raw) return m;
  const rings = raw
    .split("|")
    .map((r) => readVertices(r).map(back))
    .filter((r) => r.length >= 3);
  return rings.length ? ({ ...m, cutouts: rings } as Markup) : m;
}

/** `amed:slope` → the §966 spec, ignoring anything malformed. */
function applySlope(m: Markup, el: Element): Markup {
  const raw = el.getAttribute("amed:slope");
  if (!raw) return m;
  const [unit, value] = raw.split(":");
  if (unit !== "pitch" && unit !== "degree" && unit !== "grade") return m;
  const v = Number(value);
  if (!Number.isFinite(v)) return m;
  return { ...m, slope: { unit, value: v } } as Markup;
}

/**
 * A poly's CONTROL vertices, with §722 arc flags restored.
 *
 * ⚠⚠ `amed:poly` wins over `vertices` when present. `vertices` holds the
 * FLATTENED curve — correct for a foreign reader, wrong as a control set,
 * because rebuilding controls from a flattening gives a curve that is
 * nearly-but-not the original and moves the moment anyone edits it.
 *
 * ⚠ Absent `amed:poly` means a foreign file, or one written before §722, and
 * then `vertices` IS the control set. That fallback is the pre-§722 behaviour
 * unchanged, not an error path.
 *
 * ⚠ An index in `amed:arcs` that is out of range simply never matches, so a
 * truncated or hand-edited attribute degrades to a straight poly rather than
 * throwing on a file the user chose to open.
 */
function readPolyVertices(el: Element, back: (p: Point) => Point): PolyVertex[] {
  const sidecar = el.getAttribute("amed:poly");
  const pts = readVertices(sidecar ?? el.getAttribute("vertices")).map(back);
  // ⚠⚠ `.filter(Boolean)` BEFORE Number(), and it is not tidying: `Number("")`
  // is **0**, not NaN. Without it an absent or empty `amed:arcs` splits to
  // `[""]`, becomes `[0]`, and marks vertex 0 of EVERY foreign and pre-§722
  // poly as an arc — bending other people's files on import. Caught by the R6
  // stability test (export → import → export drifted) and by the foreign-poly
  // test below it.
  const arcs = new Set(
    (el.getAttribute("amed:arcs") ?? "")
      .split(";")
      .map((t) => t.trim())
      .filter(Boolean)
      .map(Number)
      .filter((i) => Number.isInteger(i) && i >= 0),
  );
  if (arcs.size === 0) return pts;
  return pts.map((p, i) => (arcs.has(i) ? { ...p, arc: true } : p));
}

/** "x,y;x,y" or the comma-only form some writers emit. */
function readVertices(s: string | null): Point[] {
  if (!s) return [];
  const parts = s.trim().split(/[;\s]+/).filter(Boolean);
  const out: Point[] = [];
  if (parts.length === 1) {
    const flat = parts[0].split(",").map(Number);
    for (let i = 0; i + 1 < flat.length; i += 2) out.push({ x: flat[i], y: flat[i + 1] });
    return out;
  }
  for (const p of parts) {
    const [x, y] = p.split(",").map(Number);
    if (Number.isFinite(x) && Number.isFinite(y)) out.push({ x, y });
  }
  return out;
}

const readPair = (s: string | null): Point => {
  const [x, y] = (s ?? "").split(",").map(Number);
  return { x: Number.isFinite(x) ? x : 0, y: Number.isFinite(y) ? y : 0 };
};

/** Reverse of `dashesFor` — recover our line style from the dash array. */
function lineStyleFrom(el: Element): Markup["lineStyle"] {
  const amed = el.getAttribute("amed:lineStyle");
  if (amed) return amed as Markup["lineStyle"];
  if ((el.getAttribute("style") ?? "").includes("dash")) return "dashed";
  return "solid";
}

/** Shared style/meta, reversing `commonAttrs` + `amedAttrs`. */
function readCommon(el: Element, id: string) {
  const flags = (el.getAttribute("flags") ?? "").split(",").map((s) => s.trim());
  const fill = el.getAttribute("interior-color");
  const created = parsePdfDate(el.getAttribute("creationdate") ?? el.getAttribute("date"));
  const width = num(el.getAttribute("width"), 2);
  const noStroke = el.getAttribute("amed:noStroke") === "true" || width === 0;
  /* ⚠⚠ `num(null, 2)` is **0**, not 2 — `Number(null)` and `Number("")` are both 0 and both
     finite, so the fallback never fired and every outline-off markup came back at width 0.
     The absence is tested for, not left to `num`. Absent → `width`, which is what a file
     that never recorded the real width has always given. */
  const hidden = el.getAttribute("amed:strokeWidth");
  const hiddenWidth = hidden === null || hidden === "" ? null : num(hidden, width);
  return {
    id,
    page: num(el.getAttribute("page"), 0),
    layerId: el.getAttribute("amed:layerId") || null,
    author: el.getAttribute("title") ?? "",
    subject: el.getAttribute("subject") ?? "",
    createdAt: created ?? Date.now(),
    strokeColor: el.getAttribute("color") ?? "#ff3b30",
    strokeWidth: noStroke ? (hiddenWidth ?? width) : width,
    strokeOpacity: num(el.getAttribute("opacity"), 1),
    fillColor: fill || null,
    fillOpacity: num(el.getAttribute("amed:fillOpacity"), 0.2),
    lineStyle: lineStyleFrom(el),
    ...(noStroke ? { noStroke: true } : {}),
    ...(el.getAttribute("amed:dashScale") ? { dashScale: num(el.getAttribute("amed:dashScale"), 1) } : {}),
    ...(el.getAttribute("amed:blend") === "multiply" ? { blend: "multiply" as const } : {}),
    ...(() => {
      const raw = el.getAttribute("amed:custom");
      if (!raw) return {};
      try {
        const v: unknown = JSON.parse(raw);
        // ⚠ A plain object of strings, or nothing. An array or a nested value
        // would put a shape on the model that `MarkupMeta.custom` does not
        // declare, and no whitelist downstream would catch it.
        if (!v || typeof v !== "object" || Array.isArray(v)) return {};
        const out: Record<string, string> = {};
        for (const [k, val] of Object.entries(v)) if (typeof val === "string") out[k] = val;
        return Object.keys(out).length ? { custom: out } : {};
      } catch {
        // ⚠ Same rule as the thread below: a malformed attribute loses the
        // column values, not the markup.
        return {};
      }
    })(),
    ...(() => {
      const raw = el.getAttribute("amed:replies");
      if (!raw) return {};
      try {
        const v: unknown = JSON.parse(raw);
        // ⚠ An empty array must not become `replies: []` — absent and empty are
        // different, and a markup that never had a thread must not gain one.
        return Array.isArray(v) && v.length ? { replies: v as Markup["replies"] } : {};
      } catch {
        // ⚠ A malformed attribute loses the thread, not the markup. Throwing
        // here would fail the whole import over one annotation's metadata.
        return {};
      }
    })(),
    ...(() => {
      const raw = el.getAttribute("amed:dashArray");
      if (!raw) return {};
      const d = raw.trim().split(/\s+/).map(Number).filter((n) => Number.isFinite(n));
      // ⚠ An empty or junk value must not become `dashArray: []` — that is
      // truthy-length-zero and would read as "solid" rather than "not set".
      return d.length && d.some((n) => n > 0) ? { dashArray: d } : {};
    })(),
    ...(el.getAttribute("amed:leaderColor") ? { leaderColor: el.getAttribute("amed:leaderColor")! } : {}),
    ...(el.getAttribute("amed:status") ? { status: el.getAttribute("amed:status")! } : {}),
    ...(el.getAttribute("amed:groupId") ? { groupId: el.getAttribute("amed:groupId")! } : {}),
    ...(el.getAttribute("amed:checked") === "true" ? { checked: true } : {}),
    ...(el.getAttribute("amed:comments") ? { comments: el.getAttribute("amed:comments")! } : {}),
    ...(el.getAttribute("amed:depth") ? { depth: num(el.getAttribute("amed:depth")) } : {}),
    ...(el.getAttribute("amed:riseDrop") ? { riseDrop: num(el.getAttribute("amed:riseDrop")) } : {}),
    ...(el.getAttribute("amed:hatch") ? { hatch: el.getAttribute("amed:hatch") as never } : {}),
    ...(el.getAttribute("amed:hatchScale") ? { hatchScale: num(el.getAttribute("amed:hatchScale")) } : {}),
    ...customHatchAttr(el.getAttribute("amed:customHatch")),
    ...customLineAttr(el.getAttribute("amed:customLine")),
    // ⚠ `offset` is read with `!== null`, not truthiness: "0" is the common
    // value for an imported dimension and would be dropped by a falsy check,
    // putting the field back to undefined and failing the type it belongs to.
    ...(el.getAttribute("amed:offset") !== null
      ? { offset: num(el.getAttribute("amed:offset")) }
      : {}),
    ...(el.getAttribute("amed:manual") === "true" ? { manual: true } : {}),
    ...(el.getAttribute("amed:manualText")
      ? { manualText: el.getAttribute("amed:manualText") }
      : {}),
    ...(el.getAttribute("amed:rotation") ? { rotation: num(el.getAttribute("amed:rotation")) } : {}),
    // ⚠ See `amedAttrs` — an ellipse's rotation lives in `angle`.
    ...(el.getAttribute("amed:angle") ? { angle: num(el.getAttribute("amed:angle")) } : {}),
    ...(flags.includes("locked") ? { locked: true } : {}),
    ...(flags.includes("hidden") ? { hidden: true } : {}),
    // Conformance item 6. Nothing is emitted for a non-measurement, so this
    // contributes nothing to those types rather than needing its own gate.
    ...readMeasureLabel(el),
    // ⚠⚠ The eight that reached the XML zero times — see `amedAttrs`. Read the
    // same way as everything above: absent stays absent, so a file that never
    // carried the property does not gain a value from being opened.
    ...(el.getAttribute("amed:vAlign") ? { vAlign: el.getAttribute("amed:vAlign")! } : {}),
    ...(el.getAttribute("amed:boxed") === "true" ? { boxed: true } : {}),
    ...(el.getAttribute("amed:closed") !== null ? { closed: el.getAttribute("amed:closed") === "true" } : {}),
    ...(el.getAttribute("amed:measureAs") ? { measureAs: el.getAttribute("amed:measureAs")! } : {}),
    ...(el.getAttribute("amed:leaderEnd") ? { leaderEnd: el.getAttribute("amed:leaderEnd")! } : {}),
    ...(el.getAttribute("amed:frameShape") ? { frameShape: el.getAttribute("amed:frameShape")! } : {}),
    ...readFrameInset(el),
    ...readAttach(el, "amed:leaderAttach", "leaderAttach"),
    ...readAttach(el, "amed:endAttach", "endAttach"),
  };
}

/** `amed:frameInset` → the four fractions, or nothing when it is absent or malformed. */
function readFrameInset(el: Element): Record<string, unknown> {
  const raw = el.getAttribute("amed:frameInset");
  if (!raw) return {};
  const v = raw.split(",").map(Number);
  if (v.length !== 4 || !v.every(Number.isFinite)) return {};
  return { frameInset: { left: v[0], bottom: v[1], right: v[2], top: v[3] } };
}

/**
 * An attachment list, with its holes.
 *
 * ⚠ An empty slot means "this end is attached to nothing" and is a REAL entry —
 * `["abc", null]` is a line bound at one end only. Filtering the empties would
 * shift the second entry into the first slot and bind the wrong end.
 */
function readAttach(el: Element, attrName: string, field: string): Record<string, unknown> {
  const raw = el.getAttribute(attrName);
  if (raw === null) return {};
  return { [field]: raw.split(",").map((x) => (x === "" ? null : x)) };
}

const textOf = (el: Element, tag: string): string =>
  el.getElementsByTagName(tag)[0]?.textContent ?? "";

/**
 * Parse an XFDF sidecar into markups. `newId` supplies ids for annotations with
 * no `name` (R4 says ours always carry one; foreign files may not).
 */
export function parseXfdf(
  xml: string,
  opts: { pageSpace?: PageSpace; newId?: () => string; parser?: { parseFromString(s: string, t: string): Document } } = {},
): XfdfImportResult {
  const parser = opts.parser ?? new (globalThis as { DOMParser: new () => DOMParser }).DOMParser();
  const doc = parser.parseFromString(xml, "application/xml");
  const annots = doc.getElementsByTagName("annots")[0];
  const markups: Markup[] = [];
  const skippedBy = new Map<string, number>();
  const foreign: string[] = [];
  let auto = 0;
  const nextId = opts.newId ?? (() => `xfdf-${++auto}`);
  if (!annots) return { markups, skipped: [], foreign };

  for (const el of Array.from(annots.children ?? [])) {
    const tag = el.tagName.replace(/^.*:/, "");
    const id = el.getAttribute("name") || nextId();
    const c = readCommon(el, id);
    const mat = matrixFor(c.page, opts.pageSpace, true);
    const back = (p: Point): Point => mapPt(mat, p);
    const rect = (el.getAttribute("rect") ?? "").split(",").map(Number);
    /**
     * `fringe` — XFDF's `/RD`: how far `rect` is inflated past the real box.
     *
     * ⚠⚠ Read here because a callout's `rect` encloses its LEADER, so without
     * this the text box is the whole callout area — measured on `BB_test.pdf`,
     * a 35×27 pt box came back 107×68 and 51 pt to the left. The PDF importer
     * has undone `/RD` all along; this is the same undo for the same reason,
     * and it is why the writer now emits `fringe`.
     */
    const fr = (el.getAttribute("fringe") ?? "").split(",").map(Number);
    const inset = fr.length === 4 && fr.every(Number.isFinite) ? fr : [0, 0, 0, 0];
    const boxOf = () => {
      const a = back({ x: (rect[0] ?? 0) + inset[0], y: (rect[1] ?? 0) + inset[1] });
      const b = back({ x: (rect[2] ?? 0) - inset[2], y: (rect[3] ?? 0) - inset[3] });
      return {
        x: Math.min(a.x, b.x),
        y: Math.min(a.y, b.y),
        width: Math.abs(b.x - a.x),
        height: Math.abs(b.y - a.y),
      };
    };
    // `amed:type` disambiguates the several markups that share one XFDF element.
    const declared = el.getAttribute("amed:type") as MarkupType | null;

    let m: Markup | null = null;
    switch (tag) {
      case "square":
        m = { ...c, type: "rectangle", ...boxOf() } as Markup;
        break;
      /**
       * ⚠⚠ A TEXT-ANCHORED highlight, which we now emit (item 5) and therefore
       * have to read. Without this case it was vaulted as foreign — preserved,
       * but not editable, and reported as something we do not understand when
       * we had just written it ourselves.
       *
       * ⚠ The box comes from `rect`, not from `coords`. The quads are what a
       * text-markup reader draws; our model is a box plus the anchor that locks
       * an endpoint edit to the text run, and `restoreAmedType` puts the anchor
       * back from `amed:`.
       */
      /**
       * §1426-1432 — the four text markups share one model type, and the TAG
       * carries which one it is.
       *
       * ⚠⚠ These three tags were previously unhandled, so a Revu file's
       * underlines, strikeouts and squigglies fell through to the default and
       * were reported as unmodellable. They now round-trip.
       *
       * ⚠ `textStyle` is only set for the three non-default tags: writing
       * `textStyle: "highlight"` explicitly would make every re-exported
       * highlight differ byte-wise from one this app has never touched, for no
       * behavioural gain.
       */
      case "highlight":
      case "underline":
      case "strikeout":
      case "squiggly": {
        // ⚠ Keyed on the lower-cased TAG. Capitalising back to a subtype name
        // breaks on `StrikeOut` — see `TEXT_MARKUP_BY_TAG`.
        const style = TEXT_MARKUP_BY_TAG[tag] ?? "highlight";
        m = {
          ...c,
          type: "highlight",
          ...(style === "highlight" ? {} : { textStyle: style }),
          ...boxOf(),
        } as Markup;
        break;
      }
      case "circle": {
        const b = boxOf();
        m = {
          ...c,
          type: "ellipse",
          cx: b.x + b.width / 2,
          cy: b.y + b.height / 2,
          rx: b.width / 2,
          ry: b.height / 2,
          angle: 0,
        } as Markup;
        break;
      }
      case "line": {
        const a = back(readPair(el.getAttribute("start")));
        const b = back(readPair(el.getAttribute("end")));
        const headed = declared === "arrow" || (el.getAttribute("tail") ?? "None") !== "None";
        if (headed) {
          const tail = el.getAttribute("tail") ?? "ClosedArrow";
          m = {
            ...c,
            type: "arrow",
            x1: a.x, y1: a.y, x2: b.x, y2: b.y,
            arrowHead: (LINE_END_BACK[tail] ?? "arrow") as Markup["arrowHead"],
            ...(el.getAttribute("amed:waypoints")
              ? { waypoints: readVertices(el.getAttribute("amed:waypoints")).map(back) }
              : {}),
            ...(el.getAttribute("amed:branches")
              ? {
                  branches: (el.getAttribute("amed:branches") ?? "")
                    .split("|")
                    .filter(Boolean)
                    .map((br) => readVertices(br).map(back)),
                }
              : {}),
          } as Markup;
        } else {
          m = { ...c, type: "line", x1: a.x, y1: a.y, x2: b.x, y2: b.y } as Markup;
        }
        break;
      }
      /**
       * §722. `amed:poly` wins over `vertices` when present: `vertices` is the
       * FLATTENED curve (right for foreign readers, wrong as a control set),
       * and `amed:poly` is what this markup actually is.
       *
       * ⚠ Absent `amed:poly` means a foreign file or a pre-§722 one, and then
       * `vertices` IS the control set — which is why the fallback is the old
       * behaviour unchanged rather than an error.
       */
      case "polyline":
      case "polygon":
        m = {
          ...c,
          type: tag === "polyline" ? "polyline" : "polygon",
          points: readPolyVertices(el, back),
        } as Markup;
        break;
      case "ink": {
        const gestures = Array.from(el.getElementsByTagName("gesture"));
        const pts = gestures.flatMap((g) => readVertices(g.textContent).map(back));
        m = { ...c, type: "pen", points: pts } as Markup;
        break;
      }
      case "freetext": {
        const da = textOf(el, "defaultappearance");
        const size = Number(/([\d.]+)\s+Tf/.exec(da)?.[1]);
        const q = num(el.getAttribute("justification"), 0);
        m = {
          ...c,
          type: "text",
          ...boxOf(),
          content: textOf(el, "contents"),
          fontFamily: el.getAttribute("amed:fontFamily") || "Helvetica",
          fontSize: Number.isFinite(size) && size > 0 ? size : 12,
          textColor: el.getAttribute("amed:textColor") || "#111111",
          bold: /Bold/.test(da),
          italic: /Oblique|Italic/.test(da),
          underline: el.getAttribute("amed:underline") === "true",
          align: q === 1 ? "center" : q === 2 ? "right" : "left",
          lineHeight: num(el.getAttribute("amed:lineHeight"), 1.2),
          ...(el.getAttribute("amed:autoSize") === "false" ? { autoSize: false } : {}),
          // ⚠ Fitted to the `<contents>` just read, which win — see `parseSpans`.
          ...(() => {
            const sp = parseSpans(el.getAttribute("amed:spans"), textOf(el, "contents"));
            return sp ? { spans: sp } : {};
          })(),
        } as Markup;
        break;
      }
      case "text":
        m = {
          ...c,
          type: "note",
          ...boxOf(),
          content: textOf(el, "contents"),
          ...(el.getAttribute("open") === "yes" ? { expanded: true } : {}),
        } as Markup;
        break;
      case "stamp": {
        // Tier C first: our markers say what they are in `amed:type`, and a
        // count in particular is a POINT, not a box — reading it as an image
        // would put a stamp where a tally mark belongs and lose the quantity.
        const kind = el.getAttribute("amed:type");
        const box = boxOf();
        if (kind === "count") {
          const style = el.getAttribute("amed:countStyle");
          const sw = Number(el.getAttribute("amed:symbolWidth"));
          const sh = Number(el.getAttribute("amed:symbolHeight"));
          m = {
            ...c,
            type: "count",
            // The centre of the exported rect is where the marker was.
            x: box.x + box.width / 2,
            y: box.y + box.height / 2,
            ...(style ? { countStyle: style } : {}),
            ...(el.getAttribute("amed:symbolSrc") ? { symbolSrc: el.getAttribute("amed:symbolSrc") } : {}),
            ...(Number.isFinite(sw) && sw > 0 ? { symbolWidth: sw } : {}),
            ...(Number.isFinite(sh) && sh > 0 ? { symbolHeight: sh } : {}),
          } as Markup;
          break;
        }
        if (kind === "symbol") {
          const symbolId = el.getAttribute("amed:symbolId");
          // Without an id there is no glyph to draw; fall through so it is
          // reported and vaulted rather than becoming a blank box.
          if (symbolId) {
            const label = el.getAttribute("amed:label");
            m = { ...c, type: "symbol", ...box, symbolId, ...(label ? { label } : {}) } as Markup;
            break;
          }
        }
        if (kind === "flag") {
          const label = el.getAttribute("amed:label");
          m = { ...c, type: "flag", ...box, ...(label ? { label } : {}) } as Markup;
          break;
        }
        if (kind === "redaction") {
          const overlayText = el.getAttribute("amed:overlayText");
          const coveredText = el.getAttribute("amed:coveredText");
          m = {
            ...c,
            type: "redaction",
            ...box,
            ...(overlayText ? { overlayText } : {}),
            ...(coveredText ? { coveredText } : {}),
          } as Markup;
          break;
        }
        const src = el.getAttribute("amed:src");
        // Only OUR stamps carry an image. A foreign stamp has no src we can
        // render, so it is reported rather than faked — and now also kept in the
        // passthrough vault, so declining to draw it no longer means deleting it.
        if (src) m = { ...c, type: "image", ...box, src } as Markup;
        break;
      }
    }

    if (m) {
      markups.push(applyCutouts(restoreAmedType(m, el, back), el, back));
    } else {
      skippedBy.set(tag, (skippedBy.get(tag) ?? 0) + 1);
      // R5: keep what we couldn't model, so exporting doesn't delete it. The
      // element is serialized rather than referenced because the DOM it came
      // from is not kept alive past this call.
      const raw = serializeElement(el);
      if (raw) foreign.push(raw);
    }
  }

  return {
    markups,
    skipped: [...skippedBy].map(([tag, count]) => ({ tag, count })),
    foreign,
  };
}

/**
 * An element back to XML text.
 *
 * `XMLSerializer` where there is one (the browser, and the tests' parser), and a
 * hand-rolled walk otherwise — the vault must not depend on a DOM API that a
 * headless caller might lack, because the failure mode is silent data loss
 * rather than an error.
 */
function serializeElement(el: Element): string | null {
  const S = (globalThis as { XMLSerializer?: new () => XMLSerializer }).XMLSerializer;
  if (S) {
    try {
      return new S().serializeToString(el);
    } catch {
      /* fall through to the manual walk */
    }
  }
  try {
    const attrs = Array.from(el.attributes ?? [])
      .map((a) => ` ${a.name}="${esc(a.value)}"`)
      .join("");
    const kids = Array.from(el.childNodes ?? [])
      .map((k) =>
        k.nodeType === 1
          ? serializeElement(k as Element) ?? ""
          : k.nodeType === 3
            ? esc(k.nodeValue ?? "")
            : "",
      )
      .join("");
    return kids ? `<${el.tagName}${attrs}>${kids}</${el.tagName}>` : `<${el.tagName}${attrs}/>`;
  } catch {
    return null;
  }
}

/** §796 — `amed:customHatch` decoded and RE-VALIDATED, or nothing: a broken value loses the field, never the markup. */
function customHatchAttr(raw: string | null): { customHatch?: ReturnType<typeof normalizePattern> & object } {
  if (!raw) return {};
  try {
    const p = normalizePattern(JSON.parse(raw));
    return p ? { customHatch: p } : {};
  } catch {
    return {};
  }
}

/** §725 — `amed:customLine` decoded and RE-VALIDATED, or nothing. */
function customLineAttr(raw: string | null): { customLine?: NonNullable<ReturnType<typeof normalizeStyle>> } {
  if (!raw) return {};
  try {
    const st = normalizeStyle(JSON.parse(raw));
    return st ? { customLine: st } : {};
  } catch {
    return {};
  }
}
