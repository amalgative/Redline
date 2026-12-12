import { test } from "node:test";
import assert from "node:assert/strict";
import { wrapText } from "../render/MarkupRenderer.ts";
import {
  applySpanStyle, clearBoxOwnedOverrides, compactSpans, lineFontSize, measureRuns,
  normalizeSpans, parseSpans, resolveSpanStyle, resolvedRunsOf, runsText, serializeSpans,
  sliceRuns, spansOf, wrapSpans,
  type ResolvedTextStyle, type SpanBox, type StyledRun, type TextSpan,
} from "./textSpan.ts";

/**
 * `scene/textSpan.ts` — per-run typography. `spec.md` §"text engine" / §24.0.
 *
 * ⚠⚠ **The load-bearing test in this file is the WRAP PARITY one**, and it is
 * the reason the others are cheap. Everything in the product that places text —
 * the canvas, the PDF bake, the annotation `/Rect`, fit-to-text — went through
 * `MarkupRenderer.wrapText` and now goes through `wrapSpans`. A wrapper that
 * disagreed with the old one by one word would re-flow every text box in every
 * saved document the first time it was drawn, silently and everywhere at once.
 * So `wrapSpans` is pinned against `wrapText` ITSELF rather than against a
 * transcription of what it is believed to do.
 */

/** A box with no per-run styling — what every document written before spans is. */
const legacy = (over: Partial<SpanBox> = {}): SpanBox => ({
  content: "Hello world",
  fontFamily: "Helvetica",
  fontSize: 12,
  textColor: "#112233",
  bold: false,
  italic: false,
  underline: false,
  ...over,
});

/**
 * A deterministic width, per CHARACTER, with a KERNING term.
 *
 * ⚠⚠ **The kerning term is what makes this fixture able to distinguish the
 * thing being asserted.** A measure of `length × k` is ADDITIVE, so summing two
 * runs and measuring the whole string give the same answer and a test built on
 * it cannot tell the two apart — the "a control is only as good as what it can
 * see" trap, in arithmetic. With `−2` per join, `measure("ab") = 18` while
 * `measure("a") + measure("b") = 20`, so `measureRuns`'s single-run shortcut is
 * observable and a regression that split it would fail here.
 *
 * ⚠ Per-character rather than flat, so words of different lengths wrap at
 * different points and the parity corpus below exercises real break decisions.
 */
const W: Record<string, number> = { i: 4, l: 4, m: 16, w: 16 };
function measureStr(s: string): number {
  if (!s.length) return 0;
  let w = 0;
  for (const c of s) w += W[c] ?? 10;
  return w - (s.length - 1) * 2;
}
const measure = (s: string, st: ResolvedTextStyle): number =>
  measureStr(s) * (st.fontSize / 12) * (st.bold ? 1.1 : 1);

/** `wrapText` only ever calls `measureText(s).width`. */
const ctx = {
  measureText: (s: string) => ({ width: measureStr(s) }),
} as unknown as CanvasRenderingContext2D;

/* ── the migration, which is the backward-compatibility story ─────────────── */

test("⚠⚠ MIGRATION — a box with NO `spans` reads as ONE run at the box style", () => {
  const box = legacy();
  const runs = resolvedRunsOf(box);
  assert.equal(runs.length, 1, "a legacy box is one run, not zero and not per-word");
  assert.equal(runs[0].text, "Hello world");
  assert.deepEqual(runs[0].style, {
    fontFamily: "Helvetica", fontSize: 12, textColor: "#112233",
    bold: false, italic: false, underline: false, strike: false,
  });
  // No load-time rewrite: the markup itself is untouched.
  assert.equal(box.spans, undefined);
});

test("⚠ an EMPTY spans array is the same as an absent one — a saved file may carry either", () => {
  assert.deepEqual(spansOf(legacy({ spans: [] })), [{ text: "Hello world" }]);
});

test("⚠⚠ THE INVARIANT — `spansOf` always concatenates to `content`, in every shape", () => {
  const cases: SpanBox[] = [
    legacy(),
    legacy({ spans: [{ text: "Hello" }, { text: " world", bold: true }] }),
    // Short of the content: a span-unaware writer appended text.
    legacy({ content: "Hello world!!", spans: [{ text: "Hello", bold: true }] }),
    // Overruns the content: a span-unaware writer deleted text.
    legacy({ content: "Hel", spans: [{ text: "Hello" }, { text: " world", italic: true }] }),
    legacy({ content: "", spans: [{ text: "gone", bold: true }] }),
  ];
  for (const box of cases) {
    assert.equal(
      spansOf(box).map((s) => s.text).join(""),
      box.content,
      `spans do not reconstruct the content for ${JSON.stringify(box.spans)}`,
    );
  }
});

test("⚠⚠ `content` WINS — a span-unaware rewrite changes the TEXT and only degrades the STYLE", () => {
  // Find & Replace, the spell-check dialog and every other `.content` writer in
  // the product is span-unaware on purpose (see the module header). The failure
  // mode they must never produce is a replaced word still RENDERING as the word
  // it replaced.
  const before = legacy({ content: "red car", spans: [{ text: "red", bold: true }, { text: " car" }] });
  const after = { ...before, content: "blue car" };
  assert.equal(runsText(resolvedRunsOf(after)), "blue car", "the new text is not what renders");
  // ⚠ The bold run kept its LENGTH (3) and so now covers "blu" — degraded onto
  // the wrong characters, which is the documented cost, and NOT lost. The tail
  // the old runs did not reach takes the box style.
  assert.deepEqual(compactSpans(after)!.map((s) => [s.text, s.bold ?? false]),
    [["blu", true], ["e car", false]]);
});

test("⚠ a run inherits every field it does not name, so a BOX control still reaches it", () => {
  const box = legacy({ spans: [{ text: "Hello world", bold: true }] });
  const st = resolvedRunsOf(box)[0].style;
  assert.equal(st.bold, true, "the run's own field");
  assert.equal(st.fontFamily, "Helvetica", "inherited");
  assert.equal(st.textColor, "#112233", "inherited");
  // Change the box's family and the run follows it.
  assert.equal(resolvedRunsOf({ ...box, fontFamily: "Courier" })[0].style.fontFamily, "Courier");
});

test("⚠ `strike` is run-only — there is no box-level source, so it defaults off", () => {
  assert.equal(resolveSpanStyle(legacy()).strike, false);
  assert.equal(resolveSpanStyle(legacy(), { text: "x", strike: true }).strike, true);
});

/* ── the wrap, pinned against the wrapper it replaced ─────────────────────── */

/**
 * ⚠ Chosen to exercise every branch `wrapText` has: a break, a word too long to
 * break, leading and trailing spaces, a double space, an explicit newline, a
 * deliberately blank paragraph, and an empty string.
 */
const CORPUS = [
  "",
  "word",
  "Hello world",
  "the quick brown fox jumps over the lazy dog",
  "  leading spaces",
  "trailing spaces  ",
  "a  double  space",
  "one\ntwo",
  "one\n\ntwo",
  "\n\n",
  "supercalifragilisticexpialidocious fits nowhere",
  "mmmm wwww iiii llll",
];

test("⚠⚠⚠ WRAP PARITY — `wrapSpans` over ONE run is `wrapText`, line for line", () => {
  let breaks = 0;
  for (const content of CORPUS) {
    for (const maxWidth of [1, 20, 45, 80, 140, 1000]) {
      const expected = wrapText(ctx, content, maxWidth);
      const got = wrapSpans(resolvedRunsOf(legacy({ content })), measure, maxWidth)
        .map((l) => runsText(l.runs));
      assert.deepEqual(got, expected, `${JSON.stringify(content)} @ ${maxWidth}`);
      if (expected.length > content.split("\n").length) breaks++;
    }
  }
  // ⚠ Anti-vacuity: assert the POPULATION, not the absence of failures. A corpus
  // that never wrapped would pass this test while measuring nothing about
  // wrapping at all.
  assert.ok(breaks >= 10, `only ${breaks} of the cases actually wrapped — the corpus is not exercising a break`);
});

test("⚠⚠ a single run is measured as ONE string — kerning is not lost to run splitting", () => {
  const st = resolveSpanStyle(legacy());
  const one: StyledRun[] = [{ text: "ab", style: st }];
  const two: StyledRun[] = [{ text: "a", style: st }, { text: "b", style: { ...st, bold: true } }];
  assert.equal(measureRuns(one, measure), measure("ab", st));
  assert.notEqual(measureRuns(two, measure), measure("ab", st), "the fixture cannot see the difference");
});

test("⚠ a run boundary INSIDE a word does not create a break there", () => {
  // The runs split "brown" down the middle; the wrap must still treat it as one
  // word. A wrapper that broke at run boundaries would pass every uniform test.
  const box = legacy({
    content: "the quick brown fox",
    spans: [{ text: "the quick bro" }, { text: "wn fox", bold: true }],
  });
  const lines = wrapSpans(resolvedRunsOf(box), measure, 80).map((l) => runsText(l.runs));
  assert.ok(lines.every((l) => !l.endsWith("bro")), `broke mid-word: ${JSON.stringify(lines)}`);
  assert.equal(lines.join(" ").replace(/\s+/g, " ").trim(), "the quick brown fox");
});

test("⚠ a line's font size is its TALLEST run's", () => {
  const box = legacy({ content: "ab", spans: [{ text: "a" }, { text: "b", fontSize: 30 }] });
  const [line] = wrapSpans(resolvedRunsOf(box), measure, 1000);
  assert.equal(lineFontSize(line, 12), 30);
  assert.equal(lineFontSize({ runs: [] }, 12), 12, "a blank line falls back to the box");
});

/* ── slicing and editing, the primitives §24.0's panel needs ──────────────── */

test("⚠ `sliceRuns` cuts on characters and merges neighbours that draw alike", () => {
  const box = legacy({ content: "abcdef", spans: [{ text: "abc" }, { text: "def" }] });
  const runs = resolvedRunsOf(box);
  assert.equal(runsText(sliceRuns(runs, 1, 5)), "bcde");
  // Both runs resolve identically, so the slice is ONE run, not two.
  assert.equal(sliceRuns(runs, 1, 5).length, 1);
  assert.equal(sliceRuns(runs, 0, 0).length, 0);
});

test("⚠⚠ `applySpanStyle` splits at the range, and `undefined` CLEARS rather than sets", () => {
  const box = legacy({ content: "one two three" });
  const bolded = applySpanStyle(box, 4, 7, { bold: true })!;
  assert.deepEqual(bolded.map((s) => [s.text, s.bold ?? null]), [["one ", null], ["two", true], [" three", null]]);
  // Clearing it again collapses back to a uniform box, which carries NO overlay.
  assert.equal(applySpanStyle({ ...box, spans: bolded }, 4, 7, { bold: undefined }), undefined);
});

test("⚠ a uniform overlay is dropped — a box nobody styled per-run gains no key", () => {
  assert.equal(compactSpans(legacy()), undefined);
  assert.equal(compactSpans(legacy({ spans: [{ text: "Hello" }, { text: " world" }] })), undefined);
  assert.ok(compactSpans(legacy({ spans: [{ text: "Hello", bold: true }, { text: " world" }] })));
  // A run that merely RESTATES the box style is uniform too.
  assert.equal(compactSpans(legacy({ spans: [{ text: "Hello", bold: false }, { text: " world" }] })), undefined);
});

test("⚠⚠ a BOX-level control clears the run overrides it would otherwise be shadowed by", () => {
  const box = legacy({
    content: "one two",
    spans: [{ text: "one", bold: true, textColor: "#ff0000" }, { text: " two" }],
  });
  // Pressing the box's Bold: the run's own `bold` goes, its COLOUR survives.
  const next = clearBoxOwnedOverrides({ ...box, bold: true }, { bold: true })!;
  assert.deepEqual(next.map((s) => [s.text, s.bold ?? null, s.textColor ?? null]),
    [["one", null, "#ff0000"], [" two", null, null]]);
  // A patch naming no text field leaves the typography alone.
  assert.deepEqual(clearBoxOwnedOverrides(box, { strokeWidth: 3 }), box.spans);
  // And a box with no overlay is untouched either way.
  assert.equal(clearBoxOwnedOverrides(legacy(), { bold: true }), undefined);
});

/* ── the sidecar, which must never be trusted ─────────────────────────────── */

test("⚠⚠ `parseSpans` degrades to NO overlay on anything it cannot trust", () => {
  for (const bad of ["", "not json", "{}", "[]", "null", "[1,2,3]", '[{"noText":1}]', "[{\"text\":5}]"]) {
    assert.equal(parseSpans(bad, "abc"), undefined, `accepted ${bad}`);
  }
  assert.equal(parseSpans(null, "abc"), undefined);
  // Unknown keys are dropped; known ones survive; the CONTENT still wins.
  assert.deepEqual(
    parseSpans('[{"text":"ab","bold":true,"wat":9},{"text":"cdef","fontSize":-1}]', "abc"),
    [{ text: "ab", bold: true }, { text: "c" }],
  );
});

test("⚠ `serializeSpans` writes nothing for a box with nothing to say", () => {
  assert.equal(serializeSpans(undefined), "");
  assert.equal(serializeSpans([{ text: "all of it" }]), "");
  const spans: TextSpan[] = [{ text: "a", bold: true }, { text: "b" }];
  assert.deepEqual(parseSpans(serializeSpans(spans), "ab"), spans, "a round trip lost something");
});

test("⚠ `normalizeSpans` never invents characters and never drops them", () => {
  assert.deepEqual(normalizeSpans([], "abc"), [{ text: "abc" }]);
  assert.deepEqual(normalizeSpans([{ text: "" }, { text: "ab", bold: true }], "abc"),
    [{ text: "ab", bold: true }, { text: "c" }]);
});
