# Do our tools behave like Bluebeam's?

**Short answer: yes — and as of 2026-08-04 all five measured divergences are
CLOSED.** This file now records what they were and how each was resolved, because
the fixture that measured them is not in this repo and the findings would
otherwise be unreadable.

This file is a synthesis, not a new measurement. Every number below was measured
from `public/BB_test.pdf` — a real Revu-authored file — by a test that still
lives in the tree and names it. **That fixture is gitignored**, so none of those
tests run in a fresh clone or in CI; they SKIP, with a reason naming the file
(`engine/testing/fixtures.ts`), and `fixtures.test.ts` prints a banner saying
what did not run. This document exists so the findings are readable without it.

## ✅ 2026-08-05 — the parity suite ran green OFF the owner's machine, for the first time

The fixture was supplied to a cloud session and dropped at `public/BB_test.pdf`
(still gitignored — nothing about the repo changed). Result:

- **`npm test`: 2237 tests, 0 fail.** Skips fell from 159 to 34, and all 34 that
  remain are waiting on the other two fixtures. **Every BB_test-gated test ran,
  and every one passed** — 310 of them across 32 files.
- That includes the work done in this branch that could not be checked here when
  it was written: the dimension-terminator sizing, the `/Measure` label
  attributes, the private `/Amed*` model keys, and the arrowhead / cloud / text-
  inset constants this file's table is about.

⚠ **Why this matters more than a green tick.** Until now every parity number in
this document had been verified in exactly one place — one laptop, by one
process. There is no CI in this repo. A constant that had quietly become wrong,
or a test that only passed because of something local, would have looked
identical from outside. It is now confirmed independently.

### ⚠⚠ The fixture's `/Producer` says `pdf-lib` — and the oracle is still sound

Worth knowing before someone finds it and draws the alarming conclusion. The
file's container has been re-saved by pdf-lib at some point (`/Creator` is still
`Bluebeam Revu x64`), which raises a fair question: if it went through OUR
exporter, then "measured from Revu" would really be measuring our own output, and
every match in the table below would be circular.

It did not. Checked directly on the 76 annotation dictionaries:

| check | result |
|---|---|
| `/Amed*` private keys (ours) | **0** |
| the string `amalgative` anywhere in the bytes | **0** |
| the string `Bluebeam` | 38 |
| Revu's own private keys | 16 distinct — `/SlopeType`, `/PitchRun`, `/GroupNesting`, `/MeasurementTypes`, `/BBMeasure`, `/CountStyle`, `/Sequence`, `/RiseDrop`, `/DepthUnit`, `/AlignOnSegment`, `/Curves`, `/Shape`, `/Angle1`, `/Angle2`, `/StampPageRotationApplied`, `/SetOpacityFromStampFile` |
| markup count | **76** — the number `version/repo.test.ts` has always claimed |

So the annotation dictionaries are untouched Revu output; only the file shell was
rewritten. The subtype census, for the record: 23 `/FreeText`, 17 `/Polygon`,
15 `/Line`, 8 `/Circle`, 3 `/Square`, 3 `/PolyLine`, 2 `/Stamp`, 2 `/Ink`,
2 `/Popup`, 1 `/Text`.

## ⚠ 2026-08-05 — the SECOND fixture arrived, and it is not the measured one

A 32-page excerpt of the bid set was supplied. It is a real, genuinely-authored
drawing set, and it is **not** the document `FHES`'s constants were measured
from: 32 pages against 86, 225 `/Link` annotations against 515, 8 signature
fields against 12, no page labels at all.

Seventeen tests went red, and **not one of them was a defect.** That is the same
condition the `ENOENT` work removed, in a new form: a suite with seventeen
unexplained reds cannot show you the eighteenth.

**So a fixture is now checked for IDENTITY, not just presence.** `FIXTURES`
declares the page count its numbers were measured from, and `wrongFixture()`
makes a mismatched file SKIP with a reason naming both counts — never pass,
because those constants say nothing about a different document.

⚠ The constants were NOT re-measured against the excerpt. They are the evidence;
re-pointing them at whatever file is present is how a test stops being able to
fail.

### ✅ What the excerpt DOES buy

The measured tests skip, so file-independent ones were written beside them —
asserting the shape of a correct read rather than the numbers of one document:

- **signatures** — nothing is ever reported `valid` (no cryptography exists);
  each field is read individually rather than collapsed onto the first;
  `bytesAfter` is `file length − covered range`, arithmetic rather than a guess.
- **links** — every `/Link` is either followed or REPORTED with a reason, none
  silently dropped; no imported link jumps outside the document.
- **preflight** — no `/Type0` font whose descendant carries a `FontFile` is
  reported unembedded, checked against the file's own font dictionaries rather
  than against a list of names.

⚠⚠ **And the excerpt found something the original could not.** Extracting a page
range from a signed PDF strips the signature VALUES and leaves the field widgets:
all eight of its fields are unsigned, with no `/ByteRange`. That is a shape a
real user reaches by splitting a signed set, and the dangerous failure is a
reader treating a hollow widget as a signature. It does not — each reports
`unsupported`, which is what §H6.4 requires when what a signature covers cannot
be established. Now pinned.

### ⚠ What it did NOT settle

- **Dashed borders — still unmeasurable.** Independently confirmed twice: a raw
  scan of all 76 annotations found no `/BS /D` and no dash array, and
  `dashRevu.test.ts` now RUNS and asserts the same thing rather than skipping. It
  needs a different fixture, not this one.
- **XFDF R2.** `tools/xfdf-probe/` needs an **XFDF export** from Revu
  (File ▸ Export ▸ Markups to XFDF) — a PDF carries `/AP` streams, which is a
  different mechanism from the `<appearance>` element the rule is about.
- **FHES and the architectural set** are still absent; 34 tests wait on them.

## ⚠ 2026-08-04 — what a PROPERTY SWEEP of our own PDF round trip found

Separate question from the table below, and worth keeping separate: not *"do we
match Revu"* but *"does our own model survive being written to a PDF and read
back"*. Asked with the `tools/bake-audit` oracle — vary one property, round-trip,
compare — over every markup type × every style and meta property.

**Headline: 134 of 261 pairs did not survive.** ⚠⚠ **Do not quote that number
without the three caveats**, or the next session will spend a day chasing rows
that are not defects.

1. **It is NOT "the user loses work on reopen."** `finishOpen` prefers the
   embedded markup JSON, and `.amed` stores the model as JSON, so reopening your
   own document never went through this path. What it costs is the AEC round
   trip that actually happens: out to a consultant, back from another tool,
   re-imported.
2. **Some rows are the probe, not the product.** `groupId` appeared on every
   type; grouping is formed ACROSS markups sharing an id, and a sweep that
   exports one markup at a time has nothing to group. `fillOpacity` did the same
   thing in the XFDF sweep until the sample carried a real fill. Assume more of
   the 134 are like this until each is checked.
3. **Many are legitimately unrepresentable.** Rotation is carried geometrically,
   `noStroke` has a documented import rule (`docs/INVISIBLE_MARKUPS.md`), and
   text run properties belong in `/DA` + `/DS` rather than a private key.

### ✅ TRIAGED 2026-08-04 — the sweep now reports 28, not 134, and all 28 are explained

Re-run after the eighteen private keys landed. **28 of 250 pairs**, in three
categories, none of them now unexamined:

| rows | property | verdict |
|---|---|---|
| 12 | `rotation` (every type) | ⚠ **REAL, and not a one-key fix — see below** |
| 1 | `angle` (ellipse) | ⚠ same thing; an ellipse keeps its rotation here |
| 8 | `noStroke` (open paths) | ✅ **documented deliberate gap** — `docs/INVISIBLE_MARKUPS.md`: a `noStroke` open path with no fill re-imports as a 1 pt stroked shape, stated there rather than left to be discovered |
| 7 | `bold`, `italic`, `underline`, `align`, `fontFamily`, `lineHeight`, `lineStyle` on `text` | ⚠ **REAL, and these DO have a standard home** — `/DA` and `/DS` (rich text). The exporter writes them; the importer does not read them back. A bigger job than a private key, and the right one, because a foreign reader uses those too |

⚠⚠ **Why `rotation` is not the trivial fix it looks like, and it is the same
trap as XFDF conformance item 1.** The obvious move is an `/AmedRotation` key
beside `/AmedDepth`. It would be wrong on its own: the bake writes `/Rect` as
`markupBounds(m)`, which for a rotated shape is the ROTATED bounding box — so a
re-import that restored the angle would rotate an already-enlarged box and get a
different shape. The angle alone is not enough; the UNROTATED geometry has to
travel with it.

That is the identical problem XFDF item 1 hit from the other side, where I
attempted the polygon emission and reverted it because the import could not
reconstruct the box. **Carrying the source geometry in private keys is the
better answer than reconstructing it**, and it would settle both paths at once —
worth knowing before either is attempted again.

**What was fixed: eighteen of them.** The ones that are OURS, have no standard
home, and are one private key away — the device `/AmedStrokeOpacity` already
uses. `depth`, `checked`, `dashScale`, and conformance item 6's fifteen
measurement-label properties.

⚠⚠ **The reason those eighteen and not others: `export/xfdf.ts` was already
carrying every one of them in `amed:`.** The two export paths disagreed about
what is worth preserving, so a takeoff kept its label styling through an XFDF
export and lost it through a save. `depth` is the sharp one — it drives volume
and wall-area takeoff, so losing it lost a QUANTITY rather than a colour, and
`labelComment` is text the user typed.

Guarded by `export/pdfModelKeys.test.ts` (82 pairs, plus `depth` pinned by value
rather than by difference — a round trip returning some *other* number would
satisfy a difference test and still be catastrophic). **The remaining rows are
neither fixed nor dismissed; they are untriaged.**

## Where we match Revu, measured

| Thing | Finding | Test |
|---|---|---|
| Flag annotation | Revu writes `/FreeText` with `/Subj`; we do too — falling back to `/Stamp` had taken a Revu flag out of the Flags workflow on round trip | `revuAnnotDiff` §A1 |
| Count annotation | Revu writes a Count Measurement as `/Polygon`; we wrote `/Stamp` with an inert `/IT` until this was measured | `revuAnnotDiff` §A4 |
| `/Measure` shape | Our top-level keys are a superset of Revu's, same slots, same `NumberFormat` keys, `/D` a two-element array (what produces `4'-5"`) | `measureRevuDiff` |
| Fraction pair | On the linear formats only — a defect this comparison caught | `measureRevuDiff` |
| Decimal sheets | Drop `/F` from the linear formats, as Revu does | `measureRevuDiff` |
| Arrowhead angle | 30° half-angle, exactly Revu's | `arrowHeadRevu` |
| Text line height | Revu's `/DS` is exactly 1.15× font size; ours matches | `richText` |
| Text baseline model | The same expression Revu uses — one constant differs (below) | `textInsetRevu` |
| Subject strings | A markup with no subject exports Revu's own **tool name**, taken from the fixture rather than guessed | `revuSubject` |
| `/RD` on overflow | An overflowing text box grows and `/RD` recovers the authored box, stably across round trips | `textOverflowRD` |

## ✅ Where we USED to differ — all five closed

Ranked by whether it changed a **number** or only an appearance. Each was
recorded as a decision or an open modelling question by the session that measured
it; the owner chose to close all five on 2026-08-04.

### 1. ✅ A Revu Count of 2 imported as 1 — the tally was dropped

The one that costs a quantity. Revu packs several count marks into **one**
annotation and states the tally in `/NumCounts`. The fixture's two Count
Measurements each carry `/NumCounts 2` with six vertices — two marker shapes.
`pdfAnnotImport` takes the centroid of all six and emits **one** count markup, so
**four counts arrive as two**, and neither sits where Revu put it.

**Fixed** by expanding to N markups on import: each mark's own vertex slice is
re-entered through `markupFromAnnot`, so the centroid, the canonical mapping and
the count style all come from the one path that already knows how to build a
count. Ids follow the multi-quad Highlight's `#n` convention so re-saving cannot
hand several markups the same `/NM`, and a tally that does not divide the
vertices exactly falls back to the single-markup path rather than inventing
marks. No model change was needed, so the cross-repo consequence never arose.
→ `revuAnnotDiff.test.ts` (needs the fixture), `interopMatrix.test.ts` (does not)

### 2. ✅ Opacity: we wrote `/CA`, Revu does not

Revu writes no annotation `/CA` at all — its opacity lives in the appearance
stream's ExtGState. We write `/CA = strokeOpacity` **and** bake the same alpha
into the AP. pdf.js was measured on real pixels not to double-apply it, but the
standard applies `/CA` to the whole annotation, so a reader that composites both
would show a 0.5 stroke at 0.25. The upside is real too: it is what makes
`strokeOpacity` survive our own annotation round trip.

**Fixed** by dropping `/CA` and carrying the value in a private
`/AmedStrokeOpacity` — the same shape Revu uses for its own `/FillOpacity`. A
foreign reader ignores it, so the double claim is gone; `annotDicts` reads the
private key first and falls back to `/CA` so files saved before the change still
restore their opacity.
→ `opacityRevu.test.ts`

### 3. ✅ Arrowheads were ~2.6× too short

Ours is `max(6, strokeWidth × 3)`; Revu's is `strokeWidth × 7.8`. The floor makes
ours **longer** on a hairline and the multiplier makes it far shorter everywhere
else. The two happen to agree near 1 pt, which is why it never looked obviously
wrong. The half-angle already matched.

**Fixed**: one `arrowHeadLength()` at Revu's ratio, no floor, shared by all six
sites — three in the bake and three on the canvas, which had carried three
DIFFERENT floors, so what you saw was never quite what was written.
→ `arrowHeadRevu.test.ts`

### 4. ✅ Revision clouds were ~10% wider

Revu's bump pitch is ~14.6 pt, measured from its own appearance streams; ours is
about 10% wider. Recorded as a decision rather than a defect.

**Fixed**: `cloudRadius` derives from `REVU_CLOUD_PITCH`, and the `dashScale`
floor moved with the nominal so it still engages where it always did.
→ `cloudRevu.test.ts`

### 5. ✅ Text sat 0.072 × font size lower

We drop the baseline by a round em; Revu drops it by the font's real ascent +
descent (0.928 for Helvetica). 0.86 pt at 12 pt, 1.30 pt at 18 pt — systematic,
sub-point, and the closest match of any convention measured.

**Fixed** in the BAKE: `REVU_BASELINE_DROP_EM = 0.928`. ⚠ Not on the canvas —
`MarkupRenderer` draws with `textBaseline = "top"`, so it takes its baseline from
the browser's font metrics rather than from a constant. Whether the two agree is
the `tools/bake-audit` question and this change does not claim to have answered
it.
→ `textInsetRevu.test.ts`

## ✅ 2026-08-05 — Revu's DIMENSION geometry, measured

`dimRevuGeometry.test.ts` reads the dimension annotations' own appearance
streams. Four terminators, and the split is the finding:

| thing | Revu | ours before | now |
|---|---|---|---|
| `/ClosedArrow` head | 7.8 × width, 30° half-angle | same | ✅ unchanged, re-confirmed on dimensions |
| `/Slash` half-length | `head × tan30° × √2` = 0.8165 × head | 0.7 × head | ✅ **fixed — was 14 % short** |
| witness-line overshoot | 2.0 pt at W 1 | canvas 4 SCREEN PX, bake **none** | ✅ one canonical constant, both paths |
| perpendicular tick | **not present in the fixture** | 0.7 × head | ❌ still borrowed |
| dot | **not present in the fixture** | 0.4 × head | ❌ still borrowed |

⚠ The slash ratio is DERIVED, not fitted: its per-axis extent is exactly the
arrowhead's half-width, so it scales with stroke width by construction — which
is why it needed no assumption and the overshoot did.

⚠ The overshoot is measured at ONE stroke width. "2 × W" versus "2 pt fixed" is
an inference recorded where the next reader will hit it; the two are identical
at W 1, which is the only width the fixture has.

## ⚠ What could not be measured at all

**Dimension ticks and dots.** The fixture's dimensions use `/ClosedArrow` and
`/Slash` only — there is no perpendicular tick and no dot anywhere in it — so
`DIM_TICK_RATIO` (0.7) and `DIM_DOT_RATIO` (0.4) remain borrowed from our own
canvas code rather than measured. Needs a Revu dimension with tick or dot ends.

**Dashed borders.** Not one annotation border in the fixture is dashed, so
Revu's dash convention cannot be measured from it. Three raw-grep false positives
are pinned in `dashRevu.test.ts` so nobody chases them again. This needs a
different fixture — a Revu file with dashed markups in it.

## What runs anywhere

`interopMatrix.test.ts` and `report.ts` in this directory check the other half of
the question — that what we write is well-formed and legible to an independent
parser (pdf.js), for all 21 markup types. That says nothing about Revu's choices;
see `README.md`.

## If you can supply the fixture

Putting `BB_test.pdf` at `public/BB_test.pdf` turns 32 test files from skipped
into evidence — done on 2026-08-05, see the top of this file. `.gitignore` keeps
it out of commits, so there is nothing to undo afterwards.

Still wanted:

- **a Revu file containing dashed markups** — the one convention this fixture
  cannot measure at all;
- **an XFDF export** (File ▸ Export ▸ Markups to XFDF) for `tools/xfdf-probe/`,
  which settles conformance rule R2;
- `FHES_Bid_Set_Drawings.pdf` and the architectural set, for the remaining 34.
