import test from "node:test";
import assert from "node:assert/strict";
import type { MarkupAudio } from "./markup";
import {
  MAX_VOICE_NOTE_BYTES,
  addAudioToMarkup,
  blobToDataUrl,
  formatAudioDuration,
  pickSupportedAudioMime,
  removeAudioFromMarkup,
  updateAudioLabel,
} from "./markupAudio";

function clip(id: string, durationSec = 5): MarkupAudio {
  return {
    id,
    src: "data:audio/webm;base64,AAAA",
    mimeType: "audio/webm",
    durationSec,
    recordedAt: 1_700_000_000_000,
  };
}

test("addAudioToMarkup, updateAudioLabel, and removeAudioFromMarkup manage audioNotes cleanly", () => {
  const base: { id: string; audioNotes?: MarkupAudio[] } = { id: "m1" };
  const c1 = clip("a1", 12);
  const c2 = clip("a2", 75);

  const afterAdd = addAudioToMarkup(addAudioToMarkup(base, c1), c2);
  assert.equal(afterAdd.audioNotes?.length, 2);

  const renamed = updateAudioLabel(afterAdd, "a1", "  West elevation crack  ");
  assert.equal(renamed.audioNotes?.[0]?.label, "West elevation crack");

  const clearedLabel = updateAudioLabel(renamed, "a1", "   ");
  assert.equal("label" in clearedLabel.audioNotes![0]!, false);

  const afterOneRemove = removeAudioFromMarkup(clearedLabel, "a1");
  assert.equal(afterOneRemove.audioNotes?.length, 1);

  const afterAllRemove = removeAudioFromMarkup(afterOneRemove, "a2");
  assert.equal("audioNotes" in afterAllRemove, false);
});

test("formatAudioDuration formats seconds as m:ss", () => {
  assert.equal(formatAudioDuration(0), "0:00");
  assert.equal(formatAudioDuration(4.4), "0:04");
  assert.equal(formatAudioDuration(65), "1:05");
  assert.equal(formatAudioDuration(-3), "0:00");
});

test("pickSupportedAudioMime and blobToDataUrl handle environment cleanly and enforce 2MB cap", async () => {
  const mime = pickSupportedAudioMime();
  assert.equal(typeof mime, "string");
  const oversized = new Blob([new Uint8Array(MAX_VOICE_NOTE_BYTES + 1)], { type: "audio/webm" });
  await assert.rejects(() => blobToDataUrl(oversized, 10), /2 MB/);
});
