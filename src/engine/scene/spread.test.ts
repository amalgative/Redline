import { test } from "node:test";
import assert from "node:assert/strict";
import { scaleMarkupsAbout, spreadMarkupsAbout } from "./transform.ts";
import { isCompositeGroup, markupBounds, type Markup } from "./markup.ts";

/**
 * Stretching a Revu-style composite (a Cloud+ : cloud + callout + leader).
 *
 * The complaint this answers: "the cloud stretches ... when just the leader
 * should". Pulling a composite wider must move its parts apart and let the
 * LEADER take up the difference — not deform the cloud into a wider, flatter
 * cloud. A tool-chest stamp is the opposite case and must still scale, so both
 * are pinned here.
 */

const base = {
  page: 0, layerId: null, author: "t", createdAt: 0, subject: "s",
  strokeColor: "#f00", strokeWidth: 1, strokeOpacity: 1,
  fillColor: null, fillOpacity: 1, lineStyle: "solid" as const,
};

const cloud = (): Markup => ({
  ...base, id: "cloud", type: "polygon",
  points: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 60 }, { x: 0, y: 60 }],
} as Markup);

const callout = (): Markup => ({
  ...base, id: "callout", type: "callout",
  x: 200, y: 0, width: 80, height: 40,
  content: "#", fontFamily: "Helvetica", fontSize: 12, textColor: "#000",
  bold: false, italic: false, underline: false, align: "left", lineHeight: 1.2,
  leaders: [[{ x: 100, y: 30 }]],
  leaderAttach: ["cloud"],
} as Markup);

const sizeOf = (m: Markup) => {
  const b = markupBounds(m);
  return { w: Math.round(b.maxX - b.minX), h: Math.round(b.maxY - b.minY) };
};
const find = (ms: Markup[], id: string) => ms.find((m) => m.id === id)!;

test("spreading a composite keeps every part's SIZE", () => {
  const before = [cloud(), callout()];
  const after = spreadMarkupsAbout(before, { x: 0, y: 0 }, 2, 1);
  assert.deepEqual(sizeOf(find(after, "cloud")), sizeOf(find(before, "cloud")), "the cloud is not deformed");
  const cw = sizeOf(find(after, "callout"));
  assert.equal(cw.w, sizeOf(find(before, "callout")).w, "nor is the text box");
});

test("spreading MOVES the parts apart, which is what stretches the leader", () => {
  const before = [cloud(), callout()];
  const after = spreadMarkupsAbout(before, { x: 0, y: 0 }, 2, 1);
  const gapBefore =
    markupBounds(find(before, "callout")).minX - markupBounds(find(before, "cloud")).maxX;
  const gapAfter =
    markupBounds(find(after, "callout")).minX - markupBounds(find(after, "cloud")).maxX;
  assert.ok(gapAfter > gapBefore + 10, `the gap grew (${gapBefore} → ${gapAfter})`);
});

test("a STAMP still scales — spreading is only for composites", () => {
  // The contrast that keeps tool-chest stamps working: a stamp is one drawing,
  // so its parts must grow, not drift apart.
  const before = [cloud(), callout()];
  const scaled = scaleMarkupsAbout(before, { x: 0, y: 0 }, 2, 1);
  assert.ok(
    sizeOf(find(scaled, "cloud")).w > sizeOf(find(before, "cloud")).w + 10,
    "scaling really does resize the member",
  );
});

test("a scale of 1 is a no-op", () => {
  const before = [cloud(), callout()];
  const after = spreadMarkupsAbout(before, { x: 0, y: 0 }, 1, 1);
  assert.deepEqual(markupBounds(find(after, "cloud")), markupBounds(find(before, "cloud")));
});

test("a composite is recognised by holding a callout; a stamp is not", () => {
  // This one predicate decides three behaviours: whether clicking a member
  // selects the part or the whole group, whether that part gets its own resize
  // grips, and whether a group resize spreads or scales. A tool-chest stamp must
  // answer false to all three or it comes apart.
  const ms = [cloud(), callout()];
  assert.equal(isCompositeGroup(ms.map((m) => ({ ...m, groupId: "g" })), "g"), true);

  const stamp: Markup[] = [
    { ...cloud(), id: "a", groupId: "g" } as Markup,
    { ...base, id: "b", groupId: "g", type: "text", x: 0, y: 0, width: 10, height: 10,
      content: "1", fontFamily: "Helvetica", fontSize: 8, textColor: "#000",
      bold: false, italic: false, underline: false, align: "left", lineHeight: 1.2 } as Markup,
  ];
  assert.equal(isCompositeGroup(stamp, "g"), false, "a shape + a label is a stamp, not a composite");
  assert.equal(isCompositeGroup(ms, undefined), false, "ungrouped is never a composite");
});
