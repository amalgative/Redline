#!/usr/bin/env node
/**
 * THE ABSENCE TEST — what Bluebeam Revu and Acrobat Pro do that Redline does not.
 *
 * ⚠⚠ **AN ABSENCE IS THE EASIEST THING IN THIS REPO TO GET WRONG, BECAUSE IT
 * LOOKS THE SAME AS A BROKEN READER.** If the corpus fails to load, every
 * expectation below reports ABSENT and the register reads "Redline does not do
 * any of this" — a confident, complete, entirely false document. So this file
 * runs CONTROLS BOTH WAYS before it reports anything: operations that MUST be
 * found (or the reader is broken) and an invented one that MUST NOT be (or the
 * matcher is matching everything). Neither control alone is sufficient.
 *
 * ⚠ The expectation list is the OPINION half of this exercise and is labelled
 * as such wherever it is rendered. What each product does is READ, not
 * measured — nobody here has a Revu build or an Acrobat Pro licence to diff
 * against. Since 2026-09-23 every product tag on every row is CITED to the
 * vendor's own documentation (`SOURCES` below, rendered as a link on the tag),
 * and a tag nobody could cite is printed as UNCITED rather than trusted. A
 * citation is still somebody reading a feature page: it says the vendor CLAIMS
 * the capability, at the tier the note names. What is MEASURED is only ever the
 * Redline side: whether a term appears in the driven menus, the live action
 * registry, the tool list or the panel list.
 *
 * ⚠ The human-readable companion is `docs/PARITY.md` — the matrix by capability
 * family, with Redline's advantages and the ranked gaps. It is WRITTEN, this is
 * GENERATED; where they disagree about Redline, this file (and the censuses
 * under it) wins, and the doc is the one to fix.
 *
 * Usage:  node tools/register-gaps.mjs   (after both censuses; writes register-gaps.json)
 */
import { readFileSync, writeFileSync } from "node:fs";

const cmd = JSON.parse(readFileSync("command-census.json", "utf8"));
const menu = JSON.parse(readFileSync("menu-census.json", "utf8"));

const menuItems = menu.menus.flatMap((m) => m.items.map((i) => ({ ...i, menu: m.menu })));
const signposted = new Set(menu.signposted);

/*
 * ## ⚠⚠⚠ A SIGNPOST IS A LABEL THAT IS *ALSO* DISABLED — THE LABEL ALONE HID THREE REAL DOORS
 *
 * `signposted` is read out of `MenuBar.tsx` by regex over `soon("…")`, so it is a
 * list of bare LABELS with no menu attached. This was `signposted.has(i.label)`,
 * and on 2026-09-13 — checking this file's own "rest on ONE hit" warning by hand
 * — three labels turned out to be BOTH a `soon()` placeholder in one menu and a
 * WORKING item in another:
 *
 *   Document ▸ Reduce File Size…   → shell.optimizeDocument("reduce")   real
 *   Automate ▸ Reduce File Size…   → soon()                              placeholder
 *   (and the same pair for Repair PDF… and Flatten Markups…)
 *
 * Every Document-menu door inherited the Automate placeholder's status, dropped
 * out of `built`, and left the Reduce and Repair rows standing on an action id
 * alone — PRESENT, but for a reason that was not the door a user clicks.
 * ⚠ It is `registerHonesty.test.ts`'s 2026-09-10 lesson in a second copy: *a
 * matcher that matches too MUCH is invisible to a blindness control.*
 *
 * ▶ `soon(label)` renders `{ label, disabled: true }`, and the census is DRIVEN,
 * so each item carries its measured `disabled`. A placeholder is a signposted
 * label AND a disabled item. ⚠ That discriminator needs the census to have been
 * driven WITH A DOCUMENT OPEN — without one, every doc-gated real door is
 * disabled too and the collision returns — so the control below refuses a census
 * where a known doc-gated door reads disabled.
 */
const corpus = [
  ...menuItems.map((i) => ({ kind: "menu", where: `${i.menu} ▸ ${i.label}`, text: i.label, unbuilt: signposted.has(i.label) && i.disabled === true })),
  ...cmd.actions.map((a) => ({ kind: "action", where: a.name, text: `${a.name} ${a.title}`, unbuilt: false })),
  ...cmd.tools.map((t) => ({ kind: "tool", where: `tool: ${t.label}`, text: t.label, unbuilt: !t.shipped })),
  ...cmd.panels.map((p) => ({ kind: "panel", where: `panel: ${p.label}`, text: p.label, unbuilt: p.stage !== "shipped" })),
  /* ⚠ Style vocabularies are surface too — the revision cloud lives ONLY here.
     See the note in `command-census.mjs`; a control caught this omission. */
  ...cmd.lineStyles.map((l) => ({ kind: "style", where: `line style: ${l.label}`, text: l.label, unbuilt: false })),
  /* ⚠ Volume takeoff is the `depth` FIELD, and Bates numbering is a settings
     group plus a stamp token. Neither is a command; both were reported ABSENT
     until these two lines existed. See `command-census.mjs`. */
  ...cmd.settings.map((k) => ({ kind: "setting", where: `setting: ${k}`, text: k, unbuilt: false })),
  ...cmd.markupFields.map((k) => ({ kind: "field", where: `markup field: ${k}`, text: k, unbuilt: false })),
  /* ⚠ Angle / radius / diameter are measurement MODES here, not tools as they
     are in Revu. Without these the row passed on a markup's ROTATION field. */
  ...cmd.measureModes.map((k) => ({ kind: "mode", where: `measure as: ${k}`, text: k, unbuilt: false })),
  ...cmd.dimensionTypes.map((k) => ({ kind: "mode", where: `dimension type: ${k}`, text: k, unbuilt: false })),
];

if (corpus.length < 200) throw new Error(`register-gaps: corpus is only ${corpus.length} entries — a census failed to load, and EVERY expectation below would report ABSENT. Re-run the censuses.`);

/*
 * ⚠⚠ **A LEADING WORD BOUNDARY, AND IT IS NOT COSMETIC.** Without them "angle"
 * matches "Rect**angle**" and "count" matches "**Count**er-clockwise", so this
 * file reported angle/radius/diameter measurement as PRESENT — evidenced by the
 * Rectangle tool and the Rotate Counter-clockwise menu item. A FALSE PRESENT is
 * the worse direction: a false absent gets argued with, a false present is
 * quietly believed. ⚠ The invented-word control below cannot catch this —
 * "zzznotacommand" is not a substring of anything — which is why the
 * substring-bleed control exists separately.
 *
 * ⚠ It is a LEADING boundary, not a full one, and that is deliberate: these are
 * stems. `\bredact` must still reach "Redaction" and `\bstitch` "Stitching" —
 * a full `\b…\b` broke both, which the must-find control caught immediately.
 * A stem cannot fix a bleed at the END of a word ("count" in "Counter"), so a
 * pattern that needs one says so itself: `count\\b`.
 */
const find = (patterns, opts = {}) => {
  const re = patterns.map((p) => new RegExp(/[$^\\]/.test(p) ? p : `\\b${p}`, "i"));
  /*
   * ⚠⚠ **`kinds` EXISTS BECAUSE THE MATCHER FOUND THE RIGHT WORD IN THE WRONG
   * PLACE, REPEATEDLY.** "Studio Sessions (live collaboration)" matched the menu
   * item **"Reopen Files from Last Session"** and reported live collaboration as
   * SHIPPING — while this repo's own census had the Collaboration panel marked
   * `planned` two tables further up. "Accessibility / tag PDF" matched
   * `version.tag`, which is a version-control tag. A row that can only honestly
   * be answered by a panel or an action says so, and menu prose cannot answer it.
   */
  const pool = opts.kinds ? corpus.filter((c) => opts.kinds.includes(c.kind)) : corpus;
  /* ⚠ An `extra` is a door no census reaches (a panel button, a panel scope), so
     it is SOURCE evidence, not measured — and every row that uses one is in the
     hand-checked lists below or carries a caveat saying what it stops short of. */
  const hits = [...(opts.extra ?? []).filter((e) => re.some((r) => r.test(e.text))).map((e) => ({ ...e, kind: "source", unbuilt: false })), ...pool.filter((c) => re.some((r) => r.test(c.text)))];
  const built = hits.filter((h) => !h.unbuilt);
  return { hits, built, status: built.length ? "present" : hits.length ? "signposted" : "absent" };
};

/*
 * ── THE EXPECTATION LIST ─────────────────────────────────────────────────────
 * `p` = the product(s) the operation is expected from. `why` = why a working
 * markup user would reach for it. Deliberately includes operations Redline
 * plainly HAS, because a list of only-the-gaps cannot tell a real absence from
 * a broken reader.
 */
const EXPECT = [
  // ── markup and measurement ───────────────────────────────────────────────
  ["Cloud / revision cloud", ["revu"], ["Revision cloud"], "the most-used markup on a drawing revision", { kinds: ["style"] }],
  ["Text box / callout / typewriter", ["revu", "acrobat"], ["callout", "^text$", "typewriter"], "the basic annotation set"],
  ["Text markup: highlight / underline / strikeout / squiggly", ["revu", "acrobat"], ["highlight", "underline", "strikeout", "squiggly"], "marking up existing document text"],
  ["Ink / pen", ["revu", "acrobat"], ["^pen$", "polyline"], "freehand redlining"],
  ["Eraser for ink", ["revu", "acrobat"], ["eraser"], "both products pair a pen with an eraser"],
  ["Measurement: length / area / perimeter", ["revu", "acrobat"], ["Length", "Perimeter", "^Area$"], "takeoff, the reason Revu is bought", { kinds: ["tool", "menu"] }],
  ["Measurement: count", ["revu"], ["count\\b"], "counting fixtures on a sheet"],
  ["Measurement: volume", ["revu"], ["volume", "^depth$"], "depth × area for excavation and concrete"],
  ["Measurement: angle / radius / diameter", ["revu"], ["radius", "diameter", "angular"], "Revu ships all three as separate TOOLS; Redline has them as measurement MODES"],
  ["Rise / drop on a linear takeoff", ["revu"], ["riseDrop"], "pipe or conduit running between floors"],
  ["Set scale / calibration", ["revu", "acrobat"], ["set ?scale", "calibrat", "regionscale", "Region Scale"], "a measurement without a scale is a number of points"],
  ["Dynamic Fill", ["revu"], ["dynamic ?fill"], "Revu's flood-fill area takeoff"],
  ["Cutouts / voids in an area", ["revu"], ["cutout"], "an opening subtracted from a measured area"],
  ["Sketch to Scale", ["revu"], ["sketch"], "drawing a shape at a known real-world size"],
  ["Spaces", ["revu"], ["space"], "Revu's room/zone model that measurements report against"],
  ["Snapshot / capture region", ["revu", "acrobat"], ["capture", "snapshot"], "copy a region of a drawing as an image"],
  ["Stamp", ["revu", "acrobat"], ["stamp"], "approval and review stamps"],
  ["Tool Chest / tool sets", ["revu"], ["takeoff hanger", "tool ?set", "toolbox"], "saved reusable markup tools"],
  ["Markups list with export", ["revu", "acrobat"], ["markup ?list", "markupList"], "the review deliverable"],
  ["Custom columns in the markups list", ["revu"], ["custom ?column", "markupCustomColumns"], "project-specific takeoff fields"],
  ["Markup status / review workflow", ["revu", "acrobat"], ["markupStatuses", "^status$"], "Accepted / Rejected on each markup"],
  ["Legend", ["revu"], ["legend"], "a key for a coloured takeoff"],
  ["Flags / punch items", ["revu"], ["flag"], "punch-list workflow"],
  ["File attachment on a markup", ["revu", "acrobat"], ["attachment"], "an RFI attached to the spot it concerns"],
  ["Audio / video / rich-media annotation", ["acrobat", "revu"], ["audio", "rich ?media", "movie"], "a site photo or a spoken note pinned to the spot it concerns"],
  ["Hatch / fill patterns", ["revu"], ["hatch"], "distinguishing takeoff regions by pattern, not only colour"],
  /*
   * ── ADDED 2026-09-23 FROM THE PARITY REVIEW (`docs/PARITY.md`) ────────────
   * Rows a Revu or Acrobat user reaches for that this list did not carry. Each
   * was added with its vendor citation in `SOURCES`, and each was checked
   * against Redline's measured surface BEFORE its status was believed — three of
   * them (visual search, e-signature, multi-document search) have their only
   * door on a panel no census drives, so their evidence is an `extra` and they
   * are hand-checked below.
   */
  ["Visual search (find a symbol by its picture)", ["revu"], ["search\\.visual", "visual ?search"], "finding every instance of a fixture symbol on a sheet, then counting them"],
  // ── documents and pages ──────────────────────────────────────────────────
  ["Insert / extract / replace pages", ["revu", "acrobat"], ["Extract Pages", "Replace Pages", "insertExternal", "insertBlank"], "basic page surgery"],
  ["Crop / rotate pages", ["revu", "acrobat"], ["Crop Pages", "page.crop", "page.rotate"], "basic page surgery"],
  ["Split document", ["revu", "acrobat"], ["Split Document", "batch.split"], "breaking a bid set apart"],
  ["Page labels / number pages", ["revu", "acrobat"], ["page ?label", "number ?pages", "setLabels"], "sheet numbers that are not page indices"],
  ["Headers & footers", ["revu", "acrobat"], ["header"], "issue stamps across a set"],
  ["Bates numbering", ["acrobat", "revu"], ["bates"], "legal-discovery page numbering"],
  /*
   * ⚠⚠ THE CAVEAT ON THIS ROW WAS DELIBERATELY EMPTIED 2026-09-07, AND THAT IS
   * WHAT MOVED IT TO `present` — `partial` IS `present` PLUS A CAVEAT
   * (see `withCaveat` below), so removing the text IS the status change.
   *
   * ⚠ TWO PARAGRAPHS LEFT FOR DIFFERENT REASONS AND ONLY ONE OF THEM IS "DONE":
   *   ¶1 THE GAP — `batch.watermark` now ships (engine, conductor action,
   *      `Automate ▸ Apply Watermark…`, 7 engine tests, a surface probe,
   *      and `NEVER_AUTO`). Genuinely closed.
   *   ¶2 THE KNOWLEDGE — RELOCATED to `docs/CONTENTS_PREPEND.md`, not deleted.
   *      The over/behind asymmetry, the run-order oracle, the 13-of-14
   *      measurement and the `pages` rationale all live there now.
   *
   * ⚠⚠ NOTHING IN THIS REGISTER POINTS AT THAT DOCUMENT. The owner ruled the
   * knowledge moves to `docs/` rather than changing the register mechanism,
   * and this comment is the only trace left here. The pointers a maintainer
   * will actually meet are in `engine/watermark/watermark.ts` and at the
   * `behind` site in `exportPdf.ts` — because somebody about to change this
   * feature opens those files and not `COMMAND_REGISTER.html`.
   */
  ["Watermark / background", ["acrobat", "revu"], ["watermark"], "DRAFT across every page"],
  ["Combine / stapler", ["revu", "acrobat"], ["combine", "stapler"], "merging many files into one document"],
  ["Compare documents", ["revu", "acrobat"], ["compare"], "what changed between two revisions"],
  ["Overlay pages", ["revu"], ["overlay"], "two sheets superimposed in colour"],
  ["Slip sheet", ["revu"], ["slip ?sheet", "slipSheet"], "replacing revised sheets while keeping markups"],
  ["Sets (multi-file sheet sets)", ["revu"], ["^Sets$", "set\\."], "a drawing set navigated as one document"],
  ["Stitching", ["revu"], ["stitch"], "joining scanned strips into one sheet"],
  ["Bookmarks", ["revu", "acrobat"], ["bookmark", "getOutline"], "navigating a large set"],
  ["Links / auto-link", ["revu", "acrobat"], ["link"], "callout-to-sheet hyperlinks"],
  ["Layers", ["revu", "acrobat"], ["layer"], "CAD layers surviving the export"],
  ["Document properties", ["revu", "acrobat"], ["document ?propert", "getProperties"], "title, author, subject"],
  ["Reduce file size / optimize", ["revu", "acrobat"], ["reduce file size", "optimi[sz]e"], "a 200 MB set that will not email"],
  ["Repair PDF", ["revu"], ["repair"], "opening a file another tool broke"],
  ["Spell check", ["revu", "acrobat"], ["spell"], "checking typed annotations"],
  ["Search across many documents", ["revu", "acrobat"], ["multi-document search"], "finding a keynote or tag across a whole bid set, not one sheet", { extra: [{ where: "Search panel ▸ scope: All Open Documents / Set (`ui/panels/SearchPanel.tsx`, `state/searchStore.ts`)", text: "multi-document search" }], caveat: "OPEN FILES AND A SET, NOT A FOLDER. The Search panel searches the current document, all open documents or a Set. ⚠ The Folder and Recents scopes — searching files that are NOT open — are listed DISABLED with the reason on screen (`SEARCH_SCOPE_DEFERRED` in `state/searchStore.ts`: they need a folder listing and a background index of unopened files), and so is Include Sub-Folders. Both vendors search a folder." }],
  ["Create PDF from other files (Office, images, CAD plug-ins, a PDF printer)", ["revu", "acrobat"], ["pdf printer", "pdfmaker", "revit", "autocad", "virtual printer"], "most sheets arrive as a Revit or AutoCAD export, not as a PDF"],
  // ── output and process ───────────────────────────────────────────────────
  ["Flatten / unflatten markups", ["revu", "acrobat"], ["flatten", "unflatten"], "burning markups so they print and cannot be edited"],
  ["Batch / Action Wizard", ["revu", "acrobat"], ["batch\\.", "automate"], "applying an operation across a set"],
  ["Print / batch print", ["revu", "acrobat"], ["print"], "the deliverable"],
  ["Export XFDF / FDF", ["revu", "acrobat"], ["xfdf", "fdf"], "markups exchanged with Revu"],
  /* ⚠ `markups? summary` added 2026-09-13: the working door is labelled
     `File ▸ Markups Summary (PDF)…`, which neither stem reaches, so the row stood
     on the action id alone. `Automate ▸ Summary Report…` is a soon() batch variant. */
  ["Summary report", ["revu", "acrobat"], ["summary ?report", "summaryReport", "markups? summary"], "a PDF report of the markups list"],
  ["Quantity Link to Excel", ["revu"], ["quantity ?link", "xlsx", "excel"], "Revu pushes takeoff quantities into a live spreadsheet"],
  ["Export to Word / Excel / PowerPoint", ["acrobat", "revu"], ["docx", "xlsx", "pptx"], "a schedule on a sheet wanted as a spreadsheet, or a spec as a document"],
  ["Export pages as images / text", ["revu", "acrobat"], ["png", "jpe?g", "text / html"], "a sheet into a report, or its text into a schedule", { kinds: ["menu", "action"] }],
  /* ⚠ `^Edit Text$` added 2026-09-23: §45.1 shipped in 0.7.2 B as `Edit ▸ PDF
     Content ▸ Edit Text`, and none of the three old stems reached that label, so
     the row read ABSENT over a shipped door — the false absent this file's header
     warns about, found by regenerating rather than by a control. */
  ["Edit page text and images", ["acrobat", "revu"], ["edit ?pdf", "editText", "replaceText", "^Edit Text$", "erase content"], "changing the underlying document, not annotating it", { caveat: "TEXT SHIPS, IMAGES DO NOT. `Edit ▸ PDF Content ▸ Edit Text` (§45.1, 0.7.2 B) changes a drawing's own text in its own font when the font has the glyphs, and otherwise re-draws the run in an embedded font the user picks (§45.1.3); `Edit ▸ PDF Content ▸ Erase Content` removes content. ⚠ What is NOT built: moving, resizing or replacing a page IMAGE, and paragraph reflow — a changed run does not re-wrap its neighbours. Probes: `probe-edittext.mjs`, `probe-edittextform.mjs`, `probe-erasecontent.mjs`." }],
  ["Redaction — mark", ["revu", "acrobat"], ["redact"], "marking content for removal"],
  ["Redaction — APPLY / burn", ["revu", "acrobat"], ["redact"], "actually removing the content, not covering it", { caveat: "APPLY SHIPS — §179, `engine/redaction/applyRedactions.ts`, reachable from the Redaction panel (`RedactionPanel.tsx`, `await applyRedactions(…)`) and `Document ▸ Apply Redactions…` (`MenuBar.tsx`, `label: "Apply Redactions…"`). It purges text, vector paths, images and annotations from the document's BYTES, and a page it cannot PROVE it redacted is refused BY NAME and left untouched. \u26a0\u26a0 CORRECTED 2026-09-11 \u2014 THAT SENTENCE WAS THIS CAVEAT'S FOURTH ERROR, AND IT IS THE SUBTLEST: \"purges images from the BYTES\" was true of an image's own samples (replaced by a 1\u00d71 pixel) and FALSE of everything hanging off it. Three Hazard-1 leaks were measured and closed that day, each with a working control in the same run: a page's `/Thumb` \u2014 a raster of the WHOLE page, so a picture of the redacted region \u2014 and a blanked image's `/SMask` and `/Alternates`, the latter being a second copy of the same artwork. \u25b6 `/Thumb` is STRIPPED and REPORTED (`thumbsStripped`, and the Redaction panel says so, driven by `probe-redactthumb.mjs`) on the owner's ruling: a thumbnail is a regenerable cache and the mark asked about what it depicts. The satellites are NOMINATED, so `sweepOrphans` deletes them only when nothing else reaches them and a SHARED mask survives. \u26a0\u26a0 PREVALENCE INVERTED THE PRIORITY: `/Thumb` is on 0 of 160 pages in `fixtures/` and `/SMask` on 15 \u2014 all fifteen on `FHES_Bid_Set_Drawings.pdf`. The leak that was reported is the rare one; the common one was found only by sweeping the SHAPE. Re-derive with `node --import tsx tools/fixture-scan/page-payloads.mjs fixtures/`; `/PieceInfo` is the one candidate still UNDECIDED, and needs a Bluebeam file to settle by looking. ✅ The APPEARANCE-STREAM DESCENT landed 2026-09-01, fitted per ISO 32000-1 §12.5.5. ✅ A mark clipping only PART of a text-free drawing markup TRIMS it; one carrying WORDS goes whole, because `/Contents` and `/RC` have no geometry. ✅ A form drawn MORE THAN ONCE is CLONED for the marked placement, and the page is refused if it cannot be cloned. ✅✅ CORRECTED 2026-09-07 — THE DESCENT HAS RUN ON A REAL REVU DOCUMENT, and the claim that it had not was this caveat's third error. `FHES_Bid_Set_Drawings.pdf` (`/Creator (Bluebeam Revu x64)`, read from RAW BYTES rather than through a library that rewrites metadata on load) carries form XObjects that show text, and `applyRedactions.formsReal.fixture.test.ts` redacts `/BBA2` on one page while leaving the identical form on the next untouched. Descending into it exposed a `/Differences` encoding this build had declined to read — which a fixture WE wrote could never have shown, because we emit the encoding we already support and it agrees with the code by construction. ⚠ What still stops short: a form this build cannot DECODE (Type3 glyph streams), or whose placement matrix cannot be inverted, still refuses the page BY NAME — rule 1, refuse rather than guess. ⚠ Still owed by a HUMAN rather than by code: `docs/REDACTION_FIXTURES_WANTED.md` items 3 (a scanned sheet) and 4 (an appearance stream scaled to fit its `/Rect`). Item 2 was satisfied on 2026-07-27, a month BEFORE it was asked for, and nobody noticed for six weeks. ⚠⚠ DO NOT QUOTE A FIXTURE COUNT FROM THIS SENTENCE — RE-DERIVE IT: `node --import tsx tools/fixture-scan/wanted.mjs fixtures/`. Re-derived 2026-09-11: 11 files, asks satisfied 1: 1 \u00b7 2: 1 \u00b7 3: 0 \u00b7 4: 0 \u2014 so 3 and 4 stand and the sentence above is confirmed rather than corrected. \u26a0 `fixtures/*.pdf` is gitignored, so a fresh clone satisfies nothing at all, and before the real sheets were copied in on 2026-09-11 that same command reported 0 for items 1 and 2 as well \u2014 true of the local tree and false about the ask. ⚠⚠ THIS CAVEAT HAS NOW BEEN WRONG FOUR TIMES: it read \"MARKS ONLY\" while apply shipped; it named a refusal that had been lifted; and it repeated a fixture census that `REDACTION_FIXTURES_WANTED.md` had itself STRUCK AS FALSE six days earlier — while citing that very document. Every one was a hand-written figure on a generated page. That is why the count above is a COMMAND and not a number." }],
  ["Search & redact (by word or pattern)", ["revu", "acrobat"], ["search.?and.?redact", "redact.?search", "pattern redact"], "every instance of a name or phone number, not one box at a time"],
  ["Remove hidden information / sanitize", ["acrobat", "revu"], ["sanitiz", "hidden info", "remove hidden"], "metadata, hidden layers and old revisions leaving with a set"],
  ["Form fields", ["revu", "acrobat"], ["form\\.", "^Forms$"], "fillable RFI and submittal forms"],
  ["Auto-detect form fields", ["revu", "acrobat"], ["detect ?fields", "auto.?form", "form recognition"], "turning a scanned RFI form into a fillable one"],
  ["Form & document JavaScript (calculations, validation)", ["revu", "acrobat"], ["javascript"], "a submittal form that totals itself"],
  ["Digital signatures", ["revu", "acrobat"], ["signature"], "sealing drawings"],
  ["Batch Sign & Seal", ["revu"], ["sign ?& ?seal", "batch\\.sign"], "an engineer's seal on every sheet of a set in one pass"],
  ["Request e-signatures (send for signature)", ["acrobat"], ["docusign", "send for signature"], "a contract or change order signed by someone who does not own the app", { kinds: ["menu", "action", "panel"], extra: [{ where: "Signatures panel ▸ Send for signature → `ui/DocusignSendDialog.tsx`", text: "docusign" }], caveat: "BUILT AND NEVER RUN AGAINST DOCUSIGN. `spec_hard.md` §H6b: OAuth with PKCE, the envelope body, the tab coordinate flip and the send dialog (which IS the confirmation — file, recipients, destination) are built and tested, and the Signatures panel opens it; `probe-docusign.mjs` drives the settings. ⚠⚠ §H6b.6's gate is a real envelope into DocuSign's DEMO environment, and it needs an integration key only the owner can obtain — so no envelope has ever been sent. It is DocuSign, not a signing service of our own: the recipient signs in DocuSign." }],
  ["Security / permissions — READ", ["revu", "acrobat"], ["security"], "seeing whether a file is locked"],
  /*
   * ⚠⚠ CAVEAT DELIBERATELY EMPTIED 2026-09-07 — AND THAT IS WHAT MOVED THE ROW.
   * `partial` IS `present` PLUS A CAVEAT, so deleting the text IS the status
   * change. The owner ruled it on this file's own rule at `withCaveat`: **`partial`
   * is a MEASURED CLAIM, not a hedge**, and "unverified against Acrobat"
   * describes OUR CONFIDENCE rather than an incomplete feature.
   *
   * ⚠ What the old caveat said, and why none of it survives here:
   *   "READ ONLY" — false since `security.set` shipped (AES-256 V5/R6,
   *     `NEVER_AUTO`, copy-now).
   *   "cannot OPEN a password-protected PDF at all" — false since the §H7
   *     password flow shipped earlier today.
   *   the feasibility notes (MD5/RC4 absent, SHA-256/AES-CBC present) — now
   *     history rather than a gap; the writer is built.
   *
   * ⚠⚠⚠ WHAT DOES NOT LIVE HERE, AND MUST NOT BE INFERRED FROM THE ROW:
   * markups inside an encrypted output CANNOT be read back by this app, and
   * NO conforming reader has opened anything we encrypt — `OWNER_ASKS` item 5
   * is open, the Boxes VM in DevEnv's 2026-08-14 proposal was never
   * provisioned. The disclosure lives in the product instead: the
   * `security.set` description (pinned by a test on the word CANNOT) and
   * `SecurityDialog`. A caller meets one or the other; the register carries
   * neither. ▶ The row is a statement about the PRODUCT, not about our
   * VERIFICATION, and that cuts both ways.
   */
  ["Security / permissions — SET", ["revu", "acrobat"], ["security"], "applying a password or print restriction"],
  ["Preflight / PDF standards check", ["acrobat"], ["preflight"], "archival and print compliance"],
  ["Print production: separations / output preview / colour conversion", ["acrobat"], ["separation", "output preview", "overprint", "convert colou?rs?"], "a set going to a print shop rather than a plotter"],
  /* ⚠ `preflight.check` only CHECKS conformance (kind: read). The conversion is
     `Export \u25b8 PDF/A\u2026`, a soon() placeholder — so this row must look at the
     menu, not the registry, or a checker reads as a converter. */
  ["Convert to PDF/A", ["acrobat", "revu"], ["pdf/?a"], "the archival deliverable itself, not a report about it", { kinds: ["menu"] }],
  ["OCR", ["revu", "acrobat"], ["ocr", "recogni[sz]e text"], "a scanned set is unsearchable without it"],
  ["Create PDF from scanner", ["acrobat", "revu"], ["scanner", "camera"], "paper into the set", { caveat: "CAMERA ONLY — the row is named for a SCANNER and this build cannot drive one. Checked by hand 2026-09-13: `Document ▸ Insert ▸ From Scanner/Camera…` opens `ScanDialog`, which acquires from a CAMERA and tells anyone who came for a scanner so in its own words — `scanDialogModel.ts` `scannerStatus()`: *\"This build cannot drive a scanner — the camera above is what it can acquire from.\"* — then points them at their OS scanning app plus `Document ▸ Insert ▸ Pages from PDF…`. ⚠ Scanner acquisition is §H5 Phase 2, hardware-blocked (`scanimage -L` found no scanner). ⚠⚠ Reported PRESENT until that day, on the strength of the word `camera` in the menu label: the product was more honest about this than the register was. ✅ RELEASE DECISION, owner 2026-09-13: camera capture is the 1.0 scope and scanner acquisition is DEFERRED past 1.0 (`RELEASE.md`, \"Decided 2026-09-13 — paper into a set\"). ⚠⚠ This row STAYS partial on purpose: it describes the product, and the product cannot drive a scanner. The release decision is what satisfies W3, not a change to this row." }],
  ["Scripting", ["revu"], ["script"], "Revu eXtreme's automation language"],
  ["Read Out Loud / text-to-speech", ["acrobat"], ["read ?out ?loud", "speech"], "an assistive-technology expectation on public work"],
  ["Accessibility: tag PDF / reading order", ["acrobat"], ["accessib", "reading ?order", "StructTree"], "a legal requirement on public work", { caveat: "CHECKS AND PRESERVES, DOES NOT TAG. §34 shipped in 0.7.2 B: `Document ▸ Accessibility…` authors the facts a person can supply (title, language), Preflight gained a PDF/UA-1 REPORT that never claims conformance and names the five rules no machine can judge, and redaction / Erase / Edit Text keep a tagged document tagged (`spec.md` §34.2). ⚠⚠ Tag GENERATION and a reading-order tool are a deliberate NO-GO (owner, 2026-09-18, `spec.md` §34.4): every drawing measured carried no structure at all, and a guessed tag is read aloud as fact. Probes: `probe-accessibility.mjs`, `probe-preflight.mjs`." }],
  ["PDF Portfolio", ["acrobat"], ["portfolio"], "a container of mixed file types"],
  // ── view and collaboration ───────────────────────────────────────────────
  ["Split view / side-by-side", ["revu", "acrobat"], ["side.?by.?side", "multiview"], "two sheets at once"],
  ["Synchronize views", ["revu"], ["synchroni"], "panning two sheets together"],
  ["Grid & snap", ["revu", "acrobat"], ["^Grid", "snap to"], "precise placement", { kinds: ["menu", "setting"] }],
  ["Rulers", ["revu", "acrobat"], ["ruler"], "on-screen measurement reference"],
  ["Loupe / magnifier", ["revu", "acrobat"], ["loupe", "magnif"], "Revu's inspection window"],
  ["Profiles (saved UI layouts)", ["revu"], ["^profile", "workspace"], "a takeoff profile vs a review profile", { extra: [{ where: "ui/ProfileSelect.tsx + state/profilesStore.ts", text: "profile workspace" }] }],
  ["Studio Sessions (live collaboration)", ["revu"], ["collaborat", "studio", "huddle"], "many reviewers on one document at once", { kinds: ["panel", "action"] }],
  ["Version history / checkout", ["revu"], ["version\\.", "Version Control"], "Revu Projects checkout/check-in"],
  ["3D model viewing", ["acrobat", "revu"], ["3d", "model"], "a 3D model attached to a sheet", { kinds: ["panel", "action"] }],
  /* ⚠ `kinds` narrowed to panel/action on 2026-09-23, when Huddle merged: the
     menu census then carried `Window ▸ Huddles`, an ENABLED item that only opens
     the panel, and the row read PRESENT on it while the panel itself is
     `preview`. The pending-note control caught it — a note saying "not shipped"
     sitting on a row the matcher called shipping. The panel's stage is the
     honest measure, exactly as on the Studio Sessions row. */
  ["Shared review / share for comments", ["acrobat"], ["shared review", "share for", "huddle"], "a reviewer who comments from a link without installing anything", { kinds: ["action", "panel"] }],
  ["Cloud document management (Studio Projects / Document Cloud)", ["revu", "acrobat"], ["plan ?room", "studio project", "document cloud"], "one current set in the cloud, checked out and back in", { kinds: ["menu", "action", "panel"] }],
  ["Cloud storage integrations (SharePoint, OneDrive, Box, Dropbox, Procore)", ["revu", "acrobat"], ["sharepoint", "onedrive", "dropbox", "procore", "projectwise"], "the set lives in the project's document system, not on a laptop"],
  ["Web and mobile apps", ["revu", "acrobat"], ["web viewer", "mobile"], "a site walk with a tablet, or a reviewer with only a browser", { kinds: ["menu", "action", "panel"] }],
  ["AI assistant (ask about or act on a document)", ["acrobat", "revu"], ["ai\\.ask", "^AI$"], "summarising a spec or checking a set without reading every page", { kinds: ["panel", "action"] }],
];

/*
 * ## THE HAND CHECKS — what "check each by hand" found, 2026-09-13
 *
 * The EVIDENCE-QUALITY GUARD below lists every PRESENT row standing on one hit
 * and says *"a row listed here has been checked by hand or it has not been
 * checked at all"* — but gave no way to tell which. Fourteen were listed. All
 * fourteen were checked on 2026-09-13: four left the list because the check
 * found the TOOL was wrong (the label-only signpost match above hid the real
 * Reduce / Repair doors; Summary's door is labelled "Markups Summary"; the
 * scanner row is camera-only and is now PARTIAL). The ten below are real, and
 * thin only because their door is a surface no census reaches — a panel field,
 * a picker, a settings section, a precision field.
 *
 * ⚠ This does NOT silence the guard. Checked rows are still printed, with the
 * date and the door, and an UNCHECKED thin row prints separately and louder —
 * which is the point: a NEW thin row must not hide among ten known ones.
 * ⚠ A check is dated because it goes stale. Re-check when the door moves.
 */
const CHECKED_ON = "2026-09-13";
const CHECKED = {
  "Cloud / revision cloud": "the line-style picker in the Properties bar (`PropertiesBar.tsx`, `LINE_STYLE_OPTS`), and per-tool defaults in Settings",
  "Measurement: volume": "Measurements panel → the editable Depth field on a selected measurement (`MeasurementsPanel.tsx`, `setDepth`)",
  "Rise / drop on a linear takeoff": "Measurements panel → the Rise/Drop field (`MeasurementsPanel.tsx`, `setRiseDrop`)",
  "Sketch to Scale": "§138 — the precision field that opens while a drawing tool is active, with the on-canvas hint to type a length (`Viewport.tsx`); Ortho in Settings",
  "Custom columns in the markups list": "Settings → Markups List custom columns (`SettingsPanel.tsx`), rendered by `MarkupsListPanel.tsx`",
  "Bates numbering": "Settings → Bates numbering (`SettingsPanel.tsx`), resolved by the `{bates}` dynamic-stamp token, which advances on commit (`engine/tools/tools.ts`)",
  "Spell check": "`Document ▸ Check Spelling…` opens `SpellCheckDialog` — markup text only in this slice",
  "PDF Portfolio": "Sets panel → package, via `packageSet`: `/Names/EmbeddedFiles` plus a `/Collection` catalog entry plus a cover page (`engine/sets/publish.ts`)",
  "Rulers": "`View ▸ Rulers`, a checked toggle",
  "Profiles (saved UI layouts)": "`<ProfileSelect>` in the menu bar; a profile is a snapshot of UserSettings — not the dock layout, which is v1 scope (`state/profilesStore.ts`)",
};
/*
 * ⚠ The 2026-09-23 checks, made while adding the parity rows — a separate date
 * because a check is a measurement with a date on it, and these three were made
 * ten days after the ten above. Two of them are rows that went from absent or
 * signposted to present simply because the censuses were REGENERATED: the
 * committed JSON predated 0.7.2 B.
 */
const CHECKED_2 = {
  "Visual search (find a symbol by its picture)": "Search panel → the Visual tab (`ui/panels/SearchPanel.tsx`), matching by shape in `engine/search/visualMatch.ts`, with Apply Count Measurement to Checked on the results. ⚠ Unit-tested (`visualMatch.test.ts`) and NOT driven by any probe — a sweep of `tools/canvas-drive/` for it found nothing",
  "Convert to PDF/A": "`File ▸ Save a Copy as PDF/A…` (§58.1, 0.7.2 B) — PDF/A-3b, veraPDF-checked (`pdfa.veraPdf.test.ts`, `probe-pdfa.mjs`). ⚠ `File ▸ Export ▸ PDF/A…` is still a `soon()` placeholder beside it; the working door is the Save a Copy one",
  "Scripting": "`Automate ▸ Script…` opens `MacroRunnerDialog` — a RECORDED macro of conductor actions replayed over many files (§39, `batch.macro`, `probe-macrobatch.mjs`). ⚠ A macro is a list of actions, not a language with variables or control flow; Revu's Script Manager is closer to this than to JavaScript, and form/document JavaScript is its own row",
};
for (const [k, v] of Object.entries(CHECKED_2)) CHECKED[k] = v;
const CHECKED_ON_OF = (op) => (op in CHECKED_2 ? "2026-09-23" : CHECKED_ON);

/*
 * ## THE WORK THAT IS ELSEWHERE — unreleased on main, on a branch, or planned
 *
 * Status is measured on the tree the censuses ran on, so a capability built on
 * an unmerged branch reads exactly like one nobody has started — and one merged
 * behind a `preview` panel reads as signposted until it is promoted. That is the
 * right MEASUREMENT and the wrong impression, so a row may carry a note naming
 * where the work is. ⚠ It never changes the status — a branch is not shipped,
 * and the controls below refuse a note on a row that already ships.
 */
const PENDING = {
  "Studio Sessions (live collaboration)": "⏳ HUDDLE — built and MERGED TO `main` (H1.1–H1.9, at 117364fb), not yet released: it ships in 0.7.3. Several documents per Huddle, invite + code, finish / freeze / archive / download, and carry-back of the final markups (`spec.md` §63, `docs/COLLAB_PLAN.md`). ⚠ The measured status stays Signposted because the Huddles panel is `preview` (`activityPanels.ts`): self-hosted Huddles are the 0.7.3 product, and cloud Huddles need per-person accounts that do not exist yet (§63.9).",
  "Shared review / share for comments": "⏳ HUDDLE — on `main`, unreleased, ships in 0.7.3 — is the nearest thing: an invited, time-boxed review round that is finished and archived. It is a live session on a Redline server rather than Acrobat's asynchronous vendor-cloud link, and a browser guest with no install waits on the web build (phase W, §63.13).",
  "Cloud document management (Studio Projects / Document Cloud)": "⏳ PLAN ROOM — 0.7.4, specified as `spec.md` §64. The server half is on the servers repo's `main` (16438cf); the Redline client is being built on branch `next/planroom`. The local Version Control panel on `main` is deliberately NOT this: it stays local (§H2.1).",
  "Web and mobile apps": "⏳ A browser build exists and is `preview` — `docs/COLLAB_PLAN.md` counts 134 `hasTauri()` guards across 20 modules and schedules finishing it as phase W, the prerequisite for Huddle browser guests (§63.13). No mobile app is planned.",
};

/*
 * ## THE CITATIONS — what each vendor's own documentation says, read on `CITED_ON`
 *
 * Keyed by row, then by product tag. A value is a URL, or `{ url, note }` where
 * the note says what the vendor claims IN OUR WORDS — the tier it needs, or how
 * far short of the row it stops. ⚠ Summaries only, never vendor text.
 * ⚠ The controls below refuse a source on a row that does not claim that product,
 * a source for a row that does not exist, and a URL off the vendor's own domain.
 * An uncited tag is allowed and PRINTED — it is an opinion, labelled as one.
 */
const CITED_ON = "2026-09-23";
const VENDOR_HOST = { revu: /(^|\.)bluebeam\.com$/, acrobat: /(^|\.)adobe\.com$/ };
const cite = (s) => (typeof s === "string" ? { url: s, note: null } : { url: s.url, note: s.note ?? null });
const R = "https://support.bluebeam.com/user-manual";
const BB = "https://support.bluebeam.com";
/* Revu 21's plan-by-plan table. ⚠ Bluebeam's own pages DISAGREE with it about
   the plan for OCR, redaction, automatic form creation and scripting — the
   manual pages say Complete/Max where the table says all plans (or, for
   scripting, Max only). Those notes say so rather than pick one. */
const SF = `${BB}/revu/subscription/subscription-features.html`;
const A = "https://helpx.adobe.com/acrobat";
const REVIEW = `${A}/desktop/share-and-review-documents`;
const EDIT = `${A}/desktop/edit-documents`;
const PLANS_DISAGREE = "Bluebeam's own pages disagree on the plan: the plan table says every plan, this manual page says Complete or Max";
const SOURCES = {
  "Cloud / revision cloud": { revu: `${R}/menus/tools/tools-menu.html` },
  "Text box / callout / typewriter": { revu: `${R}/menus/tools/tools-menu.html`, acrobat: `${REVIEW}/review-documents/add-callouts.html` },
  "Text markup: highlight / underline / strikeout / squiggly": { revu: `${R}/menus/tools/edit-review-text.html`, acrobat: `${REVIEW}/review-documents/add-markups.html` },
  "Ink / pen": { revu: `${R}/menus/tools/pen-tool.html`, acrobat: `${REVIEW}/review-documents/add-shapes-drawings.html` },
  "Eraser for ink": { revu: `${R}/menus/tools/eraser-tool.html`, acrobat: `${REVIEW}/review-documents/add-shapes-drawings.html` },
  "Measurement: length / area / perimeter": {
    revu: { url: `${R}/menus/tools/measure-tool.html`, note: "the Basics plan measures length and area only; perimeter and the rest need Core or above" },
    acrobat: { url: `${A}/using/grids-guides-measurements-pdfs.html`, note: "distance, perimeter and area, placed as comments and exportable to CSV — no count or volume; Adobe does not say which plan includes it" },
  },
  "Measurement: count": { revu: { url: `${R}/menus/tools/count-tool.html`, note: "Core plan or above" } },
  "Measurement: volume": { revu: { url: `${R}/menus/tools/measure-tool.html`, note: "Core plan or above" } },
  "Measurement: angle / radius / diameter": { revu: { url: `${R}/menus/tools/measure-tool.html`, note: "Core plan or above" } },
  "Rise / drop on a linear takeoff": { revu: { url: `${R}/menus/window/measurements-panel.html`, note: "Core plan or above" } },
  "Set scale / calibration": {
    revu: `${R}/menus/tools/set-page-scale.html`,
    acrobat: { url: `${A}/using/grids-guides-measurements-pdfs.html`, note: "a scale RATIO typed in, or the scale stored in the document; calibrating by drawing a known length is not described" },
  },
  "Dynamic Fill": { revu: { url: `${R}/menus/tools/dynamic-fill.html`, note: "Complete plan or above" } },
  "Cutouts / voids in an area": { revu: `${R}/menus/tools/cutout-tool.html` },
  "Sketch to Scale": { revu: { url: SF, note: "Core plan or above" } },
  "Spaces": { revu: `${R}/menus/window/create-edit-spaces.html` },
  "Snapshot / capture region": { revu: `${R}/menus/edit/snapshot.html` },
  "Stamp": { revu: `${R}/menus/tools/stamp-tool.html`, acrobat: { url: `${REVIEW}/use-stamps/create-custom-stamps.html`, note: "a dynamic stamp is a form field with a JavaScript calculation behind it" } },
  "Tool Chest / tool sets": { revu: `${R}/menus/window/tool-chest-panel.html` },
  "Markups list with export": {
    revu: { url: `${R}/menus/window/markups-list.html`, note: "the Basics plan exports a PDF summary only; CSV and XML need Core or above" },
    acrobat: `${REVIEW}/manage-reviews/view-comments.html`,
  },
  "Custom columns in the markups list": { revu: { url: `${R}/menus/window/custom-columns.html`, note: "formula columns need Core or above" } },
  "Markup status / review workflow": {
    revu: { url: `${R}/menus/window/custom-status.html`, note: "custom statuses need Core or above" },
    acrobat: { url: `${REVIEW}/manage-reviews/unread-resolve-comments.html`, note: "resolve, checkmark and unread on a comment; an Accepted / Rejected status set is not named on the current page" },
  },
  "Legend": { revu: { url: `${R}/menus/tools/markups-legend.html`, note: "Core plan or above" } },
  "Flags / punch items": { revu: `${R}/menus/window/flags.html` },
  "File attachment on a markup": {
    revu: { url: SF, note: "the plan table lists embedding file attachments; a per-markup attachment tool is not described on the pages read" },
    acrobat: `${REVIEW}/review-documents/add-attachment-comments.html`,
  },
  "Audio / video / rich-media annotation": {
    acrobat: { url: `${REVIEW}/review-documents/comments-to-video.html`, note: "comments ON a video need Pro; audio only as an attached clip — no record-audio tool is documented" },
    revu: { url: `${R}/menus/tools/embedded-markup-media.html`, note: "photos (and, on Core or above, video) recorded into a markup; no audio markup was found" },
  },
  "Hatch / fill patterns": { revu: { url: `${R}/toolbars/hatch-patterns.html`, note: "Core plan or above" } },
  "Visual search (find a symbol by its picture)": { revu: { url: `${BB}/revu/features/visual-search-overview.html`, note: "Core plan or above; Count can be applied to the results" } },
  "Insert / extract / replace pages": { revu: `${R}/menus/document/document-menu.html`, acrobat: `${EDIT}/organize-pages/extract-pages.html` },
  "Crop / rotate pages": { revu: `${R}/menus/document/document-menu.html`, acrobat: `${EDIT}/organize-pages/crop-pages.html` },
  "Split document": { revu: `${R}/menus/document/document-menu.html`, acrobat: `${EDIT}/organize-pages/split-pdfs.html` },
  "Page labels / number pages": { revu: { url: `${R}/menus/window/edit-page-labels-page-numbers.html`, note: "labels read automatically from a region of the page need Core or above" }, acrobat: `${EDIT}/organize-pages/renumber-pages.html` },
  "Headers & footers": { revu: `${R}/menus/document/create-headers-footers.html`, acrobat: `${EDIT}/use-headers-and-footers/add-header-footer.html` },
  "Bates numbering": { acrobat: { url: `${EDIT}/apply-bates-numbering/add-bates.html`, note: "Pro only" }, revu: { url: `${R}/menus/document/create-headers-footers.html`, note: "part of Headers & Footers" } },
  "Watermark / background": {
    acrobat: `${EDIT}/add-backgrounds-and-watermarks/add-watermarks.html`,
    revu: { url: `${BB}/revu/how-to/tips-and-tricks/add-a-watermark.html`, note: "no dedicated command — Bluebeam's documented method is a custom stamp, flattened" },
  },
  "Combine / stapler": { revu: `${BB}/revu/features/bluebeam-stapler-wizard-overview.html`, acrobat: `${EDIT}/combine-files/combine-files.html` },
  "Compare documents": { revu: { url: `${R}/menus/document/compare-documents.html`, note: "Core plan or above; Auto Align since 21.1" }, acrobat: { url: `${A}/using/compare-documents.html`, note: "Pro only" } },
  "Overlay pages": { revu: { url: `${R}/menus/document/overlay-pages.html`, note: "Core plan or above" } },
  "Slip sheet": { revu: { url: `${R}/menus/batch/slip-sheet.html`, note: "Complete plan or above" } },
  "Sets (multi-file sheet sets)": { revu: { url: SF, note: "opening a Set on every plan; creating one needs Core or above" } },
  "Stitching": { revu: { url: `${R}/menus/document/stitching.html`, note: "the Max plan only" } },
  "Bookmarks": { revu: `${R}/menus/document/document-menu.html`, acrobat: `${A}/using/page-thumbnails-bookmarks-pdfs.html` },
  "Links / auto-link": { revu: { url: `${R}/menus/batch/link.html`, note: "Batch Link needs Complete or above" }, acrobat: `${EDIT}/use-links-and-attachments/link-web-pages.html` },
  "Layers": { revu: `${R}/menus/window/layers-panel.html`, acrobat: `${EDIT}/pdf-layers/manage-layers.html` },
  "Document properties": { revu: `${R}/menus/document/document-menu.html` },
  "Reduce file size / optimize": { revu: `${R}/menus/document/reduce-file-size.html`, acrobat: `${A}/desktop/create-documents/optimize-pdfs/pdf-optimizer-settings.html` },
  "Repair PDF": { revu: `${R}/menus/document/repair.html` },
  "Spell check": {
    revu: { url: `${R}/menus/edit/spell-check.html`, note: "markups and form fields are corrected; the PDF's own text is only flagged" },
    acrobat: { url: `${EDIT}/edit-text-in-pdfs/spell-check.html`, note: "comments and form fields" },
  },
  "Search across many documents": {
    revu: { url: `${R}/menus/window/search-panel.html`, note: "open files, a Set, a folder with its subfolders, Recents, or a Studio Project" },
    acrobat: { url: `${A}/using/searching-pdfs.html`, note: "across many PDFs; building a catalog index needs Pro" },
  },
  "Create PDF from other files (Office, images, CAD plug-ins, a PDF printer)": {
    revu: { url: `${BB}/revu/how-to/enable-bluebeam-plugins.html`, note: "plug-ins for AutoCAD, Revit, Navisworks, SolidWorks and Office (Core or above), plus a PDF printer for any Windows program" },
    acrobat: `${A}/desktop/create-documents/create-pdfs/convert-to-pdf.html`,
  },
  "Flatten / unflatten markups": { revu: `${R}/menus/batch/batch-menu.html` },
  "Batch / Action Wizard": { revu: `${R}/menus/batch/batch-menu.html`, acrobat: { url: `${A}/using/action-wizard-acrobat-pro.html`, note: "Pro only" } },
  "Print / batch print": { revu: `${R}/menus/batch/batch-menu.html` },
  "Export XFDF / FDF": {
    revu: { url: `${R}/menus/window/markups-list.html`, note: "markups export as FDF or Bluebeam's own BAX; XFDF is not named on the page read" },
    acrobat: `${A}/using/importing-exporting-comments.html`,
  },
  "Summary report": { revu: `${R}/menus/window/markups-list.html`, acrobat: { url: `${REVIEW}/manage-reviews/view-comments.html`, note: "a comment summary" } },
  "Quantity Link to Excel": { revu: { url: `${BB}/revu/how-to/enable-quantity-link.html`, note: "Complete plan or above" } },
  "Export to Word / Excel / PowerPoint": { acrobat: `${A}/using/exporting-pdfs-file-formats.html`, revu: `${R}/menus/file/export-documents.html` },
  "Export pages as images / text": { revu: `${R}/menus/file/export-documents.html`, acrobat: `${A}/desktop/save-export-documents/convert-to-other-formats/pdfs-to-image-formats.html` },
  "Edit page text and images": {
    acrobat: { url: `${EDIT}/edit-text-in-pdfs/modify-text.html`, note: "text and images, Standard and above" },
    revu: { url: `${R}/menus/tools/edit-review-text.html`, note: "text only, and minor changes only — it does not reflow or wrap, and is refused on a signed PDF" },
  },
  "Redaction — mark": { revu: { url: `${R}/menus/edit/redaction.html`, note: PLANS_DISAGREE }, acrobat: { url: `${A}/desktop/protect-documents/redact-pdfs/redact.html`, note: "Pro only" } },
  "Redaction — APPLY / burn": { revu: { url: `${R}/menus/edit/redaction.html`, note: PLANS_DISAGREE }, acrobat: { url: `${A}/desktop/protect-documents/redact-pdfs/redact.html`, note: "Pro only" } },
  "Search & redact (by word or pattern)": {
    revu: { url: `${R}/menus/window/search-panel.html`, note: "search results can be marked for redaction; no pattern or regular-expression search is documented" },
    acrobat: { url: `${A}/desktop/protect-documents/redact-pdfs/redact-text.html`, note: "Pro only; words, phrases or a Patterns option" },
  },
  "Remove hidden information / sanitize": {
    acrobat: { url: `${A}/desktop/protect-documents/redact-pdfs/sanitize.html`, note: "Pro only" },
    revu: { url: `${R}/menus/edit/redaction.html`, note: "only as a metadata-removal option inside redaction; no standalone sanitize tool was found" },
  },
  "Form fields": { revu: `${R}/menus/tools/create-forms.html`, acrobat: `${A}/desktop/work-with-pdf-forms/explore-basics/forms-overview.html` },
  "Auto-detect form fields": { revu: { url: `${R}/menus/tools/create-forms.html`, note: PLANS_DISAGREE }, acrobat: `${A}/desktop/work-with-pdf-forms/create-forms/convert-to-forms.html` },
  "Form & document JavaScript (calculations, validation)": { revu: `${R}/menus/tools/javascript.html`, acrobat: `${A}/desktop/work-with-pdf-forms/customize-form-fields/set-calculation-fields.html` },
  "Digital signatures": { revu: `${R}/menus/tools/digital-signatures.html`, acrobat: `${A}/desktop/e-sign-documents/fill-sign-documents/add-digital-sign.html` },
  "Batch Sign & Seal": { revu: { url: `${R}/menus/batch/sign-seal.html`, note: "Complete plan or above" } },
  "Request e-signatures (send for signature)": { acrobat: { url: `${A}/desktop/e-sign-documents/fill-sign-documents/add-esign.html`, note: "Acrobat Sign, from Standard up; bulk send needs Pro" } },
  "Security / permissions — READ": { revu: `${R}/menus/document/security.html`, acrobat: `${A}/desktop/protect-documents/protect-with-passwords/encrypt-pdfs-with-password.html` },
  "Security / permissions — SET": { revu: `${R}/menus/document/security.html`, acrobat: `${A}/desktop/protect-documents/protect-with-passwords/encrypt-pdfs-with-password.html` },
  "Preflight / PDF standards check": { acrobat: { url: `${A}/using/preflight-profiles-acrobat-pro.html`, note: "Pro only" } },
  "Print production: separations / output preview / colour conversion": { acrobat: { url: `${A}/using/print-production-tools-overview-acrobat.html`, note: "Pro only" } },
  "Convert to PDF/A": { acrobat: { url: `${A}/using/pdf-x-pdf-a-pdf.html`, note: "Pro only; PDF/X and PDF/E too" }, revu: { url: `${R}/menus/document/pdf-a.html`, note: "PDF/A-1b only, verify and convert" } },
  "OCR": { revu: { url: `${R}/menus/document/ocr.html`, note: PLANS_DISAGREE }, acrobat: `${A}/desktop/create-documents/scan-documents-to-pdfs/recognize-text.html` },
  "Create PDF from scanner": { acrobat: `${A}/desktop/create-documents/scan-documents-to-pdfs/scan.html`, revu: `${R}/menus/document/document-menu.html` },
  "Scripting": { revu: { url: `${R}/menus/document/use-scripts.html`, note: "Bluebeam's own pages disagree on the plan: Complete and Max here, Max only in the plan table" } },
  "Read Out Loud / text-to-speech": { acrobat: `${A}/using/reading-pdfs-reflow-accessibility-features.html` },
  "Accessibility: tag PDF / reading order": { acrobat: { url: `${A}/using/create-verify-pdf-accessibility.html`, note: "Pro only; the checker, a Reading Order tool and cloud auto-tagging" } },
  "PDF Portfolio": { acrobat: `${A}/using/create-customize-pdf-portfolios.html` },
  "Split view / side-by-side": { revu: `${BB}/revu/how-to/split-sync-and-unsplit-views.html`, acrobat: `${A}/using/adjusting-pdf-views.html` },
  "Synchronize views": { revu: `${BB}/revu/how-to/split-sync-and-unsplit-views.html` },
  "Grid & snap": { revu: `${R}/grids.html`, acrobat: `${A}/using/grids-guides-measurements-pdfs.html` },
  "Rulers": { revu: `${R}/menus/view/view-menu.html`, acrobat: `${A}/using/grids-guides-measurements-pdfs.html` },
  "Loupe / magnifier": { acrobat: `${A}/using/adjusting-pdf-views.html` },
  "Profiles (saved UI layouts)": { revu: `${R}/menus/revu/profiles.html` },
  "Studio Sessions (live collaboration)": { revu: { url: `${R}/menus/window/studio-panel-session.html`, note: "joining a Session on every plan; creating one needs Core or above" } },
  "Version history / checkout": { revu: `${R}/menus/window/revision-history.html` },
  "3D model viewing": { acrobat: { url: `${A}/using/displaying-3d-models-pdfs.html`, note: "still supported, but 3D is off by default and each document must be trusted" }, revu: `${BB}/revu/features/3d-pdfs.html` },
  "Shared review / share for comments": { acrobat: { url: `${REVIEW}/share-documents/share-pdfs.html`, note: "a cloud link; reviewers comment in a browser without signing in" } },
  "Cloud document management (Studio Projects / Document Cloud)": { revu: `${R}/menus/window/studio-panel-project.html`, acrobat: { url: "https://www.adobe.com/acrobat/pricing/compare-versions.html", note: "cloud storage with every paid plan" } },
  "Cloud storage integrations (SharePoint, OneDrive, Box, Dropbox, Procore)": {
    revu: { url: `${BB}/bluebeam-cloud/resources/compatibility-and-integrations.html`, note: "the web app reaches SharePoint Online, Dropbox and Box; Procore, ACC and ProjectWise through Bluebeam's integrations directory" },
    acrobat: { url: `${A}/using/access-sharepoint-files.html`, note: "SharePoint and Google Drive read; OneDrive, Box and Dropbox have their own pages" },
  },
  "Web and mobile apps": { revu: `${BB}/bluebeam-cloud/resources/bluebeam-cloud-features.html`, acrobat: "https://www.adobe.com/acrobat/pricing/compare-versions.html" },
  "AI assistant (ask about or act on a document)": {
    acrobat: { url: `${A}/desktop/use-acrobat-ai/get-started-with-generative-ai/acrobat-ai-overview.html`, note: "AI Assistant is NOT in Pro or Standard — it comes with Studio or as a paid add-on" },
    revu: { url: `${BB}/revu/resources/revu-mcp.html`, note: "the Max plan only: an MCP server lets an outside AI model search a document and add or edit markups; Smart Review and Smart Overlay are Max previews" },
  },
};

/* ── CONTROLS ─────────────────────────────────────────────────────────────── */
/* ⚠ `cloud`, `depth` and `bates` are here BECAUSE each was reported absent by an
   earlier version of this file and each was wrong — a line style, a markup
   field and a settings group respectively. A control list is worth most when it
   remembers the specific ways the reader has already been incomplete. */
const MUST_FIND = ["cloud", "measure", "flatten", "redact", "bookmark", "layer", "compare", "overlay", "stitch", "space", "^depth$", "bates"];
const MUST_NOT_FIND = ["zzznotacommand", "flimflamulator"];

/*
 * ⚠⚠ THE SIGNPOST CONTROLS, BOTH DIRECTIONS, PINNED TO THE COLLISION THAT HAPPENED.
 * A control that only proves a placeholder is SEEN passes a matcher that matches
 * too much by construction — which is exactly how the label-only version hid
 * three real doors while every existing control stayed green.
 */
const item = (m, l) => menuItems.find((i) => i.menu === m && i.label === l);
{
  const realDoor = item("Document", "Reduce File Size…");
  const placeholder = item("Automate", "Reduce File Size…");
  if (!realDoor || !placeholder) throw new Error("register-gaps: CONTROL FAILED — the Reduce File Size… pair is not in the menu census; the signpost controls below measure nothing. Re-drive `npm run census:menu`.");
  if (realDoor.disabled) throw new Error("register-gaps: CONTROL FAILED — `Document ▸ Reduce File Size…` is DISABLED in the census, so it was driven with NO DOCUMENT OPEN. Every doc-gated real door then reads as a signpost. Re-drive the menu census with a document open.");
  const cls = (m, l) => corpus.find((c) => c.kind === "menu" && c.where === `${m} ▸ ${l}`)?.unbuilt;
  if (cls("Document", "Reduce File Size…") !== false) throw new Error("register-gaps: CONTROL FAILED — a WORKING door (`Document ▸ Reduce File Size…`) is classified unbuilt: signposts are being matched by label alone again.");
  if (cls("Automate", "Reduce File Size…") !== true) throw new Error("register-gaps: CONTROL FAILED — a `soon()` placeholder (`Automate ▸ Reduce File Size…`) is classified BUILT: the signpost discriminator cannot see placeholders at all.");
  /* ⚠ SIZE FIRST: every signposted label must reach at least one disabled item,
     or the regex over MenuBar.tsx and the driven census disagree about what a
     placeholder is. */
  /* ⚠ `/coming soon/i` is excluded for the reason `menu-census.mjs` already
     excludes it from its own reachability check: those placeholders are not in a
     menu-bar menu (e.g. "Toolbar options — coming soon"), so the driven menu walk
     never reaches them. Mirrored, not reinvented — this control fired on exactly
     that label the first time it ran. */
  const orphan = [...signposted].filter((l) => !/coming soon/i.test(l) && !menuItems.some((i) => i.label === l && i.disabled === true));
  if (orphan.length) throw new Error(`register-gaps: CONTROL FAILED — soon() labels with NO disabled item in the driven census: ${orphan.join(", ")}.`);
}

const controlsFound = MUST_FIND.filter((t) => find([t]).hits.length > 0);
const controlsMissing = MUST_FIND.filter((t) => find([t]).hits.length === 0);
const falsePositives = MUST_NOT_FIND.filter((t) => find([t]).hits.length > 0);
if (controlsMissing.length) throw new Error(`register-gaps: CONTROL FAILED — these must be findable and were not: ${controlsMissing.join(", ")}. The corpus or the matcher is broken and every ABSENT below is an artefact.`);
if (falsePositives.length) throw new Error(`register-gaps: CONTROL FAILED — invented terms matched: ${falsePositives.join(", ")}. The matcher matches anything and every PRESENT below is an artefact.`);

/*
 * ⚠ THE SUBSTRING-BLEED CONTROL. Each pair is [term, a real surface string that
 * CONTAINS it but does not mean it]. If the term matches, the matcher has lost
 * its word boundaries and PRESENT rows cannot be trusted.
 */
const BLEED = [["angle", "Rectangle"], ["arc", "Search"], ["area", "Rearrange"]];
const bled = BLEED.filter(([term, host]) => new RegExp(/[$^\\]/.test(term) ? term : `\\b${term}\\b`, "i").test(host));
if (bled.length) throw new Error(`register-gaps: CONTROL FAILED — substring bleed: ${bled.map(([t, h]) => `"${t}" matched "${h}"`).join("; ")}. Word boundaries are gone and every PRESENT is suspect.`);

const rows = EXPECT.map(([op, products, patterns, why, opts = {}]) => {
  const r = find(patterns, opts);
  /*
   * ⚠⚠ **`partial` IS A MEASURED CLAIM, NOT A HEDGE.** Every caveat below cites
   * the file and line that says the capability stops short. Redaction is the one
   * that matters: the tool MARKS and nothing APPLIES, so a row called
   * "Redaction (mark and apply)" reading PRESENT — which is what this file
   * emitted before 2026-08-30 — told a reader that content was being removed
   * when the product's own panel says it is "still extractable". A binary
   * present/absent cannot express that, and the gap it hides is a security one.
   */
  const status = opts.caveat && r.status === "present" ? "partial" : r.status;
  return {
    op, products, why, status,
    caveat: opts.caveat ?? null,
    /* One entry per product tag, `null` where nobody could cite it. */
    sources: Object.fromEntries(products.map((p) => [p, SOURCES[op]?.[p] ? { readOn: CITED_ON, ...cite(SOURCES[op][p]) } : null])),
    pending: PENDING[op] ?? null,
    checked: CHECKED[op] ? `${CHECKED_ON_OF(op)} — ${CHECKED[op]}` : null,
    evidence: [...new Set(r.built.length ? r.built.map((h) => h.where) : r.hits.map((h) => h.where))].slice(0, 6),
    signpostedAs: r.status === "signposted" ? [...new Set(r.hits.map((h) => h.where))] : [],
  };
});

/*
 * ⚠ **EVIDENCE-QUALITY GUARD.** A PRESENT row standing on a single hit is how
 * every false positive here got through — one menu label containing the right
 * word. It is not always wrong (a line style is one hit and is correct), so this
 * PRINTS rather than throws; a row listed here has been checked by hand or it
 * has not been checked at all.
 */
const thin = rows.filter((r) => r.status === "present" && r.evidence.length === 1);
/* ⚠ A check keyed by an op that no longer exists is a stale entry, and it would
   attach to nothing SILENTLY — a typo here would read as "checked" nowhere. */
const staleChecks = Object.keys(CHECKED).filter((op) => !rows.some((r) => r.op === op));
if (staleChecks.length) throw new Error(`register-gaps: CONTROL FAILED — hand checks name rows that do not exist: ${staleChecks.join(", ")}`);
const thinUnchecked = thin.filter((r) => !r.checked);

/*
 * ⚠⚠ THE CITATION CONTROLS — the same two failure shapes as `CHECKED`, plus the
 * one a citation adds. A source keyed by an op that no longer exists attaches to
 * nothing SILENTLY; a source for a product the row does not claim is the register
 * contradicting itself (the tag says Revu only, the link says Acrobat too); and a
 * source that is not the vendor's own page is not a citation of the vendor.
 */
const staleSources = Object.keys(SOURCES).filter((op) => !rows.some((r) => r.op === op));
if (staleSources.length) throw new Error(`register-gaps: CONTROL FAILED — sources name rows that do not exist: ${staleSources.join(", ")}`);
const strayProducts = rows.flatMap((r) => Object.keys(SOURCES[r.op] ?? {}).filter((p) => !r.products.includes(p)).map((p) => `${r.op} (${p})`));
if (strayProducts.length) throw new Error(`register-gaps: CONTROL FAILED — a source cites a product its row does not claim: ${strayProducts.join("; ")}. Add the tag or drop the source.`);
const offVendor = rows.flatMap((r) => Object.entries(r.sources).filter(([p, s]) => s && !VENDOR_HOST[p].test(new URL(s.url).hostname)).map(([p, s]) => `${r.op} (${p}): ${s.url}`));
if (offVendor.length) throw new Error(`register-gaps: CONTROL FAILED — a citation is not on the vendor's own site: ${offVendor.join("; ")}`);
/* ⚠ A PENDING note says the work is elsewhere — on a branch, or planned. On a row
   that already SHIPS on main it is stale, and it would tell a reader to wait for
   something they already have. */
const stalePending = [...Object.keys(PENDING).filter((op) => !rows.some((r) => r.op === op)), ...rows.filter((r) => r.pending && r.status === "present").map((r) => `${r.op} (ships — the pending note is stale)`)];
if (stalePending.length) throw new Error(`register-gaps: CONTROL FAILED — pending notes that attach to nothing or to a shipping row: ${stalePending.join(", ")}`);
const uncited = rows.flatMap((r) => Object.entries(r.sources).filter(([, s]) => !s).map(([p]) => `${r.op} (${p})`));

const out = {
  measuredBy: "node tools/register-gaps.mjs",
  corpusSize: corpus.length,
  controls: { mustFind: MUST_FIND, allFound: true, mustNotFind: MUST_NOT_FIND, noneFound: true },
  counts: {
    total: rows.length,
    present: rows.filter((r) => r.status === "present").length,
    partial: rows.filter((r) => r.status === "partial").length,
    signposted: rows.filter((r) => r.status === "signposted").length,
    absent: rows.filter((r) => r.status === "absent").length,
  },
  thinEvidence: thin.map((r) => `${r.op} → ${r.evidence[0]}${r.checked ? `  ✓ checked ${r.checked}` : "  ⚠ NOT CHECKED BY HAND"}`),
  thinUnchecked: thinUnchecked.map((r) => r.op),
  citedOn: CITED_ON,
  uncited,
  rows,
};
writeFileSync("register-gaps.json", JSON.stringify(out, null, 2) + "\n");
console.log(`register-gaps: corpus ${corpus.length} · ${out.counts.present} present · ${out.counts.partial} partial · ${out.counts.signposted} signposted · ${out.counts.absent} absent`);
console.log(`  controls: ${MUST_FIND.length}/${MUST_FIND.length} must-find located, 0/${MUST_NOT_FIND.length} invented terms matched`);
for (const r of rows.filter((r) => r.status !== "present")) console.log(`  ${r.status.toUpperCase().padEnd(11)} ${r.op}`);
if (thinUnchecked.length) {
  console.log(`  ⛔ ${thinUnchecked.length} PRESENT row(s) rest on ONE hit and have NOT been checked by hand:`);
  for (const r of thinUnchecked) console.log(`      ${r.op} → ${r.evidence[0]}`);
}
if (uncited.length) {
  console.log(`  ⚠ ${uncited.length} product tag(s) carry NO vendor citation — an opinion, not a reading:`);
  for (const u of uncited) console.log(`      ${u}`);
}
if (thin.length > thinUnchecked.length) {
  console.log(`  ✓ ${thin.length - thinUnchecked.length} more rest on ONE hit and were checked by hand (door recorded; re-check if it moves):`);
  for (const r of thin.filter((x) => x.checked)) console.log(`      ${r.op} → ${r.evidence[0]}`);
}
