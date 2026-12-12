import { test } from "node:test";
import assert from "node:assert/strict";
import {
  INITIAL_VERSION,
  compareVersions,
  formatVersion,
  isVersion,
  latestVersion,
  nextVersion,
  parseVersion,
} from "./scheme.ts";

/**
 * The `vX.YY.ZZZ` scheme, against `spec_hard.md` §H2.2.
 *
 * §H2.2 exists because `spec.md` §25's scheme was going to ship three bugs, and
 * each has a test here that fails if the bug comes back. Two of them —
 * no-carry-at-999 and numeric ordering — look like defects to a reader who knows
 * semver, so the tests state the intent, not just the value.
 *
 * ⚠ Several tests below also assert that the WRONG implementation gives a
 * different answer (a string compare, a semver carry). Without that, a test can
 * pass while proving nothing: `v0.10.001 > v0.9.001` is true under a string
 * compare too if you pick the examples carelessly, and the examples here were
 * chosen precisely because it is not.
 */

// ── Rule 1: X is unbounded and never zero-padded ────────────────────────────

test("§H2.2 rule 1 — X is unbounded: v9 majors to v10, not back to v0", () => {
  assert.equal(nextVersion("v9.04.012", "major"), "v10.00.000");
});

test("§H2.2 rule 1 — X is NOT zero-padded", () => {
  assert.equal(formatVersion([10, 4, 12]), "v10.04.012");
  assert.equal(formatVersion([0, 0, 0]), "v0.00.000");
  // The old scheme's single-digit X would have written "v010.04.012" if padded
  // to 3 like ZZZ, or capped at 9. Neither is what we emit.
  assert.ok(!formatVersion([10, 4, 12]).startsWith("v010"));
});

test("⚠ the cap plan.md §8 flagged is gone — 12 major bumps pass v9 without wrapping", () => {
  let v = INITIAL_VERSION;
  for (let i = 0; i < 12; i++) v = nextVersion(v, "major");
  assert.equal(v, "v12.00.000");
  assert.deepEqual(parseVersion(v), [12, 0, 0]);
});

// ── Rule 2: padding is a display width, not a range (NO CARRY) ──────────────

test("§H2.2 rule 2 — v0.04.999 is followed by v0.04.1000, NOT v0.05.001", () => {
  const next = nextVersion("v0.04.999", "iteration");
  assert.equal(next, "v0.04.1000");
  // State the anti-case: a semver-style carry is the specific thing being
  // rejected here, because it would re-cap ZZZ at three digits by the back door.
  assert.notEqual(next, "v0.05.001");
  assert.notEqual(next, "v0.05.000");
});

test("§H2.2 rule 2 — a minor bump does not carry into the major either", () => {
  assert.equal(nextVersion("v0.99.001", "minor"), "v0.100.000");
  assert.equal(nextVersion("v0.100.000", "minor"), "v0.101.000");
});

test("§H2.2 rule 2 — an over-wide component survives a round trip", () => {
  assert.deepEqual(parseVersion("v0.04.1000"), [0, 4, 1000]);
  assert.equal(formatVersion(parseVersion("v0.04.1000")), "v0.04.1000");
  assert.deepEqual(parseVersion("v0.100.000"), [0, 100, 0]);
  assert.equal(formatVersion(parseVersion("v0.100.000")), "v0.100.000");
});

// ── Rule 3: numeric tuple ordering, never a string compare ─────────────────

test("§H2.2 rule 3 — v0.10.001 sorts AFTER v0.9.001 (a string compare says otherwise)", () => {
  assert.equal(compareVersions("v0.10.001", "v0.9.001"), 1);
  assert.equal(compareVersions("v0.9.001", "v0.10.001"), -1);
  // ⚠ The test is only worth anything because the naive answer differs. If this
  // assertion ever fails, the example stopped exercising the bug and the test
  // above became decoration.
  assert.ok("v0.10.001" < "v0.9.001", "example no longer distinguishes numeric from string ordering");
});

test("§H2.2 rule 3 — v0.04.1000 sorts AFTER v0.04.999 (a string compare says otherwise)", () => {
  assert.equal(compareVersions("v0.04.1000", "v0.04.999"), 1);
  assert.ok("v0.04.1000" < "v0.04.999", "example no longer distinguishes numeric from string ordering");
});

test("§H2.2 rule 3 — v10.00.001 sorts AFTER v9.00.001 (a string compare says otherwise)", () => {
  assert.equal(compareVersions("v10.00.001", "v9.00.001"), 1);
  assert.ok("v10.00.001" < "v9.00.001", "example no longer distinguishes numeric from string ordering");
});

test("compareVersions is usable as an Array#sort comparator, and sorts a mixed history", () => {
  const history = ["v0.9.001", "v0.04.1000", "v10.00.001", "v0.10.001", "v0.04.999", "v9.00.001"];
  assert.deepEqual([...history].sort(compareVersions), [
    "v0.04.999",
    "v0.04.1000",
    "v0.9.001",
    "v0.10.001",
    "v9.00.001",
    "v10.00.001",
  ]);
  // Default (string) sort gets four of the six positions wrong.
  assert.notDeepEqual([...history].sort(), [...history].sort(compareVersions));
});

test("compareVersions returns 0 only for the same version, and ignores input padding", () => {
  assert.equal(compareVersions("v0.04.012", "v0.04.012"), 0);
  assert.equal(compareVersions("v0.4.12", "v0.04.012"), 0);
  assert.equal(compareVersions("v0.04.012", "v0.04.013"), -1);
});

// ── Resets, and why they are .000 ──────────────────────────────────────────

test("⚠ a bump resets to .000, so the reset state cannot be confused with one iteration past it", () => {
  const afterMinor = nextVersion("v0.04.012", "minor"); // v0.05.000
  const afterFirstCommit = nextVersion(afterMinor, "iteration"); // v0.05.001
  assert.equal(afterMinor, "v0.05.000");
  assert.equal(afterFirstCommit, "v0.05.001");
  assert.notEqual(afterMinor, afterFirstCommit);
  assert.equal(compareVersions(afterMinor, afterFirstCommit), -1);
});

test("⚠ INITIAL_VERSION precedes the first commit's version rather than colliding with it", () => {
  const first = nextVersion(INITIAL_VERSION);
  assert.equal(INITIAL_VERSION, "v0.00.000");
  assert.equal(first, "v0.00.001");
  assert.equal(compareVersions(INITIAL_VERSION, first), -1);
});

test("nextVersion defaults to an iteration bump — §H2.6's commit default", () => {
  assert.equal(nextVersion("v0.04.012"), nextVersion("v0.04.012", "iteration"));
  assert.equal(nextVersion("v0.04.012"), "v0.04.013");
});

// ── Rejection: parse is lenient about padding, strict about everything else ─

test("parseVersion accepts an under-padded component — §H2.2 writes its own example that way", () => {
  assert.deepEqual(parseVersion("v0.9.001"), [0, 9, 1]);
  assert.deepEqual(parseVersion("v0.4.12"), [0, 4, 12]);
  // …but anything we EMIT is canonical.
  assert.equal(formatVersion(parseVersion("v0.4.12")), "v0.04.012");
  assert.equal(nextVersion("v0.4.12"), "v0.04.013");
});

test("parseVersion refuses malformed strings rather than guessing", () => {
  for (const bad of [
    "",
    "0.00.001", // no leading v
    "v0.00", // two components
    "v0.00.001.2", // four
    "V0.00.001", // wrong case
    "vX.YY.ZZZ", // the literal template
    "v-1.00.001", // negative
    "v0.00.00a", // non-numeric
    "v 0.00.001", // whitespace
    "v0.00.001 ", // trailing whitespace
    "v1.2.3-rc1", // semver prerelease
  ]) {
    assert.throws(() => parseVersion(bad), /Not a version string/, `should have refused ${JSON.stringify(bad)}`);
    assert.equal(isVersion(bad), false, `isVersion should be false for ${JSON.stringify(bad)}`);
  }
});

test("⚠ a component past the safe integer range is refused, not silently collapsed", () => {
  const huge = "v99999999999999999999.00.001";
  const alsoHuge = "v99999999999999999998.00.001";
  // The reason for the guard: as numbers these two are indistinguishable, so an
  // ordering built on them would report two different commits as the same one.
  assert.equal(Number("99999999999999999999"), Number("99999999999999999998"));
  assert.throws(() => parseVersion(huge), /safe integer range/);
  assert.throws(() => parseVersion(alsoHuge), /safe integer range/);
  assert.equal(isVersion(huge), false);
});

test("formatVersion refuses a negative or fractional component", () => {
  assert.throws(() => formatVersion([-1, 0, 0]), /non-negative safe integers/);
  assert.throws(() => formatVersion([0, 1.5, 0]), /non-negative safe integers/);
});

// ── latestVersion — the lookup that drives the next commit ─────────────────

test("latestVersion on an empty history is INITIAL_VERSION, so the first commit is v0.00.001", () => {
  assert.equal(latestVersion([]), INITIAL_VERSION);
  assert.equal(nextVersion(latestVersion([])), "v0.00.001");
});

test("⚠ latestVersion picks the numerically highest, not the lexically highest", () => {
  const history = ["v0.04.999", "v0.04.1000", "v0.9.001", "v0.10.001"];
  assert.equal(latestVersion(history), "v0.10.001");
  // A `sort().pop()` on raw strings — or `ORDER BY version` in SQL — returns
  // v0.9.001 here, and the next commit would then reuse a version that exists.
  assert.equal([...history].sort().pop(), "v0.9.001");
  assert.notEqual(latestVersion(history), [...history].sort().pop());
});

test("latestVersion ignores order and duplicates", () => {
  assert.equal(latestVersion(["v0.10.001", "v0.04.999", "v0.10.001"]), "v0.10.001");
  assert.equal(latestVersion(["v2.00.000"]), "v2.00.000");
});
