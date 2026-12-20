/**
 * Pure PDF vector path listing and content-stream editing (`Edit ▸ PDF Content ▸ Edit Vectors`).
 *
 * Parses top-level page content streams to list stroked/filled vector path objects
 * in canonical (Y-up, CropBox-relative) page coordinates, and supports translating,
 * recoloring (stroke/fill/line width), and deleting vector paths cleanly inside
 * graphics-state wrappers (`q ... Q`) without rasterizing the sheet.
 */

import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFRef,
  decodePDFRawStream,
} from "pdf-lib";
import { operations, tokenize, type Operation } from "../redaction/contentTokens";
import { IDENTITY, multiply, type Matrix } from "../redaction/textWalker";
import {
  canonicalToUser,
  invertMatrix,
  mapRect,
  normalizeQuarter,
  userToCanonical,
  type PdfBox,
} from "../export/pageTransform";
import { storeStream } from "./pageText";

export interface PageVectorBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface PageVectorObject {
  id: string;
  page: number;
  /** `null` for top-level page content stream; indirect ref string (e.g. `"12 0 R"`) for Form XObjects. */
  form: string | null;
  /** True when the containing Form XObject is reused more than once (read-only safety). */
  shared?: boolean;
  /** First byte offset of the path's construction operators inside its owning content stream. */
  opStart: number;
  /** Byte offset immediately after the path's terminating paint operator. */
  opEnd: number;
  paintOp: string;
  /** Canonical Y-up CropBox-relative bounding box. */
  box: PageVectorBox;
  /** Active CTM (stream-local composed with Form XObject `toPage`) before the first operator of this path. */
  ctm: Matrix;
  strokeHex?: string;
  fillHex?: string;
  hasStroke: boolean;
  hasFill: boolean;
  lineWidth: number;
  opacity?: number;
  dashPattern?: number[];
  segmentCount: number;
}

export interface TransformVectorOptions {
  /** Translation in canonical Y-up page points. */
  dxPt?: number;
  dyPt?: number;
  /** Resize target box in canonical Y-up page points. */
  nextBox?: PageVectorBox;
  strokeHex?: string;
  fillHex?: string;
  lineWidth?: number;
  opacity?: number;
  dashPattern?: number[];
}

export type VectorAlignMode = "left" | "centerH" | "right" | "top" | "centerV" | "bottom";
export type VectorDistributeAxis = "h" | "v";

/** Compute per-vector translation deltas to align a group of vectors to their shared bounds. */
export function computeAlignDeltas(
  vectors: readonly PageVectorObject[],
  mode: VectorAlignMode,
): Map<string, { dx: number; dy: number }> {
  const out = new Map<string, { dx: number; dy: number }>();
  if (vectors.length < 2) return out;
  const minX = Math.min(...vectors.map((v) => v.box.minX));
  const maxX = Math.max(...vectors.map((v) => v.box.maxX));
  const midX = (minX + maxX) / 2;
  const minY = Math.min(...vectors.map((v) => v.box.minY));
  const maxY = Math.max(...vectors.map((v) => v.box.maxY));
  const midY = (minY + maxY) / 2;

  for (const v of vectors) {
    let dx = 0;
    let dy = 0;
    if (mode === "left") dx = minX - v.box.minX;
    else if (mode === "right") dx = maxX - v.box.maxX;
    else if (mode === "centerH") dx = midX - (v.box.minX + v.box.maxX) / 2;
    else if (mode === "bottom") dy = minY - v.box.minY;
    else if (mode === "top") dy = maxY - v.box.maxY;
    else if (mode === "centerV") dy = midY - (v.box.minY + v.box.maxY) / 2;
    if (Math.abs(dx) > 0.05 || Math.abs(dy) > 0.05) {
      out.set(v.id, { dx, dy });
    }
  }
  return out;
}

/** Compute per-vector translation deltas to evenly distribute centers along H or V axis. */
export function computeDistributeDeltas(
  vectors: readonly PageVectorObject[],
  axis: VectorDistributeAxis,
): Map<string, { dx: number; dy: number }> {
  const out = new Map<string, { dx: number; dy: number }>();
  if (vectors.length < 3) return out;
  const sorted = [...vectors].sort((a, b) => {
    const ca = axis === "h" ? (a.box.minX + a.box.maxX) / 2 : (a.box.minY + a.box.maxY) / 2;
    const cb = axis === "h" ? (b.box.minX + b.box.maxX) / 2 : (b.box.minY + b.box.maxY) / 2;
    return ca - cb;
  });
  const first = sorted[0]!;
  const last = sorted[sorted.length - 1]!;
  const start = axis === "h" ? (first.box.minX + first.box.maxX) / 2 : (first.box.minY + first.box.maxY) / 2;
  const end = axis === "h" ? (last.box.minX + last.box.maxX) / 2 : (last.box.minY + last.box.maxY) / 2;
  const step = (end - start) / (sorted.length - 1);
  for (let i = 1; i < sorted.length - 1; i++) {
    const v = sorted[i]!;
    const cur = axis === "h" ? (v.box.minX + v.box.maxX) / 2 : (v.box.minY + v.box.maxY) / 2;
    const delta = start + step * i - cur;
    if (Math.abs(delta) > 0.05) {
      out.set(v.id, axis === "h" ? { dx: delta, dy: 0 } : { dx: 0, dy: delta });
    }
  }
  return out;
}

const PAINT_INFO: Record<string, { stroke: boolean; fill: boolean }> = {
  S: { stroke: true, fill: false },
  s: { stroke: true, fill: false },
  f: { stroke: false, fill: true },
  F: { stroke: false, fill: true },
  "f*": { stroke: false, fill: true },
  B: { stroke: true, fill: true },
  "B*": { stroke: true, fill: true },
  b: { stroke: true, fill: true },
  "b*": { stroke: true, fill: true },
};

const CONSTRUCT_OPS = new Set(["m", "l", "c", "v", "y", "re", "h"]);
const CLIP_OPS = new Set(["W", "W*"]);

const enc = new TextEncoder();

function boxOf(page: ReturnType<PDFDocument["getPage"]>): PdfBox {
  const b = page.getCropBox() ?? page.getMediaBox();
  return { x0: b.x, y0: b.y, x1: b.x + b.width, y1: b.y + b.height };
}

function pageContentBytes(doc: PDFDocument, page: ReturnType<PDFDocument["getPage"]>): Uint8Array {
  const parts: Uint8Array[] = [];
  const push = (o: unknown) => {
    const v = doc.context.lookup(o as PDFRef);
    if (v instanceof PDFRawStream) parts.push(decodePDFRawStream(v).decode());
    else if (v instanceof PDFArray) {
      for (let i = 0; i < v.size(); i++) push(v.get(i));
    }
  };
  push(page.node.get(PDFName.of("Contents")));
  if (parts.length <= 1) return parts[0] ?? new Uint8Array(0);
  const total = parts.reduce((n, p) => n + p.length, 0) + (parts.length - 1);
  const out = new Uint8Array(total);
  let off = 0;
  parts.forEach((p, idx) => {
    out.set(p, off);
    off += p.length;
    if (idx < parts.length - 1) out[off++] = 0x0a;
  });
  return out;
}

function numVal(v: unknown, fallback = 0): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function rgbToHex(r: number, g: number, b: number): string {
  const byte = (x: number) => Math.round(clamp01(x) * 255).toString(16).padStart(2, "0");
  return `#${byte(r)}${byte(g)}${byte(b)}`;
}

function hexToRgbTuple(hex: string | undefined): [number, number, number] | null {
  if (!hex) return null;
  const clean = hex.trim().replace(/^#/, "");
  if (!/^[0-9a-f]{6}$/i.test(clean)) return null;
  return [
    parseInt(clean.slice(0, 2), 16) / 255,
    parseInt(clean.slice(2, 4), 16) / 255,
    parseInt(clean.slice(4, 6), 16) / 255,
  ];
}

function fmtNum(v: number): string {
  if (!Number.isFinite(v)) return "0";
  const rounded = Math.abs(v) < 1e-6 ? 0 : Math.round(v * 10000) / 10000;
  return String(rounded);
}

function opFirstByte(op: Operation): number {
  const tok = op.tokens.find((t) => t.kind !== "space" && t.kind !== "comment");
  return tok ? tok.start : op.tokens[0]?.start ?? 0;
}

function opLastByte(op: Operation): number {
  const tok = op.tokens.find((t) => t.kind === "op") ?? op.tokens[op.tokens.length - 1];
  return tok ? tok.end : 0;
}

function applyM(m: Matrix, x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

interface GState {
  ctm: Matrix;
  lineWidth: number;
  strokeHex: string;
  fillHex: string;
  strokeAlpha: number;
  fillAlpha: number;
  dashPattern: number[];
}

function parseFormRef(doc: PDFDocument, key: string): PDFRef | null {
  const m = /^(\d+)\s+(\d+)\s+R$/.exec(key);
  if (!m) return null;
  const ref = PDFRef.of(Number(m[1]), Number(m[2]));
  const obj = doc.context.lookup(ref);
  return obj instanceof PDFRawStream ? ref : null;
}

function formUseCounts(doc: PDFDocument): Map<string, number> {
  const counts = new Map<string, number>();
  const walk = (bytes: Uint8Array, resources: PDFDict | undefined, visited: Set<string>) => {
    const ops = operations(tokenize(bytes));
    const xobjs = resources?.lookupMaybe(PDFName.of("XObject"), PDFDict);
    for (const o of ops) {
      if (o.op !== "Do") continue;
      const name = o.operands.find((t) => t.kind === "name")?.value as string | undefined;
      if (!name) continue;
      const ref = xobjs?.get(PDFName.of(name));
      if (!(ref instanceof PDFRef)) continue;
      const obj = doc.context.lookup(ref);
      if (!(obj instanceof PDFRawStream)) continue;
      if (obj.dict.get(PDFName.of("Subtype"))?.toString() !== "/Form") continue;
      const key = ref.toString();
      counts.set(key, (counts.get(key) ?? 0) + 1);
      if (!visited.has(key)) {
        const next = new Set(visited);
        next.add(key);
        const fRes = obj.dict.lookupMaybe(PDFName.of("Resources"), PDFDict) ?? resources;
        walk(decodePDFRawStream(obj).decode(), fRes, next);
      }
    }
  };
  for (let p = 0; p < doc.getPageCount(); p++) {
    const page = doc.getPage(p);
    walk(pageContentBytes(doc, page), page.node.Resources(), new Set());
  }
  return counts;
}

function readExtGStateAlpha(resources: PDFDict | undefined, name: string): { ca?: number; CA?: number } {
  const gsDict = resources?.lookupMaybe(PDFName.of("ExtGState"), PDFDict);
  const entry = gsDict?.lookupMaybe(PDFName.of(name), PDFDict);
  if (!entry) return {};
  const ca = entry.lookupMaybe(PDFName.of("ca"), PDFNumber)?.asNumber();
  const CA = entry.lookupMaybe(PDFName.of("CA"), PDFNumber)?.asNumber();
  return { ca, CA };
}

function scanVectorsInDoc(doc: PDFDocument, pageIndex: number): PageVectorObject[] {
  if (pageIndex < 0 || pageIndex >= doc.getPageCount()) return [];
  const page = doc.getPage(pageIndex);
  const box = boxOf(page);
  const rot = normalizeQuarter(page.getRotation().angle);
  const toCanonical = userToCanonical(box, rot);
  const formCounts = formUseCounts(doc);

  const out: PageVectorObject[] = [];
  const queue: {
    form: string | null;
    bytes: Uint8Array;
    resources: PDFDict | undefined;
    toPage: Matrix;
    shared: boolean;
  }[] = [{
    form: null,
    bytes: pageContentBytes(doc, page),
    resources: page.node.Resources(),
    toPage: IDENTITY,
    shared: false,
  }];
  const seenForms = new Set<string>();

  while (queue.length > 0) {
    const streamItem = queue.shift()!;
    if (streamItem.bytes.length === 0) continue;
    const ops = operations(tokenize(streamItem.bytes));
    const xobjects = streamItem.resources?.lookupMaybe(PDFName.of("XObject"), PDFDict);

    const stack: GState[] = [];
    let gs: GState = {
      ctm: streamItem.toPage,
      lineWidth: 1,
      strokeHex: "#000000",
      fillHex: "#000000",
      strokeAlpha: 1,
      fillAlpha: 1,
      dashPattern: [],
    };

    let pathStart: number | null = null;
    let pathCtm: Matrix = streamItem.toPage;
    let pathStrokeHex = gs.strokeHex;
    let pathFillHex = gs.fillHex;
    let pathStrokeAlpha = gs.strokeAlpha;
    let pathFillAlpha = gs.fillAlpha;
    let pathDash: number[] = gs.dashPattern;
    let pathLineWidth = gs.lineWidth;
    let clipped = false;
    let pts: [number, number][] = [];
    let segCount = 0;

    const resetPath = () => {
      pathStart = null;
      clipped = false;
      pts = [];
      segCount = 0;
    };

    const addPt = (x: number, y: number) => {
      pts.push(applyM(gs.ctm, x, y));
    };

    for (let i = 0; i < ops.length; i++) {
      const o = ops[i]!;
      if (o.op === "q") {
        stack.push({ ...gs, dashPattern: [...gs.dashPattern] });
        continue;
      }
      if (o.op === "Q") {
        gs = stack.pop() ?? {
          ctm: streamItem.toPage,
          lineWidth: 1,
          strokeHex: "#000000",
          fillHex: "#000000",
          strokeAlpha: 1,
          fillAlpha: 1,
          dashPattern: [],
        };
        continue;
      }
      if (o.op === "cm" && o.operands.length >= 6) {
        const m: Matrix = [
          numVal(o.operands[0]?.value, 1),
          numVal(o.operands[1]?.value, 0),
          numVal(o.operands[2]?.value, 0),
          numVal(o.operands[3]?.value, 1),
          numVal(o.operands[4]?.value, 0),
          numVal(o.operands[5]?.value, 0),
        ];
        gs.ctm = multiply(m, gs.ctm);
        continue;
      }
      if (o.op === "w" && o.operands.length >= 1) {
        gs.lineWidth = Math.max(0, numVal(o.operands[0]?.value, gs.lineWidth));
        continue;
      }
      if (o.op === "d" && o.tokens.length >= 2) {
        const start = opFirstByte(o);
        const end = opLastByte(o);
        const text = new TextDecoder().decode(streamItem.bytes.subarray(start, end));
        const arrMatch = /\[([^\]]*)\]/.exec(text);
        if (arrMatch) {
          const nums = (arrMatch[1] ?? "")
            .trim()
            .split(/\s+/)
            .filter(Boolean)
            .map(Number)
            .filter((n) => Number.isFinite(n) && n >= 0);
          gs.dashPattern = nums;
        }
        continue;
      }
      if (o.op === "gs" && o.operands.length >= 1) {
        const gsName = o.operands.find((t) => t.kind === "name")?.value as string | undefined;
        if (gsName) {
          const al = readExtGStateAlpha(streamItem.resources, gsName);
          if (typeof al.CA === "number" && Number.isFinite(al.CA)) gs.strokeAlpha = clamp01(al.CA);
          if (typeof al.ca === "number" && Number.isFinite(al.ca)) gs.fillAlpha = clamp01(al.ca);
        }
        continue;
      }
      if (o.op === "RG" && o.operands.length >= 3) {
        gs.strokeHex = rgbToHex(
          numVal(o.operands[0]?.value, 0),
          numVal(o.operands[1]?.value, 0),
          numVal(o.operands[2]?.value, 0),
        );
        continue;
      }
      if (o.op === "rg" && o.operands.length >= 3) {
        gs.fillHex = rgbToHex(
          numVal(o.operands[0]?.value, 0),
          numVal(o.operands[1]?.value, 0),
          numVal(o.operands[2]?.value, 0),
        );
        continue;
      }
      if (o.op === "G" && o.operands.length >= 1) {
        const g = numVal(o.operands[0]?.value, 0);
        gs.strokeHex = rgbToHex(g, g, g);
        continue;
      }
      if (o.op === "g" && o.operands.length >= 1) {
        const g = numVal(o.operands[0]?.value, 0);
        gs.fillHex = rgbToHex(g, g, g);
        continue;
      }

      if (o.op === "Do") {
        resetPath();
        const name = o.operands.find((t) => t.kind === "name")?.value as string | undefined;
        if (!name) continue;
        const xRef = xobjects?.get(PDFName.of(name));
        if (!(xRef instanceof PDFRef)) continue;
        const obj = doc.context.lookup(xRef);
        if (!(obj instanceof PDFRawStream)) continue;
        if (obj.dict.get(PDFName.of("Subtype"))?.toString() !== "/Form") continue;
        const refKey = xRef.toString();
        const fKey = `${streamItem.form ?? "page"}>${refKey}`;
        if (seenForms.has(fKey)) continue;
        seenForms.add(fKey);
        const mArr = obj.dict.lookupMaybe(PDFName.of("Matrix"), PDFArray);
        const fm: Matrix =
          mArr && mArr.size() === 6
            ? ([0, 1, 2, 3, 4, 5].map((k) => {
                const entry = mArr.get(k);
                return entry instanceof PDFNumber ? entry.asNumber() : 0;
              }) as unknown as Matrix)
            : IDENTITY;
        queue.push({
          form: refKey,
          bytes: decodePDFRawStream(obj).decode(),
          resources: obj.dict.lookupMaybe(PDFName.of("Resources"), PDFDict) ?? streamItem.resources,
          toPage: multiply(fm, gs.ctm),
          shared: streamItem.shared || (formCounts.get(refKey) ?? 1) > 1,
        });
        continue;
      }

      if (CONSTRUCT_OPS.has(o.op)) {
        if (pathStart === null) {
          pathStart = opFirstByte(o);
          pathCtm = gs.ctm;
          pathStrokeHex = gs.strokeHex;
          pathFillHex = gs.fillHex;
          pathStrokeAlpha = gs.strokeAlpha;
          pathFillAlpha = gs.fillAlpha;
          pathDash = [...gs.dashPattern];
          pathLineWidth = gs.lineWidth;
        }
        if (o.op === "m" && o.operands.length >= 2) {
          addPt(numVal(o.operands[0]?.value), numVal(o.operands[1]?.value));
        } else if (o.op === "l" && o.operands.length >= 2) {
          addPt(numVal(o.operands[0]?.value), numVal(o.operands[1]?.value));
          segCount++;
        } else if (o.op === "c" && o.operands.length >= 6) {
          addPt(numVal(o.operands[0]?.value), numVal(o.operands[1]?.value));
          addPt(numVal(o.operands[2]?.value), numVal(o.operands[3]?.value));
          addPt(numVal(o.operands[4]?.value), numVal(o.operands[5]?.value));
          segCount++;
        } else if ((o.op === "v" || o.op === "y") && o.operands.length >= 4) {
          addPt(numVal(o.operands[0]?.value), numVal(o.operands[1]?.value));
          addPt(numVal(o.operands[2]?.value), numVal(o.operands[3]?.value));
          segCount++;
        } else if (o.op === "re" && o.operands.length >= 4) {
          const x = numVal(o.operands[0]?.value);
          const y = numVal(o.operands[1]?.value);
          const w = numVal(o.operands[2]?.value);
          const h = numVal(o.operands[3]?.value);
          addPt(x, y);
          addPt(x + w, y);
          addPt(x + w, y + h);
          addPt(x, y + h);
          segCount += 4;
        } else if (o.op === "h") {
          segCount++;
        }
        continue;
      }

      if (CLIP_OPS.has(o.op)) {
        clipped = true;
        continue;
      }

      if (o.op === "n") {
        resetPath();
        continue;
      }

      const paint = PAINT_INFO[o.op];
      if (paint && pathStart !== null) {
        if (!clipped && pts.length >= 2) {
          let minX = Infinity;
          let minY = Infinity;
          let maxX = -Infinity;
          let maxY = -Infinity;
          for (const [px, py] of pts) {
            if (px < minX) minX = px;
            if (py < minY) minY = py;
            if (px > maxX) maxX = px;
            if (py > maxY) maxY = py;
          }
          const canonBox = mapRect(toCanonical, { minX, minY, maxX, maxY });
          const width = canonBox.maxX - canonBox.minX;
          const height = canonBox.maxY - canonBox.minY;
          if (width >= 0.5 || height >= 0.5) {
            const opEnd = opLastByte(o);
            const alpha = paint.stroke ? pathStrokeAlpha : pathFillAlpha;
            out.push({
              id: `v-${pageIndex}-${streamItem.form ?? "p"}-${i}`,
              page: pageIndex,
              form: streamItem.form,
              ...(streamItem.shared ? { shared: true } : {}),
              opStart: pathStart,
              opEnd,
              paintOp: o.op,
              box: canonBox,
              ctm: pathCtm,
              strokeHex: paint.stroke ? pathStrokeHex : undefined,
              fillHex: paint.fill ? pathFillHex : undefined,
              hasStroke: paint.stroke,
              hasFill: paint.fill,
              lineWidth: pathLineWidth,
              opacity: alpha,
              dashPattern: pathDash.length > 0 ? pathDash : undefined,
              segmentCount: Math.max(1, segCount),
            });
          }
        }
        resetPath();
      } else if (o.op === "BT") {
        resetPath();
      }
    }
  }

  return out;
}

/**
 * List selectable top-level PDF vector path objects on `pageIndex` in canonical coordinates.
 */
export async function listPageVectors(pdfBytes: Uint8Array, pageIndex: number): Promise<PageVectorObject[]> {
  const doc = await PDFDocument.load(pdfBytes.slice(), { updateMetadata: false, ignoreEncryption: true });
  return scanVectorsInDoc(doc, pageIndex);
}

function readTargetStreamAndOwner(
  doc: PDFDocument,
  page: ReturnType<PDFDocument["getPage"]>,
  formKey: string | null,
): { bytes: Uint8Array; formRef: PDFRef | null; ownerDict: PDFDict } {
  if (!formKey) {
    return { bytes: pageContentBytes(doc, page), formRef: null, ownerDict: page.node };
  }
  const ref = parseFormRef(doc, formKey);
  if (!ref) throw new Error("Owning Form XObject is no longer present on this page.");
  const obj = doc.context.lookup(ref);
  if (!(obj instanceof PDFRawStream)) throw new Error("Owning Form XObject stream could not be decoded.");
  return { bytes: decodePDFRawStream(obj).decode(), formRef: ref, ownerDict: obj.dict };
}

function registerOpacityExtGState(doc: PDFDocument, ownerDict: PDFDict, alpha: number): string {
  const clamped = clamp01(alpha);
  const res = ownerDict.lookupMaybe(PDFName.of("Resources"), PDFDict) ?? doc.context.obj({});
  if (!ownerDict.get(PDFName.of("Resources"))) ownerDict.set(PDFName.of("Resources"), res);
  let gsDict = res.lookupMaybe(PDFName.of("ExtGState"), PDFDict);
  if (!gsDict) {
    gsDict = doc.context.obj({});
    res.set(PDFName.of("ExtGState"), gsDict);
  }
  const key = `GS_v${Math.round(clamped * 100)}`;
  if (!gsDict.get(PDFName.of(key))) {
    const entry = doc.context.obj({
      Type: PDFName.of("ExtGState"),
      ca: PDFNumber.of(clamped),
      CA: PDFNumber.of(clamped),
    });
    gsDict.set(PDFName.of(key), doc.context.register(entry));
  }
  return key;
}

/**
 * Translate, resize/scale, and/or restyle a single PDF vector path object cleanly inside `q ... Q`.
 */
export async function transformPageVector(
  pdfBytes: Uint8Array,
  pageIndex: number,
  vectorId: string,
  opts: TransformVectorOptions,
): Promise<Uint8Array> {
  const doc = await PDFDocument.load(pdfBytes.slice(), { updateMetadata: false, ignoreEncryption: true });
  const vectors = scanVectorsInDoc(doc, pageIndex);
  const target = vectors.find((v) => v.id === vectorId);
  if (!target) throw new Error("Selected PDF vector path is no longer present on this page.");
  if (target.shared) throw new Error("This vector lives inside a shared Form XObject and cannot be edited individually.");

  const page = doc.getPage(pageIndex);
  const { bytes, formRef, ownerDict } = readTargetStreamAndOwner(doc, page, target.form);
  const box = boxOf(page);
  const rot = normalizeQuarter(page.getRotation().angle);
  const toUser = canonicalToUser(box, rot);
  const toCanonical = userToCanonical(box, rot);

  const prefixParts: string[] = ["q"];
  if (opts.nextBox) {
    const origW = Math.max(0.5, target.box.maxX - target.box.minX);
    const origH = Math.max(0.5, target.box.maxY - target.box.minY);
    const sx = Math.max(0.05, (opts.nextBox.maxX - opts.nextBox.minX) / origW);
    const sy = Math.max(0.05, (opts.nextBox.maxY - opts.nextBox.minY) / origH);
    const mCanon: Matrix = [
      sx,
      0,
      0,
      sy,
      opts.nextBox.minX - sx * target.box.minX,
      opts.nextBox.minY - sy * target.box.minY,
    ];
    const cMat = multiply(target.ctm, toCanonical);
    const cInv = invertMatrix([...cMat]);
    if (cInv) {
      const localM = multiply(multiply(cMat, mCanon), cInv);
      prefixParts.push(
        `${fmtNum(localM[0])} ${fmtNum(localM[1])} ${fmtNum(localM[2])} ${fmtNum(localM[3])} ${fmtNum(localM[4])} ${fmtNum(localM[5])} cm`,
      );
    } else {
      prefixParts.push(`${fmtNum(mCanon[0])} 0 0 ${fmtNum(mCanon[3])} ${fmtNum(mCanon[4])} ${fmtNum(mCanon[5])} cm`);
    }
  } else {
    const dx = opts.dxPt ?? 0;
    const dy = opts.dyPt ?? 0;
    if (Math.abs(dx) > 1e-4 || Math.abs(dy) > 1e-4) {
      const u0 = applyM(toUser, 0, 0);
      const u1 = applyM(toUser, dx, dy);
      const duX = u1[0] - u0[0];
      const duY = u1[1] - u0[1];
      const inv = invertMatrix([...target.ctm]);
      if (inv) {
        const localDx = inv[0] * duX + inv[2] * duY;
        const localDy = inv[1] * duX + inv[3] * duY;
        prefixParts.push(`1 0 0 1 ${fmtNum(localDx)} ${fmtNum(localDy)} cm`);
      } else {
        prefixParts.push(`1 0 0 1 ${fmtNum(duX)} ${fmtNum(duY)} cm`);
      }
    }
  }

  const sRgb = hexToRgbTuple(opts.strokeHex);
  if (sRgb) prefixParts.push(`${fmtNum(sRgb[0])} ${fmtNum(sRgb[1])} ${fmtNum(sRgb[2])} RG`);
  const fRgb = hexToRgbTuple(opts.fillHex);
  if (fRgb) prefixParts.push(`${fmtNum(fRgb[0])} ${fmtNum(fRgb[1])} ${fmtNum(fRgb[2])} rg`);
  if (opts.lineWidth !== undefined && Number.isFinite(opts.lineWidth) && opts.lineWidth >= 0) {
    prefixParts.push(`${fmtNum(opts.lineWidth)} w`);
  }
  if (opts.dashPattern !== undefined) {
    const clean = opts.dashPattern.filter((n) => Number.isFinite(n) && n >= 0).map(fmtNum).join(" ");
    prefixParts.push(`[${clean}] 0 d`);
  }
  if (opts.opacity !== undefined && Number.isFinite(opts.opacity)) {
    const gsOwner = ownerDict.get(PDFName.of("Resources")) ? ownerDict : page.node;
    const gsName = registerOpacityExtGState(doc, gsOwner, opts.opacity);
    prefixParts.push(`/${gsName} gs`);
  }

  const prefix = enc.encode(`\n${prefixParts.join(" ")}\n`);
  const suffix = enc.encode("\nQ\n");
  const head = bytes.subarray(0, target.opStart);
  const body = bytes.subarray(target.opStart, target.opEnd);
  const tail = bytes.subarray(target.opEnd);
  const merged = new Uint8Array(head.length + prefix.length + body.length + suffix.length + tail.length);
  let off = 0;
  merged.set(head, off); off += head.length;
  merged.set(prefix, off); off += prefix.length;
  merged.set(body, off); off += body.length;
  merged.set(suffix, off); off += suffix.length;
  merged.set(tail, off);

  storeStream(doc, page, formRef, merged);
  return await doc.save();
}

/**
 * Duplicate a single PDF vector path object offset by `(dxPt, dyPt)` in canonical page points.
 */
export async function duplicatePageVector(
  pdfBytes: Uint8Array,
  pageIndex: number,
  vectorId: string,
  dxPt = 12,
  dyPt = -12,
): Promise<Uint8Array> {
  const doc = await PDFDocument.load(pdfBytes.slice(), { updateMetadata: false, ignoreEncryption: true });
  const vectors = scanVectorsInDoc(doc, pageIndex);
  const target = vectors.find((v) => v.id === vectorId);
  if (!target) throw new Error("Selected PDF vector path is no longer present on this page.");
  if (target.shared) throw new Error("This vector lives inside a shared Form XObject and cannot be duplicated.");

  const page = doc.getPage(pageIndex);
  const { bytes, formRef } = readTargetStreamAndOwner(doc, page, target.form);
  const box = boxOf(page);
  const rot = normalizeQuarter(page.getRotation().angle);
  const toUser = canonicalToUser(box, rot);
  const u0 = applyM(toUser, 0, 0);
  const u1 = applyM(toUser, dxPt, dyPt);
  const duX = u1[0] - u0[0];
  const duY = u1[1] - u0[1];
  const inv = invertMatrix([...target.ctm]);
  const localDx = inv ? inv[0] * duX + inv[2] * duY : duX;
  const localDy = inv ? inv[1] * duX + inv[3] * duY : duY;

  const head = bytes.subarray(0, target.opEnd);
  const body = bytes.subarray(target.opStart, target.opEnd);
  const tail = bytes.subarray(target.opEnd);
  const copyPrefix = enc.encode(`\nq 1 0 0 1 ${fmtNum(localDx)} ${fmtNum(localDy)} cm\n`);
  const copySuffix = enc.encode("\nQ\n");
  const merged = new Uint8Array(head.length + copyPrefix.length + body.length + copySuffix.length + tail.length);
  let off = 0;
  merged.set(head, off); off += head.length;
  merged.set(copyPrefix, off); off += copyPrefix.length;
  merged.set(body, off); off += body.length;
  merged.set(copySuffix, off); off += copySuffix.length;
  merged.set(tail, off);

  storeStream(doc, page, formRef, merged);
  return await doc.save();
}

/**
 * Delete a single PDF vector path object by blanking its exact `[opStart, opEnd]` byte span.
 */
export async function deletePageVector(
  pdfBytes: Uint8Array,
  pageIndex: number,
  vectorId: string,
): Promise<Uint8Array> {
  const doc = await PDFDocument.load(pdfBytes.slice(), { updateMetadata: false, ignoreEncryption: true });
  const vectors = scanVectorsInDoc(doc, pageIndex);
  const target = vectors.find((v) => v.id === vectorId);
  if (!target) throw new Error("Selected PDF vector path is no longer present on this page.");
  if (target.shared) throw new Error("This vector lives inside a shared Form XObject and cannot be deleted individually.");

  const page = doc.getPage(pageIndex);
  const { bytes, formRef } = readTargetStreamAndOwner(doc, page, target.form);
  const next = bytes.slice();
  next.fill(0x20, target.opStart, target.opEnd);
  storeStream(doc, page, formRef, next);
  return await doc.save();
}

function buildTransformPrefix(
  doc: PDFDocument,
  page: ReturnType<PDFDocument["getPage"]>,
  ownerDict: PDFDict,
  target: PageVectorObject,
  opts: TransformVectorOptions,
  toUser: Matrix,
  toCanonical: Matrix,
): Uint8Array {
  const prefixParts: string[] = ["q"];
  if (opts.nextBox) {
    const origW = Math.max(0.5, target.box.maxX - target.box.minX);
    const origH = Math.max(0.5, target.box.maxY - target.box.minY);
    const sx = Math.max(0.05, (opts.nextBox.maxX - opts.nextBox.minX) / origW);
    const sy = Math.max(0.05, (opts.nextBox.maxY - opts.nextBox.minY) / origH);
    const mCanon: Matrix = [
      sx,
      0,
      0,
      sy,
      opts.nextBox.minX - sx * target.box.minX,
      opts.nextBox.minY - sy * target.box.minY,
    ];
    const cMat = multiply(target.ctm, toCanonical);
    const cInv = invertMatrix([...cMat]);
    if (cInv) {
      const localM = multiply(multiply(cMat, mCanon), cInv);
      prefixParts.push(
        `${fmtNum(localM[0])} ${fmtNum(localM[1])} ${fmtNum(localM[2])} ${fmtNum(localM[3])} ${fmtNum(localM[4])} ${fmtNum(localM[5])} cm`,
      );
    } else {
      prefixParts.push(`${fmtNum(mCanon[0])} 0 0 ${fmtNum(mCanon[3])} ${fmtNum(mCanon[4])} ${fmtNum(mCanon[5])} cm`);
    }
  } else {
    const dx = opts.dxPt ?? 0;
    const dy = opts.dyPt ?? 0;
    if (Math.abs(dx) > 1e-4 || Math.abs(dy) > 1e-4) {
      const u0 = applyM(toUser, 0, 0);
      const u1 = applyM(toUser, dx, dy);
      const duX = u1[0] - u0[0];
      const duY = u1[1] - u0[1];
      const inv = invertMatrix([...target.ctm]);
      if (inv) {
        prefixParts.push(`1 0 0 1 ${fmtNum(inv[0] * duX + inv[2] * duY)} ${fmtNum(inv[1] * duX + inv[3] * duY)} cm`);
      } else {
        prefixParts.push(`1 0 0 1 ${fmtNum(duX)} ${fmtNum(duY)} cm`);
      }
    }
  }
  const sRgb = hexToRgbTuple(opts.strokeHex);
  if (sRgb) prefixParts.push(`${fmtNum(sRgb[0])} ${fmtNum(sRgb[1])} ${fmtNum(sRgb[2])} RG`);
  const fRgb = hexToRgbTuple(opts.fillHex);
  if (fRgb) prefixParts.push(`${fmtNum(fRgb[0])} ${fmtNum(fRgb[1])} ${fmtNum(fRgb[2])} rg`);
  if (opts.lineWidth !== undefined && Number.isFinite(opts.lineWidth) && opts.lineWidth >= 0) {
    prefixParts.push(`${fmtNum(opts.lineWidth)} w`);
  }
  if (opts.dashPattern !== undefined) {
    const clean = opts.dashPattern.filter((n) => Number.isFinite(n) && n >= 0).map(fmtNum).join(" ");
    prefixParts.push(`[${clean}] 0 d`);
  }
  if (opts.opacity !== undefined && Number.isFinite(opts.opacity)) {
    const gsOwner = ownerDict.get(PDFName.of("Resources")) ? ownerDict : page.node;
    const gsName = registerOpacityExtGState(doc, gsOwner, opts.opacity);
    prefixParts.push(`/${gsName} gs`);
  }
  return enc.encode(`\n${prefixParts.join(" ")}\n`);
}

/** Atomically transform multiple PDF vectors in descending `opStart` order per owning stream. */
export async function transformPageVectors(
  pdfBytes: Uint8Array,
  pageIndex: number,
  edits: readonly { id: string; opts: TransformVectorOptions }[],
): Promise<Uint8Array> {
  if (edits.length === 0) return pdfBytes;
  const doc = await PDFDocument.load(pdfBytes.slice(), { updateMetadata: false, ignoreEncryption: true });
  const vectors = scanVectorsInDoc(doc, pageIndex);
  const byId = new Map(vectors.map((v) => [v.id, v]));
  const byStream = new Map<string, { target: PageVectorObject; opts: TransformVectorOptions }[]>();
  for (const edit of edits) {
    const t = byId.get(edit.id);
    if (!t || t.shared) continue;
    const key = t.form ?? "";
    const list = byStream.get(key) ?? [];
    list.push({ target: t, opts: edit.opts });
    byStream.set(key, list);
  }
  if (byStream.size === 0) throw new Error("No editable PDF vectors selected.");
  const page = doc.getPage(pageIndex);
  const box = boxOf(page);
  const rot = normalizeQuarter(page.getRotation().angle);
  const toUser = canonicalToUser(box, rot);
  const toCanonical = userToCanonical(box, rot);
  const suffix = enc.encode("\nQ\n");

  for (const [formKey, items] of byStream) {
    items.sort((a, b) => b.target.opStart - a.target.opStart);
    const { bytes, formRef, ownerDict } = readTargetStreamAndOwner(doc, page, formKey || null);
    let cur = bytes;
    for (const item of items) {
      const prefix = buildTransformPrefix(doc, page, ownerDict, item.target, item.opts, toUser, toCanonical);
      const head = cur.subarray(0, item.target.opStart);
      const body = cur.subarray(item.target.opStart, item.target.opEnd);
      const tail = cur.subarray(item.target.opEnd);
      const merged = new Uint8Array(head.length + prefix.length + body.length + suffix.length + tail.length);
      let off = 0;
      merged.set(head, off); off += head.length;
      merged.set(prefix, off); off += prefix.length;
      merged.set(body, off); off += body.length;
      merged.set(suffix, off); off += suffix.length;
      merged.set(tail, off);
      cur = merged;
    }
    storeStream(doc, page, formRef, cur);
  }
  return await doc.save();
}

/** Atomically duplicate multiple PDF vectors offset by `(dxPt, dyPt)`. */
export async function duplicatePageVectors(
  pdfBytes: Uint8Array,
  pageIndex: number,
  vectorIds: readonly string[],
  dxPt = 12,
  dyPt = -12,
): Promise<Uint8Array> {
  if (vectorIds.length === 0) return pdfBytes;
  const doc = await PDFDocument.load(pdfBytes.slice(), { updateMetadata: false, ignoreEncryption: true });
  const vectors = scanVectorsInDoc(doc, pageIndex);
  const idSet = new Set(vectorIds);
  const byStream = new Map<string, PageVectorObject[]>();
  for (const v of vectors) {
    if (!idSet.has(v.id) || v.shared) continue;
    const key = v.form ?? "";
    const list = byStream.get(key) ?? [];
    list.push(v);
    byStream.set(key, list);
  }
  if (byStream.size === 0) throw new Error("No editable PDF vectors selected.");
  const page = doc.getPage(pageIndex);
  const box = boxOf(page);
  const rot = normalizeQuarter(page.getRotation().angle);
  const toUser = canonicalToUser(box, rot);
  const u0 = applyM(toUser, 0, 0);
  const u1 = applyM(toUser, dxPt, dyPt);
  const duX = u1[0] - u0[0];
  const duY = u1[1] - u0[1];
  const copySuffix = enc.encode("\nQ\n");

  for (const [formKey, items] of byStream) {
    items.sort((a, b) => b.opStart - a.opStart);
    const { bytes, formRef } = readTargetStreamAndOwner(doc, page, formKey || null);
    let cur = bytes;
    for (const target of items) {
      const inv = invertMatrix([...target.ctm]);
      const localDx = inv ? inv[0] * duX + inv[2] * duY : duX;
      const localDy = inv ? inv[1] * duX + inv[3] * duY : duY;
      const head = cur.subarray(0, target.opEnd);
      const body = cur.subarray(target.opStart, target.opEnd);
      const tail = cur.subarray(target.opEnd);
      const copyPrefix = enc.encode(`\nq 1 0 0 1 ${fmtNum(localDx)} ${fmtNum(localDy)} cm\n`);
      const merged = new Uint8Array(head.length + copyPrefix.length + body.length + copySuffix.length + tail.length);
      let off = 0;
      merged.set(head, off); off += head.length;
      merged.set(copyPrefix, off); off += copyPrefix.length;
      merged.set(body, off); off += body.length;
      merged.set(copySuffix, off); off += copySuffix.length;
      merged.set(tail, off);
      cur = merged;
    }
    storeStream(doc, page, formRef, cur);
  }
  return await doc.save();
}

/** Atomically delete multiple PDF vectors by blanking each `[opStart, opEnd]` byte span. */
export async function deletePageVectors(
  pdfBytes: Uint8Array,
  pageIndex: number,
  vectorIds: readonly string[],
): Promise<Uint8Array> {
  if (vectorIds.length === 0) return pdfBytes;
  const doc = await PDFDocument.load(pdfBytes.slice(), { updateMetadata: false, ignoreEncryption: true });
  const vectors = scanVectorsInDoc(doc, pageIndex);
  const idSet = new Set(vectorIds);
  const byStream = new Map<string, PageVectorObject[]>();
  for (const v of vectors) {
    if (!idSet.has(v.id) || v.shared) continue;
    const key = v.form ?? "";
    const list = byStream.get(key) ?? [];
    list.push(v);
    byStream.set(key, list);
  }
  if (byStream.size === 0) throw new Error("No editable PDF vectors selected.");
  const page = doc.getPage(pageIndex);
  for (const [formKey, items] of byStream) {
    const { bytes, formRef } = readTargetStreamAndOwner(doc, page, formKey || null);
    const next = bytes.slice();
    for (const target of items) {
      next.fill(0x20, target.opStart, target.opEnd);
    }
    storeStream(doc, page, formRef, next);
  }
  return await doc.save();
}

/* ── Vector Editor v4: Node Editing, Segment Splitting & Snapping (`Track G1`) ── */

export interface PageVectorNode {
  index: number;
  op: "m" | "l" | "c" | "re";
  x: number;
  y: number;
  cp1?: { x: number; y: number };
  cp2?: { x: number; y: number };
}

export interface SnapResult {
  x: number;
  y: number;
  snappedX?: number;
  snappedY?: number;
}

/** Snap a canonical point to grid spacing and/or sibling guide coordinates. */
export function snapVectorPoint(
  pt: { x: number; y: number },
  opts: { gridPt?: number; guidesX?: readonly number[]; guidesY?: readonly number[]; tolerancePt?: number } = {},
): SnapResult {
  const tol = opts.tolerancePt ?? 6;
  let x = pt.x;
  let y = pt.y;
  let snappedX: number | undefined;
  let snappedY: number | undefined;

  let bestDx = tol + 1;
  for (const gx of opts.guidesX ?? []) {
    const d = Math.abs(gx - pt.x);
    if (d <= tol && d < bestDx) {
      bestDx = d;
      x = gx;
      snappedX = gx;
    }
  }
  let bestDy = tol + 1;
  for (const gy of opts.guidesY ?? []) {
    const d = Math.abs(gy - pt.y);
    if (d <= tol && d < bestDy) {
      bestDy = d;
      y = gy;
      snappedY = gy;
    }
  }

  if (snappedX === undefined && opts.gridPt && opts.gridPt > 0) {
    const g = opts.gridPt;
    x = Math.round(pt.x / g) * g;
    snappedX = x;
  }
  if (snappedY === undefined && opts.gridPt && opts.gridPt > 0) {
    const g = opts.gridPt;
    y = Math.round(pt.y / g) * g;
    snappedY = y;
  }

  return {
    x,
    y,
    ...(snappedX !== undefined ? { snappedX } : {}),
    ...(snappedY !== undefined ? { snappedY } : {}),
  };
}

function parseSliceNodes(sliceBytes: Uint8Array): { nodes: PageVectorNode[]; closed: boolean; paintOp: string } {
  const ops = operations(tokenize(sliceBytes));
  const nodes: PageVectorNode[] = [];
  let closed = false;
  let paintOp = "S";

  for (const o of ops) {
    const nums = o.operands
      .filter((t) => t.kind === "number" && typeof t.value === "number")
      .map((t) => t.value as number);
    if (o.op === "m" && nums.length >= 2) {
      nodes.push({ index: nodes.length, op: "m", x: nums[0]!, y: nums[1]! });
    } else if (o.op === "l" && nums.length >= 2) {
      nodes.push({ index: nodes.length, op: "l", x: nums[0]!, y: nums[1]! });
    } else if (o.op === "c" && nums.length >= 6) {
      nodes.push({
        index: nodes.length,
        op: "c",
        cp1: { x: nums[0]!, y: nums[1]! },
        cp2: { x: nums[2]!, y: nums[3]! },
        x: nums[4]!,
        y: nums[5]!,
      });
    } else if (o.op === "re" && nums.length >= 4) {
      const [rx, ry, rw, rh] = nums as [number, number, number, number];
      nodes.push({ index: nodes.length, op: "m", x: rx, y: ry });
      nodes.push({ index: nodes.length, op: "l", x: rx + rw, y: ry });
      nodes.push({ index: nodes.length, op: "l", x: rx + rw, y: ry + rh });
      nodes.push({ index: nodes.length, op: "l", x: rx, y: ry + rh });
      closed = true;
    } else if (o.op === "h") {
      closed = true;
    } else if (PAINT_INFO[o.op]) {
      paintOp = o.op;
    }
  }
  return { nodes, closed, paintOp };
}

function serializeNodes(nodes: readonly PageVectorNode[], closed: boolean, paintOp: string): string {
  const lines: string[] = [];
  for (const n of nodes) {
    if (n.op === "c" && n.cp1 && n.cp2) {
      lines.push(`${fmtNum(n.cp1.x)} ${fmtNum(n.cp1.y)} ${fmtNum(n.cp2.x)} ${fmtNum(n.cp2.y)} ${fmtNum(n.x)} ${fmtNum(n.y)} c`);
    } else if (n.op === "m") {
      lines.push(`${fmtNum(n.x)} ${fmtNum(n.y)} m`);
    } else {
      lines.push(`${fmtNum(n.x)} ${fmtNum(n.y)} l`);
    }
  }
  if (closed) lines.push("h");
  lines.push(paintOp);
  return lines.join("\n") + "\n";
}

function applyStreamLocalNodes(
  pdfBytes: Uint8Array,
  pageIndex: number,
  vectorId: string,
  transform: (nodes: PageVectorNode[], closed: boolean) => { nodes: PageVectorNode[]; closed: boolean },
): Promise<Uint8Array> {
  return (async () => {
    const doc = await PDFDocument.load(pdfBytes.slice(), { updateMetadata: false, ignoreEncryption: true });
    const vectors = scanVectorsInDoc(doc, pageIndex);
    const target = vectors.find((v) => v.id === vectorId);
    if (!target) throw new Error("Selected PDF vector could not be found.");
    if (target.shared) throw new Error("Shared Form XObject vectors are read-only.");
    const page = doc.getPage(pageIndex);
    const { bytes, formRef } = readTargetStreamAndOwner(doc, page, target.form);
    const slice = bytes.subarray(target.opStart, target.opEnd);
    const parsed = parseSliceNodes(slice);
    if (parsed.nodes.length === 0) throw new Error("No editable anchor nodes in selected path.");
    const next = transform(parsed.nodes, parsed.closed);
    const replacement = enc.encode(serializeNodes(next.nodes, next.closed, parsed.paintOp));
    const merged = new Uint8Array(target.opStart + replacement.byteLength + (bytes.byteLength - target.opEnd));
    merged.set(bytes.subarray(0, target.opStart), 0);
    merged.set(replacement, target.opStart);
    merged.set(bytes.subarray(target.opEnd), target.opStart + replacement.byteLength);
    storeStream(doc, page, formRef, merged);
    return await doc.save();
  })();
}

/** Extract editable stream-local anchor nodes for a vector path. */
export async function listVectorNodes(
  pdfBytes: Uint8Array,
  pageIndex: number,
  vectorId: string,
): Promise<PageVectorNode[]> {
  const doc = await PDFDocument.load(pdfBytes.slice(), { updateMetadata: false, ignoreEncryption: true });
  const vectors = scanVectorsInDoc(doc, pageIndex);
  const target = vectors.find((v) => v.id === vectorId);
  if (!target) return [];
  const page = doc.getPage(pageIndex);
  const { bytes } = readTargetStreamAndOwner(doc, page, target.form);
  return parseSliceNodes(bytes.subarray(target.opStart, target.opEnd)).nodes;
}

/** Move an anchor vertex (in stream-local coordinates) and rewrite the vector path in place. */
export function editVectorNode(
  pdfBytes: Uint8Array,
  pageIndex: number,
  vectorId: string,
  nodeIndex: number,
  nextPos: { x: number; y: number; cp1?: { x: number; y: number }; cp2?: { x: number; y: number } },
): Promise<Uint8Array> {
  return applyStreamLocalNodes(pdfBytes, pageIndex, vectorId, (nodes, closed) => {
    const next = nodes.map((n, i) =>
      i === nodeIndex
        ? {
            ...n,
            x: nextPos.x,
            y: nextPos.y,
            ...(nextPos.cp1 ? { cp1: nextPos.cp1 } : {}),
            ...(nextPos.cp2 ? { cp2: nextPos.cp2 } : {}),
          }
        : n,
    );
    return { nodes: next, closed };
  });
}

/** Split a line segment at `t` or subdivide a cubic Bézier curve using De Casteljau's algorithm. */
export function splitVectorSegment(
  pdfBytes: Uint8Array,
  pageIndex: number,
  vectorId: string,
  segmentIndex: number,
  t = 0.5,
): Promise<Uint8Array> {
  const clampedT = Math.max(0.05, Math.min(0.95, t));
  return applyStreamLocalNodes(pdfBytes, pageIndex, vectorId, (nodes, closed) => {
    if (nodes.length < 2) return { nodes, closed };
    const idx = Math.max(1, Math.min(nodes.length - 1, segmentIndex));
    const prev = nodes[idx - 1]!;
    const cur = nodes[idx]!;
    const lerp = (a: number, b: number) => a + (b - a) * clampedT;

    if (cur.op === "c" && cur.cp1 && cur.cp2) {
      const p0 = { x: prev.x, y: prev.y };
      const p1 = cur.cp1;
      const p2 = cur.cp2;
      const p3 = { x: cur.x, y: cur.y };
      const p01 = { x: lerp(p0.x, p1.x), y: lerp(p0.y, p1.y) };
      const p12 = { x: lerp(p1.x, p2.x), y: lerp(p1.y, p2.y) };
      const p23 = { x: lerp(p2.x, p3.x), y: lerp(p2.y, p3.y) };
      const p012 = { x: lerp(p01.x, p12.x), y: lerp(p01.y, p12.y) };
      const p123 = { x: lerp(p12.x, p23.x), y: lerp(p12.y, p23.y) };
      const mid = { x: lerp(p012.x, p123.x), y: lerp(p012.y, p123.y) };
      const firstHalf: PageVectorNode = { index: idx, op: "c", cp1: p01, cp2: p012, x: mid.x, y: mid.y };
      const secondHalf: PageVectorNode = { index: idx + 1, op: "c", cp1: p123, cp2: p23, x: p3.x, y: p3.y };
      const next = [...nodes.slice(0, idx), firstHalf, secondHalf, ...nodes.slice(idx + 1)].map((n, i) => ({ ...n, index: i }));
      return { nodes: next, closed };
    }

    const midNode: PageVectorNode = {
      index: idx,
      op: "l",
      x: lerp(prev.x, cur.x),
      y: lerp(prev.y, cur.y),
    };
    const next = [...nodes.slice(0, idx), midNode, ...nodes.slice(idx)].map((n, i) => ({ ...n, index: i }));
    return { nodes: next, closed };
  });
}
