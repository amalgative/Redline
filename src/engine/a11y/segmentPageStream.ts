import { inlineImageTally, operations, tokenize, type Operation, type Token } from "../redaction/contentTokens";
import { IDENTITY, multiply, type Matrix } from "../redaction/textWalker";

export interface StreamRect {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface SegmentedParagraph {
  mcid: number;
  text: string;
}

export type SegmentResult =
  | { fallback: true; reason: string }
  | {
      fallback: false;
      bytes: Uint8Array;
      nextMcid: number;
      figureMcids: number[];
      titleParagraphs: SegmentedParagraph[];
      bodyParagraphs: SegmentedParagraph[];
      titleText: string;
      hasArtifactOutsideFigure: boolean;
      hasArtifactInsideFigure: boolean;
    };

const TEXT_SHOW_OPS = new Set(["Tj", "TJ", "'", '"']);
const enc = new TextEncoder();

function opSpan(ops: readonly Operation[], from: number, to: number, raw: Uint8Array): Uint8Array {
  const first = ops[from]?.tokens[0];
  const lastTokens = ops[to]?.tokens;
  const last = lastTokens?.[lastTokens.length - 1];
  if (!first || !last || last.end <= first.start) return new Uint8Array(0);
  return raw.subarray(first.start, last.end);
}

function numOp(tok: Token | undefined, fallback = 0): number {
  return tok?.kind === "number" && typeof tok.value === "number" && Number.isFinite(tok.value) ? tok.value : fallback;
}

function updateCtm(o: Operation, ctm: Matrix, stack: Matrix[]): Matrix {
  if (o.op === "q") {
    stack.push(ctm);
    return ctm;
  }
  if (o.op === "Q") {
    return stack.pop() ?? ctm;
  }
  if (o.op === "cm" && o.operands.length >= 6) {
    const m: Matrix = [
      numOp(o.operands[0], 1),
      numOp(o.operands[1], 0),
      numOp(o.operands[2], 0),
      numOp(o.operands[3], 1),
      numOp(o.operands[4], 0),
      numOp(o.operands[5], 0),
    ];
    return multiply(m, ctm);
  }
  return ctm;
}

function decodeTokenText(tok: Token): string {
  const v = tok.value;
  if (v instanceof Uint8Array) {
    if (v.length >= 2 && v[0] === 0xfe && v[1] === 0xff) {
      let out = "";
      for (let i = 2; i + 1 < v.length; i += 2) {
        out += String.fromCharCode((v[i] << 8) | v[i + 1]);
      }
      return out;
    }
    let out = "";
    for (let i = 0; i < v.length; i++) {
      const c = v[i];
      if ((c >= 0x20 && c <= 0x7e) || c >= 0xa0) out += String.fromCharCode(c);
    }
    return out;
  }
  return typeof v === "string" ? v : "";
}

function extractShowText(o: Operation): string {
  if (o.op === "TJ") {
    let out = "";
    for (const tok of o.tokens) {
      if (tok.kind === "string" || tok.kind === "hex") out += decodeTokenText(tok);
      else if (tok.kind === "number" && typeof tok.value === "number" && tok.value <= -180 && out && !out.endsWith(" ")) {
        out += " ";
      }
    }
    return out;
  }
  let out = "";
  for (const tok of o.operands) {
    if (tok.kind === "string" || tok.kind === "hex") out += decodeTokenText(tok);
  }
  return out;
}

function pointInRect(x: number, y: number, r: StreamRect): boolean {
  return x >= r.minX && x <= r.maxX && y >= r.minY && y <= r.maxY;
}

/**
 * Split a balanced PDF content stream into content-stream-order `/P` paragraphs
 * for text objects (`BT..ET`), top-level `/Artifact` blocks untouched outside
 * figures, and multi-MCID `/Figure` spans for all non-text graphics.
 *
 * Returns `{ fallback: true }` when unterminated inline images are present so
 * callers can preserve Phase 1 whole-stream wrapping safely.
 */
export function segmentPageStream(
  raw: Uint8Array,
  titleBlockRect?: StreamRect | null,
): SegmentResult {
  const tokens = tokenize(raw);
  if (inlineImageTally(tokens).unterminated > 0) {
    return {
      fallback: true,
      reason: "page contains an unterminated inline image and kept whole-sheet figure wrapping",
    };
  }

  const ops = operations(tokens);
  const chunks: Uint8Array[] = [];
  const pushBytes = (b: Uint8Array) => {
    if (b.length) chunks.push(b);
  };

  let nextMcid = 0;
  let figureOpen = false;
  const figureMcids: number[] = [];
  const titleParagraphs: SegmentedParagraph[] = [];
  const bodyParagraphs: SegmentedParagraph[] = [];
  let hasArtifactOutsideFigure = false;
  let hasArtifactInsideFigure = false;

  const openFigure = () => {
    if (figureOpen) return;
    const mcid = nextMcid++;
    figureMcids.push(mcid);
    pushBytes(enc.encode(`\n/Figure <</MCID ${mcid}>> BDC\n`));
    figureOpen = true;
  };
  const closeFigure = () => {
    if (!figureOpen) return;
    pushBytes(enc.encode("\nEMC\n"));
    figureOpen = false;
  };

  let ctm: Matrix = IDENTITY;
  const ctmStack: Matrix[] = [];
  let mcDepth = 0;

  for (let i = 0; i < ops.length; i++) {
    const o = ops[i];

    // Top-level /Artifact blocks stay outside /Figure so PDF/UA-1 does not flag
    // an artifact nested inside a Figure structure element.
    if (
      mcDepth === 0 &&
      (o.op === "BMC" || o.op === "BDC") &&
      o.operands[0]?.kind === "name" &&
      o.operands[0].value === "Artifact"
    ) {
      let depth = 1;
      let endIdx = i;
      ctm = updateCtm(o, ctm, ctmStack);
      while (endIdx + 1 < ops.length && depth > 0) {
        endIdx++;
        const cur = ops[endIdx];
        ctm = updateCtm(cur, ctm, ctmStack);
        if (cur.op === "BMC" || cur.op === "BDC") {
          depth++;
          if (cur.operands[0]?.kind === "name" && cur.operands[0].value === "Artifact") {
            hasArtifactOutsideFigure = true;
          }
        } else if (cur.op === "EMC") depth--;
      }
      if (depth === 0) {
        closeFigure();
        pushBytes(enc.encode("\n"));
        pushBytes(opSpan(ops, i, endIdx, raw));
        pushBytes(enc.encode("\n"));
        hasArtifactOutsideFigure = true;
        i = endIdx;
        continue;
      }
      // Should not occur because readPage verified balance, but keep safe.
      openFigure();
      pushBytes(opSpan(ops, i, i, raw));
      mcDepth += depth;
      continue;
    }

    // Top-level text object (`BT..ET`) without nested marked content: turn into /P.
    if (mcDepth === 0 && o.op === "BT") {
      let etIdx = -1;
      let hasMarkedContent = false;
      for (let j = i + 1; j < ops.length; j++) {
        const cur = ops[j];
        if (cur.op === "BMC" || cur.op === "BDC" || cur.op === "EMC") hasMarkedContent = true;
        if (cur.op === "ET") {
          etIdx = j;
          break;
        }
      }
      if (etIdx !== -1 && !hasMarkedContent) {
        let tm: Matrix = IDENTITY;
        let tlm: Matrix = IDENTITY;
        let tl = 0;
        let hasTextShow = false;
        let inTitleBlock = false;
        const textParts: string[] = [];

        for (let j = i; j <= etIdx; j++) {
          const cur = ops[j];
          ctm = updateCtm(cur, ctm, ctmStack);
          if (cur.op === "BT") {
            tm = IDENTITY;
            tlm = IDENTITY;
          } else if (cur.op === "TL" && cur.operands.length >= 1) {
            tl = numOp(cur.operands[0], 0);
          } else if (cur.op === "Tm" && cur.operands.length >= 6) {
            tm = [
              numOp(cur.operands[0], 1),
              numOp(cur.operands[1], 0),
              numOp(cur.operands[2], 0),
              numOp(cur.operands[3], 1),
              numOp(cur.operands[4], 0),
              numOp(cur.operands[5], 0),
            ];
            tlm = tm;
          } else if ((cur.op === "Td" || cur.op === "TD") && cur.operands.length >= 2) {
            const tx = numOp(cur.operands[0], 0);
            const ty = numOp(cur.operands[1], 0);
            if (cur.op === "TD") tl = -ty;
            tlm = multiply([1, 0, 0, 1, tx, ty], tlm);
            tm = tlm;
          } else if (cur.op === "T*") {
            tlm = multiply([1, 0, 0, 1, 0, -tl], tlm);
            tm = tlm;
          } else if (TEXT_SHOW_OPS.has(cur.op)) {
            if (cur.op === "'" || cur.op === '"') {
              tlm = multiply([1, 0, 0, 1, 0, -tl], tlm);
              tm = tlm;
            }
            hasTextShow = true;
            const part = extractShowText(cur);
            if (part) textParts.push(part);
            if (titleBlockRect) {
              const rm = multiply(tm, ctm);
              if (pointInRect(rm[4], rm[5], titleBlockRect)) inTitleBlock = true;
            }
          }
        }

        if (hasTextShow) {
          closeFigure();
          const mcid = nextMcid++;
          pushBytes(enc.encode(`\n/P <</MCID ${mcid}>> BDC\n`));
          pushBytes(opSpan(ops, i, etIdx, raw));
          pushBytes(enc.encode("\nEMC\n"));
          const para: SegmentedParagraph = {
            mcid,
            text: textParts.join(" ").replace(/\s+/g, " ").trim(),
          };
          if (inTitleBlock) titleParagraphs.push(para);
          else bodyParagraphs.push(para);
          i = etIdx;
          continue;
        }
        // Empty BT..ET: emit inside /Figure without creating an empty /P element.
        openFigure();
        pushBytes(opSpan(ops, i, etIdx, raw));
        i = etIdx;
        continue;
      }
    }

    ctm = updateCtm(o, ctm, ctmStack);
    if (o.op === "BMC" || o.op === "BDC") {
      mcDepth++;
      if (o.operands[0]?.kind === "name" && o.operands[0].value === "Artifact") {
        hasArtifactInsideFigure = true;
      }
    } else if (o.op === "EMC") mcDepth = Math.max(0, mcDepth - 1);

    const hasContentToken =
      o.op !== "" || o.tokens.some((t) => t.kind !== "space" && t.kind !== "comment");
    if (hasContentToken) openFigure();
    pushBytes(opSpan(ops, i, i, raw));
  }

  closeFigure();

  const totalLen = chunks.reduce((n, c) => n + c.length, 0);
  const out = new Uint8Array(totalLen);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }

  const titleText = titleParagraphs
    .map((p) => p.text)
    .filter(Boolean)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();

  return {
    fallback: false,
    bytes: out,
    nextMcid,
    figureMcids,
    titleParagraphs,
    bodyParagraphs,
    titleText,
    hasArtifactOutsideFigure,
    hasArtifactInsideFigure,
  };
}
