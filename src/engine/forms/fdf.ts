import type { FormField } from "./forms";
import { formDataRows } from "./formExport";

/**
 * FDF — §601 Import Data and the FDF half of §603 Export Data.
 *
 * ## ⚠⚠ Interop is UNVERIFIED, and that is not a style note
 *
 * This is written from the published format (PDF 32000-1 §12.7.7 / the Adobe
 * FDF specification), which is why it can be built at all — unlike F5's
 * bookmark-structure XML, which is Revu's own undocumented format and stays
 * blocked for that reason. **But no FDF produced by Acrobat or Revu exists in
 * `fixtures/`**, so every green test here proves this reader agrees with this
 * writer. That is the weakest kind of green, and `docs/TODO.md` F8 says so.
 * ⚠ Drop a real `.fdf` into `fixtures/` and the parser tests become evidence
 * about the format rather than about itself.
 *
 * ## The shape
 *
 * ```
 * %FDF-1.2
 * 1 0 obj
 * <</FDF<</Fields[<</T(Name)/V(Ada)>>]/F(source.pdf)>>>>
 * endobj
 * trailer
 * <</Root 1 0 R>>
 * %%EOF
 * ```
 *
 * ⚠ A field's value is a STRING for text and a NAME for a checkbox or radio
 * (`/Yes`, `/Off`), and the two are not interchangeable — a viewer shown
 * `(Yes)` where it expects `/Yes` displays an unchecked box. {@link FdfField}
 * keeps the distinction rather than flattening it, so the caller can map it
 * against the field types it knows.
 */

export interface FdfField {
  /** Fully-qualified name — `/Kids` hierarchies joined with `.`, as `/T` means. */
  name: string;
  value: string;
  /** True when `/V` was a NAME (`/Yes`) rather than a string. */
  valueIsName: boolean;
}

/* ── writing ─────────────────────────────────────────────────────────────── */

/**
 * Escape a PDF literal string.
 *
 * ⚠⚠ Backslash FIRST. Escaping the parentheses first would then have their new
 * backslashes escaped by the backslash pass, turning `(` into `\\(` — a literal
 * backslash followed by an unbalanced paren, which ends the string early and
 * corrupts everything after it in the file.
 *
 * ⚠ CR and LF are written as `\r` / `\n` rather than left raw. A raw EOL inside
 * a literal string is legal and means a newline, but it also makes the file
 * unreadable in a text editor and invites a tool to normalise CRLF, silently
 * changing the value.
 */
export function pdfEscape(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/\(/g, "\\(")
    .replace(/\)/g, "\\)")
    .replace(/\r/g, "\\r")
    .replace(/\n/g, "\\n")
    .replace(/\t/g, "\\t");
}

/** Anything outside printable ASCII needs UTF-16BE; PDFDocEncoding cannot carry it. */
const needsUnicode = (v: string) => /[^\x20-\x7e]/.test(v.replace(/[\r\n\t]/g, ""));

/**
 * A value as a PDF string token — literal when it is plain ASCII, otherwise a
 * UTF-16BE hex string with the `FEFF` byte-order mark.
 *
 * ⚠ The BOM is what tells a reader it is UTF-16 at all. Without it the bytes
 * are read as PDFDocEncoding and a name in any non-Latin script becomes
 * mojibake — silently, because every byte is still "valid".
 */
export function pdfString(value: string): string {
  if (!needsUnicode(value)) return `(${pdfEscape(value)})`;
  let hex = "FEFF";
  for (const ch of value) {
    const cp = ch.codePointAt(0)!;
    if (cp > 0xffff) {
      // Surrogate pair, as UTF-16 requires.
      const v = cp - 0x10000;
      hex += (0xd800 + (v >> 10)).toString(16).padStart(4, "0").toUpperCase();
      hex += (0xdc00 + (v & 0x3ff)).toString(16).padStart(4, "0").toUpperCase();
    } else {
      hex += cp.toString(16).padStart(4, "0").toUpperCase();
    }
  }
  return `<${hex}>`;
}

/** Escape a PDF name (`#` plus two hex digits for anything awkward). */
export function pdfName(value: string): string {
  return `/${value.replace(/[^\x21-\x7e]|[#/()<>[\]{}%]/g, (c) =>
    `#${c.charCodeAt(0).toString(16).padStart(2, "0")}`,
  )}`;
}

/** A checkbox's exported state. ⚠ `/Off` is the PDF-standard "unchecked". */
const checkboxName = (value: string) =>
  /^(true|on|yes|1|checked)$/i.test(value.trim()) ? "Yes" : "Off";

/**
 * §603 — the form's data as FDF.
 *
 * ⚠ `sourceName` becomes `/F`, the file the data belongs to. A reader uses it
 * to reunite the two, and omitting it makes the FDF ambiguous the moment more
 * than one form is in play.
 */
export function formFdf(fields: readonly FormField[], sourceName = ""): string {
  const typeOf = new Map(fields.map((f) => [f.name, f.type]));
  const entries = formDataRows(fields).map((r) => {
    const kind = typeOf.get(r.name);
    const v =
      kind === "checkbox"
        ? pdfName(checkboxName(r.value))
        : kind === "radio"
          ? pdfName(r.value.trim() || "Off")
          : pdfString(r.value);
    return `<</T${pdfString(r.name)}/V${v}>>`;
  });
  return [
    "%FDF-1.2",
    "1 0 obj",
    `<</FDF<</Fields[${entries.join("")}]${sourceName ? `/F${pdfString(sourceName)}` : ""}>>>>`,
    "endobj",
    "trailer",
    "<</Root 1 0 R>>",
    "%%EOF",
    "",
  ].join("\n");
}

/* ── reading ─────────────────────────────────────────────────────────────── */

/** Decode a PDF literal string's escapes, including octal. */
function decodeLiteral(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (c !== "\\") {
      out += c;
      continue;
    }
    const n = raw[++i];
    if (n === undefined) break;
    if (n >= "0" && n <= "7") {
      // ⚠ Up to THREE octal digits, and no more: `\0501` is "(" followed by "1",
      // not a four-digit code. Reading greedily shifts every character after it.
      let oct = n;
      while (oct.length < 3 && raw[i + 1] >= "0" && raw[i + 1] <= "7") oct += raw[++i];
      out += String.fromCharCode(parseInt(oct, 8));
    } else if (n === "n") out += "\n";
    else if (n === "r") out += "\r";
    else if (n === "t") out += "\t";
    else if (n === "b") out += "\b";
    else if (n === "f") out += "\f";
    else if (n === "\n") continue; // a backslash before EOL is a line CONTINUATION
    else out += n; // \( \) \\ and anything else: the character itself
  }
  return out;
}

/** Decode a hex string, honouring a UTF-16BE BOM. */
function decodeHex(raw: string): string {
  // ⚠ Odd length is legal: the final digit is padded with 0, per the spec.
  let hex = raw.replace(/[^0-9a-fA-F]/g, "");
  if (hex.length % 2) hex += "0";
  const bytes: number[] = [];
  for (let i = 0; i < hex.length; i += 2) bytes.push(parseInt(hex.slice(i, i + 2), 16));
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    const units: number[] = [];
    for (let i = 2; i + 1 < bytes.length; i += 2) units.push((bytes[i] << 8) | bytes[i + 1]);
    return String.fromCharCode(...units);
  }
  return String.fromCharCode(...bytes);
}

/** Decode a PDF name's `#xx` escapes. */
function decodeName(raw: string): string {
  return raw.replace(/#([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
}

interface Tok {
  /** Where the token ended, so the scanner can continue. */
  end: number;
  kind: "string" | "name" | "dict" | "array" | "other";
  text: string;
}

/**
 * Read ONE token starting at `i`, skipping whitespace.
 *
 * ⚠⚠ Literal strings nest: `(a (b) c)` is one string, and parens inside may be
 * balanced-and-unescaped perfectly legally. Counting depth is not optional —
 * stopping at the first `)` truncates the value and leaves the scanner inside
 * the string, where the rest of the file parses as garbage.
 */
function readToken(src: string, i: number): Tok {
  while (i < src.length && /\s/.test(src[i])) i++;
  const c = src[i];
  if (c === "(") {
    let depth = 1;
    let j = i + 1;
    let raw = "";
    while (j < src.length && depth > 0) {
      if (src[j] === "\\") {
        raw += src[j] + (src[j + 1] ?? "");
        j += 2;
        continue;
      }
      if (src[j] === "(") depth++;
      else if (src[j] === ")" && --depth === 0) break;
      raw += src[j++];
    }
    return { end: j + 1, kind: "string", text: decodeLiteral(raw) };
  }
  if (c === "<" && src[i + 1] !== "<") {
    /**
     * ⚠⚠ **An unterminated hex string must still CONSUME something.** This
     * returned `indexOf(">") + 1`, which is **0** when there is no `>` — and a
     * caller that set `i = token.end` then walked BACKWARDS to the start of the
     * dict and looped forever. A parser reading a file the user picked cannot
     * have an input that hangs it.
     */
    const close = src.indexOf(">", i);
    const j = close < 0 ? src.length : close;
    return { end: j + 1, kind: "string", text: decodeHex(src.slice(i + 1, j)) };
  }
  if (c === "<" && src[i + 1] === "<") {
    let depth = 0;
    let j = i;
    while (j < src.length) {
      if (src.startsWith("<<", j)) { depth++; j += 2; continue; }
      if (src.startsWith(">>", j)) { depth--; j += 2; if (!depth) break; continue; }
      if (src[j] === "(") { j = readToken(src, j).end; continue; }
      /**
       * ⚠⚠ **A HEX STRING must be skipped whole, exactly as a literal is.**
       * `<</V<4142>>>` ends the hex with `>` and the dict with `>>`; scanning
       * character by character sees the FIRST two of those three as the dict's
       * `>>` and cuts the dict off mid-string. The value then parses as an
       * unterminated hex — which is how the hang above was reached.
       */
      if (src[j] === "<") { j = readToken(src, j).end; continue; }
      j++;
    }
    return { end: j, kind: "dict", text: src.slice(i + 2, Math.max(i + 2, j - 2)) };
  }
  if (c === "[") {
    let depth = 0;
    let j = i;
    while (j < src.length) {
      if (src[j] === "[") { depth++; j++; continue; }
      if (src[j] === "]") { depth--; j++; if (!depth) break; continue; }
      // ⚠ Both string forms, for the reason the dict scanner records.
      if (src[j] === "(" || (src[j] === "<" && src[j + 1] !== "<")) {
        j = readToken(src, j).end;
        continue;
      }
      if (src.startsWith("<<", j)) { j = readToken(src, j).end; continue; }
      j++;
    }
    return { end: j, kind: "array", text: src.slice(i + 1, j - 1) };
  }
  if (c === "/") {
    let j = i + 1;
    while (j < src.length && !/[\s/()<>[\]{}%]/.test(src[j])) j++;
    return { end: j, kind: "name", text: decodeName(src.slice(i + 1, j)) };
  }
  let j = i;
  while (j < src.length && !/[\s/([<]/.test(src[j])) j++;
  return { end: Math.max(j, i + 1), kind: "other", text: src.slice(i, j) };
}

/** Every top-level `<<…>>` inside an array body. */
function dictsIn(body: string): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < body.length) {
    const at = body.indexOf("<<", i);
    if (at < 0) break;
    const t = readToken(body, at);
    out.push(t.text);
    i = t.end;
  }
  return out;
}

/** The value of `key` in a dict body, as a token. */
function entry(dict: string, key: string): Tok | null {
  let i = 0;
  while (i < dict.length) {
    const k = readToken(dict, i);
    if (k.kind !== "name") { i = k.end; continue; }
    const v = readToken(dict, k.end);
    if (k.text === key) return v;
    i = v.end;
  }
  return null;
}

/**
 * §601 — the fields in an FDF.
 *
 * ⚠⚠ `/Kids` is flattened to the fully-qualified name a form actually uses:
 * a parent `(address)` with a kid `(city)` is the field `address.city`. A
 * parser that returned `city` would apply the value to the wrong field, or to
 * none, and report success either way.
 *
 * ⚠ Returns `[]` for anything that is not an FDF rather than throwing — the
 * caller is a file the user picked, and "that file has no form data in it" is a
 * message, not a crash.
 */
export function parseFdf(text: string): FdfField[] {
  const at = text.indexOf("/Fields");
  if (at < 0) return [];
  const arr = readToken(text, at + "/Fields".length);
  if (arr.kind !== "array") return [];

  const out: FdfField[] = [];
  const walk = (body: string, prefix: string) => {
    for (const dict of dictsIn(body)) {
      const t = entry(dict, "T");
      const name = t && t.kind === "string" ? t.text : t?.kind === "name" ? t.text : "";
      const full = prefix ? (name ? `${prefix}.${name}` : prefix) : name;
      const kids = entry(dict, "Kids");
      if (kids && kids.kind === "array") {
        walk(kids.text, full);
        continue;
      }
      const v = entry(dict, "V");
      if (!full || !v) continue;
      out.push({
        name: full,
        value: v.text,
        valueIsName: v.kind === "name",
      });
    }
  };
  walk(arr.text, "");
  return out;
}

/**
 * Turn parsed FDF fields into the `Record<string, string>` `setFieldValues`
 * takes, using the document's own field types.
 *
 * ⚠⚠ A checkbox's FDF value is a NAME, and `setFieldValues` wants
 * `"true"`/`"false"`. `/Off` is the PDF-standard unchecked state; **every other
 * name means checked**, because the "on" name is whatever the widget's
 * appearance dictionary calls it and is very often not `Yes`.
 *
 * ⚠ Names not present in the document are dropped HERE rather than passed on,
 * so the caller can report them as a count instead of `setFieldValues`
 * reporting each as a skip — the user picked a file for another form, which is
 * one message, not thirty.
 */
export function fdfToFieldValues(
  parsed: readonly FdfField[],
  fields: readonly FormField[],
): { values: Record<string, string>; unknown: string[] } {
  const typeOf = new Map(fields.map((f) => [f.name, f.type]));
  const values: Record<string, string> = {};
  const unknown: string[] = [];
  for (const p of parsed) {
    const type = typeOf.get(p.name);
    if (!type) {
      unknown.push(p.name);
      continue;
    }
    values[p.name] =
      type === "checkbox"
        ? String(p.value.toLowerCase() !== "off")
        : type === "radio"
          ? (p.value.toLowerCase() === "off" ? "" : p.value)
          : p.value;
  }
  return { values, unknown };
}
