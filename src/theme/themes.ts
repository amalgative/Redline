/**
 * Theme engine. A theme is a small set of color tokens applied at runtime as CSS
 * custom properties on :root (which tokens.css and the dockview var bindings both
 * read). Presets ship built-in; "custom" stores user-edited colors in settings.
 */
export interface ThemeColors {
  bgApp: string;
  bgPanel: string;
  bgElev: string;
  border: string;
  text: string;
  textDim: string;
  accent: string;
  selection: string;
  grip: string;
  danger: string;
}

export type ThemePreset = "dark" | "light" | "oled";

export const THEME_PRESETS: Record<ThemePreset, ThemeColors> = {
  dark: {
    bgApp: "#0f1013",
    bgPanel: "#16181d",
    bgElev: "#1c1f26",
    border: "#2a2e37",
    text: "#e6e8ec",
    textDim: "#9aa0ab",
    accent: "#00a2ff",
    selection: "#00a2ff",
    grip: "#00a2ff",
    danger: "#ff5c5c",
  },
  /**
   * ⚠⚠ **The accent and danger here are DARKER than the obvious iOS-blue/red, and that
   * is deliberate — `themeContrast.test.ts` fails if they are lightened back.**
   *
   * Measured 2026-09-19: `#0a84ff` reached only **3.05:1** against `bgElev` and
   * `#d92d20` only **4.04:1**, both under WCAG AA's 4.5:1 for normal text. That is not
   * a theoretical reading — **18 rules in `tokens.css` set `color: var(--accent)`**, and
   * the ones that size their text do so at **9px, 10px, 11px and 0.85em**, far below the
   * large-text threshold that would have allowed 3:1. `.pnl-link`, `.profile-active`,
   * `.mk-sort-caret` and `.menu-check` are among them.
   *
   * ⚠ **The binding surface is `bgElev` (#e7ebf1), NOT white.** A dark foreground loses
   * contrast as the background darkens, so the panel white (#ffffff) is the EASIEST of
   * the three and checking against it alone would have passed a failing palette.
   *
   * ⚠ Hue and saturation are preserved (210° and 4°); only value moved, to the first
   * step clearing 4.5:1 on all three surfaces rather than to a round number.
   * ⚠⚠ **A VISIBLE CHANGE beyond the hue:** `--accent-fg` is computed by
   * `contrastColor`, and the darker accent flips it from near-black to near-white, so
   * accent-filled controls now carry light text (5.10:1). That is correct and automatic
   * — it is called out because it is the part a screenshot shows and this comment does not.
   *
   * ⚠ `selection` and `grip` move WITH `accent` because all three were one colour and
   * are meant to read as one. They are UI, so 3:1 would have sufficed for them alone;
   * splitting them to keep a brighter highlight is a design decision, not a fix.
   */
  light: {
    bgApp: "#eef1f5",
    bgPanel: "#ffffff",
    bgElev: "#e7ebf1",
    border: "#ccd3dd",
    text: "#1b1f27",
    textDim: "#5b636f",
    accent: "#0868c9",
    selection: "#0868c9",
    grip: "#0868c9",
    danger: "#c92a1e",
  },
  oled: {
    bgApp: "#000000",
    bgPanel: "#000000",
    bgElev: "#131417",
    border: "#26282e",
    text: "#e6e8ec",
    textDim: "#8b909a",
    accent: "#00a2ff",
    selection: "#00a2ff",
    grip: "#00a2ff",
    danger: "#ff5c5c",
  },
};

/** Interface size presets (chrome scale multiplier; the PDF canvas is separate). */
export const UI_SCALES: { value: string; label: string; scale: number }[] = [
  { value: "0.9", label: "Compact", scale: 0.9 },
  { value: "1", label: "Normal", scale: 1 },
  { value: "1.15", label: "Large", scale: 1.15 },
  { value: "1.3", label: "Extra large", scale: 1.3 },
];

/** Ordered token → CSS variable map (drives both apply and the settings editor). */
export const THEME_TOKENS: { key: keyof ThemeColors; cssVar: string; label: string }[] = [
  { key: "bgApp", cssVar: "--bg-app", label: "App background" },
  { key: "bgPanel", cssVar: "--bg-panel", label: "Panel" },
  { key: "bgElev", cssVar: "--bg-elev", label: "Elevated / controls" },
  { key: "border", cssVar: "--border", label: "Borders" },
  { key: "text", cssVar: "--text", label: "Text" },
  { key: "textDim", cssVar: "--text-dim", label: "Dim text" },
  { key: "accent", cssVar: "--accent", label: "Accent" },
  { key: "selection", cssVar: "--selection", label: "Selected item" },
  { key: "grip", cssVar: "--grip", label: "Grab point outline" },
  { key: "danger", cssVar: "--danger", label: "Danger" },
];

export interface ThemeSettingsLike {
  preset: ThemePreset | "custom";
  colors: ThemeColors;
}

/** The effective colors: a preset's palette, or the stored custom colors. */
export function resolveTheme(theme: ThemeSettingsLike): ThemeColors {
  return theme.preset === "custom" ? theme.colors : THEME_PRESETS[theme.preset];
}

function relLuminance(hex: string): number {
  const c = hex.replace("#", "");
  if (c.length < 6) return 0;
  const lin = [0, 2, 4].map((i) => {
    const v = parseInt(c.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
}

/** Best-contrast foreground (near-black or near-white) for text on `bg`. */
export function contrastColor(bg: string): string {
  const l = relLuminance(bg);
  const onWhite = (1 + 0.05) / (l + 0.05);
  const onBlack = (l + 0.05) / 0.05;
  return onBlack >= onWhite ? "#0a0a0a" : "#f5f7fa";
}

/** 6-digit hex → its three channel bytes. */
function channels(hex: string): number[] {
  const c = hex.replace("#", "");
  return [0, 2, 4].map((i) => parseInt(c.slice(i, i + 2), 16));
}

/** Three channel bytes → 6-digit hex, clamped and rounded. */
function toHex(ch: number[]): string {
  return "#" + ch.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("");
}

/** WCAG 2.1 contrast ratio between two colours. */
function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [relLuminance(a), relLuminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * ⚠⚠ **A SECOND border, for the handful of controls whose ONLY boundary it is.**
 *
 * `--border` reaches **1.21-1.51** against its surfaces in every preset, against WCAG
 * 1.4.11's 3:1, and it is **deliberately not raised** — `themeContrast.test.ts` pins it
 * at that band in both directions. A re-derived classification of all 106 `var(--border)`
 * rules (2026-09-19, brace-matching parse rather than a line regex) found only EIGHT
 * where the border is what identifies the thing: the colour swatches and the native
 * colour inputs. Those carry an ARBITRARY fill and are bounded by nothing else —
 * `ColorField`'s preset list contains `#ffffff`, so on the light preset, whose
 * `bgPanel` is also `#ffffff`, that swatch is literally invisible but for its border.
 * Every other use is a separator, a panel edge, or a control a FILL already identifies;
 * all exempt, and raising them would repaint the whole app.
 *
 * ⚠ **COMPUTED, not authored — the `--accent-fg` precedent.** It is deliberately NOT in
 * `THEME_TOKENS`, so it gains no settings control and no stored-custom-theme field that
 * an older settings file could be missing. A user who picks a pale custom border still
 * gets swatch boundaries they can see.
 *
 * ⚠ **The hue is preserved EXACTLY.** A linear mix toward white or black scales every
 * channel DIFFERENCE by the same factor, so the max/mid/min ordering and their ratios —
 * which is all HSL hue is — survive it untouched. Saturation moves, and has to: value is
 * the only axis that can reach a contrast target.
 *
 * ⚠ The direction comes from the SURFACES, not from the border: lighten on a dark
 * palette, darken on a light one. The step is 1/256 and the FIRST one clearing 3:1
 * against ALL THREE surfaces wins — the smallest visible change that does the job, the
 * same discipline the accent fix used to reach 4.5:1.
 *
 * ⚠ A custom palette whose surfaces straddle light and dark may admit no colour clearing
 * 3:1 on all three, so the loop returns the best it found rather than throwing — a
 * best-effort border is strictly better than the pale one. Only the three SHIPPED
 * presets are asserted, and they are, on every surface (`themeContrast.test.ts`).
 */
export function strongBorder(colors: ThemeColors): string {
  const surfaces = [colors.bgApp, colors.bgPanel, colors.bgElev];
  const worst = (c: string) => Math.min(...surfaces.map((s) => contrastRatio(c, s)));
  const toward = surfaces.reduce((a, s) => a + relLuminance(s), 0) / surfaces.length < 0.5 ? 255 : 0;
  const base = channels(colors.border);
  let best = colors.border;
  let bestWorst = worst(best);
  for (let i = 1; i <= 256; i++) {
    const candidate = toHex(base.map((v) => v + (toward - v) * (i / 256)));
    const w = worst(candidate);
    if (w >= 3) return candidate;
    if (w > bestWorst) [best, bestWorst] = [candidate, w];
  }
  return best;
}

/** Apply theme colors as CSS variables on :root (live). */
export function applyTheme(colors: ThemeColors): void {
  const root = document.documentElement;
  for (const { key, cssVar } of THEME_TOKENS) root.style.setProperty(cssVar, colors[key]);
  // Foreground used on accent-filled controls (auto-contrasting).
  root.style.setProperty("--accent-fg", contrastColor(colors.accent));
  // ⚠ The 3:1 boundary for the few controls a border ALONE identifies — see `strongBorder`.
  root.style.setProperty("--border-strong", strongBorder(colors));
}
