/**
 * A tokenizer for PDF **content streams** — the first brick of §179, "deep
 * structural sanitization", which is what `Apply Redactions` runs on. That
 * shipped 2026-08-31; this module is the bottom of it.
 *
 * ⚠⚠ **WHY THIS RECORDS BYTE SPANS RATHER THAN PARSING INTO VALUES.** The job
 * is to DELETE some operations and leave every other byte exactly as it was. A
 * tokenizer that parses `1 0 0 1 60 412 Tm` into numbers and re-serialises it
 * has to reproduce the producer's own formatting — `411.84000000000003` appears
 * verbatim in `fixtures/sample.pdf` — and any drift there rewrites parts of the
 * page nobody asked it to touch. **In a redaction tool that is not a cosmetic
 * problem: every byte you rewrite is a byte you have to re-prove.** So each
 * token carries `start`/`end` into the ORIGINAL bytes, re-emission is a slice,
 * and removal is the omission of a slice. Fidelity is structural rather than
 * something the round-trip test has to keep catching.
 *
 * ⚠ Operand VALUES are decoded too, because the text walker above this needs
 * them — but they are decoded for READING, never for writing back.
 *
 * Reference: PDF 32000-1:2008 §7.2 (lexical conventions) and §8.2 (content
 * streams). ⚠ Written without quoting the standard: it is not a file in this
 * repo, and `sourceHygiene`'s path sweep is right to say so.
 */

/** What a token is, lexically. `op` is an operator; everything else is an operand. */
export type TokenKind = "op" | "number" | "name" | "string" | "hex" | "arrayOpen" | "arrayClose" | "dictOpen" | "dictClose" | "comment" | "space" | "inlineImage";

export interface Token {
  kind: TokenKind;
  /** Byte offset of the first byte, into the stream this came from. */
  start: number;
  /** Byte offset one past the last byte. */
  end: number;
  /**
   * Decoded value, for reading only:
   * `number` → the number · `op`/`name` → the text without the leading slash ·
   * `string`/`hex` → the raw BYTES of the string, unescaped.
   * ⚠ Never re-serialise from this. Re-emit `bytes.slice(start, end)`.
   */
  value?: number | string | Uint8Array;
}

const isSpace = (c: number) => c === 0x00 || c === 0x09 || c === 0x0a || c === 0x0c || c === 0x0d || c === 0x20;
/** §7.2.2 delimiters. `)` and `>` are handled by their openers. */
const isDelim = (c: number) => c === 0x28 || c === 0x29 || c === 0x3c || c === 0x3e || c === 0x5b || c === 0x5d || c === 0x7b || c === 0x7d || c === 0x2f || c === 0x25;
const isRegular = (c: number) => !isSpace(c) && !isDelim(c);

const HEX: Record<number, number> = {};
for (let i = 0; i < 10; i++) HEX[0x30 + i] = i;
for (let i = 0; i < 6; i++) { HEX[0x41 + i] = 10 + i; HEX[0x61 + i] = 10 + i; }

/**
 * ⚠⚠ **AN INLINE IMAGE IS NOT PDF SYNTAX AND MUST NOT BE LEXED AS ANY.**
 *
 * `BI <dict> ID <raw bytes> EI` (§8.9.7) puts arbitrary BINARY between `ID` and
 * `EI`. A tokenizer that runs its ordinary rules over those bytes manufactures
 * operators out of pixel data — measured on `FHES_Bid_Set_Drawings.pdf`, which
 * carries **31,647** of them: every page lexed `BI` 959 times and `EI` 958, a
 * disagreement that is impossible in well-formed content, and produced hundreds
 * of spurious text operators including `"`, one of the rarest in the language.
 *
 * ⚠⚠ **AND THE ROUND-TRIP CONTROL CANNOT SEE IT.** `emit` re-slices the original
 * bytes whatever the tokens claim, so `emit(tokenize(b), b) === b` held on every
 * one of those pages while the token stream was nonsense. This is the same
 * blindness the octal-escape mutant found, in a second place: **structural
 * fidelity is not evidence of correct reading.**
 *
 * ⚠ The consequence for a REDACTION is the bad one. The walker refused those
 * pages — but for the WRONG REASON ("a show operator appeared before any Tf"),
 * which is luck: had the pixel bytes happened to spell a plausible `Tf` before a
 * spurious show operator, it would have walked garbage and reported success.
 *
 * So the whole region becomes ONE opaque token that `emit` passes through and
 * nothing interprets.
 *
 * **Finding the end, in order of how much it can be trusted:**
 * 1. **Exactly**, from the dict, when the image is UNFILTERED — the data is
 *    `ceil(W · components · BPC / 8) · H` bytes and there is nothing to guess.
 *    Every inline image in the bid set is of this kind (`/CS/RGB /W 2 /H 1
 *    /BPC 8` → 6 bytes).
 * 2. **By scanning** for an `EI` that is whitespace-delimited, when a `/F`
 *    filter means the length is not computable. ⚠ That is a HEURISTIC and it is
 *    reported as one: the same stream holds **2007** `"EI"` byte pairs against
 *    959 real terminators, so "the next EI" is wrong far more often than it is
 *    right, and only the delimiter rule makes it usable at all.
 */
interface InlineImage { end: number; exact: boolean }

/** Components per sample for an inline image's colour space abbreviation. */
const CS_COMPONENTS: Record<string, number> = {
  G: 1, DeviceGray: 1, CalGray: 1,
  RGB: 3, DeviceRGB: 3, CalRGB: 3,
  CMYK: 4, DeviceCMYK: 4,
  I: 1, Indexed: 1,
};

function scanInlineImage(bytes: Uint8Array, biEnd: number): InlineImage | null {
  const n = bytes.length;
  /* Find the `ID` that opens the data. ⚠ Required to sit at a token boundary,
     or the `/ID` of a KEY would match and the data would start 200 bytes early. */
  let id = -1;
  for (let i = biEnd; i + 1 < n; i++) {
    if (bytes[i] !== 0x49 || bytes[i + 1] !== 0x44) continue;
    const prev = i > 0 ? bytes[i - 1]! : 0x20;
    const next = i + 2 < n ? bytes[i + 2]! : 0x20;
    if (prev === 0x2f) continue; // part of a /Name
    if (!isSpace(prev) && !isDelim(prev)) continue;
    if (!isSpace(next)) continue;
    id = i;
    break;
  }
  if (id < 0) return null;

  /* The dict is ASCII, so reading it as text is safe — the BINARY starts after
     `ID` and is never touched here. */
  let dict = "";
  for (let i = biEnd; i < id; i++) dict += String.fromCharCode(bytes[i]!);

  const key = (...names: string[]): string | undefined => {
    for (const nm of names) {
      const m = new RegExp(`/${nm}\\s*(/?[A-Za-z0-9.+-]+)`).exec(dict);
      if (m) return m[1];
    }
    return undefined;
  };

  /* ⚠ Exactly ONE whitespace byte separates `ID` from the data (§8.9.7). */
  const dataStart = id + 3;

  const filtered = /\/(F|Filter)\b/.test(dict);
  if (!filtered) {
    const w = Number(key("W", "Width"));
    const h = Number(key("H", "Height"));
    const mask = /\/(IM|ImageMask)\s+true/.test(dict);
    const bpc = mask ? 1 : Number(key("BPC", "BitsPerComponent"));
    const csRaw = key("CS", "ColorSpace")?.replace(/^\//, "");
    const comps = mask ? 1 : csRaw ? CS_COMPONENTS[csRaw] : undefined;
    if (Number.isFinite(w) && Number.isFinite(h) && Number.isFinite(bpc) && comps !== undefined && w > 0 && h > 0) {
      /* ⚠ Each ROW is padded to a byte boundary — a 3-pixel 1-bit row is one
         byte, not three bits. Getting this wrong lands mid-data. */
      const rowBytes = Math.ceil((w * comps * bpc) / 8);
      const end = dataStart + rowBytes * h;
      /* Confirm an `EI` really is there. If it is not, the arithmetic was wrong
         about this image and the scan below is the honest fallback. */
      let k = end;
      while (k < n && isSpace(bytes[k]!)) k++;
      if (k + 1 < n && bytes[k] === 0x45 && bytes[k + 1] === 0x49) return { end: k + 2, exact: true };
    }
  }

  /* Fallback: the first whitespace-delimited `EI`. */
  for (let i = dataStart; i + 1 < n; i++) {
    if (bytes[i] !== 0x45 || bytes[i + 1] !== 0x49) continue;
    const prev = bytes[i - 1]!;
    const after = i + 2 < n ? bytes[i + 2]! : 0x20;
    if (!isSpace(prev)) continue;
    if (!isSpace(after) && !isDelim(after)) continue;
    return { end: i + 2, exact: false };
  }
  return null;
}

/**
 * Split a content stream into tokens.
 *
 * ⚠ Never throws on malformed input. A content stream that this cannot read is
 * a stream a redaction must REFUSE, and refusing needs the caller to see what
 * was found — not an exception from three frames down. Unreadable bytes become
 * a `comment` token, which the emitter passes through untouched and the redactor
 * treats as "do not tamper with this region".
 */
export function tokenize(bytes: Uint8Array): Token[] {
  const out: Token[] = [];
  let i = 0;
  const n = bytes.length;

  while (i < n) {
    const c = bytes[i]!;

    if (isSpace(c)) {
      const start = i;
      while (i < n && isSpace(bytes[i]!)) i++;
      out.push({ kind: "space", start, end: i });
      continue;
    }

    // Comment — to end of line (§7.2.4).
    if (c === 0x25) {
      const start = i;
      while (i < n && bytes[i] !== 0x0a && bytes[i] !== 0x0d) i++;
      out.push({ kind: "comment", start, end: i });
      continue;
    }

    // Literal string (§7.3.4.2). ⚠ Parenthesis nesting and backslash escapes
    // both matter: "(a (b) c)" is ONE string, and "(a\)b)" is too. Getting this
    // wrong desynchronises everything after it.
    if (c === 0x28) {
      const start = i;
      i++;
      let depth = 1;
      const buf: number[] = [];
      while (i < n && depth > 0) {
        const b = bytes[i]!;
        if (b === 0x5c) {
          const e = bytes[i + 1];
          i += 2;
          if (e === undefined) break;
          const simple: Record<number, number> = { 0x6e: 0x0a, 0x72: 0x0d, 0x74: 0x09, 0x62: 0x08, 0x66: 0x0c, 0x28: 0x28, 0x29: 0x29, 0x5c: 0x5c };
          if (e in simple) buf.push(simple[e]!);
          else if (e >= 0x30 && e <= 0x37) {
            // Octal, up to three digits total (§7.3.4.2).
            let v = e - 0x30;
            for (let k = 0; k < 2 && i < n && bytes[i]! >= 0x30 && bytes[i]! <= 0x37; k++) v = v * 8 + (bytes[i++]! - 0x30);
            buf.push(v & 0xff);
          } else if (e === 0x0a) {
            /* line continuation: emits nothing */
          } else if (e === 0x0d) {
            /* ⚠ The other line continuation: `\<CR>` and `\<CR><LF>` both emit nothing,
               and the LF must be swallowed too or it lands in the string. Split out
               because the `else` below now KEEPS whatever follows the backslash. */
            if (bytes[i] === 0x0a) i++;
          } else {
            /*
             * ⚠⚠⚠ §7.3.4.2: "If the character following the REVERSE SOLIDUS is not
             * one of those shown in Table 3, the REVERSE SOLIDUS shall be IGNORED" — so
             * the character itself is KEPT. This branch used to emit nothing, dropping
             * both bytes.
             *
             * ⚠⚠ MEASURED ON A REAL BID SET, 2026-09-17 (FHES, 86 sheets). Its producer
             * escapes solidus and percent: the stream says `(11 1\/2")` and
             * `(91\% OF)`, and this tokenizer read them as "11 12\"" and "91 OF".
             * That is the whole of `docs/FHES_BLOCK_A.md`'s 182 characters — and the
             * `1/2" → 12"` defect `docs/SPIKE_EDIT_TEXT.md` warned about, still live.
             *
             * ⚠⚠⚠ AND IT WAS NOT A READING PROBLEM ONLY. The byte is lost HERE, before
             * any code exists, so every later glyph in the string is measured one
             * advance early, and anything that re-encodes from what was read writes the
             * string back WITHOUT the character: `removeText` re-encodes kept runs, and
             * §45.1's `replaceTextRun` rewrites the target. A redaction or an edit on
             * such a line silently altered the drawing.
             * ⚠ Why no guard caught it: the string is SHORTER, not malformed — its code
             * count and its decoded length agree perfectly, so every consistency check
             * downstream passes. Only a second reader disagreeing (pdf.js) could see it.
             */
            buf.push(e);
          }
          continue;
        }
        if (b === 0x28) depth++;
        if (b === 0x29) { depth--; if (depth === 0) { i++; break; } }
        buf.push(b);
        i++;
      }
      out.push({ kind: "string", start, end: i, value: Uint8Array.from(buf) });
      continue;
    }

    // Dictionary open/close, or a hex string (§7.3.4.3).
    if (c === 0x3c) {
      if (bytes[i + 1] === 0x3c) { out.push({ kind: "dictOpen", start: i, end: i + 2 }); i += 2; continue; }
      const start = i;
      i++;
      const nib: number[] = [];
      while (i < n && bytes[i] !== 0x3e) { const h = HEX[bytes[i]!]; if (h !== undefined) nib.push(h); i++; }
      i++; // past '>'
      // ⚠ An odd digit count is padded with a trailing zero, per the spec.
      if (nib.length % 2) nib.push(0);
      const buf = new Uint8Array(nib.length / 2);
      for (let k = 0; k < buf.length; k++) buf[k] = (nib[2 * k]! << 4) | nib[2 * k + 1]!;
      out.push({ kind: "hex", start, end: i, value: buf });
      continue;
    }
    if (c === 0x3e && bytes[i + 1] === 0x3e) { out.push({ kind: "dictClose", start: i, end: i + 2 }); i += 2; continue; }

    if (c === 0x5b) { out.push({ kind: "arrayOpen", start: i, end: i + 1 }); i++; continue; }
    if (c === 0x5d) { out.push({ kind: "arrayClose", start: i, end: i + 1 }); i++; continue; }

    // Name (§7.3.5). `#xx` escapes are decoded for reading.
    if (c === 0x2f) {
      const start = i;
      i++;
      let s = "";
      while (i < n && isRegular(bytes[i]!)) {
        if (bytes[i] === 0x23 && HEX[bytes[i + 1]!] !== undefined && HEX[bytes[i + 2]!] !== undefined) {
          s += String.fromCharCode((HEX[bytes[i + 1]!]! << 4) | HEX[bytes[i + 2]!]!);
          i += 3;
        } else s += String.fromCharCode(bytes[i++]!);
      }
      out.push({ kind: "name", start, end: i, value: s });
      continue;
    }

    // A regular run: either a number or an operator.
    if (isRegular(c)) {
      const start = i;
      while (i < n && isRegular(bytes[i]!)) i++;
      const text = String.fromCharCode(...bytes.subarray(start, i));
      // ⚠ `/^[+-]?(\d+\.?\d*|\.\d+)$/` and NOT `Number.isNaN(Number(text))`:
      // `Number("")` is 0, `Number("Infinity")` is finite-looking, and both
      // would classify an operator as a number and desynchronise the walker.
      if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(text)) { out.push({ kind: "number", start, end: i, value: Number(text) }); continue; }
      /* ⚠⚠ An inline image swallows its own binary — see `scanInlineImage`. */
      if (text === "BI") {
        const img = scanInlineImage(bytes, i);
        if (img) {
          out.push({ kind: "inlineImage", start, end: img.end, value: img.exact ? "exact" : "scanned" });
          i = img.end;
          continue;
        }
        /* ⚠ Unterminated. Everything after this is opaque rather than guessed
           at: we cannot know where code resumes, and lexing on would
           manufacture operators out of pixels — which is the whole defect. */
        out.push({ kind: "inlineImage", start, end: n, value: "unterminated" });
        i = n;
        continue;
      }
      out.push({ kind: "op", start, end: i, value: text });
      continue;
    }

    // Unreadable byte. Pass it through as an opaque region rather than throwing.
    out.push({ kind: "comment", start: i, end: i + 1 });
    i++;
  }
  return out;
}

/**
 * Re-emit tokens as bytes, slicing the original.
 *
 * ⚠⚠ **`emit(tokenize(b), b)` MUST equal `b`, for every stream, always.** That
 * is the control the whole feature rests on: if a tokenizer cannot give a page
 * back unchanged, nothing built on it can be trusted to remove only what was
 * asked for. `contentTokens.test.ts` asserts it over real fixtures, not
 * hand-written samples.
 */
export function emit(tokens: readonly Token[], source: Uint8Array): Uint8Array {
  let len = 0;
  for (const t of tokens) len += t.end - t.start;
  const out = new Uint8Array(len);
  let at = 0;
  for (const t of tokens) { out.set(source.subarray(t.start, t.end), at); at += t.end - t.start; }
  return out;
}

/** How the end of each inline image in a stream was established. */
export interface InlineImageTally {
  /** Length computed from the dict. Not a guess. */
  exact: number;
  /**
   * ⚠ End found by scanning for a whitespace-delimited `EI`, because a `/F`
   * filter makes the length uncomputable. **This is a guess that happens to be
   * very reliable, not a proof** — and 3 of every 4 inline images in
   * `FHES_Bid_Set_Drawings.pdf` are of this kind (`/F/Fl`, Flate).
   *
   * ⚠⚠ It cannot be verified here. Inflating the candidate would settle it
   * exactly, and `node:zlib` is not available: this module is in the BROWSER
   * bundle, and the browser's `DecompressionStream` is async while `tokenize`
   * is not. **Whoever wires Apply Redactions decides what to do about this —
   * which is why it is reported rather than swallowed.**
   */
  scanned: number;
  /** ⚠⚠ No `EI` found at all. Everything after it is opaque and unreadable. */
  unterminated: number;
}

/** Count how confidently each inline image's extent was established. */
export function inlineImageTally(tokens: readonly Token[]): InlineImageTally {
  const tally: InlineImageTally = { exact: 0, scanned: 0, unterminated: 0 };
  for (const t of tokens) {
    if (t.kind !== "inlineImage") continue;
    if (t.value === "exact") tally.exact++;
    else if (t.value === "scanned") tally.scanned++;
    else tally.unterminated++;
  }
  return tally;
}

/** One operator with the operands that preceded it. Spacing tokens are kept so
 *  a caller can delete an operation and everything that belonged to it. */
export interface Operation {
  op: string;
  operands: Token[];
  /** Every token this operation occupies, in order — operands, spacing, operator. */
  tokens: Token[];
}

/**
 * Group tokens into operations.
 *
 * ⚠ Leading whitespace belongs to the operation that FOLLOWS it, so deleting an
 * operation does not leave the blank line it sat on. Trailing whitespace after
 * the operator stays with the operator's own operation for the same reason.
 */
export function operations(tokens: readonly Token[]): Operation[] {
  const ops: Operation[] = [];
  let pending: Token[] = [];
  for (const t of tokens) {
    pending.push(t);
    if (t.kind === "op") {
      ops.push({ op: t.value as string, operands: pending.filter((x) => x.kind !== "space" && x.kind !== "comment" && x.kind !== "inlineImage" && x.kind !== "op"), tokens: pending });
      pending = [];
    }
  }
  // ⚠ Trailing operands with no operator are malformed but must still round-trip.
  if (pending.length) ops.push({ op: "", operands: [], tokens: pending });
  return ops;
}
