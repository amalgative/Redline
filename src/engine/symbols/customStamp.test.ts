import { test } from "node:test";
import assert from "node:assert/strict";
import { CustomToolSchema } from "../settings/schema.ts";
import {
  STAMP_SHAPES,
  buildImageStampTool,
  buildTextStampTool,
  resolveStampPreviewTool,
} from "./customStamp.ts";
import type { ImageMarkup, PolygonMarkup, RectangleMarkup, TextMarkup } from "../scene/markup.ts";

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

test("buildTextStampTool supports all 9 geometric shapes and explicit background fill color/opacity", () => {
  const expectedType: Record<string, string> = {
    rectangle: "rectangle",
    square: "rectangle",
    circle: "ellipse",
    oval: "ellipse",
    triangle: "polygon",
    diamond: "polygon",
    hexagon: "polygon",
    octagon: "polygon",
    pill: "polygon",
  };

  for (const { value: shape } of STAMP_SHAPES) {
    const tool = buildTextStampTool({
      name: `Stamp ${shape}`,
      caption: "HOLD",
      body: "{date}",
      color: "#1e293b",
      border: "double",
      tintedFill: true,
      size: "md",
      shape,
      fillColor: "#fef08a",
      fillOpacity: 0.85,
    });
    const parsed = CustomToolSchema.parse(tool);
    assert.equal(parsed.baseTool, "group");
    assert.equal(tool.markups?.length, 4, `${shape} with double border + 2 lines has 4 markups`);
    const outer = tool.markups![0] as RectangleMarkup | PolygonMarkup;
    const inner = tool.markups![1] as RectangleMarkup | PolygonMarkup;
    assert.equal(outer.type, expectedType[shape]);
    assert.equal(inner.type, expectedType[shape]);
    assert.equal(outer.fillColor, "#fef08a");
    assert.equal(outer.fillOpacity, 0.85);
    assert.equal(inner.fillColor, null, `${shape} double-border inner ring stays transparent`);

    if (shape === "triangle") assert.equal((outer as PolygonMarkup).points.length, 3);
    if (shape === "diamond") assert.equal((outer as PolygonMarkup).points.length, 4);
    if (shape === "hexagon") assert.equal((outer as PolygonMarkup).points.length, 6);
    if (shape === "octagon") assert.equal((outer as PolygonMarkup).points.length, 8);
    if (shape === "pill") assert.ok((outer as PolygonMarkup).points.length >= 20);
  }

  const transparentCircle = buildTextStampTool({
    name: "Seal Circle",
    caption: "APPROVED",
    body: "",
    color: "#2563eb",
    border: "single",
    tintedFill: false,
    size: "lg",
    shape: "circle",
    fillColor: null,
  });
  assert.equal(transparentCircle.markups![0].fillColor, null);
  assert.equal(transparentCircle.markups![0].fillOpacity, 0);
});
