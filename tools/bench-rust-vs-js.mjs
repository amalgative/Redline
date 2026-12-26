#!/usr/bin/env node
/**
 * Repeatable benchmark comparing pure-TS compute engines against Rust `--release`
 * equivalents (`prepress.rs`, `compare.rs`, `visual_match.rs`).
 *
 * Usage:
 *   node --import tsx tools/bench-rust-vs-js.mjs
 */
import { performance } from "node:perf_hooks";
import { spawnSync } from "node:child_process";
import {
  analyzeInkCoverage,
  analyzeTrapAndKnockoutRisks,
  renderPlatePreviewRgba,
  renderTacHeatmapOverlayRgba,
} from "../src/engine/print/inkCoverage.ts";
import { diffRasters } from "../src/engine/compare/pixelDiff.ts";
import { matchTemplate } from "../src/engine/search/visualMatch.ts";
import { calculateSkewAngle, rotateBilinear } from "../src/engine/ocr/deskew.ts";
import { removeSpeckles } from "../src/engine/ocr/despeckle.ts";
import { readFileSync } from "node:fs";
import { dynamicFill } from "../src/engine/measure/dynamicFill.ts";
import { extractIfcMeshes } from "../src/engine/model3d/ifcGeometry.ts";

function makeRgba(w, h) {
  const buf = new Uint8ClampedArray(w * h * 4).fill(255);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const off = (y * w + x) * 4;
      if ((Math.floor(x / 40) + Math.floor(y / 40)) % 2 === 0) {
        buf[off] = (x * 7) % 256;
        buf[off + 1] = (y * 5) % 256;
        buf[off + 2] = ((x + y) * 3) % 256;
        buf[off + 3] = 255;
      }
    }
  }
  return buf;
}

function makeDiffSheets(w, h) {
  const a = new Float32Array(w * h).fill(255);
  const b = new Float32Array(w * h).fill(255);
  for (let y = 100; y < h - 100; y += 60) {
    for (let x = 80; x < w - 80; x++) {
      a[y * w + x] = 0;
      b[y * w + x] = 0;
    }
  }
  for (let y = 200; y < 260; y++) {
    for (let x = 300; x < 380; x++) a[y * w + x] = 0;
  }
  for (let y = 420; y < 490; y++) {
    for (let x = 650; x < 740; x++) b[y * w + x] = 0;
  }
  return [
    { data: a, width: w, height: h },
    { data: b, width: w, height: h },
  ];
}

function drawCross(img, ox, oy) {
  for (let i = 3; i < 21; i++) {
    img.data[(oy + 12) * img.width + (ox + i)] = 0;
    img.data[(oy + i) * img.width + (ox + 12)] = 0;
  }
}

function timeMs(iters, fn) {
  fn(); // warmup
  const t0 = performance.now();
  let sink = 0;
  for (let i = 0; i < iters; i++) {
    const res = fn();
    if (res && typeof res === "object") sink += res.length ?? res.regions?.length ?? res.sampleCount ?? res.sampledEdges ?? 0;
  }
  if (sink < 0) console.log(sink);
  return (performance.now() - t0) / iters;
}

const pw = 1200;
const ph = 900;
const rgba = makeRgba(pw, ph);
const plates = { c: true, m: true, y: true, k: true };
const [a, b] = makeDiffSheets(pw, ph);
const sheet = { data: new Float32Array(800 * 600).fill(255), width: 800, height: 600 };
const tpl = { data: new Float32Array(24 * 24).fill(255), width: 24, height: 24 };
drawCross(tpl, 0, 0);
for (let row = 0; row < 3; row++) {
  for (let col = 0; col < 4; col++) {
    drawCross(sheet, 60 + col * 180, 60 + row * 170);
  }
}

const jsResults = {
  prepress_analyze_ink: timeMs(10, () => analyzeInkCoverage(rgba, pw, ph, 300, 16000)),
  prepress_analyze_trap: timeMs(5, () => analyzeTrapAndKnockoutRisks(rgba, pw, ph, 85)),
  prepress_render_plates: timeMs(10, () =>
    renderPlatePreviewRgba(rgba, pw, ph, { plates, overprint: true, highlightTacLimit: 300 }),
  ),
  prepress_render_tac_heatmap: timeMs(10, () => renderTacHeatmapOverlayRgba(rgba, pw, ph, 300)),
  compare_diff_rasters: timeMs(5, () =>
    diffRasters(a, b, {
      inkThreshold: 128,
      tolerance: 2,
      cell: 16,
      gap: 24,
      minPixels: 8,
      maxShift: 16,
      maxRegions: 500,
    }),
  ),
  visual_match_template: timeMs(5, () =>
    matchTemplate(sheet, tpl, {
      sensitivity: 0.85,
      rotations: false,
      coarse: 4,
      limit: 500,
      maxCandidates: 2000,
    }),
  ),
};

const ow = 640;
const oh = 480;
const scan = new Uint8ClampedArray(ow * oh * 4).fill(255);
for (let line = 0; line < 8; line++) {
  const yMid = 50 + line * 52;
  const slope = Math.tan((3.5 * Math.PI) / 180);
  for (let x = 20; x < ow - 20; x++) {
    const y = Math.round(yMid + (x - ow / 2) * slope);
    if (y >= 0 && y < oh) {
      const o = (y * ow + x) * 4;
      scan[o] = scan[o + 1] = scan[o + 2] = 0;
    }
  }
}
for (let i = 0; i < ow * oh; i += 997) {
  const o = i * 4;
  scan[o] = scan[o + 1] = scan[o + 2] = 0;
}
const scanBmp = { data: scan, width: ow, height: oh };

const roomData = new Float32Array(pw * ph).fill(255);
for (let x = 200; x <= 1000; x++) {
  roomData[180 * pw + x] = 0;
  roomData[720 * pw + x] = 0;
}
for (let y = 180; y <= 720; y++) {
  roomData[y * pw + 200] = 0;
  roomData[y * pw + 1000] = 0;
}
const roomGray = { data: roomData, width: pw, height: ph };

jsResults.ocr_detect_skew = timeMs(3, () => calculateSkewAngle(scanBmp));
jsResults.ocr_deskew = timeMs(5, () => rotateBilinear(scanBmp, -3.5));
jsResults.ocr_despeckle = timeMs(5, () => removeSpeckles(scanBmp, 1, 128));
jsResults.dynamic_fill = timeMs(5, () =>
  dynamicFill(roomGray, { x: 600, y: 450 }, { gapClose: 2, simplify: 1.5, maxFraction: 0.6, minPixels: 64 }),
);
const ifcBytes = new Uint8Array(readFileSync("fixtures/model-building.ifc"));
jsResults.ifc_extract_meshes = timeMs(20, () => extractIfcMeshes(ifcBytes));

const skipRust = process.argv.includes("--js-only");
const rustResults = {};
if (!skipRust) {
  const proc = spawnSync(
    "distrobox",
    [
      "enter",
      "editor-build",
      "--",
      "cargo",
      "test",
      "--release",
      "--manifest-path",
      "src-tauri/Cargo.toml",
      "--lib",
      "bench::bench_rust_compute",
      "--",
      "--ignored",
      "--nocapture",
    ],
    { encoding: "utf8" },
  );
  if (proc.status !== 0) {
    console.error("Rust benchmark failed:\n", proc.stderr || proc.stdout);
  } else {
    for (const line of (proc.stdout || "").split(/\r?\n/)) {
      const m = /^BENCH\s+(\S+)\s+([0-9.]+)/.exec(line.trim());
      if (m) rustResults[m[1]] = Number(m[2]);
    }
  }
}

console.log("Benchmark                       JS (ms)   Rust --release (ms)   Speedup");
console.log("-----------------------------------------------------------------------");
for (const [k, jsMs] of Object.entries(jsResults)) {
  const rsMs = rustResults[k];
  const rsStr = rsMs !== undefined ? rsMs.toFixed(3).padStart(19) : "n/a".padStart(19);
  const spdStr = rsMs !== undefined && rsMs > 0 ? `${(jsMs / rsMs).toFixed(2)}x`.padStart(10) : "n/a".padStart(10);
  console.log(`${k.padEnd(30)} ${jsMs.toFixed(3).padStart(8)} ${rsStr} ${spdStr}`);
}
