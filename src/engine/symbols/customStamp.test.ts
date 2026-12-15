import { test } from "node:test";
import assert from "node:assert/strict";
import { CustomToolSchema } from "../settings/schema.ts";
import { buildImageStampTool, buildTextStampTool, resolveStampPreviewTool } from "./customStamp.ts";
import type { ImageMarkup, RectangleMarkup, TextMarkup } from "../scene/markup.ts";

test("buildTextStampTool produces schema-valid group stamp with preserved tokens", () => {
  const tool = buildTextStampTool({
    name: "Field Verified",
    caption: "VERIFIED",
    body: "{user} · {date}",
    color: "#16a34a",
    border: "double",
    tintedFill: true,
    size: "md",
  });

  const parsed = CustomToolSchema.parse(tool);
  assert.equal(parsed.baseTool, "group");
  assert.equal(parsed.name, "Field Verified");
  assert.equal(tool.markups?.length, 4); // outer rect + inner rect + caption + body

  const outer = tool.markups![0] as RectangleMarkup;
  assert.equal(outer.fillColor, "#16a34a");
  assert.equal(outer.noStroke, false);

  const cap = tool.markups![2] as TextMarkup;
  const body = tool.markups![3] as TextMarkup;
  assert.equal(cap.content, "VERIFIED");
  assert.equal(body.content, "{user} · {date}");
  assert.ok(cap.y > body.y, "caption sits above body in Y-up canonical space");

  const preview = resolveStampPreviewTool(tool);
  const previewBody = preview.markups![3] as TextMarkup;
  assert.ok(!previewBody.content.includes("{date}"), "preview expands dynamic tokens");
});

test("buildTextStampTool supports single-line and borderless stamps", () => {
  const tool = buildTextStampTool({
    name: "",
    caption: "VOID",
    body: "",
    color: "#ef4a4a",
    border: "none",
    tintedFill: false,
    size: "sm",
  });
  assert.equal(tool.name, "VOID");
  assert.equal(tool.markups?.length, 2);
  const outer = tool.markups![0] as RectangleMarkup;
  assert.equal(outer.noStroke, true);
  assert.equal(outer.fillColor, null);
});

test("buildImageStampTool clamps width, preserves aspect ratio, and validates", () => {
  const tool = buildImageStampTool({
    name: "PE Seal",
    src: "data:image/png;base64,AAA",
    naturalWidth: 400,
    naturalHeight: 200,
    placedWidthPt: 160,
  });
  const parsed = CustomToolSchema.parse(tool);
  assert.equal(parsed.baseTool, "group");
  const img = tool.markups![0] as ImageMarkup;
  assert.equal(img.type, "image");
  assert.equal(img.width, 160);
  assert.equal(img.height, 80);

  const clamped = buildImageStampTool({
    name: "Wide",
    src: "data:image/png;base64,AAA",
    naturalWidth: 100,
    naturalHeight: 100,
    placedWidthPt: 999,
  });
  assert.equal((clamped.markups![0] as ImageMarkup).width, 400);
});
