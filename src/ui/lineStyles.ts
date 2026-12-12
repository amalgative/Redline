import { LINE_STYLES, type LineStyle } from "../engine/scene/markup";

/**
 * **The line-style picker's labels — the one place they are written.**
 *
 * ⚠⚠ Typed `Record<LineStyle, string>`, so adding a style to `LINE_STYLES` and
 * forgetting its label is a COMPILE ERROR rather than a control that renders an
 * option with no text. That is the whole reason this file exists: three UI files
 * each carried their own array, a search for `LINE_STYLE_OPTS` found two of
 * them, and nothing connected any of them to the type.
 */
const LABELS: Record<LineStyle, string> = {
  solid: "Solid",
  dashed: "Dashed",
  dotted: "Dotted",
  dashdot: "Dash-dot",
  longdash: "Long dash",
  longdashdot: "Long dash-dot",
  dashdash: "Long-short",
  cloud: "Revision cloud",
};

export interface LineStyleOption {
  value: LineStyle;
  label: string;
}

/** Every style, in `LINE_STYLES` order — what a markup's own picker offers. */
export const LINE_STYLE_OPTS: LineStyleOption[] = LINE_STYLES.map((value) => ({
  value,
  label: LABELS[value],
}));

/**
 * The styles a TOOL DEFAULT may be set to — **all of them, since 2026-08-20.**
 *
 * ⚠⚠ **THIS USED TO EXCLUDE `cloud`, AND NOBODY HAD WRITTEN DOWN WHY.**
 * `SettingsPanel.tsx`'s copy of the list ran to seven entries where the other
 * two ran to eight, so a style the schema accepts (`lineStyle:
 * LineStyleSchema`, and that enum includes `cloud`) could not be chosen as a
 * default. Three UI copies is exactly how that survives: the difference was the
 * length of an array nobody was comparing.
 *
 * ✅ **The owner's call, taken once the exclusion was visible rather than
 * implicit:** allow it. A saved settings file with `lineStyle: "cloud"` already
 * parsed — it simply could not be produced through the UI — and a revision cloud
 * is a common enough default in AEC to be worth offering.
 *
 * ⚠ Kept as its own export rather than collapsed into {@link LINE_STYLE_OPTS}.
 * The two lists answer different questions — *what may a markup be* and *what
 * may a tool DEFAULT to* — and they were the same by coincidence, not by
 * identity. Aliasing them would mean the next divergence has nowhere to be
 * expressed except by re-declaring a list, which is what this file exists to
 * prevent.
 */
export const TOOL_DEFAULT_LINE_STYLE_OPTS: LineStyleOption[] = LINE_STYLE_OPTS;
