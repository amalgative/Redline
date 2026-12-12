# The canvas-vs-bake audit — the tooling, and what it found

**What this is.** The same markup is drawn twice in this app: once on the canvas
(`engine/render/MarkupRenderer.ts`) and once baked into the PDF
(`engine/export/exportPdf.ts`). Any property one path reads and the other does
not is a silent divergence — it looks right on screen and is wrong in the file,
or the reverse. That family has now paid out five times (polygon fill, baked
text `align`/`vAlign`/wrapping/`underline`, the callout's own copy of the same
defect, revision-cloud scallops, the flatten guard).

**The oracle.** Draw/bake the same markup twice, varying exactly one property.
An identical result means that path did not read the property. This is the tell
that found the text bug, generalised to every type × every style property.

⚠⚠ **AND IT IS STRUCTURALLY BLIND TO THE OTHER HALF OF THE FAMILY.** This oracle
finds a property one path does not READ. It cannot find one that BOTH paths read
and then compute differently — vary the property and both outputs move, so the
probe is satisfied. That second kind has now paid out four times:

| | |
|---|---|
| three arrowhead floors, in screen px on the canvas and points in the bake | fixed — `scene/arrowHead.ts` |
| the dimension end tick and dot at fixed screen pixels | fixed — same file |
| **the cloud radius**: canvas `8 * vp.scale`, bake `cloudRadius()` = 7.3 | fixed 2026-08-19 — a **~10% pitch drift between screen and file** |
| **the flag caption**: `max(9, round(h * 0.72))` with `h` in SCREEN px, against `flagLabelSize(height)` in points | fixed 2026-08-19 — 2× wrong at 50% zoom |

**The tell for THIS kind is a formula written out at a call site instead of a
call to the shared function**, and the oracle for it is
`render/zoomInvariance.test.ts` — draw at 1× and 2× and every geometric number
must double. It needs no bake and no PDF. ⚠ Both 2026-08-19 defects were found
by RENDERING, not by either tool; `zoomInvariance` could not see the flag one
because its `flag` sample carried `content` where the renderer reads `label`, so
the caption never drew.

```bash
node --import tsx tools/bake-audit/probe-matrix.ts               # the matrix — start here
node --import tsx tools/bake-audit/probe-matrix.ts annotations   # the DEFAULT output path
node --import tsx tools/bake-audit/probe-bbox.ts                 # do both sides draw in the same PLACE?
```

⚠⚠ **There was a fourth script, `probe-bake.ts`, and it was DELETED on
2026-07-30 rather than fixed.** It swept the bake ALONE and printed, per type,
the properties the bake does not read. That list is the raw material of the
matrix — and on its own **it cannot tell "the bake ignores this" from "this does
not apply to this type"**, so it reported `arrowHead` on a rectangle and
`fontFamily` on a line as though they were findings. Every real finding in this
directory came from pairing that list with the CANVAS side; the unpaired list is
the noise the pairing exists to remove.

⚠ It had also silently fallen three fixes behind — no font resolution (probe bug
#6, so blind to `italic`), no type-validity filter (#9), and none of the four
types added later — while the README went on advertising it as runnable. **A
half-maintained tool that prints confident output is worse than no tool.**

⚠ **These are PROBES, not tests.** They are committed because rebuilding them
costs an hour and because three of their four failure modes are invisible — see
below.

## ⚠⚠ 2026-09-07 — THEY RUN IN `npm test` NOW, AND RUNNING THEM FOUND ONE BROKEN

**This section used to end "Nothing here runs in `npm test`." That was true, and
it cost exactly what the paragraph above predicts.**

`probe-bbox.ts` had been reporting **ten `MISSING bake=false` rows and exiting
0** since the pdf.js 6 merge. `constructPath`'s arguments changed shape —
4.10.38 passed `[opCodes, coords, minMax]` with `coords` a flat array of
numbers; 6.3.289 passes `[paintOp, segments, minMax]` where `segments` is an
array of **Float32Array**s carrying an interleaved `DrawOPS` command stream. The
old reader's guard, `Array.isArray(a[1])`, is **still true** on 6 — so it passed,
matched no numbers inside, and returned `null` for every type. *A guard that
passes while collecting nothing is indistinguishable from a clean run.*

▶ **Reading the file did not show this. Running it did.** It is the README's own
"a half-maintained tool that prints confident output is worse than no tool",
arriving in the probe that survived `probe-bake.ts`.

⚠⚠ **WHAT THE GATE ASSERTS IS HEALTH, NOT VERDICT.** `npm run audit:tools` fails
when a probe **could not measure** — zero coordinates decoded, or a decode total
below its recorded baseline. It does **not** fail on a canvas-vs-bake
divergence: that is a product finding for a human to read, and a gate that goes
red on something nobody can clear today gets switched off, which is how these
tools came to be run by nothing in the first place.

⚠ **Not gated:** `probe-matrix.ts`'s `annotations` mode — the `/AP` path Revu and
Acrobat actually read. The gate runs `content` only. The tool says so in its own
output on every run; sweep the other half by hand with
`… tools/bake-audit/probe-matrix.ts annotations`.

## ⚠⚠ 2026-08-04 — TWO REAL DEFECTS THE TABLE BELOW HID, AND ONE IT CAUGHT

**`length tickStyle` and `lengthdim dimEnd` were both live, and both were
missed by reading this file instead of the output.**

- **`length tickStyle`** — the bake drew **no end ticks at all**, in any style.
  `tickStyle` defaults to `"tick"`, so this was not a corner case: every length
  measurement ever saved lost its end markers while the canvas drew them.
- **`lengthdim dimEnd`** — the bake called `arrow()` unconditionally, so a
  dimension came out of the file with arrowheads whatever terminator was picked,
  `"none"` included. The canvas has always drawn all six.

⚠⚠ **How they hid: the table below names a ROW BY ITS TYPE and one property.**
It listed `lengthdim lineStyle`, and the sweep's actual `lengthdim` row carries
eleven properties — `dimEnd` among them. A reader who checked the summary saw
the type accounted for and moved on. **Every row is now listed with all of its
properties**, because a row is a set, not a name.

⚠ Both were fixed in canonical points via `scene/arrowHead.ts`
(`dimTickHalfLength`, `dimDotRadius`) rather than by writing the canvas's
constants into the exporter — `drawEndTick` used a fixed **5 screen pixels** for
the tick and **3** for the dot, so no constant in the bake could have matched it
at more than one zoom. The ratios (0.7 and 0.4 of the head) were lifted from
`lengthdim`'s own canvas case and the `arrow` markup's dot, not invented.

⚠⚠ **AND THE SWEEP IMMEDIATELY CAUGHT THE FIX BREAKING SOMETHING ELSE.** The
exporter has `case "line": case "length":` sharing one block; the CANVAS keeps
them separate, and a plain line draws no end markers. The first version of the
fix therefore gave every `line` markup two ticks **in the file only** — a brand
new divergence, created by the commit closing two others, reported on the next
run as a reverse-direction row `line tickStyle`. Guarded now by
`export/dimTerminator.test.ts`.

**Run this sweep AFTER touching a shared case, not only before.** Before, it
tells you what to fix; after, it tells you what you broke.

## ✅ The sweep has CONVERGED — every remaining row is accounted for

Run it and you get eight rows. **None of them is an unexplained defect**, and
that is the useful state to hand over in:

| Row | What it is |
|---|---|
| `area fillColor noStroke` | **Deliberate** — the case says so; see the withdrawal below. |
| the `label*` block on all five measurement types | **One decision, not ten** — nothing draws a measurement label; see the withdrawal. |
| ~~`polygon noStroke`~~ | ✅ Fixed — but **the fix was in the IMPORTER**, not here. See below. |
| `count rotation` | **A no-op** — its bounds centre is its point, so rotating a disc about itself is the identity. |
| ~~`note rotation`~~ | ✅ Fixed — the last unfixed rotation case. |
| `note lineStyle` | Probably inapplicable — the note bakes through `drawSvgPath`, which takes no dash. Unconfirmed. |
| `lengthdim lineStyle` | The witness lines are *"always solid — a drafting convention"* on the canvas; only the dim line is in question. ⚠ This row ALSO carried `dimEnd`, which was a real defect — see above. Read the row, not the label. |
| ~~`callout vAlign`~~ | A PROBE BUG — `vAlign` is declared on `TextMarkup` and NOT on `CalloutMarkup`, so the sweep was setting a field the model can never hold. Probe bug #9. |
| ~~`note strokeColor`~~ | ✅ Fixed, and **the CANVAS was the one at fault** — see below. **The reverse-direction table is now EMPTY.** |

### ✅ FIXED 2026-07-30 — the last two rows, one in each direction

- **`note` dropped `rotation` in the bake** — the last case that never called
  `P()`. `drawSvgPath` pivots about its anchor, so the anchor is pre-rotated
  exactly as the flag and rectangle cases do it.
- **The CANVAS ignored `strokeColor` on a note.** Its case called `ctx.stroke()`
  without ever assigning a `strokeStyle`, so every note outlined in the canvas
  default (black) whatever colour the user chose — while the export honoured it
  via `borderColor`. ⚠ **This is the sweep's reverse direction paying out for
  the first time, and the bake was the correct side.** A canvas-vs-bake audit
  that only ever "fixes the bake" would have missed it entirely.

Guarded by `export/note.test.ts`; both mutants killed by name. ⚠ The canvas half
is tested with a **recording 2D context** rather than a source scan — this repo
has no jsdom and the established fallback is to scan the source, but a scan
asserts that a line was written, not that it takes effect.

### ⚠⚠ PROBE BUGS #10-12 — three argument conventions, all in `probe-bbox.ts`

Written in one sitting, each producing a confident and completely wrong table:

10. **`constructPath`'s args are `[opCodes, coords, minMax]` — three arrays, and
    only the middle one is coordinates.** Folding them all in mixed pdf.js's
    path OP CODES (13, 14, 18…) into the geometry. Every one of the ten types
    reported a difference. ⚠ **The same trap had already been hit once this
    session**, in `note.test.ts` — knowing it did not stop me repeating it.
11. **`ctx.rect` / `fillRect` / `strokeRect` / `drawImage` take `(x, y, W, H)`,
    not two points**, and `arc` and `ellipse` each have their own. Reading them
    as point pairs turned a 120×80 box at (50,50) into the points (50,50) and
    (120,80): wrong size, wrong place, for every box-shaped type at once.
12. **pdf-lib's transforms COMPOSE and are scoped by `q`/`Q`.** Taking the last
    `cm` seen rather than the product misplaced every primitive pdf-lib wraps —
    which was exactly the four types left standing after #10 and #11 were fixed,
    and they looked like a real finding.

⚠ The shape of all three: **an argument list is a convention, not a list of
numbers.** Every one of them produced output that looked like a serious defect
in the product rather than an error in the tool.

### ⚠⚠ PROBE BUG #9 — sweeping a field the type does not declare

`vAlign` is declared on `TextMarkup` and **not** on `CalloutMarkup`. The sweep
set it on both, so `callout vAlign` stood as a bake-only finding for several
commits — the model can never hold that combination, and whichever side happened
to read the stray field "won". This is probe bug #5 (malformed fixtures)
**inverted**: an EXTRA field rather than a missing one, and much harder to
notice because nothing throws. The matrix now skips a property on any type whose
interface does not declare it.

⚠ `rotation` is deliberately exempt from that filter: `setMarkupRotation` writes
it onto any markup with no type gating, so it really does apply to all.

## ✅ Verified END TO END on screen (2026-07-30)

The fixes in this directory were proven with pdf.js headlessly, which is the
right first oracle and is not the same as seeing them. Driven in the running
app, on `sample.pdf`:

- **Three notes differing only in `strokeColor`** outline red / green / blue.
  Before the canvas fix all three outlined **black**, because the case called
  `ctx.stroke()` without ever assigning a `strokeStyle`.
- **Three text markups — unboxed, boxed, boxed + dashed + filled** — render
  with no frame, a solid frame, and a dashed frame over a pale fill.
- **Those three were then FLATTENED to page content and the result reopened.**
  The Markups List reads *"No markups yet"* — zero live markups — and the page
  still shows all three exactly as the canvas drew them. That screenshot is the
  BAKE, not the canvas. Before the fix, the second and third were bare text.

⚠ **One probe trap on the way, worth keeping.** Reopening the flattened file
restores 3 LIVE markups from the embedded markup JSON, drawn on the canvas on
top of the baked ink. Screenshotting at that point verifies the canvas twice and
calls it the bake. The live markups have to be cleared first — the Markups List
showing zero is what makes the screenshot mean anything.

## The annotations path — what the second mode reports

Most content-mode findings transfer (both paths go through the same
`drawMarkup`), and two rows **drop out** there: `polygon noStroke` and
`note lineStyle` are content-path only.

⚠ What the annotations mode adds is a large **reverse-direction** block —
`noStroke` on `line` / `arrow` / `polyline` / `pen` / `arc` / the measurements /
`count`, and `strokeColor` + `strokeWidth` + `lineStyle` + `noStroke` on `text`.

**This is one cause, and it is a QUESTION rather than a defect.** `pdfAnnots.ts`
writes `/BS` — width, style, dash — for every markup, and its comment is
explicit that *"`/BS` says what the border IS, independently of the appearance
stream that draws it"*. It has to: writing `/S /S` for a dashed markup once made
a re-import read it back as solid, because the dashes lived only in the `/AP`.

So the divergence is real but its meaning is not obvious:

- A viewer that honours `/AP` draws what the appearance says, and the appearance
  is correct — including, since 2026-07-30, drawing no frame on an **unboxed**
  text markup.
- A viewer that REGENERATES appearances (Revu does, when you edit an annotation)
  reads `/BS` — and would put a 3pt frame on a text box the user never boxed.
- Our own `pdfAnnotImport` reads `/BS` width back into `strokeWidth`.

⚠ **Nothing was changed here, and it is now SCOPED alongside the polygon
question in `docs/INVISIBLE_MARKUPS.md`** — they are the same question from two
sides. ⚠⚠ The link is that **our own importer reads `/BS`**: width → `strokeWidth`,
and width 0 → `noStroke`. So `/BS` is not just metadata for other tools; it is
the channel that feeds the conflation above. Making `/BS` describe what was
actually drawn would export `/BS /W 0` for an unboxed text box and bite on
re-import. **Ask before touching `borderStyle`, and do the import fix first.**

## ⚠⚠ Twelve probe bugs this thing had, all of which produced confident nonsense

Kept because each is the kind that reads as a finding:

1. **Comparing whole file bytes.** The export embeds the markup JSON as an
   attachment, so *any* field change moves the bytes whether or not the draw
   path read it. The first run reported **every property honoured by every
   type**, including `arrowHead` on a rectangle. The comparison must be the
   **ink** — pdf.js's operator list, deliberately a different library from the
   pdf-lib writer that produced the file.
2. **pdf.js's font handle is a process-wide counter** (`g_d0_f1` vs `g_d1_f1`),
   so two *identical* text bakes differ on that token alone. Without normalising
   it every text-bearing type reports "honours everything".
3b. **A "which cases call `P()`?" source scan that searched for `P(` while the
   code writes `m.points.map(P)`** — and that treats fallthrough cases
   (`case "line": case "length":`) as separate bodies. It produced a confident
   table that was wrong in at least three rows. **A source scan over a `switch`
   needs to respect fallthrough and the ways a function can be referenced
   without being called.**
4. **A wrong `ViewportState` stub** (`{scale,tx,ty}` — the real shape is
   `{scale,offsetX,offsetY}`) made `pdfToScreen` return NaN, so every canvas
   call recorded `null` coordinates and every geometry property looked unread.
   Caught by *reading one recording*, not by any assertion.
5. **Malformed fixtures.** `arc` takes `mx/my` (not `bulge`), `callout` takes
   `leaders: Point[][]` (not `tipX/tipY`), `note` needs `width/height`. Each
   malformed shape drew nothing, and "drew nothing" reports as *"ignores
   strokeColor, strokeWidth, strokeOpacity and lineStyle"* — which is exactly
   what a real, serious finding looks like. **`arc` was on the first draft's
   high-priority list for this reason and is not a finding at all.**

The determinism-and-non-vacuity block at the top of `probe-matrix.ts` exists
because of 2 and 4: it refuses to print a matrix unless both paths are
deterministic, the canvas throws for no type, and the canvas draws *something*
for every type.

## What it found — CANDIDATES, with confidence stated

⚠ **The matrix is a candidate generator, not proof.** Only the three marked
CONFIRMED were checked in the source.

### ✅ FIXED 2026-07-30 — `italic` and `fontFamily`

The root cause was visible in a type: `BakedTextBox` carried `bold` and neither
`italic` nor `fontFamily`, and `bakeTextBlock` picked `m.bold ? fontBold : font`
— two Helvetica variants. `embedTextFonts` / `standardFontFor` now resolve the
three StandardFont families × bold × italic, for the **content and annotations
paths alike** (both go through the same `drawMarkup`). Guarded by
`export/textFont.test.ts`, oracle pdf.js. 6 mutants: 4 killed, 2 labelled as
unkillable at the line.

### ✅ FIXED 2026-07-30 — `arrowHead`, plus `lineStyle` and `rotation` on arrows

Three defects in one `case`, each invisible from the other side: `arrowHead` had
zero occurrences in the file (so every arrow baked the same terminator — and the
one it baked was the OPEN V, meaning even the default filled head was wrong);
the shaft was drawn with bare `drawLine`s carrying no dash while `polyline` two
cases down carried one; and `P()`, the rotation the rest of the file applies,
was never called. All five head styles now bake distinguishably, the shaft
dashes and the head does not, and the geometry rotates. Guarded by
`export/arrowHead.test.ts`, oracle pdf.js's operator list. 6 mutants, all killed
by name — **after one of them exposed a bug in a test of mine: see below.**

⚠⚠ **Probe bug #1 was made AGAIN, by the person who wrote it down.** The
rotation test first compared `exportAnnotatedPdf`'s output bytes, and a mutant
deleting `P()` outright survived it — because the export embeds the markup JSON,
so `rotation: 0.5` moves the bytes whether or not anything drew with it. It now
compares the path COORDINATES out of the operator list. **Writing the trap down
did not stop me walking into it; the mutant did.**

### ✅ FIXED 2026-07-30 — `rotation` on five cases

### ✅ FIXED 2026-07-30 — `noStroke` on polygon, by fixing the IMPORTER instead

The one-liner here was never wrong. What was wrong is that **`noStroke` meant
two things**: a user's fill-only choice, and an importer's *"Revu wrote `/BS /W
0` because the artwork is in the `/AP`"*. `pdfAnnotImport.ts` now requires an
`/IC` before inferring fill-only — `drawnByOutline`'s own reasoning generalised
— and this loop became safe **without changing**.

⚠ **The causal chain was proved, not assumed:** with the polygon change in place
and the import fix reverted, `revuRoundTrip` fails on exactly the assertion that
caught the first attempt. Guarded by `import/noStrokeInference.test.ts`; 4
mutants, all killed by name.

**The history below is kept, because the lesson is the transferable part.**

### ⚠⚠ The first attempt — REVERTED, because a REAL FILE said no

The sweep found it, the one-line fix worked, and two synthetic tests passed.
Then the full suite failed on `BB_test.pdf`: `import/revuRoundTrip.test.ts`
asserts every annotation we write carries an `/AP`, and a Revu polygon arriving
`noStroke` with no fill draws **nothing** once the fix is in — so its appearance
stream comes out empty and the Polygon ships without one.

⚠ **That makes it a question, not a bug — and it is now SCOPED:
`docs/INVISIBLE_MARKUPS.md`.** ⚠⚠ The reason is sharper than "an invisible
markup", and it changes the answer: **the IMPORTER sets `noStroke`** whenever
Revu writes `/BS /W 0`, because *"the artwork lives in the /AP"*. So the field
carries TWO meanings — a user's fill-only choice, and an import-time "Revu's
border was 0 but the art was elsewhere" — and honouring it uniformly conflates
them. The one-liner is correct for the first and destructive for the second.
**Fix the conflation on import first; then the one-liner is safe.**

⚠ This is the repo's own *"verify on ORDINARY input"* rule earning its keep in
the sharpest possible form: **every synthetic test said yes and the real file
said no.**

`line` / `length`, `polylength`, `area` (boundary **and** cutouts) and
`lengthdim` all dropped `P()`, the rotation every other case applies — so a
rotated one baked axis-aligned. Reachable, not theoretical: `setMarkupRotation`
writes `rotation` onto any markup with no type gating. Guarded by
`export/bakeRotation.test.ts`; 5 mutants, all killed by name — one of which
first survived because a flat coordinate comparison could not isolate an area's
CUTOUT from its boundary.

⚠ **`count` is deliberately NOT fixed** — its bounds centre IS its point, so
rotating a disc about itself is the identity. The sweep lists it because the
CANVAS emits transform ops for a no-op. Same for the `lengthdim` witness lines
and `lineStyle`: the canvas calls them *"always solid — a drafting
convention"*, so dashing them in the bake would be disagreeing with the screen.

### ⚠⚠ PROBE BUG #6 — the sweep was BLIND to `italic`, and said so for two
### commits after it was fixed

Normalising pdf.js's `g_d<N>_f<n>` font handle away (the fix for probe bug #2)
also erased every genuine FONT change: Helvetica and HelveticaOblique have
**identical metrics**, so swapping them moves nothing in the operator list
except the resource name. The sweep therefore kept reporting `italic` as
canvas-only for `text` and `callout` *after* the bake had been fixed to honour
it. It now substitutes the **resolved BaseFont name**, which is deterministic
AND sensitive. Both rows disappeared, and `callout` dropped off the table
entirely.

⚠ The lesson generalises past fonts: **a normalisation added to buy determinism
can silently buy blindness with it.** Anything erased to make a comparison
stable is a thing the comparison can no longer see.

### ✅ FIXED 2026-07-30 — the text box's FILL and BORDER, and a highlight's OUTLINE

The bake's `text` case called `bakeTextBlock` and nothing else, so a filled or
framed text markup saved as bare glyphs; `highlight` drew a bare rectangle with
no border props.

⚠ **The border one is a live interop path, and `MarkupRenderer`'s own comment
had already named the failure** — *"Revu's Text Box and Keynote tools are
FreeText annotations with a real `/BS` width, and drawing only the glyphs
dropped the frame the user actually sees."* That was written about the CANVAS,
fixed there, and left standing in the bake. **A fix applied to one side of a
pair is half a fix** — which is the premise of this whole directory.

⚠ `boxed` stays opt-in in the bake as it is on the canvas: every existing text
markup carries a `strokeWidth`, so keying the frame off width alone would
retro-fit one onto every text markup in every saved file.

Guarded by `export/textBox.test.ts`. 5 mutants: 4 killed by name, 1 labelled
redundant (`!m.noStroke` in the `boxed` expression — `borderProps` already
resolves to no border, and the clause is kept only so the condition reads the
same as the canvas's).

### ⚠⚠ PROBE BUG #7 — an assertion that matched an object KEY

The "highlight fills in its own colour" test first checked
`JSON.stringify(args).includes("1")`. pdf.js hands `setFillRGBColor` back as an
**array-like OBJECT** (`{"0":255,"1":255,"2":0}`), so that matched the KEY `"1"`
and the companion `/\[0,0,0\]/` guard could never fire. A mutant deleting the
fill colour — which makes pdf-lib default to BLACK, turning every highlight into
a redaction bar — passed it. **Assert on parsed VALUES, never on the shape of a
stringified argument.**

### ⚠⚠ PROBE BUG #8 — state recorded where it was SET, not where it was USED

The recorder logged every `ctx` assignment. But `MarkupRenderer.drawMarkup` sets
`ctx.lineWidth` and calls `applyLineDash` in its **preamble**, unconditionally,
for every markup — so varying `strokeWidth` or `lineStyle` moved the canvas
recording even for `count` (a filled disc that never strokes) and for an unboxed
`text` (glyphs only). The sweep read that as *"the canvas honours it and the
bake does not"*, which is exactly backwards: **nothing was honouring it, because
nothing stroked.**

Four rows stood in this file's own findings on that basis, and I published two
of them as probable artefacts without confirming. The recorder now attributes
state to the ops that **consume** it — a `fill` gets `fillStyle` and
`globalAlpha`, a `stroke` gets `strokeStyle`, `lineWidth` and the dash — and
logs no bare assignments at all. `text` left the table entirely and `count`
dropped to its one known no-op. Sensitivity is unchanged: `polygon noStroke` and
`area fillColor` are still detected.

⚠ The lesson pairs with #6: **"the code touched this property" and "the drawing
depended on it" are different questions, and only the second one is a finding.**

### ⚠⚠ FIXED 2026-07-30 — a ROTATED REDACTION covered the wrong content

The first row the four new types produced, and the only one in this whole audit
that is a safety question rather than a fidelity one. The `redaction` case used
raw `m.x, m.y` with no `P()` and no `spin`, while the canvas rotates via
`drawMarkup`'s outer transform. So a rotated redaction covered the right content
**on screen** and the wrong content **in the saved file** — and that case's own
comment says the box is the entire mechanism: *"on a saved file the content is
COVERED, not removed."*

The overlay text is rotated with it, guarded separately: it is drawn as its own
op and a fix that moved only the box would leave "REDACTED" somewhere other than
on the bar. `export/redaction.test.ts`; both mutants killed by name — the second
only after the assertion was narrowed to `setTextMatrix`, because comparing all
op arguments cannot tell "the label followed the box" from "the box moved and
the label stayed", the same isolation trap as the area cutouts.

### ✅ FIXED LAST — `flag rotation`, and the rotation family is complete

`arrow`, `line`/`length`, `polylength`, `area` (boundary and cutouts),
`lengthdim`, `note`, `redaction` and now `flag`: **every case that dropped
`P()` applies it.** The label rotates with the tab, guarded separately — it is
its own op, and a fix that moved only the path would leave the number behind.

⚠ This one was deliberately done **last**, because its `drawSvgPath` call is the
region of an uncommitted WIP change and a same-hunk edit risks a capture/
re-apply conflict. Doing it last kept that risk to a single merge instead of
carrying it through six.

### CONFIRMED by reading `exportPdf.ts`, still open Zero occurrences. Every arrow
  bakes with the default head whatever the user chose — and `/LE` on import
  exists precisely because Revu's Cloud+ leader has no head and its Callout uses
  `/OpenArrow`, so this is a live interop path, not a cosmetic one.

### STRONG — mechanism identified, not yet traced end to end

- **`rotation` on `note`** only (`arrow`, `line`, `length`, `polylength`,
  `area` and `lengthdim` fixed; `count` is a deliberate no-op). The export has a general rotation mechanism (`P()` / `spin`) and
  those cases do not use it. ⚠ **Reachable, not theoretical:**
  `setMarkupRotation` writes `rotation` onto *any* markup with no type gating,
  and `markupRotation` reads it back the same way — so a rotated dimension is a
  thing the model can hold, the canvas honours, and the file loses.
  ⚠ `ROADMAP.md` claims **"per-markup rotation"** among the things the export
  bakes; that claim is true for rectangle/text/polygon/polyline/pen and false
  for these.
- **`noStroke` on `polygon`** — ⚠ **the obvious fix is WRONG**; see the
  reverted section above. `area` was never part of this.
- **`lineStyle` on `lengthdim`, `note`, `count`** — honoured for `line` and now
  for `arrow`. ⚠ **Check the canvas first**: its lengthdim witness lines are
  *"always solid — a drafting convention"*, so only the DIM LINE is in question,
  and `note`/`count` may be inapplicable the same way.

### ⚠⚠ PARTLY WITHDRAWN — the missing measurement label is a DECISION, not an oversight

**Corrected 2026-07-30, after the write-up below was published.** The finding
that a flattened measurement carries no value is **factually right and was
framed wrongly**: it is stated as a deliberate choice in the code, twice, and
this file called it a defect without having read either comment.

- `case "line" / "length"`: *"Measurement geometry prints as a plain line; the
  dimension label is a live-canvas overlay (recomputed from calibration), **not
  baked into export**."*
- `case "area"`: *"Print the closed boundary (edge outline; **fill/label are
  live overlays**)"* — and the `polygon` case points at it explicitly: *"`area`
  still strokes only, on purpose."*

So **`area`'s `fillColor` and `noStroke` are NOT defects and must not be
"fixed"** — they are the ⚠-marked kind of decision `CLAUDE.md` warns reads as
wrong until you know why. Struck from the table below.

⚠ **What survives as a real question, and it is a narrower one:** the decision
is defensible for *export*, where the markup also rides along in the embedded
JSON and stays live. **It is much harder to defend for FLATTEN**, whose whole
point is that the markup becomes permanent ink and the evidence is gone
afterwards — `flatten.apply`'s own note in `ROADMAP.md` says so. A flattened
dimension keeps its witness lines, its dimension line and its arrowheads, and
loses the only part anyone reads. **That is a question for the owner about
flatten specifically, not a bug to fix in the bake.**

⚠ The measurement's *label styling* properties (`labelSize`, `labelColor`,
`labelBg`, …) follow from the same decision: nothing draws a label, so nothing
reads them. They are one finding, not ten.

<details><summary>The original write-up, kept for the record</summary>

### ⚠⚠ the measurement label — as first reported

The whole label block (`labelSize`, `labelColor`, `labelBg`, `labelBgOpacity`,
`labelPos`, `labelComment`, `labelRotate`, `labelDx/Dy`, `labelGap`,
`tickStyle`, `dimEnd`) came out canvas-only for every measurement type. It was
written up here first as *"the most likely false positive in the table"*, on the
grounds that the probe hands the canvas a `measureLabel` and hands the export no
calibration — so the export might be drawing no label for a probe reason.

**It is not an artefact, and the truth is worse than the row suggested.** All ten
of those property names occur **zero** times anywhere in `engine/export/`, and
the `lengthdim` case draws two witness lines, the dimension line and two
arrowheads — **and no text**. Nothing in the export baking path draws a
measurement label at all.

⚠ So **flattening a takeoff to page content produces the geometry without its
value.** A dimension with no number is not a dimension. This is the CONTENT
path, which is the one `flatten` uses (`markupOutput: "content"`), so it is the
operation whose evidence is gone afterwards.

✅ **Checked 2026-07-30: the annotations path does not carry it either.**
`pdfAnnots.ts` sets `/Contents` from `m.comments`, falling back to `m.content` —
and a `length` / `area` / `count` markup has neither field. So the value is
absent from **both** export paths, not just the flatten.

⚠⚠ **AND ANY FIX IS BLOCKED ON AN OWNER DECISION TWICE OVER — the framing above,
and this.** `measurementLabel(m, cal, units)` is the shared formatter every
other consumer uses (Viewport, Markups List, tools, the conductor) — but
`units` **never reaches `exportAnnotatedPdf`** except inside the optional
`legendCtx`, and line ~1208 already records the same constraint for the legend
(*"No units, no legend"*). Threading it means changing a signature that HANDOFF
describes as having **eight callers and ~20 parameters** — which is exactly the
owner's open decision #8. Scope that first.

</details>

### The other direction, never looked for before

- **`callout` reads `vAlign` in the bake and not on the canvas**, so the two
  disagree about where a callout's text sits vertically.
- **`note` reads `strokeColor` in the bake and not on the canvas.**

## Not covered — named rather than quietly dropped

- ✅ **BOTH output paths are now swept** (2026-07-30):
  `node --import tsx tools/bake-audit/probe-matrix.ts annotations`. That matters
  because `markupOutput` DEFAULTS to `annotations`, so the `/AP` streams are
  what Revu and Acrobat actually read — and the sweep had only ever run the
  path that is not the default. In annotations mode the annotation
  DICTIONARIES are read as well as the page ops, because the ink lives in each
  `/AP` and the page operator list does not include it.
- ✅ **All 21 types are now swept** (2026-07-30) — `image`, `redaction`, `flag`
  and `symbol` were added, and `redaction` paid out immediately. ⚠ Still absent:
  `group`, which is a `groupId` on ordinary markups rather than a type.
  ⚠ **The `image` rows are STUB ARTEFACTS, not findings.** `imageFor` builds an
  `Image()` to decode a data URL and node has no such global, so the probe stubs
  one that never fires `onload` — the renderer therefore takes its PLACEHOLDER
  branch. `image strokeWidth` (canvas-only) and `image strokeOpacity`
  (bake-only) are both artefacts of that. The loaded-image branch is not swept.
- **One fixture per type, one page, no page rotation and no non-zero CropBox.**
- ⚠ **Presence, not correctness — PARTLY CLOSED.** `probe-bbox.ts` now compares
  the BOUNDING BOX of everything each side draws, in canonical points:

      node --import tsx tools/bake-audit/probe-bbox.ts

  **All ten box/path types agree within 1.5pt.** Placement is the family that
  has bitten twice (a stamp label that moved on commit; a rotated redaction that
  covered the wrong content), so a clean sheet there is worth having — and it is
  shown to be a real clean sheet: shifting the baked rectangle 10pt reports
  `Δ10.00pt`, and baking a polygon at 90% reports `Δ16.00pt`.
  ⚠ **What it still cannot see is a shape that is wrong INSIDE a correct box** —
  a mirrored path, a wrong corner radius, the wrong glyphs. Presence and extent
  are covered; interior geometry is not.
  ⚠ Text-bearing and label-bearing types are deliberately out of its fixture
  list: the bake does not draw measurement labels at all (a decision, see the
  withdrawal above), so their boxes cannot agree and never should.

## ⚠⚠ PROBE BUG #13 — BOTH probes were calling a signature that no longer exists

**Found 2026-08-04, and it had been printing a confident, completely wrong table
for as long as anyone had left it un-run.**

`exportAnnotatedPdf` used to take nineteen POSITIONAL parameters and was
refactored into an options object. Both probes kept calling it the old way:

```ts
exportAnnotatedPdf(BLANK.slice(0), [m], [], null, undefined, undefined, {},
                   undefined, undefined, "content")   // ← the 10th was markupOutput
```

So `"content"` arrived as nothing, the export fell back to its `"annotations"`
default, and **the page content came back empty**. `probe-bbox` then measured the
appearance stream's own box and reported a uniform **Δ49pt** for all ten types
against a bake anchored at `[1,1]` — flatly contradicting this file's own
"all ten agree within 1.5pt", which is the tell that should have been noticed.

⚠ **TypeScript could not catch it.** Extra arguments are ignored, and the third —
`[]` where an `ExportOptions` belongs — is assignable. The call compiled, ran,
and lied.

⚠ This is the warning this file already carried about `probe-bake.ts` ("a
half-maintained tool that prints confident output is worse than no tool")
arriving in the probes that survived it. Both are fixed; `probe-bbox` is back to
**no type differing by more than the tolerance**, which is what the app had been
doing correctly the whole time.

## ⚠ FOUR ROWS THE BROKEN PROBE HAD BEEN HIDING

With the call fixed, the matrix shows four rows this file does not describe — and
they are **not new**: running the fixed probe against `master` produces exactly
the same table, so they predate the session that found them. They were simply
invisible while the sweep was comparing against an empty page.

| Row | Direction |
|---|---|
| `image strokeWidth` | canvas honours it, the bake does not |
| `flag lineStyle` | canvas honours it, the bake does not |
| `image strokeOpacity` | **the BAKE reads it and the canvas does not** |
| `redaction strokeOpacity lineStyle` | **the BAKE reads it and the canvas does not** |

### ✅ Triaged 2026-08-04 — three explained, one was a real defect

| Row | Verdict |
|---|---|
| `image strokeWidth` | **Probe artifact.** `imageFor` returns an `HTMLImageElement`, which is always null in Node, so the canvas takes its *placeholder* branch — a fixed dashed box that never draws the image at all. |
| `image strokeOpacity` | **Probe artifact, same cause.** The real canvas path sets `globalAlpha = strokeOpacity` (MarkupRenderer `case "image"`); the placeholder branch forces 1. |
| `flag lineStyle` | **Same as the documented `note lineStyle`:** the flag bakes through `drawSvgPath`, which takes no dash array. A pdf-lib limitation, not a missed read. |
| `redaction strokeOpacity lineStyle` | ⚠⚠ **A REAL DEFECT, and the BAKE was the side at fault.** |

**The redaction one is a safety defect, not a cosmetic one.** The canvas draws a
HATCHED border on purpose: a redaction only COVERS content — applying one means
purging the byte stream (§179) and is not built — so it must never read as a
finished, secure redaction. The bake honoured the user's `lineStyle`,
`strokeWidth` and `strokeOpacity` instead, so setting the line solid and the
opacity to 0 removed the warning **from the saved file** while the screen still
showed it. The baked border is now fixed at `[6,4]`, `max(2, sw)`, opaque —
guarded by two tests in `export/redaction.test.ts`, one of which pins that the
box's FILL still follows the user, so the guard cannot overreach.

⚠ Worth stating plainly: this file records "the reverse-direction table is now
EMPTY", and the one previous time it was not, the CANVAS was at fault. This time
it was the bake, in the direction that matters most — and it sat behind a broken
probe for months.

## ⚠ WHAT NEITHER PROBE COVERS: text PLACEMENT

`probe-bbox` compares ten box/path types — `text` and `callout` are not among
them — and `probe-matrix` asks whether each side READS a property, not where it
draws. So the canvas-vs-bake **text baseline** is measured by neither.

Measured directly in Chromium instead (2026-08-04), because the baked baseline
changed that day to match Revu's 0.928 em:

| | baseline drop below the block top |
|---|---|
| canvas (`textBaseline = "top"`, `fontBoundingBoxAscent`) | 0.889 – 0.917 em (varies with size, pixel-quantised) |
| bake, before | 1.000 em |
| bake, now | 0.928 em |

So the Revu-parity change moved the bake **toward** the canvas: the two were
0.083–0.111 em apart and are now 0.011–0.039 em apart — at 12 pt, 1.33 pt down to
0.13–0.47 pt. Closing the remaining sliver would mean the bake reading real font
metrics per font rather than one constant, which is what Revu does.

## ⚠⚠ The measurement-LABEL rows are a design decision, not a divergence

`probe-matrix.ts annotations` reports ten properties per measurement type under
**"CANVAS HONOURS IT, THE BAKE DOES NOT"** — `labelSize`, `labelColor`,
`labelBg`, `labelBgOpacity`, `labelPos`, `labelComment`, `labelRotate`,
`labelDx`, `labelDy`, `labelGap`, across `length` / `lengthdim` / `polylength` /
`area`, plus `area fillColor` and `count rotation`. That is 38 rows, and the
heading makes every one of them look like a bug.

**They are one deliberate choice.** `exportPdf.ts` draws a measurement label only
when the caller passes `units`, and **only `flattenDocument` passes it** — an
ordinary save does not. The option's own note gives the reason: on a normal
export the markup stays live and carries its own scale, so a baked label beside a
mark the reader can recalibrate would be *"a second, silently stale copy"*. A
flatten removes the markup, so the ink is the only record left and the label must
be there. The probe varies the styling of a label the ordinary path is not
drawing at all, and correctly observes that nothing changes.

⚠ Recorded here because chasing those rows costs a day. `exportPdf.ts` DOES read
all ten — grep finds them — so the obvious next step, "the bake ignores
labelSize, go and wire it up", is wrong twice over.

## ⚠ What chasing them DID find

Two real defects, both in `engine/measure/format.ts`, both now fixed and pinned
by `formatNonFinite.test.ts`:

- **`gcd` recursed for ever on `NaN`.** `b === 0` is never true for `NaN`, so a
  non-finite value crashed the export with `RangeError: Maximum call stack size
  exceeded` instead of reporting anything.
- **Every formatter could print the string `NaN`.** They all end in `.toFixed()`,
  and `NaN.toFixed(2)` is `"NaN"` — so a bad scale put `NaN'-"` and `NaN SF`
  onto a drawing, baked into the ink. This repo already forbids exactly that for
  the legend and for `/Measure`.

⚠ **Reachability is low and is stated rather than implied.** `App.tsx` adopts a
scale from an imported PDF only when `REAL_UNIT_BY_SYMBOL` recognises the symbol
(`if (unit)`), so the ordinary path is guarded. These are pure functions with no
such guarantee about their callers, and the two failure modes are a crash and a
lie, so the guards are worth having as defence in depth — not as a claim that
users were hitting them.
