import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { PDFDocument, PDFName, PDFDict, PDFArray, PDFString } from "pdf-lib";
import { markupsFromAnnots } from "./pdfAnnotImport.ts";
import { enrichAnnot, readAnnotDicts } from "./annotDicts.ts";
import { isCompositeGroup, markupBounds, resolveConnectors, type Markup } from "../scene/markup.ts";
import { translateMarkup } from "../scene/transform.ts";
import { fixtureAbsent, BB_TEST } from "../testing/fixtures.ts";

/** ⚠ SKIPPED, never passed, when the gitignored fixture is absent — `engine/testing/fixtures.ts`. */
const NO_BB = fixtureAbsent(BB_TEST);

/**
 * The "detail callout": a composite whose connector is a plain LINE.
 *
 * Revu's Section Detail is a bubble, two captions and a `line` — and, unlike a
 * Cloud+, it contains **no callout markup at all**. So `isCompositeGroup` (which
 * looked for a `callout`) called it a rigid drawing, and dragging it deformed
 * the bubble instead of stretching the leader. The owner reported exactly that.
 *
 * ⚠ These tests are keyed to the group's `/GroupNesting` NAME rather than to an
 * opaque `/NM`, because the name is the file's own statement of what each group
 * IS — the fixture adjudicates the rule instead of the rule asserting itself.
 * Revu writes that name from the tool-chest tool the group came from, so it is
 * ground truth for a test but NOT an enum the importer could switch on: one of
 * this file's own Cloud+ groups is named `(Architect)`.
 */

const FILE = BB_TEST;

/** groupId (the leader's `/NM`) → the `/GroupNesting` name Revu wrote for it. */
async function groupNames(bytes: Uint8Array): Promise<Map<string, string>> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const out = new Map<string, string>();
  for (const page of doc.getPages()) {
    const annots = doc.context.lookup(page.node.get(PDFName.of("Annots")));
    if (!(annots instanceof PDFArray)) continue;
    for (const ref of annots.asArray()) {
      const d = doc.context.lookup(ref);
      if (!(d instanceof PDFDict)) continue;
      const gn = d.get(PDFName.of("GroupNesting"));
      const nm = d.get(PDFName.of("NM"));
      if (!(gn instanceof PDFArray) || !(nm instanceof PDFString)) continue;
      const label = gn.asArray()[0];
      // GroupNesting is [ (Tool Name) /leaderNM /memberNM … ]; the leader's own
      // /NM is what `readAnnotDicts` uses as the groupId.
      if (label instanceof PDFString) out.set(nm.asString(), label.asString());
    }
  }
  return out;
}

interface Page1 {
  markups: Markup[];
  byName: Map<string, Markup[]>;
  groupIdOf: Map<string, string>;
}

/** Import page 1 the way the app does, indexed by `/GroupNesting` name. */
async function loadPage1(): Promise<Page1> {
  const bytes = new Uint8Array(readFileSync(FILE));
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const names = await groupNames(bytes);
  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  const page = await doc.getPage(1);
  const raw = await page.getAnnotations({ intent: "display" });
  const view = page.view as number[];
  const dicts = await readAnnotDicts(ab).catch(() => new Map());
  const annots = raw.map((a: Record<string, unknown>) => {
    const d = a.id ? dicts.get(a.id as string) : undefined;
    return d ? enrichAnnot(a, d) : a;
  });
  let n = 0;
  const { markups } = markupsFromAnnots(annots as never, 0, {
    geometry: { box: { x0: view[0], y0: view[1], x1: view[2], y1: view[3] }, rotate: 0 },
    newId: () => `m${n++}`,
    layerId: null,
  });
  await doc.loadingTask.destroy();

  const byName = new Map<string, Markup[]>();
  const groupIdOf = new Map<string, string>();
  for (const m of markups) {
    if (!m.groupId) continue;
    const name = names.get(m.groupId);
    if (!name) continue;
    groupIdOf.set(name, m.groupId);
    const l = byName.get(name);
    if (l) l.push(m); else byName.set(name, [m]);
  }
  return { markups, byName, groupIdOf };
}

const attachOf = (m: Markup): (string | null)[] | undefined =>
  (m as Markup & { endAttach?: (string | null)[] }).endAttach;

test("the fixture still contains the groups these tests adjudicate against", { skip: NO_BB }, async () => {
  const { byName } = await loadPage1();
  for (const name of ["Section Detail", "Blocking", "Equipment Tag", "Elevation"]) {
    assert.ok(byName.has(name), `/GroupNesting (${name}) missing — the fixture changed`);
  }
});

test("a Section Detail's leader anchors to the bubble and keeps its far end FREE", { skip: NO_BB }, async () => {
  const { byName } = await loadPage1();
  const parts = byName.get("Section Detail")!;
  const bound = parts.filter((m) => attachOf(m));
  assert.equal(bound.length, 1, "exactly one member is the connector");

  const ea = attachOf(bound[0])!;
  const anchored = ea.filter(Boolean);
  // ⚠ ONE end, not two. Requiring both is what made the first attempt at this
  // bind nothing at all: a leader ends in empty space by definition.
  assert.equal(anchored.length, 1, "a leader is anchored at one end only");

  const target = parts.find((m) => m.id === anchored[0])!;
  assert.equal(target.type, "ellipse", "the leader lands on the detail bubble");
});

test("the Section Detail's far-end tick is NOT treated as a connector", { skip: NO_BB }, async () => {
  const { byName } = await loadPage1();
  const lines = byName.get("Section Detail")!.filter((m) => m.type === "line");
  assert.equal(lines.length, 2, "bubble leader + the tick at its far end");
  assert.equal(lines.filter((m) => attachOf(m)).length, 1, "only the leader binds");
});

test("a line drawn ACROSS one shape stays rigid — it is not a connector", { skip: NO_BB }, async () => {
  const { byName, markups, groupIdOf } = await loadPage1();
  // `(Blocking)` is a rectangle crossed by an X: both ends of each diagonal sit
  // ON the rectangle. Binding those would let the X come loose from its box.
  for (const name of ["Blocking", "Equipment Tag"]) {
    const parts = byName.get(name)!;
    assert.ok(parts.some((m) => m.type === "line"), `${name} has a line to misread`);
    assert.equal(
      parts.filter((m) => attachOf(m)).length, 0,
      `${name}'s line must not bind`,
    );
    assert.equal(
      isCompositeGroup(markups, groupIdOf.get(name)), false,
      `${name} must stay a rigid drawing`,
    );
  }
});

test("a Section Detail is a COMPOSITE, so its parts get their own grips", { skip: NO_BB }, async () => {
  const { markups, groupIdOf } = await loadPage1();
  assert.equal(isCompositeGroup(markups, groupIdOf.get("Section Detail")), true);
  // The Cloud+ path must be unaffected — it qualifies via its callout, not a line.
  assert.equal(isCompositeGroup(markups, groupIdOf.get("Revision Callout")), true);
});

test("moving the bubble drags the leader with it and leaves the far end put", { skip: NO_BB }, async () => {
  const { byName } = await loadPage1();
  const parts = byName.get("Section Detail")!;
  const leader = parts.find((m) => attachOf(m))!;
  const bubbleId = attachOf(leader)!.find(Boolean)!;
  const anchoredFirst = attachOf(leader)![0] === bubbleId;

  const before = resolveConnectors(parts).find((m) => m.id === leader.id) as
    Markup & { x1: number; y1: number; x2: number; y2: number };
  const freeBefore = anchoredFirst ? { x: before.x2, y: before.y2 } : { x: before.x1, y: before.y1 };

  // Drag the bubble 40pt right / 25pt down; nothing else moves.
  const moved = parts.map((m) => (m.id === bubbleId ? translateMarkup(m, 40, 25) : m));
  const after = resolveConnectors(moved).find((m) => m.id === leader.id) as
    Markup & { x1: number; y1: number; x2: number; y2: number };

  const anchorBefore = anchoredFirst ? { x: before.x1, y: before.y1 } : { x: before.x2, y: before.y2 };
  const anchorAfter = anchoredFirst ? { x: after.x1, y: after.y1 } : { x: after.x2, y: after.y2 };
  const freeAfter = anchoredFirst ? { x: after.x2, y: after.y2 } : { x: after.x1, y: after.y1 };

  assert.ok(
    Math.hypot(anchorAfter.x - anchorBefore.x, anchorAfter.y - anchorBefore.y) > 1,
    "the attached end followed the bubble",
  );
  assert.deepEqual(freeAfter, freeBefore, "the free end did not move — the leader STRETCHED");

  // And it lands ON the moved bubble, not near where it used to be.
  const bubble = moved.find((m) => m.id === bubbleId)!;
  const b = markupBounds(bubble);
  const pad = 1.5;
  assert.ok(
    anchorAfter.x >= b.minX - pad && anchorAfter.x <= b.maxX + pad &&
    anchorAfter.y >= b.minY - pad && anchorAfter.y <= b.maxY + pad,
    "the attached end sits on the bubble's edge",
  );
});

test("a deleted target leaves the stored endpoint alone rather than collapsing it", { skip: NO_BB }, async () => {
  const { byName } = await loadPage1();
  const parts = byName.get("Section Detail")!;
  const leader = parts.find((m) => attachOf(m))!;
  const bubbleId = attachOf(leader)!.find(Boolean)!;
  const without = parts.filter((m) => m.id !== bubbleId);
  const after = resolveConnectors(without).find((m) => m.id === leader.id) as
    Markup & { x1: number; y1: number };
  assert.equal(after.x1, (leader as Markup & { x1: number }).x1);
  assert.equal(after.y1, (leader as Markup & { y1: number }).y1);
});
