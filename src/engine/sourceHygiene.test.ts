import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, dirname } from "node:path";

/**
 * A source file containing a literal NUL byte is BINARY to `grep`, and grep
 * skips it without a word.
 *
 * `engine/attachments/attachments.ts` had one — a NUL used as a separator in a
 * dedupe key, written as a raw byte rather than an escape. The runtime
 * behaviour was correct and its 14 tests passed, but `grep -n "export"` on that
 * file returned NOTHING and `file` reported "data".
 *
 * That matters more here than in most codebases: HANDOFF's central rule for
 * avoiding the `markupPatch` / `TIER_A` class of defect is "when you add a
 * field to a markup, grep for every whitelist it must cross". A module grep
 * cannot see is a module every audit misses, and the miss is silent — zero hits
 * reads exactly like nothing to find.
 *
 * `rg` is no better: it prints no lines at all, and `grep` exits as though the
 * identifier simply is not there. **A search comes back empty and reads as
 * "that symbol is not in this file"** — a confident wrong answer rather than an
 * error, and the next step is usually to add something that is already there.
 *
 * The fix is always the same and always free: write the escape form. The string
 * value and any hash of it are byte-identical; only the source encoding
 * changes. There is never a reason to embed the raw byte, which is what makes
 * this worth a test rather than a line in a README.
 *
 * ⚠ **This absorbed `engine/noNulBytes.test.ts` on 2026-07-30.** That file was
 * a port of `amalgative_manage/src/model/noNulBytes.test.ts` and landed here
 * without noticing this repo already carried the same invariant — worth
 * recording, because the same thing can happen to the next ported guard. Where
 * they differed **this one was already stronger**: it reads RAW BYTES and asks
 * for byte 0, rather than decoding as UTF-8 and searching the string, and its
 * extension list includes `.js`. What came across is the line NUMBER in the
 * failure message, which a byte offset is not.
 *
 * ⚠ **`npm test` here runs `tsc -p tsconfig.test.json` FIRST**, and that config
 * sees only test files and their imports, so most of `src/ui` is never
 * typechecked by it. That does not weaken this guard, which reads bytes off
 * disk rather than importing anything — and it is precisely why a byte-level
 * guard is worth having in a repo whose fast check does not see every file.
 */

/**
 * ⚠⚠ **THE REPO ROOT, not `src/` — this scan used to stop at the app.**
 *
 * `tools/` holds twelve source files, and they are the PROBES: the canvas
 * harness, the bake audit, the interop report. This guard's own argument is
 * that a file `grep` cannot see is a file every audit misses — so leaving the
 * auditors themselves unscanned inverted it. A NUL byte in `probe-matrix.ts`
 * would silently hide that file from exactly the searches used to check
 * everything else.
 *
 * ⚠ `SKIP` already covers what a root scan drags in (`node_modules`, `target`,
 * `dist`, `.git`), and the extension filter excludes the binaries in `fixtures/`.
 */
const ROOT = fileURLToPath(new URL("../..", import.meta.url));
/**
 * ⚠ `licensing` is VENDORED from the amalgative-licence repo. Its prose
 * describes the module's own concepts — a `planned` feature stage, "not built
 * yet" as a category — and those are not claims about an Editor subsystem that
 * somebody here could re-check. Scanning it would report findings this repo
 * cannot act on, and the only available fix would be editing a file whose
 * header says DO NOT EDIT HERE.
 */
const SKIP = new Set(["node_modules", "dist", ".git", "target", "build", "coverage", "licensing"]);

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name)) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) sourceFiles(p, out);
    else if (/\.(ts|tsx|mjs|js|css|json|md)$/.test(name)) out.push(p);
  }
  return out;
}

test("no source file contains a literal NUL byte — grep silently skips those", () => {
  const offenders: string[] = [];
  for (const f of sourceFiles(ROOT)) {
    // ⚠ RAW BYTES, not `readFileSync(f, "utf8")` — a NUL is a byte, and asking
    // the decoder about it adds a step that can only lose information.
    const buf = readFileSync(f);
    const at = buf.indexOf(0);
    if (at < 0) continue;
    // ⚠ A line number, not just the offset: "offset 4471" sends you counting.
    const line = buf.subarray(0, at).toString("latin1").split("\n").length;
    offenders.push(`${f.slice(ROOT.length)}:${line} (byte ${at})`);
  }
  assert.deepEqual(
    offenders,
    [],
    `these files are binary to grep and will be skipped by every audit:\n  ${offenders.join("\n  ")}\n` +
      `Use the escape form instead — it is identical at runtime.`,
  );
});

test("the sweep actually visited files — a zero-length scan proves nothing", () => {
  // Suspect the probe: a walker that found nothing would make the guard above
  // vacuously true, which is the exact failure mode it exists to prevent.
  const files = sourceFiles(ROOT);
  assert.ok(files.length > 200, `only walked ${files.length} files`);
  assert.ok(
    files.some((f) => f.endsWith("attachments.ts")),
    "the file that motivated this guard must be inside the swept tree",
  );
});

/**
 * ⚠⚠ **`rt.pdfBytes` may only be assigned in `documents/registry.ts`.**
 *
 * The stale-panel defect: `pdfBytes` lives on the imperative `docRegistry`, so
 * assigning it re-renders NOTHING. Eight writers each hand-rolled
 * `renderer.load` → assign → `invalidatePageCaches`, and every panel that reads
 * the bytes — File Properties, File Attachments, Forms — refreshed only when
 * *it* had done the write. Measured on `BB_test.pdf` (2026-07-28):
 * `document.setProperties` from the conductor set the title and author while
 * the panel showed the old ones, and `form.addField` created a field while the
 * panel read "No form fields on this page." Since §H1.8 the AI, the MCP bridge
 * and Action Wizard macros dispatch exactly those actions, so it reads as the
 * assistant doing nothing — with no error, and with all five gates green.
 *
 * `replaceDocumentBytes` now does the whole sequence and emits
 * `document:bytesChanged`. **That only holds while it is the sole writer**, and
 * a ninth writer added later would reintroduce the bug in one line that looks
 * exactly like the eight before it. Nothing else can catch this: it type-checks,
 * it builds, and only the screen shows it.
 *
 * ⚠ This is the same class as the `markupPatch` / `TIER_A` / `getTool`
 * whitelists — right engine, silent surface.
 */
// ⚠ A RECEIVER is required (`something.pdfBytes =`). A bare `pdfBytes = …` is
// App.tsx's LOCAL in the open path, declared `let` before any DocRuntime
// exists, and matching it made this guard cry wolf on correct code. That is not
// a weakening: the field cannot be mutated without a receiver.
const BYTES_ASSIGN = /\w\.pdfBytes\s*=(?!=)/;

test("nothing assigns pdfBytes outside registry.ts — the notification lives there", () => {
  const offenders: string[] = [];
  for (const f of sourceFiles(ROOT)) {
    if (!/\.(ts|tsx)$/.test(f) || /\.test\.tsx?$/.test(f)) continue;
    if (f.endsWith(join("engine", "documents", "registry.ts"))) continue;
    for (const [i, line] of readFileSync(f, "utf8").split("\n").entries()) {
      if (BYTES_ASSIGN.test(line)) offenders.push(`${f.slice(ROOT.length)}:${i + 1}  ${line.trim()}`);
    }
  }
  assert.deepEqual(
    offenders,
    [],
    `these assign the document's bytes without notifying anything — use ` +
      `replaceDocumentBytes(docId, bytes):\n  ${offenders.join("\n  ")}`,
  );
});

test("⚠ the pdfBytes sweep SEES a known-bad line — a clean result must mean something", () => {
  // A green light with nothing behind it is the failure mode this whole file
  // exists to prevent, so assert the matcher on the exact shapes it must catch
  // and the exact ones it must not.
  for (const bad of [
    "    rt.pdfBytes = bytes;",
    "  runtime.pdfBytes = next;",
    "\tdoc.pdfBytes=b;",
  ]) {
    assert.ok(BYTES_ASSIGN.test(bad), `sweep is blind to: ${bad}`);
  }
  for (const ok of [
    "  const pdfBytes = await readPdfBytes(path);",
    "  if (rt.pdfBytes === bytes) return;",
    "  await readProperties(rt.pdfBytes.slice(0));",
    "  pdfBytes: ArrayBuffer;",
    // App.tsx's local in the open path — the exact shape that made an earlier
    // version of this guard fail on correct code.
    "        pdfBytes = await readPdfBytes(path);",
  ]) {
    assert.ok(!BYTES_ASSIGN.test(ok), `sweep false-positives on: ${ok}`);
  }
  // And the sweep must actually reach the files that used to offend.
  const files = sourceFiles(ROOT);
  for (const name of ["FileProperties.tsx", "FormsPanel.tsx", "flattenRun.ts", "actions.ts"]) {
    assert.ok(files.some((f) => f.endsWith(name)), `${name} is outside the swept tree`);
  }
});

/**
 * ⚠⚠ **Every "not built" claim in the source must still be TRUE.**
 *
 * This repo has now corrected **thirteen** claims that said a feature was
 * missing when it was already built, eight of which contradicted code in their
 * own file and four of which were rendered on screen:
 *
 *   - Compare told a user 3-point registration "is not built yet", in the
 *     dialog that offers it a hundred lines above and passes its transform.
 *   - Stitching's empty state said the composed view was not built, while the
 *     same file imported and called `renderStitched`.
 *   - `SetsPanel` carried a disabled "Categories / Tags — not built" row and,
 *     five hundred lines later, "Revisions, Categories and Tags are live".
 *   - It also said Publish and Print were not built when Drawing Log and Print
 *     Set both were — an over-claim, which reads the same to a reader.
 *   - `SpacesPanel` said Spaces were rectangles and Dynamic Fill was separate
 *     and unbuilt; the `spacepoly` tool and `spaceFromFill` both existed.
 *   - `runFlagAction` said two of its six actions needed unbuilt subsystems;
 *     `FLAG_ACTION_DEFERRED` was already empty.
 *   - `compareRun`'s docstring, beside its own `align?: Affine` parameter.
 *   - `snap.ts` said its content source was "wired in a later pass" — it was
 *     wired end to end, and **that one fooled a whole state-of-the-project
 *     report into filing it as a feature gap.**
 *
 * ⚠⚠ **Five more on 2026-08-26, and none of them was found by this guard —
 * they were found by fixing the guard.** All five said `unbuilt`, one word,
 * which none of the five phrase alternatives matched (see `CLAIM_CASED`):
 *
 *   - `SearchPanel` told the reader "Visual search [is a] separate, unbuilt
 *     effort" in the footer of the panel whose **Visual** tab, 470 lines above,
 *     runs `runVisualSearch`. ⚠ This file was ALREADY registered — for Replace
 *     Checked — so the orphan test could never have flagged it. **A registered
 *     file is registered for ONE subsystem; the registry does not vouch for
 *     every claim in it.**
 *
 *     ⚠⚠ **MEASURED, not assumed (2026-08-26):** the corrected LinksPanel
 *     sentence was reverted to "Batch Link is still unbuilt" and this suite ran
 *     **9/9 green** with the lie back on screen. `LinksPanel.tsx` WAS registered
 *     for Get Rectangle, so the orphan test was satisfied by the FILE and never
 *     looked at the line.
 *
 *     ✅ **CLOSED the same day by `UnbuiltClaim.matches`** — a claim must now
 *     belong to a registered subsystem AND *say something about it*. Both lies
 *     were put back and each fails the orphan test. ⚠ The limit that replaces
 *     it is narrower and stated on `matches`: a claim whose subject sits on a
 *     NEIGHBOURING line reads as an orphan, which cost three `file:line`
 *     exemptions — deliberately, because a window of surrounding lines would
 *     let an unrelated neighbour vouch for a claim.
 *   - `LinksPanel` said "Batch Link is still unbuilt" while it ships as
 *     Automate ▸ Link…, with its own engine module, tests and dialog copy.
 *   - `flags.ts` called the Places and Spaces panels "unbuilt stubs" in the
 *     docstring sitting directly on top of `FLAG_ACTION_DEFERRED = {}` — the
 *     empty map that disproves it. Both subsystems ship.
 *   - `PagesPanel` called Page Setup "genuinely unbuilt" four lines above the
 *     wired row, citing a `MenuBar.tsx:598` (sic) that had become a different item.
 *     ⚠ It was exempted by a BARE filename, the second time that form has
 *     hidden a false claim.
 *   - `revuAnnotDiff` called `/RC`+`/DS` unbuilt 68 lines above its own note
 *     recording that both were written on 2026-07-31 — rule 52 exactly: the
 *     correction landed at the use site and never reached the header.
 *
 * ⚠ **Not one was caught by reading the code**, because a stale comment reads
 * exactly like a true one. Seven were found only when `Feature_list.md` arrived
 * and forced a re-probe. This guard is the sweep that replaces that luck.
 *
 * ## How it works, and the one thing it cannot do
 *
 * Every claim line must belong to a registered SUBSYSTEM, and every subsystem
 * carries a `probe` — the symbol that would exist if the thing were built. The
 * probe must match **nothing** in non-test source. Build the feature under that
 * name and this test goes red pointing at the claim to delete.
 *
 * ⚠⚠ **A probe is a guess at what the implementation would be called.** Build
 * `applyRedactions` under some other name and this guard stays green on a claim
 * that has gone stale. It catches the common case, not every case — so it is a
 * floor, not a proof. That limit is why `why` is mandatory: the next reader
 * needs the reason, not just the absence of a symbol.
 *
 * ⚠ An entry with no claim line left is DEAD and fails too. Fixing the comment
 * must also delete the registration, or the registry rots into fiction — which
 * is the same failure this repo found in eight of twelve allow-lists.
 */
interface UnbuiltClaim {
  /** Files whose claim lines this subsystem accounts for. */
  files: readonly string[];
  /**
   * What a claim LINE must say to belong to this subsystem.
   *
   * ⚠⚠ **This is the per-CLAIM half, and without it the registry vouched for a
   * whole FILE.** Measured 2026-08-26: `LinksPanel.tsx` was registered for Get
   * Rectangle, so the sentence *"Batch Link is still unbuilt"* — false, Batch
   * Link ships — was put back and this suite ran **9/9 green with the lie on
   * screen**. `SearchPanel.tsx`'s Visual-search claim was the same shape. Two
   * of the five false claims found that day were unreachable by the guard built
   * to catch them.
   *
   * ⚠ Matched against the claim line ALONE, with no window of surrounding
   * lines. A window would let a neighbouring keyword vouch for an unrelated
   * claim — the adjacency failure `tools/bundle-audit.mjs` already records,
   * where an exemption silenced whatever the minifier parked beside it. The
   * cost is that a claim whose subject is on the previous line reads as an
   * orphan and needs a `file:line` exemption, which is a decision somebody
   * makes rather than a coincidence of layout. It cost three.
   */
  matches: RegExp;
  /** Why it is genuinely not built. Mandatory — the probe is not the argument. */
  why: string;
  /** The symbol that would exist if it WERE built. Must match nothing. */
  probe: RegExp;
}

const UNBUILT: readonly UnbuiltClaim[] = [
  /*
   * ⚠⚠ **THE §179 ENTRY IS GONE — RETIRED 2026-08-31, AND IT RETIRED ITSELF.**
   * It registered nine files and carried `probe: /\bapplyRedactions?\s*\(/`
   * precisely so that the day the purge landed, ONE regex would fail and take
   * every claim with it rather than leaving eight to be found by hand. That is
   * what happened: `applyRedactions.ts` shipped, the probe matched, and the
   * "no registered claim has quietly become FALSE" test named the file.
   *
   * ⚠ Do not re-add it for the parts that remain unbuilt. Those are not
   * "redaction is not built" claims — they are named refusals the code makes at
   * run time, which is a different thing from a docstring nobody re-checked.
   * ⚠⚠ **This paragraph used to name "the appearance-stream descent, and the
   * form XObject refusal in `removeImages.ts`" as the examples, and BOTH moved
   * on 2026-09-01**: `formSpace.ts` carries the fitting and `redactPage.ts`
   * descends, so a form under a mark is redacted rather than refused. What still
   * refuses is a form drawn MORE THAN ONCE on a page — rewriting its shared
   * stream would redact a placement nobody marked. The examples are dropped
   * rather than re-listed, because naming the current ones is how this paragraph
   * went stale in the first place.
   */
  {
    /**
     * ⚠ `MySignatures.tsx` joined 2026-09-08 with Fill & Sign. It states the
     * SAME claim about the SAME subsystem — that signing with a certificate is
     * not built — so it belongs to this entry and its probe, not a second one.
     * ⚠⚠ What that file adds is a PICTURE of a signature placed as an image
     * markup. That is not this claim becoming false: the probe below looks for
     * `signDocument`/`certifyDocument`, and stamping a PNG is neither.
     *
     * ⚠⚠⚠ **THIS ENTRY WAS NARROWED ON 2026-09-08, AND THE PROBE IS WHAT DID
     * IT.** It used to cover signing, and carried `\bsignDocument\s*\(` for
     * exactly the day signing shipped. `ipc/commands.ts` gained `signDocument`
     * that afternoon, the probe matched, and this suite went red naming the
     * claims to delete — which is the whole point of registering a probe rather
     * than a promise to remember.
     *
     * ⚠ `MySignatures.tsx` and `DigitalIds.tsx` LEFT this entry then. Their
     * sentences were not deleted but rewritten: "signing is not built" became
     * "this picture is not a signature, the real one is below". The confusion
     * they guard against got SHARPER when the real thing landed inches away,
     * not softer.
     *
     * ⚠⚠⚠ **NARROWED AGAIN ON 2026-09-09, AND THIS TIME THE PROBE MISSED.**
     * Verification shipped (`pdf/verify.rs`) and the probe — `verifySignatureCrypto(`
     * — matched NOTHING, because the function is called `verify()` in Rust and
     * `verifySignatures()` in TypeScript. The claims were left true-looking and
     * false on screen until they were found by hand.
     *
     * ▶ **That is the documented limit doing exactly what the docstring warns
     * about**: *"a probe is a guess at what the implementation would be called…
     * it catches the common case, not every case."* It is now the SECOND
     * recorded instance (§952/§537 were the first), and it is why `why` is
     * mandatory: the reason is the thing that survives a wrong guess.
     * ⚠ The probe below is three names for one feature, which is a slightly
     * better guess and still a guess.
     *
     * ⚠⚠ What remains is genuinely unbuilt and it is NOT "checking a signature",
     * which now happens, nor CERTIFYING, which shipped the same day. It is
     * **revocation** — a signature can be cryptographically perfect and made
     * with a key its owner reported stolen, and nothing here asks — plus
     * **LTV** (`/DSS`, `/DocTimeStamp`) and **chain building**, which needs a
     * root set this build deliberately does not ship.
     *
     * ⚠⚠⚠ **AND THE PHASE NUMBER HERE WAS WRONG, WHICH IS ITS OWN LESSON.** The
     * RFC 3161 timestamp was shipped and recorded as "Phase 4", but §H6.3's
     * Phase 4 is *"Revocation + LTV"* — OCSP, CRL, RFC 3161, `/DSS`,
     * `/DocTimeStamp`. **One of four parts was built and the phase was called
     * done**, which would have hidden the other three. It was caught by reading
     * `spec_hard.md` §H6.3 before starting the next piece, not by any test.
     * ▶ `ROADMAP.md` is status; the SPEC is the scope. Read it first.
     */
    files: ["SignaturesPanel.tsx", "schema.ts"],
    why: "spec_hard §H6.3 §H6.6 — what is left of the signature stack is CHAIN BUILDING BEYOND THE LOCAL TRUST STORE and AATL/EUTL membership, and neither is effort: this build ships no root set, deliberately. A chain that stops because an intermediate is not in the document stops and says so, and a certificate from a CA in Adobe's Approved Trust List reads as untrusted here because nothing consults that list. ⚠⚠ SEVEN things have left this entry as they shipped: verifying, the RFC 3161 signature timestamp, certifying (/DocMDP), the /DocTimeStamp, chain building WITHIN the trust store with every link's signature verified, revocation over OCSP, and the CRL fallback (2026-09-09).",
    matches: /AATL|EUTL|Approved Trust List|trust list|root set|chain build/i,
    /*
     * ⚠⚠ `checkRevocation(`, `writeDss(` and `fetchCrl(`/`checkCrl(` have ALL
     * been this probe in turn, and all three now exist — the guard fired the
     * hour each shipped and named the claims to rewrite. The one time it MISSED
     * (`verifySignatureCrypto`) is recorded above.
     *
     * ⚠⚠⚠ **THE CRL PROBE DID NOT FIRE, AND THE REASON IS WORTH MORE THAN THE
     * PROBE.** `fetchCrl(`/`checkCrl(` were guesses at a TypeScript name, and
     * the CRL fallback shipped entirely in RUST (`ids/crl.rs`,
     * `ids/revocation.rs`), reaching the UI through `checkRevocation` — a
     * function that already existed. **A probe searching `src/` cannot see work
     * that lands in `src-tauri/`**, and this registry's whole surface is
     * TypeScript. That is a structural blind spot, not a wrong guess, and it is
     * the third recorded failure of the technique after §952/§537 and
     * `verifySignatureCrypto`.
     * ⚠ The probe below is deliberately a Rust-side name for that reason.
     */
    probe: /\bfn\s+aatl|\btrustListMembership\s*\(|\bfetchIntermediate\s*\(/,
  },
  {
    /**
     * §H4a's APPLY half — deskew/despeckle as a document operation.
     *
     * ⚠⚠ **The blocker is a DECISION, not a function.** Applying a correction
     * means replacing a page's content with a corrected raster, and on a vector
     * sheet — most of an issued set — that flattens the drawing to pixels
     * SILENTLY. It would look like it worked, which §H8 names as the worst kind
     * of wrong. What is missing is the refuse-on-vector rule, of the same shape
     * as §H4's *"OCR of an already-text page must be refused with a reason"*.
     *
     * ▶ The DETECTION half shipped 2026-09-09 (`engine/ocr/pageSkew.ts`,
     * Document ▸ Check Scan Skew…), which is why the claim narrowed to apply.
     */
    files: ["ShellContext.tsx", "pageSkew.ts"],
    why: "spec_hard §H4a — deskew and despeckle are BUILT and tested (including a real-scan gate against FHES page 6); what is not built is applying them to a page, because that means writing a raster back over the page's content and nothing decides when to refuse. ⚠ On a scanned sheet that costs nothing already lost; on a vector sheet it flattens the drawing, silently.",
    matches: /deskew|despeckle|skew|raster|flatten/i,
    // ⚠ A name the apply path would need, not a name it might have: whatever
    // writes the corrected image back has to put it somewhere.
    probe: /applyDeskew\s*\(|replacePageRaster\s*\(|despeckleDocument\s*\(/,
  },
  {
    files: ["SearchPanel.tsx"],
    why: "Feature_list §1366 — Replace Checked rewrites the PDF content layer, which is 🔴 content editing. §1330/§1351's Recents and Folder scopes need a background index of unopened files.",
    matches: /replace|content stream|§1366|§1330|§1351|recents|folder/i,
    probe: /\breplaceChecked\s*\(|\breplaceInContentLayer\s*\(/,
  },
  // ⚠⚠ The Combine/Package entry was REMOVED on 2026-08-06 because both
  // shipped. Worth keeping the note: its probe was `/\bcombineSet\s*\(/`, and
  // §1188 Combine turned out to already exist as `printSet.ts`'s `collateSet`.
  // A near-duplicate `combineSet` was written against that probe's wording and
  // deleted before it shipped. **A probe proves a NAME is absent, not that the
  // behaviour is** — the same naming gap that filed §952 and §537 as unbuilt
  // (`PROJECT_STATE.md` §8.6). Grep for the behaviour before building to a
  // probe. Package (§1190) was genuinely absent and is now `sets/publish.ts`.
  {
    files: ["FormsPanel.tsx"],
    why: "Feature_list §585 (Auto Create is a detection problem), §1704, §611, §607, §609 — all listed with their reasons in the panel's own docstring. ⚠ §1688 was REMOVED from this list on 2026-08-06: per-type properties (read-only, required, hidden, max-length, choice options) now ship via `setFieldProperties`. What remains of §1688 is formatting/validation/calculation JavaScript, which needs the 🔴 interpreter — that half is covered by the probe below.",
    matches: /auto.?create|field appearance|validation|calculation|javascript|toolbar it is meant to mirror|§585|§1704|§1688|§611|§607|§609/i,
    probe: /\bautoCreateFormFields\s*\(|\bsetFieldValidationScript\s*\(|\bsetFieldFormatScript\s*\(/,
  },
  {
    files: ["LinksPanel.tsx"],
    why: "Get Rectangle for a hyperlink's action needs a canvas capture mode the Links panel does not own.",
    matches: /rectangle|capture mode|hyperlink's action/i,
    probe: /\bgetRectangleForLink\s*\(/,
  },
  /**
   * ⚠ Registered 2026-08-26, found by widening the vocabulary — this claim is
   * TRUE and had simply never been checked, because it says "Unbuilt" and the
   * guard only knew "not built". A true claim outside the registry is not
   * harmless: it is one nobody re-reads, which is exactly how the other four
   * found that day became false without anyone noticing.
   */
  /**
   * ⚠ §360 is the half of Check Spelling that was DECIDED against, not the half
   * nobody got to — and the distinction is the point of registering it. The
   * owner's call on 2026-08-26 was to build §358 over markups and form fields
   * and leave the PDF-content sweep alone, because its results depend on
   * content-layer extraction quality that nothing has measured. A decision
   * recorded only in a docstring is one the next session re-litigates.
   */
  {
    files: ["check.ts"],
    why: "Feature_list §360 — 'Markup Spelling Mistakes: Performs spell checks for PDF content'. The page's words are content-layer ink resolved through pdf.js, so a sweep's results are bounded by extraction quality nothing here has measured. Decided against by the owner 2026-08-26 in favour of §358 over markups and form fields; see docs/TODO.md F3.",
    matches: /§360|page content|content-layer|spell|sweep/i,
    probe: /\bcheckContentSpelling\s*\(|\bspellCheckPageContent\s*\(/,
  },
  {
    files: ["FileAttachments.tsx"],
    why: "Feature_list §1112 — opening an attachment in its default application needs a shell 'open with the OS default' IPC that no build has. The row is carried DISABLED with that reason rather than hidden, and Save a copy… (which the app CAN do) sits beside it.",
    matches: /§1112|open|OS|default application/i,
    probe: /\bopenWithDefaultApp\s*\(|\bopenAttachmentExternally\s*\(|\bshellOpenPath\s*\(/,
  },
  {
    files: ["revisionCopy.ts"],
    why: "Feature_list §1251 and §1253 — unflatten-before-copy and flatten-after-copy. Both are reported through `unsupportedReasons` rather than silently skipped.",
    matches: /unflatten|flatten|§1251|§1253|unsupportedReasons/i,
    probe: /\bunflattenBeforeCopy\s*\(|\bflattenAfterCopy\s*\(/,
  },
  {
    /**
     * ⚠⚠⚠ **THE 3D HALF OF THIS `why` WENT FALSE ON 2026-09-19 AND THE REGEX
     * STAYED GREEN — `CLAUDE.md`'s "a right value with a false reason" exactly.**
     * It said *"the 3D model viewer (PRC/U3D mesh rendering)"* is 🔴 and the
     * launcher is *"disabled WITH its reason"*. §H10.2's Model view now SHIPS as
     * `preview`, renders glTF/GLB with three.js, and its launcher is ENABLED.
     * The entry is still needed — the panel's row still carries a claim — but
     * the sentence justifying it had to be rewritten rather than left to be
     * inherited. ⚠ PRC/U3D mesh rendering is still not built, and by §H10.1 it
     * is not going to be; that is a ruling, not a backlog item.
     */
    /**
     * ⚠⚠⚠ **NARROWED AGAIN 2026-09-20 (second pass), AND THIS TIME THE PROBE
     * CAUGHT IT RATHER THAN A READER.**
     *
     * The first pass narrowed this entry to *colour palettes ship, §725's and
     * §796's editors do not*, and armed it with
     * `/\bhatchPatternEditor\b|\blineStyleEditor\b|\bparsePatFile\s*\(/` —
     * a guess at three names the work would need. **Both editors and `.pat`
     * import then shipped, and this suite went red naming `parsePatFile(` in two
     * files.** That is the registry doing the one job it exists for; it is
     * recorded because the entry's own header warns that *"a probe is a guess at
     * a name"* with three recorded misses, and a hit is the other outcome.
     *
     * ## ⚠⚠ WHAT IS STILL CLAIMED, AND IT IS ONE CLAUSE FROM EACH SECTION
     *
     * §725 and §796 each end with a sentence about APPLICATION — *"it will
     * appear in the Style lists"*, *"it will appear in the Hatch lists in the
     * hatch dropdowns"*. Neither is built. `MarkupStyle.lineStyle` and
     * `MarkupStyle.hatch` are closed unions that both renderers and the exporter
     * switch on, and a custom thing half-wired is the drift `scene/hatch.ts`
     * already paid for — *"a hatched ellipse or polygon exported patterned and
     * rendered solid"*, which **nothing caught**.
     *
     * ⚠ The new engine files JOIN this entry rather than starting a second one,
     * on `MySignatures.tsx`'s precedent: same claim, same subsystem, same probe.
     * ⚠⚠ The probe is again a GUESS at names the apply path would need, not
     * names it might have — whatever draws a custom style has to be called from
     * the canvas painter and from the PDF writer, so there are three of them and
     * a hit on any one means this claim wants re-reading.
     */
    files: ["activityPanels.ts", "stage.ts", "PalettesPanel.tsx", "palettes.ts", "lineStyleSets.ts", "hatchSets.ts", "patFile.ts"],
    why: "Collaboration (a separate server product) is 🔴 in the ROADMAP, and its launcher is disabled WITH its reason, per §H's detect·retain·report rule. ⚠ 3D Model is NOT 🔴 — §H10.2's Model view ships as `preview` since 2026-09-19 and its launcher is enabled; its row's claim is about `Feature_list.md:354`/`:420`/`:205`, which the Model3DPanel entry below owns. PRC/U3D MESH rendering stays unbuilt by §H10.1's ruling rather than by backlog. Palettes: colour palettes (2026-09-20), Feature_list §725's LINE-STYLE editor and §796's HATCH-PATTERN editor with .pat import all SHIP. What does NOT is the last clause of each — a custom style appearing in the Style lists, a custom pattern in the Hatch dropdowns and in a baked export. `MarkupStyle.lineStyle` and `MarkupStyle.hatch` are closed unions the canvas renderer, the exporter and the markup schema all switch on, so wiring them is a change to all three with its own gate; a pattern that reached the screen and not the PDF is the drift `engine/scene/hatch.ts` records catching nobody. Each unbuilt clause is stated on screen in the panel, per §H's detect·retain·report rule. ⚠ `stage.ts` joined this entry 2026-08-26: its docstring calls Collaboration \"partly unbuilt\" to argue that build-state and entitlement must stay two fields, which is the same claim about the same subsystem and answers to the same probe.",
    matches: /collaborat|3d|palette|mesh|hatch|line.?style|pattern|authoring|editor|dropdown|style list|applied|not paid for|licence|not built yet|inventory stays honest|§725|§796|\.pat\b/i,
    probe: /\bconnectCollabSession\s*\(|\brenderMesh\s*\(|\bapplyCustomLineStyle\s*\(|\bpaintCustomHatchCell\s*\(|\bcustomHatchCellStream\s*\(/,
  },
  {
    /**
     * §H10's Model view — what it READS versus what Bluebeam parity ASKS FOR.
     *
     * ⚠⚠ The claims here are not "3D is not built". 3D *is* built, for the one
     * row §H10.1 says to build: glTF/GLB, parsed and rendered. What is claimed
     * unbuilt is the AUTHORING half — so the panel states it rather than
     * letting a working viewport imply a finished section. Owner, 2026-09-19:
     * Redline may go beyond the reference editor's features — exceeding the list is free,
     * **substituting for it is not**, and `:420` in particular is not
     * discharged by anything glTF.
     *
     * ⚠⚠⚠ **THIS ENTRY SAID "THREE SEPARATE PARITY CLAUSES" AND `why` SAID THE
     * MODEL VIEW ONLY READS. BOTH WENT STALE ON 2026-09-19 AND NOTHING NOTICED
     * — the register stayed green because the FILE still carried a matching
     * claim line, which is exactly the "right value, false reason" failure
     * `CLAUDE.md` records.** What actually changed that day, in three commits:
     * `:205`'s IFC half CLOSED (`c9e66ac5` — `ifc.ts` parses a real IFC, so
     * "driven by glTF extras, no IFC file is parsed" is simply false now);
     * `:354`'s RESIZE/MOVE half SHIPPED (`a1455641` — `window.ts` writes a
     * moved `/Rect` back, though not from this panel); and §44.2's canvas→tree
     * PICKING shipped, which was never one of the claims here.
     * ▶ **What is left, and it is ONE-AND-A-HALF clauses, not three**:
     * `:354`'s ADD half and `:420`.
     *
     * ⚠⚠ ~~The `probe` regex below is UNCHANGED on purpose even though IFC is
     * now parsed: `parseIfcModel` was never this codebase's spelling (it is
     * `readIfc`), so the pattern is a must-miss that still misses.~~
     * **REWRITTEN 2026-09-19.** That reasoning was sound and the entry it
     * guarded stopped being true the same day: `create3DPdf(` — which the old
     * probe DID name, correctly — landed in `engine/model3d/embed.ts`, and this
     * guard went red on a claim that had become a lie. ▶ **The probe caught the
     * thing it was written to catch**, which is the only reason this entry is
     * narrow now rather than quietly stale. A must-miss name is still the
     * technique; `parseIfcModel` is simply no longer the gap.
     */
    files: ["Model3DPanel.tsx"],
    why: "DRAG-TO-PLACE is not built: an added 3D model window lands at a DEFAULT rect (60% of the page) and is then moved and resized with the ordinary grips, where Bluebeam lets you draw the frame out at placement time. ⚠⚠ NARROWED 2026-09-19, twice in one day, and both corrections are the same mistake caught by the same guard. It first said §354 entire and that no IFC file is parsed — false the moment window.ts and ifc.ts landed. It then said §354's ADD half and §420 were unbuilt — false the moment engine/model3d/embed.ts landed, and this guard's probe (which already named `create3DPdf(`) is what said so. ⚠ §420's IFC half is NOT in this entry and must not be added to it: it is a REFUSAL, not a backlog item — ISO 32000 defines only PRC and U3D as 3D payloads, so it needs a CSG-boolean geometry reader AND a U3D encoder, and IFC_NO_3D_PDF states that on screen. A refusal registered as 'not built' would be lowered by somebody one day. ⚠ PRC/U3D MESH rendering belongs to the panelWiring entry above, not here.",
    matches: /drag.?to.?place|draw the frame out|default rect/i,
    /* ⚠ The name a drag-to-place implementation would need, on the pattern
       `fieldPlacement.ts` already uses for arming a drag (`armFieldPlacement`).
       ⚠⚠ `create3DPdf(` was in this list until 2026-09-19 and is REMOVED because
       it now exists — that is the probe doing its job, not a pattern to relax.
       ⚠ And the limit this registry already records applies: a probe proves a
       NAME is absent, never the behaviour. */
    probe: /\barmModel3DPlacement\s*\(|\bplaceModel3DWindow\s*\(/,
  },
  {
    /**
     * §H4d's dialog shipped on 2026-09-10 with FOUR of its five controls, and
     * both gaps are stated in the file rather than left to be noticed — which is
     * precisely what puts them here.
     *
     * ⚠⚠ **The reason this entry exists at all is that the LAST write-up of this
     * feature was an overstatement.** `ROADMAP.md` recorded OCR as shipped on
     * 2026-09-09 while the dialog §H4d specifies did not exist in any form. A
     * claim about what is missing is worth more than silence only if something
     * re-checks it, and that is this registry's job.
     *
     * ⚠ It registered TWO gaps when it was written — preview and
     * `ocr.estimate` — with a probe matching either.
     *
     * ⚠⚠⚠ **NARROWED THE SAME DAY, AND THE PROBE IS WHAT DID IT.** `estimateOcr`
     * shipped hours later; the probe matched it in three files and this suite
     * went red naming them, exactly as the §H6.2 entry above was narrowed when
     * `signDocument` landed. **That is the whole point of registering a probe
     * rather than a promise to remember** — the claim retired itself instead of
     * sitting in a docstring being false.
     *
     * ⚠ What remains is PREVIEW alone, so `matches` no longer says `estimate`:
     * leaving it would let this entry vouch for a future false claim about a
     * feature that now ships, which is the per-CLAIM failure `matches` exists
     * for.
     */
    files: ["pipeline.ts"],
    why:
      "spec_hard §H5.2 ends the camera chain with 'threshold' and `scan/pipeline.ts` does not offer one — " +
      "⚠⚠ and the reason is a DISAGREEMENT WITH THE SPEC, stated rather than smuggled: §H5.2's own scenario " +
      "is 'people photograph a marked-up print on site', and a marked-up print is a drawing PLUS COLOURED " +
      "REDLINE. Binarising throws the redline away — a red cloud and a black grid line both become ink, a " +
      "yellow highlight becomes white paper. The one thing the user photographed is the one thing a " +
      "threshold cannot keep. ⚠ Thresholding is right where §H5.2 inherits it from (§H4b's OCR preprocessing, " +
      "where the input is a scan of an UNMARKED sheet) and right for Phase 2's scanner `mode: \"lineart\"`. " +
      "⚠⚠ And a GLOBAL threshold would be wrong regardless: a photograph has uneven illumination, so one " +
      "cutoff blows out the lit half and fills in the shaded one. The correct tool is ADAPTIVE (Sauvola or " +
      "similar) and that is a real piece of work, not a line. ▶ The amendment is owed in §H5.2, not here.",
    /* ⚠ The claim line says 'not built' about the adaptive threshold and nothing else in this file does. */
    matches: /adaptive|threshold/i,
    /* ⚠⚠ The probe names what SHIPPING would look like, not what the sentence
       says — the §H4d entry above records a probe that missed because it guessed
       a function name from prose. Any of these three appearing in this repo means
       a threshold exists and this claim has become false. */
    probe: /sauvola|adaptiveThreshold\s*\(|binarise\s*\(|binarize\s*\(/i,
  },
  {
    files: ["OcrDialog.tsx"],
    why: "spec_hard §H4d-ii — PREVIEW is not a layout problem: a useful one has to raster a sheet at the chosen resolution, straighten it and recognise it (the whole per-page pipeline) to show anything a person could judge, which is the run rather than a preview of it. ⚠ It is named in ROADMAP.md and the spec rather than left to be noticed, because the 2026-09-09 write-up of this same feature claimed a dialog that did not exist.",
    matches: /preview/i,
    probe: /\bocrPreview\b|\brenderOcrPreview\s*\(/,
  },
  {
    /**
     * ⚠ §H5 Phase 1's captures are encoded as PNG — LOSSLESS, which is right for
     * a DOCUMENT: a lossy re-encode puts ringing on every drawn line and §H4b's
     * OCR is measurably worse on it. But a 4K photograph is a few MB as JPEG
     * against 20+ as PNG, which is a real cost on a multi-shot capture, so
     * `ScanEncoder` is the seam and the app may hand a JPEG encoder in.
     * ▶ What is NOT built is that encoder plus the control that offers it, and
     * the deferral is deliberate: choosing lossy compression for a drawing has a
     * visible consequence and belongs in front of the user, not in a default.
     */
    files: ["scanToPdf.ts"],
    why:
      "§H5 Phase 1 encodes captures as PNG (lossless — right for a drawing, and §H4b's OCR is " +
      "measurably worse on a lossy re-encode). A JPEG path would cost a fraction of the size on a " +
      "multi-shot capture; `ScanEncoder` is the seam for one and neither the encoder nor the control " +
      "that offers it is built. ▶ Deliberate — lossy compression of a drawing is a decision with a " +
      "visible consequence and belongs in front of the user rather than in a default.",
    /* ⚠ `lossy` is on the claim LINE itself. The matcher sees one line with no
       window, so a subject on the previous line reads as an orphan. */
    matches: /lossy|jpeg/i,
    /* ⚠⚠ The probe names the IMPLEMENTATION, not the sentence. `mime: "image/jpeg"`
       already appears in a TYPE here, so a probe for that string would report the
       claim false on the day it was written — the §H4d entry above records the
       opposite failure, a probe that guessed a function name out of prose and
       matched nothing at all. */
    probe: /\bencodeJpe?g\s*\(|toDataURL\(\s*["'`]image\/jpeg|toBlob\([^)]*image\/jpeg/,
  },
  {
    /**
     * ⚠ §H5's SCANNER — Phases 2 and 3. Phase 1 (camera) ships; the row is
     * called *From Scanner/Camera* and delivers a camera, so `scannerStatus()`
     * says so and names a path that already works.
     * ⚠⚠ **The two things §H5.2 offers are deliberately NOT built**, and each for
     * a measured reason: the "open the OS scan app" button needs a Tauri command
     * that launches an APPLICATION (`openExternal` takes a URL), which nothing in
     * this environment can test — shipping an untested launcher for three
     * platforms is how two of them turn out broken; and folder-watching is Hot
     * Folders, a feature in its own right. Phase 2 is SANE over `scanimage` and
     * needs Linux AND a scanner.
     */
    files: ["scanDialogModel.ts"],
    why:
      "spec_hard §H5 Phases 2 (SANE on Linux) and 3 (hand off to the OS scan app / watch a folder) are " +
      "unbuilt; Phase 1's camera ships. `scannerStatus()` states that on screen and names the path that " +
      "DOES work — scan to a PDF, then Document ▸ Insert ▸ Pages from PDF… — which is §H5.2's rule that " +
      "every branch ends somewhere useful. ⚠ The button is deliberately absent rather than deferred " +
      "quietly: launching an application is not `openExternal`'s job and no test here can exercise it.",
    matches: /scanner|SANE|folder|button/i,
    /**
     * ⚠⚠⚠ The probe names only what an IMPLEMENTATION would contain — and the
     * first version did not, which this guard caught within the minute. It
     * carried `\bscanimage\b`, and the word appears in the very comment that
     * makes the claim, so the guard reported *"this subsystem now HAS an
     * implementation"* about a sentence. **The §H4d entry above records the
     * opposite failure — a probe that guessed a function name from prose and
     * matched nothing — and this is its mirror: a probe that matched the prose
     * itself.** A probe term must be a thing only code says.
     */
    probe: /\bscan\.listSources\b|\bscan\.acquire\b|\bopenScanApp\s*\(|\blistScanners\s*\(/,
  },
];

/**
 * Lines that MENTION the convention without asserting anything, plus the
 * corrected-history notes ("this used to say … not built").
 *
 * ⚠ Kept as an explicit list rather than a clever regex: every entry here is a
 * line this guard deliberately does not check, and that is exactly the kind of
 * exemption this repo has found to be wrong eight times out of twelve. A
 * reader must be able to see all of them at once.
 */
const NOT_A_CLAIM: readonly string[] = [
  "activityPanels.ts", // the docstring explaining why each disabled entry needs a reason
  "toolList.ts:13", // "false = not yet built" — documents a FIELD, asserts nothing
  "ToolsPanel.tsx:18", // "tools not yet built render disabled" — the convention
  // ⚠⚠⚠ **EIGHTH POSITION. THIS PIN CANNOT SURVIVE A FILE ANYONE EDITS, AND
  // THAT IS A PROPERTY OF `file:line`, NOT OF THE PEOPLE MOVING IT.**
  // 965 → 989 → 990 → 1024 → 1027 → 1043 → 1055 → **1068**, as Check Spelling
  // landed, its label changed, §179 Apply Redactions was added to Document,
  // File ▸ Combine replaced its own soon() placeholder, Document ▸ Preflight…
  // gave §H9.3 a surface, the Help menu's four launches grew error handling
  // (2026-09-05), and now Document ▸ Watermark added thirteen lines ABOVE it
  // (2026-09-07). Not one of those eight edits was to this comment or to the
  // menu it describes.
  //
  // ⚠ BOTH guards fire together every time, and they say different things: the
  // orphan check reports the claim as unregistered, and the dead-exemption
  // check reports the pin as fiction. Two red tests, one cause, and neither
  // names it.
  //
  // ▶ **WHAT IT SHOULD BE PINNED TO: the claim's own TEXT.** A line number is a
  // view of a file at one revision; the sentence is the thing being exempted and
  // it moves with the code. `claimLines()` already carries `.text`, so the match
  // at the bottom of this file could take a text form as well as `file:line`.
  // ⚠⚠ That is NOT a licence to go back to a bare filename — a bare name exempts
  // a file's entire future and this repo has been wrong about two of them
  // (`PagesPanel.tsx`, `sets.ts`). Text-pinning is as specific as `file:line`
  // and survives edits above it.
  // ⛔ NOT DONE TODAY, deliberately: changing how exemptions match changes what
  // every entry above means, and that belongs in its own commit with its own
  // mutation. Recorded as a named limitation so the ninth move is not spent
  // rediscovering it.
  // ⚠⚠ `PagesPanel.tsx` WAS here, BARE — the second time a bare name has hidden
  // a false claim, after `sets.ts`. It exempted every line in the file, and
  // behind it sat a docstring calling Page Setup "genuinely unbuilt" four lines
  // above the shipped, wired row, citing a `MenuBar.tsx:598` (sic) that had since
  // become a different item entirely. Replaced with `file:line` 2026-08-26.
  // **A bare name is a claim about a file's entire future, and this repo has
  // now been wrong about two.**
  // ⚠⚠ `sets.ts` WAS here, bare. Removed 2026-08-06 — see the UNBUILT entry.
  // A bare filename exempts EVERY line in the file, so this one entry blinded
  // the guard to a whole docstring that called three shipped subsystems
  // unbuilt. Prefer `file:line`; a bare name is a claim about a file's entire
  // future, and this repo has now been wrong about one.
  "Viewport.tsx", // the content-index docstring, about extraction cost
  "StitchingPanel.tsx:48", // corrected-history note (moved 44 → 46 when two imports were added, 2026-10-02; → 48 with the stitched-drawing import and a corrected gap note, 2026-10-03)
  "snap.ts:20", // corrected-history note (moved 15 → 20 when §533 guidelines were added)

  // ── Surfaced by PER-CLAIM matching, 2026-08-26 ────────────────────────────
  // Three lines in registered files whose subject sits on a NEIGHBOURING line.
  // ⚠ That is the honest cost of matching the claim line alone rather than a
  // window: each of these is now a decision somebody made, instead of a
  // coincidence of layout vouching for it.
  "FormsPanel.tsx:61", // (60 → 61 with the revealOnPage import, 2026-10-03) a docstring HEADING ("what is deliberately NOT built") — the claims it introduces are the bullets below, each matched on its own
  // ⚠⚠ `note="not built"` inside a `.map()` over `VISUAL_OPTION_DEFERRED`,
  // which is **EMPTY** since §1394 shipped — so it renders nothing and the
  // claim is unreachable. Kept as the mechanism for listing a reason beside a
  // deferred control, exactly like `FLAG_ACTION_DEFERRED = {}` in `flags.ts`
  // (whose docstring had gone stale on top of the same empty map).
  "SearchPanel.tsx:684",

  // ── The `unbuilt` vocabulary, swept 2026-08-26 ────────────────────────────
  // Twelve lines the widened matcher now sees. ⚠ Every one was READ before it
  // was exempted — five others in the same sweep turned out to be FALSE and
  // were corrected instead of listed. An exemption is a claim that a line
  // asserts nothing; it is not a way to make a red guard green.
  "summaryReport.ts:16", // hypothetical — "conflating the two WOULD leave it unbuilt", asserts nothing
  "flags.ts:227", // corrected-history note (quotes the "unbuilt stubs" line it replaced)
  "runFlagAction.ts:15", // (16 → 15: two imports became one with revealOnPage, 2026-10-03) corrected-history note — "this used to say … unbuilt subsystems; both shipped"
  "publish.ts:19", // corrected-history — the §952/§537 naming gap, about a PAST mis-filing
  "sets.ts:23", // corrected-history — what the docstring used to list as unbuilt
  "sets.ts:26", // corrected-history — same note, naming the shape
  "SpacesPanel.tsx:38", // corrected-history — "used to say … a separate unbuilt feature. Both were wrong."
  // ⚠ Five in one file, where a single bare "PagesPanel.tsx" used to sit. That
  // is the honest price of `file:line`, and it is the right price: the bare
  // form was hiding a false claim among exactly these.
  // ⚠⚠ **All five moved by ten on 2026-09-08** — a `pageLabels` fix ten lines
  // above them, which had nothing to do with any of these claims. That is what a
  // line pin costs, and it is paid EVERY time the file is touched. ▶ It is kept
  // anyway because it fails LOUDLY: three separate guards named it in the same
  // run (`no DEAD exemption`, the `not built` sweep, and `pathCitations`), and
  // the third pointed at the blank line the pin had drifted onto. A pin that
  // goes stale in silence would be the problem; this one cannot.
  // ⚠⚠⚠ **PINNED BY TEXT, AFTER MOVING THREE TIMES IN ONE DAY.** These were
  // `file:line` and drifted on 2026-09-08 with every edit to `PagesPanel.tsx` —
  // twice for changes that had nothing to do with any of these claims (a
  // `pageLabels` cache fix, then a citation reworded two hundred lines above).
  // Each drift failed three guards at once and cost a re-pin. The file's own
  // `excuses` note says a text pin is the answer; the `MenuBar.tsx` entry took
  // it after nine positions, and these took it after eleven.
  // ⚠ NOT a bare filename: that exempts the file's entire future, and this repo
  // has been wrong about `PagesPanel.tsx` before. Each fragment names ONE claim,
  // and the test above measures that it does.
  "PagesPanel.tsx::the row-based control ran out", // the PROBE's control, not a feature
  "PagesPanel.tsx::while the SAME `shell` command sat", // corrected-history — three rows greyed while shipped
  "PagesPanel.tsx::genuinely unbuilt", // corrected-history — quotes the line it replaced
  "PagesPanel.tsx::`NOT_A_CLAIM` exempted this file", // corrected-history — names the two guards that missed it
  "PagesPanel.tsx::depends on a feature staying unbuilt", // the PROBE's control being a state, not a feature
  // ⚠ Corrected-history, the same shape as `PagesPanel.tsx::genuinely unbuilt`:
  // the line QUOTES the claim it replaced ("revocation and LTV are not built")
  // in order to say that claim is now false. Rewording it to dodge the sweep
  // would delete the reason the setting stands on its own, which is the one
  // thing the note is for.
  "schema.ts::This line USED to say", // corrected-history — quotes the claim it replaced
];

/**
 * ⚠⚠ **THE VOCABULARY WAS THE HOLE — `unbuilt` IS ONE WORD AND EVADED ALL FIVE
 * ALTERNATIVES.** Swept 2026-08-26: the phrase list below caught 76 lines and
 * missed 27, and **five of the misses were FALSE** — two of them rendered to a
 * user. `SearchPanel.tsx` told the reader "Visual search [is a] separate,
 * unbuilt effort" in the footer of the panel whose own **Visual** tab runs it;
 * `LinksPanel.tsx` said "Batch Link is still unbuilt" while it ships as
 * Automate ▸ Link…; `flags.ts` called the Places and Spaces panels "unbuilt
 * stubs" in the docstring sitting on top of an EMPTY deferral map; and
 * `revuAnnotDiff.test.ts` called `/RC`+`/DS` unbuilt 68 lines above the note
 * recording that they were written on 2026-07-31.
 *
 * ⚠ This is rule 7's shape — *a duplicate in a different SHAPE is invisible to
 * a search for the shape* — applied to the guard's own matcher. A synonym is a
 * different shape. The eight corrections this guard was built on all happened
 * to say "not built"; the ninth said "unbuilt" and walked straight through.
 *
 * ⚠⚠ **`unbuilt` is matched CASE-SENSITIVELY, and that is not a style choice.**
 * This guard's own registry is the identifier `UNBUILT`, so an `/i` match hits
 * `const UNBUILT`, `for (const u of UNBUILT)` and every line of prose naming
 * the list — **the guard flags itself**, and the exemptions needed to quiet it
 * would blanket the one file doing the checking. Measured: 40 new hits
 * case-insensitively, 27 cased, and all 13 of the difference were this file.
 * `Unbuilt` (sentence-initial, as `FileAttachments.tsx` writes it) is matched;
 * `UNBUILT` (the identifier) is not.
 */
const CLAIM_CASED = /\bunbuilt\b|\bUnbuilt\b/;
const CLAIM = /not built|not yet built|wired in a later pass|isn't built|is not built/i;
const isClaim = (text: string) => CLAIM.test(text) || CLAIM_CASED.test(text);

function claimLines(): { file: string; line: number; text: string }[] {
  const out: { file: string; line: number; text: string }[] = [];
  for (const f of sourceFiles(join(ROOT, "src"))) {
    if (!/\.(ts|tsx)$/.test(f) || /\.test\.tsx?$/.test(f)) continue;
    for (const [i, text] of readFileSync(f, "utf8").split("\n").entries()) {
      if (isClaim(text)) out.push({ file: f.slice(ROOT.length), line: i + 1, text: text.trim() });
    }
  }
  return out;
}

const base = (p: string) => p.slice(p.lastIndexOf("/") + 1);

/**
 * Does a `NOT_A_CLAIM` entry excuse this claim line?
 *
 * Three forms, in increasing resistance to rot:
 *
 *   `MenuBar.tsx`                       — the whole file, every line, for ever
 *   `MenuBar.tsx:1068`                  — one line, by NUMBER
 *   `MenuBar.tsx::ROADMAP scaffolding`  — one line, by its own TEXT
 *
 * ## ⚠⚠⚠ WHY THE TEXT FORM EXISTS — a prediction that became a measurement
 *
 * The `file:line` form pins to a NUMBER, and a number is a property of the file
 * at one revision rather than of the thing being excused. The ROADMAP-scaffolding
 * entry below has now occupied **nine** positions — 965 → 989 → 990 → 1024 →
 * 1027 → 1043 → 1055 → 1068 → 1069 — **and not one of those nine edits touched
 * the comment or the menu it describes.**
 *
 * ⚠⚠ The ninth is what forced this. It moved TWICE IN ONE SESSION (2026-09-07),
 * and the second time was caused by a session with no involvement in that menu,
 * **blocking the gate for work in an unrelated subsystem.** Both of this file's
 * guards fire together each time — the claim reads unregistered and the pin reads
 * dead — and neither names the cause.
 *
 * ⚠ **This is NOT a licence to return to a bare filename.** That exempts a
 * file's entire future, and this repo has been wrong about two (`PagesPanel.tsx`,
 * `sets.ts`, both removed after hiding real claims). A text pin is as specific as
 * `file:line`; it simply survives an edit above it. The over-breadth guard below
 * keeps it that way by requiring a text form to match EXACTLY ONE claim.
 *
 * ⚠ Both older forms keep working. This adds a form that does not rot; it is not
 * a migration of the other eight, which would be a second change with a different
 * risk and belongs in its own commit.
 */
const TEXT_PIN = "::";
function excuses(entry: string, c: { file: string; line: number; text: string }): boolean {
  const b = base(c.file);
  if (entry === b || entry === `${b}:${c.line}`) return true;
  const at = entry.indexOf(TEXT_PIN);
  if (at < 0) return false;
  return entry.slice(0, at) === b && c.text.includes(entry.slice(at + TEXT_PIN.length));
}

test("⚠⚠ every 'not built' claim belongs to a registered subsystem", () => {
  const orphans = claimLines().filter((c) => {
    const b = base(c.file);
    if (NOT_A_CLAIM.some((n) => excuses(n, c))) return false;
    // ⚠⚠ BOTH: the file must be registered for the subsystem AND the LINE must
    // say something about it. File alone is what let a registered file hide a
    // false claim about a different subsystem — see `UnbuiltClaim.matches`.
    return !UNBUILT.some((u) => u.files.includes(b) && u.matches.test(c.text));
  });
  assert.deepEqual(
    orphans.map((o) => `${o.file}:${o.line}  ${o.text.slice(0, 90)}`),
    [],
    "an unregistered 'not built' claim is one nobody has re-checked. Add it to " +
      "UNBUILT with a probe, or to NOT_A_CLAIM if it asserts nothing.",
  );
});

test("⚠⚠ no registered claim has quietly become FALSE — the probe must find nothing", () => {
  const stale: string[] = [];
  for (const u of UNBUILT) {
    for (const f of sourceFiles(join(ROOT, "src"))) {
      if (!/\.(ts|tsx)$/.test(f) || /\.test\.tsx?$/.test(f)) continue;
      for (const [i, line] of readFileSync(f, "utf8").split("\n").entries()) {
        if (u.probe.test(line)) stale.push(`${u.files[0]}: ${f.slice(ROOT.length)}:${i + 1}  ${line.trim().slice(0, 80)}`);
      }
    }
  }
  assert.deepEqual(
    stale,
    [],
    "this subsystem now HAS an implementation, so every 'not built' line naming " +
      "it is a lie on screen or in a docstring. Delete the claim and its UNBUILT entry.",
  );
});

test("⚠ no DEAD registration — an entry whose claim lines are gone must be removed", () => {
  const claims = claimLines();
  const dead = UNBUILT.filter((u) => !u.files.some((f) => claims.some((c) => base(c.file) === f)));
  assert.deepEqual(
    dead.map((d) => `${d.files.join(", ")} — ${d.why.slice(0, 70)}`),
    [],
    "these registrations no longer describe anything in the source. A registry " +
      "that outlives its claims is the allow-list-as-fiction failure again.",
  );
});

test("⚠ the claim sweep SEES a known-bad line — and every entry states a reason", () => {
  // Suspect the probe: this guard is worthless if CLAIM matches nothing.
  for (const bad of [
    '      label: "Publish ▸ Combine / Package — not built",',
    " * one (purging the byte stream, §179) is not built — so nothing about carrying",
    "   *   3. CONTENT  — vector geometry (wired in a later pass; the",
    "  // applying is byte-stream sanitization (§179) and isn't built.",
  ]) {
    assert.ok(isClaim(bad), `sweep is blind to: ${bad}`);
  }
  // ⚠⚠ The 2026-08-26 vocabulary miss, pinned in both cases. The first four
  // lines above are the "not built" family; these are the ones that walked
  // through it for months.
  for (const bad of [
    "            and Visual search are separate, unbuilt efforts.",
    "              Batch Link is still unbuilt.",
    " * whole subsystems (their panels are unbuilt stubs), so their actions would be",
    "      // Unbuilt, and stated as such rather than hidden (§1112 needs an OS",
  ]) {
    assert.ok(isClaim(bad), `sweep is blind to the 'unbuilt' vocabulary: ${bad}`);
  }
  for (const ok of ["  const built = compile(src);", "  // the composed render is built and wired"]) {
    assert.ok(!isClaim(ok), `sweep false-positives on: ${ok}`);
  }
  // ⚠⚠ The guard must NOT match its own registry identifier — see CLAIM_CASED.
  // Without this, `unbuilt` case-insensitively turns this file into 13 orphans
  // and the only way to quiet it is a bare exemption over the checker itself.
  for (const ok of [
    "const UNBUILT: readonly UnbuiltClaim[] = [",
    "    return !UNBUILT.some((u) => u.files.includes(b));",
    "  for (const u of UNBUILT) {",
  ]) {
    assert.ok(!isClaim(ok), `the guard matches its own registry identifier: ${ok}`);
  }
  // It must actually find the claims that exist today — a zero-length sweep
  // would make the orphan test vacuously green.
  assert.ok(claimLines().length > 20, `only found ${claimLines().length} claim lines`);
  // Every exemption is a claim in its own right (twelve audited here, eight wrong).
  for (const u of UNBUILT) {
    assert.ok(u.why.length > 40, `UNBUILT entry ${u.files[0]} needs a real reason, not a label`);
    assert.ok(u.files.length > 0, "an UNBUILT entry with no files can never fail");
  }
});

/**
 * ⚠ `UNBUILT` has a dead-registration test; `NOT_A_CLAIM` had none, so an
 * exemption could outlive the line it excused and go on silently blanketing
 * whatever replaced it. That is not hypothetical: the bare `sets.ts` entry
 * removed on 2026-08-06 was hiding the ninth stale claim.
 *
 * ⚠⚠ This closes the ROTTING half only. It cannot tell a line that asserts
 * nothing from one that asserts something false — a bare filename still
 * exempts every claim line in its file, including ones written tomorrow.
 * **Prefer `file:line`.** A bare name is the weaker form on purpose-built
 * evidence, not a matter of taste.
 */
/**
 * ⚠⚠⚠ **A TEXT PIN THAT MATCHES SEVERAL CLAIMS IS A BARE FILENAME WEARING A
 * SUBSTRING.** The whole argument for the text form is that it is AS SPECIFIC as
 * `file:line` and merely survives edits above it. A short or generic fragment —
 * `"not built"`, `"TODO"` — would excuse every claim in the file including ones
 * written next year, which is exactly the failure that got `PagesPanel.tsx` and
 * `sets.ts` removed from this list.
 *
 * ▶ So specificity is MEASURED rather than trusted to whoever writes the entry:
 * a text form must match exactly one claim line. **This is the guard that makes
 * the new form safe to have**, and without it the fix for rot would have
 * introduced a worse hole than the one it closed.
 *
 * ## ⚠⚠⚠ PROVING THIS GUARD CAN FAIL TOOK TWO MUTATIONS, AND THE FIRST ONE LIED
 *
 * The obvious mutation is a deliberately broad pin: `"MenuBar.tsx::not built"`.
 * **It SURVIVED — 19/0.** That looks exactly like a guard that cannot fail, and
 * both available conclusions were wrong and expensive: delete the guard, or
 * "fix" a guard that was behaving correctly.
 *
 * ▶ **The mutation never reached the path, and counting is what showed it.**
 * `MenuBar.tsx` contains exactly ONE claim line carrying the phrase "not built",
 * so that pin matched exactly one claim and this test was RIGHT to pass. The
 * fragment was short but not over-broad *in this tree*.
 *
 * ✅ The mutation that reaches it has to CONSTRUCT the case: insert a second
 * claim into the same file, then pin text matching both. **18/1, and the single
 * death is this test.** Guard proved able to fail, and to fail for the right
 * reason.
 *
 * ⚠ `CLAUDE.md`: *"A mutation that misses the path under test proves NOTHING,
 * and looks exactly like a guard that cannot fail. Before concluding a guard is
 * vacuous, prove the mutation reached it."* The recorded example is a
 * displacement sweep aimed at `Td` on a page with no `Td`. This is the same
 * shape: a pin aimed at over-breadth in a file that could not exhibit it.
 */
test("⚠⚠ a TEXT-pinned exemption must match EXACTLY ONE claim — specificity is measured, not trusted", () => {
  const claims = claimLines();
  const overBroad = NOT_A_CLAIM.filter((n) => n.includes(TEXT_PIN))
    .map((n) => ({ n, hits: claims.filter((c) => excuses(n, c)).length }))
    .filter((r) => r.hits !== 1);
  assert.deepEqual(
    overBroad.map((r) => `${r.n}  → ${r.hits} claims`),
    [],
    "a text pin must be specific enough to name one claim: 0 hits is a dead " +
      "exemption, 2+ is a bare filename wearing a substring.",
  );
});

test("⚠ no DEAD exemption — every NOT_A_CLAIM entry still names a real line", () => {
  const claims = claimLines();
  const dead = NOT_A_CLAIM.filter((n) => !claims.some((c) => excuses(n, c)));
  assert.deepEqual(
    dead,
    [],
    "these exemptions no longer match any claim line. An allow-list that " +
      "outlives its claims is fiction, and the next claim to land in one of " +
      "these files inherits the exemption without anyone deciding to give it one.",
  );
});

/* ── Paths a comment NAMES must exist ────────────────────────────────────────
 *
 * ⚠⚠ **A CONFIDENT POSITIVE CLAIM ABOUT A FILE IS A CLAIM, AND NOTHING CHECKED
 * THEM.** The guards above sweep for claims of ABSENCE — "not built", "wired in
 * a later pass". On 2026-08-27 the opposite shape cost a licence breach:
 * `licensing/core/host.ts` said a notice source was *"declared in
 * `tools/vendored.json`; see `tools/notices.mjs`"*, and **neither the file nor
 * one line of handling existed here.** It read as documentation of a working
 * mechanism, so nobody looked, and ~107k SCOWL-derived words shipped with no
 * attribution until somebody grepped `dist/`.
 *
 * ⚠⚠ **AND THAT EXACT CASE IS STILL INVISIBLE TO THIS GUARD — deliberately.**
 * `SKIP` excludes `licensing`, which is VENDORED, so its prose is not swept.
 * That is the right call for absence-claims and it leaves a real hole here,
 * named rather than papered over: **a vendored module can describe its HOME
 * repo's layout and be wrong about this one, and nothing will say so.** The
 * only honest fixes are a drift check against the source repo or moving the
 * claim out of vendored prose; both are bigger than this test.
 *
 * ⚠ **Markdown is NOT swept.** `HANDOFF.md` and `ROADMAP.md` record history —
 * renamed files, deleted files, sibling repos — and every one of those is a
 * correct past-tense reference. Sweeping them would bury one finding under
 * thirty non-findings, which is how a guard gets skimmed and then ignored.
 *
 * ⚠ A path resolves if it exists relative to the referencing file, relative to
 * the repo root, or as the SUFFIX of any real path — because `commands/mod.rs`
 * and `core/state.ts` are how people actually write these, and demanding a
 * full path would fail on correct references. */
const PATH_REF = /`([A-Za-z0-9_./-]+\/[A-Za-z0-9_.-]+\.(?:ts|tsx|mjs|js|rs|json|md|toml))`/g;

/**
 * References that name something OUTSIDE this tree, or something that used to
 * be in it. Each needs a reason, and a dead entry fails below.
 *
 * ⚠⚠ **AN EXEMPTION IS ITSELF A CLAIM.** This file's own `NOT_A_CLAIM` register
 * records that twelve were audited once and **eight were wrong, one hiding a
 * live defect.** Every entry here was read in context on 2026-08-27, not
 * pattern-matched: the test below proves each is still referenced, but only a
 * person can say whether the reason is still true.
 */
const ELSEWHERE: readonly { path: string; why: string }[] = [
  { path: "amalgative-support/site/check.mjs", why: "the support repo's site guard — bundle-audit's marks must match it" },
  { path: "amalgative-support/licence/src/ui/open.render.test.ts", why: "the licence hub's own render test of an open product's surfaces — `openSource.test.ts` holds Redline's end of the same claim" },
  { path: "amalgative-support/licence/test-support/betaControl.ts", why: "the licence hub's synthetic beta product (2026-10-20) — with Redline open, no real product takes the agreement path, and this is what still exercises it" },
  /*
   * ⛔⛔ A RUNTIME ARTEFACT, NOT A REPO PATH — and the first version of the local gate passed
   * this test ONLY ON A MACHINE THAT HAD ALREADY RUN THE GATE. `.gate/` is gitignored and
   * `receipt.json` is written at the END of `npm run gate`; the comments in `gateVerdict.mjs`
   * and `release.mjs` that name it were therefore "a path that does not exist" on every fresh
   * clone and every machine's first run — so the gate's own first step failed until the gate
   * had succeeded once, and there was no first run that could pass.
   * ▶ Found 2026-10-06 by the Linux session, which had DELETED its `.gate/` after an earlier
   * run and so happened to be in the fresh-machine state; the Mac was green on leftover
   * local state from its own earlier runs. Same commit, same tree: receipt present → 23 pass,
   * absent → 22 pass / 1 fail. Reproduced on the Mac by moving the folder away.
   * ⚠ The mirror image of this repo's usual trap: not green because a fixture is ABSENT, but
   * green because an artefact is PRESENT — and present only where the thing under test has
   * already been done. `npm run gate` on a tree with no `.gate/` is the check that answers it.
   */
  { path: ".gate/receipt.json", why: "the local gate's receipt — written by `npm run gate` when it finishes, gitignored, absent on a fresh clone" },
  /*
   * ⚠⚠ The COLLABORATION SERVERS repo, `amalgative_editor_servers`. Three
   * references, and they are the schema-vendoring coupling (1) written down:
   * `markup.ts` is the mirror of this repo's `SCHEMA_VERSION`, and
   * `vendorDrift.test.ts` is the same technique pointing the other way.
   * ⚠ Named individually rather than exempting the whole repo prefix: an
   * exemption for `packages/protocol/**` would also swallow a path that repo
   * has genuinely renamed.
   */
  /*
   * ⚠⚠ The RECONNECT FAST-PATH, read from the servers' `origin/main` on
   * 2026-09-10. These two are cited because the behaviour they define is
   * INVISIBLE from this repo and produced a real defect here: when a client
   * sends `hello.since` and the op-log still covers it, the room answers with
   * an ordinary op frame and **no `welcome`** — and `collabClient` reached
   * `joined` only on a welcome, so every reconnect inside the replay window
   * hung in `handshaking` for ever.
   * ⚠ Cited WITHOUT line pins, deliberately: a pin into another repo's
   * `origin/main` is stale the moment that repo commits, and nothing on this
   * side can check it. The file names are stable; the line numbers are not.
   */
  {
    path: "packages/sync-core/src/room.ts",
    why:
      "the SERVERS repo's room. `Room.join` decides between a `welcome` and a reconnect DELTA on the " +
      "client's `since`, and that branch is what `collabClient.ts`'s handshake rule is written against. " +
      "⚠ Not a vendored schema — nothing is mirrored from it; it is cited as the AUTHORITY for a behaviour " +
      "this repo must tolerate.",
  },
  {
    path: "packages/ws-host/src/host.ts",
    why:
      "the SERVERS repo's socket host — it turns `Room.join`'s delta result into `{ t: \"op\", from: " +
      "\"server\" }` with no welcome behind it. Cited in `collabClient.ts` and its test because that frame " +
      "shape is the whole reason the handshake cannot key on `welcome` alone.",
  },
  {
    path: "packages/protocol/src/messages.ts",
    why:
      "the SERVERS repo's wire ENVELOPE — `CLAUDE.md` coupling (4), and it points the OTHER way from " +
      "coupling (1) above. That repo AUTHORS `hello`/`welcome`/the frame discriminators/the version gate; " +
      "`src/ipc/collabProtocol.ts` mirrors them (§H12 step 2) and `collabProtocolDrift.test.ts` reads it from " +
      "`origin/main` to check the mirror has not gone stale. A change to the envelope starts THERE.",
  },
  {
    path: "docs/CLIENT_INTEGRATION.md",
    why:
      "the SERVERS repo's client contract — §5 lists every Huddle route, header and reply that " +
      "`src/ipc/huddleClient.ts` calls. It lives there because the servers own the routes; " +
      "`huddleLive.test.ts` drives them for real.",
  },
  {
    path: "packages/protocol/src/huddle.ts",
    why:
      "the SERVERS repo's Huddle shapes — coupling (11), servers → Redline, the same direction as (4) " +
      "above. That repo AUTHORS the states, roles, statuses, requests and the two frames; " +
      "`src/ipc/huddleProtocol.ts` mirrors them and `huddleDrift.test.ts` reads it from `origin/main`. " +
      "A change to a Huddle shape starts THERE.",
  },
  {
    path: "packages/protocol/src/planroom.ts",
    why:
      "the SERVERS repo's Plan Room shapes — coupling (12), servers → Redline, coupling (11)'s " +
      "direction. That repo AUTHORS the states, roles, lock modes, the action table, requests and " +
      "replies; `src/ipc/planroomProtocol.ts` mirrors them and `planroomDrift.test.ts` reads it from " +
      "`origin/main`. A change to a Plan Room shape starts THERE.",
  },
  {
    path: "docs/PLANROOM.md",
    why:
      "the SERVERS repo's Plan Room design (`spec.md` §64's server half) — the model, the lock " +
      "modes, retention, share links and the open Record seam (§8). Cited by the Plan Room " +
      "client because the servers own the behaviour it renders.",
  },
  {
    path: "src/sync/protocol.ts",
    why:
      "`amalgative_manage`'s mirror of the SAME envelope — two consumers, one owner. Named in " +
      "`src/ipc/collabProtocol.ts` so a reader of one mirror can find the other, and because the two " +
      "differ in exactly one interesting way: each declines to parse what the other product owns. " +
      "⚠ It is that repo's path, not one of ours, and it must never be created here.",
  },
  {
    path: "packages/protocol/src/markup.ts",
    why:
      "the SERVERS repo's vendored copy of this repo's Markup schema — `CLAUDE.md` coupling (1). " +
      "The editor AUTHORS `SCHEMA_VERSION`; that file mirrors it, and " +
      "`src/engine/scene/schemaVersionDrift.test.ts` compares the two.",
  },
  {
    path: "amalgative_editor_servers/packages/protocol/src/markup.ts",
    why: "the same file, cited with its repo prefix where the reader needs to know which repo it is in.",
  },
  {
    path: "packages/protocol/src/ops.ts",
    why:
      "the SERVERS repo's mutation OPS — the other half of coupling (4)'s envelope, and " +
      "`src/ipc/collabProtocol.ts` mirrors it (§H12 step 5). ⚠⚠ That file is also where the " +
      "servers assert a claim about THIS repo that §H12.1 measured and refused — *\"one op per " +
      "conductor mutate\"* — so the citation is load-bearing in both directions.",
  },
  {
    path: "ws-host/src/host.ts",
    why:
      "the SERVERS repo's socket host, cited by `collabProtocol.ts` and `collabClient.test.ts` for " +
      "one fact that cannot be read anywhere else: `sendError(conn, code, message, fatal)` decides " +
      "fatality PER MESSAGE and then closes the connection, so `unauthorized` arrives both fatal " +
      "(\"send hello first\") and not (\"your role is read-only\"). ⚠ Reading the code instead of the " +
      "flag lost a viewer the room for good; the comment records where that was measured.",
  },
  {
    path: "packages/protocol/test/vendorDrift.test.ts",
    why:
      "the SERVERS repo's own drift test — the same technique pointing the other way, cited as the " +
      "precedent `schemaVersionDrift.test.ts` copies.",
  },
  {
    path: "licence/src/core/text.ts",
    why:
      "the SUPPORT repo's licence module — `src/updater/defaultText.ts` is vendored from " +
      "`amalgative-support/updater` and its header cites the licence module's argument for " +
      "shipping an English default at all. ⚠ The file it names is real, in amalgative-support, " +
      "and the comment is the useful part: it records WHY the updater rules the opposite way " +
      "(defaultText.ts is withheld from any app that has an i18n layer). Deleting the path to " +
      "quiet this guard would delete the reasoning. ⚠⚠ Cannot be fixed by editing the file: it " +
      "carries a DO NOT EDIT HERE banner and is overwritten by the next " +
      "`node updater/tools/sync.mjs`.",
  },
  { path: "pdfjs-dist/legacy/build/pdf.mjs", why: "a DEPENDENCY path, not a repo one — `workerSrcForTest` cites the pdf.js build whose "
      + "polyfills it must be paired with. ⚠ It is real, under node_modules, and naming it is the "
      + "point: the comment exists so the next reader knows the legacy/modern split is deliberate." },
  { path: "site/check.mjs", why: "the same file, written short in the same comment" },
  { path: "amalgative_manage/src/ipc/ipcSeam.test.ts", why: "Manage's copy, which this test was ported from" },
  { path: "amalgative_manage/src/model/noNulBytes.test.ts", why: "Manage's original of the NUL sweep above" },
  { path: "amalgative_servers/docs/VERSIONING.md", why: "the server repo owns the version contract" },
  { path: "amalgative_servers/packages/protocol/src/markup.ts", why: "the shared protocol lives in the server repo" },
  { path: "engine/noNulBytes.test.ts", why: "ABSORBED into this file on 2026-07-30; the sentence is past tense and correct" },
  { path: "io/convert/host.ts", why: "Draft's layout — the comment recounts an incident in Draft" },
  { path: "platform/file.ts", why: "Draft's layout, in the same narrative about a hand-check" },
  {
    path: "commands/draw3d/flatshotCommand.ts",
    why:
      "Draft's layout — `uniqueName.ts` cites the convention it copied rather than inventing a " +
      "second one. VERIFIED 2026-08-28 by reading it in `~/Dev/Amalgative Draft`: the function is " +
      "`uniqueName(ctx, base)` at line 209, it keeps the first name and counts from 2, and its own " +
      "comment gives the same reason ours does — the second arrival gets its own name rather than " +
      "silently redefining the first. ⚠ Nothing pins the two together and nothing should: this is a " +
      "shared CONVENTION, not shared code, and the two functions key on different things (Draft on " +
      "a drawing's blocks, ours on open document names). The citation is an attribution, not a claim " +
      "that the files agree.",
  },
  { path: "src-tauri/src/pdf/encrypt.rs", why: "an explicit forward reference — the comment says 'when it exists'" },
  {
    path: "engine/export/plotCanvas.ts",
    why:
      "⚠ STALE IN THIS TREE, and knowingly left. `plotCamera.ts` is a PORTABLE file whose header " +
      "describes its home repo — VERIFIED 2026-08-27: `engine/export/plotCanvas.ts` and " +
      "`portable.test.ts` both exist in Draft, and neither exists here. That half re-measured " +
      "2026-08-28 in both trees and it holds. Fix the reference at the source, not here. " +
      "⚠⚠ THE REST OF THIS ENTRY SAID 'nothing pins `plotCamera.ts` in either direction, so an " +
      "edit here would be an undetectable divergence' AND THAT WAS FALSE WHEN IT WAS STAMPED " +
      "VERIFIED — the second wrong reason this one entry has carried. Draft's plot gate has held " +
      "`plotCamera.ts` byte-identical against OUR copy since the day it landed, 2026-08-12, two " +
      "weeks before the stamp; the Redline rename repointed it on 2026-08-26. Measured 2026-08-28: " +
      "it runs and passes against this tree, its block naming the compared path rather than any of " +
      "its NOT-COMPARED variants, so it was not a skip reading as a pass. The consequence was " +
      "INVERTED — an edit here was never undetectable, it turns Draft's gate RED. " +
      "⚠ It is no longer one-directional either: `ui/common/plotDrift.test.ts` now pins the surface " +
      "from this side too, which is what makes the correction checkable in this repo rather than a " +
      "second rationale nobody can test. " +
      "⚠⚠ This entry USED to say 'unlike FileChooser under chooserDrift' and that was FALSE, " +
      "inherited from a session briefing and repeated without checking: `chooserDrift` pins " +
      "`fileDialogModel.ts`, `fileDialogAccept.ts`, `fileDialogRequest.ts`, `chooserZoom.ts` and " +
      "`ChooserThumbnail.tsx` — the LOGIC. `FileChooser.tsx` is only its presence probe, is free to " +
      "diverge, and DOES: measured 2026-08-27 while Draft was mid-refactor.",
  },
];

function pathRefs(): { file: string; path: string }[] {
  const out: { file: string; path: string }[] = [];
  // ⚠ CODE only. See the note above on why markdown is excluded.
  for (const f of sourceFiles(ROOT).filter((x) => /\.(ts|tsx|mjs|js)$/.test(x))) {
    for (const m of readFileSync(f, "utf8").matchAll(PATH_REF)) out.push({ file: f, path: m[1] });
  }
  return out;
}

/** Every real path in the tree, for suffix resolution. */
function everyPath(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    // ⚠ Only the HARD skips: `licensing` is excluded from the SWEEP, but a
    // reference TO a file inside it must still resolve, or every mention of
    // `licensing/redlineHost.ts` would read as a broken path.
    if (name === "node_modules" || name === "dist" || name === ".git" || name === "target") continue;
    const p = join(dir, name);
    out.push(p);
    if (statSync(p).isDirectory()) everyPath(p, out);
  }
  return out;
}

test("⚠⚠ every repo path a comment names in backticks actually exists", () => {
  const real = new Set(everyPath(ROOT).map((p) => p.slice(ROOT.length)));
  const realList = [...real];
  const exempt = new Set(ELSEWHERE.map((e) => e.path));
  const resolves = (ref: string, fromDir: string) => {
    const rel = join(fromDir, ref).slice(ROOT.length);
    return real.has(rel) || real.has(ref) || realList.some((r) => r.endsWith(`/${ref}`));
  };
  const publicSnapshot = !existsSync(join(ROOT, "docs"));
  const excludedInSnapshot = (ref: string) =>
    publicSnapshot &&
    (ref.startsWith("docs/") ||
      ref.startsWith("tools/hostbuild/") ||
      ref.startsWith(".claude/") ||
      /^tools\/(macos-|setup-signing-key|host-release\.sh|winbuild-vm\.sh)/.test(ref) ||
      /^(CLAUDE\.md|COMMAND_REGISTER\.html|command-census\.json|menu-census\.json|register-gaps\.json|ROADMAP\.md|RELEASE\.md|HANDOFF.*\.md|NEXT_SESSION.*\.md|PUBLISHING.*\.md|REVU_INTEROP\.md|pdfium-swap\.md|plan\.md|spec\.md|spec_interop\.md)$/.test(ref));
  const broken = pathRefs()
    .filter(({ path: ref }) => !exempt.has(ref) && !excludedInSnapshot(ref))
    .filter(({ file, path: ref }) => !resolves(ref, dirname(file)))
    .map(({ file, path: ref }) => `${file.slice(ROOT.length)} names \`${ref}\``);
  assert.deepEqual(
    [...new Set(broken)],
    [],
    `these comments describe files that are not there:\n  ${[...new Set(broken)].join("\n  ")}\n` +
      `Either the file moved and the comment did not, or the comment describes another repo — ` +
      `in which case add it to ELSEWHERE with a reason.`,
  );
});

test("⚠ the path sweep SEES a known-bad reference — a clean result must mean something", () => {
  // Suspect the probe. A regex that matched nothing, or a resolver that says
  // yes to everything, would make the guard above vacuously green.
  const refs = pathRefs();
  assert.ok(refs.length > 100, `only found ${refs.length} path references — the regex has stopped matching`);
  const real = new Set(everyPath(ROOT).map((p) => p.slice(ROOT.length)));
  const realList = [...real];
  const resolves = (ref: string, fromDir: string) =>
    real.has(join(fromDir, ref).slice(ROOT.length)) || real.has(ref) || realList.some((r) => r.endsWith(`/${ref}`));
  assert.equal(
    resolves("engine/definitely-not-here.ts", join(ROOT, "src")),
    false,
    "the resolver accepts a path that does not exist — it would pass everything",
  );
  assert.equal(
    resolves("engine/sourceHygiene.test.ts", join(ROOT, "src")),
    true,
    "the resolver rejects a path that DOES exist — it would fail everything",
  );
});

test("⚠ no DEAD exemption — every ELSEWHERE entry still names a referenced path", () => {
  const referenced = new Set(pathRefs().map((r) => r.path));
  const dead = ELSEWHERE.filter((e) => !referenced.has(e.path)).map((e) => e.path);
  assert.deepEqual(
    dead,
    [],
    `nothing references these any more; remove them rather than leaving a permanent hole:\n  ${dead.join("\n  ")}`,
  );
});

test("⚠ every ELSEWHERE entry states a reason", () => {
  // ⚠ The register above says eight of twelve exemptions were once wrong. A
  // reason is what makes the next audit possible; an unreasoned entry is a
  // permanent unexplained hole.
  for (const e of ELSEWHERE) {
    assert.ok(e.why.trim().length > 20, `${e.path} has no usable reason`);
  }
});

/* ── Tests a comment CLAIMS enforce something must exist ─────────────────────
 *
 * ⚠⚠ **`PATH_REF` ABOVE CANNOT SEE A GUARD NAMED WITHOUT A PATH, and that is
 * how the plot surface stayed half-pinned.** `plotHost.ts` said *"`plotDrift`
 * holds each of them byte-identical to Redline's copy"* — a sentence copied
 * VERBATIM from Draft, true there, and naming a test this repo did not have.
 * It reads as documentation of a working mechanism, which is precisely the
 * shape that cost a licence breach: `licensing/core/host.ts` described a notice
 * pipeline that did not exist here and nobody looked. `PATH_REF` requires a
 * slash and an extension, so `plotDrift` was invisible to it.
 *
 * ⚠⚠ **THE VERBATIM COPIES ARE THE RISK, and they cannot be fixed here.**
 * Measured 2026-08-28: **35 files under `src/` are byte-identical to Draft's**,
 * and their prose was authored THERE. Three of them named `portable.test.ts` as a
 * live constraint on this tree — *"keeps that true"*, *"will not let it reach
 * into"* — while this repo had no such gate.
 *
 * ⚠⚠ **THE ANSWER WAS TO MAKE THE CLAIM TRUE, NOT TO EXEMPT IT.** This repo now
 * has `ui/common/portable.test.ts`, and adding it caught a LIVE violation the
 * prose had been covering for: `ConfirmDialog.tsx` sat in the portable folder
 * importing host state, and because that file is Redline-only, Draft's own
 * sweep could never see it. **The rule was unenforced in exactly the repo that
 * broke it.** Prefer that fix to an exemption whenever the guard is one this
 * repo could own.
 *
 * ⚠ `plotStamp.ts` is the one still outstanding: it says the rule is held *"as
 * its own assertion rather than as a hope"*, and here it is exactly a hope.
 * Correcting the sentence in THIS repo is not available — it is held
 * byte-identical by `ui/common/plotDrift.test.ts` — so it is exempted below and
 * NAMED, making the hole a recorded one rather than a silent one.
 *
 * ⚠ Same `SKIP` as the sweeps above, so `licensing` is excluded — measured, it
 * contains no reference of this shape at all, so the exclusion costs nothing
 * today and is kept only for consistency with `sourceFiles`.
 */
const TEST_REF = /`([A-Za-z][A-Za-z0-9_]*(?:\.test\.tsx?|Drift))`/g;

function testRefs(): { file: string; name: string }[] {
  const out: { file: string; name: string }[] = [];
  for (const f of sourceFiles(ROOT).filter((x) => /\.(ts|tsx|mjs|js)$/.test(x))) {
    for (const m of readFileSync(f, "utf8").matchAll(TEST_REF)) out.push({ file: f, name: m[1] });
  }
  return out;
}

/**
 * A name resolves if it is itself a real file here, or if adding a .test.ts or
 * .test.tsx suffix makes one.
 *
 * ⚠ The example names in this comment are deliberately NOT in backticks. The
 * sweep below reads a backticked test name as a claim that the file exists, and
 * an illustrative placeholder is not a claim — it caught this very comment on
 * its first run, which is the probe above proving itself on real text.
 */
function testExists(name: string, real: readonly string[]): boolean {
  const bases = /\.test\.tsx?$/.test(name) ? [name] : [`${name}.test.ts`, `${name}.test.tsx`];
  return bases.some((b) => real.some((r) => r.endsWith(`/${b}`)));
}

/**
 * Guards that live in ANOTHER repo. Each needs a reason, and a dead entry fails
 * below — the same contract `ELSEWHERE` carries, and for the same reason: an
 * exemption is itself a claim.
 */
const TESTS_ELSEWHERE: readonly { name: string; why: string }[] = [
  {
    name: "plotPresets.test.ts",
    why:
      "DRAFT's test — in the Draft repo's engine/scene folder, beside its plot-presets module. Named by a comment in " +
      "`src/ui/common/PlotInkControls.tsx`, which is a PORTABLE file held byte-identical with Draft's " +
      "(`plotDrift.test.ts`), so the sentence cannot be reworded here: it arrived with the 2026-10-06 " +
      "plot-presets landing (Draft `c9f044ad`). The mechanism it names — the pen-table list and the " +
      "preset resolvers — lives in Draft's engine; Redline carries the controls and has no presets " +
      "engine of its own yet. ⚠ VERIFIED on Draft's `origin/main` with `git ls-tree`, 2026-10-06 — " +
      "NOT in the local Draft checkout, which was two days behind.",
  },
  {
    name: "vendorDrift.test.ts",
    why:
      "the SERVERS repo's own drift test — `amalgative_editor_servers/packages/protocol/test/`. " +
      "It guards couplings (1), (2), (4), (5) and (6) from that side; " +
      "`src/engine/scene/schemaVersionDrift.test.ts` is this repo's half of the same technique and " +
      "cites it as the precedent it copies. ⚠ Cannot live here: it reads THIS repo as the sibling. " +
      "⚠⚠ VERIFIED ON `origin/main` 2026-09-09, and NOT in the local checkout — that clone sits on " +
      "another session's `docs/build-product-seam`, which is behind main by four protocol modules " +
      "and eight tests. A first draft of this line said 'verified present' from an `ls` of the " +
      "working copy, which is a different claim about a different tree.",
  },
  {
    name: "updaterUx.test.ts",
    why:
      "Draft's — TRACKED there at src/updater/updaterUx.test.ts, verified 2026-08-29 by finding " +
      "it in Draft and confirming it exists NOWHERE here and NOWHERE in amalgative-support — " +
      "named in `src/updater/defaultText.ts`, which is VENDORED from `amalgative-support/updater`. " +
      "⚠⚠ CANNOT be fixed at the source in this repo: the file carries a DO NOT EDIT HERE banner " +
      "and the next `node updater/tools/sync.mjs` overwrites it. The module's own UX test lives " +
      "beside Draft's copy and is not vendored out, so this citation is correct where it was " +
      "written and unresolvable where it landed. Same standing as the `licence/src/core/text.ts` " +
      "entry in ELSEWHERE above, and arrived in the same C7 landing.",
  },
  {
    name: "numbersAndDates.test.ts",
    why:
      "Draft's — TRACKED there at src/i18n/numbersAndDates.test.ts, verified 2026-08-29 — named " +
      "in `src/updater/ui/UpdateStatusView.tsx`, also vendored and also unfixable here. " +
      "⚠⚠ STRUCTURALLY impossible in this repo, not merely absent: it lives under Draft's `src/i18n/`, " +
      "and Redline HAS NO i18n LAYER — which is the very reason the updater module sends us " +
      "`defaultText.ts` at all (an app that can translate must supply its own `UpdaterHost.text`). " +
      "⚠ So if this repo ever grows an i18n layer, sync STOPS sending `defaultText.ts` and this " +
      "entry should be re-examined rather than assumed still true.",
  },
  {
    name: "uiselPopupOutstacksTheGate.test.ts",
    why:
      "Draft's — TRACKED there under Draft's own src/ui/, added by its " +
      "`0765046`, verified 2026-08-29 — named in `ui/uiselPopupZIndex.test.ts`, which is the PORT " +
      "of it. " +
      "⚠⚠ Unlike the two entries below, this citation is CORRECTLY ATTRIBUTED and is here only " +
      "because the sweep matches on the bare filename: the prose reads \"Ported from " +
      "`amalgative_draft`'s …\", which names the repo, so it is the `plotDialogModel.ts` shape " +
      "rather than the `plotStamp.ts` shape. Nothing about it needs fixing at the source. " +
      "⚠ It could be silenced by dropping the filename, and that would be worse — where a ported " +
      "guard came from is exactly what a reader needs when the two copies drift.",
  },
  {
    name: "languageChooserValue.test.ts",
    why:
      "Draft's — it lives under Draft's own src/i18n/ and is TRACKED there, verified 2026-08-28 — " +
      "named in `ui/common/Select.tsx`, which arrived from Draft's i18n port in `5f857b0`. " +
      "⚠⚠ NOT correctly attributed, and this entry says so: the prose reads \"`languageChooserValue.test.ts` " +
      "guards that pair\" with no repo named, which in THIS repo is the `plotStamp.ts` shape — a " +
      "mechanism asserted as present that is absent — rather than the `plotDialogModel.ts` shape " +
      "that names the repo AND the absence in one sentence. " +
      "⚠ It cannot be corrected here: `ui/common/portableDrift.test.ts` holds `Select.tsx` " +
      "byte-identical to Draft's (measured 2026-08-28: identical), so an edit turns that gate red. " +
      "Fix it at the source, in Draft's copy, and this entry goes away with it.",
  },
  {
    name: "renderFailure.test.ts",
    why:
      "Draft's — it sits beside Draft's own copy of this file and is TRACKED there, verified " +
      "2026-08-28 — named " +
      "in `ui/common/plotHost.ts`, which arrived from Draft's i18n port in `10a6760`. Same shape and " +
      "same defect as the entry above: \"`renderFailure.test.ts` pins all of it\" names no repo. " +
      "⚠ It cannot be corrected here either — `ui/common/plotDrift.test.ts` gates `plotHost.ts` " +
      "byte-identical and its own comment says editing it here is the wrong move. " +
      "⚠⚠ Both entries arrived the way this register EXPECTS, exactly as `unitIsNotRendered.test.ts` " +
      "records: a Draft i18n tranche added the references, and the sweep stopped them within minutes " +
      "of the rebase onto the new base. ⚠ Worth knowing that the base itself is RED on this gate " +
      "without these two entries — `i18n/portable-text` at `10a6760` had not been run against it.",
  },
  {
    name: "plotStamp.test.ts",
    why:
      "Draft's, and named in `ui/common/plotStamp.ts`, a file copied VERBATIM from Draft — it " +
      "says the no-rescale rule is held 'as its own assertion rather than as a hope', which in " +
      "THIS repo is a hope. ⚠ It cannot be corrected here: `ui/common/plotDrift.test.ts` holds " +
      "that file byte-identical to Draft's, so an edit would break the gate. Fix it in Draft. " +
      "⚠⚠ Its sibling claim, `portable.test.ts`, WAS exempted here for the same reason and is " +
      "no longer: this repo grew its own `ui/common/portable.test.ts` on 2026-08-28, which made " +
      "the three sentences citing it TRUE rather than merely honest, and caught a live violation " +
      "on the way in. The same fix is open for this one — a Redline `plotStamp.test.ts` — and is " +
      "the better answer whenever it is available. Recorded 2026-08-28.",
  },
  {
    name: "unitIsNotRendered.test.ts",
    why:
      "Draft's, and CORRECTLY ATTRIBUTED — `ui/common/plotDialogModel.ts` says \"Draft's guard is " +
      "`unitIsNotRendered.test.ts`; it has no counterpart here\", which names the repo AND states the " +
      "absence in the same sentence. ⚠⚠ This entry is what the register is FOR, and it arrived the " +
      "way the register expects: Draft's plot i18n migration added the reference on 2026-08-28, this " +
      "sweep stopped it within minutes of the rebase, and reading the context showed the prose was " +
      "right and the exemption was missing. ⚠ Contrast the `portable.test.ts` entries, which name a " +
      "guard in the PRESENT TENSE as a live constraint on this tree — those were false here. A " +
      "sentence that says whose guard it is and that we do not have it is the correct shape, and is " +
      "the rule Draft states in `ui/common/plotHost.ts`: a portable file is read in every repository " +
      "that carries it, so its prose has to be true in all of them.",
  },
  {
    name: "versionDrift.test.ts",
    why:
      "correctly attributed, not a stale claim: `chooserDrift.test.ts` says \"`amalgative_draft`'s " +
      "OWN versionDrift.test.ts\" while explaining whose skip rule it copied. Reads as another " +
      "repo's file because it is one.",
  },
  {
    name: "printDrift",
    why:
      "Draft's gate, recounted in `selfRepoName.test.ts` as an incident that happened THERE on " +
      "2026-08-26 — they pointed a gate at a folder name that did not exist and it went red while " +
      "the sibling guard stayed green. Past tense about another repo, and the whole reason that " +
      "file exists.",
  },
];

test("⚠⚠ every TEST a comment claims enforces something actually exists here", () => {
  const real = everyPath(ROOT).map((p) => p.slice(ROOT.length));
  const exempt = new Set(TESTS_ELSEWHERE.map((e) => e.name));
  const broken = testRefs()
    .filter(({ name }) => !exempt.has(name))
    .filter(({ name }) => !testExists(name, real))
    .map(({ file, name }) => `${file.slice(ROOT.length)} names \`${name}\``);
  assert.deepEqual(
    [...new Set(broken)],
    [],
    `these comments cite a guard that is not in this repo:\n  ${[...new Set(broken)].join("\n  ")}\n` +
      `A named test reads as a mechanism that exists, and an absent one is the licence-breach ` +
      `shape. Either the test was renamed and the comment was not, or it belongs to another repo — ` +
      `in which case add it to TESTS_ELSEWHERE with a reason.`,
  );
});

test("⚠ the test sweep SEES a known-bad reference — a clean result must mean something", () => {
  // Suspect the probe, exactly as the path sweep above does.
  const refs = testRefs();
  assert.ok(refs.length > 50, `only found ${refs.length} test references — the regex has stopped matching`);
  const real = everyPath(ROOT).map((p) => p.slice(ROOT.length));
  assert.equal(
    testExists("definitelyNotAGuard.test.ts", real),
    false,
    "the resolver accepts a test that does not exist — it would pass everything",
  );
  assert.equal(
    testExists("sourceHygiene.test.ts", real),
    true,
    "the resolver rejects a test that DOES exist — it would fail everything",
  );
  // ⚠ The bare form is the one PATH_REF could not see, so it is the one to prove.
  assert.equal(testExists("chooserDrift", real), true, "the bare-name form does not resolve — the blind spot is back");
});

test("⚠ no DEAD exemption — every TESTS_ELSEWHERE entry is still referenced", () => {
  const referenced = new Set(testRefs().map((r) => r.name));
  const dead = TESTS_ELSEWHERE.filter((e) => !referenced.has(e.name)).map((e) => e.name);
  assert.deepEqual(
    dead,
    [],
    `nothing references these any more; remove them rather than leaving a permanent hole:\n  ${dead.join("\n  ")}`,
  );
});

test("⚠⚠ no exemption that this repo has since GROWN its own copy of", () => {
  /**
   * ⚠⚠ **THE SWEEP SKIPS EXEMPT NAMES BEFORE IT CHECKS RESOLUTION**, so an
   * entry stays green forever after the guard it points elsewhere for arrives
   * HERE. That is not harmless: the entry then asserts "this lives in another
   * repo" about something sitting in our own tree, and the next reader takes
   * the claim rather than the file.
   *
   * ⚠ Found on the day the register was written — `portable.test.ts` was
   * exempted in the morning and implemented in the afternoon, and nothing
   * failed. `ELSEWHERE`'s own note is that eight of twelve audited exemptions
   * were wrong; this is one of the ways they get that way.
   */
  const real = everyPath(ROOT).map((p) => p.slice(ROOT.length));
  const arrived = TESTS_ELSEWHERE.filter((e) => testExists(e.name, real)).map((e) => e.name);
  assert.deepEqual(
    arrived,
    [],
    `this repo now has its own copy of these, so the exemption is a stale claim about another ` +
      `repo — delete the entry and let the sweep resolve them normally:\n  ${arrived.join("\n  ")}`,
  );
});

test("⚠ every TESTS_ELSEWHERE entry states a reason", () => {
  for (const e of TESTS_ELSEWHERE) {
    assert.ok(e.why.trim().length > 20, `${e.name} has no usable reason`);
  }
});

/**
 * ⛔⛔ **`view.buffer.slice(0)` IS NOT "THESE BYTES AS AN ArrayBuffer".**
 *
 * It is the WHOLE backing buffer. For a `Uint8Array` that owns its buffer the two are
 * the same, which is why the idiom looks right and passes. For a VIEW they are not —
 * and Node hands out views: a small `readFileSync` result sits inside the shared
 * allocation pool. Measured 2026-10-02, Node 26.3.0: a 3,310-byte fixture at
 * `byteOffset` 24 of a **65,536-byte** `ArrayBuffer`.
 *
 * ⚠⚠ **What it cost.** `model3d/window.export.test.ts` passed the whole pool to
 * pdf-lib seven times. pdf-lib parses to the end of the buffer, and the rest of the
 * pool holds whatever else the process has read — including the loader's reads of
 * module SOURCE. On 2026-10-02 four of its six tests failed in a full run (*"Failed
 * to parse PDF document … offset=49778"*, past the end of a 3,310-byte file) and
 * passed three times in a row when run alone: what is left in the pool depends on the
 * order the reads complete in, and machine load changes it. ⚠ That run's commit was
 * pushed before its result was read — a docs-only commit, so nothing was broken by
 * it, but a red gate was treated as green for the length of one command.
 *
 * ⚠ In PRODUCT code the same idiom is a document write: Erase, Redaction and OCR each
 * replaced the open document's bytes with `result.bytes.buffer.slice(0)`. pdf-lib's
 * `save()` happens to return an array that owns its buffer, so no file was ever
 * damaged — and that is a property of a dependency, not of our code.
 *
 * ▶ The right form copies exactly the view:
 *   `u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength)`
 */
const WHOLE_BUFFER_SLICE = /\.buffer\.slice\(\s*0?\s*\)/;
/** A line that is prose ABOUT the idiom rather than a use of it. */
const isCommentLine = (line: string) => /^\s*(\*|\/\/|\/\*)/.test(line);

function wholeBufferSlices(text: string): number[] {
  const hits: number[] = [];
  text.split("\n").forEach((line, i) => {
    if (isCommentLine(line)) return;
    // ⚠ A trailing `// …` comment may NAME the idiom; only the code before it counts.
    const code = line.replace(/\/\/.*$/, "");
    if (WHOLE_BUFFER_SLICE.test(code)) hits.push(i + 1);
  });
  return hits;
}

test("⛔⛔ nothing takes `.buffer.slice(0)` of a view — that is the whole pool, not the bytes", () => {
  const offenders: string[] = [];
  let scanned = 0;
  for (const f of sourceFiles(ROOT)) {
    if (!/\.(ts|tsx|mjs|js)$/.test(f)) continue;
    // ⚠ This file's own control below SPELLS the idiom in string literals, on purpose.
    if (f.endsWith("sourceHygiene.test.ts")) continue;
    scanned++;
    for (const line of wholeBufferSlices(readFileSync(f, "utf8"))) offenders.push(`${f.slice(ROOT.length)}:${line}`);
  }
  assert.ok(scanned > 200, `only scanned ${scanned} code files`);
  assert.deepEqual(
    offenders,
    [],
    `these pass the WHOLE backing buffer where the view's own bytes were meant:\n  ${offenders.join("\n  ")}\n` +
      `Use  u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength)`,
  );
});

test("⚠ the scan tells a USE from prose about it — and the idiom really is the whole pool", () => {
  // The control on the scanner: it must catch each spelling in code…
  assert.deepEqual(wholeBufferSlices("const a = b.buffer.slice(0) as ArrayBuffer;"), [1]);
  assert.deepEqual(wholeBufferSlices("f(x.bytes.buffer.slice());"), [1], "no argument is the same whole-buffer copy");
  assert.deepEqual(wholeBufferSlices("ok();\n  g(u.buffer.slice( 0 ));"), [2]);
  // …and leave alone the exact form, and comments that name the bad one.
  assert.deepEqual(wholeBufferSlices("u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength)"), []);
  assert.deepEqual(wholeBufferSlices(" * never `.buffer.slice(0)` — see above"), []);
  assert.deepEqual(wholeBufferSlices("  // not b.buffer.slice(0)"), []);
  assert.deepEqual(wholeBufferSlices("exact(b); // never b.buffer.slice(0)"), []);
  // ⚠ An `ArrayBuffer`'s own `.slice(0)` is a plain copy and is fine — only `.buffer.` is the trap.
  assert.deepEqual(wholeBufferSlices("const copy = rt.pdfBytes.slice(0);"), []);

  // And the claim itself, on a view built by hand so it does not depend on the pool's mood:
  const pool = new Uint8Array(64).fill(0x7a);
  const view = pool.subarray(8, 12);
  assert.equal(view.buffer.slice(0).byteLength, 64, "the whole backing buffer");
  assert.equal(view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength).byteLength, 4, "the view's own bytes");
});

/**
 * ⛔⛔ **`PDFString.of(text)` WRITES A BROKEN FILE FOR ANYTHING BUT PLAIN ASCII.**
 *
 * pdf-lib's `PDFString.of` neither encodes nor escapes: one byte per UTF-16 code unit,
 * truncated, between bare parentheses. An em dash becomes a control character; an
 * unbalanced `)` ends the string early and the object no longer parses. `pdfText.ts` has
 * the measurements (2026-10-02) and is the ONE place the constructor may be called.
 *
 * ⚠ Product code under `src/` only. Test files and fixture builders write fixed ASCII to
 * build an input, and `tools/make-*-fixture.mjs` are bare-node scripts that cannot import
 * a `.ts` helper — each of those is a literal somebody can read, not user text.
 * ⚠ It catches the CALL, so it over-reports a deliberate ASCII literal. That is the safe
 * direction: `pdfAscii("…")` says the same thing and is checked.
 */
const BARE_PDF_STRING = /\bPDFString\s*\.\s*of\s*\(/;

function barePdfStrings(text: string): number[] {
  const hits: number[] = [];
  text.split("\n").forEach((line, i) => {
    if (isCommentLine(line)) return;
    if (BARE_PDF_STRING.test(line.replace(/\/\/.*$/, ""))) hits.push(i + 1);
  });
  return hits;
}

const isProductSource = (f: string) =>
  /[\\/]src[\\/]/.test(f) && /\.(ts|tsx)$/.test(f) && !/\.test\.tsx?$/.test(f) && !/Fixture\.ts$/.test(f) && !/[\\/]testing[\\/]/.test(f);

test("⛔⛔ no product code writes user text with a bare `PDFString.of(` — it goes through `pdfText.ts`", () => {
  const offenders: string[] = [];
  let scanned = 0;
  for (const f of sourceFiles(ROOT)) {
    if (!isProductSource(f)) continue;
    // ⚠ The helper is the one place the constructor belongs.
    if (/[\\/]engine[\\/]pdfText\.ts$/.test(f)) continue;
    scanned++;
    for (const line of barePdfStrings(readFileSync(f, "utf8"))) offenders.push(`${f.slice(ROOT.length)}:${line}`);
  }
  // ⚠ The population, not the defect: product files exist whether or not any offends.
  assert.ok(scanned > 300, `only scanned ${scanned} product files`);
  assert.deepEqual(
    offenders,
    [],
    `these write a PDF string with no encoding and no escaping:\n  ${offenders.join("\n  ")}\n` +
      `Use pdfText(s) for anything a person typed or will read, pdfAscii(s) for a date, a /DA or another ASCII byte string, pdfUri(s) for a link.`,
  );
});

test("⚠ the scan tells a CALL from prose about one, and knows which files are product code", () => {
  assert.deepEqual(barePdfStrings("dict.Contents = PDFString.of(m.comments);"), [1]);
  assert.deepEqual(barePdfStrings("ok();\n  T: PDFString . of (name),"), [2]);
  assert.deepEqual(barePdfStrings(" * never `PDFString.of(text)` — see pdfText.ts"), []);
  assert.deepEqual(barePdfStrings("x = pdfText(s); // was PDFString.of(s)"), []);
  assert.deepEqual(barePdfStrings("if (v instanceof PDFString) return v.decodeText();"), [], "reading one is not writing one");
  assert.equal(isProductSource("/r/src/engine/export/pdfAnnots.ts"), true);
  assert.equal(isProductSource("/r/src/engine/export/note.test.ts"), false);
  assert.equal(isProductSource("/r/src/engine/pdfa/pdfaFixture.ts"), false);
  assert.equal(isProductSource("/r/tools/make-form-fixture.mjs"), false);
});
