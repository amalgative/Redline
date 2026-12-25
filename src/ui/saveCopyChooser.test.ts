import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripComments } from "../engine/testing/stripComments.ts";

/**
 * "Save a copy…" on the licence agreement — what a browser probe cannot hold.
 *
 * ⛔ Found 2026-10-07: on the FIRST-RUN agreement the button did nothing. That screen is
 * drawn instead of the application, the file chooser lives in the application, and a request
 * for a path with nobody listening answers "cancelled". `ui/gateFileChooser.tsx` mounts a
 * chooser for that question. What is on top on a real page is `probe-savecopy.mjs`; this
 * holds (a) that the desktop host takes that route at all — in a browser the button uses the
 * browser's own save window and never reaches the chooser — and (b) the layer numbers as the
 * stylesheets declare them, so a change to either sheet fails here without a browser.
 *
 * ⚠⚠ **FROM A HELP DIALOG IT WAS NEVER BROKEN, AND TWO SESSIONS SAID IT WAS** — from the
 * numbers: Help dialogs say `z-index: 9999`, the chooser's backdrop says 100. But `MenuBar`
 * draws the Help dialog inside `.menubar`, a stacking context of its own at 50, so in the
 * window the dialog is at 50 and the chooser is above it. The third test pins exactly that
 * arrangement, because it is what the working behaviour rests on and nothing says so where
 * a person moving the dialog would look.
 */

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const TOKENS = read("../theme/tokens.css");
const LICENCE = read("../licensing/ui/licensing.css");
const stripCss = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");

/** The declarations of the rule with EXACTLY this selector, comments ignored. */
function rule(css: string, selector: string): string {
  for (const m of stripCss(css).matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if ((m[1] ?? "").trim() === selector) return m[2] ?? "";
  }
  assert.fail(`no rule "${selector}"`);
}
function zOf(css: string, selector: string): number {
  const z = /z-index:\s*(-?\d+)\s*(?:;|$)/.exec(rule(css, selector));
  assert.ok(z, `"${selector}" declares no whole-number z-index`);
  return Number(z[1]);
}

test("⛔ the desktop button asks THROUGH the mounted chooser — and that chooser is taken away whatever happens", () => {
  const host = stripComments(read("../licensing/redlineHost.ts"));
  const at = host.indexOf("async saveTextAs(");
  assert.ok(at > 0);
  const body = host.slice(at, host.indexOf("\n  },", at));
  assert.match(body, /const ask = \(\) => pickSaveAnyFile\(suggestedName\);/);
  assert.match(
    body,
    /hasTauri\(\) \? await \(await import\("\.\.\/ui\/gateFileChooser"\)\)\.withFileChooser\(ask\) : await ask\(\)/,
    "saveTextAs no longer asks through withFileChooser on the desktop — first run has no chooser to answer it",
  );

  const gateSrc = stripComments(read("./gateFileChooser.tsx"));
  // With the application's chooser on screen it must only ask: a second one would wait on the same listener.
  assert.match(gateSrc, /if \(fileDialogAvailable\(\)\) return ask\(\);/);
  // Asking before the mounted chooser is listening is answered "cancelled" by nobody — the original defect.
  assert.match(gateSrc, /while \(!fileDialogAvailable\(\) && Date\.now\(\) < until\)/, "the request is made before the mounted chooser can hear it");
  assert.match(gateSrc, /finally \{\s*root\.unmount\(\);\s*el\.remove\(\);\s*\}/, "a cancelled or failed save would leave a chooser mounted over the agreement");
});

test("⛔⛔ on first run: the mounted chooser is not BELOW the gate, and its own popups are above it", () => {
  const gate = zOf(LICENCE, ".lic-overlay");
  const chooser = zOf(TOKENS, ".filedlg-over-gate .modal-backdrop");
  // ⚠ Equal is the intended answer — tokens.css says why — and equal only works because the
  // chooser is appended to <body> after #root. Both halves are held here.
  assert.ok(chooser >= gate, `the first-run chooser (${chooser}) is under the agreement (${gate})`);
  assert.ok(zOf(TOKENS, ".uisel-popup") > chooser, "the chooser's format list would open underneath the chooser");
  const src = stripComments(read("./gateFileChooser.tsx"));
  assert.match(src, /el\.className = "filedlg-over-gate";/, "the mounted chooser does not carry the class its layer is keyed on");
  assert.match(src, /document\.body\.appendChild\(el\)/, "the mounted chooser is not appended to <body> — at an equal z-index it must come after #root to be on top");
  assert.match(stripComments(read("./common/FileChooser.tsx")), /<div className="modal-backdrop"/, "the chooser's backdrop is no longer `.modal-backdrop` — the rule above matches nothing");
});

test("⚠⚠ from Help: the agreement is drawn INSIDE the menu bar, whose layer is under an ordinary modal's", () => {
  // The Help dialogs' own 9999 is local to `.menubar`. Take the dialog out of the menu bar —
  // a portal, a move to App — and it lands at 9999 in the window, over the chooser (100):
  // Save a copy… then opens where nobody can see it, which is the defect Draft measured.
  // If that move is wanted, set `--lic-help-z` below the chooser first (the hub's spec §6.4).
  const bar = stripComments(read("./MenuBar.tsx"));
  assert.match(
    bar,
    /<div className="menubar" ref=\{barRef\}>\s*(?:\{\([^)]+\)\s*&&\s*\(\s*<Suspense[^>]*>\s*)?\{helpDialog && <HelpDialog /,
    "the Help dialog is no longer the menu bar's own child — re-measure what is on top when Save a copy… opens the chooser",
  );
  const menubar = rule(TOKENS, ".menubar");
  assert.match(menubar, /position:\s*relative/, ".menubar no longer makes a stacking context — the Help dialogs' 9999 is the window's");
  assert.ok(zOf(TOKENS, ".modal-backdrop") > zOf(TOKENS, ".menubar"), "the menu bar's layer is not under the chooser's");
  // And Redline does not use the hub's setting; if it ever does, it must be below the chooser.
  assert.ok(!/--lic-help-z\s*:/.test(stripCss(TOKENS)), "tokens.css sets --lic-help-z — check it against .modal-backdrop here");
});
