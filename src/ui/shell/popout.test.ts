import { test } from "node:test";
import assert from "node:assert/strict";
import { base64ToBytes, bytesToBase64, isPopoutWindowLabel, popoutWindowTitle } from "./popout.ts";

test("isPopoutWindowLabel accepts only non-empty popout-* labels", () => {
  assert.equal(isPopoutWindowLabel("popout-1"), true);
  assert.equal(isPopoutWindowLabel("popout-42"), true);
  assert.equal(isPopoutWindowLabel("popout-"), false);
  assert.equal(isPopoutWindowLabel("main"), false);
  assert.equal(isPopoutWindowLabel("docusign-signing"), false);
  assert.equal(isPopoutWindowLabel(null), false);
  assert.equal(isPopoutWindowLabel(undefined), false);
});

test("popoutWindowTitle formats document names with a clean fallback", () => {
  assert.equal(popoutWindowTitle("A-101.pdf"), "A-101.pdf — Amalgative Redline");
  assert.equal(popoutWindowTitle("  "), "Amalgative Redline");
  assert.equal(popoutWindowTitle(null), "Amalgative Redline");
});

test("bytesToBase64 and base64ToBytes round-trip empty, binary, and large multi-chunk buffers", () => {
  assert.equal(bytesToBase64(new Uint8Array(0)), "");
  assert.deepEqual(base64ToBytes(""), new Uint8Array(0));

  const allBytes = new Uint8Array(256);
  for (let i = 0; i < 256; i++) allBytes[i] = i;
  const decodedSmall = base64ToBytes(bytesToBase64(allBytes));
  assert.deepEqual(decodedSmall, allBytes);

  const large = new Uint8Array(262_144);
  for (let i = 0; i < large.length; i++) large[i] = (i * 31) & 0xff;
  const decodedLarge = base64ToBytes(bytesToBase64(large));
  assert.equal(decodedLarge.length, large.length);
  assert.equal(Buffer.compare(Buffer.from(decodedLarge), Buffer.from(large)), 0);
});
