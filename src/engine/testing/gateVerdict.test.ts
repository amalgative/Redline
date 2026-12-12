import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { failingTests, gateVerdict, judgeStep, parseTestSummary, receiptRefusal, siblingDiff, skipReasons, type GateStep } from "../../../tools/gateVerdict.mjs";
import { siblingReadingTests } from "../../../tools/siblingRefs.mjs";

/**
 * **The local gate's rules.** `tools/gate.mjs` is the gate GitHub Actions used to run on
 * every push, on a machine instead (owner, 2026-10-06). These are the ways a red run has
 * been read as green in this repo, each as a rule that fails the step.
 */

const GREEN = `▶ some suite
ℹ tests 5895
ℹ suites 0
ℹ pass 5666
ℹ fail 0
ℹ cancelled 0
ℹ skipped 229
ℹ todo 0
ℹ duration_ms 2029532.36
`;
const tests = (log: string, exit: number | null): GateStep => ({ id: "npm test", kind: "tests", ran: true, exit, summary: parseTestSummary(log) });

test("a green run reads green — the control", () => {
  assert.deepEqual(parseTestSummary(GREEN), { tests: 5895, pass: 5666, fail: 0, cancelled: 0, skipped: 229 });
  const j = judgeStep(tests(GREEN, 0));
  assert.ok(j.ok, j.why);
  assert.match(j.why, /5666 passed, 229 skipped/);
});

test("⛔ a CANCELLED test fails the step, though `fail` reads 0", () => {
  const log = GREEN.replace("ℹ cancelled 0", "ℹ cancelled 1");
  const j = judgeStep(tests(log, 0));
  assert.equal(j.ok, false, "a test that never settled was passed");
  assert.match(j.why, /CANCELLED/);
});

test("⛔ NO summary line fails the step — a test typecheck error prints nothing at all", () => {
  assert.equal(parseTestSummary("src/a.test.ts(3,7): error TS2550: Property 'at' does not exist\n"), null);
  assert.equal(judgeStep(tests("error TS2550", 2)).ok, false);
  // ⚠ Even with exit 0: an empty output is not a pass.
  const quiet = judgeStep(tests("", 0));
  assert.equal(quiet.ok, false, "silence with exit 0 was read as green");
  assert.match(quiet.why, /no test summary/);
});

test("⛔ a summary missing `pass` or `fail` is an incomplete run, not zeros", () => {
  assert.equal(parseTestSummary("ℹ tests 12\n"), null);
  assert.equal(parseTestSummary("ℹ tests 12\nℹ pass 12\n"), null);
});

test("⛔ an exit code nobody recorded is not zero", () => {
  const j = judgeStep(tests(GREEN, null));
  assert.equal(j.ok, false);
  assert.match(j.why, /no exit code/);
  assert.equal(judgeStep({ id: "build", kind: "command", ran: true, exit: null }).ok, false);
});

test("⚠ green tests with a non-zero exit fail — `npm test` runs more after the tests", () => {
  const j = judgeStep(tests(GREEN, 1));
  assert.equal(j.ok, false);
  assert.match(j.why, /something after the tests failed/);
});

test("a failing test fails the step and is NAMED", () => {
  const log = GREEN.replace("ℹ fail 0", "ℹ fail 1") + "✖ failing tests:\n\n✖ ⚠⚠ 49 markups, EVERY ONE a highlight (12.5ms)\n✖ ⚠⚠ 49 markups, EVERY ONE a highlight (12.5ms)\n";
  assert.equal(judgeStep(tests(log, 1)).ok, false);
  // ⚠ The FAIL COUNT decides on its own, whatever the exit code says. Added after a mutant
  // that ignored `fail` SURVIVED: with exit 1 the "bad exit" rule caught it instead, so
  // nothing here proved the count was ever read.
  const lied = judgeStep(tests(log, 0));
  assert.equal(lied.ok, false, "one failed test with exit 0 was passed");
  assert.match(lied.why, /1 failed of 5895/);
  assert.deepEqual(failingTests(log), ["⚠⚠ 49 markups, EVERY ONE a highlight"], "the heading was listed as a test, or the test twice");
});

test("⚠ a run of NOTHING is not a pass", () => {
  const none = GREEN.replace("ℹ tests 5895", "ℹ tests 0").replace("ℹ pass 5666", "ℹ pass 0").replace("ℹ skipped 229", "ℹ skipped 0");
  assert.equal(judgeStep(tests(none, 0)).ok, false);
});

test("both reporter spellings are read — `# tests` before Node 26, `ℹ tests` since", () => {
  assert.deepEqual(parseTestSummary("# tests 3\n# pass 3\n# fail 0\n"), { tests: 3, pass: 3, fail: 0, cancelled: 0, skipped: 0 });
});

test("a plain command passes on exit 0 and on nothing else", () => {
  assert.ok(judgeStep({ id: "build", kind: "command", ran: true, exit: 0 }).ok);
  assert.equal(judgeStep({ id: "build", kind: "command", ran: true, exit: 101 }).ok, false);
});

test("⛔⛔ a step that DID NOT RUN did not pass — no Rust toolchain is a failure, not a shorter gate", () => {
  const j = judgeStep({ id: "cargo test", kind: "command", ran: false, notRunBecause: "no cargo on PATH", exit: null });
  assert.equal(j.ok, false);
  assert.match(j.why, /did not run — no cargo on PATH/);
  const v = gateVerdict([{ id: "npm test", kind: "command", ran: true, exit: 0 }, { id: "cargo test", kind: "command", ran: false, notRunBecause: "no cargo", exit: null }]);
  assert.equal(v.ok, false);
  assert.equal(v.passed, false);
});

test("⚠⚠ a half left out ON PURPOSE can be green and is still not THE GATE", () => {
  const steps: GateStep[] = [
    { id: "npm test", kind: "command", ran: true, exit: 0 },
    { id: "cargo test", kind: "command", ran: false, notRunBecause: "left out", exit: null },
  ];
  const v = gateVerdict(steps, ["cargo test"]);
  assert.equal(v.ok, true, "the half that ran was green");
  assert.equal(v.complete, false);
  assert.equal(v.passed, false, "a partial run was recorded as the gate passing");
  assert.equal(gateVerdict(steps.slice(0, 1)).passed, true);
  assert.equal(gateVerdict([], []).ok, false, "a gate of no steps passed");
});

test("skips come out as a sorted, timing-free list — so two runs can be diffed", () => {
  const log = "﹣ b test (0.03ms) # fixture absent: /x/B.pdf\n   ﹣ a  test (12.5ms) # needs veraPDF\n";
  assert.deepEqual(skipReasons(log), ["a test # needs veraPDF", "b test # fixture absent: /x/B.pdf"]);
});

/* ── the receipt a release is cut on ───────────────────────────────────── */

const HERE = { commit: "b3a9e512aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", host: "linux-host" };
const step = (id: string, exit = 0, ran = true) => ({ id, ran, exit });
const GOOD = {
  passed: true,
  ok: true,
  complete: true,
  commit: HERE.commit,
  host: HERE.host,
  dirtyAtStart: false,
  leftOut: [],
  steps: ["npm test", "npm run build", "npm run audit", "cargo test", "cargo check", "npm run notices:check", "window permissions"].map((id) => step(id)),
  siblings: [
    { name: "amalgative-support", originMain: "4ed65af5794ebbc033936787b14bab6c7740831d" },
    { name: "amalgative_draft", originMain: "3ac2a01b00000000000000000000000000000000" },
  ],
};
const NOW = GOOD.siblings.map((x) => ({ ...x }));

test("a passing receipt for this commit on this machine lets the release through — the control", () => {
  assert.equal(receiptRefusal(GOOD, HERE), null);
});

test("⛔ no receipt, or one that cannot be read, refuses", () => {
  assert.match(receiptRefusal(null, HERE)!, /no gate receipt/);
  assert.match(receiptRefusal("passed", HERE)!, /no gate receipt/);
});

test("⛔⛔ a receipt for ANOTHER COMMIT refuses — the gate passed on something else", () => {
  const r = receiptRefusal({ ...GOOD, commit: "0000000011111111" }, HERE)!;
  assert.match(r, /ran on 00000000 and this is b3a9e512/);
});

test("⛔ a receipt from ANOTHER MACHINE refuses — the two hosts do not run the same tests", () => {
  assert.match(receiptRefusal({ ...GOOD, host: "the-mac" }, HERE)!, /from the-mac, not this one \(linux-host\)/);
});

test("⛔ a gate run on a DIRTY tree refuses — nobody can check that tree out again", () => {
  assert.match(receiptRefusal({ ...GOOD, dirtyAtStart: true }, HERE)!, /uncommitted changes/);
});

test("⛔ a HALF refuses, green or not, and names what was left out", () => {
  const half = { ...GOOD, passed: false, complete: false, leftOut: ["cargo test", "cargo check"] };
  assert.match(receiptRefusal(half, HERE)!, /left steps out \(cargo test, cargo check\)/);
});

test("⛔ a failed gate refuses and names the step", () => {
  const failed = { ...GOOD, passed: false, steps: GOOD.steps.map((s) => (s.id === "cargo test" ? step("cargo test", 101) : s)) };
  assert.match(receiptRefusal(failed, HERE)!, /FAILED on this commit — cargo test/);
});

test("⚠⚠ `passed: true` is NOT taken on its word — a step recorded beside it as failed, or not run, refuses", () => {
  const lying = { ...GOOD, steps: GOOD.steps.map((s) => (s.id === "npm test" ? step("npm test", 1) : s)) };
  assert.match(receiptRefusal(lying, HERE)!, /FAILED on this commit — npm test/);
  const skipped = { ...GOOD, steps: GOOD.steps.map((s) => (s.id === "window permissions" ? step("window permissions", 0, false) : s)) };
  assert.match(receiptRefusal(skipped, HERE)!, /window permissions/);
  assert.match(receiptRefusal({ ...GOOD, steps: [] }, HERE)!, /records no steps/);
});

/* ── a pass against other repos AS THEY WERE ───────────────────────────── */

test("the same siblings at the same commits let the release through — the control", () => {
  assert.equal(receiptRefusal(GOOD, { ...HERE, siblings: NOW }), null);
});

const CLEAN = { files: 12, tests: 95, fail: 0, cancelled: 0, exit: 0, failing: [] };
const HUB_MOVED = [{ ...NOW[0], originMain: "ffffffff00000000000000000000000000000000" }, NOW[1]];

test("⛔⛔ a sibling that MOVED since the gate ran, and nobody re-ran the tests that read it, refuses", () => {
  const r = receiptRefusal(GOOD, { ...HERE, siblings: HUB_MOVED })!;
  assert.match(r, /amalgative-support 4ed65af5 → ffffffff/, "the refusal does not say which sibling moved, from what to what");
  assert.match(r, /have not been re-run/);
  assert.ok(r.indexOf("amalgative_draft") === -1, "a sibling that did not move was named as having moved");
  assert.match(receiptRefusal(GOOD, { ...HERE, siblings: HUB_MOVED, recheck: null })!, /have not been re-run/);
});

test("⛔⛔ …and a moved sibling whose tests were RE-RUN and pass lets the release through", () => {
  // Draft moved six times in two days of gates. The move is a question; this is its answer.
  assert.equal(receiptRefusal(GOOD, { ...HERE, siblings: HUB_MOVED, recheck: CLEAN }), null);
});

test("⛔⛔ a re-run that FAILED refuses, naming what failed — by its fail count, its cancellations, or its exit code alone", () => {
  const failed = receiptRefusal(GOOD, { ...HERE, siblings: HUB_MOVED, recheck: { ...CLEAN, fail: 1, exit: 1, failing: ["the vendored licence module matches the hub"] } })!;
  assert.match(failed, /now FAIL against them/);
  assert.match(failed, /the vendored licence module matches the hub/);
  assert.match(receiptRefusal(GOOD, { ...HERE, siblings: HUB_MOVED, recheck: { ...CLEAN, cancelled: 1 } })!, /now FAIL/, "a test that never settled is fail 0");
  assert.match(receiptRefusal(GOOD, { ...HERE, siblings: HUB_MOVED, recheck: { ...CLEAN, exit: 1 } })!, /now FAIL/, "the exit code was not read");
  assert.match(receiptRefusal(GOOD, { ...HERE, siblings: HUB_MOVED, recheck: { ...CLEAN, exit: null } })!, /now FAIL/, "a run that was killed has no exit code, and that is not a pass");
});

test("⚠⚠ a re-run that ran NOTHING refuses — '0 failed' of nothing is not an answer", () => {
  assert.match(receiptRefusal(GOOD, { ...HERE, siblings: HUB_MOVED, recheck: { ...CLEAN, files: 0, tests: 0, exit: null } })!, /ran NOTHING/);
  assert.match(receiptRefusal(GOOD, { ...HERE, siblings: HUB_MOVED, recheck: { ...CLEAN, tests: 0 } })!, /ran NOTHING/, "12 files and no test counted is a summary that was not read");
});

test("a receipt that names no siblings at all is refused — it predates the record and cannot say what it compared against", () => {
  const { siblings: _dropped, ...old } = GOOD;
  assert.match(receiptRefusal(old, { ...HERE, siblings: NOW, recheck: CLEAN })!, /does not say which sibling commits/);
  // …and that does not depend on the cut being able to read the siblings now.
  assert.match(receiptRefusal(old, HERE)!, /does not say which sibling commits/);
});

test("⚠ a sibling that APPEARED is a move — answered by the re-run; one that VANISHED refuses whatever the re-run says", () => {
  const more = [...NOW, { name: "amalgative_sequence", originMain: "2ad76b25" }];
  assert.match(receiptRefusal(GOOD, { ...HERE, siblings: more })!, /amalgative_sequence is new beside this checkout, at 2ad76b25/);
  assert.equal(receiptRefusal(GOOD, { ...HERE, siblings: more, recheck: CLEAN }), null);
  // ⚠ With the repo gone its tests SKIP, and a skip passes: the re-run would be green and dark.
  const gone = receiptRefusal(GOOD, { ...HERE, siblings: NOW.slice(0, 1), recheck: CLEAN })!;
  assert.match(gone, /no longer beside this checkout \(amalgative_draft\)/);
});

test("⚠ a sibling with NO origin/main then and now is not a move; gaining or losing one is", () => {
  const none = { ...GOOD, siblings: [...GOOD.siblings, { name: "amalgative_dwg_bridge", originMain: null }] };
  assert.equal(receiptRefusal(none, { ...HERE, siblings: [...NOW, { name: "amalgative_dwg_bridge", originMain: null }] }), null);
  assert.match(receiptRefusal(none, { ...HERE, siblings: [...NOW, { name: "amalgative_dwg_bridge", originMain: "abcdef0123" }] })!, /amalgative_dwg_bridge nothing → abcdef01/);
  assert.deepEqual(siblingDiff(none.siblings, [...NOW, { name: "amalgative_dwg_bridge", originMain: null }]), { moved: [], appeared: [], vanished: [] });
  // A receipt whose list is not a list has nothing to have moved FROM: everything there now is new.
  assert.equal(siblingDiff(undefined, NOW).appeared.length, 2);
});

test("the receipt's other refusals still come FIRST — a wrong commit is not reported as a moved sibling", () => {
  const moved = NOW.map((x) => ({ ...x, originMain: "0".repeat(40) }));
  assert.match(receiptRefusal({ ...GOOD, commit: "0000000011111111" }, { ...HERE, siblings: moved, recheck: CLEAN })!, /ran on 00000000/);
});

test("⛔ the tests a moved sibling puts in doubt are FOUND — every drift test, and every test that resolves a sibling at all", () => {
  const found = siblingReadingTests(".");
  for (const must of ["plotDrift", "portableDrift", "chooserDrift", "licensingDrift", "collabProtocolDrift", "schemaVersionDrift"]) {
    assert.ok(found.some((f) => f.endsWith(`${must}.test.ts`)), `${must} reads a sibling repo and would not be re-run (${found.join(", ")})`);
  }
  // ⚠ Checked against a second reading of the same question: anything that IMPORTS the
  // module the siblings are found through must be in the list.
  const importers: string[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".test.ts") && /from "[^"]*\/devDir\.ts"/.test(readFileSync(p, "utf8"))) importers.push(p);
    }
  };
  walk("src");
  assert.ok(importers.length >= 8, `only ${importers.length} tests import devDir — the walk is not reading the tree`);
  assert.deepEqual(importers.filter((f) => found.indexOf(f) === -1), [], "these tests read siblings through devDir and would NOT be re-run when one moves");
});
