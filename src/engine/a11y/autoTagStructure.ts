import { inlineImageTally, operations, tokenize, type Operation, type Token } from "../redaction/contentTokens";
import { IDENTITY, multiply, type Matrix } from "../redaction/textWalker";
import type { ReadingBlock } from "./readingOrder";

export interface AutoTagRun {
  btIndex: number;
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  fontSize: number;
  bold: boolean;
}

export interface AutoTagRuleBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface AnalyzedPage {
  fallback: boolean;
  reason?: string;
  width: number;
  height: number;
  runs: AutoTagRun[];
  rules: AutoTagRuleBox[];
}

export interface AutoTagTableCellPlan {
  runIndex: number;
  text: string;
  isHeader: boolean;
}

export interface AutoTagTablePlan {
  rows: AutoTagTableCellPlan[][];
}

export type AutoTagElementPlan =
  | { kind: "heading"; level: 1 | 2 | 3; runIndex: number; text: string }
  | { kind: "paragraph"; runIndex: number; text: string }
  | { kind: "list"; items: { runIndex: number; text: string }[] }
  | { kind: "table"; table: AutoTagTablePlan }
  | { kind: "figure" };

export interface AutoTagPagePlan {
  fallback: boolean;
  reason?: string;
  artifactRuns: Set<number>;
  runTagMap: Map<number, "H1" | "H2" | "H3" | "P" | "LI" | "TH" | "TD">;
  elements: AutoTagElementPlan[];
  headings: number;
  tables: number;
  lists: number;
  artifacts: number;
}

export interface AutoTagSegmentResult {
  fallback: boolean;
  reason?: string;
  bytes: Uint8Array;
  nextMcid: number;
  figureMcids: number[];
  mcidOfRun: Map<number, number>;
  hasArtifactInsideFigure: boolean;
}

const TEXT_SHOW_OPS = new Set(["Tj", "TJ", "'", '"']);
const LIST_ITEM_RE = /^(?:[•‣▪▫◦●○\-–—*]|\d{1,3}[.)]|\(?[A-Za-z][.)])\s+\S/;
const PAGE_NUM_RE = /^(?:page\s+)?\d{1,4}(?:\s*(?:\/|of)\s*\d{1,4})?$/i;
const BOLD_NAME_RE = /bold|black|heavy|demi|semibold/i;
const enc = new TextEncoder();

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

function opSpan(ops: readonly Operation[], from: number, to: number, raw: Uint8Array): Uint8Array {
  const first = ops[from]?.tokens[0];
  const lastTokens = ops[to]?.tokens;
  const last = lastTokens?.[lastTokens.length - 1];
  if (!first || !last || last.end <= first.start) return new Uint8Array(0);
  return raw.subarray(first.start, last.end);
}

function analyzePageRuns(
  raw: Uint8Array,
  width: number,
  height: number,
  isBoldFont?: (fontResourceName: string) => boolean,
): AnalyzedPage {
  const tokens = tokenize(raw);
  if (inlineImageTally(tokens).unterminated > 0) {
    return {
      fallback: true,
      reason: "page contains an unterminated inline image and kept whole-sheet figure wrapping",
      width,
      height,
      runs: [],
      rules: [],
    };
  }

  const ops = operations(tokens);
  const runs: AutoTagRun[] = [];
  const rules: AutoTagRuleBox[] = [];

  let ctm: Matrix = IDENTITY;
  const ctmStack: Matrix[] = [];
  let mcDepth = 0;
  let tfFont = "";
  let tfSize = 11;
  let renderMode = 0;
  let btIndex = 0;
  let pathPt: [number, number] | null = null;

  for (let i = 0; i < ops.length; i++) {
    const o = ops[i];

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
        if (cur.op === "BMC" || cur.op === "BDC") depth++;
        else if (cur.op === "EMC") depth--;
      }
      if (depth === 0) {
        i = endIdx;
        continue;
      }
      mcDepth += depth;
      continue;
    }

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
        const textParts: string[] = [];
        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        let maxEffSize = 0;
        let bold = false;

        for (let j = i; j <= etIdx; j++) {
          const cur = ops[j];
          ctm = updateCtm(cur, ctm, ctmStack);
          if (cur.op === "BT") {
            tm = IDENTITY;
            tlm = IDENTITY;
          } else if (cur.op === "Tf" && cur.operands.length >= 2) {
            if (cur.operands[0]?.kind === "name") tfFont = String(cur.operands[0].value ?? "");
            tfSize = Math.abs(numOp(cur.operands[1], 11)) || 11;
          } else if (cur.op === "Tr" && cur.operands.length >= 1) {
            renderMode = numOp(cur.operands[0], 0);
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
            const rm = multiply(tm, ctm);
            const sy = Math.hypot(rm[2], rm[3]) || Math.hypot(rm[0], rm[1]) || 1;
            const effSize = Math.max(1, tfSize * sy);
            if (effSize > maxEffSize) maxEffSize = effSize;
            const gx = rm[4];
            const gy = rm[5];
            const estW = Math.max(effSize * 0.6, part.length * effSize * 0.5);
            if (gx < minX) minX = gx;
            if (gy < minY) minY = gy;
            if (gx + estW > maxX) maxX = gx + estW;
            if (gy + effSize > maxY) maxY = gy + effSize;
            if (renderMode === 2 || BOLD_NAME_RE.test(tfFont) || (isBoldFont?.(tfFont) ?? false)) {
              bold = true;
            }
          }
        }

        if (hasTextShow) {
          const idx = btIndex++;
          const text = textParts.join(" ").replace(/\s+/g, " ").trim();
          if (text) {
            runs.push({
              btIndex: idx,
              text,
              x: Number.isFinite(minX) ? minX : 0,
              y: Number.isFinite(minY) ? minY : 0,
              width: Number.isFinite(maxX - minX) ? Math.max(1, maxX - minX) : 10,
              height: Number.isFinite(maxY - minY) ? Math.max(1, maxY - minY) : maxEffSize || 10,
              fontSize: maxEffSize || 11,
              bold,
            });
          }
        }
        i = etIdx;
        continue;
      }
    }

    ctm = updateCtm(o, ctm, ctmStack);
    if (o.op === "Tf" && o.operands.length >= 2) {
      if (o.operands[0]?.kind === "name") tfFont = String(o.operands[0].value ?? "");
      tfSize = Math.abs(numOp(o.operands[1], 11)) || 11;
    } else if (o.op === "Tr" && o.operands.length >= 1) {
      renderMode = numOp(o.operands[0], 0);
    } else if (o.op === "re" && o.operands.length >= 4) {
      const rx = numOp(o.operands[0], 0);
      const ry = numOp(o.operands[1], 0);
      const rw = numOp(o.operands[2], 0);
      const rh = numOp(o.operands[3], 0);
      const x0 = ctm[0] * rx + ctm[2] * ry + ctm[4];
      const y0 = ctm[1] * rx + ctm[3] * ry + ctm[5];
      const x1 = ctm[0] * (rx + rw) + ctm[2] * (ry + rh) + ctm[4];
      const y1 = ctm[1] * (rx + rw) + ctm[3] * (ry + rh) + ctm[5];
      rules.push({
        minX: Math.min(x0, x1),
        minY: Math.min(y0, y1),
        maxX: Math.max(x0, x1),
        maxY: Math.max(y0, y1),
      });
    } else if (o.op === "m" && o.operands.length >= 2) {
      const mx = numOp(o.operands[0], 0);
      const my = numOp(o.operands[1], 0);
      pathPt = [ctm[0] * mx + ctm[2] * my + ctm[4], ctm[1] * mx + ctm[3] * my + ctm[5]];
    } else if (o.op === "l" && o.operands.length >= 2 && pathPt) {
      const lx = numOp(o.operands[0], 0);
      const ly = numOp(o.operands[1], 0);
      const nx = ctm[0] * lx + ctm[2] * ly + ctm[4];
      const ny = ctm[1] * lx + ctm[3] * ly + ctm[5];
      rules.push({
        minX: Math.min(pathPt[0], nx),
        minY: Math.min(pathPt[1], ny),
        maxX: Math.max(pathPt[0], nx),
        maxY: Math.max(pathPt[1], ny),
      });
      pathPt = [nx, ny];
    }

    if (o.op === "BMC" || o.op === "BDC") mcDepth++;
    else if (o.op === "EMC") mcDepth = Math.max(0, mcDepth - 1);
  }

  return { fallback: false, width, height, runs, rules };
}

function normalizeBandText(s: string): string {
  return s.toLowerCase().replace(/\d+/g, "#").replace(/\s+/g, " ").trim();
}

function groupRows(runs: readonly AutoTagRun[]): AutoTagRun[][] {
  if (runs.length === 0) return [];
  const sorted = [...runs].sort((a, b) => b.y - a.y || a.x - b.x);
  const rows: AutoTagRun[][] = [];
  for (const r of sorted) {
    const prev = rows[rows.length - 1];
    if (prev && Math.abs(prev[0]!.y - r.y) <= Math.max(4, Math.min(prev[0]!.fontSize, r.fontSize) * 0.65)) {
      prev.push(r);
    } else {
      rows.push([r]);
    }
  }
  for (const row of rows) row.sort((a, b) => a.x - b.x);
  return rows;
}

function detectTables(
  runs: readonly AutoTagRun[],
  rules: readonly AutoTagRuleBox[],
): { used: Set<number>; tables: { minY: number; maxY: number; plan: AutoTagTablePlan }[] } {
  const used = new Set<number>();
  const tables: { minY: number; maxY: number; plan: AutoTagTablePlan }[] = [];
  const rows = groupRows(runs);
  const hasRules = rules.some((b) => b.maxX - b.minX >= 25 || b.maxY - b.minY >= 15);

  const alignedTo = (a: number, b: number) => Math.abs(a - b) <= 18;
  let i = 0;
  while (i < rows.length) {
    const startRow = rows[i]!;
    if (startRow.length < 2) {
      i++;
      continue;
    }
    const anchorXs = startRow.map((r) => r.x);
    let end = i;
    for (let j = i + 1; j < rows.length; j++) {
      const cand = rows[j]!;
      if (cand.length < 2) break;
      const dy = rows[j - 1]![0]!.y - cand[0]!.y;
      if (dy > Math.max(36, cand[0]!.fontSize * 3.2)) break;
      const matches = cand.filter((c) => anchorXs.some((ax) => alignedTo(c.x, ax))).length;
      if (matches < Math.min(2, cand.length)) break;
      end = j;
    }
    const rowCount = end - i + 1;
    if (rowCount >= (hasRules ? 2 : 3)) {
      const tableRows = rows.slice(i, end + 1);
      const minY = Math.min(...tableRows.flat().map((r) => r.y));
      const maxY = Math.max(...tableRows.flat().map((r) => r.y + r.height));
      const inRuleArea =
        !hasRules ||
        rules.some((rb) => rb.maxX >= Math.min(...tableRows.flat().map((r) => r.x)) - 20 && rb.maxY >= minY - 20 && rb.minY <= maxY + 20);
      if (inRuleArea) {
        const planRows: AutoTagTableCellPlan[][] = tableRows.map((row, ri) =>
          row.map((cell) => {
            used.add(cell.btIndex);
            return { runIndex: cell.btIndex, text: cell.text, isHeader: ri === 0 };
          }),
        );
        tables.push({ minY, maxY, plan: { rows: planRows } });
        i = end + 1;
        continue;
      }
    }
    i++;
  }

  return { used, tables };
}

function medianBodySize(runs: readonly AutoTagRun[]): number {
  const sizes: number[] = [];
  for (const r of runs) {
    const reps = Math.max(1, Math.min(40, Math.round(r.text.length / 4)));
    for (let k = 0; k < reps; k++) sizes.push(r.fontSize);
  }
  if (sizes.length === 0) return 11;
  sizes.sort((a, b) => a - b);
  return sizes[Math.floor(sizes.length / 2)]!;
}

function orderByReading(
  runs: readonly AutoTagRun[],
  customBlocks?: readonly ReadingBlock[],
): AutoTagRun[] {
  if (customBlocks && customBlocks.length > 0) {
    const assigned = new Map<number, number>();
    for (const r of runs) {
      let bestIdx = Number.MAX_SAFE_INTEGER;
      let bestDist = Infinity;
      customBlocks.forEach((b, bi) => {
        const cx = r.x + r.width * 0.5;
        const cy = r.y + r.height * 0.5;
        const bx = b.rect.x + b.rect.width * 0.5;
        const by = b.rect.y + b.rect.height * 0.5;
        const d = Math.hypot(cx - bx, cy - by);
        const textBonus = b.text && r.text && (b.text.includes(r.text) || r.text.includes(b.text)) ? -200 : 0;
        const score = d + textBonus;
        if (score < bestDist) {
          bestDist = score;
          bestIdx = bi;
        }
      });
      assigned.set(r.btIndex, bestIdx);
    }
    return [...runs].sort((a, b) => {
      const oa = assigned.get(a.btIndex) ?? Number.MAX_SAFE_INTEGER;
      const ob = assigned.get(b.btIndex) ?? Number.MAX_SAFE_INTEGER;
      if (oa !== ob) return oa - ob;
      return b.y - a.y || a.x - b.x;
    });
  }
  return [...runs].sort((a, b) => {
    if (Math.abs(a.y - b.y) > Math.max(4, Math.min(a.fontSize, b.fontSize) * 0.5)) return b.y - a.y;
    return a.x - b.x;
  });
}

/**
 * Analyze all pages jointly so cross-page repeating headers/footers become `/Artifact`
 * and headings/tables/lists/paragraphs are tagged per visual reading order.
 */
export function buildAutoTagPlan(
  pages: readonly {
    raw: Uint8Array;
    width: number;
    height: number;
    isBoldFont?: (fontResourceName: string) => boolean;
  }[],
  customOrderByPage?: Record<number, readonly ReadingBlock[]>,
): AutoTagPagePlan[] {
  const analyzed = pages.map((p) => analyzePageRuns(p.raw, p.width, p.height, p.isBoldFont));

  const bandPages = new Map<string, Set<number>>();
  analyzed.forEach((pg, pi) => {
    if (pg.fallback) return;
    const topCut = pg.height * 0.9;
    const botCut = pg.height * 0.08;
    for (const r of pg.runs) {
      if (r.y >= topCut || r.y <= botCut) {
        const key = normalizeBandText(r.text);
        if (!key) continue;
        let set = bandPages.get(key);
        if (!set) {
          set = new Set<number>();
          bandPages.set(key, set);
        }
        set.add(pi);
      }
    }
  });

  return analyzed.map((pg, pi) => {
    if (pg.fallback) {
      return {
        fallback: true,
        reason: pg.reason,
        artifactRuns: new Set(),
        runTagMap: new Map(),
        elements: [],
        headings: 0,
        tables: 0,
        lists: 0,
        artifacts: 0,
      };
    }

    const artifactRuns = new Set<number>();
    const topCut = pg.height * 0.9;
    const botCut = pg.height * 0.08;
    for (const r of pg.runs) {
      if (r.y >= topCut || r.y <= botCut) {
        const key = normalizeBandText(r.text);
        const repeated = (bandPages.get(key)?.size ?? 0) >= 2;
        const pageNum = r.text.length <= 24 && PAGE_NUM_RE.test(r.text);
        if (repeated || pageNum) {
          artifactRuns.add(r.btIndex);
        }
      }
    }

    const bodyRuns = pg.runs.filter((r) => !artifactRuns.has(r.btIndex));
    const bodySize = medianBodySize(bodyRuns);
    const { used: tableRuns, tables } = detectTables(bodyRuns, pg.rules);
    const orderedNonTable = orderByReading(
      bodyRuns.filter((r) => !tableRuns.has(r.btIndex)),
      customOrderByPage?.[pi],
    );

    const runTagMap = new Map<number, "H1" | "H2" | "H3" | "P" | "LI" | "TH" | "TD">();
    for (const t of tables) {
      for (const row of t.plan.rows) {
        for (const cell of row) runTagMap.set(cell.runIndex, cell.isHeader ? "TH" : "TD");
      }
    }

    interface PositionedEl {
      y: number;
      el: AutoTagElementPlan;
    }
    const items: PositionedEl[] = [];
    let headings = 0;
    let lists = 0;
    let pendingList: { y: number; items: { runIndex: number; text: string }[] } | null = null;

    const flushList = () => {
      if (!pendingList) return;
      items.push({ y: pendingList.y, el: { kind: "list", items: pendingList.items } });
      lists++;
      pendingList = null;
    };

    for (const r of orderedNonTable) {
      if (LIST_ITEM_RE.test(r.text)) {
        runTagMap.set(r.btIndex, "LI");
        if (!pendingList) pendingList = { y: r.y, items: [] };
        pendingList.items.push({ runIndex: r.btIndex, text: r.text });
        continue;
      }
      flushList();

      let level: 1 | 2 | 3 | null = null;
      if (r.text.length <= 160) {
        if (r.fontSize >= bodySize * 1.6 && r.fontSize >= 15) level = 1;
        else if (r.fontSize >= bodySize * 1.25 && r.fontSize >= 12) level = 2;
        else if (r.fontSize >= bodySize * 1.08 || (r.bold && r.text.length <= 90 && r.fontSize >= bodySize * 0.96)) level = 3;
      }
      if (level !== null) {
        const tag = level === 1 ? "H1" : level === 2 ? "H2" : "H3";
        runTagMap.set(r.btIndex, tag);
        headings++;
        items.push({ y: r.y, el: { kind: "heading", level, runIndex: r.btIndex, text: r.text } });
      } else {
        runTagMap.set(r.btIndex, "P");
        items.push({ y: r.y, el: { kind: "paragraph", runIndex: r.btIndex, text: r.text } });
      }
    }
    flushList();

    for (const t of tables) {
      items.push({ y: t.maxY, el: { kind: "table", table: t.plan } });
    }

    if (!customOrderByPage?.[pi]?.length) {
      items.sort((a, b) => b.y - a.y);
    }

    const elements: AutoTagElementPlan[] = items.map((x) => x.el);
    elements.push({ kind: "figure" });

    return {
      fallback: false,
      artifactRuns,
      runTagMap,
      elements,
      headings,
      tables: tables.length,
      lists,
      artifacts: artifactRuns.size,
    };
  });
}

/**
 * Rewrite `raw` PDF page content stream marking repeating header/footer runs `/Artifact`,
 * semantic text runs with `/<Tag> <</MCID n>> BDC ... EMC`, and non-text graphics `/Figure`.
 */
export function segmentPageWithAutoTags(raw: Uint8Array, plan: AutoTagPagePlan): AutoTagSegmentResult {
  if (plan.fallback) {
    return {
      fallback: true,
      reason: plan.reason,
      bytes: new Uint8Array(0),
      nextMcid: 0,
      figureMcids: [],
      mcidOfRun: new Map(),
      hasArtifactInsideFigure: false,
    };
  }

  const tokens = tokenize(raw);
  if (inlineImageTally(tokens).unterminated > 0) {
    return {
      fallback: true,
      reason: "page contains an unterminated inline image and kept whole-sheet figure wrapping",
      bytes: new Uint8Array(0),
      nextMcid: 0,
      figureMcids: [],
      mcidOfRun: new Map(),
      hasArtifactInsideFigure: false,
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
  const mcidOfRun = new Map<number, number>();
  let hasArtifactInsideFigure = false;
  let btIndex = 0;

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

  let mcDepth = 0;
  for (let i = 0; i < ops.length; i++) {
    const o = ops[i];

    if (
      mcDepth === 0 &&
      (o.op === "BMC" || o.op === "BDC") &&
      o.operands[0]?.kind === "name" &&
      o.operands[0].value === "Artifact"
    ) {
      let depth = 1;
      let endIdx = i;
      while (endIdx + 1 < ops.length && depth > 0) {
        endIdx++;
        const cur = ops[endIdx];
        if (cur.op === "BMC" || cur.op === "BDC") depth++;
        else if (cur.op === "EMC") depth--;
      }
      if (depth === 0) {
        closeFigure();
        pushBytes(enc.encode("\n"));
        pushBytes(opSpan(ops, i, endIdx, raw));
        pushBytes(enc.encode("\n"));
        i = endIdx;
        continue;
      }
      openFigure();
      pushBytes(opSpan(ops, i, i, raw));
      mcDepth += depth;
      continue;
    }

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
        let hasTextShow = false;
        for (let j = i; j <= etIdx; j++) {
          if (TEXT_SHOW_OPS.has(ops[j].op)) {
            hasTextShow = true;
            break;
          }
        }
        if (hasTextShow) {
          closeFigure();
          const idx = btIndex++;
          if (plan.artifactRuns.has(idx)) {
            pushBytes(enc.encode("\n/Artifact BMC\n"));
            pushBytes(opSpan(ops, i, etIdx, raw));
            pushBytes(enc.encode("\nEMC\n"));
          } else {
            const tag = plan.runTagMap.get(idx) ?? "P";
            const mcid = nextMcid++;
            mcidOfRun.set(idx, mcid);
            pushBytes(enc.encode(`\n/${tag} <</MCID ${mcid}>> BDC\n`));
            pushBytes(opSpan(ops, i, etIdx, raw));
            pushBytes(enc.encode("\nEMC\n"));
          }
          i = etIdx;
          continue;
        }
        openFigure();
        pushBytes(opSpan(ops, i, etIdx, raw));
        i = etIdx;
        continue;
      }
    }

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

  return {
    fallback: false,
    bytes: out,
    nextMcid,
    figureMcids,
    mcidOfRun,
    hasArtifactInsideFigure,
  };
}
