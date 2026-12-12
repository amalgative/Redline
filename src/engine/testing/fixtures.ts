import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The three real AEC PDFs the interop suite is verified against — and the
 * reason `npm test` in a fresh clone is not the same run as `npm test` on the
 * owner's machine.
 *
 * ⚠⚠ **They live OUTSIDE the repository and are resolved at run time.** These
 * are large client drawing sets that must not be committed — and, until
 * 2026-08-18, must not have been in **`public/`** either: Vite copies `public/`
 * verbatim into `dist/`, and `tauri.conf.json` sets `frontendDist: "../dist"`,
 * so **158 MB of client drawings were being embedded into every build** of a
 * product about to be handed to beta testers. Gitignoring them kept them out of
 * git and did nothing about the bundle.
 *
 * ⚠⚠ **This paragraph used to say `fixtures/`, twice, and it meant `public/`.**
 * Corrected 2026-08-19. It was not a typo with no consequences: it told the
 * reader never to use the directory **this very module defaults to**, so
 * following it would have moved the fixtures back into the only place that does
 * ship. `.gitignore` had the rule right the whole time ("NEVER put fixtures in
 * `public/`"); `vite.config.ts` sets no `publicDir`, so `fixtures/` is not
 * copied — measured: `dist/` is 4.6 MB, 9 files, no fixture in it.
 *
 * ⚠ **The directory is CONFIGURABLE — set `AMED_FIXTURES`.** It defaults to
 * `fixtures/` (Draft's convention: a top-level fixture directory and an 8 KB
 * `fixtures/`). Point it anywhere:
 *
 * ```sh
 * AMED_FIXTURES="$HOME/Dev/Test files/PDF" npm test
 * ```
 *
 * ⚠ That env var is the thing this file previously described as a one-off. A
 * clone — CI, a cloud session, a new machine — has none of the fixtures, and
 * the tests that read them cannot run; now such an environment can be
 * *handed* a directory rather than needing files copied to an exact path.
 *
 * ⚠ **No count here on purpose.** This sentence used to say "the 159 tests",
 * and it was a LIVE claim about a number that changes every time a
 * fixture-backed test is added — `docs/TODO.md` A5 listed it as stale, and it
 * was. `fixtures.test.ts` already prints a banner naming exactly what did not
 * run, so the number has an owner that cannot go out of date.
 *
 * ⚠⚠ The 159s BELOW are a different thing and are deliberately frozen: they
 * describe what happened *before this module existed*, and the 2026-08-05 block
 * records one dated run. A5 also asked for that run's "34" to be updated to 40
 * — which would not have corrected a stale number, it would have falsified a
 * measurement. **A dated result is not prose that goes stale.**
 *
 * ⚠⚠ **Before this module they did not "not run" — they FAILED**, 159 of them,
 * every one with `ENOENT: no such file or directory`. That is the defect this
 * file exists to fix, and it is worse than noise: a missing fixture and a
 * genuinely broken parity constant produced the same red line. With a baseline
 * of 159 failures nobody could see a 160th, so the entire Bluebeam-parity
 * suite — the part of this codebase most expensive to get wrong — was
 * effectively unwatched anywhere but one laptop. There was no CI in this repo
 * when that was written (`.github/workflows` did not exist).
 * ⚠ **CORRECTED 2026-09-13 — this sentence was stale for almost a month.**
 * `gate.yml` landed 2026-08-18. ⚠⚠ But the conclusion above still holds, for a
 * reason the old sentence could not have given: **no job STARTED from then until
 * 2026-09-14**, because GitHub Actions refused them over account billing, and a
 * refused job shows the same red ✗ as a failed one. ▶ Billing is restored, and
 * the first real run confirmed the rest of this: CI checks out a clone with no
 * `fixtures/` (they are gitignored), so every fixture-backed test there SKIPS —
 * and 18 that did not know how to skip FAILED, until they were fixed that day. CI is a gate on everything EXCEPT the
 * Bluebeam-parity suite, which remains watched only where the fixtures are.
 *
 * ✅ **2026-08-05 — that changed once.** `BB_test.pdf` was handed to a cloud
 * session and the whole Bluebeam-parity suite ran green off the owner's machine
 * for the first time: 310 tests across 32 files, 0 failures, skips down from 159
 * to 34. `tools/interop-audit/PARITY.md` records it, including the check that
 * the fixture had NOT been through our own exporter — which would have made
 * every "measured from Revu" number circular. It had not.
 *
 * ⚠ That was one run, not a standing arrangement. Drop the file at
 * `public/BB_test.pdf` in any environment and it happens again; `.gitignore`
 * keeps it out of commits, so there is nothing to undo.
 *
 * The rule here is the same one §H the 3D work settled on: **detect · retain ·
 * report.** A test whose fixture is absent SKIPS with a reason naming the file,
 * `fixtures.test.ts` prints a banner saying what did not run, and a fixture
 * that is present but damaged still fails loudly — `fixtureBytes` only guards
 * absence, so a corrupt file reaches the parser and blows up there, which is
 * exactly where it should.
 *
 * ⚠ **A skip is not a pass.** Nothing in a fixture-less run may be read as
 * evidence about Revu interop. That sentence is the whole point of the banner.
 */

/**
 * Where the large fixtures live. `AMED_FIXTURES` wins; otherwise `fixtures/`.
 *
 * ⚠ **Never `public/`.** THAT directory is Vite's verbatim-copy input, so
 * anything in it is embedded in the shipped application — see the header, and
 * the correction there about which directory this warning is about.
 */
export const FIXTURE_DIR = process.env.AMED_FIXTURES?.trim() || "fixtures";

/** A path inside the configured fixture directory. */
export function fixturePath(name: string): string {
  return join(FIXTURE_DIR, name);
}

/** Real Revu output; the file the interop suite is measured on. */
export const BB_TEST = fixturePath("BB_test.pdf");

/** A real bid set — signatures, OCR, links, preflight. */
/**
 * `BB_test.pdf` with six Line markups added IN REVU 20, one per dash style.
 *
 * ⚠⚠ Authored 2026-08-19 on the reference VM, because `dashRevu.test.ts` had
 * recorded that dash *"IS NOT MEASURABLE ON THIS FIXTURE"* — all 55 `/BS`
 * entries in `BB_test.pdf` are solid. This is the fixture that sentence asked
 * for. See `REVU_INTEROP.md` target 3.
 */
export const BB_DASHES = fixturePath("BB_dashes.pdf");

/**
 * `BB_test.pdf` plus an Arc, a Highlight and a Dimension authored IN REVU 20.
 *
 * ⚠⚠ Authored 2026-08-19 because those three tools had NO Revu-authored evidence
 * anywhere — the coverage sweep found six such tools out of twenty-one. What
 * they revealed: Revu's Arc is a `/Circle` with `/IT /CircleArc`, its Highlight
 * is an `/Ink` with `/BM /Multiply` (NOT a `/Highlight`), and its Dimension is a
 * `/Line` with `/IT /LineDimension` and no `/Measure`. See `REVU_INTEROP.md`.
 */
export const BB_TOOLS = fixturePath("BB_tools.pdf");

/**
 * An export OF OURS, opened in Revu 20 and **saved by Revu**, brought back.
 *
 * ⚠⚠ Authored 2026-08-19 to settle a question the whole private-key strategy
 * rests on and nothing had ever asked: **does Revu preserve our `/Amed*` keys
 * across a save of its own?** §5.1's retirement puts a measurement's intent in
 * `/AmedIntent`, and the Dimension-vs-Length discriminator is `/AmedOffset` —
 * if Revu strips unknown keys, a takeoff that passes through a consultant comes
 * back as anonymous geometry, or worse, as the wrong tool.
 *
 * ✅ **It preserves all of them.** The fixture is the evidence, and
 * `amedKeysThroughRevu.test.ts` reads it rather than trusting this comment.
 * ⚠ It carries an uncalibrated `length` (so `/AmedIntent`, no `/IT`), a
 * `lengthdim` (`/AmedOffset`, `/AmedManual`, `/AmedManualText`) and a `count`
 * (standard `/IT`, plus the two free-text keys that a PDF NAME would corrupt).
 */
export const BB_AMED_KEYS = fixturePath("BB_amed_keys.pdf");

/**
 * `BB_test.pdf` with an **Image markup authored in Revu 20**, 2026-08-19.
 *
 * ⚠⚠ Image was one of the tools with NO Revu-authored evidence anywhere, and the
 * assumption in the coverage sweep was wrong: Revu does NOT write an image as a
 * `/Stamp`. It writes **`/Square` + `/IT /SquareImage`**, with the image XObject
 * on a PRIVATE `/Image` key and `/RD [0 0 0 0]`.
 *
 * ⚠ Same trip also settled the other two: **Revu 20 has no Redaction and no
 * Symbol markup at all** — enumerated from Tools ▸ Markup, Tools, Document and
 * Batch, not inferred.
 */
export const BB_IMAGE = fixturePath("BB_image.pdf");

/**
 * A REAL `.amed` sidecar — the SQLite document the desktop app saves beside a
 * PDF, taken from `BB_test.pdf`.
 *
 * ⚠⚠ The handover said for weeks that **nothing exercises a real `.amed`**, and
 * treated that as blocked: the sidecar is opened through a Tauri IPC command, so
 * the app's own reader needs Rust. That is true of the READER and was mistaken
 * for the format being unreachable. Node 22 ships `node:sqlite`, unflagged, so a
 * test can open the real file and feed its payload to our OWN parser.
 *
 * ⚠ Draft 36's phrasing for why this got missed: *a blocked item is a claim, and
 * claims rot.* Three handovers repeated it without re-examining it.
 */
export const BB_TEST_AMED = fixturePath("BB_test.amed");

/**
 * Text boxes authored in Revu 20 at **8 pt and 24 pt**, to settle whether its
 * text inset scales with the font size.
 *
 * ⚠⚠ It does NOT. Both measure an inset of **4.000 pt** from `/Rect` to the
 * first `Tm` — a threefold change in font size and no change at all. With the
 * two 12 pt boxes already in `BB_test.pdf`, that is 4.000 at 8, 12 and 24.
 *
 * ⚠ The fixture exists because the earlier reading could not answer it: every
 * clean sample in `BB_test.pdf` is 12 pt text, and adopting a number that turned
 * out to be a coincidence of one font size would be the amplitude mistake again
 * — comparing a constant against a measurement.
 */
export const BB_TEXTPAD = fixturePath("BB_textpad.pdf");

/**
 * A markup with a REPLY THREAD, authored in Revu 20 — one `/Square`, two replies
 * to it, and one reply to a reply.
 *
 * ⚠⚠ It exists because **no other fixture contains a single comment reply**: all
 * four carry 28 `/RT /Group` members (tool-chest stamps) and nothing else with an
 * `/IRT`. Every claim about Revu's threads would otherwise rest on ISO 32000-1,
 * and §5.1 is this repo's monument to the spec's predicted symptom being wrong.
 *
 * ⚠⚠ **Revu writes NO `/RT` at all** — not `/RT /R` — relying on §12.5.6.4's
 * default. And a reply to a reply points its `/IRT` at the REPLY, so the thread
 * is a genuine tree in the file, not a flat list the UI renders as one.
 */
export const BB_REPLIES = fixturePath("BB_replies.pdf");

/**
 * **OUR reply thread, taken INTO Revu 20 and saved back out** (2026-08-20).
 *
 * ⚠⚠ The file we sent in carried the shape we intend to write — `/Text` +
 * `/IRT`, no `/RT`, `/F 28`, one reply nested on another — plus a review status
 * written as `pdfAnnots.ts` writes it (`/F 2`, `/RT /R`, `/StateModel (Review)`).
 * Revu read the thread as a THREAD, showed the status as *"Accepted set by
 * Amalgative"*, **preserved every annotation unchanged on save**, and appended
 * its own reply in its native shape.
 *
 * ⚠ So this fixture is the one file holding BOTH vocabularies at once, which is
 * what makes it a regression guard: it proves our importer reads a thread whose
 * replies came from two different producers.
 */
export const BB_REPLIES_OURS = fixturePath("BB_replies_ours.pdf");

/**
 * **Eleven revision clouds across a RANGE OF VERTEX ANGLES**, authored in Revu 20
 * on 2026-08-20 — a sliver triangle with a 6° vertex, a hexagon, a square, a
 * five-point star (42° points, five REFLEX vertices), an L and a chevron.
 *
 * ⚠⚠ **It exists because `BB_test.pdf`'s five clouds could not tell two rules
 * apart, and the session that measured them said "5 of 5, exactly".** They are
 * all convex, all similar in size, and every one of them is consistent with a
 * nominal bump pitch of 14.6 — which this fixture EXCLUDES. Across the eight
 * convex clouds plus the two one-reflex ones, the counts bracket the nominal to
 * **14.335 … 14.407**, a window 14.6 is not in.
 *
 * ⚠ The five-point star is the one shape no single nominal covers: it needs
 * 15.049–15.577, disjoint from every other cloud's. One reflex vertex is fine
 * (the L and the chevron both fit); five sharp ones are not.
 *
 * See `render/cloudBumpCount.test.ts`.
 */
export const BB_CLOUDS = fixturePath("BB_clouds.pdf");

export const FHES = fixturePath("FHES_Bid_Set_Drawings.pdf");

/**
 * The 79 MB `.amed` — a real project file, and the last half of the sidecar
 * note that was still standing.
 *
 * ⚠⚠ `BB_test.amed` closed "nothing exercises a real `.amed`" at 217 KB. This
 * one is **365× larger** and is what a working file actually looks like: an
 * 86-sheet bid set with the whole 59 MB PDF base64-encoded into a single SQLite
 * `config` row. Nothing had ever opened it — carried as untested for weeks
 * beside a file that was sitting on disk the entire time.
 *
 * ⚠ Kept as a SYMLINK into the owner's test set rather than copied, unlike
 * `BB_test.amed`. 79 MB is not a thing to duplicate to make a path shorter.
 */
export const FHES_AMED = fixturePath("FHES_Bid_Set_Drawings.amed");

/** A real architectural set — rotated sheets and document links. */
export const CHARLES = fixturePath("2016.01.14 charles drive architectural set.pdf");

/**
 * The one COMMITTED fixture — 6 KB, in the repo, present in every clone.
 *
 * ⚠ **Deliberately NOT `fixturePath()`.** It ships with the source, so it is
 * repo-relative and unaffected by `AMED_FIXTURES`; a run pointed at a directory
 * of client drawings must still find it. It needs no absence guard, and
 * `fixtures.test.ts` asserts exactly that.
 */
export const SAMPLE = "fixtures/sample.pdf";

/**
 * The second COMMITTED fixture — 10 KB, 16 pages, GENERATED.
 *
 * ⚠⚠ **It exists because `SAMPLE`'s two pages made a shipped defect
 * unguardable.** Three probes were written for the continuous column's
 * un-rastered-sheet placeholder and all three passed with the placeholder
 * mutated away: page 1's bitmap is cached from single mode before the column
 * exists, and page 2's lands before any gesture can reach it, so the sample
 * cannot hold an un-rastered VISIBLE sheet at any CPU throttle. Rule 30 — a
 * fixture can make a state unreachable, and that looks exactly like a feature
 * that works.
 *
 * ⚠ Repo-relative like `SAMPLE`, and for the same reason: it ships with the
 * source, so a run pointed at a directory of client drawings must still find it.
 *
 * ⚠ Each page carries a distinct saturated hue and a `SHEET n` legend, so a
 * probe can say WHICH sheet it is looking at — on identical white pages it
 * cannot. Regenerate with `node tools/make-multipage-fixture.mjs`; the
 * generator is byte-deterministic and `fixtures.test.ts` checks the committed
 * file still matches it.
 */
export const MULTIPAGE = "fixtures/multipage.pdf";

/**
 * A one-page PDF carrying `/Link` annotations — things in `/Annots` that are
 * **not ours**.
 *
 * ⚠ Repo-relative like {@link SAMPLE}: it ships with the source. Added to this
 * file 2026-09-19 because `embed.safety.test.ts` hard-coded the path and
 * `fixtures.test.ts` refused it — correctly, since a literal is a second place
 * the location can be wrong.
 */
export const LINKS_PDF = "fixtures/links.pdf";

/**
 * The committed FORM fixture — an AcroForm with widgets, a `/Fields` array and
 * a catalog entry, generated by `tools/make-form-fixture.mjs`.
 *
 * ⚠ Repo-relative, same reason as {@link LINKS_PDF}. `formFixture.test.ts`
 * reaches it through `fixturePath()` instead, which honours `AMED_FIXTURES`;
 * both resolve to the same file in an ordinary checkout and the difference has
 * never mattered, but it is worth knowing they are not one constant.
 */
export const FORM_FIELDS_PDF = "fixtures/form-fields.pdf";

/**
 * The LARGE-FORMAT committed fixture — ARCH D (1728 × 2592), 4 sheets, from the
 * same generator.
 *
 * ⚠⚠ **It exists because both other fixtures are LETTER, and Letter is the
 * SMALLEST sheet in `SHEET_SIZES`.** Page Setup's "a standard size that FITS"
 * path was therefore undrivable: on a Letter page every standard sheet is
 * larger and every one is correctly refused, so a probe could only ever
 * exercise the refusal. ⚠ ARCH D separates the two cases deliberately — ARCH C,
 * ARCH B, ANSI D, A1, A3 and A4 fit inside it; ARCH E, ANSI E and A0 do not. A
 * sheet everything fitted inside would make the refusal unreachable instead,
 * which is the same mistake pointing the other way.
 */
export const MULTIPAGE_ARCHD = "fixtures/multipage-archd.pdf";

/**
 * The 3D fixture — 3.3 KB, one page, GENERATED, and the only 3D content this
 * repository has ever had.
 *
 * ⚠⚠ **Measured across all 11 fixtures before it existed: ZERO `/3D`
 * annotations, zero `/RichMedia`, zero PRC or U3D streams.** So §H10's
 * retention path — *"a save round-trips the PRC stream byte-identically"* —
 * was real and exercised by **no real file at all**, and §H10.1's glTF row had
 * nothing to render.
 *
 * ⚠ It carries BOTH halves of §H10 on purpose: a `/RichMedia` annotation whose
 * `/Assets` name tree holds `MODEL_GLB` verbatim (the half that RENDERS), and a
 * `/3D` annotation with a U3D stream (the half that is retained and honestly
 * refused). A fixture with only one of them cannot show the panel doing two
 * different things to two kinds of 3D content.
 *
 * ⚠ Repo-relative like `SAMPLE`: it ships with the source, so a run pointed at
 * a directory of client drawings must still find it. Regenerate with
 * `node tools/make-glb-fixture.mjs`; `glbFixture.test.ts` checks the committed
 * file still matches the generator.
 */
export const MODEL3D_PDF = "fixtures/model3d.pdf";

/**
 * The glTF 2.0 binary the PDF above embeds — 2 KB, and **shaped to defeat a
 * grey box.**
 *
 * ⚠⚠ §H10.1's named failure is *"a viewport that shows a grey box where a Revit
 * model should be"*, and a CUBE fixture cannot detect it: a cube's silhouette IS
 * a filled rectangle. This one is three concentric bands — a blue square inside
 * a hole inside a red frame — so `probe-model3d.mjs` can assert a band SEQUENCE
 * that a filled box, an empty canvas and a mis-scaled render all fail.
 */
export const MODEL_GLB = "fixtures/model-frame.glb";

/**
 * A U3D **file header and nothing else** — 116 bytes, generated.
 *
 * ⚠⚠ **It carries no mesh, and that is not a shortcut.** Writing a renderable
 * U3D needs a U3D ENCODER, which `spec_hard.md` §H10.1 calls *"an
 * own-product-sized project with almost no reuse"* and which this build does not
 * have. `engine/model3d/embed.ts` does not need one: it CARRIES bytes it was
 * handed, verbatim, into a `/3D` annotation. This file is a legal, minimal,
 * structurally-correct set of such bytes — ECMA-363's File Header Block with one
 * metadata pair.
 *
 * ⚠ What it exists for specifically: `classifyModel` reads the MAGIC before the
 * extension, and the U3D magic is this block's first four bytes (`U3D\0`).
 * `MODEL3D_PDF`'s own U3D payload is the ASCII string `U3D-LIKE-PAYLOAD-…`,
 * which deliberately does NOT carry the magic — that fixture is about retaining
 * an unknown blob, this one is about recognising a known format.
 *
 * ⚠⚠ **A green test over this file says NOTHING about what Acrobat draws.**
 * There is nothing here to draw. Regenerate with
 * `node tools/make-u3d-fixture.mjs`.
 */
export const MODEL_U3D = "fixtures/model-header.u3d";

/**
 * The IFC fixture — 7.5 KB, GENERATED, and the corpus's only BIM model.
 *
 * ⚠⚠ **It contains real geometry, and that is what it is FOR.**
 * `spec_hard.md` §H10.1a takes route 1 — an own metadata parser, **no IFC
 * geometry** — so `engine/model3d/ifc.ts` walks the spatial hierarchy and the
 * property sets and never touches a solid. That claim is untestable on a file
 * with no geometry in it: *a parser that ignores `IfcExtrudedAreaSolid` and one
 * that has never met one look identical.* So the wall here carries a genuine
 * `IfcProductDefinitionShape` → `IfcShapeRepresentation` →
 * `IfcBooleanClippingResult` → `IfcExtrudedAreaSolid` chain, the generator
 * asserts those records are PRESENT, and `ifc.test.ts` asserts none of them
 * reaches the tree.
 *
 * ⚠ It is also shaped to defeat a tokeniser pretending to be one: a record
 * split over three lines, a name carrying both `''` and `\X2\…\X0\`, an
 * apostrophe inside a comment, and a DERIVED `*` attribute beside unset `$`.
 *
 * ⚠ Repo-relative like `SAMPLE`: it ships with the source, so a run pointed at
 * a directory of client drawings must still find it. Regenerate with
 * `node tools/make-ifc-fixture.mjs`; `ifc.test.ts` checks the committed file
 * still matches the generator.
 */
export const MODEL_IFC = "fixtures/model-building.ifc";

/**
 * The PLOTTED-TEXT fixture — 8.9 KB, one ARCH D sheet, GENERATED by
 * `tools/make-plotted-text-fixture.mjs` in the form Amalgative Draft's plotter
 * writes text: 139 `cm`-placed runs, identity `Tm`, each ending in `T*`.
 *
 * ⚠⚠ **It exists because every other text fixture has TWO runs.** A text drag
 * on a Draft-plotted sheet highlighted the title block instead of the heading
 * it was dragged over (2026-09-27): between runs the caret APIs answer by DOM
 * index, off pdf.js's stacked `<br>`s, and that needs many `T*`-terminated runs
 * to land on other text. On sample.pdf the gap maps to nothing, so the defect
 * could not be seen. `probe-highlighttarget.mjs` drives it.
 *
 * ⚠ Repo-relative like `SAMPLE`. `plottedTextFixture.test.ts` checks the
 * committed bytes still match the generator.
 */
export const PLOTTED_TEXT_PDF = "fixtures/plotted-text.pdf";

/** A path that must NOT exist — proves the absent branch reports properly. */
export const ABSENT = fixturePath("definitely-not-here.pdf");

/**
 * Every fixture the suite knows about, with what is lost when it is absent.
 *
 * ⚠ Kept as a registry rather than three loose constants so `fixtures.test.ts`
 * can enumerate it. A fourth fixture added without an entry here is invisible
 * to the banner, which is why the guard test also scans source for
 * `public/…pdf` references and fails on one it does not recognise.
 */
export const FIXTURES: readonly { path: string; proves: string; pages?: number }[] = [
  { path: BB_TEST, proves: "Bluebeam Revu interop — arrowheads, clouds, /Measure, opacity, text metrics", pages: 4 },
  { path: BB_TOOLS, proves: "Revu's Arc, Highlight and Dimension — three tools with no Revu evidence before", pages: 4 },
  { path: BB_DASHES, proves: "Revu's six dash styles, authored in Revu 20 — the dash vocabulary BB_test.pdf lacks", pages: 4 },
  { path: BB_AMED_KEYS, proves: "Revu PRESERVES our private /Amed* keys across its own save — what §5.1's retirement rests on", pages: 1 },
  { path: BB_IMAGE, proves: "Revu's Image markup — /Square + /IT /SquareImage, NOT the /Stamp that was assumed", pages: 4 },
  { path: BB_TEST_AMED, proves: "a REAL .amed sidecar — schema, embedded PDF and a payload our own parser reads" },
  { path: BB_TEXTPAD, proves: "Revu's text inset is 4 pt and does NOT scale with font size — boxes authored at 8 and 24", pages: 10 },
  { path: BB_REPLIES, proves: "a Revu reply THREAD — no /RT at all, /F 28 not hidden, and a reply to a reply nests", pages: 10 },
  { path: BB_REPLIES_OURS, proves: "Revu READS and PRESERVES our thread shape, and appends its own reply to it", pages: 10 },
  { path: BB_CLOUDS, proves: "revision clouds across a range of vertex angles — what excluded a 14.6 nominal", pages: 1 },
  { path: FHES, proves: "a real bid set — signatures, OCR deskew, document links, preflight", pages: 86 },
  { path: FHES_AMED, proves: "a 79 MB .amed — the whole 59 MB bid set through SQLite, and a real payload of ONE markup type" },
  { path: CHARLES, proves: "a real architectural set — rotated sheets, link import" },
  { path: MULTIPAGE, proves: "a column deep enough to hold an UN-RASTERED visible sheet — the state sample.pdf cannot reach", pages: 16 },
  { path: MULTIPAGE_ARCHD, proves: "a LARGE-FORMAT sheet — the only fixture a standard page size can FIT INSIDE (both others are Letter, the smallest sheet there is)", pages: 4 },
];

/**
 * **A fixture can be PRESENT and still be the wrong file, and that is worse
 * than absent.**
 *
 * ⚠⚠ Measured 2026-08-05: a 32-page excerpt of the bid set was supplied in good
 * faith, and **seventeen tests went red** — 8 signature fields where the
 * constants say 12, 225 `/Link` annotations where they say 515, no page labels
 * where they expect 86. Not one of those was a defect. But a suite with
 * seventeen unexplained reds is the same condition the `ENOENT` work removed:
 * nobody can see the eighteenth, and the eighteenth is the real one.
 *
 * ⚠ So a mismatched fixture SKIPS, with a reason naming both numbers — the same
 * detect · retain · report rule as absence. What it must never do is pass: the
 * constants below were measured from a specific document and mean nothing about
 * a different one.
 *
 * ⚠ **Page count, not a hash.** A hash would be exact, but the only honest
 * hash to pin is one measured from the real file, and the original is not here
 * to measure. The page count IS known — the tests' own prose says "all 86
 * pages" and "86 real page labels" — so it can be declared without inventing
 * anything. It catches the case that actually occurs (an excerpt or a different
 * revision) and cannot produce a false alarm on the right file.
 *
 * Used from INSIDE a test — it opens the file itself, once, and caches:
 *
 * ```ts
 * test("…", { skip: NO_FHES }, async (t) => {
 *   if (await wrongFixture(t, FHES)) return;
 *   …
 * });
 * ```
 */
const pageCount = new Map<string, number>();

export async function wrongFixture(
  t: { skip(reason?: string): void },
  path: string,
): Promise<boolean> {
  const want = FIXTURES.find((f) => f.path === path)?.pages;
  if (want === undefined || !existsSync(path)) return false;
  let got = pageCount.get(path);
  if (got === undefined) {
    // ⚠ Loaded once per process and cached: the bid set is 22 MB and seventeen
    // tests ask this question. `throwOnInvalidObject: false` because a fixture
    // that is merely damaged must still reach the parser that reports it —
    // this gate answers "which document", not "is it valid".
    const { PDFDocument } = await import("pdf-lib");
    const doc = await PDFDocument.load(readFileSync(path), { throwOnInvalidObject: false });
    got = doc.getPageCount();
    pageCount.set(path, got);
  }
  if (got === want) return false;
  t.skip(
    `fixture MISMATCH: ${path} has ${got} pages; the constants here were measured from ${want}. ` +
      "Present, but not that document — see engine/testing/fixtures.ts.",
  );
  return true;
}

/**
 * The skip reason for a fixture that is not on disk, or `undefined` if it is.
 *
 * Feed it straight to `node:test`:
 *
 * ```ts
 * const NO_BB = fixtureAbsent(BB_TEST);
 * test("⚠⚠ Revu's arrowhead is 7.8× the line width", { skip: NO_BB }, async () => { … });
 * ```
 *
 * ⚠ `undefined` is falsy, so a present fixture runs the test normally — the
 * guard costs nothing when the file is there. Do NOT pass `!!absent`: the
 * STRING is the point, because it is what the runner prints next to the skip.
 *
 * ⚠ Existence is checked against the path exactly as given, relative to the
 * working directory, because that is how the tests themselves read it. A guard
 * that resolved differently from the read could report "present" for a file the
 * test then fails to open — the one outcome worse than the bug being fixed.
 *
 * ⚠ It answers "is the file THERE", not "is it the RIGHT file". For the second
 * question — which a helpfully-supplied excerpt makes a live one — see
 * {@link wrongFixture}.
 */
export function fixtureAbsent(path: string): string | undefined {
  return existsSync(path)
    ? undefined
    : `fixture absent: ${path} — not committed. Put it in ${FIXTURE_DIR}/ or set AMED_FIXTURES to a directory that has it (engine/testing/fixtures.ts).`;
}

/** Whether every listed fixture is on disk — the banner's headline. */
export function missingFixtures(): string[] {
  return FIXTURES.filter((f) => !existsSync(f.path)).map((f) => f.path);
}
