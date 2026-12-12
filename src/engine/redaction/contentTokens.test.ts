import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { PDFDocument, PDFName, PDFRawStream, PDFArray, PDFRef, decodePDFRawStream } from "pdf-lib";
import { tokenize, emit, operations, inlineImageTally } from "./contentTokens.ts";
import { fixturePath } from "../testing/fixtures.ts";

/**
 * ⚠⚠ **THE ROUND-TRIP IS THE WHOLE POINT OF THIS FILE.** Everything §179 will
 * build sits on the claim that this tokenizer can hand a page back byte for
 * byte. If it cannot, a redaction that "removed the text" may also have
 * rewritten a colour, a matrix or a font — silently, in a file the user was
 * told is now safe to release.
 *
 * ⚠ It runs over REAL fixtures, not hand-written samples. A sample contains
 * exactly the constructs its author remembered; `fixtures/sample.pdf` contains
 * `411.84000000000003`, which is precisely the kind of thing a parse-and-
 * reserialise tokenizer gets wrong and a hand-written sample never shows you.
 */

const REAL = ["multipage.pdf", "multipage-archd.pdf", "sample.pdf"].map(fixturePath).filter(existsSync);

/** Every decoded content stream on every page of a document. */
function streamsOf(path: string): Promise<Uint8Array[]> {
  return PDFDocument.load(readFileSync(path), { updateMetadata: false }).then((doc) => {
    const out: Uint8Array[] = [];
    for (const page of doc.getPages()) {
      const raw = page.node.get(PDFName.of("Contents"));
      const resolve = (o: unknown) => (o instanceof PDFRef ? doc.context.lookup(o) : o);
      const c = resolve(raw);
      const list = c instanceof PDFArray ? c.asArray().map(resolve) : c ? [c] : [];
      for (const s of list) if (s instanceof PDFRawStream) out.push(decodePDFRawStream(s).decode());
    }
    return out;
  });
}

test("⚠ the fixtures this file needs are present, or it is asserting nothing", () => {
  assert.ok(
    REAL.length >= 1,
    "no real PDF fixture resolved — every round-trip below would pass over an EMPTY list, which is " +
      "the shape of a guard with nothing to look at. Set AMED_FIXTURES, or see engine/testing/fixtures.ts.",
  );
});

for (const path of REAL) {
  const name = path.split("/").pop();
  test(`⚠⚠ ${name}: emit(tokenize(s)) is BYTE-IDENTICAL to s, for every content stream`, async () => {
    const streams = await streamsOf(path);
    assert.ok(streams.length > 0, `${name} yielded no content streams — the reader is broken, not the tokenizer`);
    let bytesChecked = 0;
    for (const [i, s] of streams.entries()) {
      const back = emit(tokenize(s), s);
      assert.deepEqual(
        Buffer.from(back),
        Buffer.from(s),
        `stream ${i} of ${name} did not survive a round trip. Nothing built on this tokenizer can be ` +
          "trusted to remove only what it was asked to remove.",
      );
      bytesChecked += s.length;
    }
    assert.ok(bytesChecked > 100, `only ${bytesChecked} bytes checked — too little to mean anything`);
  });

  test(`⚠ ${name}: operations() covers every token exactly once`, async () => {
    const streams = await streamsOf(path);
    for (const s of streams) {
      const toks = tokenize(s);
      const ops = operations(toks);
      const flat = ops.flatMap((o) => o.tokens);
      assert.equal(flat.length, toks.length, "grouping lost or duplicated tokens");
      assert.deepEqual(Buffer.from(emit(flat, s)), Buffer.from(s), "regrouped tokens do not re-emit the stream");
    }
  });
}

test("⚠⚠ the tokenizer finds the text-showing operators it exists to locate", async () => {
  const streams = await streamsOf(fixturePath("sample.pdf"));
  const ops = streams.flatMap((s) => operations(tokenize(s)));
  const showing = ops.filter((o) => ["Tj", "TJ", "'", '"'].includes(o.op));
  assert.ok(
    showing.length > 0,
    `no text-showing operator found in sample.pdf, which visibly contains text. Operators seen: ` +
      [...new Set(ops.map((o) => o.op))].join(" "),
  );
  /* ⚠ The operand must have survived as BYTES — a hex string decoded to text
     would already have lost the encoding the font applies. */
  /* ⚠ index arithmetic, not `.at(-1)`: tsconfig.test.json's lib predates it. */
  const ops0 = showing[0]!.operands;
  const first = ops0[ops0.length - 1];
  assert.ok(first && (first.kind === "hex" || first.kind === "string" || first.kind === "arrayClose"), `unexpected operand kind ${first?.kind}`);
});

test("⚠ a deliberately malformed stream does not throw — it must be REFUSABLE, not fatal", () => {
  const bad = Buffer.from("BT /F1 12 Tf (unterminated string... ", "latin1");
  const toks = tokenize(bad);
  assert.ok(toks.length > 0, "returned nothing");
  assert.deepEqual(Buffer.from(emit(toks, bad)), Buffer.from(bad), "a malformed stream must still round-trip");
});

/*
 * ── DECODED VALUES ──────────────────────────────────────────────────────────
 *
 * ⚠⚠ **THE ROUND-TRIP ABOVE CANNOT SEE A DECODING BUG, AND A MUTANT PROVED IT.**
 * Re-emission slices the ORIGINAL bytes, so it passes no matter what `value`
 * says. Measured 2026-08-30: deleting the octal-escape branch entirely — so
 * `\101` decodes as `A` followed by two stray digits — left all nine tests
 * above GREEN. The text walker reads `value` to decide which glyphs sit inside
 * a redaction rectangle, so a wrong `value` is a wrong redaction.
 *
 * ⚠ These use CONSTRUCTED inputs, deliberately, and that is not the same
 * mistake as testing the round-trip on samples. Fidelity has to be proved
 * against whatever real producers actually emit; decoding has to be proved
 * against every construct the format allows, and a fixture only contains the
 * ones its producer happened to use. Both, for their own reasons.
 */
const tok = (s: string) => tokenize(Buffer.from(s, "latin1"));
const val = (s: string) => tok(s).filter((t) => t.kind !== "space")[0]!;
const str = (t: { value?: unknown }) => Buffer.from(t.value as Uint8Array).toString("latin1");

test("⚠⚠ literal-string escapes decode — the octal branch a mutant survived without", () => {
  assert.equal(str(val("(A)")), "A");
  assert.equal(str(val(String.raw`(\101\102\103)`)), "ABC", "three-digit octal escapes");
  /* ⚠ My first version of this line asserted "A1" and was WRONG — it read the
     escape as \101 ('A') plus a literal 1. It is \010, which is octal 8, and
     THEN a literal 1. The implementation was right and the expectation was not;
     worth leaving as the note it is, since the same slip in the walker would
     put a glyph at the wrong offset. */
  assert.equal(str(val(String.raw`(\0101)`)), "\b1", "octal takes at most THREE digits: \\010 is 8, then a literal 1");
  assert.equal(str(val(String.raw`(\n\r\t\b\f)`)), "\n\r\t\b\f", "the simple escapes");
  assert.equal(str(val(String.raw`(a\(b\)c)`)), "a(b)c", "escaped parentheses are content, not nesting");
  assert.equal(str(val("(a (b) c)")), "a (b) c", "unescaped parentheses NEST — this is one string, not two");
  assert.equal(str(val(String.raw`(a\\b)`)), "a\\b", "an escaped backslash");
});

test("⚠⚠⚠ an escape the spec does NOT name keeps its character — the FHES defect, measured on a real bid set", () => {
  /*
   * §7.3.4.2: "If the character following the REVERSE SOLIDUS is not one of those
   * shown in Table 3, the REVERSE SOLIDUS shall be IGNORED" — the character stays.
   *
   * ⚠⚠ This branch emitted NOTHING, dropping both bytes, and it cost 182 characters
   * on the FHES bid set (docs/FHES_BLOCK_A.md). Its producer escapes solidus and
   * percent, so `(11 1\/2")` read as "11 12\"" — the `1/2" → 12"` defect
   * docs/SPIKE_EDIT_TEXT.md warned about. After the fix the census reconciled from
   * 360,873/361,119 to 361,055/361,119, closing Block A's 182 exactly.
   * ⚠⚠⚠ It was never only a reading defect: the byte is lost before any code exists,
   * so `removeText` (which re-encodes kept runs) and §45.1's `replaceTextRun` would
   * write the string back WITHOUT the character — a redaction or an edit silently
   * altering a drawing. Nothing downstream could catch it: the string is SHORTER, not
   * malformed, so its code count and decoded length agree.
   */
  assert.equal(str(val(String.raw`(11 1\/2")`)), '11 1/2"', "the escaped SOLIDUS survives — FHES writes every fraction this way");
  assert.equal(str(val(String.raw`(91\% OF)`)), "91% OF", "…and the escaped PERCENT");
  assert.equal(str(val(String.raw`(a\zb)`)), "azb", "any unnamed escape: the backslash goes, the character stays");
  /* ⚠ THE CONTROLS — the two escapes that legitimately emit NOTHING. A fix that
     simply kept whatever followed the backslash would put a newline, or a CR, into
     the string; the \r\n form must swallow both bytes. */
  assert.equal(str(val("(cont\\\nnued)")), "contnued", "a backslash before LF is a line continuation");
  assert.equal(str(val("(cont\\\r\nnued)")), "contnued", "…and before CRLF, both bytes");
  assert.equal(str(val("(cont\\\rnued)")), "contnued", "…and before a lone CR");
});

test("⚠ hex strings decode, including the odd-length padding rule", () => {
  assert.equal(str(val("<414243>")), "ABC");
  assert.equal(str(val("<4142 43>")), "ABC", "whitespace inside a hex string is ignored");
  assert.equal(str(val("<41424>")), "AB@", "an odd digit count is padded with a trailing zero: 4 → 0x40");
});

test("⚠⚠ numbers and operators are told apart — Number() alone would not", () => {
  assert.equal(val("42").kind, "number");
  assert.equal(val("-1.5").kind, "number");
  assert.equal(val(".5").kind, "number");
  assert.equal(val("Tj").kind, "op");
  /* ⚠ Each of these is finite or zero under Number() and would be misread as an
     operand, desynchronising every operation after it. */
  for (const t of ["Infinity", "NaN", "1e5", "0x10", "--3"]) {
    assert.equal(val(t).kind, "op", `${t} must be treated as an OPERATOR, not a number`);
  }
});

test("⚠ names decode their #xx escapes", () => {
  assert.equal(val("/Helvetica").value, "Helvetica");
  assert.equal(val("/A#20B").value, "A B");
});

/*
 * ⚠⚠ **INLINE IMAGES — AND WHY THE ROUND-TRIP TEST ABOVE CANNOT COVER THEM.**
 *
 * `BI <dict> ID <raw binary> EI` puts arbitrary bytes inside a content stream.
 * Lexing them by the ordinary rules manufactures operators out of pixel data:
 * measured on `FHES_Bid_Set_Drawings.pdf`, every page reported `BI` 959 times
 * and `EI` 958 — a disagreement impossible in well-formed content — plus
 * hundreds of spurious text operators.
 *
 * ⚠⚠ **And every one of those pages PASSED the round-trip.** `emit` re-slices
 * the original bytes whatever the tokens say, so structural fidelity held while
 * the token stream was nonsense. These tests assert what the round-trip cannot:
 * that the tokens MEAN something.
 */

/** `2 x 1` RGB at 8bpc = 6 bytes of data, so the extent is exact arithmetic. */
const INLINE_EXACT = "q BI\n/CS/RGB\n/W 2\n/H 1\n/BPC 8\nID \x01\x02\x03\x04\x05\x06\nEI Q";

test("⚠⚠ an inline image is ONE opaque token — its bytes never become operators", () => {
  const src = new TextEncoder().encode(INLINE_EXACT);
  const toks = tokenize(src);
  const imgs = toks.filter((t) => t.kind === "inlineImage");
  assert.equal(imgs.length, 1, "the whole BI…EI region is a single token");
  assert.equal(imgs[0]!.value, "exact", "an unfiltered image's length is computed, not scanned");

  const ops = operations(toks).map((o) => o.op).filter(Boolean);
  assert.deepEqual(ops, ["q", "Q"], `only the real operators survive, got ${JSON.stringify(ops)}`);
  assert.ok(!ops.includes("BI"), "BI must not survive as an operator");
  assert.ok(!ops.includes("EI"), "EI must not survive as an operator");
});

test("⚠⚠ image bytes that SPELL an operator are still not an operator", () => {
  /* The data spells " BT " and " EI " — both would desynchronise a lexer that
     reads pixels as code, and the second would end the image early. ⚠ The
     length is declared as 12 bytes, so the arithmetic must win over the scan. */
  const data = " BT  EI xyz";
  const stream = `q BI\n/CS/G\n/W 12\n/H 1\n/BPC 8\nID ${data}\nEI Q`;
  const src = new TextEncoder().encode(stream);
  const toks = tokenize(src);
  const imgs = toks.filter((t) => t.kind === "inlineImage");
  assert.equal(imgs.length, 1);
  assert.equal(imgs[0]!.value, "exact");
  const ops = operations(toks).map((o) => o.op).filter(Boolean);
  assert.deepEqual(ops, ["q", "Q"], `a BT inside pixel data must not become a text block, got ${JSON.stringify(ops)}`);
});

test("⚠ a FILTERED inline image falls back to the scan, and says so", () => {
  const stream = "q BI\n/CS/RGB\n/W 30\n/H 1\n/BPC 8\n/F/Fl\nID \x9c\x01\x02\x03\nEI Q";
  const toks = tokenize(new TextEncoder().encode(stream));
  const imgs = toks.filter((t) => t.kind === "inlineImage");
  assert.equal(imgs.length, 1);
  assert.equal(imgs[0]!.value, "scanned", "a filter makes the length uncomputable — that must be reported, not hidden");
  assert.deepEqual(inlineImageTally(toks), { exact: 0, scanned: 1, unterminated: 0 });
});

test("⚠⚠ an UNTERMINATED inline image makes the REST opaque rather than guessed at", () => {
  const stream = "q BI\n/CS/RGB\n/W 2\n/H 1\n/BPC 8\nID \x01\x02\x03 and then nothing";
  const toks = tokenize(new TextEncoder().encode(stream));
  const imgs = toks.filter((t) => t.kind === "inlineImage");
  assert.equal(imgs.length, 1);
  assert.equal(imgs[0]!.value, "unterminated");
  const ops = operations(toks).map((o) => o.op).filter(Boolean);
  assert.deepEqual(ops, ["q"], "nothing after an unterminated image may be read as code");
});

test("⚠ /ID as a KEY is not the start of the data", () => {
  /*
   * A dict key containing ID would start the binary early and truncate the
   * dict, so /W /H /BPC would never be read.
   *
   * ⚠⚠ **ASSERTING `exact` IS WHAT MAKES THIS A TEST.** The first version
   * checked only the operators, and the guard could be DELETED with it still
   * green: a mis-located `ID` truncates the dict, the exact length cannot be
   * computed, and the fallback scan then finds the very same `EI` — identical
   * span, identical operators, and the page silently downgraded from computed
   * to guessed. The confidence is the only observable difference.
   */
  const stream = "q BI\n/CS/G\n/ID 7\n/W 2\n/H 1\n/BPC 8\nID \x01\x02\nEI Q";
  const toks = tokenize(new TextEncoder().encode(stream));
  const imgs = toks.filter((t) => t.kind === "inlineImage");
  assert.equal(imgs.length, 1);
  assert.equal(imgs[0]!.value, "exact", "the dict must survive intact, so /W /H /BPC are still readable");
  const ops = operations(toks).map((o) => o.op).filter(Boolean);
  assert.deepEqual(ops, ["q", "Q"]);
});

test("⚠⚠ an inline image still ROUND-TRIPS — opacity must not cost fidelity", () => {
  for (const stream of [INLINE_EXACT, "q BI\n/CS/G\n/W 4\n/H 2\n/BPC 8\nID 12345678\nEI Q"]) {
    const src = new TextEncoder().encode(stream);
    assert.deepEqual([...emit(tokenize(src), src)], [...src], `round trip failed for: ${stream}`);
  }
});
