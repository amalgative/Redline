/**
 * `carryBackRun.ts` — the base record moves WITH the carry-back's History row. Real scene
 * store, real `History` (a fresh one per test), a recording `write`.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { bringInAndRecord } from "./carryBackRun.ts";
import { planCarryBack } from "../../engine/huddle/carryBack.ts";
import { History } from "../../engine/commands/history.ts";
import { sceneOf, useSceneStore } from "../../state/sceneStore.ts";
import type { HuddleLink } from "../../engine/huddle/huddleLinks.ts";
import type { Markup } from "../../engine/scene/markup.ts";

const DOC = "doc-carryrun";
const m = (id: string, over: Partial<Markup> = {}): Markup =>
  ({ id, page: 0, layerId: "L1", type: "rectangle", x: 1, y: 2, width: 3, height: 4, strokeColor: "#f00", strokeWidth: 1, strokeOpacity: 1, fillColor: null, fillOpacity: 0, lineStyle: "solid", author: "a", createdAt: 1, subject: "Rectangle", ...over }) as Markup;
const L1 = { id: "L1", name: "L1", visible: true, locked: false, printable: true };
const link = (round: number, ids: string[]): HuddleLink => ({ server: "http://s", huddleId: "h-x", docId: "A-101", title: "L3", round, recordedAt: 1, base: { markups: ids.map((id) => m(id)), layers: [L1] } });

function setup(markups: Markup[]) {
  const s = useSceneStore.getState();
  s.destroyScene(DOC);
  s.createScene(DOC);
  s.setMarkups(DOC, markups);
  s.setLayers(DOC, [L1]);
}
const local = () => { const sc = sceneOf(useSceneStore.getState(), DOC); return { markups: sc.markups, layers: sc.layers }; };

test("⚠⚠⚠ applied: the new base on do, the PREVIOUS on undo, the new again on redo", () => {
  setup([m("mine")]);
  const huddle = { markups: [m("mine"), m("fresh")], layers: [L1] };
  const previous = link(0, ["mine"]);
  const next = link(1, ["mine", "fresh"]);
  const writes: string[] = [];
  const h = new History();
  const out = bringInAndRecord({
    docId: DOC, plan: planCarryBack({ huddle, local: local(), base: previous.base }), huddleTitle: "L3",
    where: "/x.amed", next, previous, history: h, write: (_w, l) => writes.push(l ? `round ${l.round}` : "none"),
  });
  assert.equal(out.kind, "applied");
  assert.deepEqual(writes, ["round 1"]);
  h.undo();
  assert.deepEqual(writes, ["round 1", "round 0"], "⚠⚠ a ⌘Z left the new base behind — the next carry-back would read the undone markups as deleted here");
  h.redo();
  assert.deepEqual(writes, ["round 1", "round 0", "round 1"]);
});

test("⚠ the FIRST carry-back's undo removes the record (previous = none)", () => {
  setup([]);
  const writes: (HuddleLink | null)[] = [];
  const h = new History();
  bringInAndRecord({ docId: DOC, plan: planCarryBack({ huddle: { markups: [m("f")], layers: [L1] }, local: local(), base: null }), huddleTitle: "L3", where: "/x.amed", next: link(1, ["f"]), previous: null, history: h, write: (_w, l) => writes.push(l) });
  h.undo();
  assert.equal(writes.length, 2);
  assert.equal(writes[1], null);
});

test("nothing to bring in: the base is still recorded, once — and no History row", () => {
  setup([m("same")]);
  const writes: string[] = [];
  const h = new History();
  const out = bringInAndRecord({ docId: DOC, plan: planCarryBack({ huddle: { markups: [m("same")], layers: [L1] }, local: local(), base: null }), huddleTitle: "L3", where: "/x.amed", next: link(1, ["same"]), previous: null, history: h, write: (_w, l) => writes.push(`round ${l?.round}`) });
  assert.equal(out.kind, "nothing");
  assert.deepEqual(writes, ["round 1"]);
  assert.equal(h.entries().length, 0);
});

test("⚠ stale: NOTHING is recorded — nothing was agreed", () => {
  setup([]);
  const plan = planCarryBack({ huddle: { markups: [m("f")], layers: [L1] }, local: local(), base: null });
  useSceneStore.getState().setMarkups(DOC, [m("f", { x: 50 })]);
  const writes: unknown[] = [];
  const out = bringInAndRecord({ docId: DOC, plan, huddleTitle: "L3", where: "/x.amed", next: link(1, ["f"]), previous: null, history: new History(), write: (_w, l) => writes.push(l) });
  assert.equal(out.kind, "stale");
  assert.deepEqual(writes, []);
});

test("no sidecar: the carry-back still applies, and nothing is written", () => {
  setup([]);
  const writes: unknown[] = [];
  const out = bringInAndRecord({ docId: DOC, plan: planCarryBack({ huddle: { markups: [m("f")], layers: [L1] }, local: local(), base: null }), huddleTitle: "L3", where: null, next: link(1, ["f"]), previous: null, history: new History(), write: (_w, l) => writes.push(l) });
  assert.equal(out.kind, "applied");
  assert.deepEqual(writes, []);
});
