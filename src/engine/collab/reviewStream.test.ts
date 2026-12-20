import test from "node:test";
import assert from "node:assert/strict";
import { buildReviewStream, filterReviewStream } from "./reviewStream.ts";
import type { Markup } from "../scene/markup.ts";
import type { MentionInboxItem } from "./mentionInbox.ts";

test("buildReviewStream merges markup threads and mentions with scope filtering", () => {
  const markups: Markup[] = [
    {
      id: "m1",
      type: "textbox",
      page: 0,
      rect: { x: 10, y: 10, w: 50, h: 20 },
      author: "Alice",
      subject: "RFI",
      comments: "Please verify beam size @bob",
      status: "Open",
      color: "#ff0000",
      strokeWidth: 1,
      opacity: 1,
      createdAt: Date.parse("2026-12-19T10:00:00Z"),
      replies: [
        { id: "r1", author: "Bob", text: "Checking now", createdAt: Date.parse("2026-12-19T11:00:00Z") },
      ],
    } as unknown as Markup,
    {
      id: "m2",
      type: "textbox",
      page: 1,
      rect: { x: 10, y: 10, w: 50, h: 20 },
      author: "Carol",
      subject: "Punch",
      comments: "Paint touch-up done",
      status: "Completed",
      color: "#00aa00",
      strokeWidth: 1,
      opacity: 1,
      createdAt: Date.parse("2026-12-19T09:00:00Z"),
    } as unknown as Markup,
  ];
  const mentions: MentionInboxItem[] = [
    {
      id: "c1",
      sourceKind: "planroom",
      roomName: "Issued Set",
      sender: "Dana",
      text: "@bob please review sheet A-101",
      ts: Date.parse("2026-12-19T12:00:00Z"),
      refPage: 0,
    },
  ];

  const all = buildReviewStream({ markups, mentions, selfHandle: "bob", docId: "d1" });
  assert.equal(all.length, 3);
  assert.equal(all[0]?.id, "mn:c1"); // newest first

  const onlyMentions = filterReviewStream(all, { scope: "mentions" });
  assert.equal(onlyMentions.length, 2);

  const unresolved = filterReviewStream(all, { scope: "unresolved" });
  assert.equal(unresolved.length, 2);

  const searched = filterReviewStream(all, { scope: "all", query: "checking now" });
  assert.equal(searched.length, 1);
  assert.equal(searched[0]?.markupId, "m1");
});
