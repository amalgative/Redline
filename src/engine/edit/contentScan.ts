/**
 * A minimal PDF content-stream scanner — enough to find the text-showing
 * operators on a page and nothing more (Feature_list.md §1366, Search & Replace).
 *
 * ## Why a scanner and not a regex
 *
 * A content stream is binary. `(` and `)` appear inside string literals with
 * backslash escapes and balanced nesting; `BI … ID <raw bytes> EI` inline images
 * can contain any byte sequence at all, including things that look exactly like
 * operators. A regex over the bytes will eventually eat an inline image and
 * write a corrupt page back — the single worst failure mode a PDF editor has. So
 * this walks the stream properly, and **skips inline image data wholesale**.
 *
 * It deliberately understands only what Replace needs: the string operands of
 * `Tj`, `TJ`, `'` and `"`, and which font (`Tf`) is active when they run. Graphics
 * state, paths and everything else are passed over as opaque tokens.
 */

/** A string operand of a text-showing operator, located in the stream. */
export interface ShowString {
  /** Byte offset of the opening delimiter — `(` or `<`. */
  start: number;
  /** Byte offset one past the closing delimiter. */
  end: number;
  /** Raw bytes BETWEEN the delimiters, unescaped for literals, decoded for hex. */
  bytes: number[];
  /** True when written as `<hex>` rather than `(literal)`. */
  hex: boolean;
  /** Resource name of the font in force (`/F1` → "F1"), or null if none was set. */
  font: string | null;
  /** The operator this operand belongs to. */
  op: "Tj" | "TJ" | "'" | '"';
}

const isWhite = (c: number) => c === 0 || c === 9 || c === 10 || c === 12 || c === 13 || c === 32;
const isDelim = (c: number) =>
  c === 0x28 || c === 0x29 || c === 0x3c || c === 0x3e || c === 0x5b ||
  c === 0x5d || c === 0x7b || c === 0x7d || c === 0x2f || c === 0x25;

/** Hex digit value, or -1. */
function hexVal(c: number): number {
  if (c >= 0x30 && c <= 0x39) return c - 0x30;
  if (c >= 0x41 && c <= 0x46) return c - 0x41 + 10;
  if (c >= 0x61 && c <= 0x66) return c - 0x61 + 10;
  return -1;
}

/**
 * Scan a content stream and return every text-showing string operand, in order.
 *
 * Operand collection is a small stack: PDF is postfix, so operands accumulate
 * until an operator consumes them. Only string operands are tracked; anything
 * else is remembered just well enough to read `Tf`'s font name.
 */
export function scanShowStrings(data: Uint8Array): ShowString[] {
  const out: ShowString[] = [];
  /** Strings seen since the last operator — `TJ` can hold several. */
  let pending: Omit<ShowString, "font" | "op">[] = [];
  /** The last name token, so `/F1 12 Tf` can be read back at `Tf`. */
  let lastName: string | null = null;
  let nameBeforeNumbers: string | null = null;
  let font: string | null = null;

  let i = 0;
  const n = data.length;

  while (i < n) {
    const c = data[i];

    if (isWhite(c)) { i++; continue; }

    // Comment — to end of line.
    if (c === 0x25) {
      while (i < n && data[i] !== 10 && data[i] !== 13) i++;
      continue;
    }

    // Literal string: balanced parens, backslash escapes.
    if (c === 0x28) {
      const start = i;
      const bytes: number[] = [];
      let depth = 1;
      i++;
      while (i < n && depth > 0) {
        const b = data[i];
        if (b === 0x5c) {
          // Escape. Octal (\ddd) collapses to one byte; \n \r \t \b \f are
          // controls; anything else is the literal next byte (covers \( \) \\).
          const e = data[i + 1];
          if (e >= 0x30 && e <= 0x37) {
            let v = 0, k = 0;
            i++;
            while (k < 3 && i < n && data[i] >= 0x30 && data[i] <= 0x37) { v = v * 8 + (data[i] - 0x30); i++; k++; }
            bytes.push(v & 0xff);
            continue;
          }
          const map: Record<number, number> = { 0x6e: 10, 0x72: 13, 0x74: 9, 0x62: 8, 0x66: 12 };
          if (e === 10) { i += 2; continue; }          // line continuation
          if (e === 13) { i += data[i + 2] === 10 ? 3 : 2; continue; }
          bytes.push(map[e] ?? e);
          i += 2;
          continue;
        }
        if (b === 0x28) depth++;
        else if (b === 0x29) { depth--; if (depth === 0) { i++; break; } }
        bytes.push(b);
        i++;
      }
      pending.push({ start, end: i, bytes, hex: false });
      continue;
    }

    // Hex string, or a dictionary delimiter we step over.
    if (c === 0x3c) {
      if (data[i + 1] === 0x3c) { i += 2; continue; }
      const start = i;
      const bytes: number[] = [];
      i++;
      let hi = -1;
      while (i < n && data[i] !== 0x3e) {
        const v = hexVal(data[i]);
        i++;
        if (v < 0) continue;
        if (hi < 0) hi = v;
        else { bytes.push(hi * 16 + v); hi = -1; }
      }
      if (hi >= 0) bytes.push(hi * 16); // odd digit count → pad with 0
      i++; // past '>'
      pending.push({ start, end: i, bytes, hex: true });
      continue;
    }

    // Name token.
    if (c === 0x2f) {
      const from = ++i;
      while (i < n && !isWhite(data[i]) && !isDelim(data[i])) i++;
      lastName = String.fromCharCode(...data.subarray(from, i));
      nameBeforeNumbers = lastName;
      continue;
    }

    // Array / dict brackets are structural for us — TJ's operands are already
    // collected as strings, so we only need to not choke on them.
    if (c === 0x5b || c === 0x5d || c === 0x3e || c === 0x7b || c === 0x7d) { i++; continue; }

    // A bare token: number or operator.
    const from = i;
    while (i < n && !isWhite(data[i]) && !isDelim(data[i])) i++;
    if (i === from) { i++; continue; }
    const tok = String.fromCharCode(...data.subarray(from, i));

    if (/^[-+.\d]/.test(tok)) continue; // a number — keeps nameBeforeNumbers alive

    // An operator: resolve it, then clear the operand stack.
    switch (tok) {
      case "Tf":
        font = nameBeforeNumbers ?? lastName;
        break;
      case "Tj":
      case "TJ":
      case "'":
      case '"':
        for (const p of pending) out.push({ ...p, font, op: tok as ShowString["op"] });
        break;
      case "BI": {
        // Inline image: skip to the EI that follows the raw data. Everything
        // between ID and EI is arbitrary bytes and must never be parsed.
        const idAt = findToken(data, i, [0x49, 0x44]); // "ID"
        if (idAt < 0) { i = n; break; }
        let j = idAt + 2;
        if (isWhite(data[j])) j++;
        const eiAt = findEI(data, j);
        i = eiAt < 0 ? n : eiAt + 2;
        break;
      }
      default:
        break;
    }
    pending = [];
    nameBeforeNumbers = null;
  }

  return out;
}

/** Index of a two-byte token at a token boundary, from `from`. */
function findToken(data: Uint8Array, from: number, tok: [number, number]): number {
  for (let i = from; i < data.length - 1; i++) {
    if (data[i] === tok[0] && data[i + 1] === tok[1]) {
      const before = i === 0 || isWhite(data[i - 1]) || isDelim(data[i - 1]);
      const after = i + 2 >= data.length || isWhite(data[i + 2]) || isDelim(data[i + 2]);
      if (before && after) return i;
    }
  }
  return -1;
}

/** The `EI` that ends inline image data — must be whitespace-delimited. */
function findEI(data: Uint8Array, from: number): number {
  for (let i = from; i < data.length - 1; i++) {
    if (data[i] === 0x45 && data[i + 1] === 0x49) {
      const before = i === 0 || isWhite(data[i - 1]);
      const after = i + 2 >= data.length || isWhite(data[i + 2]) || isDelim(data[i + 2]);
      if (before && after) return i;
    }
  }
  return -1;
}
