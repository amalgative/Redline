import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_SETTINGS,
  parseSettings,
  parseSettingsChecked,
  replacedFields,
} from "./schema.ts";

/**
 * **A settings file that does not survive parsing must not be overwritten.**
 *
 * ## ⚠⚠⚠ THE DEFECT, MEASURED BEFORE ANY OF THIS WAS WRITTEN
 *
 * `spec.md:149` requires *"strip that key, **log a warning**, and apply the
 * system default"*. The schema implemented strip-and-default across 180 `.catch`
 * sites and never implemented the warning — so a replacement was invisible, and
 * `App.tsx`'s 800 ms autosave then wrote the degraded value back over the user's
 * file. **One malformed key cost the whole file, permanently, on disk.**
 *
 * `parseSettings` DEGRADES AND RETURNS A VALUE rather than throwing, so the boot
 * loader's `catch` only ever fired on `JSON.parse` — never on a schema
 * replacement. Nothing anywhere knew.
 *
 * ⚠ Measured costs, which are larger than "the bad field is lost":
 *
 *   one bad word of three   → the ENTIRE dictionary became []      ← FIXED, see below
 *   one bad preset of two   → EVERY preset became []               ← FIXED, see below
 *   `signature` not an object → name blanked, dictionary [], presets [] — the
 *                               whole file, because nothing catches that section
 *
 * ⚠⚠ **THE FIRST TWO ARE NOW FIXED, and two tests in this file were DELETED
 * because they pinned them.** They asserted `spellUserWords === []` and
 * `customTools === []` — the all-or-nothing behaviour — which `survivors()` in
 * `schema.ts` deliberately changed. Deleting a test that pins the defect you were
 * asked to fix is correct; doing it silently is not, so it is recorded here. The
 * element-wise section at the bottom of this file asserts the replacement
 * behaviour against the same paths and the same corrupt inputs.
 *
 * ## ⚠⚠ The control that matters most
 *
 * A clean file must still be detected as clean. A degradation check that
 * over-reports suppresses autosave for everybody, and "settings don't save" is a
 * worse bug than the one being fixed, wearing the shape of a fix.
 */

/** A realistic file: a dictionary, presets, a signature, a theme choice. */
const realistic = () => ({
  behavior: { spellUserWords: ["arris", "soffit", "mullion"] },
  customTools: [
    { id: "a", name: "Cloud 2mm", baseTool: "rectangle" },
    { id: "b", name: "Area A", baseTool: "area" },
  ],
  signature: { name: "A. Lockwood", title: "PM", imageDataUrl: null },
  theme: { preset: "dark" },
});

/* ── the control: clean input is reported clean ───────────────────────────── */

test("⚠⚠ THE CONTROL: a clean realistic file reports NOTHING replaced", () => {
  /**
   * ⚠ Without this, every test below passes against a detector that flags
   * everything — and the fix becomes "nobody's settings ever persist".
   */
  const { replaced } = parseSettingsChecked(realistic());
  assert.deepEqual(replaced, [], `a clean file was reported as degraded: ${JSON.stringify(replaced)}`);
});

test("⚠⚠ THE HARSH CONTROL: DEFAULT_SETTINGS round-tripping its own schema reports nothing", () => {
  /**
   * The strongest over-report test available: every field the schema knows,
   * populated, parsed by the schema that produced it. Any tendency to report a
   * legitimate normalisation as a replacement shows up here.
   *
   * ## ⚠⚠⚠ THIS CATCHES A WALKER BUG, NOT A SCHEMA BUG — and that is the point
   *
   * `replacedFields` reports a LIST OF PATHS. When it returns one path, that is
   * indistinguishable in SHAPE from a correct detection — and a walker that
   * descends wrongly produces exactly that: a small, plausible number, of the
   * kind a real regression makes, arriving when someone is looking for one.
   *
   * ⚠ Measured elsewhere the same day: a diff over `wordlist.ts` reported
   * "1 word lost" and was nearly taken to another session as a defect. The file
   * is one `export const WORDS = "…"` line, so a line-splitting parser sees the
   * whole thing as a single token. **The failure was not nonsense, it was `1`.**
   * Nonsense would have been caught instantly.
   *
   * ▶ So this test exists to fail when the WALK is wrong rather than when the
   * schema is: feed it a structure with no replacements at all, at full depth,
   * and any non-empty result is the walker misreading shape.
   */
  const round = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
  assert.deepEqual(parseSettingsChecked(round).replaced, []);
});

test("⚠ an ABSENT key is not a replacement — `.default()` filling it is normal", () => {
  // Only paths PRESENT in the input are walked. An empty file is not degraded.
  assert.deepEqual(parseSettingsChecked({}).replaced, []);
  assert.deepEqual(parseSettingsChecked(undefined).replaced, []);
});

/* ── it detects each measured loss ────────────────────────────────────────── */



test("⚠⚠⚠ a malformed `signature` takes the WHOLE FILE, and all of it is reported", () => {
  /**
   * `SignatureSchema` is `SignatureObject.default({})`, and `.default` only fires
   * on `undefined`. A present-but-malformed signature fails, nothing catches it,
   * `safeParse` fails, and `parseSettings` returns DEFAULT_SETTINGS — every
   * setting the user ever configured.
   *
   * ⚠ `.catch({})` is deliberately NOT added to `SignatureSchema`: it would make
   * this silent, where today it is catastrophic-but-DETECTABLE, and detectable is
   * what protects the file now that the write-back is refused.
   */
  const raw = realistic();
  (raw as Record<string, unknown>).signature = "A. Lockwood";
  const { settings, replaced } = parseSettingsChecked(raw);

  assert.equal(settings.signature.name, "", "the signature survived when it should not have");
  assert.deepEqual(settings.behavior.spellUserWords, [], "the dictionary should also be gone");
  assert.ok(replaced.some((r) => r.path === "signature"), "the signature was not reported");
  assert.ok(replaced.length >= 3, `the blast radius was under-reported: ${JSON.stringify(replaced)}`);
});

/* ── the signature is the field whose loss LEAVES THE BUILDING ────────────── */

test("⚠⚠⚠ a blanked signature.name is the markup AUTHOR — the loss reaches other people's files", () => {
  /**
   * `tools/tools.ts` — `author: settings.signature.name || "user"` — and
   * `export/pdfAnnots.ts` writes that to `/T` on the exported annotation
   * (§12.5.2). So this field is not a preference that can be retyped: once a
   * markup is drawn and exported, the wrong attribution is in a document
   * somebody else holds.
   *
   * ⚠ This test asserts the INPUT to that path, not the export itself — it pins
   * why this field is treated separately, so the reason survives someone deciding
   * the detector is noisy.
   */
  const raw = realistic();
  (raw as Record<string, unknown>).signature = { name: 42, title: "PM", imageDataUrl: null };
  const { settings } = parseSettingsChecked(raw);
  assert.equal(settings.signature.name, "", "a non-string name should not survive");
  assert.equal(settings.signature.name || "user", "user", "…and the author falls back to a generic");
});

/* ── the diff itself ──────────────────────────────────────────────────────── */

test("⚠⚠ the walker finds EVERY replacement, not just the first — a partial walk looks like a small real result", () => {
  /**
   * ⚠ A walker that returns after the first hit, or that fails to descend into
   * arrays of objects, reports a SHORTER list — never an obviously wrong one. So
   * this pins the count on a structure with three replacements at three depths,
   * including inside an array element, where a naive walk finds one.
   */
  const raw = { top: 1, mid: { a: "x" }, arr: [{ k: "keep" }, { k: "bad" }] };
  const parsed = { top: 2, mid: { a: "y" }, arr: [{ k: "keep" }, { k: "REPLACED" }] };
  const found = replacedFields(raw, parsed).map((f) => f.path).sort();
  assert.deepEqual(found, ["arr[1].k", "mid.a", "top"], "the walk did not reach every replacement");
});

test("⚠ replacedFields reports the path from the ROOT, not from the catch site", () => {
  const found = replacedFields({ a: { b: { c: 1 } } }, { a: { b: { c: 2 } } });
  assert.deepEqual(found.map((f) => f.path), ["a.b.c"]);
});

test("⚠ parseSettings is UNCHANGED — the profiles callers must not have to care", () => {
  /**
   * `profilesStore` calls it twice with different needs: a snapshot of live
   * settings that should never degrade, and applying an old profile where
   * degradation is expected and must not block. Neither is a boot load, and
   * changing the shared signature would have made both decide something they
   * have no stake in.
   */
  const s = parseSettings(realistic());
  assert.equal(s.signature.name, "A. Lockwood");
  assert.deepEqual(s.behavior.spellUserWords, ["arris", "soffit", "mullion"]);
});

/* ── element-wise: one bad element costs one element ──────────────────────── */

/**
 * **`.catch([])` on an array used to be all-or-nothing.** One bad word cost the
 * whole dictionary; one bad preset cost every preset. `survivors()` drops the
 * element instead of the collection — but ONLY where elements are independent.
 */

test("⚠⚠⚠ one bad word of three: the other TWO SURVIVE, the path is REPORTED, and it still counts as degraded", () => {
  /**
   * ⚠⚠ **All three properties in one test, deliberately.** Passing any two is a
   * plausible half-fix:
   *  · survive + report, not degraded  → the file gets overwritten anyway;
   *  · survive + degraded, no report   → nobody can see which field broke;
   *  · report + degraded, no survivors → the original all-or-nothing defect.
   */
  const raw = realistic();
  raw.behavior.spellUserWords = ["arris", 42 as unknown as string, "mullion"];
  const { settings, replaced } = parseSettingsChecked(raw);

  // 1 · the survivors
  assert.deepEqual(settings.behavior.spellUserWords, ["arris", "mullion"]);
  // 2 · reported, by path, and the counts distinguish partial from total loss
  const hit = replaced.find((r) => r.path === "behavior.spellUserWords");
  assert.ok(hit, `not reported: ${JSON.stringify(replaced)}`);
  assert.equal(hit!.was, "array[3]");
  assert.equal(hit!.now, "array[2]");
  // 3 · still a degraded load, so the boot loader still refuses to overwrite
  assert.ok(replaced.length > 0, "a dropped element must still suppress the write-back");
});

test("⚠⚠ THE CONTROL: a wholly valid array is untouched and NOT reported", () => {
  /**
   * ⚠ Without this, `survivors()` could be dropping elements nobody noticed —
   * and every test above would still pass while good words vanished.
   */
  const { settings, replaced } = parseSettingsChecked(realistic());
  assert.deepEqual(settings.behavior.spellUserWords, ["arris", "soffit", "mullion"]);
  assert.deepEqual(settings.customTools.map((t) => t.id), ["a", "b"]);
  assert.deepEqual(replaced, []);
});

test("⚠ one bad preset costs ONE preset, not every preset", () => {
  const raw = realistic();
  raw.customTools = [{ id: "a", name: "Cloud 2mm", baseTool: "rectangle" }, { name: "no id" } as never];
  const { settings, replaced } = parseSettingsChecked(raw);
  assert.deepEqual(settings.customTools.map((t) => t.name), ["Cloud 2mm"]);
  assert.ok(replaced.some((r) => r.path === "customTools" && r.was === "array[2]" && r.now === "array[1]"));
});

test("⚠⚠ an ORDERING is deliberately NOT element-wise — a hole is not a partial success", () => {
  /**
   * ⚠ `toolGroupOrder` keeps plain `.catch`. An ordering missing one entry is a
   * different ordering nobody chose; resetting to the default is the more honest
   * failure. This pins the DECISION so a later sweep does not "finish the job"
   * by making every array element-wise.
   */
  const raw = { layout: { toolGroupOrder: ["draw", 42, "measure"] } } as unknown;
  const { settings } = parseSettingsChecked(raw);
  assert.deepEqual(
    settings.layout.toolGroupOrder,
    [],
    "an ordering should reset wholesale, not come back with a hole",
  );
});

test("⚠ a non-array still resets wholesale — `survivors` does not invent a collection", () => {
  const raw = realistic();
  (raw as Record<string, unknown>).customTools = "not an array";
  const { settings, replaced } = parseSettingsChecked(raw);
  assert.deepEqual(settings.customTools, []);
  assert.ok(replaced.some((r) => r.path === "customTools"));
});

/* ⚠⚠ owner, 2026-09-23: a 0.7.2 tick of "Enable collaboration" must NOT carry into 0.7.3's
   "Check my Huddles in the background" — a different job that dials out. The switch moved
   to a NEW key, and the old one stays in the schema so an upgrader's file is not reported
   as replaced (which would banner the first launch red and stop settings saving). */
test("⚠⚠ upgrading a 0.7.2 file with collab.enabled = true starts the background check OFF — and reports NOTHING replaced", () => {
  const old = { ...JSON.parse(JSON.stringify(DEFAULT_SETTINGS)), collab: { enabled: true, rooms: [], lastRoomId: "" } };
  delete old.collab.backgroundCheck;
  const { settings, replaced } = parseSettingsChecked(old);
  assert.equal(settings.collab.backgroundCheck, false, "the old tick carried into the background check");
  assert.deepEqual(replaced, [], "an upgrader's file reads as damaged — a red banner and no saving on first launch");
  /* The control: the new key round-trips when a person turns it on. */
  const on = parseSettingsChecked({ ...old, collab: { ...old.collab, backgroundCheck: true } });
  assert.equal(on.settings.collab.backgroundCheck, true);
  assert.deepEqual(on.replaced, []);
});

test("batchPresets survivor parsing keeps valid Compare/Overlay/Slip presets and drops corrupt entries", () => {
  const raw = {
    batchPresets: [
      { id: "bp1", name: "IFC Compare", kind: "compare", sensitivity: "high", autoAlign: true, suffix: "_rev" },
      { id: "bp2", name: "Bad", kind: "not-a-kind" },
    ],
  };
  const { settings } = parseSettingsChecked(raw);
  assert.equal(settings.batchPresets.length, 1);
  assert.equal(settings.batchPresets[0]?.id, "bp1");
  assert.equal(settings.batchPresets[0]?.sensitivity, "high");
});
