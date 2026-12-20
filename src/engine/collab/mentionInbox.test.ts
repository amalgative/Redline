import { test } from "node:test";
import assert from "node:assert/strict";
import {
  collectMentionsForUser,
  countUnreadMentions,
  textMentionsSelf,
} from "./mentionInbox.ts";

test("textMentionsSelf matches full handles, email prefixes, and display words", () => {
  assert.equal(textMentionsSelf("Hey @jordan.lee check Door 104", "jordan.lee@firm.example"), true);
  assert.equal(textMentionsSelf("Looping @jordan.lee@firm.example in", "jordan.lee@firm.example"), true);
  assert.equal(textMentionsSelf("Ask @jordan to review", "jordan.lee@firm.example"), true);
  assert.equal(textMentionsSelf("Hey @alex check sheet A-101", "jordan.lee@firm.example"), false);
  assert.equal(textMentionsSelf("Hey @jordan", ""), false);
});

test("collectMentionsForUser aggregates Huddle and Plan Room mentions newest-first and tracks unread count", () => {
  const items = collectMentionsForUser(
    [
      {
        sourceKind: "huddle",
        roomName: "Structural Huddle",
        messages: [
          {
            id: "h1",
            room: "project:hud-1",
            sender: "pat@firm.example",
            senderName: "Pat",
            at: 1000,
            body: "@jordan verify detail 3/S-201",
            docId: "d1",
            page: 2,
          },
          {
            id: "h2",
            room: "project:hud-1",
            sender: "jordan",
            senderName: "jordan",
            at: 2000,
            body: "@jordan self note",
          },
        ],
      },
      {
        sourceKind: "planroom",
        roomName: "Tower B Set",
        messages: [
          {
            id: "p1",
            room: "project:pr-1",
            sender: "dana@firm.example",
            senderName: "Dana",
            at: 3000,
            body: "Ready for @jordan back-check",
          },
        ],
      },
    ],
    "jordan",
  );
  assert.equal(items.length, 2);
  assert.equal(items[0]?.id, "planroom:p1");
  assert.equal(items[1]?.refPage, 2);
  assert.equal(countUnreadMentions(items, ["planroom:p1"]), 1);
  assert.equal(countUnreadMentions(items, ["planroom:p1", "huddle:h1"]), 0);
});

test("collectMentionsForUser extracts messageId and #markup:<id> deep-link references", () => {
  const items = collectMentionsForUser(
    [
      {
        sourceKind: "planroom",
        roomName: "Tower B Set",
        messages: [
          {
            id: "msg-42",
            room: "project:pr-1",
            sender: "dana@firm.example",
            senderName: "Dana",
            at: 5000,
            body: "@jordan verify clash on #markup:mk_door_104 please",
            docId: "file-a101",
            page: 1,
          },
        ],
      },
    ],
    "jordan",
  );
  assert.equal(items.length, 1);
  assert.equal(items[0]?.messageId, "msg-42");
  assert.equal(items[0]?.markupId, "mk_door_104");
  assert.equal(items[0]?.refDocId, "file-a101");
  assert.equal(items[0]?.refPage, 1);
});
