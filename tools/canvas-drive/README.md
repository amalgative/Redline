# Driving canvas tools with real clicks

**What this is.** Probes that arm a canvas tool, drive it with real mouse events,
and assert on what the app does about it. Four features that were reachable only
through their bus events or their unit tests are now driven end to end.

```bash
PORT=1420 npm run dev                                  # in one shell
# ⚠⚠ 1420 MAY ALREADY BE A SIBLING APP'S SERVER. `drive.mjs` NOW CHECKS THIS
# ITSELF (see below) and refuses — you no longer have to remember to.
# If it is not this repo, run on any free port and pass it through:
#   PORT=1421 npm run dev   &&   URL=http://localhost:1421/ node …/run-all.mjs
npm i playwright --prefix ~/.cache/pw                  # not a project dependency, on purpose
PW_MODULES=~/.cache/pw/node_modules node tools/canvas-drive/run-all.mjs
```

## ⚠⚠ THE IDENTITY GUARD — a MECHANISM where this file used to hold an INSTRUCTION

`drive.mjs`'s `assertServerIsThisRepo()` runs before the browser launches. It
reads **`/proc/<pid>/cwd` of the process listening on the URL's port** and
requires exact equality with the repo root derived from `drive.mjs`'s own
location. On a pass it prints the pid and cwd into the run's output; on anything
else it **exits 2 and names the foreign tree**.

▶ **Measured 2026-09-07, and this is why it exists.** At the moment it was
written, `localhost:1420` — the hard default every probe in this repo's history
has used — was serving **`/var/home/dev/Dev/Amalgative Draft`** (pid 2153055),
and `:1430`, this repo's own `web-verify` port, was Draft's as well. Driven with
the guard switched off, `probe-startscreen.mjs` loaded Draft's app, timed out
after 30 s looking for a `File` button, and **exited 1 — a FAILING FEATURE
reported about the wrong product.** Aimed at a real Redline server on 1441 the
same probe passes 39/39.

⚠ **What defeats it**, kept here as well as at the site because a guard whose
edge is unknown gets trusted past its evidence: **cwd is not vite's `root`**, so
`vite --root ../other` serves a foreign tree from a process this guard passes.
It also cannot answer for a proxied, containerised or remote server, or for a
listener owned by another user — it **refuses** in those cases rather than
shrugging. It is Linux-only, and it proves *same TREE*, never *same CODE*
(`assertNotHmrStale()` is the instrument for that).

⚠ `AMED_DRIVE_UNVERIFIED_SERVER=1` drives an unverified server anyway. It
**stamps the run's output**, so such a run is self-labelling and cannot be
quoted as evidence about which application ran.

⚠ **Not `/tmp/pw`, which is what this line used to say.** `/tmp` here is a shared
tmpfs that another project's session filled to the point of `EDQUOT` mid-run, and
it gets cleaned — so the install vanishes and the next session pays for it again.
`~/.cache/pw` is on `/var` and survives.

⚠⚠ **A STATUS CODE CANNOT TELL YOU WHICH APP IS ON A PORT.** The dev server
falls back to `index.html` for every unknown path, so `GET /src/anything.ts`
returns **200 `text/html`** — measured 2026-08-27 on a nonsense path, and on
`redlineHost.ts` against a server that was serving a *different product*. Both
read as healthy. Two instruments actually answer it: `/proc/<pid>/cwd`, and
fetching a file only this repo has and reading the **BODY** (a real module comes
back as transpiled JS, not as HTML).

⚠ Tauri pins this app to 1420 (`tauri.conf.json` `devUrl`), and the sibling apps
have the same constraint, so the collision is structural rather than a mistake.
The probes do not need Tauri — a spare port is the cheap way through.

## ⚠⚠ THERE ARE THREE PORTS IN `launch.json`, AND ONLY ONE REASON — WRITTEN HERE

`.claude/launch.json` defines **`web` 1420, `web-verify` 1430, `web-verify2`
1440.** Measured 2026-08-29: only 1420 was ever listening, and **nothing anywhere
recorded why the other two exist** — which is exactly how a thing with a good
reason gets "tidied away" by the next person. They are not spare; they are for
extra TREES.

- **1420 is the MAIN tree's**, and it is what `preview_start` resolves to. ⚠ A
  session working in a linked worktree **cannot use it** — that is why 1440 got
  started today, not a preference.
- **1430 / 1440 are for a SECOND and THIRD tree.** Three Redline sessions were
  live at once on 2026-08-29, plus siblings on 1425 and 5174. One port per
  project is not enough when one project has three trees, and hand-rolling a
  server instead is how an UNVERIFIED server ends up driving a probe suite.
- ⚠⚠ **THE PORT DOES NOT TELL YOU THE TREE.** Verify before driving anything:
  `readlink /proc/<pid>/cwd`, or fetch a Redline-only module and read the BODY.
  This server answers **200 with `index.html` for every path**, so a status code
  proves nothing and a healthy-looking run can be against the wrong app.

⚠ **`launch.json` is JSON and takes no comments**, which is precisely why this
note lives here and not beside the config. If you are about to delete a port
because "nothing is listening on it", that is this paragraph's entire purpose.

⚠ Raised by Redline 63 after correcting themselves: they had reported 1430 as
*up and possibly removable*, having inferred it from the config existing rather
than from `ss`. **Nothing has ever listened on 1430.** A config is a claim about
the world, not an observation of it — the same distinction the rest of this
directory exists to enforce.

Optional: `URL=` (default `http://localhost:1420/`), `CHROME_PATH=`,
`SHOT=/path/shot.png`. Exit code 0 = every check passed, 1 = a check failed,
2 = the harness could not start (no dev server, no playwright).

⚠ `CHROME_PATH` should not be needed: `findChrome` searches
`PLAYWRIGHT_BROWSERS_PATH`, `/opt/pw-browsers` AND `~/.cache/ms-playwright`, and
tries both `chrome-linux/` and `chrome-linux64/` inside each `chromium-*`. It used
to try only the first of each, which on this machine found nothing and failed all
seven probes with playwright's "browser is not installed" banner — a path problem
that reads exactly like a broken harness.

⚠ **These are PROBES, not tests.** Nothing here runs in `npm test`, which stays
hermetic — the same rule `tools/bake-audit` follows. They need a dev server, a
browser and a package the repo does not depend on.

| | |
|---|---|
| `drive.mjs` | the shared harness — launch, open the sample, arm a tool, map canonical→client, click/drag |
| `probe-dynamicfill.mjs` | §649 — one click, an Area **and** a Space, plus the leak refusal |
| `probe-cutouts.mjs` | §645/§647 — polygon and ellipse voids cut out of an Area a real fill made |
| `probe-spaces.mjs` | §1683 — Draw Polygon (clicks + double-click close) and Draw Space (drag) |
| `probe-registration.mjs` | §171 — six picks across two sheets, and the wrong-sheet refusal |
| `probe-stitching.mjs` | §279/§1742 — region + matchline picks, pairing, and the **composed render** |
| `probe-textmarkup.mjs` | §1426-1432 — underline / strikethrough / squiggly measured **against the glyphs** |
| `probe-highlighttarget.mjs` | the text Highlight marks the text it was DRAGGED OVER — on `fixtures/plotted-text.pdf`, Draft-plotter-shaped text where a drag in the gap between runs used to resolve by DOM index and mark the title block. Oracle is geometry against the generator's own boxes; two controls (the gap really answers with the layer DIV; a drag on the decoy does mark it) run first |
| `probe-contextmenu.mjs` | the right-click menus on the canvas and on a panel row — a wired menu that never opens looks exactly like a missing one |
| `probe-replies.mjs` | the REPLY BOX — authoring a thread in the Markups List. The read-only build shipped three IDENTICAL rows for a three-reply conversation with every test green |
| `probe-closeguard.mjs` | **the close guard Redline does not have** — a document with unsaved markups is closed by the tab's ✕ with NO prompt, no dirty marker and no warning. ⚠ The oracle is the PROMPT, not the row count: the Markups List follows the ACTIVE document, so it reads zero after any close, including a correct one |
| `probe-replyindicator.mjs` | **§543** — the on-sheet badge and its hover card. Drawn on the canvas, so it has no DOM to assert against and this reads PIXELS |
| `probe-panelmenu.mjs` | the panel BACKGROUND menu — an empty panel answers, and a row does not open two |
| `probe-sets-f15.mjs` | **§1208 / §1235** — not what the options DO (unit-tested) but when each is AVAILABLE, which is the half the spec spends its words on |
| `probe-lasso.mjs` | **§328** — a free-form loop selects what it ENCLOSES, and not what it merely cuts through |
| `probe-snapguides.mjs` | **§533's second behaviour** — the app SHOWS a guideline based on a nearby markup's edge, and the cursor snaps to it. Both halves, each with its own negative control |
| `probe-tools.mjs` | **22 tools**, each armed from its menu item and driven by its OWN gesture — including the ones that end in the inline editor, a file chooser or the calibration dialog |
| `probe-occlusion.mjs` | **rule 22** — can a pointer REACH every interactive element, and does every tool arm from its own menu item? `--coverage` (no browser) lists the tools no probe has ever armed |
| `probe-migrate.mjs` | **§607/§605** — Migrate Typewritten Text, then Merge Data from a source PDF the probe BUILDS (so the merged value cannot come from anywhere else), carrying one field this document lacks as the control. Two notes, one ON a field and one only GRAZING a second field. That grazing field is load-bearing: with a single field the control was VACUOUS, because "already claimed" caught the mutant instead of "does not overlap" |
| `probe-fdf.mjs` | **§601/§603/§611** — FDF out, EDITED, back in, out again, then Reset and out a third time. The second export is the oracle: a value this probe invented (with a paren, a backslash and non-ASCII) must reach the PDF, so an importer that parsed and wrote nothing fails. ⚠ Interop with Acrobat/Revu is still unverified — no such fixture exists |
| `probe-spellcheck.mjs` | **§356/§358** — the Check Spelling walker, typed into with the Text tool and driven to a correction. ⚠ It exists because the dialog shipped with **eight invented class names** and every static gate stayed green; the style assertions read COMPUTED values (`position`, background, `elementFromPoint`) because `classNames.test.ts` can prove a class resolves but not that a thing is visible and on top. ⚠ Located by `role="dialog"`, never by class — an earlier version keyed its locators to the classes under test and, against the broken dialog, **timed out and threw instead of reporting which check failed**. The control is a STATE: Change is disabled while the replacement box is empty |
| `probe-formexport.mjs` | **§603** — Export Data. Places a real field, then READS THE BYTES: CSV header, a data row, 1-based page, and an XML body with the same field count. The control is the menu being DEAD before a field exists, since a header-only file passes every other check |
| `probe-viewsync.mjs` | **§511** — one split pane follows the other. The oracle is the OTHER pane moving, with sync OFF as the control; the two panes must end up LOOKING AT THE SAME PLACE, not merely move by equal amounts. ⚠ §509's cross-document page-follow is **not driven** — it needs two documents open |
| `probe-multiview.mjs` | **§497-507** — Split Vertical / Horizontal, Toggle, Switch, Balance, Unsplit. The oracle is GEOMETRY: both splits add a pane and pass every count, so only Δx vs Δy tells them apart. Four commands are checked GREYED with one pane first — that disabled state is the control |
| `probe-sidebyside.mjs` | **§485/§489** — Side-by-Side puts two sheets on ONE ROW. The oracle is the two inks' AXIS, not their presence: the column already shows both at the seam, so red-left-of-blue with overlapping vertical ranges is what separates them. Both negative controls run first |
| `probe-continuous.mjs` | **C6** — Scroll Through Pages draws a COLUMN: two pages' ink on one canvas, centred, a markup filed against the sheet under the pointer, and a text selection DRAGGED across the gap |
| `probe-pagesmenu.mjs` | the Pages panel's menu — three commands that SHIP were greyed out as "not yet built" while the Menu Bar dispatched them. Asserts the three are live, that Page Setup is still refused, and that one of them reaches its dialog rather than merely looking enabled |

⚠ `URL` is `localhost`, not `127.0.0.1`: vite binds `[::1]` only, so aiming at the
IPv4 loopback exits 2 with "No dev server" while one is plainly running.

---

## ⚠⚠ Why this exists: trap 10 is a fact about a HARNESS, not about the app

`HANDOFF.md` trap 10 says synthetic pointer events never reach the canvas, and —
in its own strengthened form — that **real** clicks don't either, so canvas tools
"can be wired and unit-tested but not driven end to end here". That conclusion
shaped real decisions: Dynamic Fill spent two sessions as "the ONE thing never
seen working", §171's six picks were declared undrivable and verified through a
conductor action instead, and the workaround built for the fill was to emit its
bus event by hand.

**A real Chromium under Playwright delivers the click.** Everything trap 10
describes still holds for the harness it was written about — it is a limit of
that tooling, not of the app, and the difference had been carried forward as
though it were a property of the code.

## What each probe pins down

**Dynamic Fill.** The negative control runs first and is the reason to trust the
rest: it seeds the open sheet inside the red border (~90% of the page, past
`maxFraction` 0.6) and asserts the refusal is *spoken* and makes no markup.
`App.tsx` promises in a comment that a failed fill is never silent; nothing had
driven it. Then the fill itself: an Area row measuring 18120.3 pt², `Space 1` in
the Spaces panel (§649's other half), and no error on success.

**Panel background menus.** Two things a source guard cannot reach. First, the
menu has to be there on an EMPTY panel — the state with no row to right-click,
which is the only state it exists for — so the probe opens Spaces before anything
has made one, right-clicks the body, and then chooses *Draw Space* and drags, to
prove the item armed the tool rather than merely rendering. Second, and this is
the assertion it exists for: `contextmenu` bubbles, so a right-click on a row can
open the row's menu AND the panel's, the panel's on top. It counts
`.uisel-popup` elements rather than asking whether a menu appeared — with the
`defaultPrevented` guard removed the count is **2** while "right-clicking a row
opens the row's menu" still passes, because `querySelector` returns the first.
⚠ Its `rightClickBackground` walks up from the bottom edge looking for a point
`elementFromPoint` says is not a row; clicking the body's centre would have been
re-testing the row menu and calling it the background.

**Cutouts.** The oracle is arithmetic, not a screenshot: cut a void of known size
and the measured area must drop *by that void*. §645's own warning is that a bad
cutout stays plausible — "the total is just too small" — so a probe that only
checked "the number changed" would pass on exactly the defect the feature guards.
Polygon removes 1181.7 pt² against 1200 expected; the ellipse removes 463.3
against πab/4 = 471.2 (the bounding box would be 600, which is the failure this
distinguishes). It cuts an Area that a **real fill** produced, not a fixture
markup — the interesting failure is a void landing on geometry the fill chose.

**Text markups — an underline and a strikethrough must be TELLABLE APART.** Not
"does it draw something": it always drew something, which is why this went
unnoticed through a whole feature's worth of tests. The three non-highlight
styles shipped with their weights and the squiggle's amplitude **chosen, not
verified**, and they are not in `BB_test.pdf`, so no fixture test could reach
them. Measured 2026-08-11, the underline for "Sheet" sat **6.5px above** a
baseline 50px below the cap line — it crossed the letterforms, so it *was* a
strikethrough, and any check of the form "a rule appeared" passes on that.

So the oracle is positional and mutually exclusive: an underline's rule sits
below the glyph ink, a strikeout's inside it, a squiggly below it *and*
oscillating. ⚠ The target is "Sheet" on p1 **because it has no descenders** — the
ink block's bottom is then the baseline itself, so "below the ink" needs no font
metrics. ⚠ Comparisons across styles use the offset from that baseline, never
raw canvas y: the view re-centres between styles, and comparing raw centres
called a correct underline and a correct strikeout identical at y=341 because
the page had scrolled 30px. ⚠ Oscillation is asserted as the centreline's swing
(≈13px vs exactly 0 for a rule), not as a reversal count — the same squiggle
scored 7 reversals and then 4, so a threshold near that noise would flake.

**Sets options as CONTROLS (F15).** Both rules have thorough unit tests; what a
test cannot see is availability. §1208 is *"only applicable when the Sheet Number
tag is in use"* and §1235 is *"grayed out"* under a single-field sort — a switch
that silently does nothing is the failure mode, and it is invisible to the engine
tests because the engine would behave perfectly while the user flipped a control
that could never apply. Driven both ways: a two-field sort offers the Sort By
selection's own fields, a single-field sort takes the choice away.

⚠ Two probe bugs of the usual kind: the app's `Select` is a CUSTOM combobox
(`<button role="combobox">` plus a `.uisel-popup` of `.uisel-option`s), so
Playwright's `selectOption` throws and `querySelectorAll("option")` finds
nothing; and `Toggle` renders a `<button role="switch">` with its label in a
child span and `disabled` on the button — not an `<input type=checkbox>`.

**Lasso (§328).** Three rectangles in a row; the loop encloses the middle one
and **cuts through the left one**. The overlap is the entire experiment.

⚠⚠ The first version of this probe drew its loop clear of both neighbours — so a
CROSSING rule and an ENCLOSING rule selected exactly the same markup, and the
probe passed unchanged when `lassoSelect` was mutated from `every` to `some`. A
check that cannot fail for the property it claims to test. **Found by running the
mutation, not by reading the probe.**

⚠ Two probe bugs of the usual kind, both of which read as app defects:
`revertToSelectAfterDraw` defaults to TRUE, so arming Rectangle once and dragging
three times drew ONE rectangle and rubber-band selected twice; and the selected
row's class is `mk-selected`, not a guessed `sel`/`aria-selected` — the guess
matched nothing and read as "the lasso selected nothing".

**Snap guidelines (§533).** The spec states two related behaviours for Snap to
Markup; only the point half existed. A guideline is the infinite extension of an
edge a nearby markup already has, so the probe needs two oracles because the spec
states two things.

⚠ **SNAPS** is numeric, off the Markups List's Measurement column: a SHORT Length
drawn straddling the extension of a rectangle's left edge, far below the
rectangle. Guided, both ends land on the line and it reads its true height
(19.7 pt against 20); unguided it stays diagonal (24.2 pt). ⚠⚠ The span is short
on purpose — a snap can only move a point by the tolerance, so against a long
span the difference is a fraction of a percent and the oracle cannot separate
"snapped" from "drawn straighter".

⚠ **SHOWS** is pixels on the INTERACTION canvas — 905 with the setting on, 0 with
it off. The interaction layer specifically: a guideline that reached the markup
layer would bake into an export, which is the opposite of correct.

⚠⚠ A probe bug worth keeping: drawing the guided span where the CONTROL span
already sat made the control's own endpoints the nearest target — and a
characteristic point beats a guideline by design — so the second span latched
onto the first and reproduced its diagonal exactly. The probe reported the
feature as dead while it was working and being outranked. Each span now has its
own band of the sheet.

**Every drawing tool, driven.** The coverage report said 28 of 34 live tools had
never been driven. It now says **4** — `select`, `pan`, `zoom` (no markup: the
viewport is their oracle, and `probe-continuous` drives pan and zoom) and
`takeoff` (arms Length, checked in `probe-occlusion`). Each of the other 22 is
armed from its menu item, given its own gesture, and required to produce its
markup.

⚠ That includes the seven that do not commit on release. Text and Callout type
into the inline editor and commit on BLUR — pressing Escape instead cancels, and
the probe would report a working tool as producing nothing. Insert Image answers
the browser's own file chooser (`pickImage` builds a real `<input type=file>`).
Set Scale is driven through its dialog to a real scale in the status bar, with
the "Uncalibrated" reading checked FIRST so the change is from a known state.

⚠⚠ **Capture was on the "opens a dialog, cannot be driven" list and opens
nothing** — `CaptureTool.onPointerUp` builds an `image` markup straight from the
dragged region. A reason not to test something is a claim too, and that one had
never been checked.

⚠ Stamp relies on `symbolMarkup`'s documented fallback to `SYMBOLS[0]`, so the
tool "is never a dead click before anything has been picked from the Toolbox".
That comment had never been driven; removing the fallback now fails the probe,
which is what makes it a checked claim rather than a hopeful one.

⚠ The oracle is the Markups List's **Type**, as a delta — not "the list grew".
`polylength` alone splits into `Perimeter` (closed) and `Multi-Length` (open),
so a row count passes on exactly the mislabelling that matters. Building
Perimeter as an OPEN polylength is the mutation that proves it: the count is
unchanged and only the Type check goes red.

⚠⚠ Three tools "failed" on the first run and none was broken. `LengthDimTool`
and `ArcTool` take a point per `onPointerDown` — span start, span end, then the
offset or bulge — and their `onPointerUp` is empty, so a DRAG gives them one
click and commits nothing. **Check the gesture before believing the failure.**

**Pointer reachability — the mechanised half of rule 22.** Written after a
shipped tool was found unusable: `.text-layer` carried `pointer-events: auto` at
z-index 3, under `CanvasStack`'s interaction canvas at 4, so no drag ever reached
a text span. It has unit tests and a probe drives the markups it produces —
through the Search panel. **Every check reached the model; not one went through
the pointer.**

So this asks two questions the rest of the suite cannot. *Can a pointer reach
it?* — for every interactive element, what does `elementFromPoint` return at five
points across its PAINTED area. *Has a pointer ever been pointed at it?* —
`--coverage`, from the app's own `TOOL_GROUPS`, listing tools no probe has armed
(**28 of 34** when it was written). And it drives all 34 tools' menu paths,
because `getTool` falls back to Select **silently** (trap 12), so a menu item
that resolves to nothing looks exactly like one that works.

⚠ Occlusion findings are reported, not asserted. A control behind a modal is
*supposed* to be unreachable. Only the text overlay carries an expectation, in
both directions — reachable with a text tool armed, click-through with a drawing
tool armed, because a fix that raised it unconditionally passes the half that is
easy to remember.

⚠ `takeoff` is the one arming exemption and it carries its own expectation:
`activateHangerTool()` falls back to `setActiveTool("length")`, so it must arm
**Length**. An exemption that only says "not this one" is a hole nobody watches.

⚠⚠ Four probe bugs here first read as app defects, and each is kept in a comment:
elements scrolled out of an `overflow: auto` ancestor are off-screen, not
occluded (nine tools blamed on the Markups List, which was merely what is painted
where they are not); `ToolsPanel` and `ActivityBar` render IDENTICAL
`.tools-panel`/`.tool-btn`/`role="toolbar"` markup and differ only by
`aria-label`; a menu item renders `✓` before its label, so matching a group by
`innerText` misses whichever group holds the armed tool; and `d.arm` resolves
page-wide, so arming "Flag" clicks the Flags PANEL.

**Continuous scroll — ink from TWO PAGES on ONE canvas.** The mode shipped for
months stepping one page per wheel notch while its menu item promised a column,
so every check of the form "the toggle is on", "the page number changed" or
"something is painted" passed on the behaviour it replaces. `sample.pdf` draws
page 1 red and page 2 blue, which gives that question a pixel answer single mode
cannot fake — and the negative control runs FIRST, in single mode, where blue
must be absent.

⚠ Page 2 is 792×612 where page 1 is 612×792. Trap 2 is load-bearing here rather
than a hazard: the sheets' measured centres (772 vs 772) mean something only
because their widths differ (496 vs 640). Two equal sheets agree on their centre
however they are aligned.

⚠⚠ The sharpest check is the last: a markup drawn on page 2's strip **while the
chrome still says page 1** must be filed against page 2. Everything else passes
on a viewport that merely PAINTS a column while every click still belongs to
`currentPage` — and that failure is invisible, because the markup appears
exactly where it was drawn.

⚠⚠ The text drag is what found that **the pointer never reached the text overlay
at all** — `.text-layer` sat under the interaction canvas, so Text Select and the
text Highlight tool had never worked by pointer in any mode. Every existing test
and `probe-textmarkup` reach those markups through the SEARCH panel, which does
not touch the overlay. *A feature can be covered end to end along a path that is
not the way a person uses it.*

⚠ Probe bugs worth keeping, all of which read as app defects.
`locator("canvas").last()` is a **0×0** canvas, so every wheel event went outside
the window and the column "never scrolled". `CanvasStack` layers FOUR canvases of
identical size, so "the largest canvas" is a coin toss — reads that must agree
have to be pinned to one by INDEX. `.first()` on the Markups List read a
highlight instead of the rectangle under test. A drag that began 15 px above a
13 px band began in the GAP, where the app correctly refuses to retarget. And a
"both endpoints reachable" precondition tested the WINDOW instead of the canvas.
⚠ A precondition a check needs is one the check must establish, not inherit.

**Spaces.** The assertion is the TAGGING, not the row. A Space exists to count
the markups inside it, and the panel derives that live from geometry — so the
polygon drawn around the filled rectangle must report `1 · p. 1` and the one
drawn over bare paper `0 · p. 1`. A Space with the right name and the wrong
geometry passes any check that only counts rows.

**Registration.** Both documents are the same file, so repeating three identical
picks would solve to identity — which is also what a probe that silently dropped
every pick would produce. So the second sheet's three points go down 1.25×
further apart, and the solver must report **80%** (it maps the over sheet onto
the base, i.e. base/over). Identity, no output, a swapped direction (125%) or a
wrong pick order all fail. Measured: `scale 80.0% × 80.0%, rotation 0.00°`.

**Stitching — including the composed render trap 11 ruled out entirely.**
`StitchingPanel.tsx` says in its own comment that the full-fidelity output "is
the one part this harness cannot verify (trap 11), so the schematic ships
first": pdf.js renders off requestAnimationFrame, and a raster started while
nothing is painting neither resolves nor rejects. `drive.mjs` patches rAF onto
timers at launch — the one-line fix trap 11 itself prescribes — so it runs here.

The oracle is INK. `sample.pdf` draws page 1 in red and page 2 in **blue**, and
the schematic preview paints only placement outlines and seams. So the probe
counts coloured pixels in the preview canvas: no red before **Show sheets**, 458
red after (the sheets rasterized and composited); no blue while the sheets are
unpaired, 363 blue once §1755's Match-to joins them. It also pins the documented
behaviour that an unpaired sheet is **named** as dropped rather than silently
omitted or stacked at the origin.

## ⚠ The fill's measured area is 1.73% LOW — an owner call, not a bug fixed here

`sample.pdf` page 1 draws its rectangle at `1 0 0 1 73.44 142.56 cm`,
171.36 × 110.88, stroked `2 w`. The probe reads those numbers from the fixture's
own content stream rather than from the app, so the app cannot agree with itself
about a wrong answer.

```
path centreline : 19000.4 pt²
inside the ink  : 18439.9 pt²   <- what a takeoff wants
fill reported   : 18120.3 pt²
delta           :  -319.6 pt²  (-1.73%)
implied inset   :    0.577 pt  = 1.15 raster px at FILL_SCALE 2
```

The traced boundary sits about **one raster pixel inside the ink**, which is what
a flood fill does: it stops at the first ink pixel, and antialiasing makes the
wall read a shade wider than it is drawn. `outset` already gives back what
`gapClose` takes (the ROADMAP's real-sheet numbers show that working: 13,280 pt²
raw → 16,654 traced); this last pixel is discretisation, not the same defect.

**It was NOT changed.** The error is a systematic under-read proportional to
perimeter — ~1.7% on this rectangle, under 1% on a large room, ~4% on a closet —
and correcting it means choosing what boundary a fill is supposed to report
(inside face, or the wall centreline). §649 and §1021-1022 don't say, and
inventing that answer would silently move every number the tool has ever
produced. It needs a decision.

## ✅ A defect this found and fixed: the length-mismatch message could never be shown

`solveStitch` refuses to pair matchlines of different lengths — two sheets
plotted at different scales cannot be stitched into one measurable drawing — and
`STITCH_PROBLEM_TEXT["length-mismatch"]` says exactly that: *"different lengths,
so the sheets are probably at different scales. Stitching never resizes a sheet:
doing so would corrupt every measurement taken across the join."*

The panel could never display it. It resolved a problem's page with
`"page" in p ? p.page : find(p.id)` — and `length-mismatch` names a **pair** and
carries neither a page nor an id, so it fell through both branches and was
`continue`d. What the user saw instead was the `unreachable` message, *"this page
has no matchline connecting it to the others"* — which is false when a pairing
exists and was refused, and sends them looking for a missing matchline rather
than a scale difference.

Fixed with `stitchProblemPages` in `engine/pages/stitch.ts` (a length mismatch
reports against **both** sheets, since the user may be looking at either row),
three unit tests including a guard that every problem kind resolves to at least
one page, and the UI-level check in `probe-stitching.mjs`. Reverting the panel
line makes that check fail, which is how it was confirmed to be a real guard.

⚠ Both messages now show, and that is right: the mismatch is the **reason**, and
"nowhere to put it" is the **consequence**. The defect was never that the
consequence appeared — it was that the reason didn't.

## ⚠ An observation worth a second opinion: arming clears the selection

`resolveTarget` in `cutoutTools.ts` prefers **a selected Area** and otherwise
hit-tests under the cursor, and its comment reads as though selecting first is
the normal path: "it is the thing the user has already pointed at". Measured
here: arming a cutout tool from the **Tools menu** clears the selection
(`1 selected` → none the moment the menu item is clicked), so a menu-armed cutout
always takes the hit-test branch. Whether the other arming paths (the rail, a
shortcut) preserve it was **not** checked, so this is reported, not concluded —
if they all clear it, that first branch is unreachable in practice.

## ⚠ Traps in this harness, each of which produced a false finding first

1. **The page's position and scale must be MEASURED, not modelled.** The first
   version computed the page box as "fitted and centred"
   (`scale = min(canvasW/612, canvasH/792)`). Clicks landed inside big shapes, so
   it looked right — a fill seeded near a room's middle does not care about a few
   points. **Drawn** geometry exposed it: every cutout void came out ~5.6% too
   big in area, which is a 2.8% linear error squared, and it was very nearly
   written up as a defect in `cutouts.ts`. `drive.mjs` now finds the sheet by
   reading the raster canvas and taking the bounding box of the white paper. That
   also survives a layout change, which the model did not — the viewport keeps
   its world offset across a resize rather than re-centring, so a modelled
   mapping aims at the grey surround once a panel opens, where nothing happens
   and nothing is reported. That reads exactly like a broken tool, and it cost
   this probe a false report against the fill's refusal path.
2. **The armed-tool check read `Gap Close` and found nothing** — the control's
   visible text is `Gap`, and `Gap Close` is only its `aria-label`. An armed tool
   reported as unarmed, from the probe, not the app. `HANDOFF.md` says to suspect
   your probe first; this is that trap in the shape it actually arrives in.
3. **A negative control has to test the scenario it names.** The cutout refusal
   was first probed by dragging on open sheet with nothing selected — which
   resolves no target, so the tool correctly does nothing at all: no change, no
   message. That silence is not §645's refusal, which is for a cutout that HAS a
   target and does not lie within it. The drag now starts on the Area and ends
   outside it, and the refusal appears.
4. **`.dv-tab` exactly, and filtered by the document name.** Dockview nests
   `.dv-default-tab` and `.dv-default-tab-content` inside every tab, so
   `[class*=tab]` returns three elements per document — ten "tabs" for two
   documents — and `nth(1)` is then a child of the first tab, so every switch
   silently stays put. Panels carry `.dv-tab` too, which is why the selector is
   filtered by the file name. Related: `dv-inactive-tab` contains the substring
   "active", so a loose `/active/` match reports every tab as the active one.
5. **A drag needs intermediate moves.** A `down` → `up` with one jump between is
   delivered as a click, and a drag tool sees no movement at all.
6. **⚠⚠ THE PAGES ARE NOT ALL ONE SIZE, and the wrong size does not look wrong.**
   Page 1 of `sample.pdf` is 612 × 792, page 2 is 792 × 612, page 3 is
   1728 × 2592. Mapping a canonical point through the wrong nominal size still
   lands somewhere on the sheet, so clicks appear to work — what it corrupts is
   the SCALE, and so every *length* a click describes. A matchline drawn on
   page 2 came out a different length from its partner, `solveStitch` refused the
   pairing, and the panel reported the sheet as unplaceable: it read as a solver
   bug for an hour. Pass `{ size: PAGE_2 }` to every click on a page that is not
   page 1. (The hour was not wasted — chasing it is what surfaced the
   length-mismatch defect above.)
7. **`pageBox()` must not take the first canvas it finds.** Panels have canvases
   of their own — the Stitching preview is one — and a panel docked to the left
   comes first in the DOM. It now takes the largest canvas that actually has
   paper in it.
8. **⚠⚠ A MARKUP IS NOT ON THE CANVAS THE PAGE IS ON.** `CanvasStack` stacks
   three same-sized canvases — raster z1, markup z2, interaction z3 — so
   `pageBox`'s "largest canvas" resolves to the RASTER and a probe reading it
   sees no markup at all. An undo/redo pixel diff against it reported *"the
   markup changed no pixels"* while nine underlines were plainly on screen,
   which reads exactly like a feature that does not render. Use `d.onLayers(fn)`,
   which reduces the two layers IN THE PAGE — returning the buffers instead
   costs ~3.5MB per layer per call and took this probe from ~1min to ~5.
9. **⚠⚠ A page reload does NOT clear the scene, and two styles stack.** Measuring
   one style per reload left the markup layer holding all three at once, and the
   bounding box of their union put the squiggly 5px above the baseline when it
   sits 6px below. Undo back to zero between styles and assert the scene starts
   empty — or use a fresh browser, which is what made the standalone runs clean
   and hid this.
10. **⚠⚠ `report()` returns 0 or 1, never the failure COUNT.** It used to return
   `bad.length`, and every probe does `process.exit(await d.report(...))` — so a
   probe with exactly TWO failing checks exited **2**, which `run-all.mjs` prints
   as "SKIP (setup)" and this README documents as *the harness could not start*.
   A real, reproducible failure was filed as a probe that never ran. Found by
   mutation: reverting the text-markup fix fails exactly two checks.

A sixth, less a trap than a fact: **measured quantities are drawn on the canvas**,
so they are unreadable from the DOM until the Markups List's takeoff
**Measurement** column is switched on. `open({ measurementColumn: true })` does
that. Without it a probe can assert that *something* landed, but not that it
measured anything right.

## The DESKTOP half — `wm-delete-window.py`

⚠⚠ **No probe in this folder can reach the QUIT guard.** `onCloseRequested` is
Tauri-only and everything here drives the browser build, so the window-close
path is driven by hand against the release AppImage:

```bash
python3 tools/canvas-drive/wm-delete-window.py :97 $(xdotool search --name 'Amalgative Redline' | tail -1)
```

⚠ **Not `xdotool windowclose`** — that is `XDestroyWindow`, the handler never
runs, and the app vanishes with no prompt, which reads exactly like the guard
failing. The script refuses to send unless the window advertises the protocol,
because a discarded ClientMessage would otherwise read as a clean quit.

⚠ Find the window by GEOMETRY, not by name: `viewport.env` records that tooltips
and native `<select>` popups on this display carry the app's name too.
