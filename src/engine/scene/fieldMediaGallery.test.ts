import test from "node:test";
import assert from "node:assert/strict";
import { collectFieldMedia, estimateDataUrlBytes, filterFieldMedia } from "./fieldMediaGallery.ts";
import type { Markup } from "./markup.ts";
import type { FlagRecord } from "../flags/flags.ts";

test("estimateDataUrlBytes estimates decoded base64 byte length accurately", () => {
  // "hello" base64 = "aGVsbG8=" (8 chars, 1 pad -> 5 bytes)
  assert.equal(estimateDataUrlBytes("data:text/plain;base64,aGVsbG8="), 5);
  assert.equal(estimateDataUrlBytes("plain-string"), 12);
});

test("collectFieldMedia and filterFieldMedia aggregate markup and flag media newest-first", () => {
  const markups = [
    {
      id: "m1",
      type: "flag",
      page: 0,
      subject: "Field Issue",
      author: "L. Rose",
      createdAt: 100,
      x: 10,
      y: 20,
      photos: [{ id: "p1", src: "data:image/jpeg;base64,AAAA", caption: "Beam weld", takenAt: 1000, width: 100, height: 80 }],
      audioNotes: [{ id: "a1", src: "data:audio/webm;base64,AAAA", mimeType: "audio/webm", durationSec: 4, recordedAt: 2000, label: "Walkthrough" }],
    },
  ] as unknown as Markup[];

  const flags: FlagRecord[] = [
    {
      id: "f1",
      title: "RFI-09",
      color: "#e53935",
      page: 3,
      action: { kind: "jumpPage", page: 3 },
      videos: [{ id: "v1", src: "data:video/webm;base64,AAAAAAAA", mimeType: "video/webm", durationSec: 8, recordedAt: 3000, label: "Ceiling clip" }],
    },
  ];

  const all = collectFieldMedia(markups, flags);
  assert.equal(all.length, 3);
  assert.deepEqual(all.map((x) => x.id), ["v1", "a1", "p1"]);
  assert.equal(filterFieldMedia(all, { kind: "photo" }).length, 1);
  assert.equal(filterFieldMedia(all, { page: 3 }).length, 1);
  assert.equal(filterFieldMedia(all, { query: "weld" })[0]?.ownerId, "m1");
});
