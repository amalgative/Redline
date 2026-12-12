/**
 * The webview's own right-click menu never appears — ported from Draft, where
 * The owner reported it as stray context menus offering only Back, Forward, Stop and Reload.
 *
 * ⚠ The same hole was here: only four surfaces listen for `contextmenu`, so
 * every other one reached the webview. Porting the guard with the fix is the
 * point — the EXEMPTION is the part worth not rediscovering.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { EDITABLE_SELECTOR, suppressesNativeMenu } from "./nativeContextMenu";

test("suppresses the native menu for ordinary content", () => {
  assert.equal(suppressesNativeMenu({ closest: () => null }), true);
  // A right-click with no target at all is still not an invitation to navigate.
  assert.equal(suppressesNativeMenu(null), true);
});

test("⚠⚠ LEAVES IT ALONE inside a text field, which is the whole exemption", () => {
  // In an editable field the native menu is Cut/Copy/Paste/Select All, and
  // The Editor has no replacement. Suppressing it everywhere would have fixed a
  // nuisance by removing the only clipboard menu every rename, search and annotation field
  // has.
  const inAnInput = { closest: (sel: string) => (sel === EDITABLE_SELECTOR ? {} : null) };
  assert.equal(suppressesNativeMenu(inAnInput), false);
});

test("names all three editable shapes, not just `input`", () => {
  // A <span> inside a contenteditable is a target whose own tag says nothing
  // about whether text is being edited — hence `closest`, and hence all three.
  for (const shape of ["input", "textarea", "contenteditable"]) {
    assert.ok(EDITABLE_SELECTOR.includes(shape), `${shape} is not exempt`);
  }
});

test("⚠ is installed from the ENTRY POINT, before anything renders", () => {
  // From `main.tsx` rather than an App effect, so it covers the licence gate and
  // anything rendered instead of the shell. A right-click on the agreement
  // should not offer to navigate away from it either.
  const main = readFileSync(new URL("../main.tsx", import.meta.url), "utf8");
  assert.ok(
    main.includes("installNativeContextMenuSuppressor()"),
    "main.tsx does not install the suppressor",
  );
});
