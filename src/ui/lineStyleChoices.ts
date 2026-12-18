import type { LineStyle } from "../engine/scene/markup";
import { normalizeStyle, type CustomLineStyle, type LineStyleSet } from "../engine/palettes/lineStyleSets";
import { LINE_STYLABLE, normalizeLineStylableType } from "../engine/palettes/lineStylePath";
import { LINE_STYLE_OPTS, TOOL_DEFAULT_LINE_STYLE_OPTS } from "./lineStyles";

/**
 * The Style dropdown's entries — §725's *"After a new line style is created, it will appear in
 * the Style lists in the linestyles menu."* Pure, so the list a user sees is unit-tested.
 *
 * ⚠⚠ Each entry carries the PATCH it applies. A built-in sets `lineStyle` and CLEARS both
 * `dashArray` and `customLine` — either would otherwise keep winning and the dropdown would
 * draw nothing new. A custom one sets the SNAPSHOT (the owner's "Copied into each markup") and
 * clears `dashArray`; `lineStyle` stays as the fallback for anything that cannot draw it.
 * ⚠ Custom styles are offered only where they DRAW (`LINE_STYLABLE`, including measurements
 * and arrows after normalizing tool aliases). On other types the list is the built-ins alone.
 * ⚠ A style not in YOUR palette is listed as "… (kept in this markup)", never as Solid.
 */
export interface LineStyleChoice {
  value: string;
  label: string;
  patch: { lineStyle?: LineStyle; dashArray: undefined; customLine: CustomLineStyle | undefined };
}

const same = (a: CustomLineStyle, b: CustomLineStyle): boolean => JSON.stringify(a) === JSON.stringify(b);

export function lineStyleChoices(
  shape: { lineStyle: LineStyle; customLine?: unknown },
  types: readonly string[],
  sets: readonly LineStyleSet[],
  opts?: { forDefault?: boolean },
): LineStyleChoice[] {
  const builtins = opts?.forDefault ? TOOL_DEFAULT_LINE_STYLE_OPTS : LINE_STYLE_OPTS;
  const out: LineStyleChoice[] = builtins.map(({ value, label }) => ({
    value,
    label,
    patch: { lineStyle: value, dashArray: undefined, customLine: undefined },
  }));
  const stylable = types.length > 0 && types.every((t) => LINE_STYLABLE.has(normalizeLineStylableType(t)));
  if (!stylable) return out;
  for (const set of sets) {
    for (const st of set.styles) {
      out.push({ value: `custom:${set.id}/${st.id}`, label: `${st.name} — ${set.name}`, patch: { dashArray: undefined, customLine: st } });
    }
  }
  const mine = shape.customLine === undefined ? null : normalizeStyle(shape.customLine);
  if (mine && !out.some((c) => c.patch.customLine && same(c.patch.customLine, mine))) {
    out.push({ value: "custom:kept", label: `${mine.name} (kept in this markup)`, patch: { dashArray: undefined, customLine: mine } });
  }
  return out;
}

/** Which entry the dropdown shows: the custom style if the markup draws one, else its named style. */
export function lineStyleChoiceValue(
  shape: { lineStyle: LineStyle; customLine?: unknown },
  types: readonly string[],
  sets: readonly LineStyleSet[],
): string {
  const mine = shape.customLine === undefined ? null : normalizeStyle(shape.customLine);
  if (mine && types.length > 0 && types.every((t) => LINE_STYLABLE.has(normalizeLineStylableType(t)))) {
    const hit = lineStyleChoices(shape, types, sets).find((c) => c.patch.customLine && same(c.patch.customLine, mine));
    return hit?.value ?? "custom:kept";
  }
  return shape.lineStyle;
}
