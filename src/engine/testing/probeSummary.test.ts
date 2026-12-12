import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseProbeSummary,
  readProbeRow,
  renderProbeBody,
  stalenessSentence,
} from "../../../tools/probeSummary.mjs";

/**
 * **The probe-suite row is the one figure in `NEXT_SESSION.md` that cannot be
 * re-measured cheaply, and it has been wrong four times.**
 *
 * 43/43 for two sessions after the suite reached 46. 50/50 through 52 and 53
 * probes. And on 2026-09-08 it was found certifying **53/53, `RUNNER_EXIT=0`**
 * for a suite that **could not start at all** — `drive.mjs` had not parsed since
 * the previous afternoon and every probe imports it. That run was real and
 * predates the breaking commit by hours: **stale in the direction that reads as
 * reassurance**, on the figure a reader uses to decide whether a UI change is
 * covered.
 *
 * ## ⚠⚠ WHAT THIS FILE IS ACTUALLY GUARDING
 *
 * `docs:counts` regenerates the row by READING ITS OWN PREVIOUS OUTPUT — there
 * is no cheap re-measurement, so render and parse are a **round trip**. A
 * wording change to one silently breaks the other, after which every run refuses
 * and the cheapest-looking repair is to delete the check. The round trip is
 * asserted below for exactly that reason.
 */

const REC = { passed: 60, total: 60, exit: 0, date: "2026-09-08", sha: "5a8be2d" };

/* ── the runner's summary line ─────────────────────────────────────────────── */

test("⚠⚠ a clean run is exit 0", () => {
  const s = parseProbeSummary("blah\n\n60/60 probes passed.\n");
  assert.deepEqual(s, { passed: 60, total: 60, skipped: 0, exit: 0 });
});

test("⚠⚠⚠ a probe that COULD NOT START is a skip, and must not read as a pass", () => {
  /**
   * ⚠ This is the live one, not a hypothetical. Without
   * `PW_MODULES=$HOME/.cache/pw/node_modules` every probe exits **2**, which
   * `run-all.mjs` counts as "could not start". A summary of "0/60 probes passed,
   * 60 could not start" describes a suite that measured NOTHING, and the row
   * must not record `RUNNER_EXIT=0` for it.
   */
  const s = parseProbeSummary("x\n\n52/60 probes passed, 8 could not start.\n");
  assert.deepEqual(s, { passed: 52, total: 60, skipped: 8, exit: 1 });
  const none = parseProbeSummary("x\n\n0/60 probes passed, 60 could not start.\n");
  assert.equal(none!.exit, 1, "a suite where nothing ran was recorded as a clean run");

  /**
   * ⚠⚠ **THE RUNNER CANNOT PRODUCE THE NEXT LINE, AND THAT IS WHY IT IS HERE.**
   * `run-all.mjs` computes `passed = total - failed - skipped`, so any skip makes
   * `passed < total` — which means `passed === total` ALONE would give the right
   * answer for every log the runner writes.
   *
   * ▶ Measured: deleting `&& skipped === 0` from `parseProbeSummary` passed the
   * whole of this file, 9/9. **A mutation that survives is either a redundant
   * guard or an untested one, and this was the first.** The clause is kept as a
   * defence against a log that is not the runner's arithmetic — truncated, two
   * runs concatenated, hand-edited — and it is now asserted rather than merely
   * present, so the next mutation run distinguishes the two.
   */
  const impossible = parseProbeSummary("x\n\n60/60 probes passed, 3 could not start.\n");
  assert.equal(
    impossible!.exit,
    1,
    "a log claiming a full pass AND skipped probes was recorded as a clean run; it is not the " +
      "runner's arithmetic, so it is not the runner's log",
  );
});

test("⚠⚠ a failing run is exit 1 even with no skips", () => {
  assert.equal(parseProbeSummary("x\n\n59/60 probes passed.\n")!.exit, 1);
});

test("⚠ an INCOMPLETE log yields null — the caller refuses rather than parsing what is there", () => {
  /**
   * ⚠ A killed runner leaves a log full of `PASSED —` headers. Counting those
   * would report a partial run as a whole one; the summary line is the only
   * thing the runner writes once, at the end.
   */
  assert.equal(parseProbeSummary("PASSED — one\nPASSED — two\n"), null);
  assert.equal(parseProbeSummary(""), null);
});

/* ── the round trip, which is the point ────────────────────────────────────── */

test("⚠⚠⚠ THE ROUND TRIP: what `renderProbeBody` writes, `readProbeRow` reads back", () => {
  const line = `| full probe suite | ${renderProbeBody(REC, stalenessSentence(0))} |`;
  assert.deepEqual(readProbeRow(line), REC, `could not read back:\n  ${line}`);
});

test("⚠⚠ the round trip survives EVERY staleness clause", () => {
  /**
   * ⚠ The clause is recomputed on each run and is NOT part of the record, so it
   * sits after the values in the same cell. If any wording of it swallowed the
   * closing backtick or the date, the carry-forward would break only in the
   * unreachable-sha case — the rarest one, and the one nobody would test by hand.
   */
  for (const clause of [stalenessSentence(0), stalenessSentence(1), stalenessSentence(37), stalenessSentence(null), stalenessSentence(NaN)]) {
    const line = `| full probe suite | ${renderProbeBody(REC, clause)} |`;
    assert.deepEqual(readProbeRow(line), REC, `clause broke the round trip: ${clause}`);
  }
});

test("⚠ the record does NOT carry the staleness clause forward", () => {
  // It is a claim about a distance that changes with every commit. Carrying it
  // would preserve "nothing has changed since" across the commits that changed
  // things — which is the exact shape of the defect this row keeps having.
  const stale = `| full probe suite | ${renderProbeBody(REC, stalenessSentence(9))} |`;
  assert.deepEqual(Object.keys(readProbeRow(stale)!).sort(), ["date", "exit", "passed", "sha", "total"]);
});

/* ── "I cannot tell" is not "nothing changed" ──────────────────────────────── */

test("⚠⚠⚠ an UNREACHABLE commit says so — it does not report zero drift", () => {
  /**
   * ⚠ A rebase or a shallow clone makes the recorded sha unresolvable. Returning
   * "nothing has changed since" there would turn *I cannot tell* into a
   * reassurance, which is the entire family of defect this row belongs to.
   */
  const s = stalenessSentence(null);
  assert.match(s, /not reachable/);
  assert.ok(!/nothing under/.test(s), "an unmeasurable age was reported as no drift");
});

test("⚠ zero, one and many read correctly — and one is SINGULAR", () => {
  /**
   * ⚠⚠ **The first version of this test matched an ALTERNATION of two wordings**,
   * one of which was just the bare number — so it passed over "**1 commit** have
   * touched", which is what shipped and what the very next regeneration wrote
   * into the start-here. A test written to pass rather than to check reads
   * exactly like one that checks.
   *
   * ⚠⚠⚠ And writing that regex INTO this comment broke the file, for the third
   * time today: the alternation ended with a star and a slash, which closes a
   * block comment. Described, never quoted — the only fix that works.
   */
  assert.match(stalenessSentence(0), /^✅ nothing under/);
  assert.equal(
    stalenessSentence(1).startsWith("⚠⚠ **1 commit has** touched"),
    true,
    `singular: ${stalenessSentence(1)}`,
  );
  assert.equal(
    stalenessSentence(4).startsWith("⚠⚠ **4 commits have** touched"),
    true,
    `plural: ${stalenessSentence(4)}`,
  );
  assert.ok(!/^✅/.test(stalenessSentence(1)), "a drifted row must not open with a tick");
});
