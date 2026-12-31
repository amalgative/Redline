import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * **A CENSUS OF WHAT DOES NOT RUN.**
 *
 * ## ⚠⚠⚠ WHY THIS EXISTS — A REGRESSION HID IN THE SKIPS AND NOTHING COUNTED THEM
 *
 * Measured 2026-09-10 by a session on the Linux host, with the large fixtures
 * present: `applyRedactions.cidFonts.fixture.test.ts` **fails**. Apply
 * Redactions leaves text a mark covers in the saved file. Bisected to
 * `b99d585`.
 *
 * ⚠⚠ **And that commit's gate was SOUND.** Its message reads *"the failing set
 * is BYTE-IDENTICAL to the 22 already failing on this commit's parent"*, and it
 * was. The test is `{ skip: NO_FHES }` — it **skipped**, for want of a 59 MB
 * fixture. It was never in the 22.
 *
 * ▶ **A SKIP AND A PASS ARE THE SAME EXIT CODE.** The regression did not hide
 * inside the environmental failures. It hid inside the environmental
 * **absences**, which nothing counted — and the ritual this repo had built,
 * *"reconcile the failures by file"*, is blind to them by construction.
 *
 * ## ⚠⚠ WHAT THIS GUARD DOES, AND WHAT IT HONESTLY CANNOT
 *
 * It makes the darkness **countable and loud**: a census of every
 * `test(…, { skip: X })` in the suite, grouped by condition, against a recorded
 * baseline. A NEW skip, or a NEW class of skip, fails here.
 *
 * ⛔ **It cannot tell you a skipped test would have PASSED.** Nothing can,
 * except running it where its fixture is. What it changes is that the quantity
 * of absence is a number somebody has to look at — so *"the failing set is
 * unchanged"* can no longer be said without *"…and 295 assertions did not run"*
 * beside it.
 *
 * ⛔⛔ **AND IT CANNOT SEE A TOOL THAT SKIPS ITSELF — MEASURED, THE SAME DAY.**
 * This is a census of TEST FILES. `tools/collab-frames.mjs` went dark on the
 * Linux host for the same hardcoded-name reason as the two drift gates, and it
 * is not a test file: it PRINTED `{"skip": …}`, exited **0**, and took the five
 * `collabProtocolDrift` tests that consume it down with it — as *absent* rather
 * than *broken*.
 *
 * ▶ The consequence WAS counted here, as five sites under `NO_REAL`. **The cause
 * was invisible**, and the register entry for `NO_REAL` said "absent sibling, or
 * a zod mismatch" — neither of which it was. ⚠ A census of one file type cannot
 * see a dependency of another; what closed that particular hole was a test
 * reading the tool's source, in `collabProtocolDrift.test.ts`.
 *
 * ⚠ It fails on GROWTH, not on the total, for `doorCensus.test.ts`'s reason: a
 * guard demanding zero would be switched off within a week. Most of these are
 * legitimate — a 79 MB Bluebeam fixture is not going in git.
 *
 * ## ⚠⚠ THIS NUMBER AND THE SUITE'S "N skipped" ARE DIFFERENT MEASUREMENTS
 *
 * **They will sit near each other in a handoff and read as a discrepancy. They
 * are not.** This is a STATIC scan of `{ skip: X }` sites in source, so it is
 * the same number on every machine: **what COULD go dark**. `npm test`'s
 * `ℹ skipped N` is what DID, on the host that ran it — 284 on the macOS
 * worktree, **0** on the Linux host where the fixtures and siblings are present
 * (measured 2026-09-10, same commit, same total of 4693 tests).
 *
 * ▶ So a rising static count means somebody added a gated test; a rising runtime
 * count means a machine lost something it used to have. Neither substitutes for
 * the other, and quoting one as the other is how *"0 skipped"* would be reported
 * as *"nothing is gated"*.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(HERE, "..", "..");

/**
 * ⚠⚠⚠ **ANCHORED ON `test(` WITH A TITLE, AND THAT IS NOT FUSSINESS.** The first
 * version matched a bare `{ skip:` anywhere and reported **20 conditions and 302
 * sites**, including `string`, `true` and `false` — because it was reading TYPE
 * ANNOTATIONS like `| { skip: string }` in `collabProtocolDrift.test.ts`. The
 * true figures are 18 and 295.
 *
 * ▶ A census is a claim about a set. Three of the twenty members of that set
 * were not skips at all, and the only reason it was caught is that `true` and
 * `false` looked wrong enough to check. **The control at the foot of this file
 * pins that exact false positive.**
 */
const SKIP_OPTION =
  /\b(?:test|it)\s*\(\s*(?:"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`|'(?:[^'\\]|\\.)*')\s*,\s*\{\s*skip:\s*([A-Za-z_$][A-Za-z0-9_$.]*|true|false)/g;

/**
 * Comments out, before anything is counted.
 *
 * ## ⚠⚠ THIS FILE'S OWN JSDoc WAS IN THE CENSUS, AND THAT IS THE PRECEDENT
 *
 * `classNames.test.ts` strips comments for the same reason and records why:
 * *"a scan for a string is a scan for a SPELLING, and a comment is not code"* —
 * three phantom findings came from prose there.
 *
 * ▶ Here it was a paragraph of mine explaining the matcher, which quoted a
 * literal `test(…, { skip: … })` to explain what it matches. The scan counted
 * the explanation. **Measured: 296 sites with comments in, 295 with them out.**
 * Any file's prose could do the same.
 */
function stripComments(src: string): string {
  /* ⚠ Block comments first: a `//` inside a block comment is not a line comment,
     and stripping line comments first would leave the block's tail behind. */
  return src.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/^[ \t]*\/\/.*$/gm, " ");
}

export interface SkipCensus {
  files: number;
  sites: number;
  byCondition: Map<string, { sites: number; files: Set<string> }>;
}

function census(): SkipCensus {
  const byCondition = new Map<string, { sites: number; files: Set<string> }>();
  let files = 0;
  let sites = 0;
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir)) {
      const p = join(dir, entry);
      if (statSync(p).isDirectory()) {
        if (entry !== "node_modules") walk(p);
        continue;
      }
      if (!/\.test\.tsx?$/.test(entry)) continue;
      files += 1;
      const text = stripComments(readFileSync(p, "utf8"));
      for (const m of text.matchAll(SKIP_OPTION)) {
        const cond = m[1]!;
        const row = byCondition.get(cond) ?? { sites: 0, files: new Set<string>() };
        row.sites += 1;
        row.files.add(relative(SRC, p));
        byCondition.set(cond, row);
        sites += 1;
      }
    }
  };
  walk(SRC);
  return { files, sites, byCondition };
}

/**
 * Every skip condition the suite uses, and what a machine needs to satisfy it.
 *
 * ⚠ Grouped by CAUSE rather than by file: 82 file-and-condition pairs reduce to
 * three reasons, and a register with 82 hand-written notes is one nobody reads.
 * ⚠⚠ **`fixtureAbsent(…)` is the shared helper** every `NO_*` here is built
 * from, so these are all one mechanism wearing different names.
 */
const REGISTERED: Record<string, string> = {
  /* ── a large PDF fixture is not in this checkout ────────────────────────── */
  NO_BB: "fixtureAbsent(BB_TEST) — the Bluebeam round-trip fixture. The largest block of dark assertions by far.",
  NO_FHES:
    "fixtureAbsent(FHES) — the 59 MB bid set. ⚠⚠ THIS IS THE ONE THAT HID THE 2026-09-10 REDACTION REGRESSION: " +
    "applyRedactions.cidFonts.fixture.test.ts is gated on it, so the commit that broke Apply Redactions gated green.",
  NO_FIX: "fixtureAbsent(<the file's own interop fixture>) — BB_TEXTPAD, BB_DASHES or BB_IMAGE. ⚠ Said BB_TEXTPAD alone; the dash, image and redaction files use the same name for theirs.",
  NO_TOOLS: "fixtureAbsent(BB_TOOLS) — the tool-chest fixture.",
  NO_CHARLES: "fixtureAbsent(CHARLES) — the Charles Drive set.",
  NO_REPLIES: "fixtureAbsent(BB_REPLIES) — the reply-thread fixture.",
  NO_CLOUDS: "fixtureAbsent(BB_CLOUDS) — the revision-cloud fixture.",
  NO_AMED: "fixtureAbsent(BB_TEST_AMED) — the .amed sidecar beside BB_TEST.",
  NO_FHES_AMED: "fixtureAbsent(FHES_AMED) — the .amed sidecar beside the bid set.",
  NO_SHEETS: "fixtureAbsent(FHES) ?? fixtureAbsent(CHARLES) — either large sheet set will do.",
  SAMPLE_ABSENT: "fixtureAbsent(SAMPLE) — the bundled sample.pdf.",
  SKIP:
    "fixtureAbsent(SAMPLE), spelled `SKIP` in batchWatermark.test.ts and payloadReplace.test.ts — AND, since " +
    "2026-09-23, the live-server gates huddleLive.test.ts and planroomLive.test.ts, where it means a servers " +
    "checkout without the Huddle / Plan Room code or node_modules/nodemailer (set AMED_SERVERS, or npm ci there).",
  HAS_CODE:
    "huddleLive.test.ts and planroomLive.test.ts, since 2026-10-01: the servers checkout that would be BOOTED has " +
    "no Huddle / Plan Room code at all (or there is no checkout). ⚠ This guards the schema-version check, which " +
    "FAILS on a stale checkout and skips only on an absent one — it needs no node_modules. Set AMED_SERVERS, or pull.",
  NO_FIXTURE_SET: "missingFixtures() non-empty — a census of the WHOLE fixture set (appearanceFitScan) needs every member.",
  NO_GEN: "src-tauri/gen/schemas absent — a Rust build writes it. Re-run REQUIRED in the gate's cargo job (AMED_REQUIRE_TAURI_GEN=1).",
  fixtureAbsent: "the shared helper called INLINE at the skip site rather than through a NO_* constant.",
  present: "`present ? false : …` — fixture presence written inline rather than through a NO_* constant.",
  existsSync: "the same, written as a bare existsSync at the call site.",
  false: "a skip option hardcoded off — the test always runs. Harmless, and counted so it cannot quietly become true.",

  /* ── a GITIGNORED OWNER DOCUMENT is not in this checkout ────────────── */
  NO_FEATURE_LIST:
    "Feature_list.md absent — it is gitignored by the owner (.gitignore:118, same treatment as spec_hard.md), " +
    "so a clone without the owner's machine cannot read it. ⚠ THREE sites, in TWO files: rolePresets.test.ts " +
    "asserts the five §23 role names still appear on its `role-based workspaces` line; and since 2026-10-02 both " +
    "tests in testing/sectionCitations.test.ts — the §n sweep and its anti-vacuity partner — which used to log a " +
    "sentence and `return`, reporting ✔ PASS and contributing nothing here. To satisfy them: put the owner's " +
    "Feature_list.md at the repo root. ⚠⚠ What goes dark is the tie between the product's preset NAMES and the " +
    "canonical spec line, AND every §n citation in src/, tools/ and docs/ — on 2026-10-02 that second block was " +
    "dark on the Mac for a whole day (its suites ran in worktrees, which have no gitignored files) while five " +
    "wrong citations sat on a branch; the Linux host was the only one checking them.",

  /* ── a SIBLING REPO is not beside this one ──────────────────────────────── */
  ABSENT:
    "a sibling repo is not where a drift gate looked. ⚠⚠ NOT always a bare clone: on 2026-09-10 seven of these " +
    "were dark on the Linux host because two gates hardcoded `amalgative_editor_servers` and that host calls it " +
    "`Amalgative Server`. Both now resolve through devDir/siblingRepo and schemaVersionDrift carries a tripwire " +
    "that FAILS when siblings exist under another name.",

  /* ── a tool could not produce its input ─────────────────────────────────── */
  NO_REAL:
    '`"skip" in REAL` — tools/collab-frames.mjs could not build frames from the servers\' schemas, which it ' +
    "reports rather than throwing. ⚠⚠ MEASURED 2026-09-10: the cause was NOT an absent sibling or a zod " +
    "mismatch — it was a HARDCODED NAME in the tool, the third copy of a list two test files already " +
    "cross-checked. It printed {\"skip\": …}, exited 0, and took these five tests down as ABSENT rather " +
    "than BROKEN. All three copies are now checked against each other by collabProtocolDrift.",

  /* ── a validator program is not installed on this host ───────────────────── */
  NO_VERAPDF:
    "veraPDF not installed (brew install verapdf; any host with Java). pdfa.veraPdf.test.ts is §58.1's SECOND " +
    "instrument — without it nothing in the suite says a converted file CONFORMS, only that the converter ran. " +
    "Installed on the owner's Mac 2026-09-17.",
  NO_CFF_FONT:
    "no Latin OpenType-CFF font on this host (pdfaFixture.findCffFont). None ships with macOS — measured " +
    "2026-09-17 — so §58.1.1's CFF embedding path is exercised on hosts that carry one (Linux, commonly).",
  NO_CFF_VALIDATION:
    "NO_VERAPDF ?? NO_CFF_FONT — veraPDF judging a CFF-embedded file needs BOTH. Dark on the Mac (no CFF font) " +
    "until a Linux host with veraPDF runs it.",
  CENSUS_ABSENT:
    "registerHonesty.test.ts: `menu-census.json` or `register-gaps.json` absent — both are internal census ledgers excluded in the public snapshot.",
};

/**
 * Measured 2026-09-10 on the macOS worktree.
 *
 * ⚠ **This is not a debt figure and must not be driven to zero.** A 79 MB
 * Bluebeam fixture is not going into git, and a guard demanding zero would be
 * switched off within a week. It fails on GROWTH — `doorCensus.test.ts`'s rule
 * and for its reason.
 *
 * ⚠⚠ **Lowering it when fixtures arrive is correct and welcome.** Raising it is
 * a decision that belongs in a commit message with the reason: a new skip is a
 * new assertion that does not run, and this file exists because one of those
 * concealed a redaction defect for two days.
 *
 * ▶ **295 → 313 on 2026-09-14, deliberately.** Eighteen redaction tests
 * (`applyRedactions.fixture`, `redactPage.fixture`, `removeAnnots.fixture`,
 * `annotationLeak`) read `BB_textpad`/`BB_dashes`/`BB_image` with NO skip, so
 * where the fixture is absent they FAILED with ENOENT rather than skipping — on
 * this Mac (they were 18 of its 19 standing failures) and in CI. They were never
 * counted here because they were never skip sites. The dark assertions did not
 * increase: they were already not running, as red lines nobody could tell from a
 * real regression. ⚠ Lower it again when the fixture archive reaches this Mac.
 * ▶ **313 → 314, same day**: `appearanceFitScan`'s whole-set census, which
 * FAILED the same way (`NO_FIXTURE_SET`).
 * ▶ **314 → 317, same day**: `windowCapability`'s three ACL tests (`NO_GEN`) — and
 * those three are re-run as REQUIRED in the gate's cargo job, so CI keeps them lit.
 * ▶ **317 → 318, 2026-09-17**: `pdfa.veraPdf.test.ts` (`NO_VERAPDF`) — ONE site in
 * source, four tests at run time (a loop over four inputs). Lit on the Mac, where
 * veraPDF is installed; ⚠ dark in CI and on any host without it until it is.
 * ▶ **318 → 320, same day**: the CFF font path — one structure test (`NO_CFF_FONT`)
 * and one veraPDF test (`NO_CFF_VALIDATION`). ⚠ BOTH dark on the Mac, which has no
 * CFF font; they light on a Linux host with one (and veraPDF, for the second).
 */
/*
 * ▶ **317 → 318 on 2026-09-19, deliberately, and it is ONE site.**
 * `engine/settings/rolePresets.test.ts` ties the five §23 role names to
 * `Feature_list.md`'s own line, and that file is gitignored by the owner. The
 * alternative was a `t.skip()` inside the body, which this census cannot see —
 * a dark assertion hidden from the instrument built to count dark assertions.
 * ⚠ Nothing else in that file skips: every assertion about the presets
 * themselves reads only the repo.
 */
/*
 * ▶ **318 / 320 → 321 on 2026-09-21: `next/edit-text` merged, and it is the union.**
 * Measured with this file's own `SKIP_OPTION` against the merge base (317), both parents
 * and the merged tree. Per file vs the base: `settings/rolePresets.test.ts` +1 (main,
 * above), `pdfa/pdfa.veraPdf.test.ts` +2 and `pdfa/pdfaFontsWide.test.ts` +1 (edit-text —
 * §58.1's veraPDF/CFF assertions, dark on any host without veraPDF). No other file moved.
 */
/*
 * ▶ **321 → 327 on 2026-09-23, `next/huddle` H1.1: `src/ipc/huddleDrift.test.ts`,
 * coupling (11).** Six `{ skip: ABSENT }` sites, the same discipline as
 * `collabProtocolDrift.test.ts`: dark only on a clone with no servers checkout beside it.
 * Measured running (not skipped) on this Mac against servers `origin/main` `5165907`.
 */
/*
 * ▶ **327 → 328, same day, H1.2: `src/ipc/huddleLive.test.ts`** — the client driven
 * against the REAL self-hosted server. ⚠ It is dark wherever the servers checkout
 * `devDir` finds (the MAIN one, even from a worktree) lacks the Huddle code or
 * `nodemailer` — on this Mac on 2026-09-23 it was 20 commits behind, so it skipped by
 * default and ran green with `AMED_SERVERS` pointed at the servers worktree. Pull that
 * checkout and `npm ci` there to light it.
 */
/*
 * ▶ **328 → 329, same day: `huddleDrift.test.ts` gained the artifact-name check** (from the
 * archive work) — one more `{ skip: ABSENT }`, dark only with no servers checkout beside.
 */
/*
 * ▶ **329 → 336 on 2026-09-23, `next/planroom` step 1: `src/ipc/planroomDrift.test.ts`,
 * coupling (12).** Seven `{ skip: ABSENT }` sites, `huddleDrift.test.ts`'s discipline:
 * dark only on a clone with no servers checkout beside it. Measured RUNNING (0 skipped) on
 * this Mac against servers `origin/main` `16438cf`.
 */
/*
 * ▶ **336 → 337, same day, step 2: `src/ipc/planroomLive.test.ts`** — the client driven
 * against the REAL self-hosted server (`SKIP`, `huddleLive.test.ts`'s condition): dark where
 * the servers checkout `devDir` finds lacks the Plan Room code or `nodemailer`. Measured
 * RUNNING on this Mac — the main servers checkout is at `16438cf`.
 */
/*
 * ▶ **337 → 339, 2026-10-01: the server-version checks in `huddleLive.test.ts` and
 * `planroomLive.test.ts`** (`HAS_CODE`). Each reads the schema version of the servers tree it
 * is about to BOOT and FAILS on a difference — for eight days both files, and both
 * collaboration probes, passed against a clone one Huddle schema version behind the client
 * (`tools/serverUnderTest.mjs`). Dark only where there is no servers checkout with the code;
 * a STALE one is red. Measured RUNNING on this Mac — the main servers clone is at `9d24f1c`.
 */
/*
 * ▶ **339 → 341, 2026-10-02: both tests in `testing/sectionCitations.test.ts`**
 * (`NO_FEATURE_LIST`) — the §n sweep and its anti-vacuity partner. ⚠⚠ NOTHING STOPPED
 * RUNNING: these two were ALREADY dark wherever `Feature_list.md` is absent. They logged a
 * sentence and `return`ed, so they reported **✔ PASS** and this census could not see them —
 * the option form is what it matches. The number went up because the absence became
 * COUNTABLE, not because coverage fell.
 * ▶ Why it was worth a baseline raise: on 2026-10-02 every Mac suite ran in a worktree,
 * which has no gitignored files, so the §n sweep did not run there ALL DAY while five wrong
 * citations sat on a branch — and its "2 tests, 2 pass" read as having checked everything.
 * The Linux host was the only one executing it. A skip that cannot be counted is the dark
 * assertion this file exists to surface, and these were the file's own.
 * ⚠ Measured RUNNING on the Linux host — `Feature_list.md` is present there (1945 lines,
 * sha256 74a917020ed9); SKIPPED in any worktree without it, which is the point.
 */
/*
 * ▶ **341 → 349, 2026-10-02: `a11y/tagDocument.veraPdf.test.ts`** (`NO_VERAPDF`, and
 * `NO_CHARLES` for the real 21-sheet set) — §34.6's SECOND INSTRUMENT: veraPDF `ua1` judging
 * what Save a Tagged Copy writes. Eight sites: the untagged control, a compliant copy, a
 * markup with no comment, a font not embedded, unlabelled fields, an artifact inside the
 * figure, the Charles set, and this app's own export (one site, two modes).
 * ⚠ RUNNING on this Mac (veraPDF installed 2026-09-17); DARK on the Linux host, which has no
 * veraPDF — so for tagging, "green on both hosts" means the structural tests ran on both and
 * the validator on one. The fixture-free `tagDocument.test.ts` runs everywhere.
 */
/*
 * ▶ **349 → 350, 2026-10-03: `edit/paragraph.test.ts`** (`NO_FHES`) — §45.2 Edit Paragraph on
 * a REAL general note of the FHES bid set: re-wrapped, read back by pdf.js, and every other
 * character on the sheet where it was. One site.
 * ⚠ It is the test that found the defect the synthetic fixture could not: the real note
 * refused every edit, because a claim began at a line's last ink and met the line's own
 * trailing space. ⚠ RUNNING on both hosts whenever the suite is pointed at the fixtures: the
 * Mac has the FHES PDF, and its gate run on 2026-10-03 shows the test passing (4.3 s). It is
 * dark only in a run with no `AMED_FIXTURES` — which is how this note first came to say
 * "dark on the Mac": one such run, read as a fact about the host.
 * The other 24 tests in that file build their own PDF and run everywhere.
 */
/*
 * ▶ **350 → 353, 2026-10-06: the three Draft drift gates each NAME THE COMMIT THEY READ**
 * (`plotDrift`, `portableDrift`, `chooserDrift` — one test each, `ABSENT`). They skip where
 * the rest of those files skip, on a bare clone with no Draft beside it, and for the same
 * reason; where Draft is checked out they run and FAIL if its `origin/main` cannot be
 * resolved. Three sites, none dark on either working host.
 */
/*
 * ▶ **353 → 354, 2026-10-07: `licensingDrift` NAMES THE HUB COMMIT IT READ** — the fourth
 * `origin/main` reader, given the same one test the three Draft gates got the day before
 * (`ABSENT`: no hub beside this checkout). It runs on both working hosts.
 */
/*
 * ▶ **354 → 355, 2026-10-13: `ocrCredits` asks whether what is STAGED ON THIS MACHINE is
 * credited** — one test, skipped only where no OCR engine is staged (`src-tauri/binaries/lib`
 * absent: a bare clone, or a worktree nobody linked it into). It runs on both working hosts,
 * and the same question is asked unconditionally of the three sets read out of the published
 * packages, which need no staged tree.
 */
/*
 * ▶ **355 → 358, 2026-10-18: `updaterDrift` reads the hub's updater at `origin/main`** — three
 * tests, `ABSENT`, skipped only where no hub is checked out beside this repo, exactly as
 * `licensingDrift`'s are. It runs on both working hosts.
 */
/*
 * ▶ **358 → 363, 2026-12-12: open-source public snapshot prep** — three `CENSUS_ABSENT`
 * sites in `registerHonesty.test.ts` (`menu-census.json` / `register-gaps.json` excluded
 * in public snapshot), one `existsSync(SETUP)` check in `releaseLayout.test.ts`
 * (`docs/PUBLIC_REPO_SETUP.md` excluded), and one `existsSync(XFDF_DOC)` check in
 * `xfdfSkipReason.test.ts` (`docs/XFDF_CONFORMANCE.md` excluded).
 */
/*
 * ▶ **363 → 367, 2026-12-30: real-drawing takeoff fixture tests** — canonical `NO_FHES` /
 * `NO_CHARLES` guards replacing ad-hoc `!hasFhes` checks in `realDrawingsTakeoff.test.ts`,
 * `wave13RealDrawingPolish.test.ts`, and `wave14SchedulesAlternatesSubmittals.test.ts`.
 */
/*
 * ▶ **367 → 368, 2026-12-30: Wave 16 batch full-set Auto-Takeoff FHES test** — one
 * `NO_FHES` guard in `wave16FullSuiteScaleup.test.ts`.
 */
const BASELINE_SITES = 368;

test("⚠⚠ the census sees the suite — a scan of nothing registers everything", () => {
  const c = census();
  assert.ok(c.files > 300, `only ${c.files} test files scanned — the walk is not reaching the suite`);
  assert.ok(c.byCondition.has("NO_BB"), "NO_BB is the largest skip class in this repo and was not found");
  assert.ok(c.sites > 100, `only ${c.sites} skip sites found — the matcher is not matching`);
});

/**
 * ⚠⚠⚠ **THE ASSERTION. A NEW SKIP IS A NEW ASSERTION THAT DOES NOT RUN**, and
 * on 2026-09-10 one of those concealed a defect in the redaction tool for two
 * days while every gate reported clean.
 */
test("⚠⚠⚠ no NEW test has gone dark", () => {
  const c = census();
  if (c.sites > BASELINE_SITES) {
    const rows = [...c.byCondition.entries()]
      .sort((a, b) => b[1].sites - a[1].sites)
      .map(([k, v]) => `      ${String(v.sites).padStart(4)}  ${k}  (${v.files.size} file(s))`)
      .join("\n");
    assert.fail(
      `${c.sites} skip sites, up from ${BASELINE_SITES}.\n` +
        "    A skipped test and a passing one are the same exit code. If this is deliberate — a new\n" +
        "    fixture-gated test — raise BASELINE_SITES in the same commit and say why. If it is not,\n" +
        "    something stopped running.\n" +
        rows,
    );
  }
  /* ⚠ If it FALLS, lower the baseline: leaving it high re-opens the gap, which
     is the one thing this guard exists to prevent. */
  assert.ok(
    c.sites >= BASELINE_SITES - 10,
    `skip sites have fallen to ${c.sites}; lower BASELINE_SITES from ${BASELINE_SITES} so the guard stays tight`,
  );
});

/**
 * ⚠⚠ **A NEW CLASS of darkness must be explained.** The count above catches
 * MORE of a known absence; this catches a KIND nobody has written down — a new
 * fixture, a new sibling, a new tool that can fail to produce its input.
 */
test("⚠⚠ every skip condition is registered with what a machine needs to satisfy it", () => {
  const c = census();
  const unregistered = [...c.byCondition.keys()].filter((k) => !(k in REGISTERED)).sort();
  assert.deepEqual(
    unregistered,
    [],
    "these skip conditions are not in REGISTERED. A skip is a claim that something cannot run HERE; " +
      "an unregistered one is a claim nobody has re-checked. Add it with what a machine needs.",
  );

  /* ⚠ And no DEAD entry: a registered condition nobody uses any more is a note
     describing a skip that no longer exists, which is how a register rots. */
  const dead = Object.keys(REGISTERED).filter((k) => !c.byCondition.has(k)).sort();
  assert.deepEqual(dead, [], "these are registered but nothing skips on them any more — remove them");

  for (const [k, why] of Object.entries(REGISTERED)) {
    assert.ok(why.length > 20, `${k}'s note says nothing useful`);
  }
});

/**
 * ⚠⚠⚠ **THE CONTROL ON THE MATCHER, AND IT PINS A FALSE POSITIVE THIS FILE
 * ACTUALLY HAD.** The first version matched a bare `{ skip:` anywhere and
 * counted `string`, `true` and `false` as skip conditions — it was reading TYPE
 * ANNOTATIONS (`| { skip: string }` in `collabProtocolDrift.test.ts`). It
 * reported 20 conditions and 302 sites; the truth is 18 and 295.
 *
 * ▶ `CLAUDE.md`: *a control catches a reader that cannot SEE; nothing catches
 * one that matches too MUCH.* This is what catching it looks like — a case that
 * must NOT match, beside a case that must.
 */
test("⚠⚠⚠ the matcher reads test OPTIONS, not type annotations that mention skip", () => {
  const mustNot = [
    "type Reading = { kind: string } | { skip: string };",
    "const r: { skip: string } = read();",
    "interface X { skip: boolean }",
    "const opts = " + "{ skip: NO_BB };", // an object literal that is not a test call
  ];
  for (const line of mustNot) {
    SKIP_OPTION.lastIndex = 0;
    assert.equal(SKIP_OPTION.test(line), false, `matched a non-test: ${line}`);
  }

  /**
   * ⚠⚠ **ASSEMBLED, NOT WRITTEN OUT — because this file is inside the census.**
   * A literal `test("…", { skip: NO_BB }` here is matched by the very scan
   * above, and the first version of this file inflated its own baseline by
   * three: NO_BB, NO_FHES and ABSENT each gained a site that was an EXAMPLE.
   * ▶ A census that counts its own examples is measuring itself. Concatenating
   * keeps the runtime check identical and leaves nothing in the source for the
   * matcher to find — which is better than excluding this file by name, since an
   * exclusion would also hide a real skip if one ever landed here.
   */
  const OPEN = "{ skip: ";
  const mustMatch = [
    `test("a title", ${OPEN}NO_BB }, () => {});`,
    `it(\`a title\`, ${OPEN}ABSENT }, async () => {});`,
    `test("with a comma, in the title", ${OPEN}NO_FHES }, () => {});`,
  ];
  for (const line of mustMatch) {
    SKIP_OPTION.lastIndex = 0;
    assert.equal(SKIP_OPTION.test(line), true, `did not match a real skip: ${line}`);
  }
});
