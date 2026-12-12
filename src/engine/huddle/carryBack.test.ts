import { test } from "node:test";
import assert from "node:assert/strict";
import { applyCarryBack, planCarryBack, takeFromHuddle, type CarryBackSide } from "./carryBack.ts";
import { History } from "../commands/history.ts";
import { useSceneStore, sceneOf } from "../../state/sceneStore.ts";
import type { Markup } from "../scene/markup.ts";
import type { Layer } from "../scene/layer.ts";

/**
 * §63.10 carry-back — the engine half of `docs/COLLAB_PLAN.md` H1.8.
 *
 * ⚠ Every test drives the REAL scene store and a real `History`, because the
 * claims are about what the document looks like after a ⌘Z — a plan that is
 * right and an apply that writes it wrongly would pass a plan-only test.
 * ⚠ A fresh `History` per test, never the app singleton: an entry left on the
 * shared stack by one test would be undone by the next test's ⌘Z.
 */

const DOC = "doc-carryback";
const OTHER = "doc-carryback-other";
const TITLE = "Level 2 coordination";

const m = (id: string, over: Partial<Markup> = {}): Markup =>
  ({
    id, page: 0, layerId: "L1", type: "rectangle",
    x: 10, y: 20, width: 30, height: 40,
    strokeColor: "#ff3b30", strokeWidth: 2, strokeOpacity: 1,
    fillColor: null, fillOpacity: 0.2, lineStyle: "solid",
    author: "dev", createdAt: 1, subject: "Rectangle",
    ...over,
  }) as Markup;

const layer = (id: string, name = id): Layer => ({ id, name, visible: true, locked: false, printable: true });

/** A value that has crossed the wire: new objects, same content. */
const wire = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

function setup(markups: Markup[], layers: Layer[] = [layer("L1")]) {
  const s = useSceneStore.getState();
  s.destroyScene(DOC);
  s.destroyScene(OTHER);
  s.createScene(DOC);
  s.setMarkups(DOC, markups);
  s.setLayers(DOC, layers);
  s.setSelection(DOC, []);
  s.createScene(OTHER);
  s.setMarkups(OTHER, [m("a", { subject: "other doc's a" }), m("zz")]);
}

const scene = () => sceneOf(useSceneStore.getState(), DOC);
const localSide = (): CarryBackSide => ({ markups: scene().markups, layers: scene().layers });

/**
 * The fixture every "full" test starts from — arranged so NO rule's operands
 * can be empty (CLAUDE.md, "assert on the SIZE first"):
 *
 *   keep     same everywhere                       → unchanged
 *   upd      Huddle moved it, copy did not         → update
 *   mine     copy moved it, Huddle did not         → nothing, not listed
 *   clash    both moved it                         → conflict, local stays
 *   gone     Huddle deleted it, copy did not       → listed, NOT removed
 *   fresh1/2 only in the Huddle                    → added, in Huddle order
 *   own      only in the copy, after the base      → untouched, unlisted
 */
function fixture() {
  const base: CarryBackSide = {
    markups: [m("keep"), m("upd"), m("mine"), m("clash"), m("gone")],
    layers: [layer("L1")],
  };
  const local = [
    m("keep"),
    m("upd"),
    m("mine", { x: 99 }),
    m("clash", { strokeColor: "#0000ff", comments: "mine" }),
    m("gone"),
    m("own"),
  ];
  const huddle: CarryBackSide = wire({
    markups: [
      m("fresh1", { layerId: "L2", author: "sam" }),
      m("keep"),
      m("upd", { width: 300 }),
      m("mine"),
      m("clash", { strokeColor: "#00ff00", comments: "theirs" }),
      m("fresh2", { author: "sam" }),
    ],
    layers: [layer("L1", "Renamed in the Huddle"), layer("L2", "Sam's layer")],
  });
  return { base, local, huddle };
}

/* ── the plan ────────────────────────────────────────────────────────────── */

test("the plan sorts every id into the rule that owns it", () => {
  const { base, local, huddle } = fixture();
  setup(local);
  const plan = planCarryBack({ huddle, local: localSide(), base });

  assert.equal(plan.baseline, "recorded");
  assert.deepEqual(plan.add.map((x) => x.id), ["fresh1", "fresh2"], "added, in the Huddle's order");
  assert.deepEqual(plan.update.map((u) => u.after.id), ["upd"]);
  assert.deepEqual(plan.conflicts.map((c) => [c.id, c.kind]), [["clash", "both-changed"]]);
  assert.deepEqual(plan.deletedInHuddle.map((d) => [d.local.id, d.changedLocally]), [["gone", false]]);
  assert.deepEqual(plan.notInHuddle, [], "with a base, a copy-only markup is the copy's own");
  assert.equal(plan.unchanged, 1, "only `keep` agrees on both sides");
  assert.deepEqual(plan.addLayers.map((l) => l.id), ["L2"], "the layer fresh1 lands on");
});

test("⚠ a markup only the COPY changed is neither updated nor listed", () => {
  const { base, local, huddle } = fixture();
  setup(local);
  const plan = planCarryBack({ huddle, local: localSide(), base });
  const touched = [
    ...plan.add.map((x) => x.id),
    ...plan.update.map((u) => u.after.id),
    ...plan.conflicts.map((c) => c.id),
  ];
  assert.ok(touched.length > 0, "the plan is not empty — else the next line is vacuous");
  assert.ok(!touched.includes("mine"), `\`mine\` must be left alone: ${touched.join(",")}`);
});

test("⚠⚠ structural equality: key order and undefined-valued keys do not make a conflict", () => {
  const a = m("k", { rotation: undefined } as Partial<Markup>);
  /* The same markup with its keys reversed — what a server re-serialising may hand back. */
  const reversed = Object.fromEntries(Object.entries(wire(a)).reverse()) as unknown as Markup;
  setup([a]);
  const plan = planCarryBack({ huddle: { markups: [reversed], layers: [] }, local: localSide(), base: null });
  assert.equal(plan.unchanged, 1);
  assert.deepEqual(plan.conflicts, []);
});

/* ── applying: conflict, update, add ─────────────────────────────────────── */

test("⚠⚠⚠ a conflict keeps the local edit AND lists the Huddle's version", () => {
  const { base, local, huddle } = fixture();
  setup(local);
  const h = new History();
  const out = applyCarryBack(DOC, planCarryBack({ huddle, local: localSide(), base }), { huddleTitle: TITLE, history: h });
  assert.equal(out.kind, "applied");
  if (out.kind !== "applied") return;

  const clash = scene().markups.find((x) => x.id === "clash");
  assert.equal(clash?.comments, "mine", "the copy's edit survives");
  assert.equal(clash?.strokeColor, "#0000ff");
  assert.equal(out.summary.conflicts.length, 1);
  const c = out.summary.conflicts[0];
  assert.equal(c.local?.comments, "mine", "the listing carries the local version…");
  assert.equal(c.huddle.comments, "theirs", "…and the Huddle's, for the UI to offer");
});

test("an untouched markup is UPDATED in place, and a new one is ADDED at the end", () => {
  const { base, local, huddle } = fixture();
  setup(local);
  const ids = scene().markups.map((x) => x.id);
  applyCarryBack(DOC, planCarryBack({ huddle, local: localSide(), base }), { huddleTitle: TITLE, history: new History() });

  const after = scene().markups;
  const upd = after.find((x) => x.id === "upd");
  assert.equal(upd?.type === "rectangle" && upd.width, 300, "the Huddle's change arrived");
  assert.equal(after.findIndex((x) => x.id === "upd"), ids.indexOf("upd"), "in the slot it held");
  assert.deepEqual(after.slice(-2).map((x) => x.id), ["fresh1", "fresh2"]);
  assert.ok(sceneOf(useSceneStore.getState(), DOC).layers.some((l) => l.id === "L2"), "with the layer it needs");
});

test("⚠⚠ a markup deleted in the Huddle is LISTED, not deleted (§63.10)", () => {
  const { base, local, huddle } = fixture();
  setup(local);
  const out = applyCarryBack(DOC, planCarryBack({ huddle, local: localSide(), base }), { huddleTitle: TITLE, history: new History() });
  assert.ok(scene().markups.some((x) => x.id === "gone"), "still in the copy");
  assert.equal(out.kind === "applied" && out.summary.deletedInHuddle[0]?.local.id, "gone");
});

test("the copy's own layers are never renamed; a Huddle-only layer is appended", () => {
  const { base, local, huddle } = fixture();
  setup(local, [layer("L1", "Mine"), layer("L0", "Also mine")]);
  applyCarryBack(DOC, planCarryBack({ huddle, local: localSide(), base }), { huddleTitle: TITLE, history: new History() });
  assert.deepEqual(scene().layers.map((l) => [l.id, l.name]), [["L1", "Mine"], ["L0", "Also mine"], ["L2", "Sam's layer"]]);
});

test("the selection is left alone", () => {
  const { base, local, huddle } = fixture();
  setup(local);
  useSceneStore.getState().setSelection(DOC, ["keep"]);
  applyCarryBack(DOC, planCarryBack({ huddle, local: localSide(), base }), { huddleTitle: TITLE, history: new History() });
  assert.deepEqual(scene().selection, ["keep"]);
});

/* ── ONE undoable step ───────────────────────────────────────────────────── */

test("⚠⚠⚠ ONE ⌘Z reverses the whole import, exactly — and redo puts it back", () => {
  const { base, local, huddle } = fixture();
  setup(local);
  const before = scene();
  const h = new History();
  const out = applyCarryBack(DOC, planCarryBack({ huddle, local: localSide(), base }), { huddleTitle: TITLE, history: h });
  assert.equal(out.kind, "applied");

  const entries = h.entries();
  assert.equal(entries.length, 1, "one History row, not one per markup");
  assert.equal(entries[0].label, "Brought in 3 markups from Huddle 'Level 2 coordination'");
  const applied = scene();
  assert.notDeepEqual(applied.markups, before.markups, "the apply changed something — else the undo check is vacuous");

  h.undo();
  const undone = scene();
  assert.deepEqual(undone.markups, before.markups);
  assert.deepEqual(undone.layers, before.layers);
  undone.markups.forEach((x, i) => assert.equal(x, before.markups[i], `slot ${i} is the ORIGINAL object`));
  assert.equal(h.canUndo(), false, "and nothing is left on the stack");

  h.redo();
  assert.deepEqual(scene().markups, applied.markups);
  assert.deepEqual(scene().layers, applied.layers);
});

test("⚠⚠ the base hooks ride the SAME History row — do, undo, redo — so a ⌘Z un-records the base", () => {
  const { base, local, huddle } = fixture();
  setup(local);
  const h = new History();
  const calls: string[] = [];
  applyCarryBack(DOC, planCarryBack({ huddle, local: localSide(), base }), {
    huddleTitle: TITLE, history: h, onDo: () => calls.push("do"), onUndo: () => calls.push("undo"),
  });
  h.undo();
  h.redo();
  assert.deepEqual(calls, ["do", "undo", "do"]);
  assert.equal(h.entries().length, 1, "the hooks must not add a History row of their own");
});

test("⚠⚠ a History that REFUSES reports refused — never \"applied\" over an unchanged copy", () => {
  const { base, local, huddle } = fixture();
  setup(local);
  const before = scene().markups;
  const h = new History();
  h.guard = () => "read-only";
  let did = 0;
  const out = applyCarryBack(DOC, planCarryBack({ huddle, local: localSide(), base }), { huddleTitle: TITLE, history: h, onDo: () => { did++; } });
  assert.equal(out.kind, "refused", "⚠⚠ a refused apply was reported as applied — the dialog said \"Brought in 2 markups\" and nothing was");
  assert.equal(scene().markups, before);
  assert.equal(did, 0, "the base was recorded for an apply that never ran");
});

test("⚠⚠ undo is ID-SCOPED: a markup drawn after the import survives the ⌘Z", () => {
  const { base, local, huddle } = fixture();
  setup(local);
  const h = new History();
  applyCarryBack(DOC, planCarryBack({ huddle, local: localSide(), base }), { huddleTitle: TITLE, history: h });
  /* A remote op or a second writer, between the do and the undo — the only window
     in which a whole-array restore is wrong (markupCommands.collab.test.ts). */
  useSceneStore.getState().addMarkup(DOC, m("later", { author: "sam" }));
  h.undo();
  const ids = scene().markups.map((x) => x.id);
  assert.ok(ids.includes("later"), `\`later\` must survive: ${ids.join(",")}`);
  assert.ok(!ids.includes("fresh1") && !ids.includes("fresh2"), "and the import is gone");
});

/* ── idempotence and scope ───────────────────────────────────────────────── */

test("⚠⚠ a second carry-back of the same snapshot is a no-op — and still lists the conflict", () => {
  const { base, local, huddle } = fixture();
  setup(local);
  const h = new History();
  applyCarryBack(DOC, planCarryBack({ huddle, local: localSide(), base }), { huddleTitle: TITLE, history: h });
  const after = scene();

  const again = planCarryBack({ huddle, local: localSide(), base });
  assert.deepEqual([again.add.length, again.update.length, again.addLayers.length], [0, 0, 0]);
  const out = applyCarryBack(DOC, again, { huddleTitle: TITLE, history: h });
  assert.equal(out.kind, "nothing");
  assert.equal(h.entries().length, 1, "no second History row");
  assert.equal(scene(), after, "the scene object was not even rewritten");
  /* §63.10: "not a one-shot prompt that can be missed" — the offer stands. */
  assert.deepEqual(out.kind === "nothing" && out.summary.conflicts.map((c) => c.id), ["clash"]);
});

test("markups on other documents are untouched — including one with a colliding id", () => {
  const { base, local, huddle } = fixture();
  setup(local);
  const other = sceneOf(useSceneStore.getState(), OTHER);
  const h = new History();
  applyCarryBack(DOC, planCarryBack({ huddle, local: localSide(), base }), { huddleTitle: TITLE, history: h });
  assert.equal(sceneOf(useSceneStore.getState(), OTHER), other, "after the apply");
  h.undo();
  assert.equal(sceneOf(useSceneStore.getState(), OTHER), other, "and after the undo");
});

/* ── staleness ───────────────────────────────────────────────────────────── */

test("⚠⚠ a plan made before a local edit is REFUSED, not applied over it", () => {
  const { base, local, huddle } = fixture();
  setup(local);
  const plan = planCarryBack({ huddle, local: localSide(), base });
  assert.ok(plan.update.some((u) => u.after.id === "upd"));
  /* The user edits `upd` while the offer is on screen. */
  useSceneStore.getState().replaceMarkup(DOC, m("upd", { comments: "edited after the plan" }));
  const snapshot = scene();
  const h = new History();
  const out = applyCarryBack(DOC, plan, { huddleTitle: TITLE, history: h });
  assert.deepEqual(out, { kind: "stale", ids: ["upd"] });
  assert.equal(scene(), snapshot, "nothing was written");
  assert.equal(h.entries().length, 0);
});

/* ── no baseline: fail SAFE ──────────────────────────────────────────────── */

test("⚠⚠ with NO base, every disagreement is a conflict — nothing local is overwritten", () => {
  const { local, huddle } = fixture();
  setup(local);
  const plan = planCarryBack({ huddle, local: localSide() });
  assert.equal(plan.baseline, "none");
  assert.deepEqual(plan.update, [], "an update needs to know the copy did not move");
  assert.deepEqual(plan.conflicts.map((c) => [c.id, c.kind]).sort(), [
    ["clash", "no-baseline"], ["mine", "no-baseline"], ["upd", "no-baseline"],
  ]);
  assert.deepEqual(plan.notInHuddle.map((x) => x.id).sort(), ["gone", "own"], "deleted there or never there — unknowable, kept");
  assert.deepEqual(plan.add.map((x) => x.id), ["fresh1", "fresh2"]);
});

test("⛔ the stated limit: with no base, a markup deleted LOCALLY comes back as an add", () => {
  setup([]);
  const plan = planCarryBack({ huddle: { markups: [m("x")], layers: [] }, local: localSide() });
  assert.deepEqual(plan.add.map((x) => x.id), ["x"]);
  /* …and with a base that holds it unchanged, the local deletion stands. */
  const withBase = planCarryBack({ huddle: { markups: [m("x")], layers: [] }, local: localSide(), base: { markups: [m("x")], layers: [] } });
  assert.deepEqual([withBase.add.length, withBase.conflicts.length], [0, 0]);
});

test("deleted here, changed there: the deletion stands and the Huddle's version is listed", () => {
  setup([]);
  const plan = planCarryBack({
    huddle: { markups: [m("x", { width: 5 })], layers: [] },
    local: localSide(),
    base: { markups: [m("x")], layers: [] },
  });
  assert.deepEqual(plan.add, []);
  assert.deepEqual(plan.conflicts.map((c) => [c.id, c.kind, c.local]), [["x", "deleted-here-changed-there", null]]);
});

/* ── taking the Huddle's version ─────────────────────────────────────────── */

test("taking listed versions is ONE step, and its ⌘Z restores the copy exactly — z-order included", () => {
  const { base, local, huddle } = fixture();
  setup(local);
  const h = new History();
  applyCarryBack(DOC, planCarryBack({ huddle, local: localSide(), base }), { huddleTitle: TITLE, history: h });
  const beforeTake = scene();

  const plan = planCarryBack({ huddle, local: localSide(), base });
  const out = takeFromHuddle(DOC, plan, ["clash", "gone"], { huddleTitle: TITLE, history: h });
  assert.equal(out.kind, "applied");
  assert.equal(h.entries().length, 2);
  assert.equal(h.entries()[1].label, "Took 2 markups from Huddle 'Level 2 coordination'");
  const ids = scene().markups.map((x) => x.id);
  assert.ok(!ids.includes("gone"), "the Huddle's deletion, taken");
  assert.equal(scene().markups.find((x) => x.id === "clash")?.comments, "theirs", "the Huddle's version, taken");
  assert.deepEqual(out.kind === "applied" && [out.summary.conflicts, out.summary.deletedInHuddle], [[], []]);

  h.undo();
  assert.deepEqual(scene().markups, beforeTake.markups);
  scene().markups.forEach((x, i) => assert.equal(x, beforeTake.markups[i], `slot ${i}`));
});
