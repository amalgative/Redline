/**
 * The probe-suite row's format, in one place — parsed and rendered by the same
 * module so the two cannot drift.
 *
 * ## ⚠⚠⚠ WHY THIS IS A MODULE AND NOT FOUR LINES IN `doc-counts.mjs`
 *
 * The probe result is the ONE row `doc-counts` cannot re-measure: the suite needs
 * a browser, a free port and half an hour. So a regeneration READS THE PREVIOUS
 * MEASUREMENT BACK OUT of the row it wrote. **Render and parse are therefore a
 * round trip, and a wording change to one silently breaks the other** — after
 * which the tool refuses every run and the honest fix looks like deleting the
 * check. `probeSummary.test.ts` asserts the round trip; that is the whole reason
 * this is importable.
 *
 * ⚠ This row has been wrong FOUR times: 43/43 for two sessions after the suite
 * reached 46, 50/50 through 52 and 53 probes, and on 2026-09-08 it was found
 * certifying 53/53 for a suite that could not start at all.
 */

/**
 * The runner's own summary line. `run-all.mjs` writes
 * `N/M probes passed[, K could not start].`
 *
 * ⚠⚠ A "could not start" is a SKIP — playwright missing, no dev server — and
 * `run-all.mjs` counts it separately for that reason. It must never read as a
 * pass, which is why the exit code is DERIVED here rather than remembered:
 * `RUNNER_EXIT=0` requires `passed === total` **and** zero skips.
 *
 * @returns `null` when the line is absent, which is what an INCOMPLETE run looks
 *          like — killed, or never started. The caller refuses; it does not
 *          parse whatever else is in the file.
 */
export function parseProbeSummary(text) {
  const m = /\n(\d+)\/(\d+) probes passed(?:, (\d+) could not start)?\./.exec(text);
  if (!m) return null;
  const passed = Number(m[1]);
  const total = Number(m[2]);
  const skipped = Number(m[3] ?? 0);
  return { passed, total, skipped, exit: passed === total && skipped === 0 ? 0 : 1 };
}

/** The row's body, without the leading `| full probe suite | ` or the trailing `|`. */
export function renderProbeBody(rec, staleClause) {
  return (
    `**${rec.passed}/${rec.total} passed**, \`RUNNER_EXIT=${rec.exit}\` — ` +
    `measured **${rec.date}** at \`${rec.sha}\`. ${staleClause}`
  );
}

/**
 * Read a previously rendered measurement back out of the document.
 *
 * ⚠ Deliberately does NOT capture the staleness clause: that is recomputed from
 * git on every run, and carrying it forward would preserve a claim about a
 * distance that has since changed.
 */
export function readProbeRow(doc) {
  const m =
    /\*\*(\d+)\/(\d+) passed\*\*, `RUNNER_EXIT=(\d+)` — measured \*\*(\d{4}-\d\d-\d\d)\*\* at `([0-9a-f]{7,40})`/.exec(
      doc,
    );
  if (!m) return null;
  return { passed: +m[1], total: +m[2], exit: +m[3], date: m[4], sha: m[5] };
}

/** How far the app has moved since a probe run, as a sentence. */
export function stalenessSentence(commits) {
  // ⚠ `null` means the sha is not reachable — rebased, or a shallow clone. That
  // is NOT "no drift", and saying so was the first thing this got wrong.
  if (commits === null) {
    return "⚠ the commit it was measured at is not reachable from `HEAD`, so its age is unknown.";
  }
  if (!Number.isFinite(commits)) return "⚠ its age could not be measured.";
  if (commits === 0) return "✅ nothing under `src/` or `tools/canvas-drive/` has changed since.";
  // ⚠ Both halves agree on the number. The first version said "**1 commit**
  // have touched", and the test that was supposed to pin it used an alternation
  // that matched either wording — a test written to pass rather than to check.
  const noun = commits === 1 ? "commit has" : "commits have";
  return (
    `⚠⚠ **${commits} ${noun}** touched \`src/\` or \`tools/canvas-drive/\` since — ` +
    `this result no longer describes the tree.`
  );
}
