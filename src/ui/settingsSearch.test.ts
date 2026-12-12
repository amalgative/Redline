import { test } from "node:test";
import assert from "node:assert/strict";
import { matchesTerms, queryTerms, visibleUnits, type SearchUnit } from "./settingsSearch.ts";

/**
 * Search in Settings — the DECISION, on rows described as data. The DOM half is driven by
 * `tools/canvas-drive/probe-settingssearch.mjs`, on the real panel.
 */

const row = (text: string): SearchUnit => ({ kind: "row", text });
const hint = (text: string): SearchUnit => ({ kind: "hint", text });
const heading = (text: string): SearchUnit => ({ kind: "heading", text });

// Settings ▸ General, as it is.
const GENERAL: SearchUnit[] = [
  heading("Behaviour"),
  row("Return to Select after drawing"),
  row("Always show reply indicators"),
  hint("Mark markups carrying a comment thread on the sheet, with a reply count you can hover to preview."),
  row("Mouse-wheel zoom speed (4.00×)"),
  row("Zoom on plain wheel (no Ctrl/Cmd)"),
  hint("Higher zoom speed magnifies faster per wheel notch. With “zoom on plain wheel” off, the wheel pans."),
];
const shown = (units: SearchUnit[], q: string) => {
  const v = visibleUnits(units, queryTerms(q));
  return units.filter((_, i) => v[i]).map((u) => u.text.slice(0, 24));
};

test("⛔ 'zoom speed' finds the setting the owner could not — and not the rest of the tab", () => {
  assert.deepEqual(shown(GENERAL, "zoom speed"), [
    "Behaviour",
    "Mouse-wheel zoom speed (",
    // ⚠ Its neighbour comes too, and rightly: the two share ONE hint, and that hint says
    // "zoom speed". A row whose explanation matches is a row the person is looking for.
    "Zoom on plain wheel (no ",
    "Higher zoom speed magnif",
  ]);
  assert.ok(!shown(GENERAL, "zoom").includes("Return to Select after d"), "an unrelated row stayed");
});

test("every word must be found, in any order, whatever the case", () => {
  assert.deepEqual(queryTerms("  Zoom   SPEED "), ["zoom", "speed"]);
  assert.ok(matchesTerms("Mouse-wheel zoom speed", queryTerms("speed zoom")));
  assert.ok(!matchesTerms("Mouse-wheel zoom speed", queryTerms("zoom colour")));
});

test("⚠ a word that appears only in a HINT still finds the control it explains", () => {
  // "comment" is in no label here — only in the explanation under the reply-indicator row.
  assert.deepEqual(shown(GENERAL, "comment thread"), ["Behaviour", "Always show reply indica", "Mark markups carrying a "]);
});

test("a row that matches brings its hint; a hint never brings a row that is not its own", () => {
  const got = shown(GENERAL, "reply indicators");
  assert.deepEqual(got, ["Behaviour", "Always show reply indica", "Mark markups carrying a "]);
  assert.ok(!got.includes("Return to Select after d"), "the row ABOVE the matched one is not its hint's owner");
});

test("a HEADING that matches keeps everything under it — it names the group", () => {
  assert.equal(shown(GENERAL, "behaviour").length, GENERAL.length);
});

// Settings ▸ General ▸ Profiles, as it is: an intro, then two headed blocks, in ONE section.
const PROFILES: SearchUnit[] = [
  hint("A profile is a saved snapshot of every setting."),
  heading("Saved profiles"),
  row("Office — Apply · Delete"),
  heading("Save current settings"),
  row("Name"),
];

test("⛔ a heading stands only over what stayed UNDER IT — not over a match elsewhere in the section", () => {
  // Seen in the first browser run: "snap" matched the intro ("snapshot") and both headings
  // stayed, each over an empty space.
  assert.deepEqual(shown(PROFILES, "snapshot"), ["A profile is a saved sna"]);
  assert.deepEqual(shown(PROFILES, "office"), ["Saved profiles", "Office — Apply · Delete"]);
});

test("⚠ a heading that matches keeps ITS block, not its neighbour's", () => {
  assert.deepEqual(shown(PROFILES, "save current"), ["Save current settings", "Name"]);
});

test("nothing matches → nothing stays, the heading included", () => {
  assert.deepEqual(shown(GENERAL, "kerning"), []);
});

test("no query → everything stays (the panel as it always was)", () => {
  assert.deepEqual(visibleUnits(GENERAL, []), GENERAL.map(() => true));
});

test("⚠ two hints under one row both stay with it, and a hint with no row above is only itself", () => {
  const units = [hint("An opening note about plotting."), row("Line weight"), hint("In points."), hint("Applies to new markups.")];
  assert.deepEqual(shown(units, "line weight"), ["Line weight", "In points.", "Applies to new markups."]);
  assert.deepEqual(shown(units, "new markups"), ["Line weight", "In points.", "Applies to new markups."]);
  assert.deepEqual(shown(units, "plotting"), ["An opening note about pl"]);
});
