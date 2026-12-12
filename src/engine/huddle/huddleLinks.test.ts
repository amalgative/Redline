/**
 * `huddleLinks.ts` — the carry-back base's record. The properties: one link per
 * (Huddle, document); a damaged entry costs only itself; and garbage reads as "no base",
 * which is the SAFE reading (everything listed, nothing overwritten).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { findHuddleLink, parseHuddleLinks, serializeHuddleLinks, withHuddleLink, type HuddleLink } from "./huddleLinks.ts";

const link = (huddleId: string, docId: string, round = 0, ids: string[] = []): HuddleLink => ({
  server: "http://s", huddleId, docId, title: "L3", round, recordedAt: 1,
  base: { markups: ids.map((id) => ({ id }) as never), layers: [] },
});

test("round trip, and one link per (Huddle, document)", () => {
  let links = withHuddleLink([], link("h1", "A-101"), link("h1", "A-101", 0));
  links = withHuddleLink(links, link("h2", "A-101"), link("h2", "A-101", 0));
  links = withHuddleLink(links, link("h1", "A-101"), link("h1", "A-101", 1, ["m1"]));
  const back = parseHuddleLinks(serializeHuddleLinks(links));
  assert.equal(back.length, 2, "a second record for the same (Huddle, document) must REPLACE the first");
  assert.equal(findHuddleLink(back, "h1", "A-101")?.round, 1);
  assert.deepEqual(findHuddleLink(back, "h1", "A-101")?.base.markups.map((m) => m.id), ["m1"]);
  assert.equal(findHuddleLink(back, "h2", "A-101")?.round, 0, "a different Huddle keeps its own base");
  assert.equal(findHuddleLink(back, "h1", "A-102"), null);
});

test("removing a link (the ⌘Z of the first carry-back) leaves the others", () => {
  const links = [link("h1", "A-101"), link("h1", "A-102")];
  assert.deepEqual(withHuddleLink(links, { huddleId: "h1", docId: "A-101" }, null).map((l) => l.docId), ["A-102"]);
});

test("⚠ a damaged entry drops ITSELF, not its neighbours — and garbage is no links at all", () => {
  const good = link("h1", "A-101", 1, ["m1"]);
  const raw = JSON.stringify([good, { huddleId: "h1" }, { ...good, docId: "A-102", base: { markups: [{ noId: 1 }], layers: [] } }, 7]);
  assert.deepEqual(parseHuddleLinks(raw).map((l) => l.docId), ["A-101"]);
  for (const bad of [null, "", "{", "{}", "\"x\"", "42"]) assert.deepEqual(parseHuddleLinks(bad), [], String(bad));
});
