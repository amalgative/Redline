import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { useProfilesStore } from "./profilesStore.ts";
import { useSettingsStore } from "./settingsStore.ts";
import { parseSettings } from "../engine/settings/schema.ts";
import { ROLE_PRESETS } from "../engine/settings/rolePresets.ts";

/**
 * Workspace profiles — named snapshots of the whole settings template.
 *
 * ## ⚠⚠ The snapshot must be DECOUPLED, and that is the whole feature
 *
 * `saveCurrent` deep-clones through the schema precisely so a profile stops
 * tracking later edits. If it captured a reference instead, "save this setup as
 * Coordination" would produce a profile that silently becomes whatever the user
 * changes next — and applying it would restore the settings they already have.
 * The feature would look like it did nothing, which is unreportable.
 *
 * ⚠ This file asserts that by **mutating the live settings in place** after the
 * snapshot. An earlier test of the same property elsewhere in this repo
 * replaced the object instead and passed with the clone removed entirely —
 * recorded in `PROJECT_STATE.md` §2e. Replacing an object cannot detect
 * aliasing; only writing through it can.
 *
 * ⚠ `apply` RE-PARSES the stored settings, so a profile saved before a setting
 * existed gains that setting's default rather than restoring an object with a
 * hole in it. That is what stops an old profile from corrupting a newer app.
 */

const P = () => useProfilesStore.getState();
const S = () => useSettingsStore.getState();

beforeEach(() => {
  // ⚠ `activeViewId` and the registry reset too — a role view applied by one
  // test is state the next one would inherit, and the `applyView("role-nope")`
  // assertion below reads exactly that field.
  useProfilesStore.setState({
    profiles: [],
    activeProfileId: null,
    registry: ROLE_PRESETS,
    registryWarnings: [],
    activeViewId: null,
  });
  useSettingsStore.getState().setSettings(parseSettings({}));
});

test("⚠⚠ a saved profile is DECOUPLED from later edits — mutate the live settings in place", () => {
  S().setSettings(parseSettings({ behavior: { gridSpacing: 25 } }));
  const before = S().settings.behavior.gridSpacing;
  const profile = P().saveCurrent("Coordination");

  // ⚠ IN PLACE. Replacing the settings object would leave any aliased snapshot
  // pointing at the untouched original and prove nothing.
  const live = S().settings as unknown as { behavior: Record<string, unknown> };
  live.behavior.gridSpacing = 999;
  (live.behavior as Record<string, unknown>).snapToGrid = true;

  const stored = P().profiles.find((p) => p.id === profile.id)!;
  assert.equal(stored.settings.behavior.gridSpacing, before, "the profile tracked a later edit — it aliased the live settings");
  assert.notEqual(stored.settings.behavior.gridSpacing, 999);
});

test("⚠⚠ apply RESTORES the snapshot over the live settings, and marks the profile active", () => {
  S().setSettings(parseSettings({ behavior: { gridSpacing: 25 } }));
  const saved = P().saveCurrent("A");
  S().setSettings(parseSettings({ behavior: { gridSpacing: 60 } }));
  assert.equal(S().settings.behavior.gridSpacing, 60);

  P().apply(saved.id);
  assert.equal(S().settings.behavior.gridSpacing, 25, "apply did not restore the snapshot");
  assert.equal(P().activeProfileId, saved.id);
});

test("⚠⚠ apply RE-PARSES — a profile saved before a setting existed gains its default, not a hole", () => {
  // The store's own reason for re-parsing. Simulate an older snapshot by
  // deleting a branch from the stored settings.
  const saved = P().saveCurrent("Old");
  const stored = P().profiles.find((p) => p.id === saved.id)!;
  delete (stored.settings as unknown as Record<string, unknown>).behavior;

  P().apply(saved.id);
  assert.ok(S().settings.behavior, "applying an older profile left the settings without a `behavior` branch");
  assert.equal(typeof S().settings.behavior.gridSpacing, "number", "the missing branch was not filled with defaults");
});

test("⚠ applying an UNKNOWN id is a no-op — it must not blank the settings", () => {
  S().setSettings(parseSettings({ behavior: { gridSpacing: 33 } }));
  assert.doesNotThrow(() => P().apply("no-such-profile"));
  assert.equal(S().settings.behavior.gridSpacing, 33, "a missing profile overwrote the live settings");
  assert.equal(P().activeProfileId, null, "a failed apply must not claim to be active");
});

test("⚠ saveCurrent names an unnamed profile rather than creating a blank row", () => {
  for (const name of ["", "   ", "\t"]) {
    useProfilesStore.setState({ profiles: [], activeProfileId: null });
    const p = P().saveCurrent(name);
    assert.equal(p.name, "Untitled", `"${name}" should fall back to Untitled`);
  }
  assert.equal(P().saveCurrent("  Trimmed  ").name, "Trimmed", "a name is trimmed");
});

test("⚠⚠ every profile gets a UNIQUE id — a collision would make one unreachable", () => {
  const ids = new Set<string>();
  for (let i = 0; i < 50; i++) ids.add(P().saveCurrent(`P${i}`).id);
  assert.equal(ids.size, 50, "duplicate profile id");
  assert.equal(P().profiles.length, 50);
});

test("⚠ overwrite replaces a profile's settings and keeps its id and name", () => {
  S().setSettings(parseSettings({ behavior: { gridSpacing: 10 } }));
  const p = P().saveCurrent("Mine");
  S().setSettings(parseSettings({ behavior: { gridSpacing: 40 } }));
  P().overwrite(p.id);

  const stored = P().profiles.find((x) => x.id === p.id)!;
  assert.equal(stored.name, "Mine", "overwrite must not rename");
  assert.equal(stored.settings.behavior.gridSpacing, 40, "overwrite did not capture the current settings");
  assert.equal(P().profiles.length, 1, "overwrite must not append a second profile");
  assert.equal(P().activeProfileId, p.id);
});

test("⚠ rename keeps the OLD name when handed a blank one", () => {
  const p = P().saveCurrent("Keep Me");
  P().rename(p.id, "   ");
  assert.equal(P().profiles[0].name, "Keep Me", "a blank rename must not erase the name");
  P().rename(p.id, "  Renamed ");
  assert.equal(P().profiles[0].name, "Renamed");
  assert.doesNotThrow(() => P().rename("nope", "x"), "renaming an unknown profile must not throw");
});

test("⚠⚠ remove clears activeProfileId ONLY when the active one goes", () => {
  const a = P().saveCurrent("A");
  const b = P().saveCurrent("B"); // B is active
  P().remove(a.id);
  assert.equal(P().activeProfileId, b.id, "removing an inactive profile must not clear the active id");
  assert.deepEqual(P().profiles.map((p) => p.name), ["B"]);
  P().remove(b.id);
  assert.equal(P().activeProfileId, null, "removing the active profile must clear it");
  assert.deepEqual(P().profiles, []);
});

test("⚠ hydrate tolerates a partial or empty file — boot must not fail on a stale profiles.json", () => {
  P().hydrate({ profiles: [], activeProfileId: null });
  assert.deepEqual(P().profiles, []);
  // Fields absent entirely, as an older file would have them.
  assert.doesNotThrow(() => P().hydrate({} as never));
  assert.deepEqual(P().profiles, [], "a file with no `profiles` key must yield an empty list, not undefined");
  assert.equal(P().activeProfileId, null);
});

/* ── §23 role views: the SECOND axis ──────────────────────────────────────── */

/**
 * ## ⚠⚠⚠ THE PROPERTY THIS WHOLE SPLIT EXISTS FOR
 *
 * A saved profile REPLACES the settings; a role view MERGES a layout. If the two
 * ever collapse into one list, picking "Legal & Compliance" silently discards
 * the user's signature, custom tools and dictionary — content
 * `engine/settings/schema.ts` names as explicitly not degradable. These tests
 * are what fails if somebody tidies them together.
 */
test("⚠⚠⚠ applyView changes LAYOUT ONLY — a saved profile's settings are not touched", () => {
  S().setSettings(
    parseSettings({
      signature: { name: "A. Lockwood", title: "PM", imageDataUrl: null },
      behavior: { spellUserWords: ["arris", "soffit"], gridSpacing: 33 },
      layout: { activityBar: "right" },
    }),
  );
  P().applyView("role-legal-compliance");

  assert.equal(S().settings.signature.name, "A. Lockwood", "a role view must not touch authored content");
  assert.deepEqual(S().settings.behavior.spellUserWords, ["arris", "soffit"]);
  assert.equal(S().settings.behavior.gridSpacing, 33);
  assert.equal(S().settings.layout.activityBar, "right", "a role view must not re-dock the rails");
  assert.equal(S().settings.layout.activityPanels.redaction, true, "the view's own decisions did not land");
  assert.equal(S().settings.layout.startupPanel, "bookmarks");
  assert.equal(P().activeViewId, "role-legal-compliance");
  assert.equal(P().activeProfileId, null, "⚠ the two axes have separate markers");
});

test("the five presets are in the registry before any scan has happened", () => {
  assert.equal(P().registry.length, 5);
  assert.deepEqual(P().registry.map((v) => v.name), [
    "AEC Coordination",
    "Design & Creative",
    "Legal & Compliance",
    "Finance & Accounting",
    "General Review",
  ]);
});

test("⚠ applyView on an unknown id does nothing rather than throwing", () => {
  const before = JSON.stringify(S().settings.layout);
  assert.doesNotThrow(() => P().applyView("role-nope"));
  assert.equal(JSON.stringify(S().settings.layout), before);
  assert.equal(P().activeViewId, null);
});

test("⚠⚠ upsertView REFUSES to overwrite a built-in role — the Creator's door to the same rule", () => {
  const before = P().registry.find((v) => v.id === "role-general-review")!;
  P().upsertView({
    id: "role-general-review",
    name: "Hijacked",
    description: "d",
    source: "file",
    layout: {},
  });
  const after = P().registry.find((v) => v.id === "role-general-review")!;
  assert.equal(after.name, before.name, "a built-in role was replaced");
  assert.equal(after.source, "preset");
  assert.equal(P().registry.length, 5, "…and no second entry was appended either");
});

test("upsertView adds a new view and then replaces it in place", () => {
  P().upsertView({ id: "mine", name: "Mine", description: "d", source: "file", layout: {} });
  assert.equal(P().registry.length, 6);
  P().upsertView({ id: "mine", name: "Mine v2", description: "d", source: "file", layout: {} });
  assert.equal(P().registry.length, 6, "a replacement must not append");
  assert.equal(P().registry.find((v) => v.id === "mine")?.name, "Mine v2");
  useProfilesStore.setState({ registry: ROLE_PRESETS, registryWarnings: [], activeViewId: null });
});

test("setRegistry carries the warnings through — a refused file is reportable, not swallowed", () => {
  P().setRegistry(ROLE_PRESETS, ["bad.amedprofile: not valid JSON"]);
  assert.deepEqual(P().registryWarnings, ["bad.amedprofile: not valid JSON"]);
  useProfilesStore.setState({ registry: ROLE_PRESETS, registryWarnings: [], activeViewId: null });
});

test("deleteView removes custom views, clears activeViewId, and refuses built-in presets", () => {
  P().upsertView({ id: "mine", name: "Mine", description: "d", source: "file", layout: {} });
  useProfilesStore.setState({ activeViewId: "mine" });
  P().deleteView("mine");
  assert.equal(P().registry.some((v) => v.id === "mine"), false);
  assert.equal(P().activeViewId, null);

  P().deleteView("role-general-review");
  assert.equal(P().registry.some((v) => v.id === "role-general-review"), true);
  useProfilesStore.setState({ registry: ROLE_PRESETS, registryWarnings: [], activeViewId: null });
});
