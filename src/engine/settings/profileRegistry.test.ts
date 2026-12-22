import { test } from "node:test";
import assert from "node:assert/strict";
import {
  PROFILE_FILE_EXT,
  PROFILE_FILE_SCHEMA,
  PROFILE_FILE_VERSION,
  ViewLayoutSchema,
  buildRegistry,
  isProfileFileName,
  parseProfileFile,
  profileFileName,
  toProfileFile,
  type ProfileParse,
} from "./profileRegistry.ts";
import { ROLE_PRESETS, type ViewLayout, type WorkspaceView } from "./rolePresets.ts";

/**
 * The `.amedprofile` registry's validation gate (`Feature_list.md:18`).
 *
 * ## ⚠⚠ WHAT THESE ASSERTIONS ARE ACTUALLY DEFENDING
 *
 * Every defect this gate exists for is SILENT without it:
 *
 * - a misspelt panel id is a key `layout.activityPanels` never reads, so the
 *   panel the author meant to hide stays on screen and nothing goes red;
 * - a misspelt layout KEY merges into the live layout and is never read either;
 * - one bad file, parsed with the others, costs the whole directory — this
 *   repo's `spellUserWords` lesson (`schema.ts`), one directory up.
 *
 * So the tests below are mostly "a wrong thing is REFUSED, and the refusal names
 * what was wrong" — a warning nobody can read is the same as no warning.
 */

const view = (over: Partial<Record<string, unknown>> = {}) => ({
  schema: PROFILE_FILE_SCHEMA,
  version: PROFILE_FILE_VERSION,
  id: "my-view",
  name: "My View",
  layout: { startupPanel: "pages", activityPanels: { pages: true, redaction: false } },
  ...over,
});

const raw = (over: Partial<Record<string, unknown>> = {}) => JSON.stringify(view(over));

test("a well-formed file parses into a view sourced from the file", () => {
  const r = parseProfileFile(raw(), "my-view.amedprofile", "/cfg/profiles/my-view.amedprofile");
  assert.equal(r.kind, "ok");
  if (r.kind !== "ok") return;
  assert.equal(r.view.id, "my-view");
  assert.equal(r.view.source, "file");
  assert.equal(r.view.path, "/cfg/profiles/my-view.amedprofile");
  assert.equal(r.view.layout.startupPanel, "pages");
});

test("⚠ a view with no description gets one rather than rendering a blank line", () => {
  const r = parseProfileFile(raw(), "f");
  assert.equal(r.kind, "ok");
  if (r.kind === "ok") assert.ok(r.view.description.length > 0);
});

test("legacy profiles referencing standalone planroom map cleanly onto unified collaboration", () => {
  const legacy = raw({
    layout: {
      activityPanels: { pages: true, planroom: true },
      activityPanelOrder: ["pages", "planroom", "collaboration"],
    },
  });
  const r = parseProfileFile(legacy, "legacy.amedprofile");
  assert.equal(r.kind, "ok");
  if (r.kind !== "ok") return;
  assert.equal(r.view.layout.activityPanels?.collaboration, true);
  assert.equal("planroom" in (r.view.layout.activityPanels ?? {}), false);
  assert.deepEqual(r.view.layout.activityPanelOrder, ["pages", "collaboration"]);
});

/* ── the refusals, each naming what was wrong ─────────────────────────────── */

test("⚠⚠ an UNKNOWN PANEL ID is refused, and the message names it", () => {
  const r = parseProfileFile(raw({ layout: { activityPanels: { pagez: true } } }), "bad.amedprofile");
  assert.equal(r.kind, "rejected");
  if (r.kind !== "rejected") return;
  assert.match(r.reason, /pagez/);
  assert.match(r.reason, /unknown panel id/);
});

test("⚠⚠ an unknown panel id in the ORDER is refused too — the order is a second door to the same defect", () => {
  const r = parseProfileFile(raw({ layout: { activityPanelOrder: ["pages", "pagez"] } }), "bad");
  assert.equal(r.kind, "rejected");
  if (r.kind === "rejected") assert.match(r.reason, /pagez/);
});

test("⚠ an unknown TOOL GROUP id is refused", () => {
  const r = parseProfileFile(raw({ layout: { toolGroups: { drawing: true } } }), "bad");
  assert.equal(r.kind, "rejected");
  if (r.kind === "rejected") assert.match(r.reason, /unknown tool group id "drawing"/);
});

test("⚠⚠ a MISSPELT LAYOUT KEY is refused — `.strict()` is the only thing that can see it", () => {
  const r = parseProfileFile(raw({ layout: { activtyPanels: { pages: true } } }), "typo.amedprofile");
  assert.equal(r.kind, "rejected");
  if (r.kind === "rejected") assert.match(r.reason, /activtyPanels|unrecognized/i);
});

test("⚠ a layout key that exists in settings but is NOT a view's business is refused", () => {
  // `toolsSubOrder` is a real `layout` field — the order of the Settings ▸ Tools
  // sub-tabs. A view has no business setting it, and `.strict()` says so.
  const r = parseProfileFile(raw({ layout: { toolsSubOrder: ["a"] } }), "f");
  assert.equal(r.kind, "rejected");
});

test("a file with no schema marker is refused as not-a-profile", () => {
  const r = parseProfileFile(JSON.stringify({ id: "x", name: "X", layout: {} }), "stray.amedprofile");
  assert.equal(r.kind, "rejected");
  if (r.kind === "rejected") assert.match(r.reason, /schema/);
});

test("⚠ invalid JSON is refused without throwing — the outcome is the channel", () => {
  const r = parseProfileFile("{ not json", "broken.amedprofile");
  assert.equal(r.kind, "rejected");
  if (r.kind === "rejected") assert.match(r.reason, /not valid JSON/);
});

test("⚠⚠ a file from a NEWER build says so, rather than reporting a pile of unknown keys", () => {
  const r = parseProfileFile(raw({ version: PROFILE_FILE_VERSION + 1 }), "future.amedprofile");
  assert.equal(r.kind, "rejected");
  if (r.kind !== "rejected") return;
  assert.match(r.reason, /newer version/);
  assert.doesNotMatch(r.reason, /unrecognized/i);
});

/**
 * ⚠⚠ **The id becomes a FILE NAME on export.** An id carrying a separator or
 * `..` is a path the user never asked the app to write to, so it is refused at
 * the schema — which is also what holds an IMPORTED file to the rule, not just
 * one the Creator makes.
 */
test("⚠⚠ an id that could escape a directory is refused", () => {
  for (const bad of ["../evil", "a/b", "a\\b", "/abs", "", "Has Spaces", "-leading"]) {
    const r = parseProfileFile(raw({ id: bad }), "f");
    assert.equal(r.kind, "rejected", `id ${JSON.stringify(bad)} was accepted`);
  }
  assert.equal(parseProfileFile(raw({ id: "ok-99" }), "f").kind, "ok");
});

/* ── the merge ────────────────────────────────────────────────────────────── */

const ok = (v: WorkspaceView): ProfileParse => ({ kind: "ok", view: v });
const mk = (id: string, path?: string): WorkspaceView => ({
  id,
  name: id,
  description: "d",
  source: "file",
  path,
  layout: {},
});

test("the five presets are always present, first, whatever the directory holds", () => {
  const r = buildRegistry([{ kind: "rejected", reason: "everything is broken" }]);
  assert.deepEqual(r.views.map((v) => v.id), ROLE_PRESETS.map((v) => v.id));
  assert.equal(r.warnings.length, 1);
});

test("⚠⚠⚠ ONE BAD FILE COSTS ITSELF AND NOTHING ELSE — the `spellUserWords` lesson, one directory up", () => {
  const r = buildRegistry([
    ok(mk("good-one")),
    { kind: "rejected", reason: "mid.amedprofile: not valid JSON" },
    ok(mk("good-two")),
  ]);
  assert.ok(r.views.some((v) => v.id === "good-one"));
  assert.ok(r.views.some((v) => v.id === "good-two"));
  assert.equal(r.views.length, ROLE_PRESETS.length + 2);
  assert.equal(r.warnings.length, 1);
});

test("⚠⚠ a file may NOT shadow a built-in role, and the warning says to rename it", () => {
  const r = buildRegistry([ok(mk("role-legal-compliance", "/cfg/profiles/role-legal-compliance.amedprofile"))]);
  assert.equal(r.views.length, ROLE_PRESETS.length);
  assert.equal(r.warnings.length, 1);
  assert.match(r.warnings[0]!, /built-in role/);
  assert.match(r.warnings[0]!, /rename/);
  // ⚠ the CONTROL: the built-in is still the built-in, not the file's.
  assert.equal(r.views.find((v) => v.id === "role-legal-compliance")?.source, "preset");
});

test("⚠ two files claiming one id: the first wins and the LOSER is named", () => {
  const r = buildRegistry([ok(mk("dup", "/a.amedprofile")), ok(mk("dup", "/b.amedprofile"))]);
  assert.equal(r.views.filter((v) => v.id === "dup").length, 1);
  assert.equal(r.views.find((v) => v.id === "dup")?.path, "/a.amedprofile");
  assert.equal(r.warnings.length, 1);
  assert.match(r.warnings[0]!, /\/b\.amedprofile/);
});

/* ── the round trip, and the two key sets ─────────────────────────────────── */

test("⚠⚠ every built-in preset round-trips through the FILE FORMAT unchanged", () => {
  for (const preset of ROLE_PRESETS) {
    const back = parseProfileFile(JSON.stringify(toProfileFile(preset)), preset.id);
    assert.equal(back.kind, "ok", `${preset.id} does not survive its own serialization`);
    if (back.kind !== "ok") continue;
    assert.deepEqual(back.view.layout, preset.layout, preset.id);
    assert.equal(back.view.name, preset.name);
  }
});

/**
 * ⚠⚠ **The TYPE and the SCHEMA are two spellings of one decision.** `ViewLayout`
 * is what TypeScript will let the Creator build; `ViewLayoutSchema` is what a
 * file is held to. A key in one and not the other is a field writable by one
 * route and refused by the other, and neither compiler can see the gap.
 */
/**
 * ⚠ The list lives HERE rather than as an export from `rolePresets.ts`, and
 * that is not laziness: an export used only by its own test is a capability with
 * no door, which `engine/testing/doorCensus.test.ts` counts and this repo treats
 * as a defect shape. `satisfies readonly (keyof ViewLayout)[]` is what ties it to
 * the TYPE — checked by `tsc -p tsconfig.test.json`, which does see test files —
 * while the assertion below ties it to the SCHEMA. Both ends, no extra export.
 */
const VIEW_LAYOUT_KEYS = [
  "activityBar",
  "drawers",
  "toolbar",
  "quickSettings",
  "quickSettingsAlways",
  "quickSettingsReserveSpace",
  "toolGroups",
  "toolGroupOrder",
  "toolbarColumns",
  "toolbarButtonSize",
  "commandToolGroups",
  "commandToolGroupOrder",
  "customToolbars",
  "hiddenTools",
  "activityPanels",
  "activityPanelOrder",
  "activityBarColumns",
  "activityBarButtonSize",
  "startupPanel",
  "statusBar",
] as const satisfies readonly (keyof ViewLayout)[];

test("⚠⚠ ViewLayoutSchema's keys are exactly the keys `ViewLayout` allows", () => {
  const schemaKeys = Object.keys(ViewLayoutSchema.shape).sort();
  assert.ok(schemaKeys.length > 5, `only ${schemaKeys.length} keys read from the schema shape`);
  assert.deepEqual(schemaKeys, [...VIEW_LAYOUT_KEYS].sort());
});

test("a view's file name is its id plus the extension, and the extension is what discovery scans for", () => {
  assert.equal(profileFileName("my-view"), `my-view${PROFILE_FILE_EXT}`);
  assert.ok(isProfileFileName(`my-view${PROFILE_FILE_EXT}`));
  assert.ok(!isProfileFileName("settings.json"));
  // ⚠ A file called exactly `.amedprofile` is not a view with an empty name.
  assert.ok(!isProfileFileName(PROFILE_FILE_EXT));
});
