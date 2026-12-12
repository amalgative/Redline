/**
 * PROBE — the theme presets REACH THE DOM, and the light palette is readable once there.
 *
 * ## ⚠⚠ Why this exists beside `src/theme/themeContrast.test.ts`
 *
 * Two instruments, pointed at different questions — `CLAUDE.md`'s rule, applied:
 *
 *   - the unit test proves the CONSTANTS in `themes.ts` satisfy WCAG AA. It reads an
 *     object literal. It would still pass if `applyTheme` never ran, if the CSS variable
 *     names drifted from `THEME_TOKENS`, or if a stylesheet hard-coded a colour over the
 *     token.
 *   - this probe proves the values are what a PIXEL actually resolves to, by reading
 *     `getComputedStyle` after a real user switches theme in a real menu.
 *
 * ⚠ The contrast arithmetic below runs IN THE PAGE, over `getComputedStyle` output —
 * the rendered `rgb()` strings, not the hex constants this repo wrote. A palette that
 * arrived correctly and a palette that was overridden by a stylesheet look identical to
 * the unit test and different here.
 *
 * ⚠ It also covers the BORDER PAIR: `--border-strong` (computed per palette by
 * `strongBorder`, ≥3:1 under WCAG 1.4.11) and the pale `--border` it deliberately leaves
 * alone. A computed token is exactly the kind a unit test cannot vouch for — that test
 * measures the FUNCTION's return, this one measures what the engine resolved.
 *
 *   node tools/canvas-drive/probe-theme.mjs   (see README.md for setup)
 */
import { open } from "./drive.mjs";

const d = await open({ sample: "sample.pdf" });
const { page } = d;

/**
 * Read the live palette and, for each surface, the contrast the BROWSER's own computed
 * values produce. ⚠ Everything here is resolved by the engine; nothing is a literal.
 */
const readPalette = () =>
  page.evaluate(() => {
    const cs = getComputedStyle(document.documentElement);
    const v = (n) => cs.getPropertyValue(n).trim();
    /* ⚠ A custom property may resolve to a name, a hex or an rgb() depending on how it
       was set. Painting it onto a throwaway element forces the engine to normalise it to
       rgb(), so the probe never parses a format it did not expect. */
    const norm = (raw) => {
      const el = document.createElement("span");
      el.style.color = raw;
      document.body.appendChild(el);
      const out = getComputedStyle(el).color;
      el.remove();
      return out;
    };
    const rgb = (s) => (s.match(/\d+(\.\d+)?/g) ?? []).slice(0, 3).map(Number);
    const lum = (c) => {
      const f = (x) => (x / 255 <= 0.03928 ? x / 255 / 12.92 : Math.pow((x / 255 + 0.055) / 1.055, 2.4));
      const [r, g, b] = c.map(f);
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const ratio = (a, b) => {
      const [hi, lo] = [lum(rgb(a)), lum(rgb(b))].sort((x, y) => y - x);
      return (hi + 0.05) / (lo + 0.05);
    };
    const tokens = {};
    const NAMES = ["--accent", "--accent-fg", "--text", "--text-dim", "--danger"];
    const SURFACE_NAMES = ["--bg-app", "--bg-panel", "--bg-elev"];
    /* ⚠ `--border-strong` is written by `applyTheme`, not declared per preset — reading
       it here is the only way to learn whether that write actually happened. */
    for (const n of [...NAMES, ...SURFACE_NAMES, "--border", "--border-strong"]) tokens[n] = norm(v(n));
    const surfaces = SURFACE_NAMES;
    const contrast = {};
    for (const fg of ["--text", "--text-dim", "--accent", "--danger"])
      for (const bg of surfaces) contrast[`${fg} on ${bg}`] = Number(ratio(tokens[fg], tokens[bg]).toFixed(2));
    contrast["--accent-fg on --accent"] = Number(ratio(tokens["--accent-fg"], tokens["--accent"]).toFixed(2));
    /* ⚠ Kept OUT of `contrast` on purpose: that map's size is asserted at 13, and the
       whole point of the border pair is that one of them is ALLOWED to fail. */
    const borders = {};
    for (const fg of ["--border", "--border-strong"])
      for (const bg of surfaces) borders[`${fg} on ${bg}`] = Number(ratio(tokens[fg], tokens[bg]).toFixed(2));
    return { tokens, contrast, borders };
  });

/* ── the control: the arithmetic running in the page is the same arithmetic ─── */

const sanity = await page.evaluate(() => {
  const rgb = (s) => (s.match(/\d+(\.\d+)?/g) ?? []).slice(0, 3).map(Number);
  const lum = (c) => {
    const f = (x) => (x / 255 <= 0.03928 ? x / 255 / 12.92 : Math.pow((x / 255 + 0.055) / 1.055, 2.4));
    const [r, g, b] = c.map(f);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const ratio = (a, b) => {
    const [hi, lo] = [lum(rgb(a)), lum(rgb(b))].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  };
  return ratio("rgb(255, 255, 255)", "rgb(0, 0, 0)");
});
d.check(
  Math.abs(sanity - 21) < 0.01,
  `⚠⚠ THE CONTROL — the in-page contrast formula returns WCAG's fixed 21:1 for white on black (${sanity.toFixed(3)}); ` +
    `without this every ratio below could be produced by a broken function and read as a pass`,
);

/* ── the starting theme, to prove the switch later CHANGES something ────────── */

const before = await readPalette();
d.check(
  /^rgb\(/.test(before.tokens["--accent"]),
  `the live --accent resolves to a real colour (${before.tokens["--accent"]})`,
);

/* ── switch to Light through the menu bar, as a user does ──────────────────── */

const combo = page.getByRole("combobox", { name: "Theme preset" });
d.check(await combo.isVisible().catch(() => false), "the Theme preset switch is visible in the menu bar");
await combo.click();
await page.waitForTimeout(500);
const lightOpt = page.getByRole("option", { name: "Light", exact: true });
d.check(await lightOpt.isVisible().catch(() => false), "the Light option is offered");
await lightOpt.click();
await page.waitForTimeout(900);

const after = await readPalette();

d.check(
  after.tokens["--bg-app"] !== before.tokens["--bg-app"],
  `⚠ CONTROL — switching theme actually repainted the app surface (${before.tokens["--bg-app"]} → ${after.tokens["--bg-app"]}); ` +
    `if this is equal, every assertion below is measuring the OLD theme and passing for the wrong reason`,
);

/* ── the palette that arrived is the one themes.ts ships ───────────────────── */

d.check(
  after.tokens["--accent"] === "rgb(8, 104, 201)",
  `⚠⚠ the light accent reached the DOM as #0868c9 (${after.tokens["--accent"]}) — the AA-corrected value, not the ` +
    `original #0a84ff which measured 3.05:1 on the elevated surface`,
);
d.check(
  after.tokens["--danger"] === "rgb(201, 42, 30)",
  `⚠ the light danger reached the DOM as #c92a1e (${after.tokens["--danger"]})`,
);

/* ── and it is READABLE where it landed ───────────────────────────────────── */

const failures = Object.entries(after.contrast).filter(([k, r]) => k !== "--accent-fg on --accent" && r < 4.5);
d.check(
  failures.length === 0,
  `⚠⚠⚠ EVERY text token clears WCAG AA (4.5:1) against EVERY surface, measured from the BROWSER's computed ` +
    `values rather than from themes.ts — ${JSON.stringify(after.contrast)}${failures.length ? ` FAILING: ${JSON.stringify(failures)}` : ""}`,
);
d.check(
  Object.keys(after.contrast).length === 13,
  `⚠ ANTI-VACUITY — 13 ratios were computed, so the "no failures" check above had something to examine (${Object.keys(after.contrast).length})`,
);
d.check(
  after.contrast["--accent-fg on --accent"] >= 4.5,
  `⚠⚠ the AUTO-CONTRASTING foreground on accent fills is itself readable (${after.contrast["--accent-fg on --accent"]}:1) — ` +
    `this is computed by contrastColor() at runtime and flipped to light text when the accent darkened`,
);

/* ── the BORDER PAIR, in the live DOM, on both palettes ────────────────────── */

/**
 * ⚠⚠ **`--border-strong` is COMPUTED at runtime, which is precisely why it needs a
 * probe and not only a unit test.** `themeContrast.test.ts` calls `strongBorder()` and
 * measures its return value. Nothing there proves `applyTheme` ever writes the result to
 * `--border-strong`, that the name in `setProperty` matches the name `tokens.css` reads,
 * or that a stylesheet rule does not override it. All three would be invisible to it and
 * are visible here, because this reads what `getComputedStyle` resolves.
 *
 * ⚠ Checked on BOTH palettes — dark before the switch, light after — because the value
 * is derived from the palette's own surfaces and a derivation can be right on one and
 * wrong on the other.
 */
for (const [label, snap] of [
  ["dark", before],
  ["light", after],
]) {
  d.check(
    /^rgb\(/.test(snap.tokens["--border-strong"]),
    `⚠ the ${label} --border-strong resolves to a real colour (${snap.tokens["--border-strong"]}) — an ` +
      `undeclared custom property computes to nothing and the swatch outlines would simply not paint`,
  );
  d.check(
    snap.tokens["--border-strong"] !== snap.tokens["--border"],
    `⚠⚠ CONTROL — ${label}: --border-strong is a DIFFERENT colour from --border ` +
      `(${snap.tokens["--border-strong"]} vs ${snap.tokens["--border"]}); if they were equal every ` +
      `ratio below would be measuring the pale border and the pair would be doing nothing`,
  );
  const strong = Object.entries(snap.borders).filter(([k]) => k.startsWith("--border-strong"));
  d.check(
    strong.length === 3,
    `⚠ ANTI-VACUITY — ${label}: 3 surfaces were measured for --border-strong (${strong.length})`,
  );
  const weak = strong.filter(([, r]) => r < 3);
  d.check(
    weak.length === 0,
    `⚠⚠⚠ ${label}: --border-strong clears WCAG 1.4.11's 3:1 on EVERY surface, measured from the ` +
      `BROWSER's computed values — ${JSON.stringify(Object.fromEntries(strong))}` +
      `${weak.length ? ` FAILING: ${JSON.stringify(weak)}` : ""}. This is the boundary of the colour ` +
      `swatches and the native colour inputs, whose fill is arbitrary.`,
  );
  /**
   * ⚠⚠ **The RECORDED failure, asserted as still failing — and that is deliberate.**
   * `--border` is pinned at 1.15-1.60 in `themeContrast.test.ts` in BOTH directions,
   * because raising it repaints every panel edge in the app. If it silently became
   * compliant here, the decision recorded in that band has been reversed by somebody who
   * did not read it, and the eight-rule classification is moot.
   */
  const pale = Object.entries(snap.borders).filter(([k]) => k.startsWith("--border on"));
  d.check(
    pale.length === 3 && pale.every(([, r]) => r >= 1.15 && r <= 1.6),
    `⚠⚠ ${label}: the pale --border is STILL in its recorded 1.15-1.60 band and still short of 3:1 — ` +
      `${JSON.stringify(Object.fromEntries(pale))}. It is pinned, not forgiven; raising it globally is ` +
      `the change --border-strong exists to avoid.`,
  );
}

/* ── put it back, so the probe leaves no state behind ──────────────────────── */

await combo.click();
await page.waitForTimeout(400);
await page.getByRole("option", { name: "Dark", exact: true }).click();
await page.waitForTimeout(700);
const restored = await readPalette();
d.check(
  restored.tokens["--bg-app"] === before.tokens["--bg-app"],
  `⚠ the probe restored the theme it found (${restored.tokens["--bg-app"]} vs ${before.tokens["--bg-app"]})`,
);

d.check((await d.error()) === "", `nothing errored (${JSON.stringify(await d.error())})`);
d.check(d.pageErrors.length === 0, `no page errors (${d.pageErrors.length})`);

process.exit(await d.report("theme presets reach the DOM and the light palette is WCAG AA there"));
