/**
 * **STEP physical file (ISO 10303-21) — the tokeniser and the reference graph.**
 *
 * An IFC file is not a 3D format. It is a STEP exchange file: a flat list of
 * numbered records, each naming an entity type and a positional attribute list,
 * with `#42` references standing in for pointers. `spec_hard.md` §H10.1a is
 * explicit that this half is the tractable one — *"lines like
 * `#42=IFCWALL('3vB2YO$…',#5,'Basic Wall',…);`. Tokenising and resolving the
 * reference graph is days of plain TypeScript."*
 *
 * ## ⚠⚠ THIS MODULE KNOWS NOTHING ABOUT IFC, AND THAT IS THE POINT
 *
 * It reads records and values. It does not know what an `IFCWALL` is, which
 * attribute of an `IFCRELAGGREGATES` holds the parent, or that `IFCPROJECT` is
 * a root. All of that is `ifc.ts`. The split is the same one `gltf.ts` draws
 * against three.js: **a syntax defect and a schema defect must not be able to
 * masquerade as each other.** A file that tokenises but produces no tree is a
 * different bug report from one that will not tokenise at all.
 *
 * ## ⚠⚠⚠ NOTHING HERE, OR ANYWHERE DOWNSTREAM OF IT, READS GEOMETRY
 *
 * §H10.1a costs IFC geometry as *"multi-month specialist work"* — swept solids,
 * B-reps with NURBS, and decisively CSG booleans, because **every door and
 * window is an `IfcOpeningElement` SUBTRACTED from a wall**. Without a boolean
 * solid modeller you draw solid walls with no openings, *"which is worse than
 * rendering nothing"*. Route 1 of §H10.1a's four is the one taken: an own
 * METADATA parser, no IFC geometry.
 *
 * ⚠ So `IFCEXTRUDEDAREASOLID`, `IFCBOOLEANCLIPPINGRESULT` and their kin are
 * tokenised like every other record — they are records, and a tokeniser that
 * choked on them would choke on every real file — and then **nothing ever looks
 * at them**. `fixtures/model-building.ifc` carries real ones for exactly that
 * reason: a control that proves they are present and absent from the tree.
 *
 * ⚠ **It never throws.** Same rule as `gltf.ts`: every caller is a UI reacting
 * to a file a user chose, and a parser that throws turns a bad file into a
 * blank panel. A refusal carries a sentence instead.
 */

/** One value in a STEP attribute list. */
export type StepValue =
  /** `#42` — an instance reference, unresolved. */
  | { kind: "ref"; id: number }
  /** `'text'`, with `''` and the `\X…\` control directives already decoded. */
  | { kind: "string"; value: string }
  | { kind: "number"; value: number }
  /** `.TRUE.` → `TRUE`; the dots are delimiters, not part of the name. */
  | { kind: "enum"; value: string }
  /** `$` — the attribute is not set. */
  | { kind: "unset" }
  /** `*` — the attribute is derived in a subtype and carries no value here. */
  | { kind: "derived" }
  | { kind: "list"; items: StepValue[] }
  /** `IFCLABEL('x')` — a select/defined type wrapping its value inline. */
  | { kind: "typed"; type: string; items: StepValue[] };

/** One `TYPE(…)` record. A simple instance has exactly one. */
export interface StepRecord {
  /** The entity keyword, **verbatim from the file** — conventionally upper case. */
  type: string;
  attrs: StepValue[];
}

/** One numbered instance from the `DATA` section. */
export interface StepEntity extends StepRecord {
  id: number;
  /**
   * The remaining records of a COMPLEX instance — `#5=(IFCA(…)IFCB(…));`.
   *
   * ⚠ Rare in IFC but legal, and a parser that refuses one refuses the whole
   * file. `type`/`attrs` hold the first record so every ordinary consumer can
   * ignore this field entirely; `ifc.ts` looks here only when it fails to
   * recognise the first.
   */
  also?: StepRecord[];
}

export interface StepFile {
  /** `FILE_DESCRIPTION`, `FILE_NAME`, `FILE_SCHEMA` — in file order. */
  header: StepRecord[];
  entities: Map<number, StepEntity>;
  /**
   * Problems that did NOT stop the read.
   *
   * ⚠ A list rather than a throw, and rather than silence. A real exporter
   * emits files with a duplicate id or a dangling reference often enough that
   * refusing them would refuse useful work; pretending they were clean would be
   * the `CLAUDE.md` failure about claiming completeness.
   */
  warnings: string[];
}

export type StepRead = { ok: true; file: StepFile } | { ok: false; reason: string };

/** The magic first line every STEP physical file carries. */
const STEP_MAGIC = "ISO-10303-21";

/**
 * Whether these bytes open as a STEP physical file.
 *
 * ⚠ Checked over a WINDOW of the head, not `startsWith`: a UTF-8 BOM, a
 * leading comment and CRLF are all legal before the magic, and all three occur
 * in files exporters actually produce.
 */
export function looksLikeStep(bytes: Uint8Array): boolean {
  const head = decodeText(bytes.subarray(0, 512));
  return head.includes(STEP_MAGIC);
}

/**
 * ⚠ **UTF-8 first, ISO-8859-1 on failure.** ISO 10303-21 edition 1 specifies
 * ISO-8859-1 and escapes everything else as `\X2\…\X0\`; every exporter written
 * since writes UTF-8 anyway. Decoding a Latin-1 file as UTF-8 turns `é` into a
 * replacement char, and decoding a UTF-8 file as Latin-1 turns it into mojibake
 * — so the only honest approach is to TRY the strict one and fall back, which
 * is decidable from the bytes rather than guessed.
 */
function decodeText(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("latin1").decode(bytes);
  }
}

/**
 * Read a STEP physical file.
 *
 * ⚠⚠ **It never throws** — see the module note. Anything that would have
 * thrown becomes a refusal with a reason naming the byte offset, because "it
 * did not work" on a 40 MB export is not a report anybody can act on.
 */
export function readStep(bytes: Uint8Array): StepRead {
  let text: string;
  try {
    text = decodeText(bytes);
  } catch (e) {
    return { ok: false, reason: `not readable as text: ${(e as Error)?.message ?? String(e)}` };
  }
  try {
    return { ok: true, file: parse(text) };
  } catch (e) {
    const m = (e as Error)?.message ?? String(e);
    return { ok: false, reason: m };
  }
}

/* ── the scanner ───────────────────────────────────────────────────────────── */

class Scanner {
  at = 0;
  constructor(readonly text: string) {}

  /**
   * Skip whitespace and `/* … *\/` comments.
   *
   * ⚠ A comment is NOT allowed to be skipped inside a string literal, which is
   * why this is only ever called between tokens and never from inside
   * {@link readString}. A naive strip-comments-first pass corrupts any file
   * with a `/*` in a description, and those exist.
   */
  skip(): void {
    for (;;) {
      while (this.at < this.text.length && isSpace(this.text.charCodeAt(this.at))) this.at++;
      if (this.text.startsWith("/*", this.at)) {
        const end = this.text.indexOf("*/", this.at + 2);
        if (end < 0) throw new Error(`unterminated comment at byte ${this.at}`);
        this.at = end + 2;
        continue;
      }
      return;
    }
  }

  eof(): boolean {
    this.skip();
    return this.at >= this.text.length;
  }

  peek(): string {
    return this.text[this.at] ?? "";
  }

  /** Consume `s` (case-insensitively) or throw naming what was there instead. */
  expect(s: string): void {
    this.skip();
    if (this.text.slice(this.at, this.at + s.length).toUpperCase() !== s.toUpperCase()) {
      throw new Error(`expected ${JSON.stringify(s)} at byte ${this.at}, found ${JSON.stringify(this.near())}`);
    }
    this.at += s.length;
  }

  /** Consume `s` if it is next; report whether it was. */
  accept(s: string): boolean {
    this.skip();
    if (this.text.slice(this.at, this.at + s.length).toUpperCase() !== s.toUpperCase()) return false;
    this.at += s.length;
    return true;
  }

  near(): string {
    return this.text.slice(this.at, this.at + 24);
  }

  /** A keyword: letters, digits, `_`, `-`. */
  keyword(): string {
    this.skip();
    const start = this.at;
    while (this.at < this.text.length && isKeyword(this.text.charCodeAt(this.at))) this.at++;
    if (this.at === start) throw new Error(`expected a keyword at byte ${start}, found ${JSON.stringify(this.near())}`);
    return this.text.slice(start, this.at);
  }
}

const isSpace = (c: number) => c === 32 || c === 9 || c === 10 || c === 13 || c === 0xfeff;
const isKeyword = (c: number) =>
  (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c === 95 || c === 45;
const isDigit = (c: number) => c >= 48 && c <= 57;

/* ── the grammar ───────────────────────────────────────────────────────────── */

function parse(text: string): StepFile {
  const s = new Scanner(text);
  s.skip();
  if (!s.accept(STEP_MAGIC)) {
    throw new Error(`not a STEP physical file: it does not open with ${STEP_MAGIC}`);
  }
  s.expect(";");

  const header: StepRecord[] = [];
  const entities = new Map<number, StepEntity>();
  const warnings: string[] = [];

  let sawData = false;
  while (!s.eof()) {
    if (s.accept("END-ISO-10303-21")) break;
    if (s.accept("HEADER")) {
      s.expect(";");
      readSection(s, () => header.push(readRecord(s)));
      continue;
    }
    if (s.accept("DATA")) {
      sawData = true;
      // ⚠ `DATA` may carry a parameter list — `DATA('name')` — in a multi-schema
      // file. Consume it rather than tripping on the `(`.
      if (s.accept("(")) readValues(s, ")");
      s.expect(";");
      readSection(s, () => readInstance(s, entities, warnings));
      continue;
    }
    // Some writers emit other sections (e.g. `ANCHOR`, `REFERENCE`). Skip whole.
    const kw = s.keyword();
    if (!s.accept(";")) throw new Error(`unexpected ${JSON.stringify(kw)} at byte ${s.at}`);
    readSection(s, () => {
      readRecordOrInstance(s);
    });
    warnings.push(`skipped an unrecognised section: ${kw}`);
  }

  if (!sawData) throw new Error("the file has no DATA section");
  return { header, entities, warnings };
}

/** Read records until `ENDSEC;`. */
function readSection(s: Scanner, one: () => void): void {
  for (;;) {
    if (s.eof()) throw new Error("the file ends inside a section — no ENDSEC;");
    if (s.accept("ENDSEC")) {
      s.expect(";");
      return;
    }
    one();
  }
}

function readRecordOrInstance(s: Scanner): void {
  if (s.peek() === "#") readInstance(s, new Map(), []);
  else {
    readRecord(s);
  }
}

/** `TYPE(a,b,c);` */
function readRecord(s: Scanner): StepRecord {
  const type = s.keyword();
  s.expect("(");
  const attrs = readValues(s, ")");
  s.expect(";");
  return { type, attrs };
}

/** `#12 = TYPE(…);` or `#12 = (A(…) B(…));` */
function readInstance(s: Scanner, into: Map<number, StepEntity>, warnings: string[]): void {
  s.skip();
  if (s.peek() !== "#") {
    throw new Error(`expected an instance name at byte ${s.at}, found ${JSON.stringify(s.near())}`);
  }
  s.at++;
  const start = s.at;
  while (isDigit(s.text.charCodeAt(s.at))) s.at++;
  if (s.at === start) throw new Error(`#… with no number at byte ${start}`);
  const id = Number(s.text.slice(start, s.at));
  s.expect("=");
  s.skip();

  const records: StepRecord[] = [];
  if (s.accept("(")) {
    // A complex instance: one or more `TYPE(…)` records, no separators.
    for (;;) {
      s.skip();
      if (s.accept(")")) break;
      const type = s.keyword();
      s.expect("(");
      records.push({ type, attrs: readValues(s, ")") });
    }
    s.expect(";");
  } else {
    const type = s.keyword();
    s.expect("(");
    records.push({ type, attrs: readValues(s, ")") });
    s.expect(";");
  }

  if (!records.length) throw new Error(`#${id} declares no record`);
  if (into.has(id)) {
    // ⚠ Reported, not fatal, and the FIRST wins. A duplicate id means the graph
    // is ambiguous; silently taking the last would make the tree depend on file
    // order in a way nobody could see.
    warnings.push(`#${id} is declared more than once — the first declaration is used`);
    return;
  }
  const [first, ...also] = records;
  into.set(id, also.length ? { id, ...first, also } : { id, ...first });
}

/** Comma-separated values up to (and consuming) `close`. */
function readValues(s: Scanner, close: string): StepValue[] {
  const out: StepValue[] = [];
  s.skip();
  if (s.accept(close)) return out;
  for (;;) {
    out.push(readValue(s));
    s.skip();
    if (s.accept(",")) continue;
    s.expect(close);
    return out;
  }
}

function readValue(s: Scanner): StepValue {
  s.skip();
  const c = s.peek();
  if (c === "") throw new Error("the file ends inside an attribute list");
  if (c === "$") {
    s.at++;
    return { kind: "unset" };
  }
  if (c === "*") {
    s.at++;
    return { kind: "derived" };
  }
  if (c === "#") {
    s.at++;
    const start = s.at;
    while (isDigit(s.text.charCodeAt(s.at))) s.at++;
    if (s.at === start) throw new Error(`#… with no number at byte ${start}`);
    return { kind: "ref", id: Number(s.text.slice(start, s.at)) };
  }
  if (c === "'") return { kind: "string", value: readString(s) };
  if (c === "(") {
    s.at++;
    return { kind: "list", items: readValues(s, ")") };
  }
  if (c === ".") {
    s.at++;
    const start = s.at;
    while (s.at < s.text.length && s.text[s.at] !== ".") s.at++;
    if (s.at >= s.text.length) throw new Error(`unterminated enumeration at byte ${start}`);
    const value = s.text.slice(start, s.at);
    s.at++;
    return { kind: "enum", value };
  }
  if (c === "-" || c === "+" || isDigit(s.text.charCodeAt(s.at))) return readNumber(s);
  if (c === '"') return { kind: "string", value: readBinary(s) };
  // A keyword here is an inline typed value: `IFCLABEL('x')`.
  const type = s.keyword();
  s.expect("(");
  return { kind: "typed", type, items: readValues(s, ")") };
}

function readNumber(s: Scanner): StepValue {
  const start = s.at;
  if (s.peek() === "-" || s.peek() === "+") s.at++;
  while (isDigit(s.text.charCodeAt(s.at))) s.at++;
  if (s.peek() === ".") {
    s.at++;
    while (isDigit(s.text.charCodeAt(s.at))) s.at++;
  }
  if (s.peek() === "e" || s.peek() === "E") {
    s.at++;
    if (s.peek() === "-" || s.peek() === "+") s.at++;
    while (isDigit(s.text.charCodeAt(s.at))) s.at++;
  }
  const raw = s.text.slice(start, s.at);
  const value = Number(raw);
  if (!Number.isFinite(value)) throw new Error(`${JSON.stringify(raw)} at byte ${start} is not a number`);
  return { kind: "number", value };
}

/** `"0F3A…"` — a STEP binary literal. Kept as its hex text; nothing reads one. */
function readBinary(s: Scanner): string {
  s.at++;
  const start = s.at;
  while (s.at < s.text.length && s.text[s.at] !== '"') s.at++;
  if (s.at >= s.text.length) throw new Error(`unterminated binary literal at byte ${start}`);
  const raw = s.text.slice(start, s.at);
  s.at++;
  return raw;
}

/**
 * A `'…'` literal, with `''` and the control directives decoded.
 *
 * ⚠⚠ **`''` is an ESCAPED QUOTE, not the end of the string.** A scanner that
 * stops at the first `'` truncates every name with an apostrophe in it —
 * `'Owner''s Suite'` — and then the following `,` looks like a syntax error
 * several attributes later, so the refusal names the wrong place entirely.
 */
function readString(s: Scanner): string {
  s.at++; // opening quote
  let raw = "";
  for (;;) {
    if (s.at >= s.text.length) throw new Error("unterminated string literal");
    const ch = s.text[s.at];
    if (ch === "'") {
      if (s.text[s.at + 1] === "'") {
        raw += "'";
        s.at += 2;
        continue;
      }
      s.at++;
      return decodeControl(raw);
    }
    raw += ch;
    s.at++;
  }
}

/**
 * ISO 10303-21's control directives inside a string.
 *
 * | directive | meaning |
 * |---|---|
 * | `\S\c` | `c` with the high bit set — the ISO-8859-1 upper half |
 * | `\X\HH` | one byte, hex |
 * | `\X2\HHHH…\X0\` | UTF-16 code units, hex |
 * | `\X4\HHHHHHHH…\X0\` | UTF-32 code points, hex |
 * | `\PA\` … | code-page selection — consumed and ignored |
 *
 * ⚠ **An unrecognised directive is left VERBATIM rather than dropped.** A name
 * that comes out with a stray `\Q\` in it is visibly odd and can be reported; a
 * name silently missing characters looks correct and is not.
 */
function decodeControl(raw: string): string {
  if (!raw.includes("\\")) return raw;
  let out = "";
  let i = 0;
  while (i < raw.length) {
    if (raw[i] !== "\\") {
      out += raw[i++];
      continue;
    }
    const rest = raw.slice(i);
    let m = /^\\S\\(.)/.exec(rest);
    if (m) {
      out += String.fromCharCode(m[1].charCodeAt(0) + 128);
      i += m[0].length;
      continue;
    }
    m = /^\\X\\([0-9A-Fa-f]{2})/.exec(rest);
    if (m) {
      out += String.fromCharCode(parseInt(m[1], 16));
      i += m[0].length;
      continue;
    }
    m = /^\\X2\\((?:[0-9A-Fa-f]{4})+)\\X0\\/.exec(rest);
    if (m) {
      for (let k = 0; k < m[1].length; k += 4) out += String.fromCharCode(parseInt(m[1].slice(k, k + 4), 16));
      i += m[0].length;
      continue;
    }
    m = /^\\X4\\((?:[0-9A-Fa-f]{8})+)\\X0\\/.exec(rest);
    if (m) {
      for (let k = 0; k < m[1].length; k += 8) out += String.fromCodePoint(parseInt(m[1].slice(k, k + 8), 16));
      i += m[0].length;
      continue;
    }
    m = /^\\P[A-Za-z]\\/.exec(rest);
    if (m) {
      i += m[0].length;
      continue;
    }
    if (rest.startsWith("\\\\")) {
      out += "\\";
      i += 2;
      continue;
    }
    out += raw[i++];
  }
  return out;
}

/* ── reading values back out ───────────────────────────────────────────────── */

/** A value's scalar, or `null` when it is not one. Unwraps a typed value once. */
export function scalarOf(v: StepValue | undefined): string | number | boolean | null {
  if (!v) return null;
  switch (v.kind) {
    case "string":
      return v.value;
    case "number":
      return v.value;
    case "enum":
      // ⚠ `.U.` is LOGICAL's third state — genuinely "unknown", not false. It
      // stays a string so a reader cannot mistake it for a decided value.
      if (v.value === "T" || v.value === "TRUE") return true;
      if (v.value === "F" || v.value === "FALSE") return false;
      return v.value;
    case "typed":
      return v.items.length === 1 ? scalarOf(v.items[0]) : null;
    default:
      return null;
  }
}

/** A value's string, or `null` — `$` and a non-string both give `null`. */
export function stringOf(v: StepValue | undefined): string | null {
  const s = scalarOf(v);
  return typeof s === "string" ? s : null;
}

/** A referenced id, or `null`. */
export function refOf(v: StepValue | undefined): number | null {
  return v?.kind === "ref" ? v.id : null;
}

/**
 * Every id in a value that is (or contains) a reference.
 *
 * ⚠ A SET attribute is a list of refs, but a writer is entitled to give a bare
 * ref where the schema says one element. Both shapes answer here, so a caller
 * never has to branch on which it got.
 */
export function refsOf(v: StepValue | undefined): number[] {
  if (!v) return [];
  if (v.kind === "ref") return [v.id];
  if (v.kind === "list" || v.kind === "typed") return v.items.flatMap((i) => refsOf(i));
  return [];
}
