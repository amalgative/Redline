/**
 * Bounded, sandboxed AcroJS subset interpreter for PDF `/AA` field actions (`/K`, `/V`, `/C`, `/F`),
 * button mouse-up triggers (`/AA /U`), and document-level `/Names /JavaScript` (§613 + §176).
 *
 * Security invariants:
 * - Zero `eval()`, `new Function()`, DOM, network, or prototype-chain access (`__proto__`, `constructor`, `prototype`).
 * - Refuses host-escape Acrobat calls (`submitForm`, `launchURL`, `exportDataObject`, `saveAs`, `mailDoc`).
 * - Captures `app.alert()` into non-blocking `warnings`.
 * - Enforces hard step (`MAX_STEPS`) and recursion (`MAX_DEPTH`) budgets so loops cannot hang the UI.
 * - Security and budget errors (`BlockedApiError`, `ScriptLimitError`) cannot be caught by user `try/catch`.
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

export interface FieldUiPatch {
  hidden?: boolean;
  readonly?: boolean;
  required?: boolean;
  display?: number;
  fillColor?: string | null;
  textColor?: string | null;
  strokeColor?: string | null;
  items?: string[];
  focus?: boolean;
}

export interface AcroEvent {
  value: string | number | boolean;
  rc: boolean;
  change: string;
  changeEx?: string;
  commitKey?: number;
  willCommit: boolean;
  targetName: string;
  selStart?: number;
  selEnd?: number;
  keyDown?: boolean;
  source?: unknown;
  target?: unknown;
}

export interface AcroRunOptions {
  /** Document-level scripts pre-evaluated into the execution scope before running the script. */
  docScripts?: readonly string[];
  numPages?: number;
  pageNum?: number;
  initialUiPatches?: Readonly<Record<string, FieldUiPatch>>;
  fieldMeta?: Readonly<Record<string, { userName?: string; type?: string; page?: number; rect?: [number, number, number, number] }>>;
}

export interface AcroRunResult {
  ok: boolean;
  blocked?: boolean;
  error?: string;
  event: AcroEvent;
  warnings: string[];
  alerts?: string[];
  uiPatches?: Record<string, FieldUiPatch>;
  recalculateRequested?: boolean;
}

/* ── Tokenizer ─────────────────────────────────────────────────────────── */

type TokKind = "num" | "str" | "regex" | "id" | "op" | "punc" | "eof";
interface Tok {
  kind: TokKind;
  val: string;
  flags?: string;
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
    if (c === "/") {
      const prev = toks[toks.length - 1];
      const canRegex =
        !prev ||
        prev.kind === "op" ||
        (prev.kind === "punc" && "([{,;:?".includes(prev.val)) ||
        (prev.kind === "id" && ["return", "typeof", "in", "case", "throw", "new"].includes(prev.val));
      if (canRegex) {
        let j = i + 1;
        let inClass = false;
        let closed = false;
        while (j < n && src[j] !== "\n") {
          const ch = src[j]!;
          if (ch === "\\" && j + 1 < n) {
            j += 2;
            continue;
          }
          if (ch === "[") inClass = true;
          else if (ch === "]") inClass = false;
          else if (ch === "/" && !inClass) {
            closed = true;
            break;
          }
          j++;
        }
        if (closed && j > i + 1) {
          const pat = src.slice(i + 1, j);
          if (pat.length > 256) throw new Error("RegExp literal exceeds maximum length");
          let fEnd = j + 1;
          while (fEnd < n && /[gimsuy]/.test(src[fEnd]!)) fEnd++;
          const flags = src.slice(j + 1, fEnd);
          toks.push({ kind: "regex", val: pat, flags });
          i = fEnd;
          continue;
        }
      }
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
  | { t: "lit"; v: string | number | boolean | null | undefined | RegExp }
  | { t: "id"; name: string }
  | { t: "arr"; items: Expr[] }
  | { t: "obj"; entries: { key: string; val: Expr }[] }
  | { t: "fn"; name: string | null; params: string[]; body: Stmt[] }
  | { t: "new"; callee: Expr; args: Expr[] }
  | { t: "member"; obj: Expr; prop: string }
  | { t: "index"; obj: Expr; key: Expr }
  | { t: "call"; callee: Expr; args: Expr[] }
  | { t: "unary"; op: string; arg: Expr }
  | { t: "update"; op: "++" | "--"; target: Expr; prefix: boolean }
  | { t: "bin"; op: string; left: Expr; right: Expr }
  | { t: "cond"; test: Expr; cons: Expr; alt: Expr }
  | { t: "assign"; op: string; target: Expr; val: Expr };

interface SwitchCase {
  test: Expr | null; // null = default
  body: Stmt[];
}

type Stmt =
  | { t: "block"; body: Stmt[] }
  | { t: "empty" }
  | { t: "var"; decls: { name: string; init: Expr | null }[] }
  | { t: "fndecl"; name: string; params: string[]; body: Stmt[] }
  | { t: "expr"; expr: Expr }
  | { t: "if"; test: Expr; cons: Stmt; alt: Stmt | null }
  | { t: "while"; test: Expr; body: Stmt }
  | { t: "do"; body: Stmt; test: Expr }
  | { t: "for"; init: Stmt | null; test: Expr | null; update: Expr | null; body: Stmt }
  | { t: "forin"; mode: "in" | "of"; targetName: string; iter: Expr; body: Stmt }
  | { t: "switch"; disc: Expr; cases: SwitchCase[] }
  | { t: "try"; block: Stmt[]; catchParam: string | null; handler: Stmt[] | null; finalizer: Stmt[] | null }
  | { t: "throw"; arg: Expr }
  | { t: "return"; arg: Expr | null }
  | { t: "break" }
  | { t: "continue" };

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

  private parseBlockStmts(): Stmt[] {
    this.expect("punc", "{");
    const body: Stmt[] = [];
    while (this.peek().kind !== "eof" && !(this.peek().kind === "punc" && this.peek().val === "}")) {
      body.push(this.parseStmt());
    }
    this.expect("punc", "}");
    return body;
  }

  private parseParamList(): string[] {
    this.expect("punc", "(");
    const params: string[] = [];
    if (!(this.peek().kind === "punc" && this.peek().val === ")")) {
      do {
        params.push(this.expect("id").val);
      } while (this.match("punc", ","));
    }
    this.expect("punc", ")");
    return params;
  }

  private parseArgList(): Expr[] {
    this.expect("punc", "(");
    const args: Expr[] = [];
    if (!(this.peek().kind === "punc" && this.peek().val === ")")) {
      do {
        args.push(this.parseExpr());
      } while (this.match("punc", ","));
    }
    this.expect("punc", ")");
    return args;
  }

  private parseStmt(): Stmt {
    return this.guard(() => {
      const t = this.peek();
      if (t.kind === "punc" && t.val === "{") {
        return { t: "block", body: this.parseBlockStmts() };
      }
      if (this.match("punc", ";")) return { t: "empty" };
      if (t.kind === "id" && (t.val === "var" || t.val === "let" || t.val === "const")) {
        this.next();
        const decls: { name: string; init: Expr | null }[] = [];
        do {
          const id = this.expect("id").val;
          const init = this.match("op", "=") ? this.parseExpr() : null;
          decls.push({ name: id, init });
        } while (this.match("punc", ","));
        this.match("punc", ";");
        return { t: "var", decls };
      }
      if (t.kind === "id" && t.val === "function") {
        this.next();
        const name = this.expect("id").val;
        const params = this.parseParamList();
        const body = this.parseBlockStmts();
        return { t: "fndecl", name, params, body };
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
      if (t.kind === "id" && t.val === "do") {
        this.next();
        const body = this.parseStmt();
        const kw = this.expect("id");
        if (kw.val !== "while") throw new Error("Expected 'while' after 'do' body");
        this.expect("punc", "(");
        const test = this.parseExpr();
        this.expect("punc", ")");
        this.match("punc", ";");
        return { t: "do", body, test };
      }
      if (t.kind === "id" && t.val === "for") {
        this.next();
        this.expect("punc", "(");
        // Check for..in / for..of
        const p0 = this.peek(0);
        const isDecl = p0.kind === "id" && (p0.val === "var" || p0.val === "let" || p0.val === "const");
        const pName = isDecl ? this.peek(1) : p0;
        const pMode = isDecl ? this.peek(2) : this.peek(1);
        if (pName.kind === "id" && pMode.kind === "id" && (pMode.val === "in" || pMode.val === "of")) {
          if (isDecl) this.next();
          const targetName = this.expect("id").val;
          const mode = this.expect("id").val as "in" | "of";
          const iter = this.parseExpr();
          this.expect("punc", ")");
          const body = this.parseStmt();
          return { t: "forin", mode, targetName, iter, body };
        }
        let init: Stmt | null = null;
        if (!this.match("punc", ";")) {
          if (this.peek().kind === "id" && (this.peek().val === "var" || this.peek().val === "let" || this.peek().val === "const")) {
            this.next();
            const id = this.expect("id").val;
            const e = this.match("op", "=") ? this.parseExpr() : null;
            this.expect("punc", ";");
            init = { t: "var", decls: [{ name: id, init: e }] };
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
      if (t.kind === "id" && t.val === "switch") {
        this.next();
        this.expect("punc", "(");
        const disc = this.parseExpr();
        this.expect("punc", ")");
        this.expect("punc", "{");
        const cases: SwitchCase[] = [];
        while (this.peek().kind !== "eof" && !(this.peek().kind === "punc" && this.peek().val === "}")) {
          if (this.peek().kind === "id" && this.peek().val === "case") {
            this.next();
            const test = this.parseExpr();
            this.expect("punc", ":");
            const body: Stmt[] = [];
            while (
              this.peek().kind !== "eof" &&
              !(this.peek().kind === "punc" && this.peek().val === "}") &&
              !(this.peek().kind === "id" && (this.peek().val === "case" || this.peek().val === "default"))
            ) {
              body.push(this.parseStmt());
            }
            cases.push({ test, body });
          } else if (this.peek().kind === "id" && this.peek().val === "default") {
            this.next();
            this.expect("punc", ":");
            const body: Stmt[] = [];
            while (
              this.peek().kind !== "eof" &&
              !(this.peek().kind === "punc" && this.peek().val === "}") &&
              !(this.peek().kind === "id" && (this.peek().val === "case" || this.peek().val === "default"))
            ) {
              body.push(this.parseStmt());
            }
            cases.push({ test: null, body });
          } else {
            throw new Error("Expected 'case' or 'default' inside switch");
          }
        }
        this.expect("punc", "}");
        return { t: "switch", disc, cases };
      }
      if (t.kind === "id" && t.val === "try") {
        this.next();
        const block = this.parseBlockStmts();
        let catchParam: string | null = null;
        let handler: Stmt[] | null = null;
        let finalizer: Stmt[] | null = null;
        if (this.peek().kind === "id" && this.peek().val === "catch") {
          this.next();
          if (this.match("punc", "(")) {
            catchParam = this.expect("id").val;
            this.expect("punc", ")");
          }
          handler = this.parseBlockStmts();
        }
        if (this.peek().kind === "id" && this.peek().val === "finally") {
          this.next();
          finalizer = this.parseBlockStmts();
        }
        return { t: "try", block, catchParam, handler, finalizer };
      }
      if (t.kind === "id" && t.val === "throw") {
        this.next();
        const arg = this.parseExpr();
        this.match("punc", ";");
        return { t: "throw", arg };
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
      if (t.kind === "id" && t.val === "continue") {
        this.next();
        this.match("punc", ";");
        return { t: "continue" };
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
    if (t.kind === "id" && t.val === "typeof") {
      this.next();
      return { t: "unary", op: "typeof", arg: this.parseUnary() };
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
      if (t.kind === "regex") {
        this.next();
        return { t: "lit", v: new RegExp(t.val, t.flags ?? "") };
      }
      if (t.kind === "id") {
        if (t.val === "new") {
          this.next();
          let callee = this.parsePrimary();
          while (this.match("punc", ".")) {
            callee = { t: "member", obj: callee, prop: this.expect("id").val };
          }
          const args = this.peek().kind === "punc" && this.peek().val === "(" ? this.parseArgList() : [];
          return { t: "new", callee, args };
        }
        if (t.val === "function") {
          this.next();
          const name = this.peek().kind === "id" ? this.next().val : null;
          const params = this.parseParamList();
          const body = this.parseBlockStmts();
          return { t: "fn", name, params, body };
        }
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
      if (this.match("punc", "{")) {
        const entries: { key: string; val: Expr }[] = [];
        if (!(this.peek().kind === "punc" && this.peek().val === "}")) {
          do {
            const k = this.peek();
            let key: string;
            if (k.kind === "id" || k.kind === "str" || k.kind === "num") {
              key = this.next().val;
            } else {
              throw new Error(`Invalid object key token '${k.val}'`);
            }
            this.expect("punc", ":");
            entries.push({ key, val: this.parseExpr() });
          } while (this.match("punc", ",") && !(this.peek().kind === "punc" && this.peek().val === "}"));
        }
        this.expect("punc", "}");
        return { t: "obj", entries };
      }
      throw new Error(`Unexpected token '${t.val || t.kind}' in script`);
    });
  }
}

/* ── Helpers ───────────────────────────────────────────────────────────── */

function clampByte(n: number): number {
  return Math.max(0, Math.min(255, Math.round(n * 255)));
}

/** Convert an Acrobat color array (`["RGB", r, g, b]`, `["G", g]`, `["CMYK", ...]`, `["T"]`) or CSS string to `#rrggbb` / `"transparent"`. */
export function acroColorToCss(v: unknown): string | null {
  if (typeof v === "string") {
    const s = v.trim();
    if (!s || /^transparent$/i.test(s)) return "transparent";
    return s;
  }
  if (!Array.isArray(v) || v.length === 0) return null;
  const space = String(v[0] ?? "").toUpperCase();
  if (space === "T") return "transparent";
  if (space === "G" && v.length >= 2) {
    const g = clampByte(Number(v[1]) || 0);
    const hex = g.toString(16).padStart(2, "0");
    return `#${hex}${hex}${hex}`;
  }
  if (space === "RGB" && v.length >= 4) {
    const r = clampByte(Number(v[1]) || 0).toString(16).padStart(2, "0");
    const g = clampByte(Number(v[2]) || 0).toString(16).padStart(2, "0");
    const b = clampByte(Number(v[3]) || 0).toString(16).padStart(2, "0");
    return `#${r}${g}${b}`;
  }
  if (space === "CMYK" && v.length >= 5) {
    const c = Math.max(0, Math.min(1, Number(v[1]) || 0));
    const m = Math.max(0, Math.min(1, Number(v[2]) || 0));
    const y = Math.max(0, Math.min(1, Number(v[3]) || 0));
    const k = Math.max(0, Math.min(1, Number(v[4]) || 0));
    const r = clampByte((1 - c) * (1 - k)).toString(16).padStart(2, "0");
    const g = clampByte((1 - m) * (1 - k)).toString(16).padStart(2, "0");
    const b = clampByte((1 - y) * (1 - k)).toString(16).padStart(2, "0");
    return `#${r}${g}${b}`;
  }
  return null;
}

const MONTH_NAMES: Record<string, number> = {
  jan: 0, january: 0, feb: 1, february: 1, mar: 2, march: 2,
  apr: 3, april: 3, may: 4, jun: 5, june: 5, jul: 6, july: 6,
  aug: 7, august: 7, sep: 8, sept: 8, september: 8, oct: 9, october: 9,
  nov: 10, november: 10, dec: 11, december: 11,
};

function parseDateWithFormat(raw: string, fmt: string): Date | null {
  const s = raw.trim();
  if (!s) return null;
  const f = fmt.trim().toLowerCase();
  const buildDate = (y: number, m1: number, d: number, hh = 0, mm = 0, ss = 0): Date | null => {
    if (y < 100) y += y >= 70 ? 1900 : 2000;
    const dt = new Date(y, m1 - 1, d, hh, mm, ss);
    if (dt.getFullYear() !== y || dt.getMonth() !== m1 - 1 || dt.getDate() !== d) return null;
    return dt;
  };

  const timeTail = /\s+(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(s);
  const hh = timeTail ? Number(timeTail[1]) : 0;
  const min = timeTail ? Number(timeTail[2]) : 0;
  const sec = timeTail && timeTail[3] ? Number(timeTail[3]) : 0;
  const datePart = timeTail ? s.slice(0, timeTail.index).trim() : s;

  let m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(datePart);
  if (m) return buildDate(Number(m[1]), Number(m[2]), Number(m[3]), hh, min, sec);

  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/.exec(datePart);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    const y = Number(m[3]);
    const isDayFirst = f.startsWith("d") || (!f.startsWith("m") && a > 12);
    return isDayFirst ? buildDate(y, b, a, hh, min, sec) : buildDate(y, a, b, hh, min, sec);
  }

  m = /^([A-Za-z]+)\s+(\d{1,2}),?\s+(\d{2,4})$/.exec(datePart);
  if (m) {
    const mon = MONTH_NAMES[m[1]!.toLowerCase()];
    if (mon !== undefined) return buildDate(Number(m[3]), mon + 1, Number(m[2]), hh, min, sec);
  }

  m = /^(\d{1,2})[- ]([A-Za-z]+)[- ](\d{2,4})$/.exec(datePart);
  if (m) {
    const mon = MONTH_NAMES[m[2]!.toLowerCase()];
    if (mon !== undefined) return buildDate(Number(m[3]), mon + 1, Number(m[1]), hh, min, sec);
  }

  const fallback = new Date(s);
  return Number.isNaN(fallback.getTime()) ? null : fallback;
}

function toNum(v: unknown): number {
  if (typeof v === "number") return v;
  if (typeof v === "boolean") return v ? 1 : 0;
  let s = String(v ?? "").trim();
  const parenNeg = s.startsWith("(") && s.endsWith(")");
  if (parenNeg) s = s.slice(1, -1);
  s = s.replace(/[$€£¥%\s,]/g, "");
  if (!s) return 0;
  const n = Number(s);
  if (!Number.isFinite(n)) return NaN;
  return parenNeg ? -n : n;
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
  const d = parseDateWithFormat(trimmed, pattern);
  if (!d) return raw;
  return formatJsDate(d, pattern);
}

const DATE_FORMAT_PRESETS: readonly string[] = [
  "m/d",
  "m/d/yy",
  "mm/dd/yy",
  "mm/yy",
  "d-mmm",
  "d-mmm-yy",
  "dd-mmm-yy",
  "yy-mm-dd",
  "mmm-yy",
  "mmmm-yy",
  "mmm d, yyyy",
  "mmmm d, yyyy",
  "m/d/yy h:MM tt",
  "m/d/yy HH:MM",
  "yyyy-mm-dd",
];

const SHORT_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const FULL_MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

function formatJsDate(d: Date, pattern: string): string {
  const hrs24 = d.getHours();
  const hrs12 = hrs24 % 12 || 12;
  const tokens: Record<string, string> = {
    yyyy: String(d.getFullYear()),
    yy: String(d.getFullYear()).slice(-2),
    mmmm: FULL_MONTHS[d.getMonth()]!,
    mmm: SHORT_MONTHS[d.getMonth()]!,
    mm: String(d.getMonth() + 1).padStart(2, "0"),
    m: String(d.getMonth() + 1),
    dd: String(d.getDate()).padStart(2, "0"),
    d: String(d.getDate()),
    HH: String(hrs24).padStart(2, "0"),
    H: String(hrs24),
    hh: String(hrs12).padStart(2, "0"),
    h: String(hrs12),
    MM: String(d.getMinutes()).padStart(2, "0"),
    ss: String(d.getSeconds()).padStart(2, "0"),
    tt: hrs24 >= 12 ? "pm" : "am",
  };
  return pattern.replace(/yyyy|yy|mmmm|mmm|mm|m|dd|d|HH|H|hh|h|MM|ss|tt/g, (tok) => tokens[tok] ?? tok);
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

function formatTime(raw: string, ptf: number): string {
  const s = raw.trim();
  if (!s) return "";
  const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)?$/i.exec(s);
  if (!m) return raw;
  let hh = Number(m[1]);
  const mm = Number(m[2]);
  const ss = Number(m[3] ?? 0);
  const mer = m[4]?.toLowerCase();
  if (mer === "pm" && hh < 12) hh += 12;
  if (mer === "am" && hh === 12) hh = 0;
  if (ptf === 2 || ptf === 3) {
    return ptf === 2
      ? `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`
      : `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")}`;
  }
  const h12 = hh % 12 || 12;
  const ap = hh >= 12 ? "PM" : "AM";
  return ptf === 1
    ? `${h12}:${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")} ${ap}`
    : `${h12}:${String(mm).padStart(2, "0")} ${ap}`;
}

function utilPrintf(fmt: string, args: unknown[]): string {
  let idx = 0;
  return fmt.replace(/%(,)?(?:\.(\d+))?([dfis])/g, (_, grp, dec, spec) => {
    const val = args[idx++];
    if (spec === "s") return String(val ?? "");
    const num = toNum(val);
    if (!Number.isFinite(num)) return "0";
    if (spec === "d" || spec === "i") return String(Math.trunc(num));
    const d = dec !== undefined ? Number(dec) : 2;
    return formatWithSep(num, d, grp ? 0 : 1);
  });
}

function matchesSpecialMask(val: string, mask: string): boolean {
  if (!val) return true;
  if (val.length > mask.length) return false;
  for (let i = 0; i < val.length; i++) {
    const ch = val[i]!;
    const mk = mask[i]!;
    if (mk === "9") {
      if (!/[0-9]/.test(ch)) return false;
    } else if (mk === "A") {
      if (!/[A-Za-z]/.test(ch)) return false;
    } else if (mk === "O") {
      if (!/[A-Za-z0-9]/.test(ch)) return false;
    } else if (mk !== "X") {
      if (ch !== mk) return false;
    }
  }
  return true;
}

class BlockedApiError extends Error {}
class ScriptLimitError extends Error {}
class ReturnSignal {
  constructor(public readonly value: unknown) {}
}
class BreakSignal {}
class ContinueSignal {}
class UserThrowSignal {
  constructor(public readonly value: unknown) {}
}

interface ScopeFrame {
  vars: Record<string, unknown>;
  parent: ScopeFrame | null;
}

/* ── Interpreter ───────────────────────────────────────────────────────── */

export function executeAcroScript(
  script: string,
  initialEvent: Partial<AcroEvent>,
  fieldsMap: Record<string, string>,
  options?: AcroRunOptions,
): AcroRunResult {
  const warnings: string[] = [];
  const alerts: string[] = [];
  const uiPatches: Record<string, FieldUiPatch> = {};
  let recalculateRequested = false;
  if (options?.initialUiPatches) {
    for (const [k, v] of Object.entries(options.initialUiPatches)) {
      uiPatches[k] = { ...v };
    }
  }
  const docScripts = options?.docScripts ?? [];
  const numPages = options?.numPages ?? 1;
  const pageNum = options?.pageNum ?? 0;

  const ensurePatch = (name: string): FieldUiPatch => {
    if (!uiPatches[name]) uiPatches[name] = {};
    return uiPatches[name]!;
  };

  const ACRO_DISPLAY = {
    visible: 0,
    hidden: 1,
    noPrint: 2,
    noView: 3,
  };

  const ACRO_COLOR = {
    transparent: ["T"],
    black: ["G", 0],
    white: ["G", 1],
    red: ["RGB", 1, 0, 0],
    green: ["RGB", 0, 1, 0],
    blue: ["RGB", 0, 0, 1],
    cyan: ["CMYK", 1, 0, 0, 0],
    magenta: ["CMYK", 0, 1, 0, 0],
    yellow: ["CMYK", 0, 0, 1, 0],
    dkGray: ["G", 0.25],
    gray: ["G", 0.5],
    ltGray: ["G", 0.75],
    equal: (a: unknown, b: unknown) => acroColorToCss(a) === acroColorToCss(b),
  };

  const fieldItemsMap = new Map<string, { label: string; exportVal: string }[]>();
  const getItemsForField = (key: string): { label: string; exportVal: string }[] => {
    const existing = fieldItemsMap.get(key);
    if (existing) return existing;
    const patchItems = uiPatches[key]?.items;
    const seeded = patchItems ? patchItems.map((s) => ({ label: s, exportVal: s })) : [];
    fieldItemsMap.set(key, seeded);
    return seeded;
  };
  const syncItemsPatch = (key: string, items: { label: string; exportVal: string }[]) => {
    ensurePatch(key).items = items.map((it) => it.label);
  };

  const getFieldProxy = (nameArg: unknown) => {
    const key = String(nameArg ?? "");
    const raw = fieldsMap[key] ?? "";
    const num = toNum(raw);
    const patch = uiPatches[key];
    const items = getItemsForField(key);
    const meta = options?.fieldMeta?.[key];
    return {
      __isFieldProxy: true,
      name: key,
      userName: meta?.userName ?? "",
      type: meta?.type ?? "text",
      page: meta?.page ?? 0,
      rect: meta?.rect ? [...meta.rect] : [0, 0, 0, 0],
      value: raw === "" ? "" : Number.isFinite(num) && /^[\s$+\-()]*[\d,.]+%?$/.test(raw) ? num : raw,
      valueAsString: raw,
      defaultValue: "",
      display: patch?.display ?? (patch?.hidden ? ACRO_DISPLAY.hidden : ACRO_DISPLAY.visible),
      hidden: patch?.hidden ?? false,
      readonly: patch?.readonly ?? false,
      required: patch?.required ?? false,
      fillColor: patch?.fillColor ?? "transparent",
      textColor: patch?.textColor ?? "#000000",
      strokeColor: patch?.strokeColor ?? null,
      borderColor: patch?.strokeColor ?? null,
      get numItems() {
        return getItemsForField(key).length;
      },
      get currentValueIndices() {
        const cur = String(fieldsMap[key] ?? "");
        const idx = getItemsForField(key).findIndex((it) => it.exportVal === cur || it.label === cur);
        return idx;
      },
      getItemAt: (nIdx: unknown, bExportValue = true) => {
        const list = getItemsForField(key);
        const idx = Number(nIdx);
        const item = list[Number.isFinite(idx) ? idx : list.length - 1];
        if (!item) return "";
        return bExportValue ? item.exportVal : item.label;
      },
      checkThisBox: (_widgetIdx = 0, bCheck = true) => {
        const next = bCheck ? "Yes" : "Off";
        fieldsMap[key] = next;
      },
      isBoxChecked: (_widgetIdx = 0) => {
        const cur = String(fieldsMap[key] ?? "").trim().toLowerCase();
        return cur !== "" && cur !== "off" && cur !== "no" && cur !== "false" && cur !== "0";
      },
      setItems: (rawItems: unknown) => {
        if (!Array.isArray(rawItems)) return;
        const parsed = rawItems.map((entry) =>
          Array.isArray(entry)
            ? { label: String(entry[0] ?? ""), exportVal: String(entry[1] ?? entry[0] ?? "") }
            : { label: String(entry ?? ""), exportVal: String(entry ?? "") },
        );
        fieldItemsMap.set(key, parsed);
        syncItemsPatch(key, parsed);
        fieldsMap[key] = parsed.length > 0 ? parsed[0]!.exportVal : "";
      },
      clearItems: () => {
        fieldItemsMap.set(key, []);
        syncItemsPatch(key, []);
        fieldsMap[key] = "";
      },
      insertItemAt: (cName: unknown, cExport?: unknown, nIdx?: unknown) => {
        const list = getItemsForField(key);
        const item = {
          label: String(cName ?? ""),
          exportVal: cExport !== undefined ? String(cExport) : String(cName ?? ""),
        };
        const idx = nIdx !== undefined && Number.isFinite(Number(nIdx))
          ? Math.max(0, Math.min(list.length, Number(nIdx)))
          : list.length;
        list.splice(idx, 0, item);
        syncItemsPatch(key, list);
      },
      deleteItemAt: (nIdx?: unknown) => {
        const list = getItemsForField(key);
        if (list.length === 0) return;
        const idx = nIdx !== undefined && Number.isFinite(Number(nIdx))
          ? Number(nIdx)
          : list.length - 1;
        if (idx >= 0 && idx < list.length) {
          list.splice(idx, 1);
          syncItemsPatch(key, list);
        }
      },
      setFocus: () => {
        ensurePatch(key).focus = true;
      },
      items: items.map((it) => it.label),
      getArray: () => [getFieldProxy(key)],
    };
  };

  const event: AcroEvent = {
    value: initialEvent.value ?? "",
    rc: initialEvent.rc ?? true,
    change: initialEvent.change ?? "",
    willCommit: initialEvent.willCommit ?? true,
    targetName: initialEvent.targetName ?? "",
    selStart: initialEvent.selStart ?? 0,
    selEnd: initialEvent.selEnd ?? 0,
    keyDown: initialEvent.keyDown ?? false,
    ...(initialEvent.source !== undefined ? { source: initialEvent.source } : {}),
    get target() {
      return getFieldProxy(this.targetName);
    },
  };

  const parsedDocPrograms: Stmt[][] = [];
  let stmts: Stmt[] = [];
  try {
    for (const ds of docScripts) {
      if (ds.trim()) parsedDocPrograms.push(new Parser(tokenize(ds)).parseProgram());
    }
    if (script.trim()) {
      stmts = new Parser(tokenize(script)).parseProgram();
    }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e), event, warnings, alerts, uiPatches };
  }

  if (parsedDocPrograms.length === 0 && stmts.length === 0) {
    return { ok: true, event, warnings, alerts, uiPatches };
  }

  let steps = 0;
  const tick = () => {
    steps++;
    if (steps > MAX_STEPS) throw new ScriptLimitError("Script exceeded maximum execution step limit");
  };

  const rootScope: ScopeFrame = { vars: Object.create(null), parent: null };

  const resolveScope = (scope: ScopeFrame, name: string): ScopeFrame | null => {
    let cur: ScopeFrame | null = scope;
    while (cur) {
      if (Object.prototype.hasOwnProperty.call(cur.vars, name)) return cur;
      cur = cur.parent;
    }
    return null;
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
    log: Math.log,
    exp: Math.exp,
    sin: Math.sin,
    cos: Math.cos,
    tan: Math.tan,
    atan: Math.atan,
    atan2: Math.atan2,
    sign: Math.sign,
    cbrt: Math.cbrt,
    hypot: Math.hypot,
    PI: Math.PI,
    E: Math.E,
  };

  const utilObj = {
    printf: (fmt: unknown, ...args: unknown[]) => utilPrintf(String(fmt ?? ""), args),
    printd: (fmt: unknown, d?: unknown) => {
      const dt = d instanceof Date ? d : d ? parseDateWithFormat(String(d), String(fmt ?? "mm/dd/yyyy")) ?? new Date(String(d)) : new Date();
      return Number.isNaN(dt.getTime()) ? "" : formatJsDate(dt, String(fmt ?? "mm/dd/yyyy"));
    },
    scand: (fmt: unknown, dateStr: unknown) => parseDateWithFormat(String(dateStr ?? ""), String(fmt ?? "mm/dd/yyyy")),
    printx: (fmtArg: unknown, srcArg: unknown) => {
      const fmt = String(fmtArg ?? "");
      const src = String(srcArg ?? "");
      let si = 0;
      let forceCase: "upper" | "lower" | null = null;
      let out = "";
      for (let fi = 0; fi < fmt.length; fi++) {
        const fc = fmt[fi]!;
        if (fc === ">") { forceCase = "upper"; continue; }
        if (fc === "<") { forceCase = "lower"; continue; }
        if (fc === "=") { forceCase = null; continue; }
        if (fc === "\\" && fi + 1 < fmt.length) {
          out += fmt[++fi]!;
          continue;
        }
        if (fc === "9" || fc === "A" || fc === "X" || fc === "*" || fc === "?") {
          let ch = "";
          while (si < src.length) {
            const c = src[si++]!;
            const isDigit = c >= "0" && c <= "9";
            const isAlpha = (c >= "a" && c <= "z") || (c >= "A" && c <= "Z");
            if (fc === "9" && isDigit) { ch = c; break; }
            if (fc === "A" && isAlpha) { ch = c; break; }
            if (fc === "X" && (isDigit || isAlpha)) { ch = c; break; }
            if (fc === "*" || fc === "?") { ch = c; break; }
          }
          if (!ch) break;
          if (forceCase === "upper") ch = ch.toUpperCase();
          else if (forceCase === "lower") ch = ch.toLowerCase();
          out += ch;
        } else {
          out += fc;
        }
      }
      return out;
    },
  };

  const mergedCandidate = (): string => {
    if (event.willCommit) return String(event.value ?? "");
    const base = String(event.value ?? "");
    if (event.selEnd !== undefined && event.selStart !== undefined && event.selEnd >= event.selStart && event.selEnd <= base.length && event.change.length <= 2) {
      return `${base.slice(0, event.selStart)}${event.change}${base.slice(event.selEnd)}`;
    }
    return event.change.length >= base.length && !base.endsWith(event.change) ? event.change : `${base}${event.change}`;
  };

  const afBuiltins: Record<string, (...args: unknown[]) => unknown> = {
    AFMergeChange: (evArg: unknown) => {
      const ev = (evArg && typeof evArg === "object" ? evArg : event) as Partial<AcroEvent>;
      if (ev.willCommit) return String(ev.value ?? "");
      const base = String(ev.value ?? "");
      const ch = String(ev.change ?? "");
      if (
        ev.selEnd !== undefined &&
        ev.selStart !== undefined &&
        ev.selEnd >= ev.selStart &&
        ev.selEnd <= base.length
      ) {
        return `${base.slice(0, ev.selStart)}${ch}${base.slice(ev.selEnd)}`;
      }
      return ch.length >= base.length && !base.endsWith(ch) ? ch : `${base}${ch}`;
    },
    AFMakeNumber: (v: unknown) => toNum(v),
    AFExtractNums: (strArg: unknown) => {
      const matches = String(strArg ?? "").match(/\d+(?:\.\d+)?/g);
      return matches ?? [];
    },
    AFMakeArrayFromList: (strArg: unknown) =>
      String(strArg ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    AFExactMatch: (reArg: unknown, strArg: unknown) => {
      const s = String(strArg ?? "");
      if (reArg instanceof RegExp) {
        const m = reArg.exec(s);
        return m ? m[0] === s : false;
      }
      const rx = new RegExp(`^(?:${String(reArg ?? "")})$`);
      return rx.test(s);
    },
    AFSimple: (opArg: unknown, v1Arg: unknown, v2Arg: unknown) => {
      const a = toNum(v1Arg);
      const b = toNum(v2Arg);
      if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
      const op = String(opArg ?? "SUM").toUpperCase();
      if (op === "AVG") return (a + b) / 2;
      if (op === "PRD" || op === "MUL") return a * b;
      if (op === "MIN") return Math.min(a, b);
      if (op === "MAX") return Math.max(a, b);
      if (op === "SUB") return a - b;
      if (op === "DIV") return b === 0 ? 0 : a / b;
      return a + b;
    },
    AFNumber_Format: (nDec = 2, sepStyle = 0, negStyle = 0, _curr = 0, sym = "", prepend = true) => {
      const s = String(event.value ?? "").trim();
      if (!s) return;
      const n = toNum(s);
      if (!Number.isFinite(n)) return;
      const formattedAbs = formatWithSep(Math.abs(n), Number(nDec) || 0, Number(sepStyle) || 0);
      const currency = String(sym ?? "");
      const body = currency ? (prepend ? `${currency}${formattedAbs}` : `${formattedAbs}${currency}`) : formattedAbs;
      const ns = Number(negStyle) || 0;
      if (n < 0) {
        event.value = ns === 2 || ns === 3 ? `(${body})` : `-${body}`;
        if ((ns === 1 || ns === 3) && event.targetName) {
          ensurePatch(event.targetName).textColor = "#cc0000";
        }
      } else {
        event.value = body;
        if ((ns === 1 || ns === 3) && event.targetName) {
          ensurePatch(event.targetName).textColor = "#000000";
        }
      }
    },
    AFNumber_Keystroke: (nDecArg = 2, sepStyleArg = 0) => {
      const cand = mergedCandidate();
      const nDec = Math.max(0, Number(nDecArg) || 0);
      const sepStyle = Number(sepStyleArg) || 0;
      const decChar = sepStyle === 2 || sepStyle === 3 ? "," : ".";
      if (cand && !/^[0-9.,+\-$€£¥()\s]*$/.test(cand)) {
        event.rc = false;
        warnings.push("Only numeric characters are allowed.");
      } else if (nDec === 0 && cand.includes(decChar)) {
        event.rc = false;
        warnings.push("Decimals are not allowed in an integer field.");
      } else if (cand && cand.split(decChar).length - 1 > 1) {
        event.rc = false;
        warnings.push("Multiple decimal separators are not allowed.");
      } else if (cand && event.willCommit && Number.isNaN(toNum(cand))) {
        event.rc = false;
        warnings.push("Value must be a valid number.");
      }
    },
    AFPercent_Format: (nDec = 2, sepStyle = 0) => {
      const s = String(event.value ?? "").trim();
      if (!s) return;
      const n = toNum(s);
      if (!Number.isFinite(n)) return;
      const scaled = s.includes("%") ? n : Math.abs(n) <= 1 ? n * 100 : n;
      event.value = `${formatWithSep(scaled, Number(nDec) || 0, Number(sepStyle) || 0)}%`;
    },
    AFPercent_Keystroke: () => {
      const cand = mergedCandidate();
      if (cand && !/^[0-9.,+\-%\s]*$/.test(cand)) {
        event.rc = false;
        warnings.push("Only percentage characters are allowed.");
      }
    },
    AFDate_Format: (ptf = 0) => {
      const pat = DATE_FORMAT_PRESETS[Number(ptf) || 0] ?? "mm/dd/yyyy";
      event.value = formatDateByPattern(String(event.value ?? ""), pat);
    },
    AFDate_Keystroke: (ptf = 0) => {
      const pat = DATE_FORMAT_PRESETS[Number(ptf) || 0] ?? "mm/dd/yyyy";
      afBuiltins.AFDate_KeystrokeEx!(pat);
    },
    AFDate_FormatEx: (fmt = "mm/dd/yyyy") => {
      event.value = formatDateByPattern(String(event.value ?? ""), String(fmt || "mm/dd/yyyy"));
    },
    AFDate_KeystrokeEx: (fmt = "mm/dd/yyyy") => {
      const cand = mergedCandidate();
      if (cand && !/^[0-9/\-.,\sa-zA-Z:]*$/.test(cand)) {
        event.rc = false;
        warnings.push("Invalid character for date field.");
      } else if (event.willCommit && cand.trim() && !parseDateWithFormat(cand, String(fmt || "mm/dd/yyyy"))) {
        event.rc = false;
        warnings.push(`Invalid date for format ${String(fmt || "mm/dd/yyyy")}`);
      }
    },
    AFParseDateEx: (cString = "", cOrder = "mm/dd/yyyy") => parseDateWithFormat(String(cString ?? ""), String(cOrder || "mm/dd/yyyy")),
    AFTime_Format: (ptf = 0) => {
      event.value = formatTime(String(event.value ?? ""), Number(ptf) || 0);
    },
    AFTime_FormatEx: (fmt = "h:MM tt") => {
      const s = String(event.value ?? "").trim();
      if (!s) return;
      const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)?$/i.exec(s);
      if (!m) return;
      let hh = Number(m[1]);
      if (m[4]?.toLowerCase() === "pm" && hh < 12) hh += 12;
      if (m[4]?.toLowerCase() === "am" && hh === 12) hh = 0;
      const d = new Date(2026, 0, 1, hh, Number(m[2]), Number(m[3] ?? 0));
      event.value = formatJsDate(d, String(fmt || "h:MM tt"));
    },
    AFTime_Keystroke: () => {
      const cand = mergedCandidate();
      if (cand && !/^[0-9:\sapmAPM]*$/.test(cand)) {
        event.rc = false;
        warnings.push("Invalid character for time field.");
      }
    },
    AFTime_KeystrokeEx: () => {
      afBuiltins.AFTime_Keystroke!();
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
      const code = Number(psf) || 0;
      const raw = String(event.value ?? "").trim();
      if (!raw) return;
      const digits = raw.replace(/\D/g, "");
      const expectedLen = code === 0 ? 5 : code === 1 || code === 3 ? 9 : code === 2 ? 10 : 0;
      if (expectedLen > 0 && digits.length !== expectedLen) {
        event.rc = false;
        const label = code === 0 ? "5-digit ZIP" : code === 1 ? "9-digit ZIP+4" : code === 2 ? "10-digit phone number" : "9-digit SSN";
        warnings.push(`Invalid value: expected ${label}.`);
        return;
      }
      event.value = formatSpecial(raw, code);
    },
    AFSpecial_FormatEx: (mask = "") => {
      const m = String(mask ?? "");
      if (!m) return;
      const raw = String(event.value ?? "");
      if (matchesSpecialMask(raw, m)) event.value = raw;
    },
    AFSpecial_Keystroke: () => {
      const cand = mergedCandidate();
      if (cand && !/^[0-9()\-\s]*$/.test(cand)) {
        event.rc = false;
        warnings.push("Invalid character for special format field.");
      }
    },
    AFSpecial_KeystrokeEx: (mask = "") => {
      const cand = mergedCandidate();
      if (!matchesSpecialMask(cand, String(mask ?? ""))) {
        event.rc = false;
        warnings.push(`Value does not match mask ${String(mask ?? "")}.`);
      }
    },
    AFString_Keystroke: (maxLen = 0) => {
      const limit = Number(maxLen) || 0;
      const cand = mergedCandidate();
      if (limit > 0 && cand.length > limit) {
        event.rc = false;
        warnings.push(`Maximum length is ${limit} characters.`);
      }
    },
  };

  const resetForm = (fields?: unknown) => {
    if (Array.isArray(fields)) {
      for (const name of fields) {
        const k = String(name ?? "");
        if (k in fieldsMap) fieldsMap[k] = "";
      }
      return;
    }
    for (const k of Object.keys(fieldsMap)) {
      fieldsMap[k] = "";
    }
  };

  const thisObj = {
    __isThisProxy: true,
    getField: getFieldProxy,
    resetForm,
    calculateNow: () => {
      recalculateRequested = true;
    },
    numPages,
    pageNum,
    get numFields() {
      return Object.keys(fieldsMap).length;
    },
    getNthFieldName: (n: unknown) => Object.keys(fieldsMap)[Number(n) || 0] ?? "",
  };

  const appObj = {
    alert: (msg: unknown) => {
      let text = "";
      if (msg && typeof msg === "object") {
        const o = msg as Record<string, unknown>;
        const cMsg = String(o.cMsg ?? "");
        const cTitle = typeof o.cTitle === "string" && o.cTitle.trim() ? o.cTitle.trim() : "";
        text = cTitle ? `${cTitle}: ${cMsg}` : cMsg;
      } else {
        text = String(msg ?? "");
      }
      if (text) {
        alerts.push(text);
        warnings.push(text);
      }
      return 1;
    },
  };

  const objectNs = {
    keys: (o: unknown) => {
      if (!o || typeof o !== "object") return [];
      return Object.keys(o as Record<string, unknown>).filter((k) => !BLOCKED_IDENTS.has(k));
    },
    values: (o: unknown) => {
      if (!o || typeof o !== "object") return [];
      return Object.keys(o as Record<string, unknown>)
        .filter((k) => !BLOCKED_IDENTS.has(k))
        .map((k) => (o as Record<string, unknown>)[k]);
    },
    entries: (o: unknown) => {
      if (!o || typeof o !== "object") return [];
      return Object.keys(o as Record<string, unknown>)
        .filter((k) => !BLOCKED_IDENTS.has(k))
        .map((k) => [k, (o as Record<string, unknown>)[k]]);
    },
  };

  const arrayNs = Object.assign((...items: unknown[]) => items, {
    isArray: (v: unknown) => Array.isArray(v),
  });

  const globals: Record<string, unknown> = {
    Math: mathNs,
    Object: objectNs,
    util: utilObj,
    color: ACRO_COLOR,
    display: ACRO_DISPLAY,
    Number: (v: unknown) => toNum(v),
    String: (v: unknown) => String(v ?? ""),
    Boolean: (v: unknown) => Boolean(v),
    Array: arrayNs,
    Date: (...args: unknown[]) =>
      args.length === 0 ? new Date() : args.length === 1 ? new Date(args[0] as string | number) : new Date(Number(args[0]), Number(args[1]), Number(args[2] ?? 1)),
    parseFloat: (v: unknown) => Number.parseFloat(String(v ?? "")),
    parseInt: (v: unknown, r?: unknown) => Number.parseInt(String(v ?? ""), r !== undefined ? Number(r) : 10),
    isNaN: (v: unknown) => Number.isNaN(Number(v)),
    isFinite: (v: unknown) => Number.isFinite(Number(v)),
    RegExp: (pattern: unknown, flags?: unknown) => {
      const pat = String(pattern ?? "");
      if (pat.length > 256) throw new ScriptLimitError("RegExp pattern exceeds maximum length");
      const fl = flags !== undefined ? String(flags).replace(/[^gimsuy]/g, "").slice(0, 6) : undefined;
      return new RegExp(pat, fl);
    },
    ...afBuiltins,
  };

  const makeFn = (params: string[], body: Stmt[], closure: ScopeFrame, fnDepth: number) => {
    return (...args: unknown[]): unknown => {
      if (fnDepth + 1 > MAX_DEPTH) throw new ScriptLimitError("Function recursion limit exceeded");
      const frame: ScopeFrame = { vars: Object.create(null), parent: closure };
      for (let i = 0; i < params.length; i++) {
        frame.vars[params[i]!] = args[i];
      }
      try {
        for (const st of body) execStmt(st, frame, fnDepth + 1);
        return undefined;
      } catch (sig) {
        if (sig instanceof ReturnSignal) return sig.value;
        throw sig;
      }
    };
  };

  const evalMember = (obj: unknown, prop: string): unknown => {
    if (BLOCKED_IDENTS.has(prop)) throw new BlockedApiError(`Blocked property access: ${prop}`);
    if (BLOCKED_METHODS.has(prop)) throw new BlockedApiError(`Blocked form host API: ${prop}`);
    if (obj === null || obj === undefined) throw new Error(`Cannot read '${prop}' of ${String(obj)}`);
    if (obj === event) {
      if (prop === "target") return getFieldProxy(event.targetName);
      return (event as unknown as Record<string, unknown>)[prop];
    }
    if (obj === appObj) return (appObj as Record<string, unknown>)[prop];
    if (obj === mathNs) return (mathNs as Record<string, unknown>)[prop];
    if (obj === objectNs) return (objectNs as Record<string, unknown>)[prop];
    if (obj === arrayNs && prop === "isArray") return arrayNs.isArray;
    if (obj === utilObj) return (utilObj as Record<string, unknown>)[prop];
    if (typeof obj === "number") {
      if (prop === "toFixed") return (d?: unknown) => obj.toFixed(Math.max(0, Math.min(20, Number(d ?? 0) || 0)));
      if (prop === "toString") return (radix?: unknown) => obj.toString(radix === undefined ? 10 : Math.max(2, Math.min(36, Number(radix) || 10)));
      throw new BlockedApiError(`Unsupported number property '${prop}'`);
    }
    if (typeof obj === "string") {
      if (prop === "length") return obj.length;
      if (prop === "trim") return () => obj.trim();
      if (prop === "toUpperCase") return () => obj.toUpperCase();
      if (prop === "toLowerCase") return () => obj.toLowerCase();
      if (prop === "toString") return () => obj;
      if (prop === "charAt") return (idx?: unknown) => obj.charAt(Number(idx ?? 0));
      if (prop === "charCodeAt") return (idx?: unknown) => obj.charCodeAt(Number(idx ?? 0));
      if (prop === "includes") return (s: unknown) => obj.includes(String(s ?? ""));
      if (prop === "split") return (sep: unknown) => obj.split(String(sep ?? ""));
      if (prop === "slice") return (a?: unknown, b?: unknown) => obj.slice(Number(a ?? 0), b === undefined ? undefined : Number(b));
      if (prop === "substring") return (a?: unknown, b?: unknown) => obj.substring(Number(a ?? 0), b === undefined ? undefined : Number(b));
      if (prop === "indexOf") return (s: unknown) => obj.indexOf(String(s ?? ""));
      if (prop === "lastIndexOf") return (s: unknown) => obj.lastIndexOf(String(s ?? ""));
      if (prop === "padStart") return (len: unknown, fill?: unknown) => obj.padStart(Math.min(1000, Number(len) || 0), fill === undefined ? " " : String(fill));
      if (prop === "padEnd") return (len: unknown, fill?: unknown) => obj.padEnd(Math.min(1000, Number(len) || 0), fill === undefined ? " " : String(fill));
      if (prop === "repeat") return (n: unknown) => obj.repeat(Math.max(0, Math.min(1000, Math.trunc(Number(n) || 0))));
      if (prop === "startsWith") return (s: unknown) => obj.startsWith(String(s ?? ""));
      if (prop === "endsWith") return (s: unknown) => obj.endsWith(String(s ?? ""));
      if (prop === "replace") return (a: unknown, b: unknown) =>
        obj.replace(a instanceof RegExp ? a : String(a ?? ""), String(b ?? ""));
      if (prop === "replaceAll") return (a: unknown, b: unknown) => {
        if (a instanceof RegExp) {
          const fl = a.flags.includes("g") ? a.flags : `${a.flags}g`;
          return obj.replace(new RegExp(a.source, fl), String(b ?? ""));
        }
        return obj.split(String(a ?? "")).join(String(b ?? ""));
      };
      if (prop === "match") return (a: unknown) =>
        a instanceof RegExp ? obj.match(a) : obj.match(String(a ?? ""));
      throw new BlockedApiError(`Unsupported string property '${prop}'`);
    }
    if (obj instanceof RegExp) {
      if (prop === "test") return (s: unknown) => obj.test(String(s ?? ""));
      if (prop === "exec") return (s: unknown) => obj.exec(String(s ?? ""));
      if (prop === "source") return obj.source;
      if (prop === "flags") return obj.flags;
      throw new BlockedApiError(`Unsupported RegExp property '${prop}'`);
    }
    if (Array.isArray(obj)) {
      if (prop === "length") return obj.length;
      if (prop === "join") return (sep?: unknown) => obj.join(sep === undefined ? "," : String(sep));
      if (prop === "push") return (...vals: unknown[]) => obj.push(...vals);
      if (prop === "pop") return () => obj.pop();
      if (prop === "shift") return () => obj.shift();
      if (prop === "unshift") return (...vals: unknown[]) => obj.unshift(...vals);
      if (prop === "reverse") return () => obj.reverse();
      if (prop === "concat") return (...vals: unknown[]) => obj.concat(...vals);
      if (prop === "splice") return (start: unknown, deleteCount?: unknown, ...items: unknown[]) =>
        deleteCount === undefined ? obj.splice(Number(start) || 0) : obj.splice(Number(start) || 0, Number(deleteCount) || 0, ...items);
      if (prop === "includes") return (v: unknown) => obj.includes(v);
      if (prop === "indexOf") return (v: unknown) => obj.indexOf(v);
      if (prop === "lastIndexOf") return (v: unknown) => obj.lastIndexOf(v);
      if (prop === "slice") return (a?: unknown, b?: unknown) => obj.slice(Number(a ?? 0), b === undefined ? undefined : Number(b));
      if (prop === "forEach") return (fn: unknown) => {
        if (typeof fn !== "function") throw new Error("forEach callback must be a function");
        for (let i = 0; i < obj.length; i++) { tick(); (fn as (...xs: unknown[]) => unknown)(obj[i], i, obj); }
      };
      if (prop === "map") return (fn: unknown) => {
        if (typeof fn !== "function") throw new Error("map callback must be a function");
        const out: unknown[] = [];
        for (let i = 0; i < obj.length; i++) { tick(); out.push((fn as (...xs: unknown[]) => unknown)(obj[i], i, obj)); }
        return out;
      };
      if (prop === "filter") return (fn: unknown) => {
        if (typeof fn !== "function") throw new Error("filter callback must be a function");
        const out: unknown[] = [];
        for (let i = 0; i < obj.length; i++) { tick(); if ((fn as (...xs: unknown[]) => unknown)(obj[i], i, obj)) out.push(obj[i]); }
        return out;
      };
      if (prop === "reduce") return (...args: unknown[]) => {
        const fn = args[0];
        if (typeof fn !== "function") throw new Error("reduce callback must be a function");
        const hasInit = args.length >= 2;
        let acc = hasInit ? args[1] : obj[0];
        const start = hasInit ? 0 : 1;
        for (let i = start; i < obj.length; i++) { tick(); acc = (fn as (...xs: unknown[]) => unknown)(acc, obj[i], i, obj); }
        return acc;
      };
      if (prop === "some") return (fn: unknown) => {
        if (typeof fn !== "function") throw new Error("some callback must be a function");
        for (let i = 0; i < obj.length; i++) { tick(); if ((fn as (...xs: unknown[]) => unknown)(obj[i], i, obj)) return true; }
        return false;
      };
      if (prop === "every") return (fn: unknown) => {
        if (typeof fn !== "function") throw new Error("every callback must be a function");
        for (let i = 0; i < obj.length; i++) { tick(); if (!(fn as (...xs: unknown[]) => unknown)(obj[i], i, obj)) return false; }
        return true;
      };
      if (prop === "find") return (fn: unknown) => {
        if (typeof fn !== "function") throw new Error("find callback must be a function");
        for (let i = 0; i < obj.length; i++) { tick(); if ((fn as (...xs: unknown[]) => unknown)(obj[i], i, obj)) return obj[i]; }
        return undefined;
      };
      if (prop === "findIndex") return (fn: unknown) => {
        if (typeof fn !== "function") throw new Error("findIndex callback must be a function");
        for (let i = 0; i < obj.length; i++) { tick(); if ((fn as (...xs: unknown[]) => unknown)(obj[i], i, obj)) return i; }
        return -1;
      };
      throw new BlockedApiError(`Unsupported array property '${prop}'`);
    }
    if (obj instanceof Date) {
      if (prop === "getFullYear") return () => obj.getFullYear();
      if (prop === "getMonth") return () => obj.getMonth();
      if (prop === "getDate") return () => obj.getDate();
      if (prop === "getHours") return () => obj.getHours();
      if (prop === "getMinutes") return () => obj.getMinutes();
      if (prop === "getSeconds") return () => obj.getSeconds();
      if (prop === "getTime") return () => obj.getTime();
      if (prop === "toISOString") return () => obj.toISOString();
      throw new BlockedApiError(`Unsupported Date property '${prop}'`);
    }
    if (typeof obj === "object") {
      const rec = obj as Record<string, unknown>;
      if (rec.__isThisProxy) {
        if (prop === "getField") return getFieldProxy;
        if (prop === "resetForm") return resetForm;
        if (prop === "calculateNow") return thisObj.calculateNow;
        if (prop === "numPages") return numPages;
        if (prop === "pageNum") return pageNum;
        if (prop === "numFields") return Object.keys(fieldsMap).length;
        if (prop === "getNthFieldName") return thisObj.getNthFieldName;
      }
      if (Object.prototype.hasOwnProperty.call(rec, prop)) return rec[prop];
    }
    return undefined;
  };

  const evalExpr = (e: Expr, scope: ScopeFrame, depth: number): unknown => {
    tick();
    if (depth > MAX_DEPTH) throw new ScriptLimitError("Expression recursion limit exceeded");
    switch (e.t) {
      case "lit":
        return e.v;
      case "id": {
        if (BLOCKED_IDENTS.has(e.name) || BLOCKED_METHODS.has(e.name)) {
          throw new BlockedApiError(`Blocked identifier '${e.name}'`);
        }
        if (e.name === "event") return event;
        if (e.name === "this") return thisObj;
        if (e.name === "app") return appObj;
        const found = resolveScope(scope, e.name);
        if (found) return found.vars[e.name];
        if (Object.prototype.hasOwnProperty.call(globals, e.name)) return globals[e.name];
        return undefined;
      }
      case "arr":
        return e.items.map((it) => evalExpr(it, scope, depth + 1));
      case "obj": {
        const out: Record<string, unknown> = Object.create(null);
        for (const en of e.entries) {
          if (BLOCKED_IDENTS.has(en.key)) throw new BlockedApiError(`Blocked object key '${en.key}'`);
          out[en.key] = evalExpr(en.val, scope, depth + 1);
        }
        return out;
      }
      case "fn": {
        const fn = makeFn(e.params, e.body, scope, depth);
        if (e.name) scope.vars[e.name] = fn;
        return fn;
      }
      case "new": {
        if (e.callee.t !== "id" || (e.callee.name !== "Array" && e.callee.name !== "Date" && e.callee.name !== "RegExp")) {
          const nm = e.callee.t === "id" ? e.callee.name : "expression";
          throw new BlockedApiError(`Unsupported constructor 'new ${nm}'`);
        }
        const args = e.args.map((a) => evalExpr(a, scope, depth + 1));
        if (e.callee.name === "Array") return args;
        if (e.callee.name === "RegExp") return (globals.RegExp as (...xs: unknown[]) => unknown)(...args);
        return (globals.Date as (...xs: unknown[]) => unknown)(...args);
      }
      case "member": {
        const obj = evalExpr(e.obj, scope, depth + 1);
        return evalMember(obj, e.prop);
      }
      case "index": {
        const obj = evalExpr(e.obj, scope, depth + 1);
        const key = evalExpr(e.key, scope, depth + 1);
        if (Array.isArray(obj) && typeof key === "number") return obj[key];
        if (typeof obj === "string" && typeof key === "number") return obj[key];
        if (obj && typeof obj === "object" && typeof key === "string") {
          if (BLOCKED_IDENTS.has(key)) throw new BlockedApiError(`Blocked key '${key}'`);
          const rec = obj as Record<string, unknown>;
          return Object.prototype.hasOwnProperty.call(rec, key) ? rec[key] : undefined;
        }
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
        const fn = evalExpr(e.callee, scope, depth + 1);
        if (typeof fn !== "function") throw new Error("Attempted to call a non-function value");
        const args = e.args.map((a) => evalExpr(a, scope, depth + 1));
        return (fn as (...xs: unknown[]) => unknown)(...args);
      }
      case "unary": {
        if (e.op === "typeof") {
          const v = e.arg.t === "id" && !resolveScope(scope, e.arg.name) && !(e.arg.name in globals) && !["event", "this", "app"].includes(e.arg.name)
            ? undefined
            : evalExpr(e.arg, scope, depth + 1);
          return typeof v;
        }
        const v = evalExpr(e.arg, scope, depth + 1);
        if (e.op === "!") return !v;
        if (e.op === "-") return -Number(v);
        if (e.op === "+") return Number(v);
        return v;
      }
      case "update": {
        const cur = Number(evalExpr(e.target, scope, depth + 1)) || 0;
        const nextVal = e.op === "++" ? cur + 1 : cur - 1;
        assignTarget(e.target, nextVal, scope, depth + 1);
        return e.prefix ? nextVal : cur;
      }
      case "bin": {
        if (e.op === "&&") {
          const l = evalExpr(e.left, scope, depth + 1);
          return l ? evalExpr(e.right, scope, depth + 1) : l;
        }
        if (e.op === "||") {
          const l = evalExpr(e.left, scope, depth + 1);
          return l ? l : evalExpr(e.right, scope, depth + 1);
        }
        const l = evalExpr(e.left, scope, depth + 1);
        const r = evalExpr(e.right, scope, depth + 1);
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
        return evalExpr(e.test, scope, depth + 1) ? evalExpr(e.cons, scope, depth + 1) : evalExpr(e.alt, scope, depth + 1);
      case "assign": {
        const rhs = evalExpr(e.val, scope, depth + 1);
        if (e.op === "=") {
          return assignTarget(e.target, rhs, scope, depth + 1);
        }
        const cur = evalExpr(e.target, scope, depth + 1);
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
        return assignTarget(e.target, computed, scope, depth + 1);
      }
    }
  };

  const assignTarget = (target: Expr, value: unknown, scope: ScopeFrame, depth: number): unknown => {
    if (target.t === "id") {
      if (BLOCKED_IDENTS.has(target.name)) throw new BlockedApiError(`Blocked identifier '${target.name}'`);
      const owner = resolveScope(scope, target.name) ?? rootScope;
      owner.vars[target.name] = value;
      return value;
    }
    if (target.t === "member") {
      if (BLOCKED_IDENTS.has(target.prop)) throw new BlockedApiError(`Blocked property '${target.prop}'`);
      const obj = evalExpr(target.obj, scope, depth + 1);
      if (obj === event) {
        if (target.prop === "value") event.value = value as string | number | boolean;
        else if (target.prop === "rc") event.rc = Boolean(value);
        else if (target.prop === "change") event.change = String(value ?? "");
        return value;
      }
      if (obj && typeof obj === "object" && (obj as Record<string, unknown>).__isFieldProxy) {
        const rec = obj as Record<string, unknown> & { name: string; value: unknown; valueAsString: string };
        const p = target.prop;
        if (p === "display") {
          const d = Number(value);
          const patch = ensurePatch(rec.name);
          patch.display = d;
          patch.hidden = d === ACRO_DISPLAY.hidden || d === ACRO_DISPLAY.noView;
          rec.display = d;
          rec.hidden = patch.hidden;
          return value;
        }
        if (p === "hidden") {
          const h = Boolean(value);
          const patch = ensurePatch(rec.name);
          patch.hidden = h;
          patch.display = h ? ACRO_DISPLAY.hidden : ACRO_DISPLAY.visible;
          rec.hidden = h;
          rec.display = patch.display;
          return value;
        }
        if (p === "readonly") {
          const ro = Boolean(value);
          ensurePatch(rec.name).readonly = ro;
          rec.readonly = ro;
          return value;
        }
        if (p === "required") {
          const req = Boolean(value);
          ensurePatch(rec.name).required = req;
          rec.required = req;
          return value;
        }
        if (p === "fillColor") {
          const css = acroColorToCss(value);
          ensurePatch(rec.name).fillColor = css;
          rec.fillColor = css;
          return value;
        }
        if (p === "textColor") {
          const css = acroColorToCss(value);
          ensurePatch(rec.name).textColor = css;
          rec.textColor = css;
          return value;
        }
        if (p === "strokeColor" || p === "borderColor") {
          const css = acroColorToCss(value);
          ensurePatch(rec.name).strokeColor = css;
          rec.strokeColor = css;
          rec.borderColor = css;
          return value;
        }
        const str = String(value ?? "");
        rec.value = value;
        rec.valueAsString = str;
        fieldsMap[rec.name] = str;
        return value;
      }
      if (obj && typeof obj === "object" && !(obj as Record<string, unknown>).__isThisProxy) {
        (obj as Record<string, unknown>)[target.prop] = value;
        return value;
      }
      throw new BlockedApiError(`Cannot assign property '${target.prop}'`);
    }
    if (target.t === "index") {
      const obj = evalExpr(target.obj, scope, depth + 1);
      const key = evalExpr(target.key, scope, depth + 1);
      if (Array.isArray(obj) && typeof key === "number") {
        obj[key] = value;
        return value;
      }
      if (obj && typeof obj === "object" && typeof key === "string" && !BLOCKED_IDENTS.has(key)) {
        (obj as Record<string, unknown>)[key] = value;
        return value;
      }
      throw new BlockedApiError("Unsupported indexed assignment");
    }
    throw new Error("Invalid assignment target");
  };

  const execStmt = (s: Stmt, scope: ScopeFrame, depth: number): void => {
    tick();
    if (depth > MAX_DEPTH) throw new ScriptLimitError("Statement depth limit exceeded");
    switch (s.t) {
      case "empty":
        return;
      case "block":
        for (const sub of s.body) execStmt(sub, scope, depth + 1);
        return;
      case "var":
        for (const d of s.decls) {
          scope.vars[d.name] = d.init ? evalExpr(d.init, scope, depth + 1) : undefined;
        }
        return;
      case "fndecl":
        scope.vars[s.name] = makeFn(s.params, s.body, scope, depth);
        return;
      case "expr":
        evalExpr(s.expr, scope, depth + 1);
        return;
      case "if":
        if (evalExpr(s.test, scope, depth + 1)) execStmt(s.cons, scope, depth + 1);
        else if (s.alt) execStmt(s.alt, scope, depth + 1);
        return;
      case "while":
        while (evalExpr(s.test, scope, depth + 1)) {
          tick();
          try {
            execStmt(s.body, scope, depth + 1);
          } catch (sig) {
            if (sig instanceof ContinueSignal) continue;
            if (sig instanceof BreakSignal) break;
            throw sig;
          }
        }
        return;
      case "do":
        do {
          tick();
          try {
            execStmt(s.body, scope, depth + 1);
          } catch (sig) {
            if (sig instanceof ContinueSignal) continue;
            if (sig instanceof BreakSignal) break;
            throw sig;
          }
        } while (evalExpr(s.test, scope, depth + 1));
        return;
      case "forin": {
        const iterable = evalExpr(s.iter, scope, depth + 1);
        const items: unknown[] = [];
        if (s.mode === "in") {
          if (Array.isArray(iterable)) {
            for (let i = 0; i < iterable.length; i++) items.push(String(i));
          } else if (iterable && typeof iterable === "object") {
            for (const k of Object.keys(iterable as Record<string, unknown>)) {
              if (!BLOCKED_IDENTS.has(k)) items.push(k);
            }
          }
        } else {
          if (Array.isArray(iterable)) items.push(...iterable);
          else if (typeof iterable === "string") {
            for (const ch of iterable) items.push(ch);
          }
        }
        for (const item of items) {
          tick();
          scope.vars[s.targetName] = item;
          try {
            execStmt(s.body, scope, depth + 1);
          } catch (sig) {
            if (sig instanceof ContinueSignal) continue;
            if (sig instanceof BreakSignal) break;
            throw sig;
          }
        }
        return;
      }
      case "for":
        if (s.init) execStmt(s.init, scope, depth + 1);
        while (!s.test || evalExpr(s.test, scope, depth + 1)) {
          tick();
          try {
            execStmt(s.body, scope, depth + 1);
          } catch (sig) {
            if (sig instanceof ContinueSignal) {
              if (s.update) evalExpr(s.update, scope, depth + 1);
              continue;
            }
            if (sig instanceof BreakSignal) break;
            throw sig;
          }
          if (s.update) evalExpr(s.update, scope, depth + 1);
        }
        return;
      case "switch": {
        const val = evalExpr(s.disc, scope, depth + 1);
        let matched = false;
        const defaultIdx = s.cases.findIndex((c) => c.test === null);
        try {
          for (let i = 0; i < s.cases.length; i++) {
            const c = s.cases[i]!;
            if (!matched && c.test !== null) {
              if (evalExpr(c.test, scope, depth + 1) === val) matched = true;
            }
            if (matched) {
              for (const sub of c.body) execStmt(sub, scope, depth + 1);
            }
          }
          if (!matched && defaultIdx >= 0) {
            for (let i = defaultIdx; i < s.cases.length; i++) {
              for (const sub of s.cases[i]!.body) execStmt(sub, scope, depth + 1);
            }
          }
        } catch (sig) {
          if (!(sig instanceof BreakSignal)) throw sig;
        }
        return;
      }
      case "try": {
        try {
          for (const sub of s.block) execStmt(sub, scope, depth + 1);
        } catch (sig) {
          if (
            sig instanceof BlockedApiError ||
            sig instanceof ScriptLimitError ||
            sig instanceof ReturnSignal ||
            sig instanceof BreakSignal ||
            sig instanceof ContinueSignal
          ) {
            throw sig;
          }
          if (s.handler) {
            const errVal = sig instanceof UserThrowSignal ? sig.value : (sig instanceof Error ? sig.message : String(sig));
            const catchScope: ScopeFrame = {
              vars: Object.assign(Object.create(null), s.catchParam ? { [s.catchParam]: errVal } : {}),
              parent: scope,
            };
            for (const sub of s.handler) execStmt(sub, catchScope, depth + 1);
          } else if (!s.finalizer) {
            throw sig;
          }
        } finally {
          if (s.finalizer) {
            for (const sub of s.finalizer) execStmt(sub, scope, depth + 1);
          }
        }
        return;
      }
      case "throw":
        throw new UserThrowSignal(evalExpr(s.arg, scope, depth + 1));
      case "return":
        throw new ReturnSignal(s.arg ? evalExpr(s.arg, scope, depth + 1) : undefined);
      case "break":
        throw new BreakSignal();
      case "continue":
        throw new ContinueSignal();
    }
  };

  try {
    for (const ds of parsedDocPrograms) {
      for (const st of ds) execStmt(st, rootScope, 0);
    }
    for (const st of stmts) execStmt(st, rootScope, 0);
    return { ok: true, event, warnings, alerts, uiPatches, ...(recalculateRequested ? { recalculateRequested: true } : {}) };
  } catch (e) {
    if (e instanceof ReturnSignal) {
      return { ok: true, event, warnings, alerts, uiPatches, ...(recalculateRequested ? { recalculateRequested: true } : {}) };
    }
    return {
      ok: false,
      blocked: e instanceof BlockedApiError,
      error: e instanceof UserThrowSignal ? String(e.value) : (e instanceof Error ? e.message : String(e)),
      event,
      warnings,
      alerts,
      uiPatches,
      ...(recalculateRequested ? { recalculateRequested: true } : {}),
    };
  }
}

export function runAcroKeystroke(
  script: string,
  opts: { value: string; change: string; willCommit: boolean; targetName: string; selStart?: number; selEnd?: number },
  fieldsMap: Record<string, string>,
  runOpts?: AcroRunOptions,
): AcroRunResult {
  return executeAcroScript(script, { ...opts, rc: true }, fieldsMap, runOpts);
}

export function runAcroValidate(
  script: string,
  opts: { value: string; targetName: string },
  fieldsMap: Record<string, string>,
  runOpts?: AcroRunOptions,
): AcroRunResult {
  return executeAcroScript(script, { value: opts.value, rc: true, change: "", willCommit: true, targetName: opts.targetName }, fieldsMap, runOpts);
}

export function runAcroCalculate(
  script: string,
  opts: { value: string; targetName: string },
  fieldsMap: Record<string, string>,
  runOpts?: AcroRunOptions,
): AcroRunResult {
  return executeAcroScript(script, { value: opts.value, rc: true, change: "", willCommit: true, targetName: opts.targetName }, fieldsMap, runOpts);
}

export function runAcroFormat(
  script: string,
  opts: { value: string; targetName: string },
  fieldsMap: Record<string, string>,
  runOpts?: AcroRunOptions,
): AcroRunResult {
  return executeAcroScript(script, { value: opts.value, rc: true, change: "", willCommit: true, targetName: opts.targetName }, fieldsMap, runOpts);
}
