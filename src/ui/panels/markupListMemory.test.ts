import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { sameKept, startMarkupListMemory, type KeptArrangement } from "./markupListMemory.ts";
import { useLayoutStore } from "../../state/layoutStore.ts";
import { useSettingsStore } from "../../state/settingsStore.ts";
import { DEFAULT_SETTINGS, parseSettings } from "../../engine/settings/schema.ts";

/**
 * The Markups List reopens as it was left — the ORDER of three things, on the real stores.
 * (The browser half — a real reload — is `probe-markupviews.mjs`.)
 */

const KEPT: KeptArrangement = { colVis: { author: false, length: true }, colOrder: ["label", "length"], sortCol: "length", sortDir: -1, groupBy: "label" };
const kept = () => useSettingsStore.getState().settings.markupListArrangement;
const live = () => {
  const s = useLayoutStore.getState();
  return { colVis: s.markupColVis, colOrder: s.markupColOrder, sortCol: s.markupsSortCol, sortDir: s.markupsSortDir, groupBy: s.markupsGroupBy };
};

let stop: () => void = () => {};
beforeEach(() => {
  stop();
  useLayoutStore.setState({ markupColVis: {}, markupColOrder: [], markupsSortCol: null, markupsSortDir: 1, markupsGroupBy: null });
  useSettingsStore.setState({ settings: DEFAULT_SETTINGS, hydrated: false });
});

test("⛔⛔ NOTHING is written before the saved settings arrive — a default must never land on top of what was kept", () => {
  stop = startMarkupListMemory();
  // The list changes while settings are still the defaults (the app has only just started).
  useLayoutStore.getState().setMarkupsGroupBy("page");
  useLayoutStore.getState().setMarkupColVis("author", false);
  assert.equal(kept(), null, "the list wrote itself into settings before they had loaded");
  // Now the file arrives, holding what the person had.
  useSettingsStore.setState({ settings: { ...DEFAULT_SETTINGS, markupListArrangement: KEPT }, hydrated: true });
  assert.ok(sameKept(live(), KEPT), `the kept arrangement was not put back (${JSON.stringify(live())})`);
  assert.ok(sameKept(kept()!, KEPT), "the kept arrangement was overwritten on the way in");
});

test("⛔ the kept arrangement is put back ONCE, when settings arrive — also when they had arrived already", () => {
  useSettingsStore.setState({ settings: { ...DEFAULT_SETTINGS, markupListArrangement: KEPT }, hydrated: true });
  stop = startMarkupListMemory();
  assert.ok(sameKept(live(), KEPT));
  // The person then changes the list; an unrelated settings change must not put the old one back.
  useLayoutStore.getState().setMarkupsGroupBy(null);
  useSettingsStore.getState().update((s) => ({ ...s, markupStatuses: [...s.markupStatuses, "New"] }));
  assert.equal(live().groupBy, null, "an unrelated settings change re-applied the kept arrangement over the person's change");
});

test("⛔ after that, every change to the list is kept — as a COPY", () => {
  useSettingsStore.setState({ hydrated: true });
  stop = startMarkupListMemory();
  useLayoutStore.getState().setMarkupColVis("author", false);
  useLayoutStore.getState().setMarkupColOrder(["label", "page"]);
  useLayoutStore.getState().cycleMarkupSort("page");
  useLayoutStore.getState().setMarkupsGroupBy("label");
  assert.deepEqual(kept(), { colVis: { author: false }, colOrder: ["label", "page"], sortCol: "page", sortDir: 1, groupBy: "label" });
  assert.notEqual(kept()!.colOrder, useLayoutStore.getState().markupColOrder, "settings share the list's own array");
});

test("⚠ a first run keeps nothing until something is arranged, and a change that is not the list's writes nothing", () => {
  useSettingsStore.setState({ hydrated: true });
  stop = startMarkupListMemory();
  const before = useSettingsStore.getState().settings;
  useLayoutStore.getState().setMarkupsHeight(300);
  useLayoutStore.getState().toggleMarkups();
  assert.equal(useSettingsStore.getState().settings, before, "resizing or folding the sheet rewrote settings");
  assert.equal(kept(), null);
  useLayoutStore.getState().setMarkupsGroupBy("page");
  assert.equal(kept()?.groupBy, "page");
});

test("⚠ putting the kept arrangement back does not write it straight back out", () => {
  useSettingsStore.setState({ settings: { ...DEFAULT_SETTINGS, markupListArrangement: KEPT }, hydrated: true });
  const before = useSettingsStore.getState().settings;
  stop = startMarkupListMemory();
  assert.equal(useSettingsStore.getState().settings, before, "restoring caused a settings write — on a degraded load that write is the one that must not happen");
});

test("⚠⚠ settings replaced from OUTSIDE — a profile, an import — move the list; our own write does not loop", () => {
  useSettingsStore.setState({ hydrated: true });
  stop = startMarkupListMemory();
  useLayoutStore.getState().setMarkupsGroupBy("page");
  assert.equal(live().groupBy, "page");
  // A profile is applied: the whole settings object is replaced.
  useSettingsStore.getState().setSettings({ ...DEFAULT_SETTINGS, markupListArrangement: KEPT });
  assert.ok(sameKept(live(), KEPT), "a profile's arrangement did not reach the list");
  assert.ok(sameKept(kept()!, KEPT));
});

test("stopping it stops both halves", () => {
  useSettingsStore.setState({ hydrated: true });
  stop = startMarkupListMemory();
  stop();
  useLayoutStore.getState().setMarkupsGroupBy("page");
  assert.equal(kept(), null);
  stop = () => {};
});

test("settings: the kept arrangement survives a round trip, a damaged one is dropped, and there is no search in it", () => {
  assert.equal(parseSettings({}).markupListArrangement, null);
  assert.deepEqual(parseSettings({ markupListArrangement: KEPT }).markupListArrangement, KEPT);
  assert.equal(parseSettings({ markupListArrangement: "yes" }).markupListArrangement, null);
  const withSearch = parseSettings({ markupListArrangement: { ...KEPT, search: "door" } }).markupListArrangement as Record<string, unknown>;
  assert.ok(!("search" in withSearch), "a search was kept — it would hide rows at the next start with nothing to say why");
});
