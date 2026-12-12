/**
 * `carryOffer.ts` — which open copies get §63.10's offer. Matched by CONTENT (or by the
 * copy's own sidecar link), offered only for a FINISHED round this copy has not already
 * agreed with, and never for a document the Huddle removed.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { dismissCarryOffer, offerCandidates, offerFor, setCarryOffers, useCarryOfferStore } from "./carryOffer.ts";
import type { HuddleEntry } from "../../engine/settings/schema.ts";
import type { HuddleLink } from "../../engine/huddle/huddleLinks.ts";

const SHA = "a".repeat(64);
const OTHER = "b".repeat(64);
const entry = (huddleId: string, docs: HuddleEntry["docs"], over: Partial<HuddleEntry> = {}): HuddleEntry => ({
  huddleId, server: "http://s", title: "L3", code: "c", identity: "bo@x", hostKey: "", deviceToken: "", role: "markup",
  state: "finished", lastJoinedAt: 1, round: 1, docs, ...over,
});
const link = (huddleId: string, docId: string, round: number): HuddleLink => ({ server: "http://s", huddleId, docId, title: "L3", round, recordedAt: 1, base: { markups: [], layers: [] } });

test("⚠ matched by CONTENT: only the entry that saw these bytes is a candidate", () => {
  const es = [entry("h-a", [{ docId: "A-101", name: "A-101.pdf", sha256: SHA }]), entry("h-b", [{ docId: "A-101", name: "A-101.pdf", sha256: OTHER }])];
  assert.deepEqual(offerCandidates(SHA, [], es).map((c) => c.entry.huddleId), ["h-a"], "a document with the same NAME and other bytes matched");
});

test("a sidecar link names its Huddle even without a recorded hash — and carries its round", () => {
  const es = [entry("h-a", [])];
  const cs = offerCandidates(SHA, [link("h-a", "A-101", 0)], es);
  assert.equal(cs.length, 1);
  assert.equal(cs[0]!.link?.round, 0);
});

test("⚠⚠ offered only when FINISHED, and only for a round this copy has not agreed with", () => {
  const [c] = offerCandidates(SHA, [], [entry("h-a", [{ docId: "A-101", name: "A-101.pdf", sha256: SHA }])]);
  assert.equal(offerFor(c!, { state: "open", round: 1, title: "L3" }), null, "an OPEN Huddle was offered");
  assert.deepEqual(offerFor(c!, { state: "finished", round: 1, title: "L3" }), { huddleId: "h-a", docId: "A-101", docName: "A-101.pdf", title: "L3", round: 1 });
  const agreed = { ...c!, link: link("h-a", "A-101", 1) };
  assert.equal(offerFor(agreed, { state: "finished", round: 1, title: "L3" }), null, "⚠ offered again after this round was carried back");
  assert.ok(offerFor(agreed, { state: "finished", round: 2, title: "L3" }), "round 2 finished — a new offer");
  assert.ok(offerFor({ ...c!, link: link("h-a", "A-101", 0) }, { state: "finished", round: 1, title: "L3" }), "an upload-time base (round 0) is not a carry-back");
});

test("a document the Huddle REMOVED is not offered — when the server was asked", () => {
  const [c] = offerCandidates(SHA, [], [entry("h-a", [{ docId: "A-101", name: "A-101.pdf", sha256: SHA }])]);
  assert.equal(offerFor(c!, { state: "finished", round: 1, title: "L3", documents: [{ docId: "A-101", status: "removed" }] }), null);
  assert.ok(offerFor(c!, { state: "finished", round: 1, title: "L3", documents: [{ docId: "A-101", status: "locked" }] }));
});

test("the store: per local document; Not now removes one offer, leaving the rest", () => {
  setCarryOffers("d1", [{ huddleId: "h-a", docId: "A-101", docName: "A", title: "L3", round: 1 }, { huddleId: "h-b", docId: "A-101", docName: "A", title: "L4", round: 1 }]);
  dismissCarryOffer("d1", "h-a", "A-101");
  assert.deepEqual(useCarryOfferStore.getState().offers.d1?.map((o) => o.huddleId), ["h-b"]);
  dismissCarryOffer("d1", "h-b", "A-101");
  assert.equal(useCarryOfferStore.getState().offers.d1, undefined);
});
