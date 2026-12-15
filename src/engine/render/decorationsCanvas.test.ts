import { test } from "node:test";
import assert from "node:assert/strict";
import { drawHeaderFooterCanvas, drawWatermarkCanvas } from "./decorationsCanvas.ts";
import { DEFAULT_HEADER_FOOTER, type HeaderCtx, type HeaderFooterConfig } from "../headers/headers.ts";
import { DEFAULT_WATERMARK, type WatermarkConfig } from "../watermark/watermark.ts";
import type { ViewportState } from "../viewport/ViewportTransform.ts";

interface DrawCall {
  text: string;
  x: number;
  y: number;
  align: CanvasTextAlign;
  baseline: CanvasTextBaseline;
  alpha: number;
  rotateRad: number;
}

function mockCtx() {
  const calls: DrawCall[] = [];
  let state = {
    font: "",
    fillStyle: "",
    textAlign: "left" as CanvasTextAlign,
    textBaseline: "alphabetic" as CanvasTextBaseline,
    globalAlpha: 1,
    rotateRad: 0,
  };
  const stack: (typeof state)[] = [];
  const ctx = {
    get font() { return state.font; },
    set font(v: string) { state.font = v; },
    get fillStyle() { return state.fillStyle; },
    set fillStyle(v: string | CanvasGradient | CanvasPattern) { state.fillStyle = String(v); },
    get textAlign() { return state.textAlign; },
    set textAlign(v: CanvasTextAlign) { state.textAlign = v; },
    get textBaseline() { return state.textBaseline; },
    set textBaseline(v: CanvasTextBaseline) { state.textBaseline = v; },
    get globalAlpha() { return state.globalAlpha; },
    set globalAlpha(v: number) { state.globalAlpha = v; },
    save() { stack.push({ ...state }); },
    restore() { state = stack.pop() ?? state; },
    beginPath() {},
    rect() {},
    clip() {},
    translate() {},
    rotate(rad: number) { state.rotateRad += rad; },
    fillText(text: string, x: number, y: number) {
      calls.push({
        text,
        x,
        y,
        align: state.textAlign,
        baseline: state.textBaseline,
        alpha: state.globalAlpha,
        rotateRad: state.rotateRad,
      });
    },
  } as unknown as CanvasRenderingContext2D;
  return { ctx, calls };
}

const VP: ViewportState = { scale: 2, offsetX: 10, offsetY: 20 };
const CTX: HeaderCtx = {
  page: 1,
  pageCount: 3,
  sheet: "A-2",
  file: "plan.pdf",
  date: "2026-12-15",
  time: "10:00",
  user: "User",
  title: "Rev",
};

test("drawHeaderFooterCanvas resolves tokens and draws non-empty header/footer slots", () => {
  const cfg: HeaderFooterConfig = {
    ...DEFAULT_HEADER_FOOTER,
    header: { left: "QA HEADER", center: "", right: "Sheet {sheet}" },
    footer: { left: "", center: "Page {page} of {pages}", right: "" },
    margin: 24,
    fontSize: 10,
  };
  const { ctx, calls } = mockCtx();
  drawHeaderFooterCanvas(ctx, cfg, CTX, VP, 612, 792);
  assert.equal(calls.length, 3);
  assert.deepEqual(
    calls.map((c) => c.text),
    ["QA HEADER", "Sheet A-2", "Page 2 of 3"],
  );
  assert.equal(calls[0]!.align, "left");
  assert.equal(calls[0]!.baseline, "top");
  assert.equal(calls[1]!.align, "right");
  assert.equal(calls[2]!.align, "center");
  assert.equal(calls[2]!.baseline, "alphabetic");

  // Respects page filter
  const restricted = mockCtx();
  drawHeaderFooterCanvas(restricted.ctx, { ...cfg, pages: [0] }, CTX, VP, 612, 792);
  assert.equal(restricted.calls.length, 0);
});

test("drawWatermarkCanvas draws centered rotated text with opacity and respects pages", () => {
  const cfg: WatermarkConfig = {
    ...DEFAULT_WATERMARK,
    text: "CONFIDENTIAL QA",
    rotation: 45,
    fontSize: 72,
    opacity: 0.25,
  };
  const { ctx, calls } = mockCtx();
  drawWatermarkCanvas(ctx, cfg, 1, VP, 612, 792);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.text, "CONFIDENTIAL QA");
  assert.equal(calls[0]!.x, 0);
  assert.equal(calls[0]!.y, 0);
  assert.equal(calls[0]!.alpha, 0.25);
  assert.ok(Math.abs(calls[0]!.rotateRad + (45 * Math.PI) / 180) < 1e-6);

  const empty = mockCtx();
  drawWatermarkCanvas(empty.ctx, { ...cfg, text: "   " }, 0, VP, 612, 792);
  assert.equal(empty.calls.length, 0);

  const otherPage = mockCtx();
  drawWatermarkCanvas(otherPage.ctx, { ...cfg, pages: [0] }, 1, VP, 612, 792);
  assert.equal(otherPage.calls.length, 0);
});
