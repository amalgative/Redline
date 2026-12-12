import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * ⚠⚠ A split's divider paints UNDER the menu bar — see the rule in `tokens.css`.
 *
 * dockview's `.dv-sash` is 99 and vendored; `.menubar` is 50 and caps every
 * dropdown inside it. With nothing between the sash and the root making a stacking
 * context, the invisible divider covered menu rows it crossed (probe-multiview,
 * 2026-09-16). No DOM in `npm test`, so this reads both stylesheets — the only
 * check that fails when EITHER side moves. `probe-multiview` is the rendered one.
 */

const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");
function zIndexOf(rawCss: string, selector: string): number {
  const css = strip(rawCss);
  const at = css.indexOf(`${selector} {`);
  assert.notEqual(at, -1, `${selector} is gone — this guard is aimed at nothing`);
  const m = /z-index:\s*(-?\d+)/.exec(css.slice(at, css.indexOf("}", at)));
  assert.notEqual(m, null, `${selector} no longer declares a z-index`);
  return Number(m![1]);
}

const TOKENS = readFileSync(fileURLToPath(new URL("../theme/tokens.css", import.meta.url)), "utf8");
const DOCKVIEW = readFileSync(
  fileURLToPath(new URL("../../node_modules/dockview-core/dist/styles/dockview.css", import.meta.url)),
  "utf8",
);
const SASH = ".dv-split-view-container .dv-sash-container .dv-sash";

test("⚠ both stylesheets are read, and dockview's sash still out-stacks the menu bar on its own", () => {
  assert.ok(TOKENS.length > 1000 && DOCKVIEW.length > 1000, "a stylesheet read as nothing");
  // The CONTROL: if dockview ever drops its sash below the bar, the override is dead weight.
  assert.ok(zIndexOf(DOCKVIEW, SASH) > zIndexOf(TOKENS, ".menubar"), "dockview's own sash no longer beats the menu bar");
});

test("⛔ the sash override paints the divider under the menu bar", () => {
  const sash = zIndexOf(TOKENS, `.dockroot ${SASH}`);
  const bar = zIndexOf(TOKENS, ".menubar");
  assert.ok(sash < bar, `the split divider is ${sash} and the menu bar is ${bar}: a divider crossing an open menu takes its clicks`);
  assert.ok(sash > 0, "the divider must still sit above the panes it separates");
});
