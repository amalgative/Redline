# Can an XFDF `<appearance>` go on anything but `<stamp>`?

```bash
node tools/xfdf-probe/analyze.mjs <a-file-exported-from-revu-or-acrobat>.xfdf
node tools/xfdf-probe/analyze.mjs --self-test     # the scanner, on known answers
```

**This is the only open question blocking `docs/XFDF_CONFORMANCE.md` R2**, and it
needs one thing this container does not have: a file written by Revu.

## Why it matters

R2 says *"every markup exports an `<appearance>` AP stream"*, and four of the
doc's out-of-spec resolutions end with **"…render via AP"**. Secondary sources
put `<appearance>` under `<stamp>` **only**. If they are right, R2 is not
achievable for our Tier A types and those four resolutions rest on a mechanism
that does not exist for the element they name — so the rule needs rewriting, not
implementing.

Nobody here can settle it from the spec text: every attempt to fetch ISO 32000-2
and the XFDF 3.0 specification from this environment returned HTTP 403.

## ⚠ Why a probe and not a hand-written test file

The obvious move is to write a `<square>` with an `<appearance>` and open it in
Revu. But **the encoding is exactly what is uncertain**, so a square that renders
plain would not distinguish *"the element is not allowed there"* from *"I encoded
it wrong"* — and the wrong conclusion is the expensive one, because it would send
someone to rewrite a conformance rule that was fine.

Reading what **Revu itself writes** has no such ambiguity. Whatever it emits is
by definition what the format supports and what its own importer accepts.

## How to run it

1. In Revu, open any drawing with markups on it — a rectangle, a cloud, a
   measurement, a stamp. The more types the better.
2. **File ▸ Export ▸ Markups to XFDF** (or the Markup List's export). Save
   anywhere; the probe never writes.
3. `node tools/xfdf-probe/analyze.mjs <that file>.xfdf`

Acrobat's XFDF export is worth doing too. If the two disagree, that disagreement
is itself the answer about what is safe to rely on.

## What each verdict means

| output | what to do |
|---|---|
| `<appearance>` on `square` / `polyline` / `freetext` | **R2 is achievable as written.** What remains is the engineering note already in the conformance doc: reusing `pdfAnnots.ts`'s builder needs a throwaway `PDFDocument` per export, which makes `exportXfdf` async. |
| `<appearance>` on `stamp` only | **R2 must be rewritten.** Tier C (count / symbol / flag / redaction) can still carry real artwork, which is a genuine win. Tier A cannot, and does not need to: those *are* standard annotation types, so a conforming reader draws them from its own semantics. The four "render via AP" resolutions need a different sentence. |
| none anywhere | **Inconclusive.** Check the exporter's options before concluding anything — it may simply not emit appearances by default. |

The probe also prints the first `<appearance>`'s attributes and the start of its
payload, because *how* it is encoded is the next question either way.

## ⚠⚠ The scanner self-tests before it will answer

`npm test` collects `src/**/*.test.ts` only, so nothing in `tools/` runs in the
suite. A probe whose output will be used to rewrite a spec rule cannot be
unguarded — a scanner bug arrives looking exactly like a finding. So
`analyze.mjs` runs six known-answer cases on every invocation and **refuses to
print a verdict if any of them fail** (exit 3). The count is printed above the
result, so the answer always arrives with its own evidence.

The cases are the ways this could be confidently wrong:

- the plain positive — a direct child attributed to its own element;
- **the regex trap** — an `<appearance>` later in the document is *not* the
  earlier `<square>`'s. A regex like `<square[^>]*>[\s\S]*?<appearance` matches
  across the whole file and reports every element as carrying one; the walker
  uses an explicit stack instead;
- a self-closing `<appearance/>` must not pop its owner and shift the
  attribution of everything after it;
- an appearance nested **deeper** belongs to its immediate parent, not to the
  annotation above it;
- a payload containing angle brackets must not derail the walk — the walker
  skips an appearance's contents rather than parsing them, because an encoded
  PDF stream is not XML;
- the honest negative — no appearances means no carriers, and a separate
  assertion confirms the parse saw the annotation elements at all, so the
  negative cannot pass vacuously.

It has also been run against real output from our own `exportXfdf`: five
annotation elements found, zero appearances, verdict *inconclusive* — which is
correct, since we emit none today. That is what makes this question worth asking.
