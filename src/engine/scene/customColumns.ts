/**
 * Typed & Formula Custom Columns for the Markups List and Takeoff Exports.
 *
 * Parses and evaluates spreadsheet-style formulas (`Area * UnitCost`,
 * `IF(Area > 100, Area * 1.05, Area * 1.10)`, `ROUND(Volume * 1.08, 2)`)
 * using a recursive-descent parser with zero `eval()`.
 */

import { resolveCalibration, type DocCalibration } from "../measure/calibration";
import {
  computeMeasurement,
  interpretedMeasurement,
  measureAnchor,
  riseOf,
  slopeOf,
} from "../measure/measurement";
import type { MarkupCustomColumn } from "../settings/schema";
import { markupBounds, type Markup } from "./markup";

export interface CustomColEval {
  /** Human-readable formatted value for UI / CSV / PDF export. */
  text: string;
  /** Numeric value when applicable (numbers, evaluated formulas, or parseable numbers). */
  num: number | null;
  /** Error description if a formula failed to parse or evaluate. */
  error?: string;
}

const BUILTIN_VAR_NAMES = new Set([
  "length",
  "area",
  "volume",
  "wallarea",
  "count",
  "depth",
  "rise",
  "slope",
  "width",
  "height",
  "page",
]);

function normalizeVarName(s: string): string {
  return s.trim().toLowerCase().replace(/[\s_-]+/g, "");
}

export function markupMetricValues(m: Markup, cal: DocCalibration | null): Record<string, number> {
  const anchor = measureAnchor(m);
  const resolved = cal ? resolveCalibration(cal, m.page ?? 0, anchor ?? undefined) : undefined;
  const meas = interpretedMeasurement(m, resolved) ?? computeMeasurement(m, resolved);
  const bounds = markupBounds(m);
  const rawW = bounds.maxX - bounds.minX;
  const rawH = bounds.maxY - bounds.minY;

  let length = 0;
  let area = 0;
  let volume = 0;
  let wallArea = 0;
  const depth = typeof m.depth === "number" && Number.isFinite(m.depth) ? m.depth : 0;

  if (meas) {
    if (meas.kind === "length") {
      length = meas.value;
      if (depth > 0) wallArea = meas.value * depth;
    } else if (meas.kind === "area") {
      area = meas.value;
      if (depth > 0) volume = meas.value * depth;
    }
  }

  const count = m.type === "count" ? 1 : 0;
  const rise = riseOf(m, resolved) ?? 0;
  const slope = slopeOf(m, resolved) ?? 0;
  const width = resolved ? rawW * resolved.scaleX : rawW;
  const height = resolved ? rawH * resolved.scaleY : rawH;
  const page = (m.page ?? 0) + 1;

  return {
    length,
    area,
    volume,
    wallarea: wallArea,
    count,
    depth,
    rise,
    slope,
    width,
    height,
    page,
  };
}

export function formatCustomNumber(n: number, col: Pick<MarkupCustomColumn, "decimals" | "currency" | "unit">): string {
  if (!Number.isFinite(n)) return "";
  const decimals = Math.max(0, Math.min(6, Math.round(col.decimals ?? 2)));
  const formatted = n.toLocaleString("en-US", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
  const prefix = col.currency ?? "";
  const unit = col.unit?.trim() ?? "";
  return `${prefix}${formatted}${unit ? ` ${unit}` : ""}`;
}

/* ── Formula tokenizer & parser ──────────────────────────────────────────── */

type Tok =
  | { kind: "num"; value: number }
  | { kind: "str"; value: string }
  | { kind: "ident"; value: string }
  | { kind: "var"; value: string }
  | { kind: "op"; value: string }
  | { kind: "paren"; value: "(" | ")" }
  | { kind: "comma" };

function tokenizeFormula(input: string): { tokens: Tok[]; error?: string } {
  const tokens: Tok[] = [];
  let i = 0;
  const n = input.length;

  while (i < n) {
    const ch = input[i]!;
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === "(" || ch === ")") {
      tokens.push({ kind: "paren", value: ch });
      i++;
      continue;
    }
    if (ch === ",") {
      tokens.push({ kind: "comma" });
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      let j = i + 1;
      let str = "";
      while (j < n && input[j] !== quote) {
        if (input[j] === "\\" && j + 1 < n) {
          str += input[j + 1];
          j += 2;
        } else {
          str += input[j];
          j++;
        }
      }
      if (j >= n) return { tokens: [], error: "Unclosed string literal" };
      tokens.push({ kind: "str", value: str });
      i = j + 1;
      continue;
    }
    if (ch === "[") {
      const end = input.indexOf("]", i + 1);
      if (end < 0) return { tokens: [], error: "Unclosed '[' in column reference" };
      const inner = input.slice(i + 1, end).trim();
      if (!inner) return { tokens: [], error: "Empty column reference []" };
      tokens.push({ kind: "var", value: inner });
      i = end + 1;
      continue;
    }
    const two = input.slice(i, i + 2);
    if (two === "<=" || two === ">=" || two === "==" || two === "!=") {
      tokens.push({ kind: "op", value: two });
      i += 2;
      continue;
    }
    if (ch === "+" || ch === "-" || ch === "*" || ch === "/" || ch === "<" || ch === ">" || ch === "=") {
      tokens.push({ kind: "op", value: ch === "=" ? "==" : ch });
      i++;
      continue;
    }
    if (/[0-9.]/.test(ch)) {
      let j = i;
      let dots = 0;
      while (j < n && /[0-9.]/.test(input[j]!)) {
        if (input[j] === ".") dots++;
        j++;
      }
      if (dots > 1) return { tokens: [], error: `Invalid number '${input.slice(i, j)}'` };
      const num = Number(input.slice(i, j));
      if (!Number.isFinite(num)) return { tokens: [], error: `Invalid number '${input.slice(i, j)}'` };
      tokens.push({ kind: "num", value: num });
      i = j;
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      let j = i + 1;
      while (j < n && /[A-Za-z0-9_]/.test(input[j]!)) j++;
      tokens.push({ kind: "ident", value: input.slice(i, j) });
      i = j;
      continue;
    }
    return { tokens: [], error: `Unexpected character '${ch}'` };
  }

  return { tokens };
}

type ExprNode =
  | { kind: "num"; value: number }
  | { kind: "str"; value: string }
  | { kind: "var"; name: string }
  | { kind: "unary"; op: "+" | "-"; arg: ExprNode }
  | { kind: "binary"; op: string; left: ExprNode; right: ExprNode }
  | { kind: "call"; fn: string; args: ExprNode[] };

const SUPPORTED_FNS: Record<string, { min: number; max: number }> = {
  ROUND: { min: 1, max: 2 },
  ROUNDUP: { min: 1, max: 2 },
  ROUNDDOWN: { min: 1, max: 2 },
  CLAMP: { min: 3, max: 3 },
  MOD: { min: 2, max: 2 },
  AND: { min: 1, max: 32 },
  OR: { min: 1, max: 32 },
  NOT: { min: 1, max: 1 },
  IFERROR: { min: 2, max: 2 },
  RATE: { min: 1, max: 1 },
  CEIL: { min: 1, max: 1 },
  FLOOR: { min: 1, max: 1 },
  ABS: { min: 1, max: 1 },
  MIN: { min: 1, max: 32 },
  MAX: { min: 1, max: 32 },
  IF: { min: 3, max: 3 },
  POW: { min: 2, max: 2 },
  SQRT: { min: 1, max: 1 },
};

function parseFormula(expr: string): { node?: ExprNode; error?: string } {
  const trimmed = expr.trim();
  if (!trimmed) return { error: "Formula is empty" };
  const stripped = trimmed.startsWith("=") ? trimmed.slice(1).trim() : trimmed;
  if (!stripped) return { error: "Formula is empty" };

  const { tokens, error } = tokenizeFormula(stripped);
  if (error) return { error };
  if (tokens.length === 0) return { error: "Formula is empty" };

  let pos = 0;
  const peek = () => tokens[pos];
  const consume = () => tokens[pos++];

  function parseComparison(): ExprNode {
    let left = parseAddSub();
    while (pos < tokens.length) {
      const t = peek();
      if (t?.kind === "op" && (t.value === "<" || t.value === "<=" || t.value === ">" || t.value === ">=" || t.value === "==" || t.value === "!=")) {
        consume();
        const right = parseAddSub();
        left = { kind: "binary", op: t.value, left, right };
      } else {
        break;
      }
    }
    return left;
  }

  function parseAddSub(): ExprNode {
    let left = parseMulDiv();
    while (pos < tokens.length) {
      const t = peek();
      if (t?.kind === "op" && (t.value === "+" || t.value === "-")) {
        consume();
        const right = parseMulDiv();
        left = { kind: "binary", op: t.value, left, right };
      } else {
        break;
      }
    }
    return left;
  }

  function parseMulDiv(): ExprNode {
    let left = parseUnary();
    while (pos < tokens.length) {
      const t = peek();
      if (t?.kind === "op" && (t.value === "*" || t.value === "/")) {
        consume();
        const right = parseUnary();
        left = { kind: "binary", op: t.value, left, right };
      } else {
        break;
      }
    }
    return left;
  }

  function parseUnary(): ExprNode {
    const t = peek();
    if (t?.kind === "op" && (t.value === "+" || t.value === "-")) {
      consume();
      return { kind: "unary", op: t.value, arg: parseUnary() };
    }
    return parsePrimary();
  }

  function parsePrimary(): ExprNode {
    const t = peek();
    if (!t) throw new Error("Unexpected end of formula");
    if (t.kind === "num") {
      consume();
      return { kind: "num", value: t.value };
    }
    if (t.kind === "str") {
      consume();
      return { kind: "str", value: t.value };
    }
    if (t.kind === "var") {
      consume();
      return { kind: "var", name: t.value };
    }
    if (t.kind === "ident") {
      consume();
      const next = peek();
      if (next?.kind === "paren" && next.value === "(") {
        consume(); // '('
        const fn = t.value.toUpperCase();
        const spec = SUPPORTED_FNS[fn];
        if (!spec) throw new Error(`Unknown function '${t.value}'`);
        const args: ExprNode[] = [];
        const closeImmediately = peek();
        if (closeImmediately?.kind === "paren" && closeImmediately.value === ")") {
          consume();
        } else {
          while (true) {
            args.push(parseComparison());
            const sep = peek();
            if (sep?.kind === "comma") {
              consume();
              continue;
            }
            if (sep?.kind === "paren" && sep.value === ")") {
              consume();
              break;
            }
            throw new Error(`Expected ',' or ')' in ${fn}(...)`);
          }
        }
        if (args.length < spec.min || args.length > spec.max) {
          throw new Error(`${fn}() expects ${spec.min === spec.max ? spec.min : `${spec.min}-${spec.max}`} arguments`);
        }
        return { kind: "call", fn, args };
      }
      return { kind: "var", name: t.value };
    }
    if (t.kind === "paren" && t.value === "(") {
      consume();
      const inner = parseComparison();
      const close = consume();
      if (close?.kind !== "paren" || close.value !== ")") {
        throw new Error("Missing closing ')'");
      }
      return inner;
    }
    throw new Error("Unexpected token in formula");
  }

  try {
    const node = parseComparison();
    if (pos < tokens.length) {
      return { error: "Unexpected trailing tokens in formula" };
    }
    return { node };
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Invalid formula" };
  }
}

function collectVarRefs(node: ExprNode, out: Set<string>): void {
  switch (node.kind) {
    case "var":
      out.add(normalizeVarName(node.name));
      return;
    case "unary":
      collectVarRefs(node.arg, out);
      return;
    case "binary":
      collectVarRefs(node.left, out);
      collectVarRefs(node.right, out);
      return;
    case "call":
      for (const a of node.args) collectVarRefs(a, out);
  }
}

function findColumnByVar(varNorm: string, columns: readonly MarkupCustomColumn[]): MarkupCustomColumn | undefined {
  return columns.find((c) => normalizeVarName(c.name) === varNorm);
}

/** Validate a formula string for syntax, variable references, and circular column dependencies. */
export function validateFormula(
  expr: string,
  columns: readonly MarkupCustomColumn[],
  selfId?: string,
): string | null {
  if (!expr.trim()) return "Enter a formula (e.g. Area * UnitCost)";
  const parsed = parseFormula(expr);
  if (parsed.error || !parsed.node) return parsed.error ?? "Invalid formula";

  const refs = new Set<string>();
  collectVarRefs(parsed.node, refs);
  for (const ref of refs) {
    if (BUILTIN_VAR_NAMES.has(ref)) continue;
    const match = findColumnByVar(ref, columns);
    if (!match) return `Unknown field '${ref}'`;
    if (selfId && match.id === selfId) return "Formula cannot reference its own column";
  }

  if (selfId) {
    const visiting = new Set<string>([selfId]);
    const hasCycle = (colId: string): boolean => {
      const c = columns.find((x) => x.id === colId);
      if (!c || (c.type ?? "text") !== "formula" || !c.formula) return false;
      const p = parseFormula(c.formula);
      if (!p.node) return false;
      const childRefs = new Set<string>();
      collectVarRefs(p.node, childRefs);
      for (const r of childRefs) {
        if (BUILTIN_VAR_NAMES.has(r)) continue;
        const target = findColumnByVar(r, columns);
        if (!target) continue;
        if (visiting.has(target.id)) return true;
        visiting.add(target.id);
        if (hasCycle(target.id)) return true;
        visiting.delete(target.id);
      }
      return false;
    };
    if (hasCycle(selfId)) return "Circular reference detected across formula columns";
  }

  return null;
}

function evalNode(
  node: ExprNode,
  resolveVar: (name: string) => number,
  resolveStr?: (name: string) => string,
  resolveRate?: (key: string) => number,
): number {
  switch (node.kind) {
    case "num":
      return node.value;
    case "str":
      return Number(node.value);
    case "var":
      return resolveVar(node.name);
    case "unary": {
      const v = evalNode(node.arg, resolveVar, resolveStr, resolveRate);
      return node.op === "-" ? -v : v;
    }
    case "binary": {
      if ((node.op === "==" || node.op === "!=") && (node.left.kind === "str" || node.right.kind === "str")) {
        const ls = node.left.kind === "str" ? node.left.value : (node.left.kind === "var" ? (resolveStr?.(node.left.name) ?? String(resolveVar(node.left.name))) : String(evalNode(node.left, resolveVar, resolveStr, resolveRate)));
        const rs = node.right.kind === "str" ? node.right.value : (node.right.kind === "var" ? (resolveStr?.(node.right.name) ?? String(resolveVar(node.right.name))) : String(evalNode(node.right, resolveVar, resolveStr, resolveRate)));
        const eq = ls.trim().toLowerCase() === rs.trim().toLowerCase();
        return (node.op === "==" ? eq : !eq) ? 1 : 0;
      }
      const l = evalNode(node.left, resolveVar, resolveStr, resolveRate);
      const r = evalNode(node.right, resolveVar, resolveStr, resolveRate);
      switch (node.op) {
        case "+": return l + r;
        case "-": return l - r;
        case "*": return l * r;
        case "/": return r === 0 ? NaN : l / r;
        case "<": return l < r ? 1 : 0;
        case "<=": return l <= r ? 1 : 0;
        case ">": return l > r ? 1 : 0;
        case ">=": return l >= r ? 1 : 0;
        case "==": return l === r ? 1 : 0;
        case "!=": return l !== r ? 1 : 0;
        default: return NaN;
      }
    }
    case "call": {
      if (node.fn === "RATE") {
        const keyArg = node.args[0];
        const keyStr = keyArg?.kind === "str" ? keyArg.value : keyArg?.kind === "var" ? keyArg.name : "";
        return resolveRate ? resolveRate(keyStr) : 0;
      }
      if (node.fn === "IFERROR") {
        const primary = evalNode(node.args[0]!, resolveVar, resolveStr, resolveRate);
        return Number.isFinite(primary) ? primary : evalNode(node.args[1]!, resolveVar, resolveStr, resolveRate);
      }
      const args = node.args.map((a) => evalNode(a, resolveVar, resolveStr, resolveRate));
      switch (node.fn) {
        case "ABS":
          return Math.abs(args[0]!);
        case "CEIL":
          return Math.ceil(args[0]!);
        case "FLOOR":
          return Math.floor(args[0]!);
        case "ROUND": {
          const d = args[1] !== undefined && Number.isFinite(args[1]) ? Math.max(0, Math.min(8, Math.round(args[1]))) : 0;
          const k = 10 ** d;
          return Math.round(args[0]! * k) / k;
        }
        case "ROUNDUP": {
          const d = args[1] !== undefined && Number.isFinite(args[1]) ? Math.max(0, Math.min(8, Math.round(args[1]))) : 0;
          const k = 10 ** d;
          return Math.ceil(args[0]! * k) / k;
        }
        case "ROUNDDOWN": {
          const d = args[1] !== undefined && Number.isFinite(args[1]) ? Math.max(0, Math.min(8, Math.round(args[1]))) : 0;
          const k = 10 ** d;
          return Math.floor(args[0]! * k) / k;
        }
        case "CLAMP":
          return Math.max(args[1]!, Math.min(args[2]!, args[0]!));
        case "MOD":
          return args[1] === 0 ? NaN : args[0]! % args[1]!;
        case "AND":
          return args.every((v) => v !== 0 && Number.isFinite(v)) ? 1 : 0;
        case "OR":
          return args.some((v) => v !== 0 && Number.isFinite(v)) ? 1 : 0;
        case "NOT":
          return args[0]! === 0 ? 1 : 0;
        case "MIN":
          return Math.min(...args);
        case "MAX":
          return Math.max(...args);
        case "IF":
          return args[0]! !== 0 ? args[1]! : args[2]!;
        case "POW":
          return Math.pow(args[0]!, args[1]!);
        case "SQRT":
          return args[0]! < 0 ? NaN : Math.sqrt(args[0]!);
        default:
          return NaN;
      }
    }
  }
}

/** Evaluate a standalone formula expression against explicit numeric, string, and unit-rate maps. */
export function evaluateFormulaExpression(
  expr: string,
  vars: Record<string, number>,
  opts?: { strings?: Record<string, string>; rates?: Record<string, number> },
): { num: number | null; error?: string } {
  if (!expr.trim()) return { num: null, error: "Formula is empty" };
  const parsed = parseFormula(expr);
  if (parsed.error || !parsed.node) {
    return { num: null, error: parsed.error ?? "Invalid formula" };
  }
  const normalizedVars: Record<string, number> = {};
  for (const [k, v] of Object.entries(vars)) {
    normalizedVars[normalizeVarName(k)] = v;
  }
  const resolveStr = (name: string) => {
    if (!opts?.strings) return "";
    const norm = normalizeVarName(name);
    for (const [k, v] of Object.entries(opts.strings)) {
      if (normalizeVarName(k) === norm) return v;
    }
    return "";
  };
  const resolveRate = (key: string) => {
    if (!opts?.rates) return 0;
    const norm = key.trim().toLowerCase();
    for (const [k, v] of Object.entries(opts.rates)) {
      if (k.trim().toLowerCase() === norm) return v;
    }
    return 0;
  };
  try {
    const value = evalNode(
      parsed.node,
      (varName) => {
        const norm = normalizeVarName(varName);
        if (norm in normalizedVars) return normalizedVars[norm]!;
        throw new Error(`Unknown field '${varName}'`);
      },
      resolveStr,
      resolveRate,
    );
    if (!Number.isFinite(value)) {
      return { num: null, error: "Division by zero or non-finite result" };
    }
    return { num: value };
  } catch (err) {
    return { num: null, error: err instanceof Error ? err.message : "Formula error" };
  }
}

/** Evaluate any custom column (`text`, `number`, `choice`, `checkbox`, `date`, `formula`) for a single markup. */
export function evaluateCustomColumn(
  col: MarkupCustomColumn,
  m: Markup,
  allCols: readonly MarkupCustomColumn[],
  cal: DocCalibration | null,
  visiting: Set<string> = new Set(),
): CustomColEval {
  const type = col.type ?? "text";
  const raw = m.custom?.[col.id] ?? "";

  if (type === "checkbox") {
    const checked = raw === "true" || raw === "1" || raw.toLowerCase() === "yes";
    return { text: checked ? "Yes" : "", num: checked ? 1 : 0 };
  }

  if (type === "number") {
    const cleaned = raw.replace(/[$,\s]/g, "").trim();
    if (!cleaned) return { text: "", num: null };
    const parsed = Number(cleaned);
    if (!Number.isFinite(parsed)) return { text: raw, num: null };
    return { text: formatCustomNumber(parsed, col), num: parsed };
  }

  if (type === "formula") {
    const expr = col.formula ?? "";
    if (!expr.trim()) return { text: "", num: null };
    const parsed = parseFormula(expr);
    if (parsed.error || !parsed.node) {
      return { text: "#ERR", num: null, error: parsed.error ?? "Invalid formula" };
    }
    if (visiting.has(col.id)) {
      return { text: "#CYCLE", num: null, error: "Circular reference" };
    }
    const nextVisiting = new Set(visiting);
    nextVisiting.add(col.id);
    const metrics = markupMetricValues(m, cal);
    const coreStrings: Record<string, string> = {
      subject: m.subject ?? "",
      status: m.status ?? "",
      costcode: m.costCode ?? "",
      author: m.author ?? "",
      type: m.type ?? "",
    };
    const resolveStr = (varName: string): string => {
      const norm = normalizeVarName(varName);
      if (norm in coreStrings) return coreStrings[norm]!;
      const refCol = findColumnByVar(norm, allCols);
      if (refCol) return m.custom?.[refCol.id] ?? "";
      return "";
    };

    try {
      const value = evalNode(
        parsed.node,
        (varName) => {
          const norm = normalizeVarName(varName);
          if (norm in metrics) return metrics[norm]!;
          const refCol = findColumnByVar(norm, allCols);
          if (!refCol) throw new Error(`Unknown field '${varName}'`);
          if (nextVisiting.has(refCol.id)) throw new Error("Circular reference");
          const ev = evaluateCustomColumn(refCol, m, allCols, cal, nextVisiting);
          if (ev.error) throw new Error(ev.error);
          return ev.num ?? 0;
        },
        resolveStr,
      );
      if (!Number.isFinite(value)) {
        return { text: "#DIV/0", num: null, error: "Division by zero or non-finite result" };
      }
      return { text: formatCustomNumber(value, col), num: value };
    } catch (err) {
      return {
        text: "#ERR",
        num: null,
        error: err instanceof Error ? err.message : "Formula error",
      };
    }
  }

  return { text: raw, num: null };
}

/**
 * Translate a Redline column formula into a spreadsheet cell formula for a given 1-based Excel row
 * (`rowNum`) given a map of normalized field/column names to Excel column letters (e.g. `length -> "K"`, `unitcost -> "Q"`).
 * Returns `null` if any referenced field is unmapped or if the formula cannot be represented cleanly.
 */
export function translateFormulaToXlsx(
  expr: string,
  rowNum: number,
  colRefMap: Readonly<Record<string, string>>,
): string | null {
  const parsed = parseFormula(expr);
  if (parsed.error || !parsed.node) return null;

  const emit = (node: ExprNode): string | null => {
    switch (node.kind) {
      case "num":
        return String(Number(node.value.toFixed(6)));
      case "str":
        return `"${node.value.replace(/"/g, '""')}"`;
      case "var": {
        const colLetter = colRefMap[normalizeVarName(node.name)];
        if (!colLetter) return null;
        return `N(${colLetter}${rowNum})`;
      }
      case "unary": {
        const inner = emit(node.arg);
        if (!inner) return null;
        return node.op === "-" ? `(-${inner})` : inner;
      }
      case "binary": {
        const l = emit(node.left);
        const r = emit(node.right);
        if (!l || !r) return null;
        const op = node.op === "==" ? "=" : node.op === "!=" ? "<>" : node.op;
        return `(${l}${op}${r})`;
      }
      case "call": {
        const args = node.args.map(emit);
        if (args.some((a) => !a)) return null;
        if (node.fn === "CEIL") return `ROUNDUP(${args[0]},0)`;
        if (node.fn === "FLOOR") return `ROUNDDOWN(${args[0]},0)`;
        if (node.fn === "ROUND" && args.length === 1) return `ROUND(${args[0]},0)`;
        if (node.fn === "ROUNDUP" && args.length === 1) return `ROUNDUP(${args[0]},0)`;
        if (node.fn === "ROUNDDOWN" && args.length === 1) return `ROUNDDOWN(${args[0]},0)`;
        if (node.fn === "CLAMP" && args.length === 3) return `MAX(${args[1]},MIN(${args[2]},${args[0]}))`;
        if (node.fn === "RATE") return null;
        if (node.fn === "POW") return `POWER(${args[0]},${args[1]})`;
        return `${node.fn}(${args.join(",")})`;
      }
    }
  };

  return emit(parsed.node);
}
