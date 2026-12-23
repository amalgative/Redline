import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * **A REGISTER OF PROBE ASSERTIONS THAT COULD PASS WITHOUT THEIR SUBJECT.**
 *
 * ⚠⚠⚠ **WRITTEN AFTER FOUR CHECKS IN ONE PROBE FILE WERE CAUGHT PASSING WHEN
 * THEY SHOULD NOT HAVE — three written that day and one that had SHIPPED and
 * passed for a whole session.** Every one matched too much:
 *
 * | the check | what it also matched |
 * |---|---|
 * | `/'/.test(await d.text())` — *"the active unit is displayed"* | **any apostrophe anywhere on the page.** Driven with the unit span deleted from the field, it PASSED |
 * | `/50/.test(await d.text())` — *"the field kept the keyboard"* | a `50'-0"` in the Markups List from a check twenty lines above |
 * | `!/Uncalibrated/i.test(await d.text())` — *"the sheet is calibrated"* | **the status bar not rendering the word at all.** Driven with that literal replaced by `""`, it passed and the whole probe exited 0 |
 * | *"some input whose value starts with a digit"* — the first replacement for the second row | a `2` in the page-number box |
 *
 * **None was findable by re-reading. Every one was found by mutating away the
 * thing the check claims to be about and watching it pass.**
 *
 * ## ⚠⚠ Why this is a REGISTER and not a ban
 *
 * Measured before it was written: **802 `d.check` calls across 42 probe files,
 * and 29 are of a vacuity-prone shape.** Most of the 29 are fine — an absence
 * assertion paired with a positive one over the same subject is exactly how you
 * prove *"this went and that stayed"*, and forbidding the shape would delete
 * good checks along with weak ones. **A guard that is red on correct code gets
 * deleted, and takes the real check with it.** So every current instance is
 * listed with what is actually known about it, and anything NEW fails until
 * somebody decides which it is.
 *
 * ⚠ **The register is not an amnesty, and the notes say what was MEASURED
 * rather than what looks fine.** Only four entries below were settled by
 * mutation; the rest record the control that covers them, which is weaker
 * evidence and is labelled as such.
 *
 * ## The two shapes
 *
 * - **page-wide** — the subject is the WHOLE page's text (`d.text()`, directly
 *   or through a variable). The page is full of chrome, other panels, and the
 *   residue of earlier steps, so a short pattern can be satisfied by something
 *   that has nothing to do with the claim.
 * - **absent** — the check asserts a specific string is NOT there. It passes
 *   when the subject is EMPTY, which is what a broken read returns, and it
 *   passes for ever if nothing in the app can produce that string at all.
 *
 * ⚠⚠ Neither shape is wrong by itself. What makes one safe is a control: an
 * inline non-empty guard (`!!dlg &&`, `.length > 0`), or a positive assertion
 * over the same subject saying what IS there.
 */

const DIR = "tools/canvas-drive";

/**
 * Find the first argument of a call, with a JS-aware scan.
 *
 * ⚠⚠ **REGEX LITERALS ARE THE REASON THIS IS NOT A `split(",")`.** The first
 * version of this scanner counted brackets without knowing about them, so
 * `/\/Fields\[/` opened a `[` that never closed: it ran past the end of one
 * `d.check` into the next, merged two conditions into one, and **silently
 * dropped others**. It reported 30 flagged assertions where there are 29, and
 * missed `probe-toolsets.mjs`'s entirely. A scanner that cannot see is worse
 * than no scanner, because this file would then pass green for ever.
 */
function firstArg(src: string, from: number): string {
  let i = from;
  let depth = 1;
  const prevSig = (k: number): string => {
    let j = k - 1;
    while (j >= 0 && /\s/.test(src[j])) j--;
    return src[j] ?? "";
  };
  while (i < src.length && depth) {
    const c = src[i];
    if (c === '"' || c === "'" || c === "`") {
      const q = c;
      i++;
      while (i < src.length) {
        if (src[i] === "\\") i += 2;
        else if (src[i] === q) { i++; break; }
        else i++;
      }
      continue;
    }
    if (c === "/" && src[i + 1] === "/") { while (i < src.length && src[i] !== "\n") i++; continue; }
    if (c === "/" && src[i + 1] === "*") { i = src.indexOf("*/", i) + 2; continue; }
    if (c === "/" && "(,=!&|?:;{[+".includes(prevSig(i))) {
      i++;
      let cls = false;
      while (i < src.length) {
        if (src[i] === "\\") { i += 2; continue; }
        if (src[i] === "[") cls = true;
        else if (src[i] === "]") cls = false;
        else if (src[i] === "/" && !cls) { i++; break; }
        else if (src[i] === "\n") break;
        i++;
      }
      continue;
    }
    if ("([{".includes(c)) depth++;
    else if (")]}".includes(c)) { depth--; if (!depth) break; }
    else if (c === "," && depth === 1) return src.slice(from, i);
    i++;
  }
  return src.slice(from, i);
}

interface Flagged { key: string; shape: string; cond: string }

function scan(): { flagged: Flagged[]; checks: number; files: number } {
  const names = readdirSync(DIR).filter((n) => n.startsWith("probe-") && n.endsWith(".mjs")).sort();
  const flagged: Flagged[] = [];
  let checks = 0;
  for (const f of names) {
    const src = readFileSync(join(DIR, f), "utf8");
    const vars = new Set(
      [...src.matchAll(/(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*await\s+d\.text\(\)/g)].map((m) => m[1]),
    );
    for (const m of src.matchAll(/\bd\.check\(/g)) {
      checks++;
      const c = firstArg(src, (m.index ?? 0) + m[0].length).replace(/\s+/g, " ").trim();
      const pageWide = /d\.text\(\)/.test(c) || [...vars].some((v) => new RegExp(`\\b${v}\\b`).test(c));
      const absent = /!\s*\//.test(c) || /!\s*[\w$.?()[\]"' ]*\.includes\(\s*["'`]/.test(c);
      if (!pageWide && !absent) continue;
      const rx = c.match(/\/((?:[^/\\\n]|\\.)+)\/[a-z]*\.test/);
      const inc = c.match(/\.includes\(\s*(["'`])((?:[^\\]|\\.)*?)\1/);
      flagged.push({
        key: `${f}::${rx ? rx[1] : inc ? inc[2] : "(no literal)"}`,
        shape: [pageWide ? "page-wide" : "", absent ? "absent" : ""].filter(Boolean).join("+"),
        cond: c,
      });
    }
  }
  return { flagged, checks, files: names.length };
}

/** key → what is actually known about it. */
const REGISTER: Record<string, string> = {
  "probe-licence.mjs::expire|All rights reserved":
    "⚠ NOT PROVED LIVE (2026-10-20, Redline open from 0.7.5). The claim: an open build's About box never " +
    "speaks of expiry or reserves all rights. Both strings ARE ones the app produces — the licensing " +
    "module's beta About prints an expiry row (`expiresLabel`) and the beta agreement reserved all rights — " +
    "so the absence is not of a string nobody writes. The empty-subject hole is closed in the SAME " +
    "expression: the About text must hold its copyright line, and the probe's earlier checks require " +
    "≥ 3 About rows and an exact License row. Driving a beta About on this tree would need the hub's " +
    "agreement re-vendored; not done.",
  /* ── settled by MUTATION, which is the only thing that settles it ───────── */
  "probe-collabpanel.mjs::\\(attempt":
    "✅ PROVED LIVE, 2026-09-23 (H1.9). The claim: a dropped Huddle connection's FIRST retry names no " +
    "attempt and later ones name the NEXT (≥ 2) — it read \"attempt 0\" before `useCollabSession.ts`'s " +
    "describeState was fixed. Driven with the old sentence restored (`(attempt ${state.attempt})`), this " +
    "check FAILED reading \"Lost the connection. Trying again in 1s (attempt 0).\" " +
    "⚠ The empty-subject hole is closed in the SAME expression: `retries[0] ?? \"(attempt\"` makes an " +
    "absent first retry FAIL the negation, and `numbers.length > 0` requires later retries to exist.",
  "probe-ifc-tree.mjs::AcousticRating|Buildup":
    "✅ PROVED LIVE, 2026-09-19. The claim is §H10.3's rule that a property value which is not a " +
    "single scalar is COUNTED and never rendered — an `IfcPropertyBoundedValue` and an " +
    "`IfcComplexProperty` in `fixtures/model-building.ifc`. Driven with `ifc.ts`'s `readProperty` " +
    "given a branch that renders the bounded value instead of dropping it, this check FAILED, and " +
    "the printed props line carried `Pset_WallCommon.AcousticRating 52`. " +
    "⚠ The empty-subject hole is closed by the neighbours rather than by this line: " +
    "`propsText.length > 0`, `/IfcWallStandardCase/`, `/Pset_WallCommon\\.LoadBearing/`, " +
    "`/Qto_WallBaseQuantities\\.NetSideArea/` and `/15\\.04/` all run FIRST over the SAME subject, " +
    "so a props panel that rendered nothing fails before the negation is reached. " +
    "⚠ The subject is one element's `innerText`, not the page's. " +
    "▶ Kept because only the negative half can see the failure it is about: rendering " +
    "`[object Object]` (or a bound plucked out of a range and presented as a value) is a property " +
    "list that looks complete and is not — and `ifc.test.ts`'s `droppedProperties === 2` proves the " +
    "COUNT without proving the panel never shows them.",
  "probe-edittext.mjs::Sheet A-02":
    "✅ PROVED LIVE, 2026-09-17. The absence (`!/Sheet A-01/` after the edit) stands beside the presence " +
    "`/Sheet A-02/` in the same expression, read from the SAVED bytes by pdf.js. Driven with editTextRun's " +
    "byte swap removed, the probe FAILED here reading \"Sheet A-01 8.5×11\" — an empty or unchanged file " +
    "cannot pass it.",
  "probe-edittextform.mjs::A-99":
    "✅ PROVED LIVE, 2026-09-17 — §45.1 path 1 INSIDE a form XObject. Presence `/A-99/` and "
    + "absence `!/A-01/` over the same saved-bytes read, so an empty read fails on the presence. "
    + "Driven with the form's own /Matrix ignored (`fm = IDENTITY`), the probe failed THREE checks "
    + "before reaching this one — including its control, which found text at the UNPLACED "
    + "coordinates. A build that cannot place the form cannot reach this assertion at all.",
  "probe-edittextform.mjs::ROOM 102":
    "✅ PROVED LIVE, 2026-09-17 — path 2 in the same form, via the drawing's OWN family. Presence "
    + "`/ROOM 102/` and absence `!/ROOM 101/` together, and ⚠ the check AFTER it asserts the form's "
    + "other run still reads “A-01”, so neither an empty read nor a wiped form can pass the pair. "
    + "Driven with the own family dropped from `suggestFamilies`, the probe failed at the offer — "
    + "Liberation Sans has no LOOKALIKES entry, so nothing else would have offered it.",
  "probe-edittext.mjs::A-02":
    "✅ PROVED LIVE, 2026-09-17 — §45.1.3 path 2's saved file. Three clauses over the SAME saved-bytes read: " +
    "`/A-02/` and `/→/` present, `!/Sheet A-01/` absent, so an empty read fails on the first. Driven with " +
    "path 2 routed back through `replaceTextRun` (the page's own Helvetica), the edit was refused and the " +
    "probe FAILED before this — and the check beside it, that a LiberationSans font program is in the file, " +
    "is a second instrument on the same step.",
  "probe-edittext.mjs::Sheet A-01":
    "The undo half: presence `/Sheet A-01/` and absence `!/Sheet A-02/` together, from the saved bytes. It " +
    "cannot pass on an empty read (the presence fails), and it cannot pass if Undo did nothing (the file " +
    "would still say A-02). ⚠ Not separately mutation-proved; the edit half above was.",
  "probe-pdfa.mjs::Don't substitute":
    "Not an absence check, despite the shape: `offered.some(/Don't substitute/)` requires the option to BE " +
    "there, beside `offered[0] === \"Use Liberation Sans\"` which requires the list to be non-empty. And the " +
    "'no' it names is then USED: selecting it must REFUSE the copy, which a dialog that ignored the answer " +
    "FAILED (mutation 2026-09-17: state read `done`).",
  "probe-pdfa.mjs::conform":
    "⚠ Absence (`!/conform/i`), and it does not stand alone: the same `report` text must already have matched " +
    "\"embedded Liberation Sans in its place\" and \"markups are kept\" two checks earlier, so an EMPTY report " +
    "fails before this is reached. ⚠ NOT mutation-proved on its own — the wording lives in `pdfaText.ts`, whose " +
    "unit test asserts the same absence over the full line list.",
  "probe-taggedcopy.mjs::pdfuaid":
    "✅ PROVED LIVE, 2026-10-02 — §34.6's control that a tagged copy whose fonts are NOT embedded " +
    "does not CLAIM PDF/UA. Absence over the saved file's XMP packet, and ⚠ it does not stand alone: " +
    "the check before it asserts the typed title IS in that same `xmp` string, so an empty or unread " +
    "packet fails there first. Driven with `saveTaggedCopy` made to claim whatever stood against it, " +
    "the probe FAILED here and at the report's \"NOT marked\" check, and nowhere else.",
  "probe-taggedcopy.mjs::FILE NAME":
    "⚠ Absence (`!/FILE NAME/`) over ONE element's text, and it does not stand alone: three checks " +
    "earlier the SAME element (`[data-tagcopy-titlenote]`) was asserted to CONTAIN \"FILE NAME\", so an " +
    "empty or missing note fails there first. It asserts the note CHANGES once a title is typed. " +
    "⚠ NOT mutation-proved live on its own.",
  "probe-accessibility.mjs::pdfuaid":
    "✅ PROVED LIVE, 2026-09-18 — §34's control that authoring accessibility facts never " +
    "CLAIMS PDF/UA conformance. Absence over the saved file's XMP packet, and ⚠ it does not " +
    "stand alone: the check immediately before it asserts the typed title IS in that same " +
    "`xmp` string, so an empty or unread packet fails there first. Driven with " +
    "`authorMetadata.ts` made to write `<pdfuaid:part>1</pdfuaid:part>`, the probe FAILED " +
    "here and nowhere else. ⚠⚠ It is the assertion this feature is most able to break by " +
    "accident, because writing the claim would make its own UA report look better.",
  "probe-preflight.mjs::No output intent":
    "✅ PROVED LIVE, 2026-09-18 — §34's control that a PDF/UA report carries no PDF/A rule. " +
    "Absence over the modal's whole text, and ⚠ it does NOT stand alone: the two checks " +
    "immediately before it assert “Not a tagged PDF” and “No document language” over the SAME " +
    "`uaText`, so an empty read fails there first. Driven with the gate removed (output.intent " +
    "run under pdfua1) the probe FAILED here and nowhere else — which is what proves the check " +
    "is about the gate rather than about whether the dialog rendered.",
  "probe-scandialog.mjs::1 page\\b":
    "✅ PROVED LIVE, 2026-09-10. Driven with `scanDialogModel.insertAction`'s singular removed — " +
    "`const pages = `${n} pages`` — the probe FAILED, naming the label it read: " +
    "\"Insert 1 pages as a new document\". ⚠ The absence half (`!/1 pages/`) is the half this " +
    "register is about, and it does NOT stand alone: the POSITIVE half in the same expression " +
    "(`/1 page\\b/.test(label)`) requires the label to carry the phrase, so an empty subject fails " +
    "before the negation is reached. **An absence check is only as good as the presence check " +
    "standing next to it** — the same finding `probe-macrosecret.mjs` records below. " +
    "▶ The pair exists because \"Insert 1 pages\" is the tell that a number was pasted into a " +
    "sentence rather than described by one, and only the negative half can see that.",
  "probe-scanskew.mjs::Measuring skew":
    "⚠ PROVED LIVE, 2026-09-09, and the answer is that this line is NOT what catches it. Driven " +
    "with the handler never reporting its result, the notice auto-cleared after 12s and the text " +
    "was EMPTY — so `!/Measuring skew/` passed vacuously, exactly as this register warns. What " +
    "failed were the two checks around it: `a report arrived` (text.length > 0) and the ORACLE " +
    "(the sentence must match one of describeSkew's three shapes, each carrying a COUNT). " +
    "▶ Kept because it distinguishes a case those two cannot: a notice still saying " +
    "\"Measuring skew…\" when the poll gives up is a HANG, not an empty result, and reporting " +
    "that as 'no report arrived' would send the reader looking for a wiring bug instead of a slow " +
    "rasterizer. An absence check is only as good as the presence checks standing next to it.",
  "probe-palettes.mjs::cannot yet be applied":
    "⚠ Absence (`!/cannot yet be applied/i`) over ONE element's text — the hatch section's note, " +
    "which §796's application clause (2026-10-02) turned from a gap into an instruction. It does not " +
    "stand alone: the line before asserts the SAME text names the Hatch list and a copy per markup, " +
    "so an empty or missing note fails there first. ⚠ NOT mutation-proved live on its own.",
  "probe-palettes.mjs::line \\d+: line \\d+":
    "✅ PROVED LIVE, 2026-09-20, against the bug it was written for. `patFile.ts`'s `finish()` was " +
    "driven back to the shape that SHIPPED for an hour — the refusal's reason re-prefixed with the " +
    "pattern header's own line number — and this check FAILED naming what it read: " +
    "\"1 REFUSED — \u201cBADONE\u201d line 4: line 5: line spacing is zero\". ⚠ The empty-subject " +
    "hole is closed by the neighbours rather than by this line: `/REFUSED/`, `/BADONE/` and " +
    "`/line 5/` all run FIRST on the same `report` string, so an empty or missing report fails " +
    "before the negation is reached. An absence check is only as good as the presence checks " +
    "standing next to it. ▶ Kept because those three cannot see the difference between one line " +
    "number and two, and two is a reader being sent to the wrong line of somebody's .pat file.",
  "probe-macrosecret.mjs::macro.startRecording":
    "✅ PROVED LIVE, 2026-09-09. Driven with `macro.ts`'s `rec.name === \"macro.startRecording\"` " +
    "skip removed, this check FAILS — the recorder catches the announce for the action that " +
    "subscribed it, and the string appears in the macro. ⚠ The empty-subject hole is closed by the " +
    "neighbours rather than by this line: `macroJson.length > 0`, `includes(\"__REDACTED__\")` and " +
    "`includes(\"security.set\")` all run FIRST, so an empty or truncated macro fails before this " +
    "is reached. An absence check is only as good as the presence checks standing next to it.",
  "probe-precision.mjs::50":
    "✅ PROVED LIVE. Driven with the field's echo replaced by an empty string, this check FAILED — " +
    "so at that point in the run nothing else on the page carries a 50. Note the sibling check that " +
    "used the same pattern for a different claim WAS vacuous and is gone; the pattern is not the " +
    "problem, the claim it is asked to carry is.",
  "probe-precision.mjs::Ortho on":
    "✅ PROVED LIVE. Driven with the ortho toggle made a no-op, the button keeps saying 'Ortho off' " +
    "and this check fails. Nothing else renders the phrase.",
  "probe-precision.mjs::ortho, not the 30. typed":
    "✅ PROVED LIVE. Killed by the mutant that puts the echo back on the PARSE, and by the one that " +
    "drops the button's preventDefault (the typing is lost, so the phrase never appears).",
  "probe-precision.mjs::does not place the next point":
    "✅ PROVED LIVE. Killed by the mutant that reduces the echo to parse failures only — the whole " +
    "point of the check is that a PROJECTION refusal reaches the user.",

  /* ── §138's discoverability checks, added 2026-09-01 ────────────────────── */
  "probe-precision.mjs::type a length while drawing":
    "✅ PROVED LIVE, and it is the CONTROL half of a pair. The claim is that Zoom — which has a hint " +
    "of its own and takes no typed dimension — does NOT carry the precision line. Driven with the " +
    "hint appended to every tool unconditionally, this check FAILS; driven with the hint dropped " +
    "entirely, its positive twin fails. ⚠ The subject is one element's text, not the page.",
  "probe-precision.mjs::Ortho":
    "✅ PROVED LIVE. Page-wide, but read only after the Settings ▸ Sketch to Scale sub-tab has been " +
    "opened, and paired with `/12'-6\"/` in the same check so a page that merely says the word " +
    "'Ortho' somewhere cannot satisfy it. Driven with the sub-tab renamed away, it fails.",

  /* ── §179's product-level text oracle, added 2026-09-03 ─────────────────── */
  "probe-redactapply.mjs::PAGE 1":
    "✅ PROVED LIVE, and it is the check this probe existed 35 passing assertions without. Driven " +
    "with `applyRedactions`'s genuine RESULT handed back over the ORIGINAL bytes — the report right, " +
    "the document unchanged — the probe used to pass 35/35; it now fails HERE, printing " +
    "'PAGE 1Sheet A-01 8.5×11'. ⚠ An absence, so it carries three guards rather than one: a " +
    "`textBefore` check asserts the oracle can SEE 'PAGE 1' before the apply (on this fixture " +
    "`deepText` cannot — the text is hex glyph codes); 'Sheet A-01' must SURVIVE on the same page, " +
    "which is what stops an empty subject passing (settled at engine level: a 5000×5000 mark leaves " +
    "getTextContent returning \"\"); and page 2 must be untouched, killed by a mutant that applies " +
    "each mark to every page.\n" +
    "⚠⚠ 2026-09-08: the SAME literal is now asserted absent from the SAVED FILE too, so this key " +
    "covers two checks — the document the app holds, and the bytes on disk. I first hoisted the " +
    "word into a shared `REDACTED_WORDS` array to stop them drifting; that made both assertions " +
    "INVISIBLE to the scanner here, which keys on the literal inside `.includes(`, and rotted this " +
    "entry. **Tidier and less covered.** The literal stays.",

  /* ── §H7's write-refusal, added 2026-09-07 ─────────────────────────────── */
  "probe-reduceprotected.mjs::ignoreEncryption":
    "✅ PROVED LIVE, by the mutation the probe was written around. Reverting ONLY the analyse-path " +
    "filter in `OptimizeDialog.tsx` — `setError(e instanceof Error ? e.message : String(e))` in place " +
    "of `describeWriteFailure(e)` — leaves every visible behaviour intact (the dialog opens, the error " +
    "region renders, 10 of 12 checks still pass) and this check FAILS, printing pdf-lib's own " +
    "sentence: 'Input document to `PDFDocument.load` is encrypted. You can use ... ignoreEncryption'. " +
    "⚠ An absence, so it carries two guards beside it rather than standing alone: `shown !== \"\"` " +
    "stops an EMPTY error region satisfying it, and a positive twin asserts `/password-protected/i` " +
    "is present — the fragment chosen because it survives ENCRYPTED_SKIP_REASON's 2026-09-07 reword " +
    "by design, where pinning the whole sentence would fail on an editorial change and pass on a real " +
    "one. ⚠⚠ And a CONTROL runs the same dialog on `sample.pdf` first, asserting it analyses with NO " +
    "error at all: without it, a dialog that errored on EVERYTHING would satisfy every check here. " +
    "⚠ The mutation is deliberately M3-shaped — the smallest change that alters only the string — " +
    "rather than removing the filter's import, which would fail six checks at once and prove less.",

  /* ── the register-surfaces probe, added 2026-09-02 ──────────────────────── */
  "probe-registersurfaces.mjs::loupe":
    "✅ PROVED LIVE, and CONTROLLED inline by `!!finalBody &&` so an empty read cannot pass. The " +
    "claim is that a row the register calls ABSENT — 'Loupe / magnifier' — does not appear in " +
    "the same settings body that just satisfied four PRESENT rows; it is what stops the positive " +
    "checks from passing against a page that simply contains every string. Driven with an " +
    "`<h4>Loupe</h4>` added beside Custom columns, this check FAILS. ⚠ The subject is the " +
    "settings MODAL's body, not the page: the menu bar and the activity bar are outside it, which " +
    "is why the same word elsewhere in the app cannot satisfy or break it. " +
    "⚠⚠ THE SUBJECT WAS 'Hatch / fill patterns' until 2026-09-04, when hatch SHIPPED. It would " +
    "have kept passing — the hatch control is in the properties bar and never enters this modal — " +
    "with only its reason false. A must-miss whose subject has shipped controls nothing and stays " +
    "green while it rots, so it is re-aimed rather than left.",

  /* ── §289/§291's probe, added 2026-09-02 ────────────────────────────────── */
  "probe-optimize.mjs::opt-row":
    "✅ PROVED LIVE, and by the SAME RUN rather than by a sibling expression. The claim is that the " +
    "Repair dialog offers no removal checkboxes — an absence, so a renamed class would satisfy it " +
    "for the wrong reason. Driven with `.opt-row` renamed to `.opt-rowXX`, this check does indeed " +
    "pass vacuously — and the probe FAILS three checks in its Reduce half first (`0 candidate rows`, " +
    "and both halves of the tickable/un-tickable control), which is what proves the class name is " +
    "live at the moment the absence is asserted. ⚠ The protection is the ORDER of the two halves; " +
    "do not split Reduce and Repair into separate probes without moving a positive `.opt-row` check " +
    "into the Repair one.",

  /* ── absence, with an inline non-empty guard in the same expression ─────── */
  "probe-export.mjs::SHEET 4|SHEET 6":
    "✅ CONTROLLED inline: the subject is `txt[0]?.text ?? \"\"`, and a sibling check asserts the " +
    "sheet that SHOULD be there. ⚠ The strings come from the FIXTURE, not from src — grepping the " +
    "source for them proves nothing, which is a trap this register's own first instrument fell into.",
  // ⚠ The key is the RAW SOURCE between the probe's quotes, escapes and all —
  // `"Rev \\(A\\)"` in the probe is four characters of backslash here. Reading the
  // key off the rendered string instead is how this entry was stale on its first run.
  "probe-fdf.mjs::Rev \\\\(A\\\\)": "✅ CONTROLLED inline by `!!third &&` — an empty read cannot pass.",
  "probe-migrate.mjs::loose note":
    "✅ CONTROLLED inline by `!!fdf?.text &&`. The string is written by the PROBE into the document, " +
    "so its absence from src is expected and not evidence.",
  "probe-migrate.mjs::should not appear":
    "✅ CONTROLLED inline by `!!merged?.text &&`. Probe-authored text, as above.",
  "probe-pagesetup.mjs::cannot take that size": "✅ CONTROLLED inline by `!!dlg &&`.",
  "probe-printpages.mjs::Selected pages":
    "✅ CONTROLLED inline by `(await pagesControl()) ?? \"\"` plus a positive check on the same control.",
  "probe-tools.mjs::uncalibrat":
    "✅ CONTROLLED inline by `&& afterScale.length > 0` — the model entry for this shape, and the one " +
    "`probe-precision.mjs::Uncalibrated` should have copied instead of asserting an absence over the " +
    "whole page.",

  /* ── absence, paired with a positive assertion over the same subject ────── */
  "probe-contextmenu.mjs::Delete":
    "⚠ CONTROLLED BY PAIRING, not by mutation: sibling checks assert what the locked menu DOES offer, " +
    "so an empty menu fails those. Weaker evidence than a mutant.",
  "probe-controlpoint.mjs::Convert point to corner":
    "⚠ CONTROLLED BY PAIRING: the same `items1` is asserted to contain the offers that should be there.",
  "probe-panelmenu.mjs::Draw Polygon":
    "⚠ CONTROLLED BY PAIRING, and the condition carries its own alternative (`indexOf(\"Go to space\") === 0`), " +
    "which is a positive statement about the same list.",
  "probe-redactapply.mjs::isn't built|is not built|not built yet":
    "⚠⚠ WEAKEST ENTRY HERE, and recorded as an open question rather than approved. `noteText` comes " +
    "from `.innerText().catch(() => \"\")`, so a missing note yields \"\" and this check passes — only " +
    "the two positive checks above it (`does not remove it`, `Apply`) stop that. And NOTHING in src " +
    "renders any of the three phrases, so it is a guard against wording nobody would write again. " +
    "It costs nothing; it also proves nothing on its own.",
  "probe-registration.mjs::Plotted at different scales":
    "⚠ CONTROLLED BY PAIRING: the same `after` text is asserted to contain the message that SHOULD be " +
    "shown, so a blank render fails that one.",
  "probe-spellcheck.mjs::thicknes(?!s)":
    "⚠ CONTROLLED BY PAIRING plus a negative lookahead that makes the pattern specific. The typo is " +
    "probe-authored.",
  "probe-spellcheck.mjs::Concrte(?!e)": "⚠ CONTROLLED BY PAIRING. Probe-authored typo, as above.",
  "probe-stitching.mjs::could not be rendered":
    "⚠ CONTROLLED BY PAIRING on the same `note`, which is separately asserted to say what it should.",
  "probe-stitching.mjs::Rendering sheets…":
    "⚠ CONTROLLED BY PAIRING on the same `note`. Asserts the progress line is GONE, i.e. the work finished.",
  "probe-stitching.mjs::could not be placed|Unplaced:\\s*Page\\b": "⚠ CONTROLLED BY PAIRING on the same `paired` text.",
  "probe-toolsets.mjs::My Tools":
    "✅ CONTROLLED BY PAIRING, and this is the clearest example of the pattern done right: the very " +
    "next line asserts a DIFFERENT set is still shown, so an empty panel fails.",
  "probe-toolsets.mjs::Recent Tools":
    "⚠ CONTROLLED, but at a DISTANCE: the positive check is four lines later and against a fresh " +
    "`shownSets()` call after 'Show all tool sets'. An empty panel would pass this line and fail that " +
    "one. Adequate, not tidy.",

  "probe-settingsdegrade.mjs::settings":
    "✅ CONTROLLED BY THE SAME LOCATOR EARLIER IN THE SAME RUN, which is the strongest form available: " +
    "the degraded phase asserts `.menubar-error` IS present and NAMES the field, so this absence check " +
    "cannot be a selector that finds nothing. It is also paired forward — the next three checks assert " +
    "the clean file still autosaved, changed to the value the user chose, and kept the dictionary, so an " +
    "app that failed to boot fails those. ⚠ And the absence is the POINT here rather than incidental: a " +
    "fix that suppressed autosave unconditionally would raise no banner either, which is why the forward " +
    "pairing carries the weight and this line only rules out the noisy-banner variant.",

  /* ── page-wide presence checks, not individually mutated ────────────────── */
  "probe-dynamicfill.mjs::Space\\s*1":
    "⚠ NOT MUTATION-PROVED. A page-wide presence check for a label the fill is supposed to create. " +
    "The risk is a default or leftover 'Space 1' elsewhere on the page.",
  "probe-redactapply.mjs::Redacted \\d+ page":
    "⚠ NOT MUTATION-PROVED, but the pattern carries a NUMBER the feature has to produce, which is the " +
    "property that makes a page-wide match hard to satisfy by accident.",
  "probe-redactapply.mjs::Save the document":
    "⚠ NOT MUTATION-PROVED. A whole sentence, so accidental matching is unlikely; page-wide only.",
  "probe-registration.mjs::Aligning the revised sheet": "⚠ NOT MUTATION-PROVED. A whole phrase, page-wide.",
  "probe-registration.mjs::lie on a line":
    "✅ EFFECTIVELY PROVED. This is §171's fix, and the commit that made it records that reverting the " +
    "one-line change fails four checks including this one.",
  "probe-registration.mjs::6 of 6 — not solved":
    "⚠ NOT MUTATION-PROVED. Carries a count and an em dash, so it is specific; page-wide only.",

  /* ── Erase Content ──────────────────────────────────────────────────────── */
  "probe-erasecontent.mjs::PAGE 1":
    "✅ THE STRONGEST FORM IN THIS REGISTER, and it is worth saying why rather than just approving it: " +
    "the subject is a pdf.js text extraction of the bytes the APP is holding, and the SAME expression " +
    "is asserted to CONTAIN \"PAGE 1\" twice in the same run — once before the erase (\"THE ORACLE SEES " +
    "IT FIRST\") and once after the undo. A reader that returned \"\" fails both of those, so it cannot " +
    "satisfy this one. ⚠ It is also paired sideways: the next two checks assert the REST of page 1 " +
    "survives and page 2 is unchanged character for character, so \"the erase wiped everything\" — a " +
    "real possible outcome, since `removePaths` over-covers — fails too.",
  "probe-erasecontent.mjs::Erasing…":
    "⚠ CONTROLLED BY PAIRING on the same `notice` string, which is separately asserted non-empty and to " +
    "match `/^Erased .*\\d/`. Its job is narrow and it is not the oracle: it rules out reading the " +
    "IN-PROGRESS message as the answer, which is how a probe proves only that a click reached a handler. " +
    "Copied from `probe-scanskew.mjs`, where the same trap was live.",
  /* ── §H4d's OCR door ────────────────────────────────────────────────────── */
  /*
   * ⚠⚠ `probe-ocrdoor.mjs::Checking the OCR engine` WAS HERE and is gone, 2026-09-10.
   * The door no longer reports into the menubar banner at all — it opens §H4d's
   * dialog, and the engine's refusal is rendered inside it. The banner check was
   * INVERTED rather than moved (the banner must now be EMPTY), and this register's
   * own dead-entry test is what said so: it named the entry the same run that
   * three new assertions arrived. ▶ Fixing the probe without deleting the
   * registration is how a register rots into fiction.
   */
  "probe-ocrdoor.mjs::undefined|\\[object Object\\]|^Error:":
    "⚠⚠ CONTROLLED BY PAIRING, and this one is deliberately a NEGATIVE of a specific shape rather " +
    "than of a wording. `text` is already asserted non-empty and already asserted to name a reason, " +
    "so an empty read cannot satisfy it. What it adds is the distinction between a REPORTED refusal " +
    "and a LEAKED one: `undefined`, `[object Object]` and a leading `Error:` are what an unhandled " +
    "rejection looks like once it reaches the banner, and all three would otherwise pass the reason " +
    "pattern above by containing none of its words. ⚠ Not mutation-proved — proving it would mean " +
    "shipping an unhandled rejection on purpose.",
  /* ── §H4d's OCR DIALOG, 2026-09-10 ──────────────────────────────────────── */
  /*
   * ⚠ `probe-ocrdialog.mjs::whole document` was here and became `::this
   * document` on 2026-09-10: when `ocr.estimate` shipped, the mixed branch of
   * the sentence had to keep saying that a blank range means everything, and
   * "9 of the 10 pages in this document" is how it now says it. This register's
   * own rot test named the dead key on the same run the new ones arrived.
   */
  "probe-ocrdialog.mjs::this document":
    "PROVED LIVE, 2026-09-10, and it is the CONTROL half of a pair rather than a claim of its own. " +
    "`ocrConfirmation` names the document only when the selection IS every page, and a template that " +
    "said so unconditionally — or dropped the condition — would satisfy the POSITIVE checks around it, " +
    "which only read the leading count. The subject cannot be empty: the same string is asserted in the " +
    "same breath to start `1 page` / `2 pages`, so an unrendered sentence fails there first. Driven with " +
    "the confirmation reworded verb-first, the positives fail and this keeps passing — exactly the " +
    "division of labour intended. Asserted twice, on a one-page and a two-page selection, because " +
    "1-of-10 and 2-of-10 are different arithmetic.",
  "probe-ocrdialog.mjs::rewritten":
    "PROVED LIVE, 2026-09-10, and it is NOT a wording check: it is the claim that a run which would " +
    "recognise NOTHING does not promise to write. The subject is the confirmation for a range naming " +
    "only page 10 of sample.pdf — the one page that already carries selectable text — and the same " +
    "string is asserted in the same breath to START `None of the 1 selected page can be recognised`, " +
    "so an empty or unrendered sentence fails there first and cannot satisfy this vacuously. The word " +
    "is present in every OTHER branch of the same function, which is what makes its absence here a " +
    "measurement rather than a coincidence: delete the nothing-to-do branch and the sentence falls " +
    "back to one that does say the bytes will be rewritten, and this check fails.",

  "probe-ocrdialog.mjs::undefined|\\[object Object\\]|^Error:":
    "⚠⚠ CONTROLLED BY PAIRING, and inherited from `probe-ocrdoor.mjs` where the same claim is made " +
    "about the same sentence in its old home. `blocked` is already asserted non-empty and already " +
    "asserted to name the engine's reason, so an empty read cannot satisfy it. What it adds is the " +
    "distinction between a REPORTED refusal and a LEAKED one: `undefined`, `[object Object]` and a " +
    "leading `Error:` are what an unhandled rejection looks like once it is rendered, and all three " +
    "would pass the reason pattern above by containing none of its words. ⚠ Not mutation-proved — " +
    "proving it would mean shipping an unhandled rejection on purpose.",
  "probe-settingssearch.mjs::Saved profiles":
    "✅ PROVED LIVE, 2026-10-03, twice. The claim: a Settings search that matches only a tab's " +
    "INTRODUCTION does not leave the headings of the blocks below it standing over nothing. " +
    "(1) With the CSS rule that hides filtered rows removed, this check FAILED listing " +
    "[\"Template\",\"Saved profiles\",\"Save current settings\",…]. (2) The unit mutant that scopes " +
    "a heading to its whole SECTION again fails `settingsSearch.test.ts`'s copy of the same case. " +
    "⚠ The empty-subject hole is closed in the SAME expression: `prof.hints >= 1` requires the " +
    "matched introduction to be ON SCREEN, so a page that rendered nothing fails rather than passes, " +
    "and the line above it requires the \"General ▸ Profiles\" result heading.",
  "probe-markupviews.mjs::Author":
    "✅ PROVED LIVE, 2026-10-03. Two checks share this key: the arranged list (Author hidden) and the " +
    "list after a saved view is clicked. The claim of the second: applying a view restores which " +
    "COLUMNS show. With `applyMarkupArrangement` no longer writing the visibility map, it FAILED — " +
    "Author had been turned back on and stayed on. ⚠ The empty-subject hole is closed in the same " +
    "expression both times: each also requires a group heading to be exactly [\"Label: Door\"] and " +
    "two rows, so a list that rendered no headers at all fails rather than passes.",
  "probe-markupviews.mjs::Subject":
    "✅ PROVED LIVE, 2026-10-06. Two checks share this key, one after each RESTART: the list reopens " +
    "in the view last chosen (Bookmark hidden), and a change NEVER saved as a view survives too (Fill " +
    "hidden). With the app never setting `hydrated` — so `markupListMemory` neither restores nor keeps " +
    "anything — BOTH failed, reading every default column, Bookmark and Fill among them, and " +
    "`groupBy: null`. ⚠ Not vacuous on an empty header row: `headers.includes(\"Subject\")` is in each " +
    "expression, with the store's `groupBy === \"page\"`. ⚠ This note first described the start-up-VIEW " +
    "effect (2026-10-03); that effect is gone — the list is put back as it was left, saved view or not.",
  "probe-erasecontent.mjs::Nothing was under":
    "⚠ CONTROLLED BY PAIRING on the same `notice`. `describeErase` returns this sentence for a drag over " +
    "blank paper — a legitimate answer, and one that would otherwise let a probe that missed the text " +
    "pass every notice check. ⚠ The real defence against that is the pdf.js oracle above; this only " +
    "makes the failure land here, where it is legible.",
  "probe-0941-phase-uw.mjs::\\bserver\\s+v?\\d+\\.\\d+\\.\\d+\\b":
    "⚠ CONTROLLED BY PAIRING (2026-12-22, Track 3). The claim: Collaboration Server tab never displays " +
    "server version strings (`Server v0.2.x`) after v0.9.25 removed version badges. The empty-subject hole " +
    "is closed in the SAME expression (`serverText.trim().length > 0`) and by the adjacent check requiring " +
    "`[data-testid=\"collab-server-tab\"] [data-testid=\"server-scan-lan\"]` to be visible.",
};

test("⚠⚠ the probe scanner can SEE — a scan that finds nothing makes this whole file vacuous", () => {
  const { checks, files, flagged } = scan();
  // An anti-vacuity floor. If `firstArg` or the glob breaks, `flagged` goes
  // empty, every assertion below passes, and this file reports health it never
  // measured — the exact failure it exists to catch, one level up.
  assert.ok(files >= 40, `expected the probe suite to be there, saw ${files} files`);
  assert.ok(checks >= 700, `expected ~800 d.check calls, saw ${checks} — the scanner is not reading them`);
  assert.ok(flagged.length > 0, "expected some flagged assertions; zero means the shape rules stopped matching");
});

test("⚠⚠⚠ every page-wide or absence assertion in the probes is REGISTERED with what is known about it", () => {
  const { flagged } = scan();
  const unknown = flagged.filter((f) => !(f.key in REGISTER));
  assert.deepEqual(
    unknown.map((f) => `${f.key}  [${f.shape}]\n      ${f.cond.slice(0, 120)}`),
    [],
    "\nA new probe assertion is of a shape that can pass without its subject.\n" +
      "Decide which it is and add it to REGISTER with a note:\n" +
      "  · page-wide — the whole page's text can satisfy a short pattern by accident;\n" +
      "  · absent    — an empty subject passes, and so does a string the app never produces.\n" +
      "The way to settle it is to MUTATE AWAY the thing the check is about and watch it pass.\n",
  );
});

test("⚠ the register cannot rot — an entry matching nothing is a stale entry", () => {
  const keys = new Set(scan().flagged.map((f) => f.key));
  const stale = Object.keys(REGISTER).filter((k) => !keys.has(k));
  assert.deepEqual(stale, [], "\nThese REGISTER entries no longer match any assertion — delete them.\n");
});
