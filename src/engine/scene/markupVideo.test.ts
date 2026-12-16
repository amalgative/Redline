import test from "node:test";
import assert from "node:assert/strict";
import type { MarkupVideo } from "./markup.ts";
import {
  addVideoToMarkup,
  formatVideoDuration,
  removeVideoFromMarkup,
  updateVideoLabel,
  videoBlobToDataUrl,
} from "./markupVideo.ts";

test("video attachment helpers add, rename, and remove videos cleanly", () => {
  const clip: MarkupVideo = {
    id: "v1",
    src: "data:video/webm;base64,AA==",
    mimeType: "video/webm",
    durationSec: 12,
    recordedAt: 1000,
    width: 640,
    height: 360,
  };
  let owner: { videos?: MarkupVideo[] } = {};
  owner = addVideoToMarkup(owner, clip);
  assert.equal(owner.videos?.length, 1);

  owner = updateVideoLabel(owner, "v1", "  North wall leak  ");
  assert.equal(owner.videos?.[0]?.label, "North wall leak");

  owner = updateVideoLabel(owner, "v1", "   ");
  assert.equal(owner.videos?.[0]?.label, undefined);

  owner = removeVideoFromMarkup(owner, "v1");
  assert.equal(owner.videos, undefined);
});

test("formatVideoDuration formats mm:ss and videoBlobToDataUrl enforces 10 MB limit", async () => {
  assert.equal(formatVideoDuration(0), "0:00");
  assert.equal(formatVideoDuration(75), "1:15");
  const big = new Blob([new Uint8Array(10 * 1024 * 1024 + 1)], { type: "video/webm" });
  await assert.rejects(() => videoBlobToDataUrl(big, 5), /10 MB/);
});
