/**
 * **The local gate's rules — what counts as a step having passed.** Pure; `tools/gate.mjs`
 * runs the steps and asks this what they amount to.
 *
 * Owner, 2026-10-06: no GitHub Actions run without the owner's explicit go, then
 * *"ideally we run the gate when we publish, build a local gate that can run?"* The gate
 * used to run in Actions on every push; it is manual there now, and this is the same gate on
 * a machine.
 *
 * ## ⚠⚠ Why the rules are their own module
 *
 * CLAUDE.md records three different ways a red run was read as green in two days, and each
 * is a rule here rather than a habit somebody has to remember:
 *
 * 1. **A CANCELLED test is not a failed one.** A test that never settles is reported
 *    `cancelled`; `fail` stays 0. → `cancelled > 0` fails the step.
 * 2. **No summary line is not a quiet pass.** When the test typecheck fails nothing runs and
 *    nothing prints; a grep for the summary returns nothing. → a tests step with no summary
 *    fails, whatever its exit code.
 * 3. **An exit code nobody recorded is not zero.** A run killed from outside leaves no code.
 *    → `exit === null` fails the step.
 *
 * And one more, which is why `ran` is a field: **a step that did not run did not pass.**
 * A machine with no Rust toolchain must say so and fail, not report the half it could do.
 */

/**
 * `node --test`'s totals, from a log. Both reporter spellings (`# tests` before Node 26,
 * `ℹ tests` since). The LAST of each line wins — `npm test` prints one summary.
 *
 * @param {string} log
 * @returns {{ tests: number, pass: number, fail: number, cancelled: number, skipped: number } | null}
 *   null when `tests`, `pass` or `fail` is absent — an incomplete run, never a zero.
 */
export function parseTestSummary(log) {
  /** @type {Record<string, number>} */
  const seen = {};
  for (const m of log.matchAll(/^(?:#|ℹ) (tests|pass|fail|cancelled|skipped) (\d+)\s*$/gm)) seen[m[1]] = Number(m[2]);
  if (!("tests" in seen) || !("pass" in seen) || !("fail" in seen)) return null;
  return { tests: seen.tests, pass: seen.pass, fail: seen.fail, cancelled: seen.cancelled ?? 0, skipped: seen.skipped ?? 0 };
}

/** The names of the tests a log reports as failing or cancelled, once each, in order. */
export function failingTests(log) {
  const out = [];
  for (const m of log.matchAll(/^✖ (.+?)(?: \(\d+(?:\.\d+)?ms\))?\s*$/gm)) {
    const name = m[1].trim();
    if (name === "failing tests:" || out.includes(name)) continue;
    out.push(name);
  }
  return out;
}

/**
 * Every skipped test with its reason, sorted, timings removed — so two runs can be DIFFED.
 * A skipped test and a passing one are the same exit code; the list is how a test that
 * went dark is noticed.
 */
export function skipReasons(log) {
  return [...log.matchAll(/^\s*﹣ (.+)$/gm)]
    .map((m) => m[1].replace(/ \(\d+(?:\.\d+)?ms\)/, "").replace(/\s+/g, " ").trim())
    .sort();
}

/**
 * @typedef {{
 *   id: string,
 *   kind: "command" | "tests",
 *   ran: boolean,
 *   notRunBecause?: string,
 *   exit: number | null,
 *   summary?: ReturnType<typeof parseTestSummary>,
 * }} GateStep
 */

/**
 * Did this step pass? `why` is one sentence either way.
 * @param {GateStep} step
 * @returns {{ ok: boolean, why: string }}
 */
export function judgeStep(step) {
  if (!step.ran) return { ok: false, why: `did not run — ${step.notRunBecause ?? "no reason recorded"}` };
  if (step.exit === null) return { ok: false, why: "ended with no exit code — killed, or it outlived its runner" };
  if (step.kind === "command") return step.exit === 0 ? { ok: true, why: "exit 0" } : { ok: false, why: `exit ${step.exit}` };
  const s = step.summary;
  if (!s) return { ok: false, why: `no test summary in the output (exit ${step.exit}) — nothing ran, or the run died before reporting` };
  if (s.tests === 0 || s.pass === 0) return { ok: false, why: `${s.tests} tests, ${s.pass} passed — a run of nothing is not a pass` };
  if (s.fail > 0) return { ok: false, why: `${s.fail} failed of ${s.tests}` };
  if (s.cancelled > 0) return { ok: false, why: `${s.cancelled} CANCELLED of ${s.tests} — a test never settled (fail stays 0 for these)` };
  if (step.exit !== 0) return { ok: false, why: `exit ${step.exit} although the summary reads ${s.pass}/${s.tests} — something after the tests failed` };
  return { ok: true, why: `${s.pass} passed, ${s.skipped} skipped, 0 failed, 0 cancelled of ${s.tests}` };
}

/**
 * The whole gate.
 * ⚠ `complete` is separate from `ok`: a run asked to leave a half out can be green and is
 * still NOT the gate. Only `ok && complete` may be recorded as the gate having passed.
 *
 * @param {GateStep[]} steps every step the gate HAS, including any that were left out
 * @param {string[]} leftOut ids deliberately not run this time
 */
export function gateVerdict(steps, leftOut = []) {
  const judged = steps.filter((s) => !leftOut.includes(s.id)).map((s) => ({ id: s.id, ...judgeStep(s) }));
  const ok = judged.length > 0 && judged.every((j) => j.ok);
  return { ok, complete: leftOut.length === 0, passed: ok && leftOut.length === 0, judged, leftOut };
}

/**
 * @typedef {{ files: number, tests: number, fail: number, cancelled: number, exit: number | null, failing: string[] }} SiblingRecheck
 *   The tests that read a sibling repo, re-run at cut time — see `receiptRefusal`.
 */

/**
 * What changed among the sibling repos between a receipt and now, in words.
 * ⚠ Gaining or losing an `origin/main` is a move; having none both times is not.
 *
 * @param {unknown} then the receipt's `siblings`
 * @param {{ name: string, originMain: string | null }[]} now
 * @returns {{ moved: string[], appeared: string[], vanished: string[] }}
 */
export function siblingDiff(then, now) {
  const was = Array.isArray(then) ? then.filter((x) => x && typeof x.name === "string") : [];
  const short = (c) => (c ? String(c).slice(0, 8) : "nothing");
  const moved = [];
  const vanished = [];
  for (const t of was) {
    const n = now.find((x) => x.name === t.name);
    if (!n) vanished.push(t.name);
    else if ((n.originMain ?? null) !== (t.originMain ?? null)) moved.push(`${t.name} ${short(t.originMain)} → ${short(n.originMain)}`);
  }
  const appeared = now.filter((n) => !was.some((t) => t.name === n.name)).map((n) => `${n.name} is new beside this checkout, at ${short(n.originMain)}`);
  return { moved, appeared, vanished };
}

/**
 * **May a release be cut on this receipt?** Returns the refusal, or null.
 *
 * Owner, 2026-10-06, asked how the local gate should tie into publishing: **"The release tool
 * requires it"** — `release.mjs` refuses to cut unless a passing receipt exists for that exact
 * commit on that machine, and trusts it instead of running the tests again.
 *
 * ⚠⚠ Every clause is a way a receipt can be REAL and still not be about this release:
 * - a different COMMIT — the gate passed on something else;
 * - a different MACHINE — the two hosts skip different tests, and a receipt carried across
 *   is a claim about fixtures this machine may not have;
 * - a DIRTY tree — the result is about files nobody can check out again;
 * - a HALF — green, and not the gate;
 * - and `passed: true` is not taken on its word: every step must have run and exited 0, so a
 *   receipt edited by hand, or written by a future bug, cannot vouch for a step that is
 *   recorded right beside it as having failed.
 *
 * - and a pass against OTHER REPOS AS THEY WERE — the drift tests read each sibling's
 *   `origin/main` at run time, so the receipt records those commits (`siblings`).
 *   2026-10-07: a receipt for the right commit, machine and tree stayed "PASSED" for an hour
 *   after the licence hub moved and the gate itself had started failing. ⚠ A receipt with no
 *   `siblings` at all predates this and is refused: it cannot say what it compared against.
 *
 * ⚠⚠ **A SIBLING THAT MOVED IS A QUESTION, NOT A REFUSAL — the answer is `recheck`.** Draft's
 * `origin/main` was at six different commits in two days of these gates (the Linux session's
 * count). A rule that refused on any move would fire on most cuts and be answered by running
 * the whole gate again until it stuck — and a check people learn to push past is worse than
 * none. What a move actually puts in doubt is the handful of tests that READ a sibling, so
 * the cut re-runs exactly those against the siblings as they are now (`siblingRefs.mjs`,
 * `recheckSiblingTests`) and hands the result in:
 * - moved, or newly appeared, and no `recheck` → refused: nobody asked the question;
 * - a `recheck` that ran nothing → refused: "0 failed" of nothing is not an answer;
 * - a `recheck` with a failure → refused, naming what failed;
 * - a clean `recheck` → the receipt stands.
 * ⚠ A sibling that VANISHED is refused whatever the recheck says: with the repo gone the
 * tests that read it SKIP, and a skip passes — the re-run would be green and dark.
 *
 * @param {unknown} receipt `.gate/receipt.json`, parsed — or null when absent or unreadable
 * @param {{ commit: string, host: string, siblings?: { name: string, originMain: string | null }[], recheck?: SiblingRecheck | null }} here
 *   `siblings` is what each sibling's `origin/main` is NOW (after fetching). Omit it only
 *   where the comparison cannot be made — the receipt's own record is then still required.
 * @returns {string | null}
 */
export function receiptRefusal(receipt, here) {
  if (!receipt || typeof receipt !== "object") return "there is no gate receipt for this commit (.gate/receipts/<commit>.json, or .gate/receipt.json from a run on it) — the gate has not been run on it here";
  const r = /** @type {Record<string, any>} */ (receipt);
  const short = (c) => String(c ?? "?").slice(0, 8);
  if (r.commit !== here.commit) return `the gate ran on ${short(r.commit)} and this is ${short(here.commit)} — it has not passed on the commit being released`;
  if (r.host !== here.host) return `the gate receipt is from ${r.host ?? "another machine"}, not this one (${here.host}) — the two hosts do not run the same tests`;
  if (r.dirtyAtStart) return "the gate ran on a tree with uncommitted changes — its result is about that working tree, not this commit";
  if (r.complete !== true) return `the gate left steps out (${(r.leftOut ?? []).join(", ") || "unnamed"}) — a half is not the gate`;
  const steps = Array.isArray(r.steps) ? r.steps : [];
  const bad = steps.filter((s) => !s || s.ran !== true || s.exit !== 0);
  if (r.passed !== true || bad.length) return `the gate FAILED on this commit${bad.length ? ` — ${bad.map((s) => s?.id ?? "?").join(", ")}` : ""}`;
  if (steps.length === 0) return "the gate receipt records no steps — it cannot vouch for anything";
  if (!Array.isArray(r.siblings)) return "the gate receipt does not say which sibling commits it compared against — it predates that record, so run the gate again";
  if (here.siblings) {
    const d = siblingDiff(r.siblings, here.siblings);
    if (d.vanished.length) return `sibling repos the gate read are no longer beside this checkout (${d.vanished.join(", ")}) — the tests that read them would now skip, so run the gate again`;
    const changed = [...d.moved, ...d.appeared];
    if (changed.length) {
      const what = `sibling repos have moved since the gate passed (${changed.join("; ")})`;
      const k = here.recheck;
      if (!k) return `${what} — and the tests that read them have not been re-run against them, so run the gate again`;
      if (!(k.files > 0) || !(k.tests > 0)) return `${what} — and the re-run of the tests that read them ran NOTHING (${k.files} files, ${k.tests} tests), which cannot vouch for anything`;
      if (k.exit !== 0 || k.fail > 0 || k.cancelled > 0) {
        return `${what} — and the tests that read them now FAIL against them (${k.fail} failed, ${k.cancelled} cancelled, exit ${k.exit}${k.failing.length ? `: ${k.failing.slice(0, 5).join("; ")}` : ""})`;
      }
    }
  }
  return null;
}
