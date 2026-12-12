/**
 * Removing the text under a redaction mark — §179 brick 3.
 *
 * Takes a tokenized content stream, the walker's glyph boxes, and the marks in
 * user space, and returns a stream with the covered glyphs GONE from the bytes.
 * Not covered, not drawn in white, not clipped away — absent, so that a reader
 * with any PDF library finds nothing there.
 *
 * ⚠⚠ **SPLITTING A PARTIALLY COVERED RUN IS THE WHOLE JOB.** Dropping an entire
 * show operation because one of its glyphs is under a mark removes the rest of
 * the line too. Rule 2 makes that the SAFE failure — it over-covers — but a tool
 * that erases a whole sentence to redact one word is not a product anybody can
 * use, and a user who sees it eat their page will reach for a different tool and
 * publish the untouched file. So a run is split: the covered glyphs go, the rest
 * stay where they were.
 *
 * ⚠⚠ **AND "WHERE THEY WERE" IS THE TRAP.** A glyph carries an ADVANCE, so
 * deleting it deletes the pen movement it caused and every later glyph on the
 * line slides left into the gap. That is a redaction which silently re-flows the
 * text it cut: the remaining words are still all present and now say something
 * the author did not write, in a position the author did not choose. Each
 * removed run is therefore replaced by an equivalent `TJ` adjustment, which
 * moves the pen without drawing. `advance` on `GlyphBox` exists for this.
 *
 * ⚠ **Every rewritten operation becomes a `TJ`**, which is the one show operator
 * that can interleave text with pen movements. `'` and `"` also do work beyond
 * showing — a line move, and for `"` a word/char spacing change — so they are
 * re-emitted as their explicit equivalents (`T*`, and `aw Tw ac Tc`) before the
 * `TJ`, sliced from the ORIGINAL operand bytes so no number is reformatted.
 *
 * ⚠ **Kept runs are re-encoded as HEX strings.** A literal string cannot be
 * byte-sliced safely — one escape sequence is several bytes for one code, so a
 * slice can cut an escape in half — and re-serialising it means re-deriving an
 * escaping the producer chose. Hex has one encoding, no escapes, and is exactly
 * the decoded bytes the walker measured. It is the only place this feature
 * rewrites text bytes at all, and it rewrites them as the same values.
 *
 * ⚠ Operations that lose no glyph are re-emitted from their ORIGINAL byte spans
 * and are not touched in any way — rule 3. A page with one mark on it should
 * differ from the original in the neighbourhood of that mark and nowhere else.
 *
 * Reference: PDF 32000-1:2008 §9.4.3 (text-showing operators) and §9.4.4 (glyph
 * displacement). ⚠ Cited, not quoted — it is not a file in this repo.
 */
import { emit, inlineImageTally, type InlineImageTally, type Operation, type Token } from "./contentTokens.ts";
import { covers, type GlyphBox, type ShowOp } from "./textWalker.ts";

/** A redaction mark, in the same user space the walker reports glyph boxes in. */
export interface Rect {
  x0: number; y0: number; x1: number; y1: number;
}

export type RemovalResult =
  | {
      ok: true;
      bytes: Uint8Array;
      /** How many show operations were rewritten. 0 means the stream is byte-identical. */
      opsRewritten: number;
      /** How many glyphs were removed from the bytes. */
      glyphsRemoved: number;
      /**
       * ⚠⚠ **How confidently the page's inline images were delimited, REPORTED
       * RATHER THAN SWALLOWED.** A `scanned` image is one whose end was found
       * by looking for a whitespace-delimited `EI` because a filter made its
       * length uncomputable. The removal above is correct either way — an
       * inline image is opaque and is never rewritten — but if a scan picked
       * the WRONG `EI`, the tokenizer resumed inside pixel data and every
       * operator after it on that page is fiction. **A caller that is about to
       * tell a user their data is gone should look at this number.**
       */
      inlineImages: InlineImageTally;
    }
  | { ok: false; reason: string };

/**
 * ⚠ A guard on the numbers this module GENERATES, which are the only numbers it
 * writes. `toFixed` switches to exponent notation above 1e21 and PDF has no
 * exponent notation, so a number that large would emit a token no reader can
 * parse. The bound is far tighter than that on purpose: an adjustment outside it
 * means the arithmetic upstream produced nonsense, and rule 1 says refuse.
 */
const MAX_ADJUSTMENT = 1e9;

/** Format a generated number for a content stream. `null` when it is not safe to write. */
function num(v: number): string | null {
  if (!Number.isFinite(v) || Math.abs(v) > MAX_ADJUSTMENT) return null;
  let s = v.toFixed(4);
  if (s.includes(".")) s = s.replace(/0+$/, "").replace(/\.$/, "");
  return s === "-0" ? "0" : s;
}

const HEX_DIGITS = "0123456789abcdef";

/** Encode bytes as a PDF hex string, `<...>`. */
function hexString(bytes: readonly number[]): string {
  let s = "<";
  for (const b of bytes) s += HEX_DIGITS[(b >> 4) & 0xf]! + HEX_DIGITS[b & 0xf]!;
  return s + ">";
}

/** A piece of a rewritten show operation: text that survives, or a pen move. */
type Part = { kind: "keep"; bytes: number[] } | { kind: "move"; by: number };

const ascii = (s: string): number[] => [...s].map((c) => c.charCodeAt(0));

/**
 * Rewrite one show operation with its covered glyphs removed.
 *
 * Returns `null` when the operation is unreadable in a way that makes removal
 * unsafe — the caller turns that into a refusal for the whole page, because a
 * page half-removed is a page that leaks in the half nobody looked at.
 */
function rewriteShow(op: Operation, show: ShowOp, covered: readonly boolean[], source: Uint8Array): number[] | null {
  /* ⚠ size 0 makes the advance→adjustment conversion undefined. Refuse.
     ⚠ A NEGATIVE size is legal — it mirrors the text — and the conversion is
     well defined there, so it is allowed rather than refused. */
  if (!Number.isFinite(show.size) || show.size === 0) return null;
  /*
   * §9.7.6 — **the code stride, and it must be the SAME one `textWalker` used.**
   * ⚠⚠ This used to refuse every multi-byte show operation, because the hex
   * re-encoding below writes bytes and a code was assumed to be one. It is
   * written as bytes either way: what changes is how many of them make one
   * glyph, and therefore which bytes a kept glyph contributes.
   */
  const stride = show.singleByte ? 1 : 2;

  const parts: Part[] = [];
  const pushMove = (by: number) => {
    const last = parts[parts.length - 1];
    if (last && last.kind === "move") last.by += by;
    else parts.push({ kind: "move", by });
  };
  const pushByte = (b: number) => {
    const last = parts[parts.length - 1];
    if (last && last.kind === "keep") last.bytes.push(b);
    else parts.push({ kind: "keep", bytes: [b] });
  };

  /* ⚠ The operand items are walked in exactly the order `textWalker` walked
     them, so glyph N here is glyph N there. Diverging would silently redact a
     different character from the one that was measured. */
  const items: Token[] = show.op === "TJ" ? op.operands : op.operands.slice(-1);
  let g = 0;
  for (const item of items) {
    if (item.kind === "number") {
      /* An adjustment the producer wrote. It draws nothing, so it survives as
         itself — but it is folded into the running pen move rather than copied,
         so a split does not leave two numbers side by side. */
      pushMove(item.value as number);
      continue;
    }
    if (item.kind !== "string" && item.kind !== "hex") continue;
    const bytes = item.value as Uint8Array;
    /*
     * ⚠ Same refusal as the walker's: an odd byte count cannot be split into
     * two-byte codes, and guessing shifts every code after the guess.
     * ⚠⚠ **REDUNDANT, AND SAID SO RATHER THAN LEFT LOOKING LOAD-BEARING.**
     * `textWalker` refuses first, so this is unreachable through
     * `applyRedactions`; and even reached directly it changes nothing, because a
     * trailing lone byte assembles to `NaN` and the `glyph.code` comparison
     * below rejects it — `NaN` matches nothing. **The mutant that deletes this
     * line cannot be killed** (measured). It is kept because it refuses at the
     * right place with the right reason instead of by arithmetic accident, and
     * because the two modules split the string independently.
     */
    if (bytes.length % stride !== 0) return null;
    for (let bi = 0; bi < bytes.length; bi += stride) {
      /* ⚠ BIG-endian, and it must match `textWalker`'s assembly exactly — the
         comparison below is what enforces that. */
      const code = stride === 1 ? bytes[bi]! : (bytes[bi]! << 8) | bytes[bi + 1]!;
      const at = g++;
      const glyph: GlyphBox | undefined = show.glyphs[at];
      /* ⚠⚠ The walker's glyph N must BE the code we are looking at. If the two
         ever walk the operands differently, the covered/kept decision would be
         applied to a different character than the one that was measured — and
         that failure removes the wrong word while reporting success. Checked,
         not assumed, and a mismatch refuses the page.
         ⚠⚠⚠ With a two-byte font this check is also what catches a stride that
         has drifted between the two modules: one of them reading the string a
         byte out would produce codes that cannot match. */
      if (!glyph || glyph.code !== code) return null;
      if (covered[at]) {
        /* Removed: replace the glyph with the pen movement it would have caused.
           `adj` is subtracted and expressed in thousandths of text space. */
        pushMove((-1000 * glyph.advance) / show.size);
      } else {
        /* ⚠ EVERY byte of the code is kept, not just the first — a kept glyph
           must come back out of the file byte-identical. */
        for (let k = 0; k < stride; k++) pushByte(bytes[bi + k]!);
      }
    }
  }
  if (g !== show.glyphs.length) return null; // ditto, in the other direction.

  const out: number[] = [];
  /* ⚠ `'` and `"` do more than show text, and a bare TJ would drop that work. */
  if (show.op === "'" || show.op === '"') {
    if (show.op === '"') {
      /* ⚠⚠ `aw ac string "` — and the operand SHAPE is checked rather than
         assumed. A stream with extra operands before the operator would
         otherwise emit whatever sat at index 0 as `Tw`'s operand: a string
         where a number belongs, producing a stream no reader can parse, from a
         page that reported a successful redaction. Refuse instead. */
      const [aw, ac, str] = op.operands;
      if (op.operands.length !== 3) return null;
      if (!aw || aw.kind !== "number" || !ac || ac.kind !== "number") return null;
      if (!str || (str.kind !== "string" && str.kind !== "hex")) return null;
      /* Sliced from the original, so the producer's own number formatting is
         preserved — these are not numbers this module gets to rewrite. */
      out.push(...source.subarray(aw.start, aw.end), ...ascii(" Tw "));
      out.push(...source.subarray(ac.start, ac.end), ...ascii(" Tc "));
    }
    out.push(...ascii("T* "));
  }

  out.push(...ascii("["));
  for (const part of parts) {
    if (part.kind === "keep") {
      out.push(...ascii(hexString(part.bytes)));
      continue;
    }
    /* ⚠ A zero move is omitted rather than written as `0` — it is the identity,
       and rule 3 says do not write bytes that change nothing. */
    if (part.by === 0) continue;
    const s = num(part.by);
    if (s === null) return null;
    out.push(...ascii(s));
  }
  out.push(...ascii("] TJ"));
  return out;
}

/**
 * Remove every glyph that sits under a mark, and return the new stream.
 *
 * ⚠⚠ **This reports what it did.** `glyphsRemoved` is the number the caller
 * should compare against its own expectation before showing a user the word
 * "redacted" — and it is still not the proof. The proof is re-extracting the
 * page with a different library and finding the string absent, which is what
 * `removeText.fixture.test.ts` does. Nothing here should be trusted on the
 * strength of its own arithmetic.
 */
export function removeCoveredText(
  source: Uint8Array,
  ops: readonly Operation[],
  shows: readonly ShowOp[],
  rects: readonly Rect[],
): RemovalResult {
  const byIndex = new Map<number, ShowOp>();
  for (const s of shows) byIndex.set(s.index, s);

  /* ⚠ An UNTERMINATED inline image means we do not know where code resumes, so
     every operator after it is a guess. Rule 1: refuse, do not redact past it. */
  const inlineImages = inlineImageTally(ops.flatMap((o) => o.tokens));
  if (inlineImages.unterminated > 0) {
    return {
      ok: false,
      reason: `${inlineImages.unterminated} inline image(s) on this page have no EI terminator, so where the content stream resumes is unknown — this page cannot be redacted by this build`,
    };
  }

  const pieces: Uint8Array[] = [];
  let opsRewritten = 0;
  let glyphsRemoved = 0;

  for (const [index, op] of ops.entries()) {
    const show = byIndex.get(index);
    if (!show) {
      pieces.push(emit(op.tokens, source));
      continue;
    }
    const covered = show.glyphs.map((g) => rects.some((r) => covers(g, r)));
    const hits = covered.reduce((n, c) => n + (c ? 1 : 0), 0);
    if (hits === 0) {
      /* ⚠ Untouched, byte for byte. Rule 3 — and it is what makes a diff of the
         result readable: everything that changed is something a mark covered. */
      pieces.push(emit(op.tokens, source));
      continue;
    }

    const rewritten = rewriteShow(op, show, covered, source);
    if (rewritten === null) {
      return {
        ok: false,
        reason: `a ${show.op} operation covered by a mark could not be rewritten safely (font size ${show.size}, ${show.glyphs.length} glyphs) — this page cannot be redacted by this build`,
      };
    }

    /* ⚠ Leading whitespace belongs to this operation (see `operations()`), so it
       is preserved rather than collapsed — the rewrite replaces the operation,
       not the layout of the stream around it. */
    const lead = op.tokens.findIndex((t) => t.kind !== "space");
    if (lead > 0) pieces.push(emit(op.tokens.slice(0, lead), source));
    pieces.push(Uint8Array.from(rewritten));

    opsRewritten++;
    glyphsRemoved += hits;
  }

  let len = 0;
  for (const p of pieces) len += p.length;
  const bytes = new Uint8Array(len);
  let at = 0;
  for (const p of pieces) { bytes.set(p, at); at += p.length; }
  return { ok: true, bytes, opsRewritten, glyphsRemoved, inlineImages };
}
