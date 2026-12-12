import { test } from "node:test";
import assert from "node:assert/strict";
import { hyperlinksForCheckedHits } from "./hyperlinkChecked.ts";
import type { SearchHit } from "./textSearch.ts";
import type { Hyperlink } from "../links/links.ts";

/**
 * Hyperlink Checked (§1420). The workflow being tested is the real one: search a
 * drawing set for a sheet number, tick the results, get navigation.
 */

const SHEETS = ["A-001", "A-101", "A-102", "S-201"];
const labelFor = (p: number) => SHEETS[p] ?? String(p + 1);

const hit = (over: Partial<SearchHit> & { match: string; page: number }): SearchHit => ({
  id: `h${over.page}-${over.match}`,
  docId: "d1",
  source: "page",
  snippet: over.match,
  snippetStart: 0,
  snippetEnd: over.match.length,
  rects: [],
  bounds: { minX: 10, minY: 20, maxX: 60, maxY: 32 },
  ...over,
});

const ids = (i: number) => `link-${i}`;

test("a sheet reference becomes a link to that sheet", () => {
  const r = hyperlinksForCheckedHits([hit({ match: "A-102", page: 0 })], labelFor, 4, [], ids);
  assert.equal(r.links.length, 1);
  assert.equal(r.links[0].page, 0, "the link sits where the text was found");
  assert.deepEqual(r.links[0].action, { kind: "jumpPage", page: 2 }, "and points at sheet A-102");
});

test("the link covers the found text's rectangle", () => {
  const [l] = hyperlinksForCheckedHits([hit({ match: "A-102", page: 0 })], labelFor, 4, [], ids).links;
  assert.deepEqual(
    { x: l.x, y: l.y, width: l.width, height: l.height },
    { x: 10, y: 20, width: 50, height: 12 },
    "min/max bounds converted to x/y/w/h",
  );
});

test("matching is insensitive to case and stray whitespace", () => {
  const r = hyperlinksForCheckedHits([hit({ match: " a-102 ", page: 0 })], labelFor, 4, [], ids);
  assert.equal(r.links.length, 1, "still resolves");
  assert.equal(r.links[0].action.page, 2);
});

test("text that names no sheet is reported, not linked somewhere wrong", () => {
  const r = hyperlinksForCheckedHits(
    [hit({ match: "SEE NOTE 4", page: 0 }), hit({ match: "A-101", page: 0 })],
    labelFor, 4, [], ids,
  );
  assert.equal(r.links.length, 1, "only the resolvable one is created");
  assert.deepEqual(r.unresolved, ["SEE NOTE 4"], "the other is named so the panel can explain");
});

test("unresolved text is deduped for the report", () => {
  const r = hyperlinksForCheckedHits(
    [hit({ match: "TYP", page: 0 }), hit({ match: "TYP", page: 1 }), hit({ match: "typ", page: 2 })],
    labelFor, 4, [], ids,
  );
  assert.deepEqual(r.unresolved, ["TYP"], "one entry, not three");
});

test("a reference to the sheet you are already on is skipped", () => {
  // "A-101" printed in A-101's own title block would link to itself.
  const r = hyperlinksForCheckedHits([hit({ match: "A-101", page: 1 })], labelFor, 4, [], ids);
  assert.equal(r.links.length, 0, "a no-op link is worse than none");
  assert.equal(r.duplicates, 1);
});

test("re-running does not stack links on the same spot", () => {
  const existing: Hyperlink[] = [
    { id: "old", page: 0, x: 5, y: 15, width: 60, height: 25, action: { kind: "jumpPage", page: 2 } },
  ];
  const r = hyperlinksForCheckedHits([hit({ match: "A-102", page: 0 })], labelFor, 4, existing, ids);
  assert.equal(r.links.length, 0, "already covered");
  assert.equal(r.duplicates, 1);
});

test("two hits at the same spot in one run only produce one link", () => {
  const a = hit({ match: "A-102", page: 0 });
  const r = hyperlinksForCheckedHits([a, { ...a, id: "other" }], labelFor, 4, [], ids);
  assert.equal(r.links.length, 1);
  assert.equal(r.duplicates, 1);
});

test("hits on different pages each get their own link", () => {
  const r = hyperlinksForCheckedHits(
    [hit({ match: "A-102", page: 0 }), hit({ match: "A-102", page: 3 })],
    labelFor, 4, [], ids,
  );
  assert.equal(r.links.length, 2, "same target, different origins");
  assert.deepEqual(r.links.map((l) => l.page), [0, 3]);
});

test("the link is titled with the text it was made from", () => {
  const [l] = hyperlinksForCheckedHits([hit({ match: "A-102", page: 0 })], labelFor, 4, [], ids).links;
  assert.equal(l.title, "A-102", "so the Links panel reads as sheet references");
});
