import assert from "node:assert/strict";
import { test } from "node:test";
import { updatePhotoInMarkup, type PhotoOwner } from "./markupPhotos";
import { createPhotoAnnotation, drawPhotoAnnotations, type PhotoAnnotation } from "./photoMarkup";

test("createPhotoAnnotation clamps normalized coordinates and defaults callout text", () => {
  const arrow = createPhotoAnnotation({
    kind: "arrow",
    color: "#e5484d",
    strokeWidth: 4,
    x1: -0.25,
    y1: 0.2,
    x2: 1.5,
    y2: 0.8,
  });
  assert.ok(arrow.id.length > 0);
  if (arrow.kind === "arrow") {
    assert.equal(arrow.x1, 0);
    assert.equal(arrow.y1, 0.2);
    assert.equal(arrow.x2, 1);
    assert.equal(arrow.y2, 0.8);
  }

  const callout = createPhotoAnnotation({
    kind: "callout",
    color: "#ffffff",
    strokeWidth: 2,
    x: 1.2,
    y: -0.1,
    text: "   ",
  });
  if (callout.kind === "callout") {
    assert.equal(callout.x, 1);
    assert.equal(callout.y, 0);
    assert.equal(callout.text, "Note");
  }
});

test("drawPhotoAnnotations renders arrow, rect, circle, freehand, and callout annotations", () => {
  const calls: string[] = [];
  const mockCtx = {
    strokeStyle: "",
    fillStyle: "",
    lineCap: "",
    lineJoin: "",
    lineWidth: 0,
    font: "",
    textBaseline: "",
    save: () => calls.push("save"),
    restore: () => calls.push("restore"),
    beginPath: () => calls.push("beginPath"),
    moveTo: () => calls.push("moveTo"),
    lineTo: () => calls.push("lineTo"),
    closePath: () => calls.push("closePath"),
    rect: () => calls.push("rect"),
    ellipse: () => calls.push("ellipse"),
    stroke: () => calls.push("stroke"),
    fill: () => calls.push("fill"),
    measureText: (t: string) => ({ width: t.length * 8 }),
    fillText: (t: string) => calls.push(`fillText:${t}`),
  } as unknown as CanvasRenderingContext2D;

  const list: PhotoAnnotation[] = [
    createPhotoAnnotation({ kind: "arrow", color: "#e5484d", strokeWidth: 3, x1: 0.1, y1: 0.1, x2: 0.5, y2: 0.5 }),
    createPhotoAnnotation({ kind: "rect", color: "#f59e0b", strokeWidth: 3, x1: 0.2, y1: 0.2, x2: 0.6, y2: 0.6 }),
    createPhotoAnnotation({ kind: "circle", color: "#10b981", strokeWidth: 2, x1: 0.3, y1: 0.3, x2: 0.7, y2: 0.7 }),
    createPhotoAnnotation({
      kind: "freehand",
      color: "#3b82f6",
      strokeWidth: 4,
      points: [
        { x: 0.1, y: 0.8 },
        { x: 0.2, y: 0.85 },
        { x: 0.35, y: 0.78 },
      ],
    }),
    createPhotoAnnotation({ kind: "callout", color: "#ffffff", strokeWidth: 2, x: 0.5, y: 0.4, text: "Missing seal" }),
  ];

  drawPhotoAnnotations(mockCtx, 800, 600, list);
  assert.ok(calls.includes("rect"));
  assert.ok(calls.includes("ellipse"));
  assert.ok(calls.includes("closePath"));
  assert.ok(calls.includes("stroke"));
  assert.ok(calls.includes("fill"));
  assert.ok(calls.includes("fillText:Missing seal"));
  assert.equal(calls.filter((c) => c === "save").length, 5);
  assert.equal(calls.filter((c) => c === "restore").length, 5);
});

test("updatePhotoInMarkup immutably replaces only the matching photo entry", () => {
  const original: PhotoOwner = {
    photos: [
      { id: "p1", src: "data:image/jpeg;base64,OLD1", takenAt: 100, width: 400, height: 300 },
      { id: "p2", src: "data:image/jpeg;base64,KEEP2", takenAt: 200, width: 400, height: 300 },
    ],
  };
  const updated = updatePhotoInMarkup(original, "p1", {
    src: "data:image/jpeg;base64,NEW1",
    caption: "Annotated",
  });
  assert.equal(original.photos?.[0]?.src, "data:image/jpeg;base64,OLD1");
  assert.equal(updated.photos?.[0]?.src, "data:image/jpeg;base64,NEW1");
  assert.equal(updated.photos?.[0]?.caption, "Annotated");
  assert.equal(updated.photos?.[1]?.src, "data:image/jpeg;base64,KEEP2");
});
