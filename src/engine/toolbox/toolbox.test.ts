import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { useSettingsStore } from "../../state/settingsStore.ts";
import { DEFAULT_SETTINGS, UserSettingsSchema, resolveToolStyle } from "../settings/schema.ts";
import type { CustomTool } from "../settings/schema.ts";
import {
  NAME_VIEW,
  SYMBOL_TOOLS,
  addMyToolsSection,
  addToMyTools,
  applyTool,
  captureTool,
  deleteMyToolsSection,
  moveMyTool,
  renameMyToolsSection,
  revealToolNames,
  toolBelongsToPanel,
  updateMyTool,
  useRecentToolsStore,
  setMaxRecents,
} from "./toolbox.ts";

/**
 * The Takeoff Hanger / Stamp Collection toolbox — which had no tests at all.
 *
 * ⚠⚠ **Every defect here came from ONE QUESTION being answered in more than one
 * place: "which panel owns this tool?"** `toolBelongsToPanel` was written when
 * there were two kinds (symbol → stamps, everything else → hanger). Composite
 * stamps (`baseTool: "group"`, from "Add selected as stamp") arrived afterwards,
 * and each surface then decided for itself — `StampCollectionPanel` listed
 * `symbol || group`, `TakeoffHangerPanel` listed `!== "symbol"`, the shared
 * helper said group was the hanger's, and `push()` had a fourth spelling. So a
 * composite appeared in BOTH panels, and section rename/delete — which routes
 * through the helper — orphaned it.
 *
 * The tests below are therefore mostly about the RULE, not about `group`: a
 * fifth kind added tomorrow must not be able to repeat this.
 */

const mk = (name: string, baseTool: string, extra: Partial<CustomTool> = {}): CustomTool =>
  ({ id: "", name, baseTool, style: {}, ...extra }) as CustomTool;

beforeEach(() => {
  useSettingsStore.setState({ settings: { ...DEFAULT_SETTINGS, customTools: [] } });
  useRecentToolsStore.setState({ recents: [], lastHanger: null });
});

const tools = () => useSettingsStore.getState().settings.customTools;
const sectionOf = (id: string) => tools().find((t) => t.id === id)?.section ?? null;

/* ── the partition, as a rule rather than as three filters ───────────────── */

test("⚠⚠ every tool kind belongs to exactly ONE panel", () => {
  // Total and disjoint. A composite stamp was in both, which is what let the two
  // panels list it twice and the section code skip it.
  for (const base of ["rectangle", "line", "text", "length", "area", "count", "symbol", "group"]) {
    const t = mk("x", base);
    const owners = (["toolbox", "stampCollection"] as const).filter((p) => toolBelongsToPanel(t, p));
    assert.equal(owners.length, 1, `"${base}" is owned by ${owners.length} panels: ${owners.join(",")}`);
  }
});

test("⚠ a composite stamp is a STAMP — the Stamp Collection owns it", () => {
  assert.equal(toolBelongsToPanel(mk("Approval Block", "group"), "stampCollection"), true);
  assert.equal(toolBelongsToPanel(mk("Approval Block", "group"), "toolbox"), false);
  // …and the ordinary case still holds, or the fix just moved the bug.
  assert.equal(toolBelongsToPanel(mk("Red Box", "rectangle"), "toolbox"), true);
  assert.equal(toolBelongsToPanel(mk("North Arrow", "symbol"), "stampCollection"), true);
});

test("⚠⚠ neither panel re-derives the partition — a local filter is how it drifted", () => {
  // A source guard, comments STRIPPED: this file's own prose names
  // `baseTool === "symbol"` while explaining the bug, and an unstripped scan
  // would measure the documentation (HANDOFF, the row-menu guard).
  const strip = (s: string) =>
    s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1");
  for (const rel of ["StampCollectionPanel.tsx", "TakeoffHangerPanel.tsx"]) {
    const src = strip(readFileSync(fileURLToPath(new URL(`../../ui/panels/${rel}`, import.meta.url)), "utf8"));
    assert.match(src, /toolBelongsToPanel\(/, `${rel} must use the shared rule`);
    assert.ok(
      !/\.filter\(\s*\(?t\)?\s*=>\s*t\.baseTool\s*[=!]==/.test(src),
      `${rel} still filters on baseTool directly`,
    );
  }
});

test("⚠ the scan SEES a hand-rolled filter — otherwise a clean result means nothing", () => {
  const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1");
  const bad = strip('const x = all.filter((t) => t.baseTool !== "symbol");');
  assert.ok(/\.filter\(\s*\(?t\)?\s*=>\s*t\.baseTool\s*[=!]==/.test(bad), "the pattern matches a known-bad line");
  const commented = strip('// const x = all.filter((t) => t.baseTool !== "symbol");');
  assert.ok(!/\.filter\(\s*\(?t\)?\s*=>\s*t\.baseTool\s*[=!]==/.test(commented), "and not a commented one");
});

/* ── sections: the measured orphaning ────────────────────────────────────── */

test("⚠⚠ renaming a Stamp Collection section carries its COMPOSITE stamps", () => {
  // Measured before the fix: the symbol followed the rename, the composite was
  // left pointing at a section name that no longer existed. The symbol is the
  // control — without it, a rule that carried nothing would also pass.
  addMyToolsSection("Title Blocks", "stampCollection");
  const sym = addToMyTools(mk("North Arrow", "symbol", { section: "Title Blocks" }));
  const grp = addToMyTools(mk("Approval Block", "group", { section: "Title Blocks" }));

  renameMyToolsSection("Title Blocks", "Title Block Stamps", "stampCollection");
  assert.equal(sectionOf(sym.id), "Title Block Stamps", "control: the symbol followed");
  assert.equal(sectionOf(grp.id), "Title Block Stamps", "and so must the composite");
});

test("⚠ deleting a Stamp Collection section releases its composite stamps too", () => {
  addMyToolsSection("Title Blocks", "stampCollection");
  const sym = addToMyTools(mk("North Arrow", "symbol", { section: "Title Blocks" }));
  const grp = addToMyTools(mk("Approval Block", "group", { section: "Title Blocks" }));

  deleteMyToolsSection("Title Blocks", "stampCollection");
  assert.equal(sectionOf(sym.id), null, "control");
  assert.equal(sectionOf(grp.id), null, "a dangling section name is worse than none");
});

test("⚠ a same-named section in the OTHER panel is untouched — the scoping still works", () => {
  addMyToolsSection("Details", "toolbox");
  addMyToolsSection("Details", "stampCollection");
  const hangerTool = addToMyTools(mk("Red Box", "rectangle", { section: "Details" }));
  const stamp = addToMyTools(mk("North Arrow", "symbol", { section: "Details" }));

  renameMyToolsSection("Details", "Detail Presets", "toolbox");
  assert.equal(sectionOf(hangerTool.id), "Detail Presets");
  assert.equal(sectionOf(stamp.id), "Details", "the stamp's own section is a different one");
});

/* ── Recents: what makes two used tools the same ─────────────────────────── */

test("⚠⚠ Recent Stamps can hold more than one stamp of the same colour", () => {
  // The library has 45 symbols sharing one red, and they all shared a signature,
  // so Recents held exactly ONE of them however many you placed.
  const reds = SYMBOL_TOOLS.filter((t) => (t.style as { strokeColor?: string }).strokeColor === "#e53935");
  assert.ok(reds.length >= 5, `expected several same-colour symbols, got ${reds.length}`);

  const push = useRecentToolsStore.getState().push;
  for (const t of reds.slice(0, 5)) push(t);
  const names = useRecentToolsStore.getState().recents.map((t) => t.name);
  assert.equal(names.length, 5, `five different stamps collapsed to ${names.length}: ${names.join(", ")}`);
  assert.deepEqual(names, reds.slice(0, 5).map((t) => t.name).reverse(), "most recent first");
});

test("⚠ two COMPOSITE stamps are distinguished by their contents", () => {
  const grp = (name: string, n: number) =>
    mk(name, "group", {
      markups: Array.from({ length: n }, (_, i) => ({ id: `m${i}`, type: "rectangle", x: i })),
    } as Partial<CustomTool>);
  const push = useRecentToolsStore.getState().push;
  push(grp("Approval Block", 3));
  push(grp("Revision Table", 7));
  assert.equal(useRecentToolsStore.getState().recents.length, 2);
});

test("⚠ the same tool used twice is still ONE recent — that is what dedup is for", () => {
  // The control. A signature that distinguished everything would "fix" the bug
  // above by never deduping at all.
  const push = useRecentToolsStore.getState().push;
  const t = SYMBOL_TOOLS[0];
  push(t); push(t); push(t);
  assert.equal(useRecentToolsStore.getState().recents.length, 1);
});

test("⚠ renaming a tool does not make it a different recent", () => {
  // `name` is deliberately outside the signature.
  const push = useRecentToolsStore.getState().push;
  push({ ...SYMBOL_TOOLS[0], name: "Before" });
  push({ ...SYMBOL_TOOLS[0], name: "After" });
  assert.equal(useRecentToolsStore.getState().recents.length, 1);
});

/* ── Defect 35: applying a preset and then DRAWING with it is one tool ─────── */

test("⚠⚠ DEFECT 35 — a preset and the markup drawn with it are ONE recent", () => {
  // ✅ Measured on `:97`: Recent Tools showed `Line` beside `Blue Line`, and
  // `1/2" EMT Conduit` twice. Applying the preset pushes the preset (a sparse
  // bag); drawing with it pushes the CAPTURED markup, whose bag holds every
  // resolved key. Same pen, same ink, two rows.
  const settings = useSettingsStore.getState().settings;
  const preset = mk("Blue Line", "line", { style: { strokeColor: "#1e88e5", strokeWidth: 2 } });
  // What `captureTool` produces from a markup drawn with it: the sparse keys,
  // plus every other STYLE_KEY resolved to the tool's default.
  const resolved = resolveToolStyle(settings, "line") as Record<string, unknown>;
  const captured = mk("Line", "line", {
    style: { ...resolved, strokeColor: "#1e88e5", strokeWidth: 2 } as CustomTool["style"],
  });
  assert.ok(
    Object.keys(captured.style ?? {}).length > Object.keys(preset.style ?? {}).length + 3,
    "the fixture must actually carry the FAT bag, or this test cannot see the defect",
  );

  const push = useRecentToolsStore.getState().push;
  push(preset);
  push(captured);
  const names = useRecentToolsStore.getState().recents.map((t) => t.name);
  assert.equal(names.length, 1, `the same tool twice: ${names.join(" + ")}`);
  // ⚠ …and it keeps the name the user recognises. ✅ Driven on `:97`: merging
  // the rows renamed the survivor to the generic `Line`, because the second
  // push is the captured markup and a capture falls back to its base tool.
  assert.equal(names[0], "Blue Line", "the merge renamed the tool it merged");
});

test("⚠ renaming still does not make a tool a different recent — the control", () => {
  // The name-keeping above must not become "the first name wins forever" in a
  // way that hides a genuinely different tool. Identity is still the appearance.
  const push = useRecentToolsStore.getState().push;
  push(mk("Before", "line", { style: { strokeColor: "#111111" } }));
  push(mk("After", "line", { style: { strokeColor: "#111111" } }));
  assert.equal(useRecentToolsStore.getState().recents.length, 1);
});

test("⚠ …and key ORDER alone never makes two tools different", () => {
  // Two bags with identical pairs stringify differently if the keys arrived in a
  // different order — a preset literal and a captured markup have no reason to
  // agree on that, and nothing would have reported it.
  const push = useRecentToolsStore.getState().push;
  push(mk("A", "rectangle", { style: { strokeColor: "#ff0000", fillColor: "#00ff00" } }));
  push(mk("B", "rectangle", { style: { fillColor: "#00ff00", strokeColor: "#ff0000" } }));
  assert.equal(useRecentToolsStore.getState().recents.length, 1);
});

test("⚠ the control: tools that would DRAW differently are still two recents", () => {
  // The failure mode of this fix is over-merging. A signature that collapsed
  // everything would pass the two tests above and make Recents useless.
  const push = useRecentToolsStore.getState().push;
  push(mk("Blue", "line", { style: { strokeColor: "#1e88e5" } }));
  push(mk("Red", "line", { style: { strokeColor: "#e53935" } }));
  push(mk("Blue fat", "line", { style: { strokeColor: "#1e88e5", strokeWidth: 9 } }));
  assert.equal(useRecentToolsStore.getState().recents.length, 3);
});

test("⚠ a takeoff preset and a run drawn with it keep the SUBJECT that tags them", () => {
  // `1/2" EMT Conduit` twice was the same defect on a measurement preset, where
  // the subject is what tags the run. Deduping must not lose it.
  const push = useRecentToolsStore.getState().push;
  const conduit = mk("1/2\" EMT Conduit", "multilength", {
    style: { strokeColor: "#e53935", strokeWidth: 1.5 },
    subject: "1/2\" EMT Conduit",
  });
  const drawn = mk("Multi-Length", "multilength", {
    style: { ...(resolveToolStyle(useSettingsStore.getState().settings, "multilength") as object), strokeColor: "#e53935", strokeWidth: 1.5 } as CustomTool["style"],
    subject: "1/2\" EMT Conduit",
  });
  push(conduit);
  push(drawn);
  const recents = useRecentToolsStore.getState().recents;
  assert.equal(recents.length, 1);
  assert.equal(recents[0].subject, "1/2\" EMT Conduit", "the tagging survived the dedup");
});

test("⚠ a different SUBJECT is a different takeoff tool even at the same appearance", () => {
  const push = useRecentToolsStore.getState().push;
  const base = { style: { strokeColor: "#e53935" }, baseTool: "multilength" };
  push(mk("EMT", "multilength", { ...base, subject: "1/2\" EMT Conduit" } as Partial<CustomTool>));
  push(mk("PVC", "multilength", { ...base, subject: "3/4\" PVC Conduit" } as Partial<CustomTool>));
  assert.equal(useRecentToolsStore.getState().recents.length, 2, "the subject is what tags the run");
});

test("⚠ a STAMP never becomes the rail Takeoff tool's lastHanger", () => {
  const push = useRecentToolsStore.getState().push;
  const hanger = mk("Red Box", "rectangle");
  push(hanger);
  push(SYMBOL_TOOLS[0]);
  push(mk("Approval Block", "group"));
  assert.equal(useRecentToolsStore.getState().lastHanger?.name, "Red Box",
    "a symbol or composite stamp must not be re-fired by the Takeoff tool");
});

/* ── reordering, as the user sees it ─────────────────────────────────────── */

/** The rows the Hanger renders in its ungrouped "My Tools" group, in order. */
const hangerGroup = () =>
  tools().filter((t) => toolBelongsToPanel(t, "toolbox") && !t.section);
/** The rows the Stamp Collection renders for one of its sections, in order. */
const stampGroup = (section?: string) =>
  tools().filter((t) => toolBelongsToPanel(t, "stampCollection") && (t.section ?? undefined) === section);
const ids = (ts: readonly CustomTool[]) => ts.map((t) => t.id);
const names = (ts: readonly CustomTool[]) => ts.map((t) => t.name);

test("⚠⚠ Move Down moves one slot IN THE PANEL, not one index in the array", () => {
  // `customTools` holds both panels' tools. Swapping with `i + dir` swapped with
  // whatever was next in the combined list — often a stamp the Hanger does not
  // show — so the click did nothing visible and had to be repeated.
  const a = addToMyTools(mk("Red Box", "rectangle"));
  addToMyTools(mk("North Arrow", "symbol"));
  addToMyTools(mk("Blue Line", "line"));

  assert.deepEqual(names(hangerGroup()), ["Red Box", "Blue Line"]);
  moveMyTool(a.id, +1, ids(hangerGroup()));
  assert.deepEqual(names(hangerGroup()), ["Blue Line", "Red Box"], "one click, one visible slot");
});

test("⚠ …and the other panel's order is left alone", () => {
  const a = addToMyTools(mk("Red Box", "rectangle"));
  addToMyTools(mk("North Arrow", "symbol"));
  addToMyTools(mk("Section Mark", "symbol"));
  addToMyTools(mk("Blue Line", "line"));

  moveMyTool(a.id, +1, ids(hangerGroup()));
  assert.deepEqual(
    names(stampGroup()),
    ["North Arrow", "Section Mark"],
    "the stamps keep their relative order",
  );
});

test("moving past the end of the displayed group is a no-op", () => {
  const a = addToMyTools(mk("Red Box", "rectangle"));
  addToMyTools(mk("North Arrow", "symbol"));
  const before = names(tools());
  moveMyTool(a.id, -1, ids(hangerGroup()));
  assert.deepEqual(names(tools()), before, "nothing above it in this group");
  moveMyTool(a.id, +1, ids(hangerGroup()));
  assert.deepEqual(names(tools()), before, "and nothing below it either");
});

test("⚠⚠ DEFECT 33 — Move Down must not swap with a row in ANOTHER SECTION", () => {
  // ✅ Measured on `:97`: three saved stamps, the third moved into a section
  // "Doors". "Move Down" on the LAST stamp of the ungrouped group swapped it with
  // the sectioned one — the persisted order changed and the screen was
  // **pixel-identical, AE 0 over the whole 1436x1130 tab**. A second click then
  // wrote nothing at all (settings.json byte-identical), because the entry had
  // reached the end of the array; the menu item stayed enabled through both.
  //
  // The panel-partition fix above was one drift behind the UI: sections split a
  // panel's list into several DISPLAYED groups, and a section is what a user
  // reads as "the list".
  const one = addToMyTools(mk("Single", "symbol"));
  const two = addToMyTools(mk("Two Boxes", "group"));
  const doors = addToMyTools(mk("Door Tag", "group", { section: "Doors" }));

  const group = ids(stampGroup());
  assert.deepEqual(group, [one.id, two.id], "the ungrouped group is the two without a section");

  moveMyTool(two.id, +1, group);
  assert.deepEqual(
    names(tools()),
    ["Single", "Two Boxes", "Door Tag"],
    "the last row of a group has nothing below it — nothing may move, in the file either",
  );
  assert.equal(sectionOf(doors.id), "Doors", "and the sectioned stamp stays where it is");
});

test("⚠ …nor with a row ABOVE it in another section", () => {
  // The mirror case, and the one the first fix's own docstring would have
  // predicted: `[ungrouped, sectioned, ungrouped]`, Move Up on the last.
  const a = addToMyTools(mk("Single", "symbol"));
  const doors = addToMyTools(mk("Door Tag", "group", { section: "Doors" }));
  const b = addToMyTools(mk("Two Boxes", "group"));

  moveMyTool(b.id, -1, ids(stampGroup()));
  assert.deepEqual(
    names(tools()),
    ["Two Boxes", "Door Tag", "Single"],
    "it trades with the row ABOVE IT IN ITS OWN GROUP, wherever that sits in the array",
  );
  assert.equal(names(stampGroup())[0], "Two Boxes", "and the group's own order changed by one slot");
  assert.equal(sectionOf(doors.id), "Doors");
  assert.equal(sectionOf(a.id), null);
});

test("⚠ reorder inside a SECTION moves within that section", () => {
  addToMyTools(mk("Ungrouped", "symbol"));
  const p = addToMyTools(mk("Door A", "group", { section: "Doors" }));
  addToMyTools(mk("Door B", "group", { section: "Doors" }));

  moveMyTool(p.id, +1, ids(stampGroup("Doors")));
  assert.deepEqual(names(stampGroup("Doors")), ["Door B", "Door A"]);
  assert.deepEqual(names(stampGroup()), ["Ungrouped"], "the ungrouped group is untouched");
});

test("⚠ an id the group does not contain moves nothing", () => {
  // The group is the panel's list; a stale menu holding a tool that has since
  // been moved out of it must not fall back to array adjacency.
  const a = addToMyTools(mk("Single", "symbol"));
  const b = addToMyTools(mk("Two Boxes", "group"));
  const before = names(tools());
  moveMyTool(b.id, -1, [a.id]);
  assert.deepEqual(names(tools()), before);
  moveMyTool("no-such-id", +1, ids(stampGroup()));
  assert.deepEqual(names(tools()), before);
});

/* ── defect 32: renaming needs the view that renders names ────────────────── */

test("⚠⚠ DEFECT 32 — Rename reveals the names it edits", () => {
  // The inline field lives inside `{view === "detail" && …}` and
  // `stampCollection.view` defaults to "symbol", so Rename set `editing` and
  // rendered NOTHING. ✅ Measured on `:97`: 16 frames across the click with no
  // dialog and no inline field in any, names unchanged on disk — and the state
  // stayed set, so switching to Detail view HOURS LATER put the input on screen
  // with the old name in it.
  const st = () => useSettingsStore.getState().settings;
  assert.equal(st().stampCollection.view, "symbol", "the default this defect lives in");
  revealToolNames("stampCollection");
  assert.equal(st().stampCollection.view, NAME_VIEW, "renaming must show the name row");
  assert.equal(st().toolbox.view, "detail", "and it must not touch the other panel");
});

test("⚠ revealToolNames is idempotent and panel-scoped", () => {
  const set = (panel: "toolbox" | "stampCollection", view: "symbol" | "detail") =>
    useSettingsStore.getState().update((s) => ({ ...s, [panel]: { ...s[panel], view } }));
  set("toolbox", "symbol");
  set("stampCollection", "symbol");
  revealToolNames("toolbox");
  const st = useSettingsStore.getState().settings;
  assert.equal(st.toolbox.view, "detail", "the Hanger has the same defect the moment its view is Symbol");
  assert.equal(st.stampCollection.view, "symbol", "the other panel is left alone");
  const before = useSettingsStore.getState().settings;
  revealToolNames("toolbox");
  assert.equal(useSettingsStore.getState().settings, before, "already showing names — no write at all");
});

/* ── §1826 Maximum Recents, and the eviction it exposed ──────────────────── */

const setMax = (n: number) =>
  useSettingsStore.getState().update((s) => ({ ...s, toolbox: { ...s.toolbox, maxRecents: n } }));
/** The rows the Takeoff Hanger's Recent Tools set actually renders. */
const visibleRecents = () =>
  useRecentToolsStore.getState().recents.filter((t) => toolBelongsToPanel(t, "toolbox"));

test("⚠⚠ STAMPS DO NOT EVICT THE RECENT TOOLS THE HANGER SHOWS", () => {
  // The defect this setting exposed, pinned as the state it was measured in.
  // `recents` is ONE array holding both kinds and the cap was one number over
  // it, so twelve placed stamps pushed every hanger tool out of a list stamps
  // are not shown in — the Stamp Collection panel has no Recents section, so
  // those twelve appeared NOWHERE while emptying the set that was there.
  //
  // ⚠ Measured before the fix: 3 hanger tools + 12 stamps → 0 visible recents.
  const push = useRecentToolsStore.getState().push;
  push(mk("Red Box", "rectangle", { style: { strokeColor: "#f00" } }));
  push(mk("Blue Line", "line", { style: { strokeColor: "#00f" } }));
  push(mk("Green Cloud", "cloud", { style: { strokeColor: "#0f0" } }));
  assert.equal(visibleRecents().length, 3, "the control: three hanger tools are in the set");

  for (let i = 0; i < 12; i++) push(mk(`Sym ${i}`, "symbol", { symbolId: `s${i}` }));

  assert.deepEqual(
    visibleRecents().map((t) => t.name),
    ["Green Cloud", "Blue Line", "Red Box"],
    "placing stamps must not empty Recent Tools",
  );
});

test("⚠ the cap is the SETTING, not a constant — and it is honoured per panel", () => {
  setMax(4);
  const push = useRecentToolsStore.getState().push;
  for (let i = 0; i < 9; i++) push(mk(`Box ${i}`, "rectangle", { style: { strokeWidth: i + 1 } }));
  for (let i = 0; i < 9; i++) push(mk(`Sym ${i}`, "symbol", { symbolId: `s${i}` }));

  const recents = useRecentToolsStore.getState().recents;
  assert.equal(visibleRecents().length, 4, "four hanger tools, as configured");
  assert.equal(recents.filter((t) => toolBelongsToPanel(t, "stampCollection")).length, 4,
    "and four stamps — each partition capped on its own");
  assert.deepEqual(visibleRecents().map((t) => t.name), ["Box 8", "Box 7", "Box 6", "Box 5"],
    "newest first, oldest dropped");
});

test("⚠⚠ LOWERING the cap trims the list already on screen", () => {
  // ⚠ Without `trim`, setting the maximum to 3 with 10 rows showing does
  // nothing at all until the next tool is applied — and if none ever is, the
  // list stays at 10 for the rest of the session. `push` is not the only moment
  // the cap can be violated; the moment the CAP MOVES is the other.
  const push = useRecentToolsStore.getState().push;
  for (let i = 0; i < 10; i++) push(mk(`Box ${i}`, "rectangle", { style: { strokeWidth: i + 1 } }));
  assert.equal(visibleRecents().length, 10, "the control: ten rows before the setting moves");

  setMaxRecents(3);

  assert.equal(visibleRecents().length, 3, "the cap applied without waiting for a push");
  assert.equal(useSettingsStore.getState().settings.toolbox.maxRecents, 3);
});

test("⚠ Maximum Recents is clamped, and a junk value cannot disable Recents", () => {
  // The number input and the schema both bound it; `setMaxRecents` is the owner
  // that must agree with them. A 0 here would make Recent Tools permanently
  // empty with no way back from the panel that sets it.
  setMaxRecents(0);
  assert.equal(useSettingsStore.getState().settings.toolbox.maxRecents, 1);
  setMaxRecents(999);
  assert.equal(useSettingsStore.getState().settings.toolbox.maxRecents, 50);
  setMaxRecents(7.6);
  assert.equal(useSettingsStore.getState().settings.toolbox.maxRecents, 8, "an integer, not a fraction of a row");
});

test("⚠ settings saved before §1826 hydrate at the old constant, 12", () => {
  // ⚠ The whole reason the default is 12 and not a rounder number: a saved
  // settings file that predates this key must not change how anyone's Recents
  // behave. Rule 26's neighbour — absent is not zero.
  const parsed = UserSettingsSchema.parse({
    toolbox: { view: "detail", iconSize: 32, hiddenSections: [], sections: [], categoryOrder: [] },
  });
  assert.equal(parsed.toolbox.maxRecents, 12);
  assert.equal(DEFAULT_SETTINGS.toolbox.maxRecents, 12);
});

/* ── §1794 the Tool Chest menu, and §1816 Hide ───────────────────────────── */

test("⚠⚠ the panel RENDERS its tool sets from the same list the Tool Chest menu offers", () => {
  /**
   * ⚠⚠ **The invariant that makes Hide safe.** §1816 hides a tool set and the
   * only way back is §1794's menu, so a set the panel renders but the menu does
   * not list can be hidden with no way to bring it back — from the panel, at
   * least, which is where a user looks.
   *
   * The panel used to spell its sets out at the render site and nowhere else;
   * writing them a second time in the menu is exactly how `LINE_STYLES` became
   * six places in four shapes and how `PAGE_TEMPLATES` and `MEDIA` drifted in
   * membership (rules 7 and 36). This asserts there is ONE array and that both
   * surfaces map it.
   *
   * ⚠ Comments stripped, per the guard above — this file's own prose names the
   * things being searched for.
   */
  const strip = (s: string) =>
    s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1");
  const src = strip(
    readFileSync(fileURLToPath(new URL("../../ui/panels/TakeoffHangerPanel.tsx", import.meta.url)), "utf8"),
  );

  assert.match(src, /const toolSets = \[/, "the panel must build one list of its tool sets");
  assert.match(src, /toolSets\.map\(\(t\) => section\(/, "…and render from it");
  assert.match(src, /\.\.\.toolSets\.map\(/, "…and build the Tool Chest menu from it");
  // The render site must not name a set directly any more — that is the second
  // list this test exists to prevent.
  assert.ok(
    !/section\("recent",/.test(src) && !/section\("my",/.test(src),
    "the render site names a set directly again — it must come from `toolSets`",
  );
});

test("⚠⚠ Hide is offered on EVERY set head, not only on user sections", () => {
  // It was wired as `sectionName != null ? … : undefined`, so Recent Tools, My
  // Tools and every catalog category had no set menu at all — right-clicking
  // them answered nothing, and Hide could not have reached them.
  const strip = (s: string) =>
    s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1");
  const src = strip(
    readFileSync(fileURLToPath(new URL("../../ui/panels/TakeoffHangerPanel.tsx", import.meta.url)), "utf8"),
  );
  assert.ok(
    !/onContextMenu=\{sectionName != null \?/.test(src),
    "the set menu is conditional on being a user section again",
  );
  // ⚠ `, tools` since §1814 (2026-10-02): the set menu's Legend item needs the set's tools. The
  // claim is unchanged — the menu is wired on EVERY head, unconditionally.
  assert.match(src, /onContextMenu=\{\(e\) => openSectionMenu\(e, key, title, sectionName, tools\)\}/);
});

test("⚠ hiddenSections holds ANY set key, not just the catalog ones Settings offers", () => {
  /**
   * Settings' Categories list only iterates the catalog (`default`, `tko-*`), so
   * before §1794 nothing could hide `recent`, `my` or a user section. The schema
   * has to accept those keys or Hide would round-trip to nothing — silently,
   * since a dropped array element is not a parse error.
   */
  const parsed = UserSettingsSchema.parse({
    toolbox: { hiddenSections: ["recent", "my", "mysec-Favorites", "tko-electrical"] },
  });
  assert.deepEqual(parsed.toolbox.hiddenSections, ["recent", "my", "mysec-Favorites", "tko-electrical"]);
});

test("captureTool and applyTool preserve customLine, dashArray, hatch, hatchScale, and customHatch", () => {
  const customLine = {
    id: "cl-tb",
    name: "Steam",
    elements: [{ kind: "line" as const, id: "e-tb", dash: [8, 4], width: 1, offset: 0 }],
  };
  const customHatch = {
    id: "ch-tb",
    name: "Grid",
    families: [{ angle: 45, origin: [0, 0] as [number, number], delta: [0, 10] as [number, number], dash: [] }],
  };
  const rect = {
    id: "m-1",
    type: "rectangle",
    page: 0,
    layerId: null,
    x: 0,
    y: 0,
    width: 100,
    height: 50,
    strokeColor: "#ff0000",
    strokeWidth: 2,
    strokeOpacity: 1,
    fillColor: "#cccccc",
    fillOpacity: 0.4,
    lineStyle: "dashed",
    dashScale: 1,
    customLine,
    hatchScale: 1.5,
    customHatch,
    author: "t",
    createdAt: 0,
    subject: "Steam Trap",
  } as const;

  const captured = captureTool(rect as never);
  assert.ok(captured);
  assert.deepEqual(captured.style.customLine, customLine);
  assert.deepEqual(captured.style.customHatch, customHatch);
  assert.equal(captured.style.hatchScale, 1.5);

  applyTool(captured);
  const afterCustom = useSettingsStore.getState().settings.toolDefaults.rectangle;
  assert.deepEqual(afterCustom.customLine, customLine);
  assert.deepEqual(afterCustom.customHatch, customHatch);
  assert.equal(afterCustom.hatchScale, 1.5);

  const plainDashTool = mk("Plain", "rectangle", {
    style: { lineStyle: "solid", fillColor: "#ffffff", hatch: "diagonal", dashArray: undefined },
  });
  applyTool(plainDashTool);
  const afterPlain = useSettingsStore.getState().settings.toolDefaults.rectangle;
  assert.equal(afterPlain.lineStyle, "solid");
  assert.equal(afterPlain.customLine, undefined);
  assert.equal(afterPlain.hatch, "diagonal");
  assert.equal(afterPlain.customHatch, undefined);

  const rawDashTool = captureTool({ ...rect, customLine: undefined, dashArray: [4, 2] } as never);
  assert.deepEqual(rawDashTool?.style.dashArray, [4, 2]);
});

test("updateMyTool updates a saved tool in place and returns null for unknown ids", () => {
  const saved = addToMyTools(
    mk("Slab Takeoff", "area", {
      subject: "Concrete",
      label: "SOG",
      depth: 4,
      section: "Structural",
      style: { strokeColor: "#2563eb", fillColor: "#2563eb", fillOpacity: 0.25, hatch: "diagonal" },
    }),
  );
  const updated = updateMyTool(saved.id, {
    name: "Thick Slab Takeoff",
    depth: 6,
    style: { strokeColor: "#dc2626", fillColor: "#dc2626", fillOpacity: 0.35, hatch: "cross" },
  });
  assert.ok(updated);
  assert.equal(updated.id, saved.id);
  assert.equal(updated.name, "Thick Slab Takeoff");
  assert.equal(updated.section, "Structural");
  assert.equal(updated.depth, 6);
  assert.equal(updated.style.hatch, "cross");

  const stored = tools().find((t) => t.id === saved.id);
  assert.equal(stored?.name, "Thick Slab Takeoff");
  assert.equal(stored?.subject, "Concrete");

  assert.equal(updateMyTool("missing-id", { name: "Nope" }), null);
});
