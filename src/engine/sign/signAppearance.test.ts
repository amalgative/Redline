import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_APPEARANCE,
  appearanceLines,
  buildDigitalSignatureLayout,
  computeAppearanceRegions,
  formatDisplayDate,
  previewCanvasSize,
  splitDisplayNameLines,
} from "./signAppearance.ts";

test("appearanceLines respects field and label toggles", () => {
  const lines = appearanceLines({
    draft: DEFAULT_APPEARANCE,
    signerName: "Ada Lovelace",
    dateText: "2026-12-13 12:00:00 UTC",
    reason: "Issued for Construction",
    location: "Portland, OR",
  });
  assert.deepEqual(lines, [
    { bold: true, text: "Ada Lovelace" },
    { bold: false, text: "Date: 2026-12-13 12:00:00 UTC" },
    { bold: false, text: "Reason: Issued for Construction" },
    { bold: false, text: "Location: Portland, OR" },
  ]);

  const noLabels = appearanceLines({
    draft: { ...DEFAULT_APPEARANCE, showLabels: false, showReason: false },
    signerName: "Ada Lovelace",
    dateText: "2026-12-13 12:00:00 UTC",
    reason: "Issued for Construction",
    location: "Portland, OR",
  });
  assert.deepEqual(noLabels, [
    { bold: true, text: "Ada Lovelace" },
    { bold: false, text: "2026-12-13 12:00:00 UTC" },
    { bold: false, text: "Portland, OR" },
  ]);
});

test("computeAppearanceRegions splits left, top, background, and graphic-only cleanly", () => {
  const left = computeAppearanceRegions({
    width: 240,
    height: 80,
    hasGraphic: true,
    hasText: true,
    layout: "left",
  });
  assert.ok(left.imgBox && left.textBox);
  assert.ok(left.imgBox.x + left.imgBox.w < left.textBox.x);

  const top = computeAppearanceRegions({
    width: 240,
    height: 120,
    hasGraphic: true,
    hasText: true,
    layout: "top",
  });
  assert.ok(top.imgBox && top.textBox);
  assert.ok(top.imgBox.y + top.imgBox.h < top.textBox.y);

  const only = computeAppearanceRegions({
    width: 240,
    height: 80,
    hasGraphic: true,
    hasText: true,
    layout: "only",
  });
  assert.ok(only.imgBox);
  assert.equal(only.textBox, null);

  const bg = computeAppearanceRegions({
    width: 240,
    height: 80,
    hasGraphic: true,
    hasText: true,
    layout: "background",
  });
  assert.deepEqual(bg.imgBox, bg.textBox);
});

test("previewCanvasSize preserves aspect ratio within bounded preview box", () => {
  assert.deepEqual(previewCanvasSize(0, 0), { width: 360, height: 112 });
  assert.deepEqual(previewCanvasSize(240, 80), { width: 360, height: 120 });
  assert.deepEqual(previewCanvasSize(120, 120), { width: 180, height: 180 });
  const tall = previewCanvasSize(80, 160);
  assert.equal(tall.height, 180);
  assert.equal(tall.width, 140); // clamped to minimum width 140
});

test("formatDisplayDate formats deterministic UTC strings when utc:true and local date+time by default", () => {
  const sample = new Date("2026-12-13T05:06:07Z");
  assert.equal(formatDisplayDate(sample, { utc: true }), "2026-12-13 05:06:07 UTC");
  assert.match(formatDisplayDate(sample), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} (UTC|[+-]\d{2}:\d{2})$/);
});

test("buildDigitalSignatureLayout places Digital ID on left and Date/Time details beside it on right", () => {
  const layout = buildDigitalSignatureLayout({
    width: 240,
    height: 80,
    draft: DEFAULT_APPEARANCE,
    signerName: "Ada Lovelace, PE",
    dateText: "2026-12-15 13:44:09 -08:00",
    reason: "Issued for Construction",
    location: "Portland, OR",
    hasGraphic: false,
  });
  assert.ok(layout.leftNameBox, "left Digital ID column should exist");
  assert.ok(layout.dividerX !== null, "divider should separate Digital ID and details");
  assert.ok(layout.textBox, "right details column should exist");
  assert.ok(layout.leftNameBox.x + layout.leftNameBox.w < layout.textBox.x);
  assert.equal(layout.lines[0].text, "Digitally signed by Ada Lovelace, PE");
  assert.equal(layout.lines[1].text, "Date: 2026-12-15 13:44:09 -08:00");
  assert.deepEqual(splitDisplayNameLines("Ada Lovelace, PE"), ["Ada Lovelace, PE"]);
  assert.deepEqual(splitDisplayNameLines("Dr. Alexandria Lovelace, PE"), ["Dr. Alexandria", "Lovelace, PE"]);
});
