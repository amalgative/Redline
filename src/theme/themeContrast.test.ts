import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { contrastColor, strongBorder, THEME_PRESETS, type ThemeColors, type ThemePreset } from "./themes.ts";

/**
 * **Every shipped preset must be READABLE.** WCAG 2.1 AA over the palettes themselves.
 *
 * ## ⚠⚠ Why this is not covered by `themes.test.ts`
 *
 * That file already sweeps `contrastColor` against an independent ratio — but
 * `contrastColor` only picks a foreground for an accent FILL. Nothing asserted anything
 * about the presets, so a preset could ship any colours at all. Measured 2026-09-19,
 * one did: light's `#0a84ff` reached **3.05:1** on `bgElev` and its `#d92d20` **4.04:1**,
 * both under AA for normal text, shipped, unnoticed.
 *
 * ## ⚠⚠ The ratio is computed HERE, deliberately duplicating `themes.ts`
 *
 * `relLuminance` is not imported — it is not exported, and importing it would make this
 * one instrument agreeing with itself. `CLAUDE.md`: *two instruments agreeing is not
 * coverage if both are pointed the same way.* This implementation is written from the
 * WCAG definition; if it and `contrastColor` ever disagree, `themes.test.ts`'s own sweep
 * is the tie-break.
 *
 * ## ⚠ What threshold applies to what, and why the split is not a formality
 *
 * - `text` and `textDim` are body text → **4.5:1**.
 * - `accent` is BOTH: 18 rules in `tokens.css` set `color: var(--accent)` on text of
 *   9-11px, so it is held to **4.5:1**, not the 3:1 that its fills and borders alone
 *   would need. ▶ **If that stops being true — if no rule paints small text in the
 *   accent — this threshold may be relaxed, but only by measuring `tokens.css` again.**
 * - `danger` likewise carries error text → **4.5:1**.
 * - `border` is a non-text UI boundary → 3:1 under WCAG 1.4.11. ⚠⚠ **IT FAILS, IN ALL
 *   THREE PRESETS (1.21-1.51), AND IS RECORDED RATHER THAN ASSERTED** — see the floor
 *   at the bottom of this file, which is a real check and not an amnesty.
 * - `border-strong` is the OTHER HALF of that decision and IS asserted at 3:1 — ⚠⚠ **the
 *   two must be read together.** It is computed by `strongBorder()` and painted by the
 *   eight rules where a border is a control's only boundary; the pale `border` keeps the
 *   ninety-eight where it is a separator, a panel edge, or a control a FILL identifies.
 *
 * ⚠ Backgrounds are compared against the three SURFACES a foreground can land on, and
 * the binding one is `bgElev`, not the white panel: a dark foreground loses contrast as
 * the background darkens, so checking the lightest surface alone passes a failing palette.
 */

const SURFACES = ["bgApp", "bgPanel", "bgElev"] as const satisfies readonly (keyof ThemeColors)[];

/** WCAG 2.1 relative luminance, written from the definition rather than imported. */
function luminance(hex: string): number {
  const c = hex.replace("#", "");
  assert.equal(c.length, 6, `not a 6-digit hex: ${hex}`);
  const channel = (i: number) => {
    const v = parseInt(c.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * channel(0) + 0.7152 * channel(2) + 0.0722 * channel(4);
}

function ratio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** ⚠ The control: the formula must reproduce the two ratios WCAG itself fixes. */
test("⚠⚠ THE CONTROL — the ratio formula reproduces WCAG's own endpoints", () => {
  assert.ok(Math.abs(ratio("#ffffff", "#000000") - 21) < 0.001, "white on black must be exactly 21:1");
  assert.ok(Math.abs(ratio("#ffffff", "#ffffff") - 1) < 0.001, "a colour on itself must be exactly 1:1");
  /* ⚠ Asymmetry would make every assertion below depend on argument order. */
  assert.equal(ratio("#0868c9", "#ffffff"), ratio("#ffffff", "#0868c9"));
});

const TEXT_TOKENS = ["text", "textDim", "accent", "danger"] as const;

for (const [name, palette] of Object.entries(THEME_PRESETS) as [ThemePreset, ThemeColors][]) {
  test(`⚠⚠ ${name}: every text colour clears WCAG AA (4.5:1) on every surface`, () => {
    const failures: string[] = [];
    for (const fg of TEXT_TOKENS) {
      for (const bg of SURFACES) {
        const r = ratio(palette[fg], palette[bg]);
        if (r < 4.5) failures.push(`${fg} (${palette[fg]}) on ${bg} (${palette[bg]}) = ${r.toFixed(2)}:1`);
      }
    }
    assert.deepEqual(
      failures,
      [],
      `WCAG AA needs 4.5:1 for normal text and these are normal text — the accent is painted at ` +
        `9-11px by 18 rules in tokens.css. Darken the token at constant hue until it clears on ` +
        `bgElev, which is the binding surface:\n  ${failures.join("\n  ")}`,
    );
  });

  /**
   * ⚠⚠ **ANTI-VACUITY.** The loop above passes trivially if `SURFACES` or `TEXT_TOKENS`
   * ever empties, or if a preset loses its tokens — and an empty failure list is
   * indistinguishable from a real one. So assert the POPULATION, which cannot shrink
   * while the presets exist. (`CLAUDE.md`: assert on the SIZE first, then the content.)
   */
  test(`⚠ ${name}: the check above actually compared 12 pairs`, () => {
    const pairs = TEXT_TOKENS.flatMap((fg) => SURFACES.map((bg) => [palette[fg], palette[bg]]));
    assert.equal(pairs.length, 12, "4 foregrounds × 3 surfaces");
    assert.ok(
      pairs.every(([a, b]) => typeof a === "string" && /^#[0-9a-f]{6}$/.test(a) && /^#[0-9a-f]{6}$/.test(b)),
      "every pair must be two real hex colours, or the ratio is being computed over undefined",
    );
  });

  test(`${name}: accent vs contrastColor(accent) passes WCAG AA (≥ 4.5:1)`, () => {
    const fg = contrastColor(palette.accent);
    const r = ratio(palette.accent, fg);
    assert.ok(r >= 4.5, `${name}: accent=${palette.accent} vs contrastColor=${fg} reached ${r.toFixed(2)}:1 (< 4.5:1)`);
  });
}

/**
 * ⚠⚠⚠ **A RECORDED FAILURE, HELD AT ITS MEASURED VALUE — not an amnesty.**
 *
 * `border` is a non-text UI boundary and WCAG 1.4.11 asks 3:1 where it is the only thing
 * identifying a control. **It reaches 1.21-1.51 in all three presets.** Raising it is a
 * VISIBLE redesign of every panel edge in the app, and it needs a decision about which
 * borders are structural and which are decorative — decorative ones are exempt, and most
 * of these are. That work is not this commit's.
 *
 * ▶ **So the floor asserts the CURRENT value, and moving it in EITHER direction fails.**
 * Improving it is meant to be a deliberate edit to this number, with the design decision
 * made. ⚠ Written as a range on the measured figures rather than `< 3`, because a
 * `< 3` assertion would keep passing while somebody made the contrast WORSE.
 */
test("⚠⚠ RECORDED: `border` misses WCAG 1.4.11's 3:1 in every preset — pinned, not forgiven", () => {
  const measured: Record<string, number> = {};
  for (const [name, palette] of Object.entries(THEME_PRESETS) as [ThemePreset, ThemeColors][]) {
    for (const bg of SURFACES) measured[`${name}.${bg}`] = Number(ratio(palette.border, palette[bg]).toFixed(2));
  }
  assert.equal(Object.keys(measured).length, 9, "3 presets × 3 surfaces");
  for (const [where, r] of Object.entries(measured)) {
    assert.ok(
      r >= 1.15 && r <= 1.6,
      `border contrast at ${where} is ${r}:1, outside the recorded band 1.15-1.60. If you RAISED it, ` +
        `say which borders are structural vs decorative and move this band deliberately; if you LOWERED ` +
        `it, that is a regression on a value already below WCAG 1.4.11's 3:1.`,
    );
  }
});

/**
 * ⚠ The threshold above rests on a fact about ANOTHER file, so read that file.
 * If `tokens.css` stops painting small text in the accent, the 4.5:1 rule on `accent`
 * could be relaxed to 3:1 — and nobody would know to revisit it without this.
 */
test("⚠⚠ the accent IS still used as a text colour — which is what forces 4.5:1 on it", () => {
  const css = readFileSync(join(fileURLToPath(new URL(".", import.meta.url)), "tokens.css"), "utf8");
  assert.ok(css.length > 1000, "tokens.css read as nothing — the assertion below would be vacuous");
  const textUses = css.match(/(^|[;{])\s*color\s*:\s*var\(--accent\)/gm) ?? [];
  assert.ok(
    textUses.length > 0,
    "No rule paints text in --accent any more. That does not fail the palette — it means the 4.5:1 " +
      "threshold on `accent` may now be the wrong one. Re-measure and decide, do not simply delete this.",
  );
});

/**
 * ⚠⚠ **THE OTHER HALF OF THE BORDER DECISION — and it is a real 3:1 assertion.**
 *
 * The band above pins `--border` where it is. This asserts that the token the few
 * controls a border ALONE identifies now use CLEARS WCAG 1.4.11 on every surface of
 * every preset. The two are a pair and must both be read: raising `--border` is still
 * refused, because a re-derived classification of all 106 `var(--border)` rules
 * (2026-09-19) put only EIGHT in that category.
 *
 * ⚠ `strongBorder` is IMPORTED but the ratio is NOT — the arithmetic in this file is
 * written from the WCAG definition, so what is checked is the module's OUTPUT measured
 * by an independent instrument, exactly as the preset colours above are.
 */
test("⚠⚠⚠ `--border-strong` clears WCAG 1.4.11's 3:1 on EVERY surface of EVERY preset", () => {
  const measured: Record<string, number> = {};
  for (const [name, palette] of Object.entries(THEME_PRESETS) as [ThemePreset, ThemeColors][]) {
    const strong = strongBorder(palette);
    assert.match(strong, /^#[0-9a-f]{6}$/, `${name}: strongBorder returned "${strong}", not a hex colour`);
    for (const bg of SURFACES) measured[`${name}.${bg}`] = Number(ratio(strong, palette[bg]).toFixed(2));
  }
  assert.equal(Object.keys(measured).length, 9, "3 presets × 3 surfaces — or the sweep below is vacuous");
  const failures = Object.entries(measured).filter(([, r]) => r < 3);
  assert.deepEqual(
    failures,
    [],
    `--border-strong is the ONLY boundary of the colour swatches and the native colour inputs, whose ` +
      `fill is arbitrary — a white swatch on the light preset's white panel is bounded by nothing else. ` +
      `WCAG 1.4.11 asks 3:1 and these miss it:\n  ${failures.map(([k, r]) => `${k} = ${r}:1`).join("\n  ")}`,
  );
});

/**
 * ⚠⚠ **It must be STRONGER than `--border`, not merely different.** Without this the
 * assertion above would pass if `strongBorder` ever returned a colour that happened to
 * clear 3:1 while being visually indistinguishable from the pale border — and the whole
 * point is that a reader can SEE the difference.
 */
test("⚠ `--border-strong` is a real improvement on `--border`, in every preset", () => {
  for (const [name, palette] of Object.entries(THEME_PRESETS) as [ThemePreset, ThemeColors][]) {
    const strong = strongBorder(palette);
    assert.notEqual(strong, palette.border, `${name}: strongBorder returned the pale border unchanged`);
    for (const bg of SURFACES) {
      assert.ok(
        ratio(strong, palette[bg]) > ratio(palette.border, palette[bg]),
        `${name}: --border-strong is no better than --border against ${bg}`,
      );
    }
  }
});

/**
 * ⚠⚠ **The `:root` literal is a HAND-COPIED DERIVED VALUE, which is the kind that goes
 * stale in silence.** `applyTheme` overwrites it, but not before the first paint, so a
 * wrong literal is a visible flash nobody would attribute to this file. It is the dark
 * preset's value because `:root` is the dark palette throughout.
 */
test("⚠⚠ tokens.css's `--border-strong` literal still equals `strongBorder(dark)`", () => {
  const css = readFileSync(join(fileURLToPath(new URL(".", import.meta.url)), "tokens.css"), "utf8");
  assert.ok(css.length > 1000, "tokens.css read as nothing — the assertion below would be vacuous");
  const declared = css.match(/^\s*--border-strong\s*:\s*(#[0-9a-f]{6})\s*;/m)?.[1];
  assert.ok(declared, "no `--border-strong: #rrggbb;` declaration in tokens.css — the pre-paint fallback is gone");
  assert.equal(
    declared,
    strongBorder(THEME_PRESETS.dark),
    "the pre-paint fallback in tokens.css has drifted from what the theme engine computes for the dark preset",
  );
});

/**
 * ⚠⚠⚠ **WHICH RULES PAINT WITH IT — PINNED BY NAME, NOT COUNTED.**
 *
 * The 3:1 assertion above goes quietly vacuous the day somebody sweeps the swatches back
 * to `--border`: a token nothing reads cannot fail a contrast rule. A COUNT would not
 * catch it either — one rule reverted and one added reads as no change at all.
 *
 * ▶ So the SET is pinned. Both directions are the point: losing a rule means a control
 * lost its only boundary, and GAINING one means the token is spreading onto the
 * decorative borders the band above deliberately left alone. Either way the classification
 * has changed and somebody has to re-make the decision rather than re-run the sweep.
 * (`CLAUDE.md`: **name the object beside the number.**)
 *
 * ⚠ `.pnl-visual-swatch` is here on WCAG 1.4.11's SECOND clause, not its first — it is a
 * `<span>`, not a control, but it is a graphical object whose extent is the information,
 * and a sampled colour close to the panel's would otherwise vanish entirely.
 *
 * ⚠⚠ **`.pal-sw` and `.pal-add` JOINED 2026-09-20 with the Palettes panel, and the
 * decision was re-made rather than the sweep re-run** — which is what this pin is for.
 * `.pal-sw` is the first clause exactly: a button whose FILL is a user-chosen colour and
 * whose border is its only boundary, the same case as `.colorfield-sw`. `.pal-add` is the
 * `+` that wraps a native `<input type="color">`, so it is the same control as
 * `.frow input[type="color"]` with the input hidden inside the label — and it is DASHED,
 * which on the pale `--border` would read as a rendering artefact rather than a control.
 */
test("⚠⚠⚠ `--border-strong` is painted by exactly the rules it was classified onto", () => {
  const css = readFileSync(join(fileURLToPath(new URL(".", import.meta.url)), "tokens.css"), "utf8");
  assert.ok(css.length > 1000, "tokens.css read as nothing — the assertion below would be vacuous");
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const selectors = [...stripped.matchAll(/([^{}]*)\{([^{}]*)\}/g)]
    .filter((m) => m[2].includes("var(--border-strong)"))
    .map((m) => m[1].trim().replace(/\s+/g, " "))
    .sort();
  assert.deepEqual(
    selectors,
    [
      '.colorfield-none-sw',
      '.colorfield-sw',
      '.flag-color-input',
      '.flag-swatch',
      '.frow input[type="color"]',
      '.lyr-swatch',
      '.pal-add',
      '.pal-sw',
      '.pnl-visual-swatch',
      '.props-ctl input[type="color"]',
    ],
    "the rules painting with --border-strong have changed. It exists for controls whose FILL is " +
      "arbitrary — colour swatches and native colour inputs — so the border is their only boundary. " +
      "A rule LOST means such a control is back on the pale --border; a rule GAINED means the token " +
      "is spreading onto the decorative borders the recorded band above deliberately keeps pale.",
  );
});
