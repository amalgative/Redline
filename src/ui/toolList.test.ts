import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripComments } from "../engine/testing/stripComments";
import { fileURLToPath } from "node:url";
import { TOOLS, TOOL_GROUPS, isEnabled, orderToolGroups, toolIdOf } from "./toolList.ts";

/**
 * The tool taxonomy — and the **unchecked cast** at the bottom of it.
 *
 * ## ⚠⚠ Why this needs a source-scanning test rather than a type test
 *
 * `toolIdOf` is `(t) => t.id as ToolId`. `ToolId` is a type-only union in
 * `sceneStore.ts`, so nothing at runtime knows what its members are and the cast
 * is unchecked in both directions: a typo in a `TOOL_GROUPS` id — `"elipse"`,
 * `"polygonCutout"` — type-checks, builds, ships, and then
 * `setActiveTool("elipse")` puts the scene into a mode no handler serves. The
 * click does nothing, with no error anywhere.
 *
 * The only way to catch that without a runtime enum is to read the union out of
 * the source and compare, which is what the first test does. It is the same
 * technique `sourceHygiene.test.ts` uses, and for the same reason: the invariant
 * is real, and the type system cannot express it here.
 *
 * ⚠ **Disabled entries are deliberately exempt.** The module's own docstring
 * says a disabled tool's `id` is "a slug, not a live ToolId" — placeholders
 * signpost the taxonomy before the tool exists. So the check applies to enabled
 * tools only, which is exactly the set `toolIdOf` is documented as safe for.
 */

const SCENE_STORE = fileURLToPath(new URL("../state/sceneStore.ts", import.meta.url));
const MARKUP = fileURLToPath(new URL("../engine/scene/markup.ts", import.meta.url));

/**
 * The `ToolId` union, read out of its own source.
 *
 * ⚠⚠ **It is TWO sources, and missing the second one is the trap.** The union
 * ends `| MarkupType`, and `MarkupType = Markup["type"]` — so every markup
 * discriminant in `markup.ts` is also a ToolId. A first version of this parser
 * read only `sceneStore.ts` and flagged `line`, `text`, `pen`, `rectangle` and
 * fourteen more as invalid. They are all perfectly valid; the PROBE was
 * incomplete, and it produced a confident list of twenty non-defects.
 *
 * ⚠ **LINE-WISE, with `//` comments dropped first**, for a second reason found
 * the same way: an earlier version sliced to the first `;` and got SIX ids,
 * because a doc comment inside the union reads "Creates no markup; hands the
 * rect to the app". Comment text must never reach the matcher — the same rule,
 * and the same failure, that `sourceHygiene.test.ts` records at length.
 *
 * Both mistakes were caught by the `>= 20` floor below. That floor is the reason
 * this guard is trustworthy rather than merely green.
 */
function toolIdUnion(): Set<string> {
  const ids: string[] = [];

  // 1. The explicit string literals in `export type ToolId = …`.
  /**
   * ⚠⚠ **`stripComments`, not a `//` regex.** This dropped line comments only,
   * so a BLOCK comment inside the union — one arrived on 2026-09-08 explaining
   * `redactselect` — had its quoted examples read as ToolId literals. A parser
   * that counts the documentation is the same defect as an absence assertion
   * that fires on it; `stripComments.ts` exists for exactly this and preserves
   * nothing else about the text, which is why the line scan below still works.
   */
  const lines = stripComments(readFileSync(SCENE_STORE, "utf8")).split("\n");
  const start = lines.findIndex((l) => l.startsWith("export type ToolId ="));
  assert.ok(start >= 0, "could not find `export type ToolId =` — this guard has gone blind");
  /** The union's LAST line — where its terminating `;` falls. */
  let end = lines.length - 1;
  for (let i = start; i < lines.length; i++) {
    for (const m of lines[i]!.matchAll(/"([a-z]+)"/g)) ids.push(m[1]!);
    if (lines[i]!.includes(";")) {
      end = i;
      break;
    }
  }
  const literals = ids.length;
  assert.ok(literals >= 20, `only parsed ${literals} ToolId literals — the parser has drifted`);

  // 2. Every markup discriminant, because the union closes with `| MarkupType`.
  /**
   * ⚠⚠ **This searched `lines.slice(start, start + 60)` and the WINDOW EXPIRED.**
   * A comment added inside the union pushed `| MarkupType` past line 60 and all
   * three tests that use this parser failed — on a tree where the union was
   * exactly as this expects. **Third fixed-window guard to expire in one day**
   * (`actions.test.ts`'s 2200-byte slice, `PagesPanel`'s five line pins, this).
   * ▶ Bounded by the union's OWN terminator now, which is what "the union" means.
   */
  assert.ok(
    lines.slice(start, end + 1).some((l) => l.includes("| MarkupType")),
    "the ToolId union no longer ends with `| MarkupType` — re-check what this parser must read",
  );
  for (const m of readFileSync(MARKUP, "utf8").matchAll(/^ {2}type: "([a-z]+)"/gm)) ids.push(m[1]);
  assert.ok(ids.length - literals >= 15, `only parsed ${ids.length - literals} markup types`);

  return new Set(ids);
}

/**
 * Enabled entries whose id is deliberately NOT a `ToolId`, because the UI
 * intercepts them before `setActiveTool` is ever reached.
 *
 * ⚠⚠ **An exemption is a claim, and this repo has found eight of twelve such
 * claims wrong** — so each entry names the handlers that must intercept it, and
 * the test below reads those files to check they still do. An exemption that
 * stops being true fails here instead of quietly re-opening the hole it was
 * granted for.
 */
const INTERCEPTED: { id: string; why: string; handlers: string[] }[] = [
  {
    id: "takeoff",
    why: "Re-fires the last Takeoff Hanger tool rather than entering a mode — it never becomes an activeTool, so it needs no ToolId.",
    handlers: ["panels/ToolsPanel.tsx", "MenuBar.tsx"],
  },
];

test("⚠⚠ EVERY enabled tool's id is a real ToolId — `toolIdOf` casts without checking", () => {
  const union = toolIdUnion();
  const exempt = new Set(INTERCEPTED.map((e) => e.id));
  const bad = TOOLS.filter(isEnabled)
    .map((t) => toolIdOf(t) as string)
    .filter((id) => !union.has(id) && !exempt.has(id));
  assert.deepEqual(
    bad,
    [],
    "these enabled tools cast to a ToolId that does not exist, so selecting them " +
      "puts the scene in a mode nothing serves — silently:\n  " + bad.join("\n  "),
  );
});

test("⚠⚠ every INTERCEPTED exemption is still true — the handler must still catch it", () => {
  for (const e of INTERCEPTED) {
    // It must still be an enabled tool; otherwise the exemption is dead weight.
    assert.ok(TOOLS.some((t) => t.id === e.id && isEnabled(t)), `"${e.id}" is exempted but is not an enabled tool`);
    // And it must genuinely NOT be a ToolId — else the exemption is hiding nothing
    // and should be deleted rather than left to look load-bearing.
    assert.ok(!toolIdUnion().has(e.id), `"${e.id}" IS a ToolId now — delete its exemption`);
    assert.ok(e.why.length > 40, `"${e.id}" needs a real reason`);
    for (const h of e.handlers) {
      const src = readFileSync(fileURLToPath(new URL(`./${h}`, import.meta.url)), "utf8");
      assert.match(
        src,
        new RegExp(`t\\.id === "${e.id}"`),
        `${h} no longer intercepts "${e.id}" — it would now be passed to setActiveTool as an invalid ToolId`,
      );
    }
  }
});

test("⚠ the ToolId guard is not vacuous — it SEES a planted bad id", () => {
  // A green result above must mean something. Prove the membership test rejects.
  const union = toolIdUnion();
  assert.ok(union.has("select"), "the parser lost a known-good id");
  assert.ok(!union.has("elipse"), "the parser accepts anything — it is not discriminating");
  assert.ok(!union.has(""), "the parser matched an empty id");
});

test("⚠⚠ tool ids are unique across ALL groups — a duplicate makes one unreachable", () => {
  const ids = TOOLS.map((t) => t.id);
  const dupes = ids.filter((id, i) => ids.indexOf(id) !== i);
  assert.deepEqual([...new Set(dupes)], [], "duplicate tool ids");
  const groupIds = TOOL_GROUPS.map((g) => g.id);
  assert.equal(new Set(groupIds).size, groupIds.length, "duplicate group id");
});

test("⚠⚠ no two tools claim the same keyboard shortcut — the second would never fire", () => {
  const keyed = TOOLS.filter((t) => t.key);
  const keys = keyed.map((t) => t.key!);
  const dupes = keys.filter((k, i) => keys.indexOf(k) !== i);
  assert.deepEqual(
    [...new Set(dupes)],
    [],
    "two tools share a shortcut:\n  " +
      [...new Set(dupes)].map((k) => `${k} → ${keyed.filter((t) => t.key === k).map((t) => t.id).join(", ")}`).join("\n  "),
  );
});

test("⚠ every tool and group carries a non-empty label — the UI renders it verbatim", () => {
  for (const g of TOOL_GROUPS) {
    assert.ok(g.label.trim().length > 0, `group "${g.id}" has no label`);
    assert.ok(g.tools.length > 0, `group "${g.id}" is empty`);
    for (const t of g.tools) {
      assert.ok(t.label.trim().length > 0, `tool "${t.id}" has no label`);
      if (t.hint !== undefined) assert.ok(t.hint.trim().length > 0, `tool "${t.id}" has an empty hint`);
      if (t.key !== undefined) assert.ok(t.key.trim().length > 0, `tool "${t.id}" has an empty key`);
    }
  }
});

test("⚠ TOOLS is exactly the groups flattened, in order — no tool is dropped or reordered", () => {
  assert.deepEqual(TOOLS.map((t) => t.id), TOOL_GROUPS.flatMap((g) => g.tools).map((t) => t.id));
  assert.equal(TOOLS.length, TOOL_GROUPS.reduce((n, g) => n + g.tools.length, 0));
});

test("⚠⚠ isEnabled DEFAULTS TO TRUE — an omitted flag must not disable a working tool", () => {
  // `enabled?: boolean` with `t.enabled !== false`. Reading it as `!!t.enabled`
  // would disable every tool that simply omits the field, which is most of them.
  assert.equal(isEnabled({ id: "x", label: "x" }), true, "an omitted flag must mean enabled");
  assert.equal(isEnabled({ id: "x", label: "x", enabled: true }), true);
  assert.equal(isEnabled({ id: "x", label: "x", enabled: false }), false);
  assert.ok(TOOLS.filter(isEnabled).length > TOOLS.length / 2, "most tools should be live");
});

test("⚠⚠ orderToolGroups SWEEP: every permutation returns every group exactly once", () => {
  const ids = TOOL_GROUPS.map((g) => g.id);
  // Rotations are enough to exercise the reorder without factorial blow-up, and
  // they cover "first becomes last", which is where a splice bug shows.
  for (let r = 0; r < ids.length; r++) {
    const order = [...ids.slice(r), ...ids.slice(0, r)];
    const got = orderToolGroups(order);
    assert.deepEqual(got.map((g) => g.id), order, `rotation ${r} did not honour the order`);
    assert.equal(new Set(got).size, TOOL_GROUPS.length, `rotation ${r} dropped or duplicated a group`);
  }
});

test("⚠⚠ orderToolGroups never LOSES a group — a saved order predating a new group still shows it", () => {
  const ids = TOOL_GROUPS.map((g) => g.id);
  // A stored order from an older version names only some groups. The rest must
  // still appear, in their natural order, after the listed ones — otherwise
  // shipping a new tool group makes it invisible to every existing user.
  for (let k = 0; k <= ids.length; k++) {
    const partial = ids.slice(0, k);
    const got = orderToolGroups(partial).map((g) => g.id);
    assert.equal(new Set(got).size, ids.length, `a partial order of ${k} lost a group`);
    assert.deepEqual(got.slice(0, k), partial, "the listed ids must come first, in order");
    assert.deepEqual(got.slice(k), ids.filter((id) => !partial.includes(id)), "the rest must keep natural order");
  }
});

test("⚠ orderToolGroups ignores junk: unknown ids, duplicates and empty", () => {
  const ids = TOOL_GROUPS.map((g) => g.id);
  assert.deepEqual(orderToolGroups([]).map((g) => g.id), ids, "empty order → the default");
  assert.deepEqual(orderToolGroups(["nope", "gone"]).map((g) => g.id), ids, "all-unknown → the default order");
  // A duplicate in the stored order must not emit the group twice.
  const dup = orderToolGroups([ids[1], ids[1], ids[0]]).map((g) => g.id);
  assert.equal(new Set(dup).size, ids.length, "a repeated id produced a duplicate group");
  assert.deepEqual(dup.slice(0, 2), [ids[1], ids[0]]);
});

test("⚠⚠⚠ every ENABLED tool has its own icon — a missing glyph renders a DOT, not an error", () => {
  /**
   * ## ⚠⚠ THE FAILURE MODE IS SILENCE, WHICH IS WHY THIS IS A TEST
   *
   * `ToolIcon` renders `PATHS[tool] ?? FALLBACK_ICON`. A tool whose id is not in
   * `PATHS` gets a neutral dot — no error, no warning, nothing in any gate.
   * **Six live tools shipped wearing it** (Loupe, Eraser, Mark for Redaction,
   * Polygon Cutout, Ellipse Cutout, Dynamic Fill), and the toolbar looked like
   * it had six broken buttons. Reported by the owner, 2026-09-08.
   *
   * ⚠ Read out of `icons.tsx`'s SOURCE rather than by rendering: this repo has
   * no jsdom, so a component's output cannot be inspected here. The parse is
   * asserted non-vacuous below — a regex that silently matched nothing would
   * make this pass while measuring nothing, which is the failure this repo
   * keeps paying for.
   *
   * ⚠ ENABLED tools only. A disabled "coming soon" placeholder wearing the
   * fallback dot is honest — it is not a button yet.
   */
  const src = readFileSync(fileURLToPath(new URL("./icons.tsx", import.meta.url)), "utf8");
  const at = src.indexOf("const PATHS");
  assert.notEqual(at, -1, "PATHS not found in icons.tsx — this test is measuring nothing");
  const body = src.slice(at, src.indexOf("const FALLBACK_ICON", at));
  const keys = new Set([...body.matchAll(/^ {2}([a-z0-9]+):/gm)].map((m) => m[1]!));
  assert.ok(keys.size >= 20, `only ${keys.size} icon keys parsed — the parse broke, not the icons`);
  assert.ok(keys.has("select"), "the parse did not even find `select` — it is not reading PATHS");

  const missing = TOOL_GROUPS.flatMap((g) =>
    g.tools.filter((t) => isEnabled(t) && !keys.has(t.id)).map((t) => `${g.label}/${t.id} (${t.label})`),
  );
  assert.deepEqual(
    missing,
    [],
    `${missing.join(", ")} — each renders the neutral fallback dot in the toolbar, which looks ` +
      `like a broken button and reports nothing anywhere.`,
  );
});
