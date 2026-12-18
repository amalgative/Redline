/**
 * Pure PDF embedded image listing and content-stream editing (`Edit ▸ PDF Content`).
 *
 * Lists placed XObject `/Image` instances in canonical page coordinates, and supports
 * deleting, replacing, moving/resizing (`cm` transform), and inserting raster images
 * directly into the PDF content stream without rasterizing the page.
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

export interface ImageRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PageImageRef {
  page: number;
  form: string | null;
  opIndex: number;
  name: string;
}

export interface PageImageItem {
  id: string;
  ref: PageImageRef;
  rect: ImageRect;
  pixelWidth: number;
  pixelHeight: number;
  colorSpace: string;
  bitsPerComponent: number;
  /** True when the underlying image XObject is referenced more than once in the document. */
  shared: boolean;
  /** Full page user-space matrix active at this `Do` invocation. */
  ctm: Matrix;
}

export type PageImageEditResult = { ok: true; newName?: string } | { ok: false; reason: string };

const enc = new TextEncoder();

function boxOf(page: ReturnType<PDFDocument["getPage"]>): PdfBox {
  const b = page.getCropBox() ?? page.getMediaBox();
  return { x0: b.x, y0: b.y, x1: b.x + b.width, y1: b.y + b.height };
}

function pageContent(doc: PDFDocument, page: ReturnType<PDFDocument["getPage"]>): Uint8Array {
  const parts: Uint8Array[] = [];
  const push = (o: unknown) => {
    const v = doc.context.lookup(o as PDFRef);
    if (v instanceof PDFRawStream) parts.push(decodePDFRawStream(v).decode());
    else if (v instanceof PDFArray) for (let i = 0; i < v.size(); i++) push(v.get(i));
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

function ctmAtOps(ops: readonly Operation[]): Matrix[] {
  let ctm: Matrix = IDENTITY;
  const stack: Matrix[] = [];
  return ops.map((o) => {
    const before = ctm;
    if (o.op === "q") stack.push(ctm);
    else if (o.op === "Q") ctm = stack.pop() ?? IDENTITY;
    else if (o.op === "cm" && o.operands.length >= 6) {
      const m: Matrix = [
        numVal(o.operands[0]?.value, 1),
        numVal(o.operands[1]?.value, 0),
        numVal(o.operands[2]?.value, 0),
        numVal(o.operands[3]?.value, 1),
        numVal(o.operands[4]?.value, 0),
        numVal(o.operands[5]?.value, 0),
      ];
      ctm = multiply(m, ctm);
    }
    return before;
  });
}

function xobjectUseCounts(doc: PDFDocument): { forms: Map<string, number>; images: Map<string, number> } {
  const forms = new Map<string, number>();
  const images = new Map<string, number>();

  const walkStream = (bytes: Uint8Array, resources: PDFDict | undefined, visitedForms: Set<string>) => {
    const ops = operations(tokenize(bytes));
    const xobjs = resources?.lookupMaybe(PDFName.of("XObject"), PDFDict);
    for (const o of ops) {
      if (o.op !== "Do") continue;
      const name = o.operands.find((t) => t.kind === "name")?.value as string | undefined;
      if (!name) continue;
      const ref = xobjs?.get(PDFName.of(name));
      if (!(ref instanceof PDFRef)) continue;
      const key = ref.toString();
      const obj = doc.context.lookup(ref);
      if (!(obj instanceof PDFRawStream)) continue;
      const sub = obj.dict.get(PDFName.of("Subtype"))?.toString();
      if (sub === "/Image") {
        images.set(key, (images.get(key) ?? 0) + 1);
      } else if (sub === "/Form") {
        forms.set(key, (forms.get(key) ?? 0) + 1);
        if (!visitedForms.has(key)) {
          const next = new Set(visitedForms);
          next.add(key);
          const fRes = obj.dict.lookupMaybe(PDFName.of("Resources"), PDFDict) ?? resources;
          walkStream(decodePDFRawStream(obj).decode(), fRes, next);
        }
      }
    }
  };

  for (let p = 0; p < doc.getPageCount(); p++) {
    const page = doc.getPage(p);
    walkStream(pageContent(doc, page), page.node.Resources(), new Set());
  }
  return { forms, images };
}

function describeColorSpace(dict: PDFDict, context: PDFDocument["context"]): string {
  const raw = dict.get(PDFName.of("ColorSpace"));
  const resolved = raw instanceof PDFRef ? context.lookup(raw) : raw;
  if (resolved instanceof PDFName) return resolved.asString().replace(/^\//, "");
  if (resolved instanceof PDFArray && resolved.size() > 0) {
    const head = resolved.get(0);
    if (head instanceof PDFName) return head.asString().replace(/^\//, "");
  }
  return "Unknown";
}

function storeStream(
  doc: PDFDocument,
  page: ReturnType<PDFDocument["getPage"]>,
  formRefStr: string | null,
  bytes: Uint8Array,
): void {
  if (!formRefStr) {
    const ref = doc.context.register(doc.context.flateStream(bytes));
    page.node.set(PDFName.of("Contents"), ref);
    return;
  }
  const ref = parsePdfRef(formRefStr);
  const existing = doc.context.lookup(ref);
  if (!(existing instanceof PDFRawStream)) return;
  const next = doc.context.flateStream(bytes);
  for (const [k, v] of existing.dict.entries()) {
    const ks = k.toString();
    if (ks !== "/Length" && ks !== "/Filter" && ks !== "/DecodeParms") next.dict.set(k, v);
  }
  doc.context.assign(ref, next);
}

function parsePdfRef(s: string): PDFRef {
  const m = /^(\d+)\s+(\d+)\s+R$/.exec(s.trim());
  if (!m) throw new Error(`Invalid PDFRef string: ${s}`);
  return PDFRef.of(Number(m[1]), Number(m[2]));
}

function ensureXObjectsDict(doc: PDFDocument, targetDict: PDFDict): PDFDict {
  let res = targetDict.lookupMaybe(PDFName.of("Resources"), PDFDict);
  if (!res) {
    res = doc.context.obj({});
    targetDict.set(PDFName.of("Resources"), res);
  }
  let xobjs = res.lookupMaybe(PDFName.of("XObject"), PDFDict);
  if (!xobjs) {
    xobjs = doc.context.obj({});
    res.set(PDFName.of("XObject"), xobjs);
  }
  return xobjs;
}

function allocateXObjectName(xobjs: PDFDict, prefix = "EdIm"): string {
  for (let i = 1; i < 10000; i++) {
    const candidate = `${prefix}${i}`;
    if (!xobjs.get(PDFName.of(candidate))) return candidate;
  }
  return `${prefix}${Date.now()}`;
}

function spliceBytes(src: Uint8Array, start: number, end: number, replacement: Uint8Array): Uint8Array {
  const out = new Uint8Array(src.length - (end - start) + replacement.length);
  out.set(src.subarray(0, start), 0);
  out.set(replacement, start);
  out.set(src.subarray(end), start + replacement.length);
  return out;
}

function opSpanRange(op: Operation): { start: number; end: number } | null {
  const first = op.tokens.find((t) => t.kind !== "space" && t.kind !== "comment") ?? op.tokens[0];
  let last = op.tokens[op.tokens.length - 1];
  for (let i = op.tokens.length - 1; i >= 0; i--) {
    const t = op.tokens[i]!;
    if (t.kind !== "space" && t.kind !== "comment") {
      last = t;
      break;
    }
  }
  if (!first || !last || last.end <= first.start) return null;
  return { start: first.start, end: last.end };
}

function fmtNum(n: number): string {
  if (Math.abs(n) < 1e-9) return "0";
  return Number(n.toFixed(6)).toString();
}

function locateTargetStream(
  doc: PDFDocument,
  ref: PageImageRef,
):
  | {
      ok: true;
      page: ReturnType<PDFDocument["getPage"]>;
      bytes: Uint8Array;
      ops: Operation[];
      ctm: Matrix;
      ownerDict: PDFDict;
    }
  | { ok: false; reason: string } {
  if (ref.page < 0 || ref.page >= doc.getPageCount()) {
    return { ok: false, reason: "Page index out of range" };
  }
  const page = doc.getPage(ref.page);
  const counts = xobjectUseCounts(doc);

  if (!ref.form) {
    const bytes = pageContent(doc, page);
    const ops = operations(tokenize(bytes));
    const op = ops[ref.opIndex];
    if (!op || op.op !== "Do") return { ok: false, reason: "Image operator moved; reload and try again" };
    const opName = op.operands.find((t) => t.kind === "name")?.value as string | undefined;
    if (opName !== ref.name) return { ok: false, reason: "Image resource name changed; reload and try again" };
    const ctms = ctmAtOps(ops);
    return {
      ok: true,
      page,
      bytes,
      ops,
      ctm: ctms[ref.opIndex] ?? IDENTITY,
      ownerDict: page.node,
    };
  }

  if ((counts.forms.get(ref.form) ?? 0) > 1) {
    return { ok: false, reason: "This image sits inside a Form XObject shared across placements" };
  }
  const formObj = doc.context.lookup(parsePdfRef(ref.form));
  if (!(formObj instanceof PDFRawStream)) return { ok: false, reason: "Target Form XObject is missing" };

  // Find invocation CTM on page -> form
  const listed = listPageImages(doc, ref.page).find(
    (it) => it.ref.form === ref.form && it.ref.opIndex === ref.opIndex && it.ref.name === ref.name,
  );
  if (!listed) return { ok: false, reason: "Image placement moved; reload and try again" };

  const bytes = decodePDFRawStream(formObj).decode();
  const ops = operations(tokenize(bytes));
  return {
    ok: true,
    page,
    bytes,
    ops,
    ctm: listed.ctm,
    ownerDict: formObj.dict,
  };
}

/**
 * List every placed `/Image` XObject on `pageIndex` with its canonical (Y-up,
 * CropBox-relative) bounding box and metadata.
 */
export function listPageImages(doc: PDFDocument, pageIndex: number): PageImageItem[] {
  if (pageIndex < 0 || pageIndex >= doc.getPageCount()) return [];
  const page = doc.getPage(pageIndex);
  const box = boxOf(page);
  const rot = normalizeQuarter(page.getRotation().angle);
  const toCanonical = userToCanonical(box, rot);
  const counts = xobjectUseCounts(doc);

  const out: PageImageItem[] = [];
  const queue: {
    form: string | null;
    bytes: Uint8Array;
    resources: PDFDict | undefined;
    toPage: Matrix;
  }[] = [{ form: null, bytes: pageContent(doc, page), resources: page.node.Resources(), toPage: IDENTITY }];
  const seenForms = new Set<string>();

  while (queue.length > 0) {
    const s = queue.shift()!;
    const ops = operations(tokenize(s.bytes));
    const ctms = ctmAtOps(ops);
    const xobjects = s.resources?.lookupMaybe(PDFName.of("XObject"), PDFDict);

    ops.forEach((o, i) => {
      if (o.op !== "Do") return;
      const name = o.operands.find((t) => t.kind === "name")?.value as string | undefined;
      if (!name) return;
      const xRef = xobjects?.get(PDFName.of(name));
      if (!(xRef instanceof PDFRef)) return;
      const obj = doc.context.lookup(xRef);
      if (!(obj instanceof PDFRawStream)) return;
      const subtype = obj.dict.get(PDFName.of("Subtype"))?.toString();

      if (subtype === "/Image") {
        const activeUserCtm = multiply(ctms[i] ?? IDENTITY, s.toPage);
        const canonCtm = multiply(activeUserCtm, toCanonical);
        const mapped = mapRect(
          [canonCtm[0], canonCtm[1], canonCtm[2], canonCtm[3], canonCtm[4], canonCtm[5]],
          { minX: 0, minY: 0, maxX: 1, maxY: 1 },
        );
        const wObj = obj.dict.lookupMaybe(PDFName.of("Width"), PDFNumber);
        const hObj = obj.dict.lookupMaybe(PDFName.of("Height"), PDFNumber);
        const bpcObj = obj.dict.lookupMaybe(PDFName.of("BitsPerComponent"), PDFNumber);
        const refObj: PageImageRef = { page: pageIndex, form: s.form, opIndex: i, name };
        const xKey = xRef.toString();
        out.push({
          id: `${pageIndex}:${s.form ?? "page"}:${i}:${name}`,
          ref: refObj,
          rect: {
            x: mapped.minX,
            y: mapped.minY,
            width: Math.max(0.5, mapped.maxX - mapped.minX),
            height: Math.max(0.5, mapped.maxY - mapped.minY),
          },
          pixelWidth: wObj?.asNumber() ?? 0,
          pixelHeight: hObj?.asNumber() ?? 0,
          colorSpace: describeColorSpace(obj.dict, doc.context),
          bitsPerComponent: bpcObj?.asNumber() ?? 8,
          shared: (counts.images.get(xKey) ?? 1) > 1,
          ctm: activeUserCtm,
        });
      } else if (subtype === "/Form") {
        const fKey = `${s.form ?? "page"}>${xRef.toString()}`;
        if (seenForms.has(fKey)) return;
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
          form: xRef.toString(),
          bytes: decodePDFRawStream(obj).decode(),
          resources: obj.dict.lookupMaybe(PDFName.of("Resources"), PDFDict) ?? s.resources,
          toPage: multiply(multiply(fm, ctms[i] ?? IDENTITY), s.toPage),
        });
      }
    });
  }
  return out;
}

/** Delete a single placed image invocation (`Do`) from its content stream. */
export function deletePageImage(doc: PDFDocument, ref: PageImageRef): PageImageEditResult {
  const loc = locateTargetStream(doc, ref);
  if (!loc.ok) return loc;
  const span = opSpanRange(loc.ops[ref.opIndex]!);
  if (!span) return { ok: false, reason: "Could not locate image operator bytes" };
  const next = spliceBytes(loc.bytes, span.start, span.end, new Uint8Array(0));
  storeStream(doc, loc.page, ref.form, next);
  return { ok: true };
}

function computeTransformDelta(
  page: ReturnType<PDFDocument["getPage"]>,
  active: Matrix,
  nextCanonicalRect: ImageRect,
): Matrix | null {
  const det = active[0] * active[3] - active[1] * active[2];
  if (Math.abs(det) < 1e-12) return null;
  const box = boxOf(page);
  const rot = normalizeQuarter(page.getRotation().angle);
  const toUser = canonicalToUser(box, rot);
  const targetCanon: Matrix = [
    Math.max(0.5, nextCanonicalRect.width),
    0,
    0,
    Math.max(0.5, nextCanonicalRect.height),
    nextCanonicalRect.x,
    nextCanonicalRect.y,
  ];
  const targetUser = multiply(targetCanon, toUser);
  const invActive = invertMatrix([active[0], active[1], active[2], active[3], active[4], active[5]]);
  return multiply(targetUser, invActive);
}

/** Replace one placed image with new PNG/JPEG image bytes, optionally fitting within the existing box. */
export async function replacePageImage(
  doc: PDFDocument,
  ref: PageImageRef,
  imageBytes: Uint8Array,
  mime: "image/png" | "image/jpeg",
  opts: { preserveAspect?: boolean } = {},
): Promise<PageImageEditResult> {
  const loc = locateTargetStream(doc, ref);
  if (!loc.ok) return loc;
  const span = opSpanRange(loc.ops[ref.opIndex]!);
  if (!span) return { ok: false, reason: "Could not locate image operator bytes" };

  const embedded = mime === "image/jpeg" ? await doc.embedJpg(imageBytes) : await doc.embedPng(imageBytes);
  await embedded.embed();
  const xobjs = ensureXObjectsDict(doc, loc.ownerDict);
  const nextName = allocateXObjectName(xobjs);
  xobjs.set(PDFName.of(nextName), embedded.ref);

  let replacementCmd = `/${nextName} Do`;
  if (opts.preserveAspect && embedded.width > 0 && embedded.height > 0) {
    const box = boxOf(loc.page);
    const rot = normalizeQuarter(loc.page.getRotation().angle);
    const toCanon = multiply(loc.ctm, userToCanonical(box, rot));
    const mapped = mapRect(
      [toCanon[0], toCanon[1], toCanon[2], toCanon[3], toCanon[4], toCanon[5]],
      { minX: 0, minY: 0, maxX: 1, maxY: 1 },
    );
    const curW = Math.max(0.5, mapped.maxX - mapped.minX);
    const curH = Math.max(0.5, mapped.maxY - mapped.minY);
    const aspect = embedded.width / embedded.height;
    let fitW = curW;
    let fitH = curW / aspect;
    if (fitH > curH) {
      fitH = curH;
      fitW = curH * aspect;
    }
    if (Math.abs(fitW - curW) > 0.2 || Math.abs(fitH - curH) > 0.2) {
      const delta = computeTransformDelta(loc.page, loc.ctm, {
        x: mapped.minX + (curW - fitW) / 2,
        y: mapped.minY + (curH - fitH) / 2,
        width: fitW,
        height: fitH,
      });
      if (delta) {
        replacementCmd = `q ${delta.map(fmtNum).join(" ")} cm /${nextName} Do Q`;
      }
    }
  }

  const next = spliceBytes(loc.bytes, span.start, span.end, enc.encode(replacementCmd));
  storeStream(doc, loc.page, ref.form, next);
  return { ok: true, newName: nextName };
}

/** Move or resize a placed image to match `nextCanonicalRect`. */
export function transformPageImage(
  doc: PDFDocument,
  ref: PageImageRef,
  nextCanonicalRect: ImageRect,
): PageImageEditResult {
  const loc = locateTargetStream(doc, ref);
  if (!loc.ok) return loc;
  const span = opSpanRange(loc.ops[ref.opIndex]!);
  if (!span) return { ok: false, reason: "Could not locate image operator bytes" };

  const delta = computeTransformDelta(loc.page, loc.ctm, nextCanonicalRect);
  if (!delta) {
    return { ok: false, reason: "Image has a degenerate CTM and cannot be transformed" };
  }

  const cmd = `q ${delta.map(fmtNum).join(" ")} cm /${ref.name} Do Q`;
  const next = spliceBytes(loc.bytes, span.start, span.end, enc.encode(cmd));
  storeStream(doc, loc.page, ref.form, next);
  return { ok: true };
}

/** Insert a new PNG/JPEG image onto `pageIndex` at `canonicalRect`. */
export async function insertPageImage(
  doc: PDFDocument,
  pageIndex: number,
  imageBytes: Uint8Array,
  mime: "image/png" | "image/jpeg",
  canonicalRect: ImageRect,
): Promise<PageImageEditResult> {
  if (pageIndex < 0 || pageIndex >= doc.getPageCount()) {
    return { ok: false, reason: "Page index out of range" };
  }
  const page = doc.getPage(pageIndex);
  const embedded = mime === "image/jpeg" ? await doc.embedJpg(imageBytes) : await doc.embedPng(imageBytes);
  await embedded.embed();
  const xobjs = ensureXObjectsDict(doc, page.node);
  const nextName = allocateXObjectName(xobjs);
  xobjs.set(PDFName.of(nextName), embedded.ref);

  const box = boxOf(page);
  const rot = normalizeQuarter(page.getRotation().angle);
  const toUser = canonicalToUser(box, rot);
  const targetCanon: Matrix = [
    Math.max(1, canonicalRect.width),
    0,
    0,
    Math.max(1, canonicalRect.height),
    canonicalRect.x,
    canonicalRect.y,
  ];
  const targetUser = multiply(targetCanon, toUser);
  const existing = pageContent(doc, page);

  // Only wrap existing stream in q..Q if q/Q stack is balanced so malformed streams don't break.
  const ops = operations(tokenize(existing));
  let depth = 0;
  let balanced = true;
  for (const o of ops) {
    if (o.op === "q") depth++;
    else if (o.op === "Q") {
      depth--;
      if (depth < 0) {
        balanced = false;
        break;
      }
    }
  }
  if (depth !== 0) balanced = false;

  const drawBytes = enc.encode(`\nq ${targetUser.map(fmtNum).join(" ")} cm /${nextName} Do Q\n`);
  const next = balanced && existing.length > 0
    ? concatChunks([enc.encode("q\n"), existing, enc.encode("\nQ"), drawBytes])
    : concatChunks([existing, drawBytes]);

  storeStream(doc, page, null, next);
  return { ok: true };
}

function concatChunks(chunks: readonly Uint8Array[]): Uint8Array {
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}
