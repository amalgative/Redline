import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import {
  ROLE_PRESETS,
  ALL_PANEL_IDS,
  ALL_TOOL_GROUP_IDS,
  DEFAULT_STATUS_BAR,
  applyViewLayout,
} from "./rolePresets.ts";
import { LayoutSchema, parseSettings } from "./schema.ts";
import { ACTIVITY_PANELS } from "../../ui/panels/activityPanels.ts";
import { TOOL_GROUPS } from "../../ui/toolList.ts";

/**
 * The five role presets of `Feature_list.md:17`.
 *
 * ## ⚠⚠ WHAT THIS FILE IS ACTUALLY FOR
 *
 * `rolePresets.ts` writes every panel and tool-group id as a STRING LITERAL, to
 * keep `engine/` from importing `ui/`. That decision is only safe if something
 * compares the two, because a wrong id is INVISIBLE at runtime:
 * `activityPanels["pagez"]` is a key nothing ever reads, so a typo'd preset
 * shows one panel too many and nothing anywhere goes red.
 *
 * ▶ So the assertions below are the other instrument: the ids come from
 * `ACTIVITY_PANELS` and `TOOL_GROUPS` themselves, and the preset data is checked
 * against them.
 *
 * ⚠ The `Feature_list.md` check SKIPS when the file is absent — it is gitignored
 * (`.gitignore:118`, the owner's decision, same as `spec_hard.md`), so a clone
 * without the owner's machine does not have it. A skip here is not a pass; it is
 * `skipCensus.test.ts`'s business, and the count is the thing to watch.
 */

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));

test("⚠⚠ every panel id a preset names is a REAL panel — the cross-check the literals depend on", () => {
  const real = new Set(ACTIVITY_PANELS.map((p) => p.id as string));
  assert.ok(real.size > 15, `only ${real.size} panels read from ACTIVITY_PANELS — the list is not being read`);

  for (const preset of ROLE_PRESETS) {
    const named = Object.keys(preset.layout.activityPanels ?? {});
    assert.ok(named.length > 0, `${preset.id} names no panels at all`);
    for (const id of named) {
      assert.ok(real.has(id), `${preset.id}: "${id}" is not a panel in ACTIVITY_PANELS`);
    }
    for (const id of preset.layout.activityPanelOrder ?? []) {
      assert.ok(real.has(id), `${preset.id}: ordered id "${id}" is not a panel in ACTIVITY_PANELS`);
    }
  }
});

test("⚠ ALL_PANEL_IDS is exactly ACTIVITY_PANELS — a panel added there and not here would silently show in every role", () => {
  assert.deepEqual(
    [...ALL_PANEL_IDS].sort(),
    ACTIVITY_PANELS.map((p) => p.id as string).sort(),
  );
});

test("⚠ ALL_TOOL_GROUP_IDS is exactly TOOL_GROUPS", () => {
  assert.deepEqual(
    [...ALL_TOOL_GROUP_IDS].sort(),
    TOOL_GROUPS.map((g) => g.id).sort(),
  );
});

test("⚠⚠ every tool-group id a preset names is a REAL group", () => {
  const real = new Set(TOOL_GROUPS.map((g) => g.id));
  for (const preset of ROLE_PRESETS) {
    for (const id of Object.keys(preset.layout.toolGroups ?? {})) {
      assert.ok(real.has(id), `${preset.id}: "${id}" is not a group in TOOL_GROUPS`);
    }
    for (const id of preset.layout.toolGroupOrder ?? []) {
      assert.ok(real.has(id), `${preset.id}: ordered id "${id}" is not a group in TOOL_GROUPS`);
    }
  }
});

test("the All view, Field / Tablet, and the five roles of Feature_list.md:17 are present, by name", () => {
  assert.deepEqual(
    ROLE_PRESETS.map((p) => p.name),
    ["All", "AEC Coordination", "Design & Creative", "Legal & Compliance", "Finance & Accounting", "General Review", "Field / Tablet"],
  );
  assert.equal(new Set(ROLE_PRESETS.map((p) => p.id)).size, 7, "preset ids are not unique");
  for (const p of ROLE_PRESETS) {
    assert.equal(p.source, "preset");
    assert.ok(p.description.length > 20, `${p.id} has no usable description`);
  }
});

/**
 * ⚠ The spelling in `Feature_list.md` is `Design/Creative`, `Legal/Compliance`,
 * `Finance/Accounting` — slashes, because it is a comma-separated list. The
 * product names use `&`, which is how the same roles read in `spec.md:1673`'s
 * table and in §23's own paragraph headings ("Design & Creative Profile"). This
 * asserts the WORDS, not the punctuation, so the two spellings can coexist
 * without one of them being wrong.
 */
const FEATURE_LIST = join(ROOT, "Feature_list.md");
/**
 * ⚠⚠ Written as a `{ skip: NO_FEATURE_LIST }` OPTION rather than a `t.skip()`
 * inside the body, because `engine/testing/skipCensus.test.ts` counts the option
 * form and cannot see the other. A skip the census cannot see is exactly the
 * dark assertion that file exists to stop, and hiding one from it to avoid
 * raising its baseline would be the worse outcome by some distance.
 */
const NO_FEATURE_LIST = !existsSync(FEATURE_LIST) && "Feature_list.md is gitignored (.gitignore:118) and is not in this checkout";

test("⚠ each role's words appear in Feature_list.md — SKIPS when that gitignored file is absent", { skip: NO_FEATURE_LIST }, () => {
  const text = readFileSync(FEATURE_LIST, "utf8");
  const line = text.split("\n").find((l) => /role-based workspaces/i.test(l));
  assert.ok(line, "Feature_list.md no longer has a 'role-based workspaces' line — re-read the section");
  for (const words of [
    ["AEC", "Coordination"],
    ["Design", "Creative"],
    ["Legal", "Compliance"],
    ["Finance", "Accounting"],
    ["General", "Review"],
  ]) {
    for (const w of words) {
      assert.ok(line!.includes(w), `Feature_list.md's role line no longer names "${w}"`);
    }
  }
});

test("⚠ DEFAULT_STATUS_BAR matches the schema's own defaults field for field", () => {
  const fromSchema = LayoutSchema.parse({}).statusBar;
  assert.deepEqual(DEFAULT_STATUS_BAR, fromSchema);
});

test("⚠⚠ a preset's layout survives parseSettings unchanged — no .catch replaces a value", () => {
  for (const preset of ROLE_PRESETS) {
    const parsed = parseSettings({ layout: preset.layout });
    for (const [key, value] of Object.entries(preset.layout)) {
      assert.deepEqual(
        parsed.layout[key as keyof typeof parsed.layout],
        value,
        `${preset.id}: layout.${key} did not survive the schema — a .catch replaced it`,
      );
    }
  }
});

/**
 * ⚠⚠⚠ **THE PROPERTY THAT PROTECTS USER CONTENT, AND THE REASON A ROLE VIEW IS
 * NOT A SAVED PROFILE.** `profilesStore.apply` replaces the whole settings
 * template. A role view must not: a user picking "Legal & Compliance" keeps
 * their signature, their custom tools and their dictionary. Applying a role
 * touches `layout` and nothing else.
 */
test("⚠⚠⚠ applying a role view changes LAYOUT ONLY — authored content is untouched", () => {
  const live = parseSettings({
    signature: { name: "A. Lockwood", title: "PM", imageDataUrl: null },
    behavior: { spellUserWords: ["arris", "soffit", "mullion"] },
    customTools: [{ id: "a", name: "Cloud 2mm", baseTool: "rectangle" }],
    layout: { activityBar: "right", drawers: "right" },
  });
  const legalPreset = ROLE_PRESETS.find((p) => p.id === "role-legal-compliance");
  assert.ok(legalPreset, "missing role-legal-compliance preset");
  const after = { ...live, layout: applyViewLayout(live.layout, legalPreset) };

  assert.equal(after.signature.name, "A. Lockwood");
  assert.deepEqual(after.behavior.spellUserWords, ["arris", "soffit", "mullion"]);
  assert.equal(after.customTools.length, 1);
  // ⚠ The EDGES the user docked to survive too — a role decides what is shown,
  // not where they keep it.
  assert.equal(after.layout.activityBar, "right");
  assert.equal(after.layout.drawers, "right");
  // …and the role's own decisions did land.
  assert.equal(after.layout.activityPanels.redaction, true);
  assert.equal(after.layout.activityPanels.measurements, false);
  assert.equal(after.layout.toolGroups.measure, false);
  assert.equal(after.layout.startupPanel, "bookmarks");
});

/**
 * ⚠⚠ **The merge is SHALLOW at the top level and that is load-bearing.** A deep
 * merge of `activityPanels` would make every applied view cumulative: a view's
 * map would be overlaid on the previous view's rather than replacing it, so
 * decisions the user switched away from would go on applying forever.
 *
 * ⚠⚠⚠ **THE FIRST VERSION OF THIS TEST WAS VACUOUS AND A MUTATION SAID SO.**
 * It applied one PRESET over another and asserted the second's values — and a
 * deliberate deep merge SURVIVED it, because every preset names every panel
 * explicitly (`panelVisibility`), so `{...a, ...b}` and a deep merge of two
 * complete maps are the same object. The mutation reached the code and was
 * absorbed by the fixture. `CLAUDE.md`: *"a mutation that misses the path under
 * test proves NOTHING, and looks exactly like a guard that cannot fail."*
 *
 * ▶ A view read from a `.amedprofile` is the case that can differ, because the
 * schema lets a file name a SUBSET. Applying a partial view must leave the
 * panels it does not mention ABSENT — `absent → visible` is the schema's rule,
 * so the previous view's hides are dropped rather than inherited.
 */
test("⚠⚠ applying a PARTIAL view replaces the previous panel map rather than merging into it", () => {
  const base = parseSettings({}).layout;
  const legalPreset = ROLE_PRESETS.find((p) => p.id === "role-legal-compliance");
  assert.ok(legalPreset, "missing role-legal-compliance preset");
  const legal = applyViewLayout(base, legalPreset); // measurements: false
  assert.equal(legal.activityPanels.measurements, false, "CONTROL: the first view really did hide it");

  const partial = applyViewLayout(legal, { layout: { activityPanels: { files: true } } });
  assert.equal(partial.activityPanels.files, true, "the partial view's own decision landed");
  assert.equal(
    partial.activityPanels.measurements,
    undefined,
    "a cumulative merge would carry the PREVIOUS view's hide forward forever",
  );
});

test("every preset names every panel and every group explicitly", () => {
  for (const preset of ROLE_PRESETS) {
    assert.equal(
      Object.keys(preset.layout.activityPanels ?? {}).length,
      ALL_PANEL_IDS.length,
      `${preset.id} does not give every panel an explicit boolean`,
    );
    assert.equal(
      Object.keys(preset.layout.toolGroups ?? {}).length,
      ALL_TOOL_GROUP_IDS.length,
      `${preset.id} does not give every tool group an explicit boolean`,
    );
  }
});

test("⚠ a preset's order lists exactly the panels it shows, and Navigation is never hidden", () => {
  for (const preset of ROLE_PRESETS) {
    const shown = Object.entries(preset.layout.activityPanels ?? {})
      .filter(([, v]) => v)
      .map(([k]) => k)
      .sort();
    assert.deepEqual([...(preset.layout.activityPanelOrder ?? [])].sort(), shown, `${preset.id}`);
    /**
     * ⚠ Hiding `navigate` would leave a workspace with no Select, Pan or Zoom —
     * a role nobody can drive. Not a style rule; the tool chest has no other
     * route to those three.
     */
    assert.equal(preset.layout.toolGroups?.navigate, true, `${preset.id} hides the Navigation tools`);
  }
});

test("applying role-all shows every panel, every tool group, and every status bar control", () => {
  const legalPreset = ROLE_PRESETS.find((p) => p.id === "role-legal-compliance");
  const allPreset = ROLE_PRESETS.find((p) => p.id === "role-all");
  assert.ok(legalPreset && allPreset, "missing expected presets");

  const start = applyViewLayout(
    parseSettings({ layout: { activityBar: "right", drawers: "right", toolbar: "left" } }).layout,
    legalPreset,
  );
  assert.equal(start.activityPanels.measurements, false);
  assert.equal(start.toolGroups.measure, false);
  assert.equal(start.statusBar.cursorLocation, false);

  const after = applyViewLayout(start, allPreset);
  for (const id of ALL_PANEL_IDS) {
    assert.equal(after.activityPanels[id], true, `role-all must show panel "${id}"`);
  }
  for (const id of ALL_TOOL_GROUP_IDS) {
    assert.equal(after.toolGroups[id], true, `role-all must show tool group "${id}"`);
  }
  assert.deepEqual(after.activityPanelOrder, [...ALL_PANEL_IDS]);
  assert.deepEqual(after.toolGroupOrder, [...ALL_TOOL_GROUP_IDS]);
  for (const [key, value] of Object.entries(after.statusBar)) {
    assert.equal(value, true, `role-all must enable statusBar.${key}`);
  }
  assert.equal(after.activityBar, "right");
  assert.equal(after.drawers, "right");
  assert.equal(after.toolbar, "left");
});

