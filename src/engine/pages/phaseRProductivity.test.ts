import test from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import { cropRegion, inverseRotateCropRect, type PageCrop } from "./crop.ts";
import { normalizePdfSheets } from "../export/pageOps.ts";
import { buildSubmittalReviewStampTool } from "../symbols/submittalStamps.ts";
import { hasStampTokens, previewStampLabel, substituteStampTokens } from "../symbols/stampVars.ts";
import { snapPolarOrOrtho } from "../geometry/snap.ts";
import type { PageRotation } from "../../state/pageModelStore.ts";
import type { RectangleMarkup, TextMarkup } from "../scene/markup.ts";

test("inverseRotateCropRect round-trips with cropRegion for 0, 90, 180, and 270 degrees", () => {
  const pageW = 612;
  const pageH = 792;
  const orig: PageCrop = { x0: 72, y0: 120, x1: 280, y1: 420 };
  const rotations: PageRotation[] = [0, 90, 180, 270];
  for (const rot of rotations) {
    const reg = cropRegion(orig, pageW, pageH, rot);
    const dh = rot === 90 || rot === 270 ? pageW : pageH;
    const displayedYUp: PageCrop = {
      x0: reg.x,
      x1: reg.x + reg.w,
      y0: dh - reg.y - reg.h,
      y1: dh - reg.y,
    };
    const back = inverseRotateCropRect(displayedYUp, pageW, pageH, rot);
    assert.ok(Math.abs(back.x0 - orig.x0) < 1e-6, `rot=${rot} x0`);
    assert.ok(Math.abs(back.y0 - orig.y0) < 1e-6, `rot=${rot} y0`);
    assert.ok(Math.abs(back.x1 - orig.x1) < 1e-6, `rot=${rot} x1`);
    assert.ok(Math.abs(back.y1 - orig.y1) < 1e-6, `rot=${rot} y1`);
  }
});

test("normalizePdfSheets enlarges, shrinks, pads, handles blank pages, and preserves unselected pages", async () => {
  const src = await PDFDocument.create();
  src.addPage([200, 100]); // page 0: blank small landscape
  const p1 = src.addPage([1000, 500]); // page 1: non-blank large landscape
  p1.drawRectangle({ x: 10, y: 10, width: 200, height: 100 });
  const srcBytes = await src.save();

  // Fit all pages to 612x792
  const fittedBytes = await normalizePdfSheets(srcBytes, {
    targetWidthPt: 612,
    targetHeightPt: 792,
    mode: "fit",
  });
  const fitted = await PDFDocument.load(fittedBytes);
  assert.equal(fitted.getPageCount(), 2);
  assert.equal(Math.round(fitted.getPage(0).getSize().width), 612);
  assert.equal(Math.round(fitted.getPage(0).getSize().height), 792);
  assert.equal(Math.round(fitted.getPage(1).getSize().width), 612);
  assert.equal(Math.round(fitted.getPage(1).getSize().height), 792);

  // Force landscape & subset only page 0 with pad
  const subBytes = await normalizePdfSheets(srcBytes, {
    targetWidthPt: 612,
    targetHeightPt: 792,
    mode: "pad",
    forceLandscape: true,
    pages: [0],
  });
  const sub = await PDFDocument.load(subBytes);
  assert.equal(Math.round(sub.getPage(0).getSize().width), 792);
  assert.equal(Math.round(sub.getPage(0).getSize().height), 612);
  assert.equal(Math.round(sub.getPage(1).getSize().width), 1000);
  assert.equal(Math.round(sub.getPage(1).getSize().height), 500);
});

test("buildSubmittalReviewStampTool emits valid RectangleMarkup and TextMarkup children", () => {
  const tool = buildSubmittalReviewStampTool({
    companyName: "Acme Engineering",
    action: "approved-as-noted",
    specSection: "23 05 00",
    submittalNo: "S-04",
  });
  assert.equal(tool.baseTool, "group");
  assert.ok(tool.markups && tool.markups.length >= 2);
  const outer = tool.markups[0] as RectangleMarkup;
  const text = tool.markups[tool.markups.length - 1] as TextMarkup;
  assert.equal(outer.type, "rectangle");
  assert.equal(typeof outer.x, "number");
  assert.equal(typeof outer.width, "number");
  assert.equal(typeof outer.strokeColor, "string");
  assert.equal(text.type, "text");
  assert.equal(typeof text.content, "string");
  assert.ok(text.content.includes("ACME ENGINEERING"));
  assert.ok(text.content.includes("[X] Approved as Noted"));
  assert.ok(text.content.includes("23 05 00"));
});

test("stampVars resolves {field:<id>} and {prompt:<Label>} tokens", () => {
  const tpl = "Submittal {field:sub_no} · Reviewer {prompt:Reviewer Name}";
  assert.equal(hasStampTokens(tpl), true);
  assert.equal(previewStampLabel(tpl), "Submittal [sub_no] · Reviewer [Reviewer Name]");
  const out = substituteStampTokens(tpl, { docId: null, page: 0 }, undefined, {
    sub_no: "S-12",
    "Reviewer Name": "J. Doe",
  });
  assert.equal(out, "Submittal S-12 · Reviewer J. Doe");
});

test("snapPolarOrOrtho snaps to 90° in ortho mode and increment multiples in polar mode", () => {
  const anchor = { x: 0, y: 0 };
  const nearEast = { x: 100, y: 12 }; // ~6.8°
  const ortho = snapPolarOrOrtho(nearEast, anchor, { ortho: true, polar: false, incrementDeg: 45 });
  assert.equal(ortho.snapped, true);
  assert.equal(ortho.angleDeg, 0);
  assert.ok(Math.abs(ortho.point.y) < 1e-6);
  assert.ok(ortho.guide);

  const near45 = { x: 70, y: 74 }; // ~46.6°
  const polar45 = snapPolarOrOrtho(near45, anchor, { ortho: false, polar: true, incrementDeg: 45 });
  assert.equal(polar45.snapped, true);
  assert.equal(polar45.angleDeg, 45);
  assert.ok(Math.abs(polar45.point.x - polar45.point.y) < 1e-6);

  const offRay = { x: 100, y: 40 }; // ~21.8° (outside 45° ± 6°)
  const miss = snapPolarOrOrtho(offRay, anchor, { ortho: false, polar: true, incrementDeg: 45 });
  assert.equal(miss.snapped, false);

  const polar15 = snapPolarOrOrtho({ x: 96, y: 26 }, anchor, { ortho: false, polar: true, incrementDeg: 15 });
  assert.equal(polar15.snapped, true);
  assert.equal(polar15.angleDeg, 15);
});
