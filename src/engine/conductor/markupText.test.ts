import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { conductor } from "./conductor.ts";
import { registerConductorActions } from "./actions.ts";
import { history } from "../commands/history.ts";
import { useSceneStore } from "../../state/sceneStore.ts";
import { useDocumentsStore } from "../../state/documentsStore.ts";
import type { Markup } from "../scene/markup.ts";

/**
 * `markup.modify` must be able to correct a markup's WORDS.
 *
 * ⚠⚠ **`content` and `label` were absent from `markupPatch`, the zod whitelist
 * that strips unknown keys in silence.** A client asking to fix a typo in a
 * callout got `{ ok: true }`, an entry in the undo stack, and no change on the
 * sheet. This is the `slope` / `cutouts` / `overlayText` family (see
 * `scene/redactionOverlay.test.ts`), with the distinction that these two are the
 * fields an MCP client reaches for FIRST — "change that note to say X" is the
 * most obvious thing to ask an assistant to do with a markup.
 *
 * ⚠ The spell walker (`App.tsx`) already writes both through
 * `ModifyMarkupsCommand`, and its comment names this schema as the reason. So
 * the app was never broken; the MCP surface was lying about what it did.
 *
 * ## Two instruments, on purpose
 *
 * 1. **The MANIFEST** — the JSON Schema an MCP client actually receives. A
 *    `src.includes("content:")` guard would pass on the doc comment that
 *    explains the field, which is how the row-menu guard was decoration twice
 *    (HANDOFF 2026-07-29). `slope.test.ts` and `cutouts.test.ts` read the source
 *    for their fields; this file does not.
 * 2. **A real dispatch** — because a key can be in the schema and still be
 *    dropped by the handler. Only the round trip proves the scene changed.
 */

let registered = false;
function ensure() {
  if (!registered) {
    registerConductorActions();
    registered = true;
  }
}

/** The `patch` sub-schema of `markup.modify`, as the MCP client sees it. */
function patchSchema(): Record<string, unknown> {
  ensure();
  const tool = conductor.manifest().find((t) => t.name === "markup.modify");
  assert.ok(tool, "markup.modify is not registered");
  const input = tool!.inputSchema as { properties?: Record<string, unknown> };
  const patch = input.properties?.patch as { properties?: Record<string, unknown> } | undefined;
  assert.ok(patch?.properties, "markup.modify has no `patch` object in its schema");
  return patch!.properties!;
}

/**
 * Style/meta fields `markupPatch` deliberately does NOT carry, each with the
 * reason. ⚠ Module scope so the sweep and the dumping-ground guard below read
 * the SAME map — the first version of that guard held a hand-copied list, so a
 * bogus name in here left it green. `TEXT_PAD`'s second copy, one file over.
 */
const DELIBERATE = new Map([
  ["dashArray", "wins over `lineStyle`; render/dash.ts owns that precedence — see actions.ts"],
  ["author", "provenance — a patch that rewrites it forges authorship"],
  ["createdAt", "provenance — an edit time is `modifiedAt`, not a second creation date"],
  ["groupId", "grouping is a COMMAND (group/ungroup), not a field to poke"],
  ["custom", "a Record — needs a merge-vs-replace decision before it has one meaning"],
  ["measureAs", "changes the QUANTITY reported; no UI writes it either, so there is no gap"],
  ["endAttach", "relational (which markup an end is bound to), not style"],
  ["photos", "attached site photo binaries captured via upload or camera; edited in PropertiesPanel, not via scalar MCP patch"],
  ["audioNotes", "attached voice-note audio binaries recorded via microphone; edited in PropertiesPanel/FlagsPanel/FieldQuickBar, not via scalar MCP patch"],
  ["videos", "attached field video clip binaries recorded/uploaded via MediaCaptureControls; edited in PropertiesPanel/FlagsPanel/FieldQuickBar, not via scalar MCP patch"],
  ["punch", "structured field punch metadata (status/trade/priority/assignee/dueDate) is managed through the Punch List workflow rather than scalar style patches"],
  ["costCode", "estimating cost code / CSI identifier edited via Markups List batch bar; stays in scene/sidecar payload rather than scalar style patch"],
]);

const DOC = "doc-markup-text";

const base = {
  page: 0,
  layerId: null,
  strokeColor: "#000000",
  strokeWidth: 1,
} as const;

/** A text markup with a box deliberately NOT matched to its content. */
const textMarkup = (id: string, content: string): Markup =>
  ({
    ...base,
    id,
    type: "text",
    x: 10,
    y: 10,
    width: 100,
    height: 20,
    content,
    fontFamily: "Helvetica",
    fontSize: 12,
    textColor: "#000000",
    bold: false,
    italic: false,
    underline: false,
    align: "left",
    lineHeight: 1.2,
  }) as unknown as Markup;

const flagMarkup = (id: string, label: string): Markup =>
  ({ ...base, id, type: "flag", x: 0, y: 0, width: 12, height: 12, label }) as unknown as Markup;

function seed(markups: Markup[]): void {
  useDocumentsStore.setState({
    ...useDocumentsStore.getState(),
    documents: [{ id: DOC, name: "t.pdf", currentPage: 0 }] as never,
    activeDocId: DOC,
  });
  useSceneStore.getState().createScene(DOC);
  useSceneStore.getState().setMarkups(DOC, markups);
  useSceneStore.getState().setSelection(DOC, []);
}

const find = (id: string) =>
  useSceneStore.getState().scenes[DOC].markups.find((m) => m.id === id) as
    | (Markup & { content?: string; label?: string })
    | undefined;

test("⚠⚠ markup.modify can set a text/callout/note `content`", () => {
  assert.ok(
    "content" in patchSchema(),
    "`content` is drawn and exported but nothing over MCP could set it — add it to markupPatch",
  );
});

test("⚠⚠ markup.modify can set a symbol/flag `label`", () => {
  assert.ok(
    "label" in patchSchema(),
    "`label` is drawn and listed in the Flags panel but nothing over MCP could set it",
  );
});

test("⚠⚠ a content patch REACHES THE SCENE — schema presence is not delivery", async () => {
  seed([textMarkup("t1", "teh quick brown fox")]);
  const res = await conductor.dispatch("markup.modify", {
    docId: DOC,
    id: "t1",
    patch: { content: "the quick brown fox" },
  });
  assert.equal(res.ok, true, `dispatch failed: ${JSON.stringify(res)}`);
  assert.equal(
    find("t1")?.content,
    "the quick brown fox",
    "the patch reported success — the scene must actually carry the new text",
  );
});

test("⚠⚠ a label patch REACHES THE SCENE", async () => {
  seed([flagMarkup("f1", "Reveiw")]);
  const res = await conductor.dispatch("markup.modify", {
    docId: DOC,
    id: "f1",
    patch: { label: "Review" },
  });
  assert.equal(res.ok, true, `dispatch failed: ${JSON.stringify(res)}`);
  assert.equal(find("f1")?.label, "Review");
});

test("⚠ the patch is UNDOABLE — a text correction must be reversible like any edit", async () => {
  // ⚠⚠ This test was written first as `dispatch("edit.undo")` guarded by
  // `if (undo.ok)`. There IS no `edit.undo` action — undo is routed by
  // `commands/undoRouting.ts`, not exposed on the conductor — so the dispatch
  // failed, the guard swallowed it, and the test passed while asserting
  // NOTHING. It is driven off the same `history` the handler uses instead.
  seed([textMarkup("t2", "before")]);
  await conductor.dispatch("markup.modify", { docId: DOC, id: "t2", patch: { content: "after" } });
  assert.equal(find("t2")?.content, "after", "the patch must land before undo means anything");
  history.undo();
  assert.equal(find("t2")?.content, "before", "undo must restore the old wording");
});

test("⚠⚠ the ten styling fields REACH THE SCENE — all of them, not just the schema", async () => {
  // M3 (schema keeps the key, handler strips it) leaves every schema test green.
  // Only a dispatch catches that, so every field added here gets one.
  seed([textMarkup("s1", "x")]);
  const patch = {
    labelColor: "#ff0000",
    labelBgOpacity: 0.5,
    labelSize: 14,
    labelPos: "above",
    labelCommentPos: "below",
    leaderColor: "#00ff00",
    arrowHead: "dot",
    tickStyle: "none",
    dimEnd: "tickdash",
  };
  const res = await conductor.dispatch("markup.modify", { docId: DOC, id: "s1", patch });
  assert.equal(res.ok, true, `dispatch failed: ${JSON.stringify(res)}`);
  const after = find("s1") as unknown as Record<string, unknown>;
  for (const [k, v] of Object.entries(patch)) {
    assert.equal(after[k], v, `${k} was accepted and then dropped — the whole defect, one field over`);
  }
});

test("⚠⚠ `labelBg: null` SURVIVES — null is a value here, not an absence", async () => {
  // `null` means "no chip"; absent means "use the stroke colour". A schema
  // written `.optional()` without `.nullable()` refuses the first outright, and
  // a handler that treated null as absent would silently give the chip back.
  seed([textMarkup("s2", "x")]);
  const set = await conductor.dispatch("markup.modify", { docId: DOC, id: "s2", patch: { labelBg: "#123456" } });
  assert.equal(set.ok, true);
  assert.equal((find("s2") as unknown as Record<string, unknown>).labelBg, "#123456");

  const cleared = await conductor.dispatch("markup.modify", { docId: DOC, id: "s2", patch: { labelBg: null } });
  assert.equal(cleared.ok, true, `null must be accepted: ${JSON.stringify(cleared)}`);
  assert.equal(
    (find("s2") as unknown as Record<string, unknown>).labelBg,
    null,
    "null means NO CHIP — it must land as null, not be dropped back to the stroke colour",
  );
});

test("⚠ the guard is not vacuous — an absent key really does read as absent", () => {
  const props = patchSchema();
  // The mirror of the two tests above: if `patchSchema()` degraded to something
  // that answered `true` for everything, they would be meaningless.
  assert.ok(!("coveredText" in props), "coveredText is deliberately out (see actions.ts)");
  assert.ok(!("x" in props), "geometry is outside markup.modify by design");
  assert.ok(Object.keys(props).length > 15, `only ${Object.keys(props).length} patch keys — schema looks empty`);
});

test("⚠⚠ EVERY MarkupStyle / MarkupMeta field is settable, or named here with a reason", () => {
  // The rule the defect broke, generalised: if a markup carries a shared style
  // or meta field, either something can write it over MCP or this file says
  // why not. `markupPatch` exists to mirror exactly these two interfaces.
  //
  // ⚠⚠ **Scoped to `MarkupStyle` + `MarkupMeta` on purpose.** Sweeping every
  // interface in the model instead yields per-type GEOMETRY and the `type`
  // discriminants — the ~291-false-positive sweep the HANDOFF warns about, and
  // geometry is outside `markup.modify` by design ("without redrawing it").
  //
  // ⚠ This began as a `string`-only sweep. It found `labelColor` and
  // `leaderColor` and MISSED eight more that were numbers and unions — so the
  // narrow instrument under-reported by a factor of five. Field type is not a
  // proxy for whether something matters.
  const props = patchSchema();
  const model = readFileSync(fileURLToPath(new URL("../scene/markup.ts", import.meta.url)), "utf8");

  const fieldsOf = (name: string): string[] => {
    const from = model.indexOf(`export interface ${name} {`);
    assert.ok(from > 0, `${name} not found — has the model been restructured?`);
    const to = model.indexOf("\n}", from);
    return [...new Set([...model.slice(from, to).matchAll(/^ {2}(\w+)\??: /gm)].map((m) => m[1]))];
  };

  const declared = [...fieldsOf("MarkupStyle"), ...fieldsOf("MarkupMeta")];
  assert.ok(
    declared.length >= 35,
    `only ${declared.length} MarkupStyle+MarkupMeta fields found — has the regex stopped matching?`,
  );
  for (const added of ["labelColor", "labelBg", "labelSize", "labelPos", "arrowHead", "tickStyle", "dimEnd"]) {
    assert.ok(declared.includes(added), `the sweep must see ${added}`);
  }

  const orphans = declared.filter((f) => !(f in props) && !DELIBERATE.has(f));
  assert.deepEqual(
    orphans,
    [],
    `style/meta fields the properties bar can write and MCP cannot: ${orphans.join(", ")} — ` +
      "add them to markupPatch, or add them here with the reason they stay out",
  );
});

test("⚠ every DELIBERATE exclusion names a field that still EXISTS", () => {
  // An exclusion for a field that is gone is a reason nobody can check, and it
  // silently stops protecting anything. ⚠ This iterates DELIBERATE itself; an
  // earlier version held a hand-copied list and stayed green when a name in the
  // real map was wrong.
  const model = readFileSync(fileURLToPath(new URL("../scene/markup.ts", import.meta.url)), "utf8");
  assert.ok(DELIBERATE.size > 0, "the map must not be empty, or this asserts nothing");
  for (const [f, why] of DELIBERATE) {
    assert.match(model, new RegExp(`^ {2}${f}\\??: `, "m"), `${f} is excluded but no longer on the model`);
    assert.ok(why.length > 20, `${f}'s exclusion needs a real reason, not "${why}"`);
  }
});

test("⚠⚠ §796 — the assistant sets a custom hatch through the SAME validator as a file, and an invalid one is REFUSED", async () => {
  const pattern = { id: "p", name: "Brick", families: [{ angle: 0, origin: [0, 0], delta: [0, 6], dash: [] }] };
  seed([textMarkup("h1", "x")]);
  const ok = await conductor.dispatch("markup.modify", { docId: DOC, id: "h1", patch: { customHatch: pattern } });
  assert.equal(ok.ok, true, `dispatch failed: ${JSON.stringify(ok)}`);
  assert.deepEqual((find("h1") as unknown as Record<string, unknown>).customHatch, pattern);
  // ⚠ A pattern the renderers would IGNORE must not report success: spacing 0 is refused here.
  const bad = await conductor.dispatch("markup.modify", {
    docId: DOC, id: "h1", patch: { customHatch: { ...pattern, families: [{ angle: 0, origin: [0, 0], delta: [0, 0], dash: [] }] } },
  });
  assert.equal(bad.ok, false, "a spacing of 0 is refused, not stored and silently not drawn");
  assert.deepEqual((find("h1") as unknown as Record<string, unknown>).customHatch, pattern, "…and the markup keeps what it had");
});

test("⚠⚠ §725 — the assistant sets a custom line style through the SAME validator, and an invalid one is REFUSED", async () => {
  const style = { id: "s", name: "Rail", elements: [{ kind: "line", id: "a", dash: [], width: 1, offset: 3 }] };
  seed([textMarkup("ls1", "x")]);
  const ok = await conductor.dispatch("markup.modify", { docId: DOC, id: "ls1", patch: { customLine: style } });
  assert.equal(ok.ok, true, `dispatch failed: ${JSON.stringify(ok)}`);
  assert.deepEqual((find("ls1") as unknown as Record<string, unknown>).customLine, style);
  const bad = await conductor.dispatch("markup.modify", { docId: DOC, id: "ls1", patch: { customLine: { ...style, elements: [] } } });
  assert.equal(bad.ok, false, "a style with no elements is refused");
});
