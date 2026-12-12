# Will our markups work in other PDF software?

```bash
node --import tsx --import ./scripts/test-hooks.mjs tools/interop-audit/report.ts
```

Prints what every markup type becomes in a saved PDF, and confirms an
independent parser (pdf.js) sees all of them. The assertions behind it live in
`src/engine/export/interopMatrix.test.ts` and run in `npm test`; this is the
readable table.

⚠ **2026-09-07: this report runs in `npm test` too**, via `npm run audit:tools`.
It fails only when the audit **has no subject** — a markup type that emitted no
annotation, or a reader that came back with nothing. It does not fail on which
`/Subtype` or `/IT` a type maps to; printing those for a human to judge is the
whole point of the file.
⚠ The headline line used to read *"all seen by pdf.js"* **unconditionally** — it
printed both counts and then asserted in prose that they agreed, whatever they
were. It now says which types emitted nothing, and exits non-zero.

## The answer, in one table

21 markup types → 21 annotations, all seen by pdf.js:

| markup | `/Subtype` | `/IT` | how a foreign reader treats it |
|---|---|---|---|
| rectangle, region highlight | `Square` | — | native |
| text highlight | `Highlight` | — | native text markup, with `/QuadPoints` |
| ellipse | `Circle` | — | native |
| line, arrow | `Line` | — | native, `/LE` line endings |
| polyline | `PolyLine` | — | native |
| polygon | `Polygon` | — | native |
| pen | `Ink` | — | native |
| text | `FreeText` | — | native |
| callout | `FreeText` | `FreeTextCallout` | native |
| note | `Text` | — | native sticky note |
| flag | `FreeText` | — | **measured from Revu** (§A1) |
| count | `Polygon` | `PolygonCount` | **measured from Revu** (§A4) |
| length, lengthdim | `Line` | `LineDimension` | dimension |
| polylength | `PolyLine` | `PolyLineDimension` | dimension |
| area | `Polygon` | `PolygonDimension` | dimension |
| arc, symbol, image, redaction | `Stamp` | — | drawn from the `/AP` |

Every subtype is an ISO 32000-2 §12.5.6 standard one, so a conforming reader
knows what it is looking at. `/Stamp` is the standard "here is an appearance,
render it" escape hatch for the four types the format has no equivalent for —
they draw correctly but are not editable AS GEOMETRY elsewhere.

Every annotation also carries `/AP` (so it draws), `/NM` (so a markup that goes
out for review and comes back merges instead of duplicating), `/Subj` (so a
takeoff stays grouped by trade), and a non-degenerate `/Rect` (so it can be
clicked). `hidden` and `locked` go out as `/F` flag bits, not private keys.

**`/Measure` is written only on a CALIBRATED document.** An uncalibrated sheet
has no real-world scale, and an intent with a made-up dictionary is the "reader
confidently displays a wrong number" state — worse on a takeoff than no claim.
The matrix above is uncalibrated, which is why its `/Measure` column is empty;
`interopMatrix.test.ts` covers the calibrated case separately.

## ⚠⚠ What this does NOT establish: parity with Bluebeam — see PARITY.md

Well-formed is not the same as *the same as Revu's*. That question is answered by
**32 test files** that read `public/BB_test.pdf` — a real Revu-authored file —
and compare key by key: arrowhead length and angle, `/BS` dash arrays, `/CA`
opacity, the `/Measure` slot keys and their fraction pairs, `/RD` text insets,
subject strings, cloud scallops.

**That fixture is gitignored and exists only on the owner's machine** (HANDOFF
trap 2 calls it "the file this document calls its most valuable asset"), so those
tests cannot run in a fresh clone or in CI. Two of the mappings above were
measured from it and are the reason they look unusual: a Count is a `/Polygon`
(not a `/Stamp`), and a Flag is a `/FreeText`. Both were wrong before someone
compared against the real thing.

So: this audit proves the output is legible to any conforming reader. It cannot
prove it matches Revu's choices, and it does not try to.

> ⚠ **The count was 46 and 46 was never measured.** It is 32: the files that
> import `BB_TEST` from `engine/testing/fixtures.ts` and open it. Another 16
> mention `public/BB_test.pdf` in a doc comment — citing where a constant was
> measured — and read nothing. A number that counts prose as evidence overstates
> exactly the thing this section is warning you not to overstate. If it drifts
> again: `grep -rl BB_TEST src --include=*.test.ts | wc -l`.

**[PARITY.md](PARITY.md) synthesises what those 32 files DID establish**, so the
findings are readable without the fixture: ten measured matches, five measured
divergences (one of which loses a takeoff quantity on import), and one convention
the fixture cannot measure at all.

## ✅ One question it surfaced, since answered

**A text-selection highlight used to export as `/Square`, not `/Highlight`.**
`subtypeFor` maps every highlight to `/Square` — right for the dragged-box mode,
and commented as such. But `commitTextHighlight` creates highlights from a text
selection, and those carry `anchorX`/`anchorY`/`maxWidth`: the model already
knows which kind it is holding. ISO 32000-2 §12.5.6.10 defines `/Highlight` +
`/QuadPoints` for exactly this, and it is what Acrobat's and Revu's own
text-highlight tools write. Ours draws in the right place but is not a text
markup there.

**Changed 2026-08-04 on the owner's decision.** A text-anchored highlight now
exports as `/Highlight` with `/QuadPoints`; a dragged region box stays a
`/Square`. The importer already read `/Highlight` — it splits multi-quad ones
into a markup per line — so the round trip needed nothing new.
