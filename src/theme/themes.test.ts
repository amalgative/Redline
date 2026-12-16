import { test } from "node:test";
import assert from "node:assert/strict";
import {
  THEME_PRESETS,
  THEME_TOKENS,
  UI_SCALES,
  applyTheme,
  contrastColor,
  resolveTheme,
  type ThemeColors,
  type ThemePreset,
} from "./themes.ts";

/**
 * The theme engine — **three registries that must agree, and one function with a
 * real oracle.**
 *
 * ## The registries
 *
 * `ThemeColors` (the type), `THEME_TOKENS` (what the settings editor shows and
 * what `applyTheme` writes) and each entry of `THEME_PRESETS` are three separate
 * lists of the same ten things. Any one can drift from the others **without a
 * type error**: a token missing from `THEME_TOKENS` is simply never written to
 * CSS, so the variable keeps whatever `tokens.css` had and the theme is
 * half-applied. That is the allow-list-as-claim shape this repo has found wrong
 * eight times in twelve, and it is checked here in all three directions.
 *
 * ## The oracle for `contrastColor`
 *
 * It picks a foreground by comparing WCAG contrast ratios against near-black and
 * near-white. Rather than asserting a handful of hand-picked colours, the ratio
 * is recomputed here from the WCAG definition — independently of the module's
 * own arithmetic — and swept over every colour in every preset plus a lattice of
 * greys. The property is "whichever foreground it returned must be the one with
 * the higher contrast", which is the thing the function is FOR.
 *
 * ⚠ `applyTheme` is not covered: it writes to `document.documentElement`, and
 * there is no DOM harness in this suite. Recorded rather than faked with a stub
 * that would assert only that the stub was called.
 */

const HEX = /^#[0-9a-f]{6}$/i;
const PRESETS = Object.keys(THEME_PRESETS) as ThemePreset[];

/** WCAG relative luminance, written from the spec — not the module's copy. */
function luminance(hex: string): number {
  const c = hex.replace("#", "");
  const ch = [0, 2, 4].map((i) => {
    const srgb = parseInt(c.slice(i, i + 2), 16) / 255;
    return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
}

/** WCAG contrast ratio between two colours. */
function ratio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

test("⚠⚠ EVERY preset defines EVERY token — a missing one writes `undefined` into CSS", () => {
  const keys = THEME_TOKENS.map((t) => t.key);
  for (const name of PRESETS) {
    const palette = THEME_PRESETS[name] as unknown as Record<string, unknown>;
    for (const k of keys) {
      assert.ok(k in palette, `preset "${name}" is missing token "${k}"`);
      assert.equal(typeof palette[k], "string", `preset "${name}" token "${k}" is not a string`);
    }
    // …and nothing EXTRA, which would be a token the editor cannot reach.
    assert.deepEqual(
      Object.keys(palette).sort(),
      [...keys].sort(),
      `preset "${name}" and THEME_TOKENS have diverged`,
    );
  }
  assert.ok(PRESETS.length >= 3, `only ${PRESETS.length} presets`);
});

test("⚠⚠ THEME_TOKENS lists each token exactly once, with a unique CSS variable", () => {
  const keys = THEME_TOKENS.map((t) => t.key);
  const vars = THEME_TOKENS.map((t) => t.cssVar);
  assert.equal(new Set(keys).size, keys.length, "a token key appears twice — the later one silently wins");
  assert.equal(new Set(vars).size, vars.length, "two tokens write the SAME CSS variable");
  for (const t of THEME_TOKENS) {
    assert.match(t.cssVar, /^--[a-z-]+$/, `"${t.cssVar}" is not a CSS custom property name`);
    assert.ok(t.label.length > 0, `token "${t.key}" has no label for the settings editor`);
  }
});

test("⚠ the token list matches the ThemeColors TYPE — checked through a real palette", () => {
  // The type cannot be enumerated at runtime, so the dark preset stands in for
  // it: it is a `ThemeColors`, so its keys ARE the type's keys.
  const typeKeys = Object.keys(THEME_PRESETS.dark as unknown as Record<string, unknown>);
  const listed = THEME_TOKENS.map((t) => t.key as string);
  assert.deepEqual(listed.sort(), typeKeys.sort(), "ThemeColors and THEME_TOKENS have diverged");
});

test("⚠⚠ every colour in every preset is a valid 6-digit hex — the CSS is written verbatim", () => {
  for (const name of PRESETS) {
    const palette = THEME_PRESETS[name] as unknown as Record<string, string>;
    for (const [k, v] of Object.entries(palette)) {
      // A 3-digit hex or a named colour would render, but `relLuminance` returns
      // 0 for anything shorter than six digits — so contrastColor would silently
      // treat it as black and pick the wrong foreground.
      assert.match(v, HEX, `${name}.${k} = "${v}" is not a 6-digit hex`);
    }
  }
});

test("⚠⚠ contrastColor picks the HIGHER-CONTRAST foreground — swept, against an independent ratio", () => {
  const BLACK = "#0a0a0a";
  const WHITE = "#f5f7fa";
  const samples: string[] = [];
  for (const name of PRESETS) samples.push(...Object.values(THEME_PRESETS[name] as unknown as Record<string, string>));
  // Plus a grey lattice, which is where the crossover actually lives.
  for (let v = 0; v <= 255; v += 5) {
    const h = v.toString(16).padStart(2, "0");
    samples.push(`#${h}${h}${h}`);
  }
  // …and the primaries, whose luminance weights differ wildly (green ≫ blue).
  samples.push("#ff0000", "#00ff00", "#0000ff", "#ffff00", "#00ffff", "#ff00ff", "#ffffff", "#000000");

  for (const bg of samples) {
    const got = contrastColor(bg);
    assert.ok(got === BLACK || got === WHITE, `${bg} produced "${got}", which is neither foreground`);
    const other = got === BLACK ? WHITE : BLACK;
    assert.ok(
      ratio(bg, got) >= ratio(bg, other) - 1e-12,
      `${bg}: chose ${got} (ratio ${ratio(bg, got).toFixed(3)}) over ${other} (${ratio(bg, other).toFixed(3)})`,
    );
  }
  assert.ok(samples.length > 60, `only swept ${samples.length} colours`);
});

test("⚠ contrastColor is decisive at the extremes — white takes dark text, black takes light", () => {
  assert.equal(contrastColor("#ffffff"), "#0a0a0a");
  assert.equal(contrastColor("#000000"), "#f5f7fa");
  // And every preset's accent gets a readable foreground — this is the value
  // `applyTheme` writes to `--accent-fg`, i.e. text on every filled button.
  for (const name of PRESETS) {
    const accent = THEME_PRESETS[name].accent;
    assert.ok(ratio(accent, contrastColor(accent)) >= 3, `${name} accent ${accent} has poor contrast with its foreground`);
  }
});

test("⚠ a malformed colour degrades rather than throwing — it must not take the app down", () => {
  // `relLuminance` guards short strings by returning 0. Whatever it returns, the
  // requirement is that a bad stored custom colour cannot crash theme apply.
  for (const bad of ["", "#fff", "red", "#zzzzzz", "not a colour"]) {
    assert.doesNotThrow(() => contrastColor(bad), `threw on "${bad}"`);
    const got = contrastColor(bad);
    assert.ok(got === "#0a0a0a" || got === "#f5f7fa", `"${bad}" produced "${got}"`);
  }
});

test("⚠⚠ resolveTheme: a preset uses its OWN palette, custom uses the stored colours", () => {
  const stored: ThemeColors = { ...THEME_PRESETS.dark, accent: "#123456" };
  for (const name of PRESETS) {
    assert.deepEqual(resolveTheme({ preset: name, colors: stored }), THEME_PRESETS[name], `${name} must ignore stored colours`);
  }
  // ⚠ The one case that must NOT fall back to a preset: an edited custom theme
  // silently resolving to `dark` would discard everything the user set.
  assert.deepEqual(resolveTheme({ preset: "custom", colors: stored }), stored);
  assert.equal(resolveTheme({ preset: "custom", colors: stored }).accent, "#123456");
});

test("⚠ UI_SCALES: each value parses to its own scale, unique and ascending", () => {
  const values = UI_SCALES.map((s) => s.value);
  assert.equal(new Set(values).size, values.length, "duplicate UI scale value");
  for (const s of UI_SCALES) {
    // The `value` is what a <select> stores; the `scale` is what multiplies the
    // chrome. If they disagree, picking "Large" applies some other size.
    assert.equal(Number(s.value), s.scale, `"${s.label}" stores ${s.value} but scales by ${s.scale}`);
    assert.ok(s.scale > 0 && Number.isFinite(s.scale), `${s.label} has a bad scale`);
    assert.ok(s.label.length > 0);
  }
  const scales = UI_SCALES.map((s) => s.scale);
  assert.deepEqual(scales, [...scales].sort((a, b) => a - b), "UI scales are not in ascending order");
  assert.ok(scales.includes(1), "there must be a 1× option");
});

test("applyTheme sets colorScheme and data-surface from resolved bgPanel luminance", () => {
  const props = new Map<string, string>();
  const style: { colorScheme: string; setProperty: (k: string, v: string) => void } = {
    colorScheme: "",
    setProperty: (k, v) => {
      props.set(k, v);
    },
  };
  const dataset: Record<string, string> = {};
  const prevDoc = (globalThis as { document?: unknown }).document;
  (globalThis as { document?: unknown }).document = { documentElement: { style, dataset } };
  try {
    applyTheme(THEME_PRESETS.dark);
    assert.equal(style.colorScheme, "dark");
    assert.equal(dataset.surface, "dark");
    assert.ok(props.has("--border-strong"));

    applyTheme(THEME_PRESETS.light);
    assert.equal(style.colorScheme, "light");
    assert.equal(dataset.surface, "light");
  } finally {
    if (prevDoc === undefined) delete (globalThis as { document?: unknown }).document;
    else (globalThis as { document?: unknown }).document = prevDoc;
  }
});
