import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

/**
 * ⚠⚠ EVERY PANEL THAT LISTS ROWS MUST OFFER A ROW MENU.
 *
 * The ROADMAP's "Right-click (context-menu) convention" makes this rule 3, and
 * it had drifted badly: eight panels had a menu and eleven that render rows did
 * not, so identical-looking lists behaved differently depending on which one you
 * were in. Nothing catches that — a missing menu compiles, runs, and simply does
 * nothing on right-click, which is indistinguishable from a menu that failed to
 * open.
 *
 * ⚠ This reads the SOURCE rather than rendering the panels: mounting them needs
 * dockview, React, stores and a document. `panelWiring.test.ts` takes the same
 * approach for the same reason, and — like that file — the parse is asserted
 * NON-VACUOUS below, because a regex that quietly matched nothing would make
 * every assertion here pass.
 */

const DIR = fileURLToPath(new URL(".", import.meta.url));
const files = readdirSync(DIR).filter((f) => f.endsWith(".tsx"));
const read = (f: string) => readFileSync(join(DIR, f), "utf8");

/**
 * Panels with no row list of their own, and why each is exempt.
 *
 * ⚠ An allow-list, not a heuristic. "Does it render rows" cannot be decided by
 * regex — `PropertiesPanel` maps over FIELDS of one selection, `AiPanel` over
 * chat turns — so the exemption is written down with its reason and the default
 * for anything new is "you need a menu".
 */
const EXEMPT: Record<string, string> = {
  "ActivityBar.tsx": "a rail of panel toggles, not a list of documents' contents",
  // ⚠ The HELPER, not a panel: `panelMenu.tsx` is where the background-menu
  // items are BUILT, so it names `ContextMenuItem` and renders `<ContextMenu>`
  // without owning a row or an opener of its own. Its own guards are in
  // `panelMenu.test.ts`, including the preventDefault rule this file checks —
  // which it holds as a pure predicate rather than a regex over a handler.
  "panelMenu.tsx": "the background-menu helper — it builds items for panels, it is not one",
  "PanelTitle.tsx": "shared translated header title helper for panels, not a listing panel",
  "AiPanel.tsx": "a transcript; its turns are not objects with verbs",
  "BottomSheet.tsx": "a container for other panels",
  // ⚠⚠ REASON CORRECTED 2026-08-04. It read "a read-only property sheet, not a
  // list", and both halves were false: the panel maps over EDITABLE_FIELDS and
  // renders `<input onChange=…>`. The exemption still stands, but for
  // `PropertiesPanel`'s reason, not its own — the map is over FIELDS OF ONE
  // DOCUMENT, not over the document's contents. A defensible conclusion resting
  // on a false premise is one nobody can re-check.
  "FileProperties.tsx": "maps over FIELDS of one document, not over its contents",
  "MeasurementsPanel.tsx": "scale controls and property editors for the selection, not rows",
  "PropertiesPanel.tsx": "the property editor for the current selection",
  // ⚠⚠ THIS REASON IS DISPUTED, and the last test in this file keeps it that
  // way. The ROADMAP's Panels section records §845 "Offset as" as a verb on a
  // TOOL's right-click menu, which this exemption says does not exist. Left
  // exempt (removing it would fail the suite over an unresolved question) but
  // no longer left looking settled.
  "ToolsPanel.tsx": "DISPUTED — armed by clicking, allegedly no other verb; ROADMAP §845 disagrees",
  "ViewportPanel.tsx": "hosts the canvas, whose menu lives in Viewport.tsx",
  /** ⚠ Unified Collaboration host — its rows live in `huddles/HuddlesPanel.tsx` and
      `planroom/PlanroomView.tsx`, which this scan cannot see by directory. The tests below
      read both files, so the exemption is backed. */
  "CollabPanel.tsx": "hosts Collaboration (Huddles + Plan Room) — its rows and their menus live in huddles/HuddlesPanel.tsx and planroom/PlanroomView.tsx (checked below)",
  "toolboxParts.tsx": "shared row-rendering helpers for the Takeoff Hanger, which has its own menu",
  /**
   * ⚠ A SECTION of the Redaction panel, not a panel of its own — the same shape
   * as `toolboxParts.tsx` above. It shows one search hit at a time with its own
   * two buttons; a hit is not an object with verbs, and the MARKS it produces
   * land as rows in the Redaction panel's list, which carries the row and
   * background menus this file is about.
   */
  "SearchRedact.tsx": "a section of RedactionPanel; its output is rows in that panel's own list",
  /** ⚠ Same shape: a SECTION of the Signatures panel. Its rows are saved
   *  signatures with their own two buttons, not document objects. */
  "MySignatures.tsx": "a section of SignaturesPanel — saved pictures, not document objects",
  /** ⚠ Same shape: a SECTION of FormsPanel. */
  "FormFieldProperties.tsx": "a section of FormsPanel — property editor for the selected field; FormsPanel owns the row and background menus",
  /**
   * ⚠ Same shape again, and the THIRD section of a panel to land here — a
   * pattern worth naming rather than exempting one more time by hand. Its rows
   * are stored CREDENTIALS with their own two buttons, not objects in the
   * document, so there is nothing a document-object menu could act on.
   */
  "DigitalIds.tsx": "a section of SignaturesPanel — stored credentials, not document objects",
  "AttachmentsPanel.tsx": "dockable panel wrapper — delegates all attachment rows and context menus to FileAttachments.tsx",
  "PrintProductionPanel.tsx": "prepress inspection, output preview toggles, and ink coverage readout, not a document-object list",
};

const panels = files.filter((f) => !(f in EXEMPT));

/**
 * ⚠⚠ **An exemption for a file the scan never reads does nothing, and there was
 * one.** `activityPanels.ts` was exempted "data, not a component" — but `files`
 * only collects `.tsx`, so a `.ts` file can never be in the list and the entry
 * could never have any effect. Harmless in itself; the problem is that a dead
 * entry reads exactly like a live one, so the list looks more considered than
 * it is. Removed, and this guard stops the next one.
 *
 * ⚠ The guard is not new thinking — `panelWiring.test.ts` has had the same
 * check on its own exemption list all along ("every exemption must name a panel
 * that still exists"). It simply had not been carried across, which is its own
 * small lesson about allow-lists: the discipline lived one file away.
 */
test("⚠ every EXEMPT entry names a file the scan actually reads", () => {
  const dead = Object.keys(EXEMPT).filter((f) => !files.includes(f));
  assert.deepEqual(dead, [], `exemptions for files this scan never sees: ${dead.join(", ")}`);
});

test("⚠ the file scan is not vacuous — an empty list makes every test below pass", () => {
  assert.ok(files.length >= 20, `found only ${files.length} panel files`);
  assert.ok(panels.length >= 15, `only ${panels.length} panels after exemptions`);
  // And it must include the panels this test was written for.
  for (const f of ["SpacesPanel.tsx", "LinksPanel.tsx", "SearchPanel.tsx"]) {
    assert.ok(panels.includes(f), `the scan missed ${f}`);
  }
});

test("⚠⚠ every listing panel wires a ContextMenu — rule 3 of the convention", () => {
  const missing = panels.filter((f) => !read(f).includes("<ContextMenu"));
  assert.deepEqual(
    missing,
    [],
    `panels rendering rows with no right-click menu: ${missing.join(", ")}`,
  );
});

test("⚠ a panel that imports ContextMenu must also RENDER it", () => {
  // The failure this catches is a half-finished wiring: the import and the item
  // builder land, the JSX does not, and the menu never appears. TypeScript
  // catches an unused import only while nothing else references the symbol —
  // `type ContextMenuItem` in a builder is enough to keep it "used".
  const half = panels.filter((f) => {
    const src = read(f);
    return src.includes("ContextMenuItem") && !src.includes("<ContextMenu");
  });
  assert.deepEqual(half, [], `panels that build menu items but never render them: ${half.join(", ")}`);
});

test("⚠ every row menu is opened from a preventDefault'd onContextMenu", () => {
  // Without `preventDefault` the browser's own menu opens on top of ours — on
  // the desktop build that is the webview's inspector menu, which is worse than
  // no menu at all.
  //
  // ⚠ TWO SHAPES, and checking only the first reported two innocent panels.
  // Most handlers are inline arrows that call `preventDefault` a line later;
  // the Stamp Collection and Takeoff Hanger delegate to a NAMED opener
  // (`openStampMenu(e, …)`) which preventDefaults in its own body. A rule that
  // only understood the inline form was a probe bug wearing a finding's clothes.
  const bad = panels.filter((f) => {
    const src = read(f);
    if (!src.includes("<ContextMenu")) return false;
    const inline = /onContextMenu=\{\(\w+\)\s*=>\s*\{[\s\S]{0,300}?preventDefault\(\)/.test(src);
    // Delegated: `onContextMenu={(e) => openFooMenu(e, …)}` plus a definition of
    // that name whose first statements include preventDefault.
    const delegated = [...src.matchAll(/onContextMenu=\{[^}]*?\b(\w*[Mm]enu\w*)\s*\(/g)].some((m) => {
      const at = src.indexOf(`const ${m[1]} =`);
      return at !== -1 && src.slice(at, at + 400).includes("preventDefault()");
    });
    return !inline && !delegated;
  });
  assert.deepEqual(bad, [], `panels whose row menu does not suppress the native one: ${bad.join(", ")}`);
});

test("⚠ rule 2 — empty sheet offers insert-at-cursor, and each item drives a REAL tool", () => {
  const src = readFileSync(fileURLToPath(new URL("../viewport/viewportContextMenu.ts", import.meta.url)), "utf8");
  const fn = src.slice(src.indexOf("function insertHereItems"));
  assert.ok(fn.length > 300, "insertHereItems not found — the scan is vacuous");
  for (const id of ["note", "count", "flag", "stamp", "image"]) {
    assert.match(fn, new RegExp(`id: "${id}"`), `no insert-at-cursor entry for the ${id} tool`);
  }
  // ⚠ The guard that matters: each entry must go through the tool, not build a
  // markup. A menu that constructed its own Note would be a second definition of
  // what placing one means, and the two would drift.
  assert.match(fn, /onPointerDown\(pt, ctx\)/, "the insert items must drive the tool, not construct markups");
  // …and it must survive `getTool`'s silent fallback to Select (trap 12).
  assert.match(fn, /tool\.id !== p\.id/, "an id that stops existing would ship a dead menu item");
});

test("⚠ rule 6 — Lock and Properties are mirrored into the menu bar", () => {
  // "Anything worth a right-click is usually worth a menu-bar entry too — and
  // vice-versa — keep them dispatching the same action."
  const src = readFileSync(fileURLToPath(new URL("../MenuBar.tsx", import.meta.url)), "utf8");
  assert.match(src, /markup\.lock/, "Edit has no Lock entry");
  assert.match(src, /label: "Properties"/, "Edit has no Properties entry");
  // The SAME action the canvas menu dispatches, not a second implementation.
  assert.match(src, /panel:open/, "Properties must open the panel through the same bus event");
});

test("⚠⚠ the canvas menu keeps the two verbs the documented baseline ends with", () => {
  // ROADMAP "Standard markup context menu": … Hide · Lock · — · <type verbs> ·
  // — · Properties. Lock and Properties were BOTH missing from every markup type
  // for as long as the baseline has been written down, which is why they are
  // pinned by name rather than left to review.
  const src = readFileSync(fileURLToPath(new URL("../viewport/viewportContextMenu.ts", import.meta.url)), "utf8");
  const menu = src.slice(src.indexOf("function buildMarkupContextItems"));
  assert.ok(menu.length > 500, "buildMarkupContextItems not found — the scan is vacuous");
  assert.match(menu, /label: "Lock"/, "the canvas menu lost Lock");
  assert.match(menu, /label: "Properties"/, "the canvas menu lost Properties");
  // ⚠ And the locked-markup branch must still offer a way BACK. Returning no
  // items made the lock a one-way door on the canvas.
  assert.match(menu, /label: "Unlock"/, "a locked markup has no way to unlock itself again");
});

test("⚠⚠ the ToolsPanel exemption and the ROADMAP still disagree — say so, don't settle it", () => {
  /**
   * An exemption is only as good as its reason, and this one's reason is
   * contested by the repo's own roadmap: the Panels section records §845
   * *"Offset as"* as a verb reached from **a tool's right-click menu**, while
   * the exemption above says a tool "has no other verb" and therefore needs no
   * menu at all. Both cannot be true, and the difference is a whole feature.
   *
   * ⚠ This guard does NOT decide it — `Feature_list.md` §845 does, and that
   * file is gitignored and lives only on the owner's machine. What it prevents
   * is the exemption quietly reverting to a confident sentence while the
   * roadmap still contradicts it, which is exactly how the original claim came
   * to look settled.
   *
   * To close this: read §845. If a tool does carry verbs, delete the exemption
   * and build the menu — the row-menu test above will then demand it. If it
   * does not, correct the ROADMAP line and this test goes with it.
   */
  const roadmapPath = fileURLToPath(new URL("../../../ROADMAP.md", import.meta.url));
  // ⚠ The roadmap is an internal document and is not part of the public repository; where it
  // is absent there is no recorded dispute for this test to hold open.
  if (!existsSync(roadmapPath)) return;
  const roadmap = readFileSync(roadmapPath, "utf8");
  const claimsToolMenu = /tool's right-click menu is not built/.test(roadmap);
  if (!claimsToolMenu) return; // resolved in the ROADMAP — nothing left to hold open
  assert.match(
    EXEMPT["ToolsPanel.tsx"],
    /DISPUTED/,
    "the ROADMAP still records a verb on a tool's right-click menu, so this exemption may not read as settled",
  );
});

test("⚠ the Huddles rows CollabPanel.tsx hosts carry right-click menus, native menu suppressed", () => {
  /* Backs CollabPanel.tsx's exemption above: an exemption for "the rows are elsewhere" is
     only true while elsewhere really has them. */
  const src = readFileSync(fileURLToPath(new URL("../huddles/HuddlesPanel.tsx", import.meta.url)), "utf8");
  assert.ok((src.match(/<ContextMenu/g) ?? []).length >= 2, "HuddlesPanel.tsx renders no row menus — CollabPanel's exemption is false");
  assert.ok((src.match(/onContextMenu=\{\(e\) => \{ e\.preventDefault\(\)/g) ?? []).length >= 2, "a Huddles row menu does not suppress the native one");
});

test("⚠ the Plan Room rows CollabPanel.tsx hosts carry right-click menus, native menu suppressed", () => {
  /* Backs CollabPanel.tsx's exemption above: My Plan Rooms rows, folder rows and file rows
     each open a menu, and each suppresses the native one. */
  const src = readFileSync(fileURLToPath(new URL("../planroom/PlanroomView.tsx", import.meta.url)), "utf8");
  assert.ok((src.match(/<ContextMenu/g) ?? []).length >= 2, "PlanroomView.tsx renders no row menus — PlanroomPanel's exemption is false");
  assert.ok((src.match(/onContextMenu=\{\(e\) => \{ e\.preventDefault\(\)/g) ?? []).length >= 2, "a Plan Room row menu does not suppress the native one");
  assert.ok(/const openMenu = \(e: React\.MouseEvent[^)]*\) => \{ e\.preventDefault\(\)/.test(src), "the folder/file menu opener does not suppress the native one");
});
