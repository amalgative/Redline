import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { opensBackgroundMenu } from "./panelMenu.tsx";
import { conductor } from "../../engine/conductor/conductor.ts";
import { registerConductorActions } from "../../engine/conductor/actions.ts";

/**
 * ⚠⚠ A PANEL'S EMPTY SURFACE IS A CONTEXT-MENU SURFACE TOO.
 *
 * `contextMenus.test.ts` holds rule 3 of the ROADMAP's right-click convention —
 * every listing panel gives its ROWS a menu. This file holds the half that
 * sweep left: the space around the rows, which on a panel with nothing in it is
 * the entire panel. Right-clicking there used to produce the webview's own
 * back/forward/stop/reload; since `nativeContextMenu.ts` it produces nothing,
 * and nothing is not an answer — it is the same gap with the noise removed.
 *
 * ⚠ Like `contextMenus.test.ts` this reads the SOURCE rather than mounting the
 * panels (they need dockview, React, stores and a document), and for the same
 * reason every assertion below is paired with a non-vacuity or positive control:
 * a regex that quietly matched nothing would make the whole file pass.
 */

const DIR = fileURLToPath(new URL(".", import.meta.url));
/**
 * ⚠ `panelMenu.tsx` is excluded: it is the HELPER, not a panel. Left in, it
 * fails two of the sweeps below by being the one file that defines `uiItem` and
 * `bgMenu.open` without ever calling or binding them — a false positive that
 * would push somebody to loosen the very patterns doing the work.
 */
const files = readdirSync(DIR).filter((f) => f.endsWith(".tsx") && f !== "panelMenu.tsx");
const read = (f: string) => readFileSync(join(DIR, f), "utf8");

/* ── the one rule everything else rests on ──────────────────────────────── */

test("⚠⚠ a right-click a ROW already answered does not also open the panel menu", () => {
  // `contextmenu` bubbles: a right-click on a row reaches the row's handler and
  // then the body's. Both menus would open, and the panel's would paint over the
  // row's — the more useful of the two. The row handlers all call
  // `preventDefault` (asserted in `contextMenus.test.ts`), so that call IS the
  // signal, and this is the whole of the decision.
  assert.equal(opensBackgroundMenu({ defaultPrevented: true }), false);
});

test("⚠ …and empty space still opens it — the predicate is not simply `false`", () => {
  // POSITIVE CONTROL. A guard that refused everything would satisfy the test
  // above and ship a menu that never appears, which looks exactly like the
  // absence this file exists to close.
  assert.equal(opensBackgroundMenu({ defaultPrevented: false }), true);
});

/* ── which panels have one, and why the rest do not ─────────────────────── */

/**
 * Listing panels with no background menu, and why each is exempt.
 *
 * ⚠⚠ **An allow-list, not a heuristic**, and the default for anything new is
 * "you need one". The criterion actually applied is written down so it can be
 * argued with: **a panel earns a background menu when it has a verb that acts
 * WITHOUT a row.** That is what a drafter is reaching for when they right-click
 * empty space — on every desktop, the empty-space menu is where "New …" lives —
 * and it is why a menu of permanently-disabled rows is worse than none: it
 * teaches that right-clicking here is not worth doing.
 *
 * ⚠ The exemptions below are NOT "not built yet". Each names a property of the
 * panel that makes the surface the wrong place, and each is falsifiable.
 *
 * ⚠⚠ **AND ONE WAS FALSIFIED — `MarkupsListPanel.tsx`, 2026-08-20.** It was
 * carried as *"the weakest exemption here: Select All would be defensible"*, and
 * Select All alone would NOT have been: a background menu exists for the state
 * with no row to right-click, and in that state there is nothing to select, so it
 * would have been exactly the greyed row this criterion rejects.
 *
 * What earned the menu is a state the panel already distinguishes in its own
 * empty message — **a search filter hiding every row.** `q && markups.length > 0`
 * renders "No markups match …", and there the surface is a dead end: no row to
 * right-click, and the verb wanted (clear the filter) reachable only through a
 * small icon in the header gutter. *Clear search* acts without a row and is
 * enabled precisely there.
 *
 * ⚠ The lesson is about the exemption's SHAPE, not its verdict: it reasoned
 * about the panel's verbs and never about the panel's STATES. The verb list was
 * accurate and the conclusion still wrong.
 */
const NO_BACKGROUND_MENU: Record<string, string> = {
  // ── not listing panels at all: these carry `contextMenus.test.ts`'s own
  // exemptions, quoted rather than re-derived so the two files cannot drift.
  "ActivityBar.tsx": "a rail of panel toggles, not a list of documents' contents",
  "AiPanel.tsx": "a transcript; its turns are not objects with verbs",
  "BottomSheet.tsx": "a container for other panels",
  "FileProperties.tsx": "maps over FIELDS of one document, not over its contents",
  "MeasurementsPanel.tsx": "scale controls and property editors for the selection, not rows",
  "PropertiesPanel.tsx": "the property editor for the current selection",
  "ViewportPanel.tsx": "hosts the canvas, whose menu lives in Viewport.tsx",
  "toolboxParts.tsx": "shared row-rendering helpers, not a panel",
  "PanelTitle.tsx": "shared translated header title helper, not a panel",

  // ── listing panels that are exempt on their own merits.
  "HistoryPanel.tsx":
    "⚠ every verb it has needs a history to act on — Undo one step, Redo, Undo all " +
    "are all disabled on an empty stack. The empty surface is the one case a " +
    "background menu exists for, and there it would be three greyed rows. The row " +
    "menu already carries all three for when there IS a stack.",
  "SearchPanel.tsx":
    "its create verb IS the search form, which is rendered above the results and " +
    "never hidden — the panel has no state in which the thing to do is out of reach",
  "FolderPanel.tsx":
    "a file browser. Its verbs act on a row (open, reveal) or on the path bar that " +
    "is always on screen; there is nothing here to create",
  "StampCollectionPanel.tsx":
    "⚠ it HAS one, in its own shape — `openSectionMenu` puts a menu on each " +
    "section rather than on one panel-wide background, because its content is " +
    "grouped and a panel-wide menu could not say which group it meant",
  "TakeoffHangerPanel.tsx": "same as StampCollectionPanel — `openSectionMenu`, per section",
  /**
   * ⚠ Not a panel — a SECTION of the Redaction panel, rendered inside it. It has
   * no background of its own to right-click, and the panel it sits in already
   * carries the background menu. Same reasoning as `contextMenus.test.ts`'s
   * entry for this file.
   */
  "SearchRedact.tsx": "a section of RedactionPanel — that panel owns the background menu",
  /** ⚠ Same shape: a SECTION of the Signatures panel, which owns the background menu. */
  "MySignatures.tsx": "a section of SignaturesPanel — that panel owns the background menu",
  /** ⚠ Same shape: a SECTION of the Signatures panel, which owns the background menu. */
  "DigitalIds.tsx": "a section of SignaturesPanel — that panel owns the background menu",
  /** ⚠ Same shape: a SECTION of the Forms panel, which owns the background menu. */
  "FormFieldProperties.tsx": "a section of FormsPanel — that panel owns the background menu",
  "AttachmentsPanel.tsx": "dockable panel shell that delegates its rows and background PanelMenu to FileAttachments.tsx",
};

const wired = files.filter((f) => !(f in NO_BACKGROUND_MENU));

test("⚠ every exemption names a file the scan actually reads", () => {
  // The lesson `contextMenus.test.ts` learned the hard way: a dead entry reads
  // exactly like a live one, so the list looks more considered than it is.
  const dead = Object.keys(NO_BACKGROUND_MENU).filter((f) => !files.includes(f));
  assert.deepEqual(dead, [], `exemptions for files this scan never sees: ${dead.join(", ")}`);
});

test("⚠ the scan is not vacuous — an empty list makes every test below pass", () => {
  assert.ok(files.length >= 20, `found only ${files.length} panel files`);
  assert.ok(wired.length >= 12, `only ${wired.length} panels after exemptions`);
  for (const f of ["SpacesPanel.tsx", "BookmarksPanel.tsx", "FlagsPanel.tsx", "LayersPanel.tsx"]) {
    assert.ok(wired.includes(f), `the scan missed ${f}`);
  }
});

test("⚠⚠ every non-exempt panel opens a background menu from its empty surface", () => {
  const missing = wired.filter((f) => !read(f).includes("usePanelMenu()"));
  assert.deepEqual(
    missing,
    [],
    `panels whose empty surface still shows nothing on right-click: ${missing.join(", ")}`,
  );
});

test("⚠ a panel that opens one must RENDER it, and ATTACH it", () => {
  // Three separate half-finished wirings, each of which compiles and each of
  // which is invisible: the hook with no <PanelMenu>, the <PanelMenu> with
  // nothing calling `open`, and both with the handler never bound to an element.
  const broken: string[] = [];
  for (const f of wired) {
    const src = read(f);
    if (!src.includes("<PanelMenu")) broken.push(`${f} (no <PanelMenu>)`);
    if (!/onContextMenu=\{bgMenu\.open\}/.test(src)) broken.push(`${f} (open never bound)`);
  }
  assert.deepEqual(broken, [], `half-wired background menus: ${broken.join(", ")}`);
});

test("⚠ the detector can fail — it is not matching every file it is handed", () => {
  // POSITIVE CONTROL for the two sweeps above. Without this, renaming the hook
  // would turn them into assertions about nothing.
  const exempt = read("PropertiesPanel.tsx");
  assert.ok(!exempt.includes("usePanelMenu()"), "PropertiesPanel is exempt but wires one");
  assert.ok(read("SpacesPanel.tsx").includes("usePanelMenu()"), "the probe cannot see a wired panel");
});

/* ── the items themselves ───────────────────────────────────────────────── */

/** Every `actionItem("…")` id named anywhere under `src/ui/panels`. */
function namedActionIds(): string[] {
  const ids: string[] = [];
  for (const f of files) {
    for (const m of read(f).matchAll(/actionItem\(\s*"([^"]+)"/g)) ids.push(m[1]);
  }
  return ids;
}

test("⚠⚠ every conductor action a panel menu names is registered", () => {
  // Convention rule 5 — "route through the conductor" — is only worth anything
  // if the id resolves. `actionItem` renders an unknown id as a DISABLED row
  // naming it, so without this the failure ships as a visibly broken menu
  // instead of a loudly broken build.
  registerConductorActions();
  const ids = namedActionIds();
  assert.ok(ids.length >= 8, `the sweep found only ${ids.length} action items — is it matching?`);
  const dead = [...new Set(ids)].filter((id) => !conductor.has(id));
  assert.deepEqual(dead, [], `panel menus name actions nothing registers: ${dead.join(", ")}`);
});

test("⚠⚠ every `uiItem` says WHY it is not a conductor action", () => {
  /**
   * `uiItem` is the exception to rule 5 and its `why` is required at the type
   * level — but a type cannot tell a reason from a shrug. Each one has to name a
   * property of the handler (it prompts, it arms placement, it reports into the
   * panel's own note) that a schema-validated action could not carry.
   *
   * ⚠ Length is a proxy and a weak one. What it actually prevents is the
   * one-word placeholder, which is the form this decays into — and it decays
   * quietly, because a `why` is rendered nowhere and nobody sees it rot.
   */
  const short: string[] = [];
  for (const f of files) {
    const src = read(f);
    // `uiItem(<label>, <why>, …)` — the why is the second argument and is always
    // a string literal or a `+` concatenation of them.
    for (const m of src.matchAll(/\buiItem\(\s*[\s\S]{1,200}?,\s*\n?\s*("(?:[^"\\]|\\.)*"(?:\s*\+\s*\n?\s*"(?:[^"\\]|\\.)*")*)/g)) {
      const why = m[1].replace(/"\s*\+\s*"/g, "").replace(/"/g, "");
      if (why.trim().length < 60) short.push(`${f}: “${why.trim()}”`);
    }
  }
  assert.deepEqual(short, [], `uiItem reasons too short to be reasons: ${short.join(" · ")}`);
});

test("⚠ …and that sweep found the uiItems, rather than none", () => {
  // POSITIVE CONTROL: the regex above is the fiddliest thing in this file, and a
  // pattern that matched nothing would pass the test by looking at nothing.
  const count = files.reduce((n, f) => n + (read(f).match(/\buiItem\(/g)?.length ?? 0), 0);
  assert.ok(count >= 6, `only ${count} uiItem calls found — the sweep is not seeing them`);
});
