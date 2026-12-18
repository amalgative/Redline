import test from "node:test";
import assert from "node:assert/strict";
import {
  filterChatMessagesForMentions,
  filterParticipants,
  findActiveMention,
  insertMention,
  mentionTokenFor,
  messageMentionsUser,
  normalizeParticipants,
  parseChatMentions,
} from "./chatMentions.ts";

test("mentionTokenFor emits clean @email or @handle tokens", () => {
  assert.equal(mentionTokenFor({ id: "u1", name: "alice@firm.example" }), "alice@firm.example");
  assert.equal(mentionTokenFor({ id: "bob@firm.example", name: "bob@firm.example" }), "bob@firm.example");
  assert.equal(mentionTokenFor({ id: "u2", name: "Alice Smith" }), "Alice_Smith");
  assert.equal(mentionTokenFor({ id: "u3", name: "  Jane (PE)!  " }), "Jane_PE");
});

test("findActiveMention detects @query after start or whitespace and ignores inline emails", () => {
  assert.deepEqual(findActiveMention("@al", 3), { start: 0, end: 3, query: "al" });
  assert.deepEqual(findActiveMention("hi @al", 6), { start: 3, end: 6, query: "al" });
  assert.deepEqual(findActiveMention("@alice@fi", 9), { start: 0, end: 9, query: "alice@fi" });
  assert.equal(findActiveMention("alice@firm.example", 10), null);
  assert.equal(findActiveMention("hi @bob ", 8), null);
});

test("filterParticipants ranks prefix matches and demotes self", () => {
  const list = normalizeParticipants([
    { id: "alice@firm.example", name: "alice@firm.example", role: "Host" },
    { id: "bob@firm.example", name: "bob@firm.example", role: "Markup" },
    { id: "c1", name: "Alex Chen", role: "View" },
    { id: "anon", name: "Anonymous" },
  ]);
  assert.equal(list.some((p) => p.name === "Anonymous"), false);

  const all = filterParticipants(list, "", "alice@firm.example");
  assert.equal(all[0]!.name, "Alex Chen");
  assert.equal(all[all.length - 1]!.name, "alice@firm.example");

  const filtered = filterParticipants(list, "ali", "bob@firm.example");
  assert.equal(filtered.map((p) => p.name).join(","), "alice@firm.example");
});

test("insertMention replaces active span cleanly with single trailing space", () => {
  const r1 = insertMention("See sheet @ali", { start: 10, end: 14 }, "alice@firm.example");
  assert.equal(r1.nextText, "See sheet @alice@firm.example ");
  assert.equal(r1.nextCaret, r1.nextText.length);

  const r2 = insertMention("Ask @bo about A101", { start: 4, end: 7 }, "bob@firm.example");
  assert.equal(r2.nextText, "Ask @bob@firm.example about A101");
  assert.equal(r2.nextCaret, "Ask @bob@firm.example ".length);
});

test("parseChatMentions keeps @email@domain intact and ignores bare emails", () => {
  const segs = parseChatMentions("Hey @alice@firm.example and @Bob_Jones, email mail@example.org.");
  assert.deepEqual(segs, [
    { type: "text", value: "Hey " },
    { type: "mention", value: "@alice@firm.example", token: "alice@firm.example" },
    { type: "text", value: " and " },
    { type: "mention", value: "@Bob_Jones", token: "Bob_Jones" },
    { type: "text", value: ", email mail@example.org." },
  ]);
  assert.equal(messageMentionsUser("Check @alice@firm.example", "alice@firm.example"), true);
  assert.equal(messageMentionsUser("Check @Alice", "alice@firm.example"), true);
  assert.equal(messageMentionsUser("Check @Alice_Smith", "Alice Smith"), true);
  assert.equal(messageMentionsUser("Ask @Smith", "Alice Smith"), true);
  assert.equal(messageMentionsUser("Email alice@firm.example", "alice@firm.example"), false);
});

test("filterChatMessagesForMentions keeps only messages mentioning currentUser when toggled on", () => {
  const msgs = [
    { id: "1", body: "General status update" },
    { id: "2", body: "Please check @alice@firm.example on A-101" },
    { id: "3", body: "FYI @bob@firm.example" },
  ];
  assert.equal(filterChatMessagesForMentions(msgs, "alice@firm.example", false).length, 3);
  const filtered = filterChatMessagesForMentions(msgs, "alice@firm.example", true);
  assert.deepEqual(filtered.map((m) => m.id), ["2"]);
  assert.equal(filterChatMessagesForMentions(msgs, null, true).length, 3);
});
