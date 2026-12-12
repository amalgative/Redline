import test from "node:test";
import assert from "node:assert/strict";
import { tokenize, operations } from "./contentTokens.ts";
import { redactPage, type FormSource, type PageRedactionInput, type PageRedactionResult } from "./redactPage.ts";
import type { FontMetrics } from "./fontMetrics.ts";
import type { XObjectKind } from "./removeImages.ts";
import type { AnnotDescriptor } from "./removeAnnots.ts";
import type { Rect } from "./removeText.ts";

/**
 * §179 brick 6 — the four removal passes composed over one page.
 *
 * ⚠ The individual passes each have their own suite and this does not repeat
 * them. **What is only testable here is what happens BETWEEN passes**: that each
 * one reads the bytes the one before it produced, and that a page refuses as a
 * unit rather than coming back half done.
 */

/** Fixed-width, so a rectangle's edge lands where the arithmetic says. */
const FIXED: FontMetrics = { widthOf: () => 500, ascent: 1, descent: -0.3, singleByte: true };
const bytes = (s: string) => new TextEncoder().encode(s);
const text = (b: Uint8Array) => new TextDecoder().decode(b);

function run(stream: string, rects: Rect[], over: Partial<PageRedactionInput> = {}): PageRedactionResult {
  return redactPage({
    content: bytes(stream),
    rects,
    lookupFont: () => ({ ok: true as const, metrics: FIXED }),
    kindOf: (n: string): XObjectKind => (n.startsWith("Fm") ? "form" : "image"),
    annots: [],
    ...over,
  });
}
const okOf = (r: PageRedactionResult) => {
  assert.equal(r.ok, true, `refused: ${JSON.stringify((r as { refusals?: unknown }).refusals)}`);
  return r as Extract<PageRedactionResult, { ok: true }>;
};
const noOf = (r: PageRedactionResult) => {
  assert.equal(r.ok, false, "expected a refusal");
  return (r as Extract<PageRedactionResult, { ok: false }>).refusals;
};

/*
 * At 10pt with a 0.5em font every glyph is 5pt wide. The text runs x=100..130
 * at y=200; the line runs x=100..300 at y=200. **One mark meets both.**
 */
const TEXT_AND_INK =
  "BT /F1 10 Tf 100 200 Td (ABCDEF) Tj ET\n" +
  "100 200 m 300 200 l S\n";

/* ── the integration hazard ──────────────────────────────────────────────── */

test("⚠⚠⚠ EACH PASS RE-TOKENIZES — a page with BOTH text and vector ink under one mark", () => {
  /*
   * ⚠⚠ **THE ONE THING ONLY THIS MODULE CAN GET WRONG.** A token holds a SPAN
   * into the bytes it was read from, and `emit` re-slices those bytes. So the
   * operations from the original stream describe offsets that stop being true
   * the moment the text pass rewrites it. Handing the same `ops` to the path
   * pass slices the NEW bytes at the OLD offsets — it does not throw and it does
   * not refuse, it emits a confidently-built stream cut in the wrong places.
   *
   * ⚠ A page with only one kind of ink cannot detect this, because the second
   * pass then has nothing to rewrite and re-emits verbatim whatever it was
   * given. That is why this fixture carries both.
   *
   * ⚠⚠ **IF YOU MUTATE THIS, READ THE LOG WITH `grep -a`.** The mutation makes
   * the module emit a CORRUPT content stream, which lands in the failure message
   * as raw bytes — so `node --test`'s output is classified as **binary**, and
   * plain `grep` then prints **nothing at all** rather than an error. Measured:
   * this mutation kills four tests, and the first harness that ran it reported
   * "no summary" and was nearly recorded as a survival. *The instrument around
   * the measurement lied, in the same family as reading an exit code through a
   * pipe.*
   */
  const r = okOf(run(TEXT_AND_INK, [{ x0: 110, y0: 190, x1: 120, y1: 210 }]));
  const out = text(r.content);

  /* The output must still be a well-formed content stream. */
  assert.doesNotThrow(() => operations(tokenize(r.content)), "the composed output must still tokenize");

  /* Both passes did work. */
  assert.equal(r.counts.glyphsRemoved, 2, "C and D sit under the mark");
  assert.ok(r.counts.segmentsClipped >= 1, "the line crosses the mark and must be clipped");

  /* The text pass's own output survived the path pass intact. */
  assert.ok(out.includes("<4142>"), `AB must survive the path pass as the text pass wrote it: ${out}`);
  assert.ok(out.includes("<4546>"), `EF must survive the path pass: ${out}`);

  /* And the path pass's output is coherent rather than sliced at stale offsets. */
  assert.ok(!/[^0-9.]m\s+[0-9.]*\s*$/.test(out), "no truncated path operator");
  assert.ok(out.includes(" S") || out.includes("\nS"), `the stroke must still be painted: ${out}`);
});

test("⚠ every pass's output is a stream the NEXT pass can tokenize", () => {
  /* ⚠ A weaker but independent check on the same property: whatever comes out
     round-trips through the tokenizer, which a stale-offset slice generally
     will not. */
  const r = okOf(run(TEXT_AND_INK + "q 50 0 0 50 400 400 cm /Im0 Do Q\n", [{ x0: 110, y0: 190, x1: 120, y1: 210 }]));
  const ops = operations(tokenize(r.content));
  assert.ok(ops.length > 0);
  assert.ok(text(r.content).includes("/Im0 Do"), "an image nowhere near the mark must survive all three passes");
});

test("a page with no mark on it comes back BYTE-IDENTICAL through all four passes", () => {
  /* ⚠ Rule 3 — every byte rewritten is a byte that must be re-proved. Three
     passes that each "helpfully" reserialised would break this and nothing
     else would notice. */
  const src = bytes(TEXT_AND_INK);
  const r = okOf(run(TEXT_AND_INK, [{ x0: 0, y0: 0, x1: 1, y1: 1 }]));
  assert.deepEqual([...r.content], [...src]);
  assert.equal(r.counts.glyphsRemoved, 0);
  assert.equal(r.counts.segmentsClipped, 0);
  assert.equal(r.counts.imagesDropped, 0);
});

/* ── refusing as a unit ──────────────────────────────────────────────────── */

test("⚠⚠ a refusing pass returns NO BYTES — there is no half-redacted success", () => {
  /*
   * ⚠ The page has text that WOULD be removed successfully and a form XObject
   * that refuses. A composition that returned the content it had managed would
   * be the exact failure this feature exists to prevent: a user told their data
   * is gone, about a page that was only partly done.
   */
  const r = run(TEXT_AND_INK + "q 50 0 0 50 100 190 cm /Fm0 Do Q\n", [{ x0: 110, y0: 190, x1: 120, y1: 210 }]);
  const why = noOf(r);
  assert.ok(why.some((x) => x.stage === "images"), `expected an images refusal, got ${JSON.stringify(why)}`);
  assert.equal((r as { content?: unknown }).content, undefined, "a refusal must carry no bytes at all");
});

test("⚠⚠ a walker refusal refuses the page, and names the stage", () => {
  const r = run(TEXT_AND_INK, [{ x0: 110, y0: 190, x1: 120, y1: 210 }], {
    lookupFont: () => ({ ok: false as const, reason: "/F1 is a Type0 font" }),
  });
  const why = noOf(r);
  assert.equal(why[0]?.stage, "walk");
  assert.match(why[0]?.reason ?? "", /Type0/);
});

test("⚠⚠ an ANNOTATION refusal is not hidden behind a successful content pass", () => {
  /*
   * ⚠ The two are independent, so a page whose content redacts cleanly can still
   * be unredactable. If the annotation pass only ran after the content chain
   * succeeded this would still pass — but the case below is the one that shows
   * the ordering is right.
   */
  /* ⚠ An annotation with no usable /Rect. This used to be a covered /Widget;
     the owner ruled on 2026-08-31 that a covered widget is DELETED rather than
     refused (matching Revu), so that trigger no longer exists and the test was
     re-pointed at the refusal that remains rather than deleted. */
  const bad: AnnotDescriptor = { id: 1, subtype: "/Square", rect: null, carriesText: false };
  const why = noOf(run(TEXT_AND_INK, [{ x0: 110, y0: 190, x1: 120, y1: 210 }], { annots: [bad] }));
  assert.ok(why.some((x) => x.stage === "annotations"), `expected an annotations refusal, got ${JSON.stringify(why)}`);
});

test("⚠⚠ BOTH reasons are reported when a page fails for two independent causes", () => {
  /*
   * ⚠ Reporting one at a time makes somebody fix a page, retry, and be refused
   * again for a reason that was already knowable. The content chain stops at its
   * first failure — the later passes need the earlier one's bytes — but the
   * annotation pass is independent and always runs, so its reason can never be
   * hidden behind a content one.
   */
  const bad: AnnotDescriptor = { id: 1, subtype: "/Square", rect: null, carriesText: false };
  const why = noOf(run(TEXT_AND_INK, [{ x0: 110, y0: 190, x1: 120, y1: 210 }], {
    annots: [bad],
    lookupFont: () => ({ ok: false as const, reason: "/F1 is a Type0 font" }),
  }));
  assert.equal(why.length, 2, `expected two reasons, got ${JSON.stringify(why)}`);
  assert.deepEqual(new Set(why.map((x) => x.stage)), new Set(["walk", "annotations"]));
});

/* ── what the caller is told ─────────────────────────────────────────────── */

test("the counts from every pass reach the caller", () => {
  const a: AnnotDescriptor = { id: 1, subtype: "/FreeText", rect: { x0: 100, y0: 190, x1: 130, y1: 210 }, carriesText: true };
  const reply: AnnotDescriptor = { id: 2, subtype: "/FreeText", rect: { x0: 900, y0: 900, x1: 910, y1: 910 }, carriesText: true, inReplyTo: 1 };
  const r = okOf(run(TEXT_AND_INK + "q 50 0 0 50 100 190 cm /Im0 Do Q\n", [{ x0: 110, y0: 190, x1: 120, y1: 210 }], { annots: [a, reply] }));
  assert.equal(r.counts.glyphsRemoved, 2);
  assert.ok(r.counts.segmentsClipped >= 1);
  assert.equal(r.counts.imagesDropped, 1);
  assert.equal(r.counts.annotsRemoved, 2, "the comment and its disjoint reply");
  assert.equal(r.counts.annotTextRemoved, 2);
  assert.equal(r.counts.repliesFollowed, 1);
  assert.deepEqual(r.annotsRemoved, [1, 2]);
});

test("⚠⚠ the inline-image confidence tally is PASSED THROUGH, not swallowed", () => {
  /*
   * ⚠ `contentTokens` says in as many words that whoever wires Apply Redactions
   * decides what to do about a `scanned` extent, "which is why it is reported
   * rather than swallowed". This module is not that caller — so the one thing it
   * must not do is drop the number on the way past. Step 5b is where the
   * decision lives, and it cannot make it if this is missing.
   */
  const r = okOf(run(TEXT_AND_INK, [{ x0: 0, y0: 0, x1: 1, y1: 1 }]));
  assert.ok(r.inlineImages, "the tally must be present on every success");
  assert.equal(typeof r.inlineImages.exact, "number");
  assert.equal(typeof r.inlineImages.scanned, "number");
  assert.equal(typeof r.inlineImages.unterminated, "number");
});

test("dangling references and unresolved cross-page replies reach the caller", () => {
  const parent: AnnotDescriptor = { id: 1, subtype: "/Text", rect: { x0: 900, y0: 900, x1: 910, y1: 910 }, carriesText: true, popup: 2 };
  const popup: AnnotDescriptor = { id: 2, subtype: "/Popup", rect: { x0: 100, y0: 190, x1: 130, y1: 210 }, carriesText: false };
  const orphan: AnnotDescriptor = { id: 3, subtype: "/FreeText", rect: { x0: 800, y0: 800, x1: 810, y1: 810 }, carriesText: true, replyTargetUnresolved: true };
  const r = okOf(run(TEXT_AND_INK, [{ x0: 110, y0: 190, x1: 120, y1: 210 }], { annots: [parent, popup, orphan] }));
  assert.deepEqual(r.annotsRemoved, [2], "the covered popup goes and its parent does not");
  assert.deepEqual([...r.danglingReferences], [1], "the parent still names a removed popup");
  assert.equal(r.unresolvedReplyLinks, 1);
});

test("no marks at all: nothing is removed and nothing refuses", () => {
  const a: AnnotDescriptor = { id: 1, subtype: "/FreeText", rect: { x0: 100, y0: 190, x1: 130, y1: 210 }, carriesText: true };
  const r = okOf(run(TEXT_AND_INK, [], { annots: [a] }));
  assert.deepEqual([...r.content], [...bytes(TEXT_AND_INK)]);
  assert.deepEqual(r.annotsRemoved, []);
  assert.equal(r.counts.annotsRemoved, 0);
});

/* ══ §179 — the FORM XObject descent ═══════════════════════════════════════ */

/**
 * ⚠⚠⚠ **THIS IS THE REFUSAL THAT USED TO END THE PAGE.** `removeImages.ts` met a
 * form under a mark and stopped: keeping it leaves the covered content in the
 * file, dropping it erases whatever the form wraps. Descending is the third
 * answer, and everything below is about it being the RIGHT one rather than
 * merely a different one.
 */

/** A form whose own stream carries text, at a known place in FORM space. */
function formSource(stream: string, over: Partial<FormSource> = {}): FormSource {
  return {
    id: `form:${stream.length}:${Math.random()}`,
    content: bytes(stream),
    bbox: { x0: 0, y0: 0, x1: 100, y1: 100 },
    matrix: [1, 0, 0, 1, 0, 0],
    lookupFont: () => ({ ok: true as const, metrics: FIXED }),
    kindOf: (): XObjectKind => "image",
    ...over,
  };
}

test("⚠⚠⚠ a form under a mark is DESCENDED INTO, not refused", () => {
  const inner = "BT /F1 10 Tf 1 0 0 1 10 10 Tm (SECRET) Tj ET\n";
  const r = okOf(run("q 1 0 0 1 0 0 cm /Fm0 Do Q\n", [{ x0: 0, y0: 0, x1: 100, y1: 100 }], {
    formOf: () => formSource(inner),
  }));
  assert.equal(r.formsRewritten.length, 1, "the form was not rewritten");
  assert.equal(r.formsRewritten[0].name, "Fm0");
  assert.ok(!text(r.formsRewritten[0].content).includes("SECRET"), "the covered word survived inside the form");
});

test("⚠⚠ the page's own `Do` is KEPT — dropping it would erase what the form wraps", () => {
  const r = okOf(run("q /Fm0 Do Q\n", [{ x0: 0, y0: 0, x1: 100, y1: 100 }], {
    formOf: () => formSource("BT /F1 10 Tf 1 0 0 1 10 10 Tm (X) Tj ET\n"),
  }));
  assert.ok(text(r.content).includes("/Fm0 Do"), "the Do was removed and the form now draws nothing");
});

/**
 * ⚠⚠ A form the mark cannot reach must come back BYTE-IDENTICAL. Rewriting a
 * stream that did not need to change is how a redaction touches bytes it has no
 * reason to touch — rule 3 — and it also makes a diff useless.
 */
test("⚠⚠ a form the mark cannot reach is left byte-identical", () => {
  const inner = "BT /F1 10 Tf 1 0 0 1 10 10 Tm (KEEP) Tj ET\n";
  const r = okOf(run("q 1 0 0 1 500 500 cm /Fm0 Do Q\n", [{ x0: 0, y0: 0, x1: 50, y1: 50 }], {
    formOf: () => formSource(inner),
  }));
  const rewritten = r.formsRewritten.find((f) => f.name === "Fm0");
  if (rewritten) assert.equal(text(rewritten.content), inner, "an untouched form was rewritten");
});

/**
 * ⚠⚠⚠ THE HAZARD THAT MADE THIS REFUSE RATHER THAN DESCEND. A form XObject is a
 * SHARED object: rewriting `/Fm0` because one placement is marked would redact
 * the OTHER placement too — content nobody marked, gone, with nothing on screen
 * to say so. Over-redaction is the safe direction and still a wrong answer.
 */
test("⚠⚠⚠ a form drawn TWICE refuses when it cannot be cloned", () => {
  const refusals = noOf(run(
    "q /Fm0 Do Q q 1 0 0 1 300 0 cm /Fm0 Do Q\n",
    [{ x0: 0, y0: 0, x1: 100, y1: 100 }],
    { formOf: () => formSource("BT /F1 10 Tf 1 0 0 1 10 10 Tm (S) Tj ET\n") },
  ));
  /* ⚠ "in more than one PLACE", not "on this page": the same refusal now also
     covers a form drawn once here and once on another page. */
  assert.match(refusals.map((r) => r.reason).join(" "), /drawn in more than one place/);
  assert.match(refusals.map((r) => r.reason).join(" "), /nobody marked/);
});

/**
 * ⚠⚠⚠ **THE SHARED-STREAM HAZARD, SOLVED BY CLONING RATHER THAN REFUSING.** The
 * same `/Fm0` is drawn twice; only the first lies under the mark. The marked one
 * gets its own redacted copy and is repointed at it; the ORIGINAL stream must be
 * left alone, because the second placement is content nobody marked.
 */
test("⚠⚠⚠ a form drawn twice is CLONED for the marked placement, and the original is untouched", () => {
  const cloned: Uint8Array[] = [];
  const r = okOf(run(
    "q /Fm0 Do Q q 1 0 0 1 300 0 cm /Fm0 Do Q\n",
    [{ x0: 0, y0: 0, x1: 100, y1: 100 }],
    {
      formOf: () =>
        formSource("BT /F1 10 Tf 1 0 0 1 10 10 Tm (SHARED) Tj ET\n", {
          cloneAs: (content) => {
            cloned.push(content);
            return "AmedR0";
          },
        }),
    },
  ));
  assert.equal(cloned.length, 1, "exactly the marked placement is cloned");
  assert.ok(!text(cloned[0]).includes("SHARED"), "the clone still carries the covered word");

  const out = text(r.content);
  assert.match(out, /\/AmedR0 Do/, "the marked Do was not repointed at the clone");
  assert.match(out, /\/Fm0 Do/, "the OTHER placement must still draw the original");
  assert.equal(
    r.formsRewritten.length,
    0,
    "the shared ORIGINAL stream was rewritten — the unmarked placement has just been redacted too",
  );
});

test("⚠ with no formOf the page still REFUSES, exactly as it always did", () => {
  const refusals = noOf(run("q /Fm0 Do Q\n", [{ x0: 0, y0: 0, x1: 100, y1: 100 }]));
  assert.match(refusals.map((r) => r.reason).join(" "), /does not descend/);
});

test("⚠ a form this build cannot READ refuses by name", () => {
  const refusals = noOf(run("q /Fm0 Do Q\n", [{ x0: 0, y0: 0, x1: 100, y1: 100 }], { formOf: () => null }));
  assert.match(refusals.map((r) => r.reason).join(" "), /could not read/);
});

/**
 * ⚠⚠ Forms nest, and a malformed file may have one invoke ITSELF. Without a cap
 * that recurses until the stack dies, which a user reads as the application
 * crashing on their document rather than as a refusal.
 */
test("⚠⚠ a form that invokes ITSELF refuses at the depth cap instead of crashing", () => {
  const self: FormSource = formSource("q /Fm0 Do Q\n", {
    kindOf: (): XObjectKind => "form",
    formOf: () => self,
  });
  const refusals = noOf(run("q /Fm0 Do Q\n", [{ x0: 0, y0: 0, x1: 100, y1: 100 }], { formOf: () => self }));
  assert.match(refusals.map((r) => r.reason).join(" "), /nested more than 8 deep/);
});

/**
 * ⚠⚠ A form INSIDE a form. The nested rewrite must come back too — a caller that
 * writes only the outer one ships a page whose inner stream still carries the
 * covered words.
 */
test("⚠⚠ a nested form is rewritten AND reported, not swallowed", () => {
  const innerForm = formSource("BT /F1 10 Tf 1 0 0 1 10 10 Tm (DEEP) Tj ET\n");
  const outer = formSource("q /Fm1 Do Q\n", {
    kindOf: (): XObjectKind => "form",
    formOf: () => innerForm,
  });
  const r = okOf(run("q /Fm0 Do Q\n", [{ x0: 0, y0: 0, x1: 100, y1: 100 }], { formOf: () => outer }));
  const names = r.formsRewritten.map((f) => f.name).sort();
  /*
   * ⚠⚠ ONLY `Fm1`, and that is correct rather than a miss. The OUTER form's own
   * stream is `q /Fm1 Do Q` — nothing in it was covered, so its bytes are
   * unchanged and rewriting it would touch a stream that did not need to change.
   * What must not be swallowed is the NESTED one, where the word actually is.
   */
  assert.deepEqual(names, ["Fm1"], `expected only the changed stream, got ${JSON.stringify(names)}`);
  const deep = r.formsRewritten.find((f) => f.name === "Fm1")!;
  assert.ok(!text(deep.content).includes("DEEP"), "the word inside the NESTED form survived");
});

/**
 * ⚠⚠⚠ THE MARK IS MAPPED INTO FORM SPACE — the whole reason `formSpace.ts`
 * exists. The `cm` places the form 200 points to the right, so a mark at
 * page 200-260 lands at form 0-60 and covers text the form draws at 10.
 * **A build that used the mark unmapped would find nothing there and report a
 * clean redaction over a word that is still in the file.**
 */
test("⚠⚠⚠ the mark is translated into the form's own space", () => {
  const inner = "BT /F1 10 Tf 1 0 0 1 10 10 Tm (MOVED) Tj ET\n";
  const r = okOf(run("q 1 0 0 1 200 0 cm /Fm0 Do Q\n", [{ x0: 200, y0: 0, x1: 260, y1: 60 }], {
    formOf: () => formSource(inner),
  }));
  const f = r.formsRewritten.find((x) => x.name === "Fm0");
  assert.ok(f, "the form was not descended into at all");
  assert.ok(!text(f.content).includes("MOVED"), "the mark was not mapped — the covered word is still there");
});

test("⚠⚠ a mark that only LOOKS like it covers leaves the text alone — with its positive twin", () => {
  /* The same mark, with the form NOT displaced: form space 200-260 is empty. */
  const inner = "BT /F1 10 Tf 1 0 0 1 10 10 Tm (SAFE) Tj ET\n";
  const r = okOf(run("q /Fm0 Do Q\n", [{ x0: 200, y0: 0, x1: 260, y1: 60 }], {
    formOf: () => formSource(inner, { bbox: { x0: 0, y0: 0, x1: 300, y1: 300 } }),
  }));
  /* ⚠ Absent is the RIGHT answer: the mark maps to form space 200-260, the text
     sits at 10, nothing changed, so nothing is reported for rewriting. */
  const f = r.formsRewritten.find((x) => x.name === "Fm0");
  assert.ok(!f || text(f.content).includes("SAFE"), "text outside the mapped mark was removed");

  /*
   * ⚠⚠ **THE POSITIVE TWIN, AND WITHOUT IT THE CHECK ABOVE IS SATISFIED BY A
   * DESCENT THAT NEVER RAN.** "nothing was reported" is exactly what a build
   * that skips the form entirely also produces. The same form, with the mark
   * moved ONTO the text, must report it.
   */
  const covered = okOf(run("q /Fm0 Do Q\n", [{ x0: 0, y0: 0, x1: 60, y1: 60 }], {
    formOf: () => formSource(inner, { bbox: { x0: 0, y0: 0, x1: 300, y1: 300 } }),
  }));
  const hit = covered.formsRewritten.find((x) => x.name === "Fm0");
  assert.ok(hit, "CONTROL: a mark ON the text must reach the form — otherwise the case above proves nothing");
  assert.ok(!text(hit.content).includes("SAFE"), "the covered word survived");
});
