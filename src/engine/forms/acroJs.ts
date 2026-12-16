/**
 * Bounded, sandboxed AcroJS subset interpreter for PDF `/AA` field actions (`/K`, `/V`, `/C`, `/F`).
 *
 * Security invariants:
 * - Zero `eval()`, `new Function()`, DOM, network, or prototype-chain access (`__proto__`, `constructor`, `prototype`).
 * - Refuses host-escape Acrobat calls (`submitForm`, `launchURL`, `exportDataObject`, `saveAs`, `mailDoc`).
 * - Captures `app.alert()` into non-blocking `warnings`.
 * - Enforces hard step (`MAX_STEPS`) and recursion (`MAX_DEPTH`) budgets so loops cannot hang the UI.
 */

const MAX_STEPS = 2000;
const MAX_DEPTH = 32;

const BLOCKED_IDENTS = new Set([
  "eval",
  "Function",
  "window",
  "document",
  "globalThis",
  "fetch",
  "XMLHttpRequest",
  "WebSocket",
  "process",
  "__proto__",
  "constructor",
  "prototype",
]);

const BLOCKED_METHODS = new Set([
  "submitForm",
  "launchURL",
  "exportDataObject",
  "saveAs",
  "mailDoc",
  "importDataObject",
  "execDialog",
]);

export interface AcroEvent {
  value: string | number | boolean;
  rc: boolean;
  change: string;
  willCommit: boolean;
  targetName: string;
}

export interface AcroRunResult {
  ok: boolean;
  blocked?: boolean;
  error?: string;
  event: AcroEvent;
  warnings: string[];
}

/* ── Tokenizer ─────────────────────────────────────────────────────────── */

type TokKind = "num" | "str" | "id" | "op" | "punc" | "eof";
interface Tok {
  kind: TokKind;
  val: string;
}

const MULTI_OPS = ["===", "!==", "==", "!=", "<=", ">=", "&&", "||", "++", "--", "+=", "-=", "*=", "/="];

function tokenize(src: string): Tok[] {
  const toks: Tok[] = [];
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i]!;
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (c === "/" && src[i + 1] === "/") {
      i += 2;
      while (i < n && src[i] !== "\n") i++;
      continue;
    }
    if (c === "/" && src[i + 1] === "*") {
      i += 2;
      while (i < n && !(src[i] === "*" && src[i + 1] === "/")) i++;
      i += 2;
      continue;
    }
    if (c === "'" || c === "\"") {
      const q = c;
      i++;
      let out = "";
      while (i < n && src[i] !== q) {
        if (src[i] === "\\" && i + 1 < n) {
          const esc = src[i + 1]!;
          out += esc === "n" ? "\n" : esc === "r" ? "\r" : esc === "t" ? "\t" : esc;
          i += 2;
        } else {
          out += src[i]!;
          i++;
        }
      }
      if (i < n) i++;
      toks.push({ kind: "str", val: out });
      continue;
    }
    if (/[0-9]/.test(c) || (c === "." && /[0-9]/.test(src[i + 1] ?? ""))) {
      const start = i;
      while (i < n && /[0-9.]/.test(src[i]!)) i++;
      if ((src[i] === "e" || src[i] === "E") && /[0-9+-]/.test(src[i + 1] ?? "")) {
        i++;
        if (src[i] === "+" || src[i] === "-") i++;
        while (i < n && /[0-9]/.test(src[i]!)) i++;
      }
      toks.push({ kind: "num", val: src.slice(start, i) });
      continue;
    }
    if (/[A-Za-z_$]/.test(c)) {
      const start = i;
      while (i < n && /[A-Za-z0-9_$]/.test(src[i]!)) i++;
      toks.push({ kind: "id", val: src.slice(start, i) });
      continue;
    }
    const two = MULTI_OPS.find((op) => src.startsWith(op, i));
    if (two) {
      toks.push({ kind: "op", val: two });
      i += two.length;
      continue;
    }
    if ("+-*/%<>!=".includes(c)) {
      toks.push({ kind: "op", val: c });
      i++;
      continue;
    }
    if ("(){}[];,.:?".includes(c)) {
      toks.push({ kind: "punc", val: c });
      i++;
      continue;
    }
    throw new Error(`Unsupported character in script: '${c}'`);
  }
  toks.push({ kind: "eof", val: "" });
  return toks;
}

/* ── AST ───────────────────────────────────────────────────────────────── */

type Expr =
  | { t: "lit"; v: string | number | boolean | null | undefined }
  | { t: "id"; name: string }
  | { t: "arr"; items: Expr[] }
  | { t: "member"; obj: Expr; prop: string }
  | { t: "index"; obj: Expr; key: Expr }
  | { t: "call"; callee: Expr; args: Expr[] }
  | { t: "unary"; op: string; arg: Expr }
  | { t: "update"; op: "++" | "--"; target: Expr; prefix: boolean }
  | { t: "bin"; op: string; left: Expr; right: Expr }
  | { t: "cond"; test: Expr; cons: Expr; alt: Expr }
  | { t: "assign"; op: string; target: Expr; val: Expr };

type Stmt =
  | { t: "block"; body: Stmt[] }
  | { t: "empty" }
  | { t: "var"; name: string; init: Expr | null }
  | { t: "expr"; expr: Expr }
  | { t: "if"; test: Expr; cons: Stmt; alt: Stmt | null }
  | { t: "while"; test: Expr; body: Stmt }
  | { t: "for"; init: Stmt | null; test: Expr | null; update: Expr | null; body: Stmt }
  | { t: "return"; arg: Expr | null }
  | { t: "break" };

class Parser {
  private pos = 0;
  private depth = 0;
  private readonly toks: Tok[];

  constructor(toks: Tok[]) {
    this.toks = toks;
  }

  private peek(off = 0): Tok {
    return this.toks[this.pos + off] ?? { kind: "eof", val: "" };
  }

  private next(): Tok {
    const t = this.peek();
    if (t.kind !== "eof") this.pos++;
    return t;
  }

  private match(kind: TokKind, val?: string): boolean {
    const t = this.peek();
    if (t.kind === kind && (val === undefined || t.val === val)) {
      this.pos++;
      return true;
    }
    return false;
  }

  private expect(kind: TokKind, val?: string): Tok {
    const t = this.peek();
    if (t.kind !== kind || (val !== undefined && t.val !== val)) {
      throw new Error(`Expected ${val ?? kind} in script, got '${t.val || t.kind}'`);
    }
    this.pos++;
    return t;
  }

  private guard<T>(fn: () => T): T {
    this.depth++;
    if (this.depth > MAX_DEPTH) {
      throw new Error("Script nesting limit exceeded");
    }
    try {
      return fn();
    } finally {
      this.depth--;
    }
  }

  parseProgram(): Stmt[] {
    const body: Stmt[] = [];
    while (this.peek().kind !== "eof") {
      body.push(this.parseStmt());
    }
    return body;
  }

  private parseStmt(): Stmt {
    return this.guard(() => {
      const t = this.peek();
      if (this.match("punc", "{")) {
        const body: Stmt[] = [];
        while (this.peek().kind !== "eof" && !(this.peek().kind === "punc" && this.peek().val === "}")) {
          body.push(this.parseStmt());
        }
        this.expect("punc", "}");
        return { t: "block", body };
      }
      if (this.match("punc", ";")) return { t: "empty" };
      if (t.kind === "id" && (t.val === "var" || t.val === "let" || t.val === "const")) {
        this.next();
        const id = this.expect("id").val;
        const init = this.match("op", "=") ? this.parseExpr() : null;
        this.match("punc", ";");
        return { t: "var", name: id, init };
      }
      if (t.kind === "id" && t.val === "if") {
        this.next();
        this.expect("punc", "(");
        const test = this.parseExpr();
        this.expect("punc", ")");
        const cons = this.parseStmt();
        const alt = this.peek().kind === "id" && this.peek().val === "else" ? (this.next(), this.parseStmt()) : null;
        return { t: "if", test, cons, alt };
      }
      if (t.kind === "id" && t.val === "while") {
        this.next();
        this.expect("punc", "(");
        const test = this.parseExpr();
        this.expect("punc", ")");
        const body = this.parseStmt();
        return { t: "while", test, body };
      }
      if (t.kind === "id" && t.val === "for") {
        this.next();
        this.expect("punc", "(");
        let init: Stmt | null = null;
        if (!this.match("punc", ";")) {
          if (this.peek().kind === "id" && (this.peek().val === "var" || this.peek().val === "let")) {
            this.next();
            const id = this.expect("id").val;
            const e = this.match("op", "=") ? this.parseExpr() : null;
            this.expect("punc", ";");
            init = { t: "var", name: id, init: e };
          } else {
            const e = this.parseExpr();
            this.expect("punc", ";");
            init = { t: "expr", expr: e };
          }
        }
        const test = this.peek().val === ";" ? null : this.parseExpr();
        this.expect("punc", ";");
        const update = this.peek().val === ")" ? null : this.parseExpr();
        this.expect("punc", ")");
        const body = this.parseStmt();
        return { t: "for", init, test, update, body };
      }
      if (t.kind === "id" && t.val === "return") {
        this.next();
        const arg = this.peek().val === ";" || this.peek().val === "}" || this.peek().kind === "eof" ? null : this.parseExpr();
        this.match("punc", ";");
        return { t: "return", arg };
      }
      if (t.kind === "id" && t.val === "break") {
        this.next();
        this.match("punc", ";");
        return { t: "break" };
      }
      const expr = this.parseExpr();
      this.match("punc", ";");
      return { t: "expr", expr };
    });
  }

  private parseExpr(): Expr {
    return this.parseAssign();
  }

  private parseAssign(): Expr {
    const left = this.parseCond();
    const t = this.peek();
    if (t.kind === "op" && (t.val === "=" || t.val === "+=" || t.val === "-=" || t.val === "*=" || t.val === "/=")) {
      this.next();
      return { t: "assign", op: t.val, target: left, val: this.parseAssign() };
    }
    return left;
  }

  private parseCond(): Expr {
    const test = this.parseOr();
    if (this.match("punc", "?")) {
      const cons = this.parseAssign();
      this.expect("punc", ":");
      const alt = this.parseAssign();
      return { t: "cond", test, cons, alt };
    }
    return test;
  }

  private parseOr(): Expr {
    let left = this.parseAnd();
    while (this.match("op", "||")) left = { t: "bin", op: "||", left, right: this.parseAnd() };
    return left;
  }

  private parseAnd(): Expr {
    let left = this.parseEq();
    while (this.match("op", "&&")) left = { t: "bin", op: "&&", left, right: this.parseEq() };
    return left;
  }

  private parseEq(): Expr {
    let left = this.parseRel();
    while (this.peek().kind === "op" && ["==", "!=", "===", "!=="].includes(this.peek().val)) {
      const op = this.next().val;
      left = { t: "bin", op, left, right: this.parseRel() };
    }
    return left;
  }

  private parseRel(): Expr {
    let left = this.parseAdd();
    while (this.peek().kind === "op" && ["<", "<=", ">", ">="].includes(this.peek().val)) {
      const op = this.next().val;
      left = { t: "bin", op, left, right: this.parseAdd() };
    }
    return left;
  }

  private parseAdd(): Expr {
    let left = this.parseMul();
    while (this.peek().kind === "op" && (this.peek().val === "+" || this.peek().val === "-")) {
      const op = this.next().val;
      left = { t: "bin", op, left, right: this.parseMul() };
    }
    return left;
  }

  private parseMul(): Expr {
    let left = this.parseUnary();
    while (this.peek().kind === "op" && (this.peek().val === "*" || this.peek().val === "/" || this.peek().val === "%")) {
      const op = this.next().val;
      left = { t: "bin", op, left, right: this.parseUnary() };
    }
    return left;
  }

  private parseUnary(): Expr {
    const t = this.peek();
    if (t.kind === "op" && (t.val === "!" || t.val === "-" || t.val === "+")) {
      this.next();
      return { t: "unary", op: t.val, arg: this.parseUnary() };
    }
    if (t.kind === "op" && (t.val === "++" || t.val === "--")) {
      this.next();
      return { t: "update", op: t.val, target: this.parsePostfix(), prefix: true };
    }
    return this.parsePostfix();
  }

  private parsePostfix(): Expr {
    let expr = this.parsePrimary();
    while (true) {
      if (this.match("punc", ".")) {
        const prop = this.expect("id").val;
        expr = { t: "member", obj: expr, prop };
      } else if (this.match("punc", "[")) {
        const key = this.parseExpr();
        this.expect("punc", "]");
        expr = { t: "index", obj: expr, key };
      } else if (this.match("punc", "(")) {
        const args: Expr[] = [];
        if (!(this.peek().kind === "punc" && this.peek().val === ")")) {
          do {
            args.push(this.parseExpr());
          } while (this.match("punc", ","));
        }
        this.expect("punc", ")");
        expr = { t: "call", callee: expr, args };
      } else if (this.peek().kind === "op" && (this.peek().val === "++" || this.peek().val === "--")) {
        const op = this.next().val as "++" | "--";
        expr = { t: "update", op, target: expr, prefix: false };
      } else {
        break;
      }
    }
    return expr;
  }

  private parsePrimary(): Expr {
    return this.guard(() => {
      const t = this.peek();
      if (t.kind === "num") {
        this.next();
        return { t: "lit", v: Number(t.val) };
      }
      if (t.kind === "str") {
        this.next();
        return { t: "lit", v: t.val };
      }
      if (t.kind === "id") {
        this.next();
        if (t.val === "true") return { t: "lit", v: true };
        if (t.val === "false") return { t: "lit", v: false };
        if (t.val === "null") return { t: "lit", v: null };
        if (t.val === "undefined") return { t: "lit", v: undefined };
        return { t: "id", name: t.val };
      }
      if (this.match("punc", "(")) {
        const e = this.parseExpr();
        this.expect("punc", ")");
        return e;
      }
      if (this.match("punc", "[")) {
        const items: Expr[] = [];
        if (!(this.peek().kind === "punc" && this.peek().val === "]")) {
          do {
            items.push(this.parseExpr());
          } while (this.match("punc", ","));
        }
        this.expect("punc", "]");
        return { t: "arr", items };
      }
      throw new Error(`Unexpected token '${t.val || t.kind}' in script`);
    });
  }
}

/* ── Helpers ───────────────────────────────────────────────────────────── */

function toNum(v: unknown): number {
  if (typeof v === "number") return v;
  if (typeof v === "boolean") return v ? 1 : 0;
  const s = String(v ?? "").trim().replace(/[$,%\s,]/g, "");
  if (!s) return 0;
  const n = Number(s);
  return Number.isFinite(n) ? n : NaN;
}

function formatWithSep(n: number, dec: number, sepStyle: number): string {
  const fixed = Math.abs(n).toFixed(Math.max(0, Math.min(10, Math.floor(dec))));
  const [intPart, frac] = fixed.split(".");
  const useGrouping = sepStyle === 0 || sepStyle === 2;
  const useCommaDecimal = sepStyle === 2 || sepStyle === 3;
  const sep = sepStyle === 2 ? "." : ",";
  const grouped = useGrouping ? intPart!.replace(/\B(?=(\d{3})+(?!\d))/g, sep) : intPart!;
  const body = frac ? `${grouped}${useCommaDecimal ? "," : "."}${frac}` : grouped;
  return n < 0 ? `-${body}` : body;
}

function formatDateByPattern(raw: string, pattern: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const d = new Date(trimmed);
  if (Number.isNaN(d.getTime())) return raw;
  const yyyy = String(d.getFullYear());
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const m = String(d.getMonth() + 1);
  const dd = String(d.getDate()).padStart(2, "0");
  const day = String(d.getDate());
  if (pattern === "yyyy-mm-dd") return `${yyyy}-${mm}-${dd}`;
  if (pattern === "dd/mm/yyyy") return `${dd}/${mm}/${yyyy}`;
  if (pattern === "m/d/yyyy") return `${m}/${day}/${yyyy}`;
  return `${mm}/${dd}/${yyyy}`;
}

function formatSpecial(raw: string, kind: number): string {
  const digits = raw.replace(/\D/g, "");
  if (!digits) return raw;
  if (kind === 0 && digits.length === 5) return digits;
  if (kind === 1 && digits.length === 9) return `${digits.slice(0, 5)}-${digits.slice(5)}`;
  if (kind === 2 && digits.length === 10) return `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`;
  if (kind === 3 && digits.length === 9) return `${digits.slice(0, 3)}-${digits.slice(3, 5)}-${digits.slice(5)}`;
  return raw;
}

class BlockedApiError extends Error {}
class ReturnSignal {
  constructor(public readonly value: unknown) {}
}
class BreakSignal {}

/* ── Interpreter ───────────────────────────────────────────────────────── */

export function executeAcroScript(
  script: string,
  initialEvent: Partial<AcroEvent>,
  fieldsMap: Record<string, string>,
): AcroRunResult {
  const event: AcroEvent = {
    value: initialEvent.value ?? "",
    rc: initialEvent.rc ?? true,
    change: initialEvent.change ?? "",
    willCommit: initialEvent.willCommit ?? true,
    targetName: initialEvent.targetName ?? "",
  };
  const warnings: string[] = [];

  if (!script.trim()) return { ok: true, event, warnings };

  let stmts: Stmt[];
  try {
    stmts = new Parser(tokenize(script)).parseProgram();
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e), event, warnings };
  }

  let steps = 0;
  const tick = () => {
    steps++;
    if (steps > MAX_STEPS) throw new Error("Script exceeded maximum execution step limit");
  };

  const env: Record<string, unknown> = Object.create(null);

  const getFieldProxy = (nameArg: unknown) => {
    const key = String(nameArg ?? "");
    const raw = fieldsMap[key] ?? "";
    const num = toNum(raw);
    return {
      __isFieldProxy: true,
      name: key,
      value: raw === "" ? "" : Number.isFinite(num) && /^[\s$+-]*[\d,.]+%?$/.test(raw) ? num : raw,
      valueAsString: raw,
    };
  };

  const mathNs = {
    round: Math.round,
    floor: Math.floor,
    ceil: Math.ceil,
    abs: Math.abs,
    min: Math.min,
    max: Math.max,
    pow: Math.pow,
    sqrt: Math.sqrt,
    trunc: Math.trunc,
  };

  const afBuiltins: Record<string, (...args: unknown[]) => unknown> = {
    AFNumber_Format: (nDec = 2, sepStyle = 0, _neg = 0, _curr = 0, sym = "", prepend = true) => {
      const s = String(event.value ?? "").trim();
      if (!s) return;
      const n = toNum(s);
      if (!Number.isFinite(n)) return;
      const formatted = formatWithSep(n, Number(nDec) || 0, Number(sepStyle) || 0);
      const currency = String(sym ?? "");
      event.value = currency ? (prepend ? `${currency}${formatted}` : `${formatted}${currency}`) : formatted;
    },
    AFNumber_Keystroke: () => {
      const cand = event.willCommit ? String(event.value ?? "") : event.change;
      if (cand && !/^[0-9.,+\-$€£¥\s]*$/.test(cand)) {
        event.rc = false;
      }
    },
    AFPercent_Format: (nDec = 2, sepStyle = 0) => {
      const s = String(event.value ?? "").trim();
      if (!s) return;
      const n = toNum(s);
      if (!Number.isFinite(n)) return;
      const scaled = Math.abs(n) <= 1 ? n * 100 : n;
      event.value = `${formatWithSep(scaled, Number(nDec) || 0, Number(sepStyle) || 0)}%`;
    },
    AFPercent_Keystroke: () => {
      const cand = event.willCommit ? String(event.value ?? "") : event.change;
      if (cand && !/^[0-9.,+\-%\s]*$/.test(cand)) {
        event.rc = false;
      }
    },
    AFDate_FormatEx: (fmt = "mm/dd/yyyy") => {
      event.value = formatDateByPattern(String(event.value ?? ""), String(fmt || "mm/dd/yyyy"));
    },
    AFDate_KeystrokeEx: () => {
      const cand = event.willCommit ? String(event.value ?? "") : event.change;
      if (cand && !/^[0-9/\-.\s]*$/.test(cand)) {
        event.rc = false;
      }
    },
    AFSimple_Calculate: (opArg = "SUM", namesArg: unknown = []) => {
      const op = String(opArg ?? "SUM").toUpperCase();
      const names = Array.isArray(namesArg) ? namesArg.map((x) => String(x)) : [];
      const nums = names.map((n) => toNum(fieldsMap[n] ?? "")).filter((v) => Number.isFinite(v));
      if (nums.length === 0) {
        event.value = op === "PRD" ? 0 : "";
        return;
      }
      if (op === "SUM") event.value = nums.reduce((a, b) => a + b, 0);
      else if (op === "AVG") event.value = nums.reduce((a, b) => a + b, 0) / nums.length;
      else if (op === "PRD") event.value = nums.reduce((a, b) => a * b, 1);
      else if (op === "MIN") event.value = Math.min(...nums);
      else if (op === "MAX") event.value = Math.max(...nums);
    },
    AFRange_Validate: (bGt = false, nGt = 0, bLt = false, nLt = 0) => {
      const s = String(event.value ?? "").trim();
      if (!s) return;
      const v = toNum(s);
      if (!Number.isFinite(v)) {
        event.rc = false;
        warnings.push("Value must be a number.");
        return;
      }
      if (bGt && v < Number(nGt)) {
        event.rc = false;
        warnings.push(`Value must be >= ${Number(nGt)}.`);
      }
      if (bLt && v > Number(nLt)) {
        event.rc = false;
        warnings.push(`Value must be <= ${Number(nLt)}.`);
      }
    },
    AFSpecial_Format: (psf = 0) => {
      event.value = formatSpecial(String(event.value ?? ""), Number(psf) || 0);
    },
    AFSpecial_Keystroke: () => {
      const cand = event.willCommit ? String(event.value ?? "") : event.change;
      if (cand && !/^[0-9()\-\s]*$/.test(cand)) {
        event.rc = false;
      }
    },
  };

  const globals: Record<string, unknown> = {
    Math: mathNs,
    Number: (v: unknown) => toNum(v),
    String: (v: unknown) => String(v ?? ""),
    Boolean: (v: unknown) => Boolean(v),
    parseFloat: (v: unknown) => Number.parseFloat(String(v ?? "")),
    parseInt: (v: unknown, r?: unknown) => Number.parseInt(String(v ?? ""), r !== undefined ? Number(r) : 10),
    isNaN: (v: unknown) => Number.isNaN(Number(v)),
    ...afBuiltins,
  };

  const appObj = {
    alert: (msg: unknown) => {
      warnings.push(String(msg ?? ""));
    },
  };

  const evalMember = (obj: unknown, prop: string): unknown => {
    if (BLOCKED_IDENTS.has(prop)) throw new BlockedApiError(`Blocked property access: ${prop}`);
    if (BLOCKED_METHODS.has(prop)) throw new BlockedApiError(`Blocked form host API: ${prop}`);
    if (obj === null || obj === undefined) throw new Error(`Cannot read '${prop}' of ${String(obj)}`);
    if (obj === event) return (event as unknown as Record<string, unknown>)[prop];
    if (obj === appObj) return (appObj as Record<string, unknown>)[prop];
    if (obj === mathNs) return (mathNs as Record<string, unknown>)[prop];
    if (typeof obj === "string") {
      if (prop === "length") return obj.length;
      if (prop === "trim") return () => obj.trim();
      if (prop === "toUpperCase") return () => obj.toUpperCase();
      if (prop === "toLowerCase") return () => obj.toLowerCase();
      if (prop === "slice") return (a?: unknown, b?: unknown) => obj.slice(Number(a ?? 0), b === undefined ? undefined : Number(b));
      if (prop === "substring") return (a?: unknown, b?: unknown) => obj.substring(Number(a ?? 0), b === undefined ? undefined : Number(b));
      if (prop === "indexOf") return (s: unknown) => obj.indexOf(String(s ?? ""));
      if (prop === "startsWith") return (s: unknown) => obj.startsWith(String(s ?? ""));
      if (prop === "endsWith") return (s: unknown) => obj.endsWith(String(s ?? ""));
      if (prop === "replace") return (a: unknown, b: unknown) => obj.replace(String(a ?? ""), String(b ?? ""));
      throw new BlockedApiError(`Unsupported string property '${prop}'`);
    }
    if (Array.isArray(obj)) {
      if (prop === "length") return obj.length;
      if (prop === "join") return (sep?: unknown) => obj.join(sep === undefined ? "," : String(sep));
      throw new BlockedApiError(`Unsupported array property '${prop}'`);
    }
    if (typeof obj === "object") {
      const rec = obj as Record<string, unknown>;
      if (rec.__isThisProxy && prop === "getField") return getFieldProxy;
      if (Object.prototype.hasOwnProperty.call(rec, prop)) return rec[prop];
    }
    return undefined;
  };

  const thisObj = { __isThisProxy: true, getField: getFieldProxy };

  const evalExpr = (e: Expr, depth: number): unknown => {
    tick();
    if (depth > MAX_DEPTH) throw new Error("Expression recursion limit exceeded");
    switch (e.t) {
      case "lit":
        return e.v;
      case "id":
        if (BLOCKED_IDENTS.has(e.name) || BLOCKED_METHODS.has(e.name)) {
          throw new BlockedApiError(`Blocked identifier '${e.name}'`);
        }
        if (e.name === "event") return event;
        if (e.name === "this") return thisObj;
        if (e.name === "app") return appObj;
        if (Object.prototype.hasOwnProperty.call(env, e.name)) return env[e.name];
        if (Object.prototype.hasOwnProperty.call(globals, e.name)) return globals[e.name];
        return undefined;
      case "arr":
        return e.items.map((it) => evalExpr(it, depth + 1));
      case "member": {
        const obj = evalExpr(e.obj, depth + 1);
        return evalMember(obj, e.prop);
      }
      case "index": {
        const obj = evalExpr(e.obj, depth + 1);
        const key = evalExpr(e.key, depth + 1);
        if (Array.isArray(obj) && typeof key === "number") return obj[key];
        if (typeof obj === "string" && typeof key === "number") return obj[key];
        throw new BlockedApiError("Unsupported indexed lookup");
      }
      case "call": {
        if (e.callee.t === "id") {
          if (BLOCKED_IDENTS.has(e.callee.name) || BLOCKED_METHODS.has(e.callee.name)) {
            throw new BlockedApiError(`Blocked call '${e.callee.name}'`);
          }
        } else if (e.callee.t === "member" && (BLOCKED_METHODS.has(e.callee.prop) || BLOCKED_IDENTS.has(e.callee.prop))) {
          throw new BlockedApiError(`Blocked method '${e.callee.prop}'`);
        }
        const fn = evalExpr(e.callee, depth + 1);
        if (typeof fn !== "function") throw new Error("Attempted to call a non-function value");
        const args = e.args.map((a) => evalExpr(a, depth + 1));
        return (fn as (...xs: unknown[]) => unknown)(...args);
      }
      case "unary": {
        const v = evalExpr(e.arg, depth + 1);
        if (e.op === "!") return !v;
        if (e.op === "-") return -Number(v);
        if (e.op === "+") return Number(v);
        return v;
      }
      case "update": {
        const cur = Number(evalExpr(e.target, depth + 1)) || 0;
        const nextVal = e.op === "++" ? cur + 1 : cur - 1;
        assignTarget(e.target, nextVal, depth + 1);
        return e.prefix ? nextVal : cur;
      }
      case "bin": {
        if (e.op === "&&") {
          const l = evalExpr(e.left, depth + 1);
          return l ? evalExpr(e.right, depth + 1) : l;
        }
        if (e.op === "||") {
          const l = evalExpr(e.left, depth + 1);
          return l ? l : evalExpr(e.right, depth + 1);
        }
        const l = evalExpr(e.left, depth + 1);
        const r = evalExpr(e.right, depth + 1);
        switch (e.op) {
          case "+":
            return typeof l === "string" || typeof r === "string" ? `${String(l ?? "")}${String(r ?? "")}` : Number(l) + Number(r);
          case "-":
            return Number(l) - Number(r);
          case "*":
            return Number(l) * Number(r);
          case "/":
            return Number(l) / Number(r);
          case "%":
            return Number(l) % Number(r);
          case "==":
            // eslint-disable-next-line eqeqeq
            return l == r;
          case "!=":
            // eslint-disable-next-line eqeqeq
            return l != r;
          case "===":
            return l === r;
          case "!==":
            return l !== r;
          case "<":
            return (l as number) < (r as number);
          case "<=":
            return (l as number) <= (r as number);
          case ">":
            return (l as number) > (r as number);
          case ">=":
            return (l as number) >= (r as number);
          default:
            return undefined;
        }
      }
      case "cond":
        return evalExpr(e.test, depth + 1) ? evalExpr(e.cons, depth + 1) : evalExpr(e.alt, depth + 1);
      case "assign": {
        const rhs = evalExpr(e.val, depth + 1);
        if (e.op === "=") {
          return assignTarget(e.target, rhs, depth + 1);
        }
        const cur = evalExpr(e.target, depth + 1);
        const computed =
          e.op === "+="
            ? typeof cur === "string" || typeof rhs === "string"
              ? `${String(cur ?? "")}${String(rhs ?? "")}`
              : Number(cur) + Number(rhs)
            : e.op === "-="
              ? Number(cur) - Number(rhs)
              : e.op === "*="
                ? Number(cur) * Number(rhs)
                : Number(cur) / Number(rhs);
        return assignTarget(e.target, computed, depth + 1);
      }
    }
  };

  const assignTarget = (target: Expr, value: unknown, depth: number): unknown => {
    if (target.t === "id") {
      if (BLOCKED_IDENTS.has(target.name)) throw new BlockedApiError(`Blocked identifier '${target.name}'`);
      env[target.name] = value;
      return value;
    }
    if (target.t === "member") {
      if (BLOCKED_IDENTS.has(target.prop)) throw new BlockedApiError(`Blocked property '${target.prop}'`);
      const obj = evalExpr(target.obj, depth + 1);
      if (obj === event) {
        if (target.prop === "value") event.value = value as string | number | boolean;
        else if (target.prop === "rc") event.rc = Boolean(value);
        else if (target.prop === "change") event.change = String(value ?? "");
        return value;
      }
      if (obj && typeof obj === "object" && (obj as Record<string, unknown>).__isFieldProxy) {
        const rec = obj as { name: string; value: unknown; valueAsString: string };
        const str = String(value ?? "");
        rec.value = value;
        rec.valueAsString = str;
        fieldsMap[rec.name] = str;
        return value;
      }
      throw new BlockedApiError(`Cannot assign property '${target.prop}'`);
    }
    throw new Error("Invalid assignment target");
  };

  const execStmt = (s: Stmt, depth: number): void => {
    tick();
    if (depth > MAX_DEPTH) throw new Error("Statement depth limit exceeded");
    switch (s.t) {
      case "empty":
        return;
      case "block":
        for (const sub of s.body) execStmt(sub, depth + 1);
        return;
      case "var":
        env[s.name] = s.init ? evalExpr(s.init, depth + 1) : undefined;
        return;
      case "expr":
        evalExpr(s.expr, depth + 1);
        return;
      case "if":
        if (evalExpr(s.test, depth + 1)) execStmt(s.cons, depth + 1);
        else if (s.alt) execStmt(s.alt, depth + 1);
        return;
      case "while":
        while (evalExpr(s.test, depth + 1)) {
          try {
            execStmt(s.body, depth + 1);
          } catch (sig) {
            if (sig instanceof BreakSignal) break;
            throw sig;
          }
        }
        return;
      case "for":
        if (s.init) execStmt(s.init, depth + 1);
        while (!s.test || evalExpr(s.test, depth + 1)) {
          try {
            execStmt(s.body, depth + 1);
          } catch (sig) {
            if (sig instanceof BreakSignal) break;
            throw sig;
          }
          if (s.update) evalExpr(s.update, depth + 1);
        }
        return;
      case "return":
        throw new ReturnSignal(s.arg ? evalExpr(s.arg, depth + 1) : undefined);
      case "break":
        throw new BreakSignal();
    }
  };

  try {
    for (const st of stmts) execStmt(st, 0);
    return { ok: true, event, warnings };
  } catch (e) {
    if (e instanceof ReturnSignal) {
      return { ok: true, event, warnings };
    }
    return {
      ok: false,
      blocked: e instanceof BlockedApiError,
      error: e instanceof Error ? e.message : String(e),
      event,
      warnings,
    };
  }
}

export function runAcroKeystroke(
  script: string,
  opts: { value: string; change: string; willCommit: boolean; targetName: string },
  fieldsMap: Record<string, string>,
): AcroRunResult {
  return executeAcroScript(script, { ...opts, rc: true }, fieldsMap);
}

export function runAcroValidate(
  script: string,
  opts: { value: string; targetName: string },
  fieldsMap: Record<string, string>,
): AcroRunResult {
  return executeAcroScript(script, { value: opts.value, rc: true, change: "", willCommit: true, targetName: opts.targetName }, fieldsMap);
}

export function runAcroCalculate(
  script: string,
  opts: { value: string; targetName: string },
  fieldsMap: Record<string, string>,
): AcroRunResult {
  return executeAcroScript(script, { value: opts.value, rc: true, change: "", willCommit: true, targetName: opts.targetName }, fieldsMap);
}

export function runAcroFormat(
  script: string,
  opts: { value: string; targetName: string },
  fieldsMap: Record<string, string>,
): AcroRunResult {
  return executeAcroScript(script, { value: opts.value, rc: true, change: "", willCommit: true, targetName: opts.targetName }, fieldsMap);
}
