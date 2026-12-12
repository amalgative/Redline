import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { THEME_TOKENS } from "./themes.ts";

/**
 * **Every CSS custom property the stylesheet READS must be one something
 * WRITES.**
 *
 * ## ⚠⚠⚠ Why this guard exists
 *
 * `--bg-hover` was referenced **twelve times** in `tokens.css` and declared
 * nowhere — not in `:root`, not by the theme engine. Twelve hover rules resolved
 * to nothing and simply did not paint. It was found on 2026-09-03 only because a
 * new rule reached for a hover colour and the author checked the token existed.
 *
 * ⚠⚠ **One site had already worked around it** — `var(--bg-hover, var(--bg-elev))`
 * — **without fixing the root.** A local fallback is how a missing token
 * survives being noticed: the person who hit it made their own line work.
 *
 * ⚠⚠ **`classNames.test.ts` cannot see this, and the two are a pair.** That one
 * proves a class name resolves to a RULE; this one proves the rule's values
 * resolve to something. The 2026-08-26 defect it was written for — eight
 * invented class names — has an exact analogue one level down, and it was live.
 *
 * ## What counts as "written"
 *
 * A declaration in `tokens.css`, or a token the theme engine sets at runtime
 * (`THEME_TOKENS`, plus the two it derives). ⚠ `--dv-*` are **dockview's own**,
 * defined by its stylesheet and only re-bound here, so they are excluded by
 * prefix rather than listed — a list would go stale on their next release.
 */

const CSS = readFileSync(new URL("./tokens.css", import.meta.url), "utf8");

/** Tokens set from JS rather than declared in the sheet. */
const RUNTIME = new Set([
  ...THEME_TOKENS.map((t) => t.cssVar),
  "--accent-fg", // derived from the accent by `contrastColor`
  "--ui-scale",
  /*
   * ⚠⚠ Set per text-layer HOST by `Viewport.ensureTextHost`, not by the theme
   * engine — `host.style.setProperty(...)` on each one, because pdf.js scales
   * its spans relative to the host they are laid out in.
   *
   * ⚠ `--total-scale-factor` is pdf.js 6's name for what 4.10.38 called
   * `--scale-factor`; both are written so a 4.x checkout keeps working across a
   * bisect. ⚠⚠ They became READ by tokens.css only on 2026-09-06, when pdf.js 6
   * stopped sizing its own spans inline and we had to ship its rules — which is
   * why this guard fired the moment those rules landed, and it was right to.
   */
  "--scale-factor",
  "--total-scale-factor",
]);

test("⚠⚠⚠ every var(--x) in tokens.css resolves to a declaration or a runtime token", () => {
  const declared = new Set([...CSS.matchAll(/^\s*(--[a-z0-9-]+)\s*:/gim)].map((m) => m[1]));
  /**
   * ⚠⚠ **BARE uses only — `var(--x, fallback)` is a WORKING construct, not a
   * workaround, and the first version of this guard got that wrong.** It flagged
   * both and reported nine tokens, two of which paint perfectly:
   * `var(--warn, var(--danger, #ff6b6b))` ends in a concrete colour, and
   * `var(--bg-hover, var(--bg-elev))` ends in a declared one. **A guard that
   * cries about a working line teaches people to silence it.**
   *
   * ⚠ What it still catches is the case that matters: a BARE `var(--x)` naming
   * something nothing writes, which does not paint at all. `--bg-hover` had one
   * fallback site and eleven bare ones — the fallback is exactly how the missing
   * token survived being noticed, and the eleven are the defect.
   */
  /**
   * ⚠⚠ **THE WHOLE `var()` CHAIN IS RESOLVED, and two earlier versions of this
   * guard were wrong in opposite directions.** The first flagged every use, so
   * `var(--warn, var(--danger, #ff6b6b))` — which ends in a concrete colour and
   * paints perfectly — came out as a defect. **A guard that cries about a
   * working line teaches people to silence it.** The second flagged only BARE
   * uses, and missed `var(--bg-sunken, var(--bg))`, where **both names are
   * undeclared** so the chain paints nothing either.
   *
   * ✅ The question is the chain's: does ANY term resolve, or does it end in a
   * literal? If neither, the rule does not paint. That catches the bare case and
   * the all-undeclared fallback together, and leaves a real fallback alone.
   */
  const chains = [...CSS.matchAll(/var\(((?:[^()]|\([^()]*\))*)\)/g)].map((m) => m[0]);
  const resolves = (chain: string): boolean => {
    const names = [...chain.matchAll(/(--[a-z0-9-]+)/g)].map((m) => m[1]);
    if (names.some((n) => declared.has(n) || RUNTIME.has(n) || n.startsWith("--dv-"))) return true;
    // A literal last resort — a colour, a length, anything that is not a var().
    const tail = chain.slice(chain.lastIndexOf(",") + 1, -1).trim();
    return chain.includes(",") && tail.length > 0 && !tail.startsWith("var(") && !tail.startsWith("--");
  };
  const dead = chains.filter((c) => !resolves(c));
  const used = new Set(dead.flatMap((c) => [...c.matchAll(/(--[a-z0-9-]+)/g)].map((m) => m[1])));

  const missing = [...used].filter((v) => !v.startsWith("--dv-")).sort();

  assert.deepEqual(
    missing,
    [],
    `these custom properties are READ by tokens.css and WRITTEN by nothing — the rules using them do not paint:\n  ${missing.join("\n  ")}`,
  );
});

/**
 * ⚠ The control. Without it the check above passes on a stylesheet the regex
 * failed to parse at all — the same vacuity that let an empty `notChecked` list
 * read as a clean preflight.
 */
test("⚠ the guard is reading a real stylesheet", () => {
  const used = [...CSS.matchAll(/var\(\s*(--[a-z0-9-]+)/g)];
  const declared = [...CSS.matchAll(/^\s*(--[a-z0-9-]+)\s*:/gim)];
  assert.ok(used.length > 50, `only ${used.length} var() uses found — the sheet or the regex is wrong`);
  assert.ok(declared.length > 5, `only ${declared.length} declarations found — the sheet or the regex is wrong`);
});
