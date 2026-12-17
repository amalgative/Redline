import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { stripComments } from "../testing/stripComments.ts";
import { TOOL_GROUPS, isEnabled } from "../../ui/toolList.ts";
import {
  allBindings,
  appCommandChords,
  appCommandIdForEvent,
  chordFromEvent,
  conflicts,
  displayShortcutForTool,
  effectiveChords,
  idForChord,
  normalizeChord,
  toolChords,
} from "./keymap.ts";

/**
 * **What the app advertises and what it does must be the same list.**
 *
 * ## ⚠⚠⚠ THEY WERE NOT — MEASURED 2026-09-08
 *
 * The tool keys were written down twice: `ui/toolList.ts`'s `key:` field, shown
 * in every tooltip, and two hard-coded maps inside `Viewport.tsx`'s keydown
 * handler, which is what actually fires. Diffing them found:
 *
 *     stamp   toolList = "M"   Viewport = (nothing)
 *
 * **The Stamp tool advertised a shortcut that did nothing**, and no test could
 * have seen it: each copy is perfectly self-consistent and nothing compared
 * them. `keymap.md` calls itself the *"single source of truth for keyboard
 * shortcuts"* — three comments cite it and no code or test has ever read it.
 */

/* ── the chord parser ──────────────────────────────────────────────────────── */

test("⚠ every spelling already in this codebase parses", () => {
  // These are the literal forms `toolList` and `MenuBar` use today. A parser
  // that rejected them would mean rewriting the lists it exists to read.
  assert.equal(normalizeChord("V"), "V");
  assert.equal(normalizeChord("⇧F"), "Shift+F");
  assert.equal(normalizeChord("Ctrl+S"), "Mod+S");
  assert.equal(normalizeChord("Cmd+S"), "Mod+S");
  assert.equal(normalizeChord("Mod+Shift+S"), "Mod+Shift+S");
  assert.equal(normalizeChord("Del"), "Delete");
});

test("⚠⚠ modifiers land in ONE order however they were written", () => {
  // Otherwise two spellings of one chord are two different map keys, and a
  // conflict between them is invisible — which is the whole point of the map.
  for (const spelling of ["Mod+Shift+S", "Shift+Ctrl+s", "Cmd+Shift+S", "⇧Ctrl+S"]) {
    assert.equal(normalizeChord(spelling), "Mod+Shift+S", spelling);
  }
});

test("⚠⚠ `Mod`, never `Ctrl` or `Cmd` — a settings file crosses machines", () => {
  /**
   * ⚠ `settings/schema.ts` exists to be portable ("It can be exported/imported
   * across machines"). Storing the platform's own spelling would make a remapped
   * shortcut mean nothing on the other one.
   */
  assert.equal(normalizeChord("Ctrl+P"), normalizeChord("Cmd+P"));
  assert.ok(!normalizeChord("Ctrl+P")!.includes("Ctrl"));
});

test("⚠ nonsense is REFUSED, not coerced", () => {
  /**
   * ⚠ A binding nobody can press is worse than an absent one: the editor still
   * lists it and the tooltip still advertises it. That is the Stamp defect, made
   * reachable from the settings panel.
   */
  assert.equal(normalizeChord(""), null);
  assert.equal(normalizeChord("Ctrl+Foo"), null, "a multi-character key that is not a known name");
  assert.equal(normalizeChord("Hyper+S"), null, "an unknown modifier");
  assert.equal(normalizeChord("+"), "+", "a lone printable key is fine");
});

/* ── events ───────────────────────────────────────────────────────────────── */

test("⚠ an event becomes the same chord the parser produces", () => {
  assert.equal(chordFromEvent({ key: "v" }), "V");
  assert.equal(chordFromEvent({ key: "F", shiftKey: true }), "Shift+F");
  assert.equal(chordFromEvent({ key: "s", ctrlKey: true }), "Mod+S");
  assert.equal(chordFromEvent({ key: "s", metaKey: true }), "Mod+S", "Cmd must reach the same binding");
  assert.equal(chordFromEvent({ key: "Delete" }), "Delete");
  // ⚠⚠ THE ROUND TRIP: a stored chord must match the event for the key that
  // produced it, or every binding in the file is dead on arrival.
  assert.equal(chordFromEvent({ key: "f", shiftKey: true }), normalizeChord("⇧F"));
});

test("⚠⚠ a modifier pressed ALONE is not a chord", () => {
  // Holding Shift would otherwise resolve to `Shift+SHIFT` and could match.
  for (const key of ["Shift", "Control", "Alt", "Meta"]) {
    assert.equal(chordFromEvent({ key, shiftKey: true }), null, key);
  }
});

/* ── the derived list ─────────────────────────────────────────────────────── */

test("⚠⚠ the tool bindings are DERIVED from TOOL_GROUPS, and every key parses", () => {
  const bindings = toolChords();
  const keyed = TOOL_GROUPS.flatMap((g) => g.tools.filter((t) => isEnabled(t) && t.key));
  assert.ok(keyed.length >= 15, `only ${keyed.length} keyed tools — the parse broke`);
  assert.equal(
    bindings.length,
    keyed.length,
    `${keyed.length - bindings.length} tool key(s) did not parse and were DROPPED. A dropped key ` +
      `still shows in the tooltip, which is exactly the defect this module exists for: ` +
      `${keyed.filter((t) => !normalizeChord(t.key!)).map((t) => `${t.id}=${t.key}`).join(", ")}`,
  );
});

test("⚠⚠⚠ the SHIPPED tool bindings have no conflicts", () => {
  /**
   * ⚠ `keymap.md` says its bindings are "de-collided" — this is the first thing
   * that checks. Two tools on one key means one of them cannot be reached and
   * the toolbar advertises both.
   */
  const found = conflicts(effectiveChords(toolChords()));
  assert.deepEqual(
    found,
    [],
    found.map((c) => `${c.chord}: ${c.ids.join(" and ")}`).join("; "),
  );
});

/* ── overrides ────────────────────────────────────────────────────────────── */

test("⚠ an override replaces the default, and only for its own id", () => {
  const eff = effectiveChords(toolChords(), { rectangle: "Q" });
  assert.equal(eff.get("rectangle"), "Q");
  assert.equal(eff.get("ellipse"), "E", "one remap changed another tool's key");
});

test("⚠⚠ an UNPARSEABLE override is ignored, leaving the default", () => {
  /**
   * ⚠ A hand-edited settings file must not be able to silently unbind a tool.
   * `settings/schema.ts`'s domain note: a preference degrades to its default.
   */
  const eff = effectiveChords(toolChords(), { rectangle: "Hyper+Nope" });
  assert.equal(eff.get("rectangle"), "R");
});

test("⚠⚠ a conflict a user CREATES is reported, not silently resolved", () => {
  const eff = effectiveChords(toolChords(), { rectangle: "E" });
  const found = conflicts(eff);
  assert.deepEqual(found.map((c) => c.chord), ["E"]);
  assert.deepEqual(found[0]!.ids, ["ellipse", "rectangle"]);
});

test("⚠ idForChord resolves what was pressed, and answers null for an unbound key", () => {
  const eff = effectiveChords(toolChords());
  assert.equal(idForChord(eff, chordFromEvent({ key: "r" })), "rectangle");
  assert.equal(idForChord(eff, chordFromEvent({ key: "f", shiftKey: true })), "flag");
  assert.equal(idForChord(eff, chordFromEvent({ key: "q" })), null);
  assert.equal(idForChord(eff, null), null);
});

/* ── the defect itself ────────────────────────────────────────────────────── */

test("⚠⚠⚠ STAMP's advertised key resolves — it did nothing before this module", () => {
  /**
   * The one that proves the whole exercise. `toolList` has declared `key: "M"`
   * for Stamp; `Viewport.tsx`'s hard-coded map had no `m`, so the tooltip
   * promised a shortcut that was never wired.
   */
  const eff = effectiveChords(toolChords());
  assert.equal(eff.get("stamp"), "M", "toolList no longer declares M for Stamp");
  assert.equal(idForChord(eff, chordFromEvent({ key: "m" })), "stamp");
});

test("⚠⚠⚠ NOTHING hard-codes a tool keymap beside this module any more", () => {
  /**
   * ⚠ The second copy is what made the Stamp key a lie, and a source guard is
   * the only instrument that can see a second copy — each one is perfectly
   * self-consistent on its own.
   */
  const vp = stripComments(
    readFileSync(fileURLToPath(new URL("../../ui/Viewport.tsx", import.meta.url)), "utf8"),
  );
  assert.ok(vp.length > 50_000, "the strip ate Viewport.tsx");
  assert.ok(
    !/Record<string, ToolId>\s*=\s*\{/.test(vp),
    "Viewport.tsx still declares its own `Record<string, ToolId>` keymap — a second copy of the " +
      "tool keys, which is how Stamp came to advertise a shortcut that did nothing",
  );
  assert.match(vp, /idForChord\(|chordFromEvent\(/, "Viewport.tsx does not resolve through the keymap");
});

test("displayShortcutForTool respects overrides and user-added extraShortcuts", () => {
  const bindings = toolChords();
  assert.equal(displayShortcutForTool("select", bindings), "V");
  assert.equal(displayShortcutForTool("select", bindings, { select: "Q" }), "Q");
  assert.equal(displayShortcutForTool("highlight", bindings, {}, []), undefined);
  assert.equal(
    displayShortcutForTool("highlight", bindings, {}, [{ toolId: "highlight", chord: "Mod+Shift+H" }]),
    "Mod+Shift+H",
  );
});

test("appCommandChords have zero conflicts with tools and honor overrides in appCommandIdForEvent", () => {
  const appBindings = appCommandChords();
  assert.ok(appBindings.length >= 8);
  assert.deepEqual(conflicts(effectiveChords(allBindings())), []);

  assert.equal(appCommandIdForEvent({ key: "s", ctrlKey: true }), "app:save");
  assert.equal(appCommandIdForEvent({ key: "f", metaKey: true }), "app:find");
  assert.equal(appCommandIdForEvent({ key: "j", ctrlKey: true }), "app:jumpToSheet");
  assert.equal(appCommandIdForEvent({ key: "p", ctrlKey: true, shiftKey: true }), "app:commandPalette");

  const custom = { "app:save": "Mod+Alt+S" };
  assert.equal(appCommandIdForEvent({ key: "s", ctrlKey: true }, custom), null);
  assert.equal(appCommandIdForEvent({ key: "s", ctrlKey: true, altKey: true }, custom), "app:save");
});
