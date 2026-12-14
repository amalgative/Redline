import { test } from "node:test";
import { stripComments } from "../../engine/testing/stripComments.ts";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { visible as stageVisible } from "../../licensing/core/stage.ts";
import { ACTIVITY_PANELS, isPanelEnabled, orderActivityPanels } from "./activityPanels.ts";

/**
 * A panel has to cross FIVE registries to be reachable, and four of them are
 * silent whitelists.
 *
 * Adding the Version Control panel meant touching: the `PanelId` union
 * (`shell/ShellContext.tsx`), `TOGGLEABLE` and `DOCK_COMPONENTS` and
 * `DRAWER_WIDTH` (all in `App.tsx`), and `ACTIVITY_PANELS`. Only `DRAWER_WIDTH`
 * is a `Record<PanelId, …>`, so only that one is caught by the compiler —
 * `TOGGLEABLE` is too, but `DOCK_COMPONENTS` is a `Record<string, …>` and
 * `ACTIVITY_PANELS` is a plain array. **A panel missing from either of those
 * two compiles, runs, and simply never opens** — the exact shape of the
 * `markupPatch` / `TIER_A` / `getTool` family the HANDOFF keeps finding.
 *
 * ⚠ This reads the SOURCE rather than importing `App.tsx`, which pulls in
 * dockview, React and the whole shell. The parse is asserted non-vacuous below:
 * a regex that silently matched nothing would make every assertion here pass.
 */

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const HERE = fileURLToPath(new URL(".", import.meta.url));
const DOCK_LAYOUT = read("../shell/dockLayout.tsx");
const SHELL = read("../shell/ShellContext.tsx");

/** Ids inside a `Record<PanelId, …>`-shaped object literal named `name`. */
function keysOf(source: string, name: string): string[] {
  const start = source.indexOf(`const ${name}`);
  assert.notEqual(start, -1, `${name} not found in the source`);
  // ⚠ The `{` of the VALUE, not the first `{` after the name — these are
  // declared `const TOGGLEABLE: Record<PanelId, { title: string; … }> = {`, so
  // the first brace belongs to the TYPE. Taking it parsed zero keys, and the
  // non-vacuity test below is what said so.
  const eq = source.indexOf("= {", start);
  assert.notEqual(eq, -1, `${name} has no object literal`);
  const open = eq + 2;
  let depth = 0;
  let end = open;
  for (let i = open; i < source.length; i++) {
    if (source[i] === "{") depth++;
    else if (source[i] === "}") {
      depth--;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  const body = source.slice(open, end);
  // Top-level keys only: `foo:` or `"foo-bar":` at the start of a line.
  return [...body.matchAll(/^\s{2}(?:"([a-z0-9-]+)"|([a-z0-9-]+)):/gm)].map((m) => m[1] ?? m[2]);
}

// ⚠ The trailing `;` is optional: the LAST member of the union carries one,
// and requiring its absence silently dropped whichever id happened to be last.
const panelIds = [...SHELL.matchAll(/^\s*\|\s*"([a-z0-9-]+)";?\s*$/gm)].map((m) => m[1]);
const toggleable = keysOf(DOCK_LAYOUT, "TOGGLEABLE");
const drawerWidth = keysOf(DOCK_LAYOUT, "DRAWER_WIDTH");
const dockComponents = keysOf(DOCK_LAYOUT, "DOCK_COMPONENTS");
/**
 * The panels that must be fully wired.
 *
 * ## ⚠⚠⚠ THIS WAS `stage === "shipped"` — A SECOND COPY OF A RULE `stage.ts` OWNS
 *
 * `licensing/core/stage.ts` exports `enabled(stage, channel)` and defines it as
 * *`visible(…) && (stage === "shipped" || stage === "preview")`* — **`preview`
 * is enabled**, because it means *"built enough to try; visible in dev and beta,
 * hidden in release"*. This file hard-coded a binary instead, and the two
 * disagreed the moment a panel was actually marked `preview`.
 *
 * ⚠⚠ **And the disagreement was internal, not just with the module**: with a
 * `preview` panel present, the test below demanded it be a `PanelId` while
 * *"a DISABLED activity entry must NOT be a PanelId"* demanded it not be. Both
 * could not pass. The pair had never had an input that could tell them apart —
 * the first `preview` panel in the file is `collaboration`, added 2026-09-10.
 *
 * ▶ Same class as the sibling-name list `collabProtocolDrift` now cross-checks:
 * a duplicated rule drifts from its owner, and the fix is to ask the owner.
 * ⚠ `"dev"` is the channel because that is where a preview panel is reachable;
 * asking about `release` would answer a different question.
 */
/* ⚠ 2026-09-13: through `isPanelEnabled(p, "dev")`, not `stageEnabled(p.stage, …)`.
   The panel rule gained `deferred`, which `activityPanels.ts` owns; asking
   `stage.ts` directly would be a copy that cannot see it. In `dev` the two agree
   today by construction — this keeps them agreeing if that ever changes. */
const enabledActivity = ACTIVITY_PANELS.filter((p) => isPanelEnabled(p, "dev")).map((p) => p.id);

test("⚠ the source scan is not vacuous — a regex matching nothing makes every test below pass", () => {
  assert.ok(panelIds.length >= 15, `parsed only ${panelIds.length} PanelIds`);
  assert.ok(toggleable.length >= 15, `parsed only ${toggleable.length} TOGGLEABLE keys`);
  assert.ok(drawerWidth.length >= 15, `parsed only ${drawerWidth.length} DRAWER_WIDTH keys`);
  assert.ok(dockComponents.length >= 15, `parsed only ${dockComponents.length} DOCK_COMPONENTS keys`);
  // And it must have found the panel this test was written for.
  assert.ok(panelIds.includes("version-control"), "the PanelId scan missed version-control");
});

test("⚠⚠ every ENABLED activity-bar panel has a dock component — or its button does nothing", () => {
  // `DOCK_COMPONENTS` is a `Record<string, …>`, so it is NOT exhaustive-checked:
  // a missing panel toggles into the dock and renders nothing.
  // ⚠ Measured, so the claim stays honest: deleting the entry today DOES trip
  // the compiler — but only incidentally, because it leaves `VersionPanel`
  // imported and unused. Register the component anywhere else, or keep the
  // import for any other reason, and that signal disappears while this test
  // still fires.
  const missing = enabledActivity.filter((id) => !dockComponents.includes(id));
  assert.deepEqual(missing, [], `enabled panels with no dock component: ${missing.join(", ")}`);
});

test("⚠ every enabled activity-bar panel is a PanelId and is TOGGLEABLE", () => {
  const notAPanelId = enabledActivity.filter((id) => !panelIds.includes(id));
  assert.deepEqual(notAPanelId, [], `enabled activity entries that are not PanelIds: ${notAPanelId.join(", ")}`);
  const notToggleable = enabledActivity.filter((id) => !toggleable.includes(id));
  assert.deepEqual(notToggleable, [], `enabled panels missing from TOGGLEABLE: ${notToggleable.join(", ")}`);
});

test("TOGGLEABLE, DRAWER_WIDTH and the PanelId union agree exactly", () => {
  assert.deepEqual([...toggleable].sort(), [...panelIds].sort());
  assert.deepEqual([...drawerWidth].sort(), [...panelIds].sort());
});

test("⚠ a DISABLED activity entry must NOT be a PanelId — a stub cannot be toggled", () => {
  // The inverse mistake: promoting a panel to `stage: "shipped"` without
  // building it.
  // Those ids are deliberately absent from `PanelId`, so the compiler catches
  // the flip — this pins that the stubs really are still stubs.
  /* ⚠ The inverse of `enabledActivity` above, through the SAME predicate — so
     the two cannot disagree about what a stub is. A `preview` panel is built and
     toggleable; only `planned` and `internal` are stubs. */
  const stubs = ACTIVITY_PANELS.filter((p) => !isPanelEnabled(p, "dev")).map((p) => p.id);
  const wrong = stubs.filter((id) => panelIds.includes(id));
  assert.deepEqual(wrong, [], `disabled stubs that are already PanelIds: ${wrong.join(", ")}`);
});

test("⚠ the §H2 Version Control panel crossed all five registries", () => {
  // The panel this test was written for, named explicitly so a regression
  // fails by name rather than as one entry in a diff.
  assert.ok(panelIds.includes("version-control"), "missing from the PanelId union");
  assert.ok(toggleable.includes("version-control"), "missing from TOGGLEABLE");
  assert.ok(drawerWidth.includes("version-control"), "missing from DRAWER_WIDTH");
  assert.ok(dockComponents.includes("version-control"), "missing from DOCK_COMPONENTS");
  assert.ok(enabledActivity.includes("version-control"), "not enabled in ACTIVITY_PANELS");
  assert.match(DOCK_LAYOUT, /const VersionPanel = lazy\(\(\) => import\(["']\.\.\/panels\/VersionPanel["']\)/, "VersionPanel is not imported");
});

test("⚠ the §H6 Signatures panel crossed all five registries", () => {
  assert.ok(panelIds.includes("signatures"), "missing from the PanelId union");
  assert.ok(toggleable.includes("signatures"), "missing from TOGGLEABLE");
  assert.ok(drawerWidth.includes("signatures"), "missing from DRAWER_WIDTH");
  assert.ok(dockComponents.includes("signatures"), "missing from DOCK_COMPONENTS");
  assert.ok(enabledActivity.includes("signatures"), "not enabled in ACTIVITY_PANELS");
  assert.match(DOCK_LAYOUT, /const SignaturesPanel = lazy\(\(\) => import\(["']\.\.\/panels\/SignaturesPanel["']\)/, "SignaturesPanel is not imported");
});

/**
 * ⚠⚠ **INVERTED 2026-09-09 (rule 17).** This asserted the panel carried a
 * disclaimer saying *"Nothing here has been checked cryptographically… never
 * shown as valid or invalid"*. Verification shipped (`pdf/verify.rs`), the
 * sentence became false, and the test failed by design.
 *
 * ▶ It guards the same property for the new situation, and the property never
 * changed: **the panel must state on screen what it does NOT check.** §H6.4's
 * worst error is calling a good signature bad; the mirror error is letting a
 * reader think everything was checked when revocation and chain building were
 * not. ⚠ The SENTENCE is guarded because that is the whole feature — a panel
 * that quietly dropped it would look finished and mislead somebody about a
 * signed contract.
 */
test("⚠⚠ the Signatures panel says on screen what it does NOT check", () => {
  const panel = read("./SignaturesPanel.tsx");
  assert.match(panel, /revoked/i, "the revocation caveat is gone — the panel now implies it checked");
  assert.match(panel, /chain/i, "the chain-building caveat is gone");
  assert.match(panel, /reported\s*\n?\s*stolen/, "the plain-English consequence is gone");
  // ⚠ And an UNCHECKED signature must still degrade to the honest wording, not
  // the alarming one — a browser build has no Rust side at all.
  const engine = read("../../engine/sign/signatures.ts");
  assert.match(engine, /could not check the signature cryptographically/,
    "the no-findings fallback no longer says it did not check");
  assert.match(engine, /neither confirmed nor rejected/, "…and no longer says it passes no judgement");
  // The state that can be established from bytes alone must still read as a fact.
  assert.match(panel, /Changed after signing/, "the modified-after wording is gone");
  // ⚠⚠ And the two failure sentences must stay DIFFERENT: a changed document
  // and a signature that is not the signer's are not the same news.
  assert.match(panel, /The signed bytes have changed/, "the invalid-digest wording is gone");
  assert.match(panel, /was not made by the certificate it names/, "the invalid-signature wording is gone");
});

/**
 * ⚠⚠⚠ **A SCROLL CONTAINER THAT CANNOT SCROLL, AND NOTHING COULD SEE IT.**
 *
 * `.pnl-scroll` sets `gap: 0` and nothing else; `.pnl-body` is what carries
 * `overflow-y: auto`. A panel written with the bare `pnl-scroll` therefore looks
 * right, passes `classNames.test.ts` (the class DOES resolve), passes every unit
 * test (they do not render), and silently makes everything below the fold
 * unreachable.
 *
 * ▶ The Signatures panel shipped that way and it was found by trying to READ a
 * signature verdict in the built app and failing. ⚠ This is the `TIER_A` /
 * `markupPatch` shape again: a name that promises a behaviour it does not carry.
 */
test("⚠⚠ a panel that scrolls uses `pnl-body`, not `pnl-scroll` alone", () => {
  const files = readdirSync(HERE).filter((f) => f.endsWith(".tsx"));
  const bare: string[] = [];
  for (const f of files) {
    const src = read(`./${f}`);
    for (const m of src.matchAll(/className="([^"]*\bpnl-scroll\b[^"]*)"/g)) {
      const classes = m[1].split(/\s+/);
      if (classes.includes("pnl-body")) continue;
      // ⚠ An inline `overflowY` is an explicit, visible choice and counts —
      // `AiPanel` does exactly that because it also pins `flex` and `minHeight`.
      if (/overflowY/.test(src.slice(m.index ?? 0, (m.index ?? 0) + 220))) continue;
      bare.push(`${f}: className="${m[1]}"`);
    }
  }
  assert.deepEqual(
    bare,
    [],
    "these carry `pnl-scroll` with nothing that actually scrolls, so their content is unreachable below the fold. " +
      "Add `pnl-body`, or set overflowY inline and mean it.",
  );
});

/** ⚠ …and the premise is measured, not assumed: `pnl-scroll` really does not
 *  scroll on its own, and `pnl-body` really does. */
test("⚠ the stylesheet still says what the guard above assumes", () => {
  const css = read("../../theme/tokens.css");
  const scroll = css.slice(css.indexOf(".pnl-scroll {"), css.indexOf(".pnl-scroll {") + 120);
  assert.ok(!/overflow/.test(scroll), `.pnl-scroll has gained an overflow rule — the guard above is now wrong:\n${scroll}`);
  const body = css.slice(css.indexOf(".pnl-body {"), css.indexOf(".pnl-body {") + 200);
  assert.match(body, /overflow-y:\s*auto/, ".pnl-body no longer scrolls, so nothing does");
});

test("⚠ every class the Signatures panel uses EXISTS in the stylesheet", () => {
  // Same guard as Version Control's below, for the same reason: an invented
  // `pnl-` class passes all five gates and renders as an unstyled white box.
  const panel = read("./SignaturesPanel.tsx");
  const css = read("../../theme/tokens.css");
  const used = new Set<string>();
  for (const m of panel.matchAll(/className=\{?[`"]([^`"]*)[`"]/g)) {
    for (const cls of m[1].split(/\s+/)) {
      if (cls && !cls.includes("${") && cls.startsWith("pnl-")) used.add(cls);
    }
  }
  assert.ok(used.size >= 8, `only ${used.size} classes parsed — the scan is vacuous`);
  const missing = [...used].filter((c) => !css.includes(`.${c}`));
  assert.deepEqual(missing, [], `classes used by SignaturesPanel that do not exist: ${missing.join(", ")}`);
});

test("⚠ every class the Version Control panel uses EXISTS in the stylesheet", () => {
  // Found by opening the page: the first version invented `pnl-row`,
  // `pnl-badge`, `pnl-note--error` and four others. All five gates passed and
  // the panel rendered as unstyled white boxes. `pnl-flag-chip` was worse — it
  // exists, but it is a 13×9px flag-shaped colour swatch with a `clip-path`,
  // so it sliced the word "current" into "curre:".
  const panel = read("./VersionPanel.tsx");
  const css = read("../../theme/tokens.css");
  const used = new Set<string>();
  for (const m of panel.matchAll(/className=\{?[`"]([^`"]*)[`"]/g)) {
    for (const cls of m[1].split(/\s+/)) {
      // Skip template holes and the conditional suffixes appended in JSX.
      if (cls && !cls.includes("${") && cls.startsWith("pnl-")) used.add(cls);
    }
  }
  assert.ok(used.size >= 8, `only ${used.size} classes parsed — the scan is vacuous`);
  const missing = [...used].filter((c) => !css.includes(`.${c}`));
  assert.deepEqual(missing, [], `classes used by VersionPanel that do not exist: ${missing.join(", ")}`);
});

/* ─────────────────────────────────────────────────────────────────────────
 * Panel chrome — a toolbar that is HIDDEN is a capability nobody can find.
 * ───────────────────────────────────────────────────────────────────────── */

test("⚠⚠ the Version Control toolbar is NOT hidden behind a condition", () => {
  // ⚠ Found by opening the panel with no document: it rendered with no toolbar
  // at all, because the whole block was wrapped in `{amedPath && …}`. That is
  // what "the Version Control panel has no toolbar" meant — not that the
  // buttons were absent from the source, but that the COMMONEST state showed
  // none of them.
  //
  // ⚠ It also contradicts this repo's own convention, which the §H7 panels
  // state outright: *the control is DISABLED, not merely explained*. A hidden
  // capability is unfindable; a disabled one with a reason teaches what to do.
  const src = read("./VersionPanel.tsx");
  const at = src.indexOf('className="pnl-toolbar"');
  assert.ok(at > 0, "the toolbar moved — this scan is looking at nothing");
  // Nothing between the panel's single `return (` and the toolbar may gate it.
  const between = src.slice(src.indexOf("return ("), at);
  assert.ok(
    !/\{\s*\w+\s*&&\s*\(?\s*$/m.test(between.split("\n").slice(-6).join("\n")),
    "the toolbar is wrapped in a conditional again — it will vanish in the empty state",
  );
  assert.ok(!/\{amedPath && \(/.test(between), "`{amedPath && (` is back around the toolbar");
});

test("⚠ every Version Control toolbar button states WHY it is unavailable", () => {
  // §H7's rule, applied here: the reason belongs on the control. A disabled
  // button with no title is a dead end — the user cannot tell whether it is
  // broken, unimplemented, or waiting on something they could do.
  const src = read("./VersionPanel.tsx");
  const at = src.indexOf('className="pnl-toolbar"');
  const block = src.slice(at, src.indexOf("</div>", at));
  const buttons = block.split("<button").slice(1);
  assert.equal(buttons.length, 3, `expected 3 toolbar buttons, found ${buttons.length}`);
  for (const b of buttons) {
    assert.ok(/disabled=\{/.test(b), "a toolbar button has no disabled state");
    assert.ok(/title=\{/.test(b), "a toolbar button gives no reason when disabled");
    assert.ok(/commitBlocked/.test(b), "the reason must come from the single `commitBlocked` source");
  }
});

test("⚠ the blocked reason is ONE source, so tooltip and body cannot drift", () => {
  const src = read("./VersionPanel.tsx");
  // Declared once, consumed by every button. Two hand-written sentences for one
  // state is how a panel ends up explaining itself two different ways.
  assert.equal((src.match(/const commitBlocked/g) ?? []).length, 1);
  assert.match(src, /no \.amed project file yet/, "the no-project case must name what to do");
});

test("⚠ HistoryPanel has no toolbar, and that is CORRECT — do not add one", () => {
  // Feature_list.md §304 specifies Undo History as a LIST: "Shows the sequence
  // of recent, unsaved operations … Selecting an operation from the list will
  // undo that operation and all the operations that were performed afterward."
  // It specifies no controls, and Undo/Redo already exist in the Edit menu and
  // the main toolbar. Adding a panel toolbar would be inventing UI the spec
  // does not describe — the same call the HANDOFF records for cutout labels.
  //
  // ⚠ This test exists so the next person to read "History has no toolbar" on a
  // backlog finds the reasoning instead of repeating the investigation.
  const src = read("./HistoryPanel.tsx");
  assert.ok(!src.includes('className="pnl-toolbar"'), "a toolbar was added — check Feature_list §304 first");
  assert.match(src, /undoTo\(/, "the list must still restore to a state — that IS the feature");
});

test("⚠⚠ every DISABLED control in the Folder panel says why, on itself", () => {
  // ⚠ "Explorer > Open Folder is greyed out" was reported as a bug. The button
  // is correctly disabled without Tauri — but it carried NO title, so hovering
  // said nothing and the explanation sat in the body where it did not connect.
  // The panel's own File Exchange button already did this correctly, which
  // makes the omission an oversight rather than a decision.
  const src = read("./FolderPanel.tsx");
  const blocks = src.split("<button").slice(1);
  const missing: string[] = [];
  for (const b of blocks) {
    const head = b.slice(0, b.indexOf(">"));
    if (!/disabled=\{/.test(head)) continue;          // enabled controls need no reason
    if (!/title=/.test(head)) missing.push(head.replace(/\s+/g, " ").slice(0, 70));
  }
  assert.deepEqual(missing, [], `disabled controls with no reason:\n  ${missing.join("\n  ")}`);
});

test("⚠ the Folder panel's blocked reason NAMES the command that fixes it", () => {
  // ⚠ The least obvious part of the cause, and the actionable half: `tauri dev`
  // serves the app at the SAME URL as the plain vite server (devUrl is
  // http://localhost:1420), so "I am looking at localhost:1420" does not tell
  // you which runtime you have — and in a browser every filesystem control is
  // inert with nothing said.
  const src = read("./FolderPanel.tsx");
  assert.equal((src.match(/const explorerBlocked/g) ?? []).length, 1, "one source for the reason");
  // ⚠ Scoped to the REASON ITSELF, not the file. A mutant that removed the
  // command from `explorerBlocked` survived the file-wide version, because the
  // same words also appear in the body JSX — so the assertion passed while the
  // tooltip, the thing actually complained about, said nothing useful.
  const at = src.indexOf("const explorerBlocked");
  const decl = src.slice(at, src.indexOf(";", src.indexOf('"', at)) + 1);
  assert.match(decl, /npm run tauri dev/, "the reason ON THE CONTROL must name the fix");
});

/* ─────────────────────────────────────────────────────────────────────────
 * Right-click — the ROADMAP's "context-menu convention", rule 3.
 * ───────────────────────────────────────────────────────────────────────── */

test("⚠ the Bookmarks row menu follows the standard panel-row baseline", () => {
  // ROADMAP "Standard panel-row menu": <primary> · CRUD · Move · <specific>.
  // Keeping the ORDER identical across panels is what makes a right-click
  // predictable — a menu with the same verbs in a different order is a new
  // menu to learn.
  const src = read("./BookmarksPanel.tsx");
  const at = src.indexOf("const rowMenuItems");
  assert.ok(at > 0, "the row menu is gone");
  const block = src.slice(at, src.indexOf("];", at));
  const labels = [...block.matchAll(/label: "([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(labels, [
    "Go to page",
    "Add bookmark…",
    "Rename…",
    "Delete",
    "Move up",
    "Move down",
    "Indent",
    "Outdent",
    "Set target to current page",
  ]);
});

test("⚠⚠ every row-menu item reuses the TOOLBAR's handler, never a second implementation", () => {
  // ROADMAP rule 6, applied sideways: the menu and the toolbar must dispatch
  // the same thing, or they drift into doing different work under one name.
  // Each item names an existing handler rather than rebuilding the verb.
  const src = read("./BookmarksPanel.tsx");
  const at = src.indexOf("const rowMenuItems");
  const block = src.slice(at, src.indexOf("];", at));
  for (const fn of ["addBookmark", "renameBookmark", "deleteBookmark", "nudge", "indent", "outdent", "setDestination"]) {
    assert.ok(block.includes(fn), `the menu does not reuse ${fn} — is it a second implementation?`);
  }
});

test("⚠⚠ right-click SELECTS the row before opening — or the menu acts on another bookmark", () => {
  // Every item acts on `focusedKey`. A menu opened on a row the user had not
  // selected would silently act on a different bookmark — the Pages panel sets
  // the current page in its own handler for exactly this reason.
  const src = read("./BookmarksPanel.tsx");
  // ⚠ The ROW's handler, matched on its inline-arrow shape. A bare
  // `indexOf("onContextMenu")` used to be enough and no longer is: the panel now
  // has TWO context-menu surfaces, and the body's `onContextMenu={bgMenu.open}`
  // is written first, so the naive search read the background opener and
  // reported the row as broken. A probe that finds the wrong handler fails
  // exactly like the defect it was written for.
  const at = src.indexOf("onContextMenu={(e) => {");
  assert.ok(at > 0, "the row lost its context menu");
  const handler = src.slice(at, src.indexOf("}}", at));
  assert.match(handler, /preventDefault/, "the browser menu will open on top");
  assert.match(handler, /setFocusedKey\(key\)/, "the row is not selected before the menu opens");
});

/**
 * ⚠⚠ **A panel that reads the imperative `docRegistry` must subscribe to
 * something, or it shows the user a stale document.**
 *
 * `docRegistry` holds a document's renderer, its PDF BYTES and its bookmark
 * outline. None of it is in a store, so mutating any of it **re-renders
 * nothing**: each panel refreshed only when IT had made the edit.
 *
 * Measured in the browser on `BB_test.pdf`, 2026-07-28 — all with the
 * engine agreeing and no error anywhere:
 *   - `bookmark.create` wrote a bookmark; the Bookmarks panel still read "No
 *     bookmarks in this document." (fixed first; `bookmarks:changed`)
 *   - `document.setProperties` set title "STALE PANEL PROBE" / author
 *     "Conductor"; File Properties still showed "" and "the owner".
 *   - `form.addField` created `ProbeField`; Forms still read "No form fields on
 *     this page."
 *   - `bookmark.create` at page 0; the Markups List Bookmark column still read
 *     "—" for all 74 markups on that page. Clicking any sort header made it
 *     appear — the data had been there the whole time.
 *
 * Since §H1.8 the AI, the MCP bridge and Action Wizard macros dispatch the same
 * actions the panels do, so each instance reads as *"the assistant did
 * nothing"*. **Nothing else catches this**: it type-checks, it builds, every
 * test passes, and only the screen shows it — so the guard is here.
 *
 * A new panel that reads `docRegistry` and subscribes to nothing fails this
 * test. Fixing it means subscribing, or adding it to `HANDLERS_ONLY` with a
 * reason.
 */

/** Panels that touch `docRegistry` only inside EVENT HANDLERS — they read it
 *  when the user acts, never to decide what to render, so there is nothing for
 *  a notification to refresh. ⚠ Each entry states why, and a panel that starts
 *  rendering from the registry must come off this list. */
const HANDLERS_ONLY: Record<string, string> = {
  // ⚠ Empty ON PURPOSE, and it must stay a real list rather than being deleted.
  // VersionPanel was here — it renders from the `.amed` store rather than
  // `docRegistry`, so this sweep never covered it, and `version.commit` from the
  // conductor left it reading "No versions yet" exactly as the others did. It is
  // fixed (`version:changed`, emitted by the store wrapper), so the exemption is
  // gone. The next panel that needs one gets it here, WITH its reason.
};

/** Events that mean "a doc's imperative runtime changed, re-read it". */
const REFRESH_EVENTS = ["document:bytesChanged", "bookmarks:changed", "pages:changed", "version:changed"];

function panelSources(): [string, string][] {
  const dir = fileURLToPath(new URL(".", import.meta.url));
  return readdirSync(dir)
    .filter((f) => f.endsWith(".tsx"))
    .map((f) => [f, readFileSync(join(dir, f), "utf8")] as [string, string]);
}

test("⚠⚠ every panel that RENDERS from docRegistry subscribes to a refresh event", () => {
  const offenders: string[] = [];
  for (const [name, src] of panelSources()) {
    if (!/docRegistry\.get\(/.test(src)) continue;
    if (name in HANDLERS_ONLY) continue;
    if (!REFRESH_EVENTS.some((e) => src.includes(`bus.on("${e}"`))) offenders.push(name);
  }
  assert.deepEqual(
    offenders,
    [],
    `these read the imperative docRegistry and are told nothing when it changes, so a ` +
      `conductor action (the AI, the MCP bridge, an Action Wizard macro) leaves them ` +
      `showing the old document:\n  ${offenders.join("\n  ")}`,
  );
});

test("⚠ the panel scan is not vacuous — and it SEES a panel with no subscription", () => {
  // A sweep that matched no files, or that counted any `bus.on` as a refresh,
  // would report clean while the bug was everywhere. Assert both directions.
  const panels = panelSources();
  assert.ok(panels.length > 20, `only walked ${panels.length} panels`);
  const readers = panels.filter(([, s]) => /docRegistry\.get\(/.test(s)).map(([n]) => n);
  for (const must of ["FileProperties.tsx", "FileAttachments.tsx", "FormsPanel.tsx", "MarkupsListPanel.tsx"]) {
    assert.ok(readers.includes(must), `${must} is no longer seen as a docRegistry reader`);
  }
  // The known-bad shape: reads the registry, subscribes only to something that
  // is NOT a refresh event. This is what FormsPanel looked like before the fix
  // (it had `bus.on("forms:fieldPicked")` and nothing else) and the sweep must
  // not be fooled by the bare presence of `bus.on`.
  const KNOWN_BAD = `docRegistry.get(id); bus.on("forms:fieldPicked", () => {});`;
  assert.ok(
    !REFRESH_EVENTS.some((e) => KNOWN_BAD.includes(`bus.on("${e}"`)),
    "the sweep counts any bus.on as a refresh — it would have passed on the original bug",
  );
  // And every exemption must name a panel that still exists — an entry left
  // behind for a deleted panel silently stops covering nothing at all.
  for (const name of Object.keys(HANDLERS_ONLY)) {
    assert.ok(panels.some(([n]) => n === name), `${name} is exempted but no longer exists`);
  }
});

/**
 * ⚠ **Row menus for Layers, Markups List and Sets** — the ROADMAP's right-click
 * convention names five row panels, and these were the three still without one.
 * Bookmarks is the worked example; these follow its shape.
 *
 * The convention's own rules, as assertions:
 *   3. each row type gets a menu with its CRUD + the panel's primary verbs
 *   4. selection-count aware
 *   6. the menu dispatches what the toolbar/row control dispatches
 *
 * ⚠ Reading the SOURCE, like every other test in this file, because importing
 * these panels pulls in dockview, React and the shell. Non-vacuity is asserted.
 */
const ROW_MENU_PANELS = ["LayersPanel.tsx", "MarkupsListPanel.tsx", "SetsPanel.tsx"] as const;

/**
 * The body of a panel's `rowMenuItems`, and ONLY that.
 *
 * ⚠⚠ An earlier version looked for `\n  };` alone. Layers and Sets write the
 * menu as `=> [ … ];`, so that ran past the end of the function and swept in the
 * whole component — which still contains every handler name, from its own
 * definition. The "does it reuse the handler?" test therefore PASSED with the
 * menu rebuilding the verb inline. A mutant that replaced `removeLayer(l)` with
 * a fresh `new DeleteLayerCommand(...)` survived, which is how this was found.
 */
function rowMenuBlock(src: string, name: string): string {
  const at = src.indexOf("const rowMenuItems");
  assert.notEqual(at, -1, `${name}: no rowMenuItems`);
  const ends = ["\n  ];", "\n  };"].map((t) => src.indexOf(t, at)).filter((i) => i > 0);
  assert.ok(ends.length, `${name}: rowMenuItems has no recognisable end`);
  const block = src.slice(at, Math.min(...ends));
  // ⚠ Self-check: a boundary that overshoots makes every assertion below
  // vacuous, and the overshoot is silent — it just reads more file.
  assert.ok(block.length < 4000, `${name}: rowMenuItems block is ${block.length} chars — the end marker overshot`);
  assert.ok(
    !block.includes("return (") && !block.includes("<div"),
    `${name}: the extracted block ran into the component's render`,
  );
  // ⚠⚠ COMMENTS STRIPPED, and this is not tidiness. The block above documents
  // why Delete is disabled on the last layer, and that comment NAMES
  // `removeLayer` — so "does the menu call removeLayer?" was satisfied by the
  // prose while a mutant rebuilt the verb inline. The mutant survived twice
  // before this line existed. A guard that a doc comment can keep green is
  // measuring the documentation, not the code.
  return stripComments(block);
}



test("⚠ Layers, Markups List and Sets each have a ROW context menu", () => {
  for (const name of ROW_MENU_PANELS) {
    const src = read(`./${name}`);
    assert.match(src, /onContextMenu=/, `${name} has no row context menu`);
    assert.match(src, /rowMenuItems/, `${name} has no row menu item list`);
    assert.match(src, /<ContextMenu/, `${name} never renders the menu`);
  }
});

test("⚠⚠ every row menu PREVENTS the browser menu and records WHICH row", () => {
  // A menu that opens without knowing its row acts on whatever was selected
  // before — the defect the Bookmarks entry calls out by name.
  for (const name of ROW_MENU_PANELS) {
    const src = read(`./${name}`);
    const at = src.indexOf("onContextMenu=");
    const handler = src.slice(at, src.indexOf("}}", at));
    assert.match(handler, /preventDefault/, `${name}: the browser menu will open on top`);
    assert.match(
      handler,
      /set(Row)?Menu\(\{[^}]*(id|index):/,
      `${name}: the menu does not record which row it was opened on`,
    );
  }
});

test("⚠⚠ every row-menu item REUSES the panel's own handler, never a second implementation", () => {
  // Convention rule 6. Each item names an existing handler rather than
  // rebuilding the verb — the same assertion the Bookmarks menu carries.
  const expected: Record<string, string[]> = {
    "LayersPanel.tsx": ["setActive", "addLayer", "startRename", "removeLayer", "move", "toggleVisible", "toggleLocked", "togglePrintable", "assignSelection"],
    "SetsPanel.tsx": ["goTo", "removeEntry"],
    "MarkupsListPanel.tsx": ["setSelection", "patch", "DeleteMarkupsCommand"],
  };
  for (const [name, fns] of Object.entries(expected)) {
    const src = read(`./${name}`);
    const block = rowMenuBlock(src, name);
    for (const fn of fns) {
      assert.ok(block.includes(fn), `${name}: the menu does not reuse ${fn} — is it a second implementation?`);
    }
  }
});

test("⚠ the row menu resolves its target at RENDER time, not at open time", () => {
  // Holding the object would leave the menu acting on a row that a rename, a
  // delete or a re-sort had already moved or removed.
  for (const name of ROW_MENU_PANELS) {
    const src = read(`./${name}`);
    const at = src.indexOf("<ContextMenu");
    const before = src.slice(Math.max(0, at - 700), at);
    assert.match(
      before,
      /\.(findIndex|find)\(|entries\[/,
      `${name}: the menu holds its target instead of re-resolving it`,
    );
  }
});

test("⚠ the Markups List row menu is SELECTION-COUNT aware (convention rule 4)", () => {
  const block = rowMenuBlock(read("./MarkupsListPanel.tsx"), "MarkupsListPanel.tsx");
  assert.match(block, /selection\.length > 1/, "a multi-row selection is ignored");
  assert.match(block, /suffix/, "the menu does not say how many rows it will act on");
});

test("⚠ the row-menu scan is not vacuous — it reads real files and would SEE a missing menu", () => {
  for (const name of ROW_MENU_PANELS) {
    assert.ok(read(`./${name}`).length > 2000, `${name} read as suspiciously short`);
  }
  // A panel with no row menu must fail the first assertion — prove the matcher
  // is not satisfied by any file at all.
  const noMenu = read("./FileProperties.tsx");
  assert.ok(!/onContextMenu=/.test(noMenu), "the probe cannot tell a panel WITHOUT a row menu apart");
});

test("⚠⚠ the row-menu block strips COMMENTS — prose must not satisfy a code assertion", () => {
  // The failure this prevents, stated as a fixture: a comment that names the
  // handler while the code does something else entirely.
  const fake = [
    "const rowMenuItems = (l: Layer): ContextMenuItem[] => [",
    "  // \u26a0 `removeLayer` reassigns orphaned markups before deleting.",
    "  { label: \"Delete\", onClick: () => somethingElse(l) },",
    "  ];",
  ].join("\n");
  const block = rowMenuBlock(fake, "fixture");
  assert.ok(!block.includes("removeLayer"), "a handler named only in a comment still satisfies the guard");
  assert.ok(block.includes("somethingElse"), "the stripper ate the code as well as the comment");
});

/**
 * ⚠⚠ **Every disabled activity-bar stub must say WHY, on both surfaces.**
 *
 * Four of the 23 entries are stubs (Signatures, Collaboration, 3D Model,
 * Palettes). The rail said only *"<label> (coming soon)"* and the Window ▸
 * Activity Bar row said **nothing at all** — so a greyed icon was
 * indistinguishable from a broken button, and clicking it did nothing with no
 * explanation.
 *
 * This is the rule the codebase already applies everywhere else: the Folder
 * panel's disabled button NAMES the command that fixes it, and
 * `permissionsUi.test.ts` asserts a disabled control's tooltip IS the engine's
 * own refusal sentence. The activity bar was the one place it had not reached.
 */

test("⚠⚠ every UNFINISHED activity panel carries a reason", () => {
  // ⚠ Still required even though `planned` panels are now HIDDEN outside a dev
  // build: the reason is what a developer reads on the rail, and it is the only
  // record of what the panel is meant to become.
  const missing = ACTIVITY_PANELS.filter((p) => p.stage !== "shipped" && !p.reason?.trim()).map((p) => p.id);
  assert.deepEqual(missing, [], `these greyed icons explain nothing: ${missing.join(", ")}`);
});

test("⚠ the reason is SPECIFIC — 'coming soon' is what it replaced", () => {
  for (const p of ACTIVITY_PANELS.filter((x) => x.stage !== "shipped")) {
    const r = p.reason ?? "";
    assert.doesNotMatch(r, /coming soon/i, `${p.id}: still the generic message`);
    // "Not built yet" alone says nothing the greying did not. It must go on to
    // say what the panel WILL be, or what it needs.
    assert.ok(r.replace(/not built yet/i, "").replace(/[—-]/g, "").trim().length > 12,
      `${p.id}: the reason adds nothing beyond "not built"`);
  }
});

test("⚠ a SHIPPED panel has no reason — a live panel with a refusal reads as broken", () => {
  const bogus = ACTIVITY_PANELS.filter((p) => p.stage === "shipped" && p.reason).map((p) => p.id);
  assert.deepEqual(bogus, [], `enabled panels carrying a disabled-reason: ${bogus.join(", ")}`);
});

test("⚠⚠ ALL THREE surfaces show it — rail tooltip, Window menu row, Settings list", () => {
  // Source scan, like every other test here: importing these pulls in dockview
  // and the whole shell. Non-vacuity is asserted below.
  const rail = read("./ActivityBar.tsx");
  // ⚠ The predicate became `isPanelEnabled(it)` on 2026-08-18 when `enabled:
  // boolean` gave way to `stage` — the shape this scan pins, not the behaviour,
  // so the pattern moves with it.
  assert.match(rail, /isPanelEnabled\(it\) \? it\.label : `\$\{it\.label\} — \$\{it\.reason\}`/,
    "the rail tooltip does not use the reason");
  // ⚠ Forbid the old CODE SHAPE, not the phrase — an earlier version of this
  // assertion banned "coming soon" anywhere in the file and so failed on the
  // comment explaining what had been replaced. A guard that punishes documenting
  // the fix is a guard people delete.
  assert.doesNotMatch(rail, /\$\{it\.label\} \(coming soon\)/, "the rail still builds the generic message");

  const settings = read("../settings/LayoutAndBarsSettings.tsx");
  assert.match(settings, /\{p\.reason\}/, "the Settings activity-bar list does not show the reason");
  assert.doesNotMatch(settings, /\(coming soon\)<\/span>/, "Settings still shows the generic message");

  const menu = read("../MenuBar.tsx");
  assert.match(menu, /title: p\.reason/, "the Window menu row does not carry the reason");
  assert.match(menu, /title=\{item\.title\}/, "MenuItem.title is never rendered, so the menu tooltip cannot appear");
});

test("⚠ the two-surface scan is not vacuous — it reads real files and can fail", () => {
  assert.ok(read("./ActivityBar.tsx").length > 1000, "ActivityBar.tsx read as suspiciously short");
  assert.ok(read("../MenuBar.tsx").length > 1000, "MenuBar.tsx read as suspiciously short");
  // ⚠ Was 4 until 2026-07-31, when **Signatures** was built (§H6 Phase 1) and
  // left the stub list. Three remain: Collaboration, 3D Model, Palettes. This
  // number is meant to be edited deliberately when a stub becomes a panel —
  // that is the point of the message, not a reason to relax it to `>= 0`.
  assert.ok(
    ACTIVITY_PANELS.filter((p) => p.stage !== "shipped").length >= 3,
    "the stub list shrank — update this test deliberately",
  );
  // The matcher must not pass on a file that lacks the wiring.
  assert.doesNotMatch(read("./activityPanels.ts"), /title=\{item\.title\}/, "the probe matches any file at all");
});

/**
 * ⚠⚠ **`hidden` does not hide an element whose class sets `display`.**
 *
 * Owner-reported: the Search panel's Options section did not collapse when the
 * disclosure was toggled. The caret flipped ▾→▸ and the summary line appeared,
 * so the state was changing correctly — the options simply stayed on screen.
 *
 * The HTML `hidden` ATTRIBUTE hides through the UA stylesheet's
 * `[hidden] { display: none }`, which has almost no specificity. `tokens.css`
 * gives `.pnl-search-opts { display: flex }` (specificity 0,1,0), which outranks
 * it, and there is **no global `[hidden]` rule** in the stylesheet to restore the
 * intent. Both the Text and the Visual blocks carried `pnl-search-opts`, so
 * neither collapsed.
 *
 * ⚠ Fixed by CONDITIONAL RENDERING rather than by adding a CSS rule. The reason
 * that still holds: conditional rendering is one file in one repo and **cannot be
 * outranked by anything**, which a CSS rule always can.
 *
 * ⚠⚠ **The reason it USED to give was false — corrected 2026-08-28.** It read
 * *"`tokens.css` is byte-shared with `amalgative_draft` (CLAUDE.md), so a new
 * rule there is a second commit in a second repo."* Measured: **there is no
 * `CLAUDE.md` in this repo at all**, and the two files are not byte-shared —
 * 4,720 lines here against Draft's 5,259, differing. No drift gate pins this
 * file either. ⚠ The decision was right; the rationale under it was not, and a
 * rationale that cites a file which does not exist will talk the next person out
 * of something for no reason. Same shape as `plotStamp.ts`'s citation, and
 * invisible to `sourceHygiene` for the same reason the vendored-notices case was:
 * that sweep looks for ABSENCE claims, and this is a confident positive one.
 *
 * ⚠ Nothing type-checks this. `hidden={!x}` is valid TSX, valid HTML, and wrong
 * only because of a stylesheet three directories away.
 */

test("⚠⚠ no element relies on `hidden` while its class sets `display`", () => {
  const css = readFileSync(fileURLToPath(new URL("../../theme/tokens.css", import.meta.url)), "utf8");
  // Classes whose rule body sets `display` — for those, `hidden` is inert.
  const displayClasses = new Set(
    [...css.matchAll(/^\.([a-z0-9-]+)\s*\{([^}]*)\}/gim)]
      .filter((m) => /(^|[\s;])display\s*:/.test(m[2]))
      .map((m) => m[1]),
  );
  // ⚠ Non-vacuous: the class that motivated this must be in the set.
  assert.ok(displayClasses.has("pnl-search-opts"), "the CSS parse missed .pnl-search-opts { display: flex }");
  assert.ok(displayClasses.size > 20, `parsed only ${displayClasses.size} display-setting classes`);
  // ⚠ …and a global [hidden] rule would make all of this moot. If one is ever
  // added, this test should be deleted, not worked around.
  assert.doesNotMatch(css, /\[hidden\][^{]*\{[^}]*display\s*:\s*none/i,
    "a global [hidden] rule now exists — this guard is obsolete, delete it");

  const offenders: string[] = [];
  for (const [name, src] of panelSources()) {
    for (const [i, line] of src.split("\n").entries()) {
      if (!/\shidden=\{/.test(line)) continue;
      // The className may sit on this line or the element's opening line above.
      const cls = /className="([^"]*)"/.exec(line)?.[1] ?? "";
      const clash = cls.split(/\s+/).filter((c) => displayClasses.has(c));
      if (clash.length) offenders.push(`${name}:${i + 1} — hidden={} on .${clash.join(" .")} which sets display`);
    }
  }
  assert.deepEqual(offenders, [],
    `these will NOT hide — the class outranks [hidden]. Render conditionally instead:\n  ${offenders.join("\n  ")}`);
});

test("⚠ the hidden/display scan SEES the original defect — otherwise it proves nothing", () => {
  // Reconstruct exactly what SearchPanel had, and assert the matcher flags it.
  const css = readFileSync(fileURLToPath(new URL("../../theme/tokens.css", import.meta.url)), "utf8");
  const displayClasses = new Set(
    [...css.matchAll(/^\.([a-z0-9-]+)\s*\{([^}]*)\}/gim)]
      .filter((m) => /(^|[\s;])display\s*:/.test(m[2]))
      .map((m) => m[1]),
  );
  const wasBroken = `<div className="pnl-search-opts" hidden={!showOptions}>`;
  const cls = /className="([^"]*)"/.exec(wasBroken)![1];
  assert.ok(/\shidden=\{/.test(wasBroken), "the line matcher no longer recognises the shape");
  assert.ok(cls.split(/\s+/).some((c) => displayClasses.has(c)), "the CSS side of the matcher went blind");
});


/* ── what a stranger sees ─────────────────────────────────────────────────── */

test("⚠⚠ a BETA or RELEASE build exposes no `planned` panel by ANY route", () => {
  /**
   * ⚠⚠ **Hiding the rail icon is not enough.** A feature is hidden when every
   * door is gone — the rail, the Window ▸ Activity Bar menu, and the Settings
   * list. All three read `orderActivityPanels`, which is where the channel
   * filter lives, so this asserts the one thing that makes that true: the
   * producer itself yields nothing unfinished.
   *
   * ⚠ Asserted against the CHANNEL FUNCTION rather than this build's channel, so
   * the test keeps its meaning when `version.json` flips to release.
   */
  const leaked = ACTIVITY_PANELS.filter((p) => p.stage !== "shipped" && stageVisible(p.stage, "release"));
  assert.deepEqual(leaked.map((p) => p.id), [], "these reach a release build unfinished");

  const inBeta = ACTIVITY_PANELS.filter((p) => stageVisible(p.stage, "beta")).map((p) => p.id);
  const planned = ACTIVITY_PANELS.filter((p) => p.stage === "planned").map((p) => p.id);
  for (const id of planned) {
    assert.ok(!inBeta.includes(id), `${id} is planned but visible to beta testers`);
  }

  // ⚠ And the inventory is NOT thrown away — a dev build still shows everything,
  // which is the whole reason the disabled-with-a-reason convention existed.
  const inDev = ACTIVITY_PANELS.filter((p) => stageVisible(p.stage, "dev"));
  assert.equal(inDev.length, ACTIVITY_PANELS.length, "a dev build must still show the whole roadmap");
});

test("⚠ orderActivityPanels with a non-empty order never leaks hidden panels", () => {
  assert.deepEqual(
    orderActivityPanels(["markups"]).map((p) => p.id).sort(),
    orderActivityPanels([]).map((p) => p.id).sort(),
    "trailing append in orderActivityPanels must stay restricted to visible panels",
  );
});

test("⚠ LayersPanel calls usePanelMenu() before any early return", () => {
  const src = read("./LayersPanel.tsx");
  const hookAt = src.indexOf("usePanelMenu()");
  const returnAt = src.indexOf("if (!activeDocId)");
  assert.ok(hookAt > 0, "usePanelMenu() call not found in LayersPanel.tsx");
  assert.ok(returnAt > 0, "if (!activeDocId) early return not found in LayersPanel.tsx");
  assert.ok(hookAt < returnAt, "usePanelMenu() must run unconditionally before early returns");
});
