import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { copySelection, cutSelection, hasClipboard, paste, pasteAt, pasteInPlace } from "./clipboard.ts";
import { useSceneStore } from "../state/sceneStore.ts";
import { useDocumentsStore } from "../state/documentsStore.ts";
import { markupBounds, type Markup, type Point } from "./scene/markup.ts";

/**
 * The markup clipboard.
 *
 * ## What actually goes wrong here
 *
 * Every paste path ends in `id: newId()` and `layerId: activeLayerId`. Get
 * either wrong and nothing throws: a **duplicated id** leaves two markups the
 * scene cannot tell apart — selection, delete, z-order and the Markups list all
 * key on id, so deleting one deletes both and the user sees a markup "come
 * back". A wrong layer puts the paste on a layer that may be hidden, so it
 * lands invisibly. Neither is a crash; both are a corrupt document.
 *
 * ⚠ The three paste variants differ ONLY in their offset — cascade, none, and
 * land-at-a-point — so that offset is the whole behaviour and is swept rather
 * than sampled. `pasteAt` in particular has a real geometric oracle: the pasted
 * content's lower-left corner must land exactly on the point given, for any
 * clipboard and any target.
 *
 * ⚠ Canonical space is **Y-up**, which is why the cascade is `+dx, -dy` — down
 * and to the right ON SCREEN. Asserting the sign is the point; a `+dy` would
 * cascade upward and look wrong only to someone watching.
 */

const DOC = "doc-clipboard-test";
const OTHER = "doc-clipboard-other";
const PASTE_OFFSET = 14; // must match clipboard.ts

function mk(id: string, x = 100, y = 200, page = 0): Markup {
  return {
    id, page, layerId: null, type: "rectangle",
    x, y, width: 30, height: 40,
    strokeColor: "#ff3b30", strokeWidth: 2, strokeOpacity: 1,
    fillColor: null, fillOpacity: 0.2, lineStyle: "solid",
    author: "dev", createdAt: 0, subject: "Review note",
  } as Markup;
}

function setup(markups: Markup[], selection: string[] = []): void {
  useDocumentsStore.setState({
    documents: [
      { id: DOC, path: null, amedPath: null, name: "a.pdf", pageCount: 3, currentPage: 0, schemaVersion: null },
      { id: OTHER, path: null, amedPath: null, name: "b.pdf", pageCount: 3, currentPage: 0, schemaVersion: null },
    ],
    activeDocId: DOC,
  });
  for (const d of [DOC, OTHER]) {
    useSceneStore.getState().createScene(d);
    useSceneStore.getState().setMarkups(d, []);
    useSceneStore.getState().setSelection(d, []);
  }
  useSceneStore.getState().setMarkups(DOC, markups);
  useSceneStore.getState().setSelection(DOC, selection);
}

const scene = (d = DOC) => useSceneStore.getState().scenes[d];
const marks = (d = DOC) => scene(d).markups;
/** Markups added since the originals — i.e. what a paste produced. */
const pastedSince = (originals: string[]) => marks().filter((m) => !originals.includes(m.id));

beforeEach(() => {
  // ⚠ `clipboard` and `pasteSeq` are module-level and outlive a test. Every
  // test below therefore STARTS with a copy, which replaces the buffer and
  // resets the cascade — the module has no reset to call.
  setup([mk("a")], ["a"]);
});

test("⚠⚠ every paste mints NEW ids — a duplicate makes two markups the scene cannot tell apart", () => {
  setup([mk("a", 10, 20), mk("b", 50, 60)], ["a", "b"]);
  copySelection();
  for (let i = 0; i < 5; i++) paste();
  const ids = marks().map((m) => m.id);
  assert.equal(ids.length, 2 + 10, "five pastes of two markups should add ten");
  assert.equal(new Set(ids).size, ids.length, "a pasted markup reused an id");
  assert.ok(ids.includes("a") && ids.includes("b"), "the originals must survive a paste");
});

test("⚠⚠ the cascade steps by exactly one offset per paste, down-and-right in Y-UP space", () => {
  setup([mk("a", 100, 200)], ["a"]);
  copySelection();
  for (let n = 1; n <= 5; n++) {
    paste();
    const last = marks()[marks().length - 1] as Markup & { x: number; y: number };
    assert.equal(last.x, 100 + PASTE_OFFSET * n, `paste ${n} x`);
    // ⚠ MINUS on y: canonical space is Y-up, so "down on screen" is -y. A +y
    // here cascades the wrong way and only a human looking would notice.
    assert.equal(last.y, 200 - PASTE_OFFSET * n, `paste ${n} y`);
  }
});

test("⚠ a fresh copy RESETS the cascade — otherwise it drifts away for the session", () => {
  setup([mk("a", 100, 200)], ["a"]);
  copySelection();
  paste();
  paste();
  paste();
  // Re-copy the original and paste again: it must land one step out, not four.
  useSceneStore.getState().setSelection(DOC, ["a"]);
  copySelection();
  const before = marks().map((m) => m.id);
  paste();
  const [fresh] = pastedSince(before) as (Markup & { x: number; y: number })[];
  assert.equal(fresh.x, 100 + PASTE_OFFSET, "the cascade did not reset on copy");
  assert.equal(fresh.y, 200 - PASTE_OFFSET);
});

test("⚠⚠ pasteInPlace does NOT offset — same coordinates, new identity", () => {
  setup([mk("a", 100, 200)], ["a"]);
  copySelection();
  const before = marks().map((m) => m.id);
  pasteInPlace();
  const [p] = pastedSince(before) as (Markup & { x: number; y: number })[];
  assert.equal(p.x, 100, "Paste in Place moved the markup");
  assert.equal(p.y, 200);
  assert.notEqual(p.id, "a", "it still needs a new id");
  // Repeating it must not start cascading either.
  const before2 = marks().map((m) => m.id);
  pasteInPlace();
  const [q] = pastedSince(before2) as (Markup & { x: number; y: number })[];
  assert.equal(q.x, 100, "a second Paste in Place drifted");
  assert.equal(q.y, 200);
});

test("⚠⚠ pasteAt SWEEP: the content's lower-left lands exactly on the point, for any clipboard", () => {
  // The geometric oracle. Multi-markup clipboards are the case that breaks a
  // naive implementation — the offset must come from the COLLECTIVE min corner,
  // not from the first markup.
  for (const markups of [
    [mk("a", 100, 200)],
    [mk("a", 100, 200), mk("b", 300, 50)],
    [mk("a", -40, -90), mk("b", 5, 5), mk("c", 260, 410)],
  ]) {
    for (const target of [{ x: 0, y: 0 }, { x: 17.5, y: -3.25 }, { x: 500, y: 800 }] as Point[]) {
      setup(markups.map((m) => ({ ...m })), markups.map((m) => m.id));
      copySelection();
      const before = marks().map((m) => m.id);
      pasteAt(target);
      const got = pastedSince(before);
      assert.equal(got.length, markups.length, "wrong number of markups pasted");
      let minX = Infinity;
      let minY = Infinity;
      for (const m of got) {
        const b = markupBounds(m);
        minX = Math.min(minX, b.minX);
        minY = Math.min(minY, b.minY);
      }
      assert.ok(Math.abs(minX - target.x) < 1e-9, `min x landed at ${minX}, wanted ${target.x}`);
      assert.ok(Math.abs(minY - target.y) < 1e-9, `min y landed at ${minY}, wanted ${target.y}`);
    }
  }
});

test("⚠ pasteAt preserves the SHAPE of a multi-markup clipboard — it translates, never rescales", () => {
  const markups = [mk("a", 100, 200), mk("b", 340, 95)];
  setup(markups, ["a", "b"]);
  copySelection();
  const before = marks().map((m) => m.id);
  pasteAt({ x: 0, y: 0 });
  const got = (pastedSince(before) as (Markup & { x: number; y: number })[]).sort((p, q) => p.x - q.x);
  // The relative offset between the two must survive exactly.
  assert.equal(got[1].x - got[0].x, 340 - 100, "horizontal spacing changed");
  assert.equal(got[1].y - got[0].y, 95 - 200, "vertical spacing changed");
});

test("⚠⚠ every paste routes to the ACTIVE LAYER — otherwise it can land on a hidden one", () => {
  setup([mk("a", 10, 10)], ["a"]);
  const layerId = scene().layers[0].id;
  useSceneStore.getState().setActiveLayer(DOC, layerId);
  copySelection();
  const before = marks().map((m) => m.id);
  paste();
  pasteInPlace();
  pasteAt({ x: 1, y: 1 });
  const got = pastedSince(before);
  assert.equal(got.length, 3, "all three paste variants should have fired");
  for (const m of got) assert.equal(m.layerId, layerId, "a paste ignored the active layer");
});

test("⚠⚠ the clipboard is a DEEP COPY — mutating the source IN PLACE must not change the paste", () => {
  const src = mk("a", 100, 200) as Markup & { x: number; y: number };
  setup([src], ["a"]);
  copySelection();

  // ⚠⚠ MUTATE IN PLACE. The first version of this test replaced the store's
  // array with a fresh `{...src, x: 9999}` object — and it PASSED with `clone`
  // reduced to the identity function, because a shallow clone still held a
  // reference to the untouched original. It was asserting nothing.
  //
  // Only an in-place write reaches the object the buffer may be sharing, which
  // is precisely the aliasing `structuredClone` exists to prevent. Found by
  // mutation-testing this file, not by reading it.
  src.x = 9999;
  src.y = -9999;
  const nested = src as unknown as { subject: string };
  nested.subject = "MUTATED";

  const before = marks().map((m) => m.id);
  pasteInPlace();
  const [p] = pastedSince(before) as (Markup & { x: number; y: number; subject: string })[];
  assert.equal(p.x, 100, "the clipboard aliased the source — a later edit reached the buffer");
  assert.equal(p.y, 200);
  assert.equal(p.subject, "Review note", "a non-geometric field aliased too");
});

test("⚠⚠ cut copies BEFORE deleting — otherwise the clipboard is empty and the markup is gone", () => {
  setup([mk("a", 10, 20), mk("b", 30, 40)], ["a"]);
  cutSelection();
  assert.equal(hasClipboard(), true, "cut left nothing on the clipboard");
  assert.deepEqual(marks().map((m) => m.id), ["b"], "cut did not remove the selection");
  const before = marks().map((m) => m.id);
  pasteInPlace();
  const [p] = pastedSince(before) as (Markup & { x: number; y: number })[];
  assert.equal(p.x, 10, "what came back is not what was cut");
});

test("⚠ paste targets the ACTIVE document — a copy in one file pastes into the other", () => {
  setup([mk("a", 100, 200)], ["a"]);
  copySelection();
  useDocumentsStore.setState({ ...useDocumentsStore.getState(), activeDocId: OTHER });
  pasteInPlace();
  assert.equal(marks(OTHER).length, 1, "the paste did not reach the newly active document");
  assert.equal(marks(DOC).length, 1, "the paste also touched the source document");
});

test("⚠⚠ every entry point is a silent NO-OP when it cannot act — none may throw", () => {
  // These run on menu items and keyboard shortcuts that are always live, so a
  // throw here is an uncaught error on an ordinary keypress.
  setup([mk("a")], []); // nothing selected
  assert.doesNotThrow(() => copySelection(), "copy with an empty selection");
  assert.doesNotThrow(() => cutSelection(), "cut with an empty selection");
  assert.deepEqual(marks().map((m) => m.id), ["a"], "cut with no selection deleted something");

  useDocumentsStore.setState({ ...useDocumentsStore.getState(), activeDocId: null });
  assert.doesNotThrow(() => copySelection(), "copy with no active document");
  assert.doesNotThrow(() => paste(), "paste with no active document");
  assert.doesNotThrow(() => pasteInPlace(), "pasteInPlace with no active document");
  assert.doesNotThrow(() => pasteAt({ x: 0, y: 0 }), "pasteAt with no active document");
});

test("⚠ hasClipboard reports the BUFFER, not the selection", () => {
  setup([mk("a")], ["a"]);
  copySelection();
  assert.equal(hasClipboard(), true);
  // Clearing the selection must not empty the clipboard — Paste stays available
  // after the user clicks away, which is the whole point of a clipboard.
  useSceneStore.getState().setSelection(DOC, []);
  assert.equal(hasClipboard(), true, "clearing the selection emptied the clipboard");
});
