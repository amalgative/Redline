import test from "node:test";
import assert from "node:assert/strict";
import { getUnreadMentionsForRooms, useMentionInboxStore } from "./mentionInboxStore";

test("mentionInboxStore tracks seen IDs and counts unread mentions across Huddle and Plan Room", () => {
  useMentionInboxStore.setState({ seenIds: [] });

  const hChat = [
    { id: "hm1", room: "huddle:1", sender: "alex@example.com", senderName: "Alex", at: 1000, body: "Hey @sam check sheet A-101 #markup:m1" },
    { id: "hm2", room: "huddle:1", sender: "alex@example.com", senderName: "Alex", at: 2000, body: "General status update" },
  ];
  const pChat = [
    { id: "pm1", room: "planroom:1", sender: "morgan@example.com", senderName: "Morgan", at: 3000, body: "@sam please sign off on CO-2" },
  ];

  const first = getUnreadMentionsForRooms(hChat, pChat, "Sam", "Sam", useMentionInboxStore.getState().seenIds);
  assert.equal(first.items.length, 2);
  assert.equal(first.unreadCount, 2);

  useMentionInboxStore.getState().markSeen(first.items[0]!.id);
  const second = getUnreadMentionsForRooms(hChat, pChat, "Sam", "Sam", useMentionInboxStore.getState().seenIds);
  assert.equal(second.unreadCount, 1);

  useMentionInboxStore.getState().markAllSeen(first.items.map((x) => x.id));
  const third = getUnreadMentionsForRooms(hChat, pChat, "Sam", "Sam", useMentionInboxStore.getState().seenIds);
  assert.equal(third.unreadCount, 0);
});
