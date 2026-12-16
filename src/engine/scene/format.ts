import type { Markup } from "./markup";

/**
 * Format Painter — capture the *appearance* of one markup and paint it onto
 * others (Bluebeam's Format Painter). We copy style + text-formatting keys, but
 * never geometry, metadata, layer, or per-instance label positioning
 * (labelDx/labelDy/labelComment/…) — those describe *where* a single markup sits,
 * not how it looks. Only keys the SOURCE actually carries are captured, and
 * text-only keys are dropped when the TARGET isn't a text markup.
 */

/** Shared appearance keys (present on every markup via MarkupStyle). */
const STYLE_KEYS = [
  "strokeColor",
  "strokeWidth",
  "strokeOpacity",
  "fillColor",
  "fillOpacity",
  "lineStyle",
  "dashScale",
  "dashArray",
  "customLine",
  "hatch",
  "hatchScale",
  "customHatch",
  "noStroke",
  "arrowHead",
  "leaderColor",
  "labelSize",
  "tickStyle",
  "dimEnd",
  "labelColor",
  "labelBg",
  "labelBgOpacity",
  "labelPos",
] as const;

/** Text-formatting keys (text / callout markups only). */
const TEXT_KEYS = [
  "fontFamily",
  "fontSize",
  "textColor",
  "bold",
  "italic",
  "underline",
  "align",
  "lineHeight",
] as const;

const TEXT_KEY_SET = new Set<string>(TEXT_KEYS);

/** A captured appearance (opaque bag of style/text props). */
export type MarkupFormat = Record<string, unknown>;

const isTextMarkup = (m: Markup) => m.type === "text" || m.type === "callout";

/** Capture the paintable appearance of a markup (only keys it actually has). */
export function pickFormat(m: Markup): MarkupFormat {
  const src = m as unknown as Record<string, unknown>;
  const out: MarkupFormat = {};
  const keys: readonly string[] = isTextMarkup(m) ? [...STYLE_KEYS, ...TEXT_KEYS] : STYLE_KEYS;
  for (const k of keys) {
    if (k in src && src[k] !== undefined) out[k] = src[k];
  }
  return out;
}

/**
 * Paint a captured format onto a markup (new object). Text keys are skipped on
 * non-text targets so a rectangle never grows a stray fontSize.
 *
 * ⚠⚠ **PAINTING TEXT FORMAT CLEARS THE TARGET'S `spans`, ON PURPOSE.** Per-run
 * overrides MASK the box style (`scene/textSpan.ts`), so painting a font onto a
 * box whose runs each name their own font would change nothing the user can see
 * — a control that reads as broken. Format Painter is an explicit "make this
 * look like that", the source's own runs are not copied, and the whole thing is
 * one undoable `ModifyMarkupsCommand`, so the styling is recoverable rather than
 * lost. ⚠ Only when the format actually carries text keys: painting a
 * rectangle's stroke onto a text box must not flatten its typography.
 */
export function applyFormat(m: Markup, fmt: MarkupFormat): Markup {
  const isText = isTextMarkup(m);
  const out: Record<string, unknown> = { ...(m as unknown as Record<string, unknown>) };
  let paintedText = false;
  for (const [k, v] of Object.entries(fmt)) {
    if (!isText && TEXT_KEY_SET.has(k)) continue;
    if (TEXT_KEY_SET.has(k)) paintedText = true;
    out[k] = v;
  }
  if ("lineStyle" in fmt || "customLine" in fmt || "dashArray" in fmt) {
    if ("customLine" in fmt) {
      delete out.dashArray;
    } else if ("dashArray" in fmt) {
      delete out.customLine;
    } else {
      delete out.customLine;
      delete out.dashArray;
    }
  }
  if ("fillColor" in fmt || "hatch" in fmt || "customHatch" in fmt) {
    if ("customHatch" in fmt) {
      delete out.hatch;
    } else if ("hatch" in fmt) {
      delete out.customHatch;
    } else {
      delete out.hatch;
      delete out.customHatch;
      if (!("hatchScale" in fmt)) delete out.hatchScale;
    }
  }
  if (isText && paintedText) delete out.spans;
  return out as unknown as Markup;
}
