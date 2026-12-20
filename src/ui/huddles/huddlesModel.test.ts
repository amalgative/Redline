/**
 * `huddlesModel.ts` — the self-sent invitation (§63.8's "degrades, never pretends").
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { entryStateLabel, invitationText, noteHuddle, rememberHuddle, reopenText, hostLabel, hostOf } from "./huddlesModel.ts";

test("a self-sent invitation carries everything needed to join — server, code, role — and warns about the code", () => {
  const t = invitationText({ title: "L3 coordination", server: "https://huddle.firm.example", code: "ABCD-EFGH", role: "markup", from: "ann@firm.example" });
  assert.match(t, /"L3 coordination"/);
  assert.match(t, /Server: https:\/\/huddle\.firm\.example/);
  assert.match(t, /Code: {3}ABCD-EFGH/);
  assert.match(t, /as Markup\./, "the role is named in words, not as the wire enum");
  assert.match(t, /do not forward/, "⚠ the code admits whoever holds it; the text must say so");
});

test("a self-sent reopen notice names the round and carries the server and code", () => {
  const t = reopenText({ title: "L3", server: "http://s:8788", code: "ABCD", round: 2, from: "ann@firm.example" });
  assert.match(t, /reopened "L3" .* for round 2/);
  assert.match(t, /Server: http:\/\/s:8788/);
  assert.match(t, /Code: {3}ABCD/);
  assert.match(t, /do not forward/);
});

test("⚠ noteHuddle updates a REMEMBERED Huddle only; a later join keeps the documents seen", () => {
  const sha = "c".repeat(64);
  const base = { huddleId: "h-abcdefghijklmnop", server: "http://s", title: "L3", code: "c", identity: "bo@x", hostKey: "", deviceToken: "", role: "markup", state: "open", lastJoinedAt: 1 };
  let c = rememberHuddle({ enabled: false, backgroundCheck: false, rooms: [], huddles: [], planrooms: [], pairedServers: [], lastRoomId: "" }, base);
  assert.deepEqual(noteHuddle(c, "h-zzzzzzzzzzzzzzzz", { state: "finished" }), c, "a Huddle never remembered was added behind the person's back");
  c = noteHuddle(c, base.huddleId, { state: "finished", round: 1, doc: { docId: "A-101", name: "A-101.pdf", sha256: sha } });
  assert.equal(c.huddles[0]!.state, "finished");
  c = rememberHuddle(c, { ...base, state: "open" });
  assert.deepEqual(c.huddles[0]!.docs.map((d) => d.sha256), [sha], "⚠ a re-join forgot the documents seen — the offer would never match again");
  assert.equal(c.huddles[0]!.round, 1);
});

test("⚠ My Huddles never claims keep-forever for a finished Huddle whose date it never saw", () => {
  assert.equal(entryStateLabel({ state: "finished", purgeAt: undefined }), "Finished");
  assert.equal(entryStateLabel({ state: "finished", purgeAt: null }), "Finished — kept until the host deletes it");
  assert.match(entryStateLabel({ state: "finished", purgeAt: Date.UTC(2026, 9, 12) }), /^Finished — downloads until 12 October$/);
  assert.equal(entryStateLabel({ state: "open", purgeAt: undefined }), "Open");
});

test("⚠ the host's own row says what proves them — the host key — never \"unverified\"", async () => {
  const { personProof } = await import("./huddlesModel.ts");
  assert.equal(personProof("host", false), "proven by the host key");
  assert.equal(personProof("markup", false), "unverified — name as typed");
  assert.equal(personProof("manage", true), "verified");
});

test("§63.15's merge report says how long, how many merged, and who each lost edit lost to", async () => {
  const { mergeReportSentence, downFor, lostTo } = await import("./huddlesModel.ts");
  assert.equal(downFor(4 * 60_000), "4 minutes");
  assert.equal(downFor(40_000), "40 seconds");
  assert.equal(lostTo("ann@firm.example#huddle-1a2b"), "ann@firm.example");
  assert.equal(
    mergeReportSentence({ downMs: 240_000, merged: 17, lost: [{ by: "ann@firm.example#c1", why: "later-change" }, { by: "ann@firm.example#c1", why: "later-change" }] }),
    "You were disconnected for 4 minutes. 17 of your changes were merged; 2 lost to a later change by ann@firm.example — listed below.",
  );
  assert.equal(mergeReportSentence({ downMs: 30_000, merged: 3, lost: [] }), "You were disconnected for 30 seconds. All 3 of your changes were merged.");
  assert.match(mergeReportSentence({ downMs: 60_000, merged: 1, lost: [{ by: null, why: "room-lost-history" }] }), /1 could not be checked because the server had lost this document's history/);
});

test("⚠⚠ §63.5 counts in words — a count from the past is SAID to be one, and a page count is never guessed", async () => {
  const { hereLabel, docCountsLabel, lookingLabel, othersIn } = await import("./huddlesModel.ts");
  assert.equal(hereLabel({ here: undefined }), "", "a count never learned must say nothing, not 0");
  assert.equal(hereLabel({ here: 0 }), "nobody else there when you last looked");
  assert.equal(hereLabel({ here: 1 }), "1 other there when you last looked");
  assert.match(hereLabel({ here: 3 }), /when you last looked$/, "⚠⚠ a remembered count must never read as live");
  assert.equal(othersIn([{ name: "bo@x" }, { name: "ann@x" }, { name: "ann@x" }], " Bo@X "), 1);

  assert.equal(docCountsLabel({ pages: 12, markups: 3, viewers: ["bo@x"] }, { me: "ann@x" }), "12 pages · 3 markups · looking: bo@x");
  assert.equal(docCountsLabel({ markups: 1, viewers: [] }), "— pages · 1 markup", "an unknown page count must be a dash, not a guess");
  assert.equal(docCountsLabel({ markups: 0 }, { localPages: 4 }), "4 pages · 0 markups", "this computer's own copy should fill the page count");
  assert.equal(docCountsLabel({ pages: 1 }), "1 page", "an older server (no markups) is left unsaid, never shown as 0");
  assert.equal(docCountsLabel({ pages: 2, markups: 2, viewers: ["ann@x", "bo@x", "cy@x", "di@x"] }, { me: "Ann@X" }), "2 pages · 2 markups · looking: you, bo@x +2");

  const docs = [{ docId: "A-101", name: "A-101.pdf" }];
  assert.equal(lookingLabel({ docId: "A-101", page: 2 }, docs), "on A-101.pdf, page 3", "the wire's page is 0-based; words are 1-based");
  assert.equal(lookingLabel({ docId: "A-101" }, docs), "on A-101.pdf");
  assert.equal(lookingLabel({ docId: "B-9", page: 0 }, docs), "", "⚠⚠ a document not in MY list must never be named");
  assert.equal(lookingLabel(undefined, docs), "");
});

test("§63.5 the remembered count survives a re-join that does not repeat it, and a note moves it", () => {
  const base = { huddleId: "h-abcdefghijklmnop", server: "http://s", title: "L3", code: "c", identity: "bo@x", hostKey: "", deviceToken: "", role: "markup", state: "open", lastJoinedAt: 1 };
  let c = rememberHuddle({ enabled: false, backgroundCheck: false, rooms: [], huddles: [], planrooms: [], pairedServers: [], lastRoomId: "" }, { ...base, here: 2, hereAt: 100 });
  c = rememberHuddle(c, base);
  assert.equal(c.huddles[0]!.here, 2, "a re-join without a count forgot the one remembered");
  c = noteHuddle(c, base.huddleId, { here: { count: 0, at: 200 } });
  assert.deepEqual([c.huddles[0]!.here, c.huddles[0]!.hereAt], [0, 200]);
  assert.equal(noteHuddle(c, base.huddleId, { here: { count: 0, at: 200 } }), c, "an unchanged note still rewrote the settings");
});

/* ── §63.5 "the host" in My Huddles ─────────────────────────────────────────── */

const HOSTED = { huddleId: "h-abcdefghijklmnop", server: "http://s", title: "L3", code: "c", identity: "bo@x.example", hostKey: "", deviceToken: "", role: "markup", state: "open", lastJoinedAt: 1 };
const EMPTY = { enabled: false, backgroundCheck: false, rooms: [], huddles: [], planrooms: [], pairedServers: [], lastRoomId: "" };

test("⛔ hostOf: the server's own word first, then the CONNECTED Host on an older server, else unknown", () => {
  assert.equal(hostOf({ host: "ann@x.example", attendees: [] }), "ann@x.example");
  // A 1.1.0 server sends no `host`; the only thing it reveals is who holds the Host role NOW.
  assert.equal(hostOf({ attendees: [{ name: "bo@x.example", role: "markup" }, { name: "ann@x.example", role: "host" }] }), "ann@x.example");
  // ⚠ The server's field wins over the attendee list — it is the same person, and it is there when they are not.
  assert.equal(hostOf({ host: "ann@x.example", attendees: [{ name: "Ann", role: "host" }] }), "ann@x.example");
  // ⚠ Unknown is `undefined`, never the first attendee and never a Manage person.
  assert.equal(hostOf({ attendees: [{ name: "bo@x.example", role: "manage" }, { name: "cy@x.example", role: "markup" }] }), undefined);
  assert.equal(hostOf({ attendees: [] }), undefined);
  assert.equal(hostOf({ host: "   " , attendees: [] }), undefined, "a blank name is not a name");
});

test("⛔⛔ the host, once learned, is REMEMBERED — a later join that says nothing does not erase it", () => {
  let c = rememberHuddle(EMPTY, { ...HOSTED, host: "ann@x.example" });
  assert.equal(c.huddles[0]!.host, "ann@x.example");
  // A re-join through an OLDER server: no `host` in the reply.
  c = rememberHuddle(c, HOSTED);
  assert.equal(c.huddles[0]!.host, "ann@x.example", "a join that did not name the host forgot the one already known");
  // A live frame with the host away, on an older server: nothing to say, nothing changes.
  assert.equal(noteHuddle(c, HOSTED.huddleId, {}), c);
  assert.equal(noteHuddle(c, HOSTED.huddleId, { host: "" }), c, "an empty name cleared a known host");
  // The same name again is not a settings write.
  assert.equal(noteHuddle(c, HOSTED.huddleId, { host: "ann@x.example" }), c, "an unchanged host still rewrote the settings");
  // A different name IS learned — the frame is the server's current word.
  assert.equal(noteHuddle(c, HOSTED.huddleId, { host: "ann.b@x.example" }).huddles[0]!.host, "ann.b@x.example");
});

test("⚠ a Huddle whose host was never learned stores none — and the entry has no such key", () => {
  const c = rememberHuddle(EMPTY, HOSTED);
  assert.equal(c.huddles[0]!.host, undefined);
  assert.ok(!("host" in c.huddles[0]!), "an absent host must stay absent, not become an empty string in the settings file");
  // …and noting one later, from the live frame, fills it in.
  assert.equal(noteHuddle(c, HOSTED.huddleId, { host: "ann@x.example" }).huddles[0]!.host, "ann@x.example");
});

test("⛔ hostLabel says only what is known — and never names you to yourself", () => {
  assert.equal(hostLabel({ role: "markup", host: "ann@x.example", identity: "bo@x.example" }), "host: ann@x.example");
  // ⚠ Never learned: NOTHING is said. Not "host: unknown", not the server's address.
  assert.equal(hostLabel({ role: "markup", host: undefined, identity: "bo@x.example" }), "");
  // ⚠ The Host role says it already — the row reads "… · Host · …" — so nothing is added.
  assert.equal(hostLabel({ role: "host", host: "ann@x.example", identity: "ann@x.example" }), "");
  assert.equal(hostLabel({ role: "host", host: undefined, identity: "ann@x.example" }), "");
  // Started it, then joined later WITHOUT the key (so as Markup): still theirs, said without the role.
  assert.equal(hostLabel({ role: "markup", host: "Ann@X.example ", identity: "ann@x.example" }), "you started it");
});
