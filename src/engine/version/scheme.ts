/**
 * The `.amed` version scheme — `vX.YY.ZZZ`. (`spec_hard.md` §H2.2.)
 *
 * `spec.md` §25 defined `X` as a **single digit 0-9** and `plan.md` §8 flagged
 * that as an open decision — *"caps at v9, fix before P3 VC"*. §H2.2 settles it,
 * and this module is that settlement. Three rules, each of which the original
 * scheme got wrong:
 *
 * 1. **`X` is an unbounded non-negative integer**, not zero-padded. `v10.04.012`.
 * 2. **`YY` pads to *at least* 2 and `ZZZ` to *at least* 3 — but either may
 *    exceed its padding.** `v0.04.1000` is legal and is the successor of
 *    `v0.04.999`. ⚠ **An iteration bump therefore never carries into the minor**
 *    (999 → 1000, not → `v0.05.001`), and a minor bump never carries into the
 *    major (`v0.99.001` → `v0.100.001`). Padding is a display width, not a range.
 * 3. **Ordering is a numeric tuple comparison, never a string compare.**
 *    `v0.10.001` sorts *after* `v0.9.001`; lexically it would not. §H2.2 calls
 *    this "the actual bug the original scheme was going to ship".
 *
 * Rule 2 is the one that looks wrong on sight. A reader who knows semver expects
 * the carry, and "fixing" it would reintroduce exactly the cap §H2.2 removed:
 * carrying at 999 makes `ZZZ` a bounded 3-digit field again by the back door.
 */

/** A parsed version — `[major, minor, iteration]`, all non-negative integers. */
export type VersionTuple = [number, number, number];

/** How a commit advances the version. §H2.6's `version.commit` defaults to `iteration`. */
export type VersionBump = "major" | "minor" | "iteration";

/** The version a fresh `.amed` starts at, before its first commit. */
export const INITIAL_VERSION = "v0.00.000";

/**
 * ⚠ **Lenient on input, strict on output.** `parseVersion` accepts an
 * under-padded component (`v0.9.001`) because §H2.2's own ordering example is
 * written that way, and because a file written by an older build may carry one.
 * `formatVersion` always emits the canonical padding, so anything this module
 * *produces* is canonical even when what it *read* was not.
 */
const VERSION_RE = /^v(\d+)\.(\d+)\.(\d+)$/;

/**
 * Parse `vX.YY.ZZZ` into `[major, minor, iteration]`.
 *
 * ⚠ Components are rejected past `Number.MAX_SAFE_INTEGER`. "Unbounded" is a
 * statement about the *format*, not about IEEE-754: beyond 2^53 two different
 * version strings parse to the same number, so `compareVersions` would report
 * two distinct commits as equal and the history would silently lose its order.
 * Refusing is the only honest answer available in a `number`.
 *
 * @throws if the string is not a well-formed version.
 */
export function parseVersion(v: string): VersionTuple {
  const m = VERSION_RE.exec(v);
  if (!m) {
    throw new Error(
      `Not a version string: ${JSON.stringify(v)}. Expected vX.YY.ZZZ, e.g. ${INITIAL_VERSION}.`,
    );
  }
  const parts = [Number(m[1]), Number(m[2]), Number(m[3])] as VersionTuple;
  for (let i = 0; i < 3; i++) {
    if (!Number.isSafeInteger(parts[i])) {
      throw new Error(
        `Version component ${i + 1} of ${JSON.stringify(v)} exceeds the safe integer range; ` +
          `two such versions could not be told apart.`,
      );
    }
  }
  return parts;
}

/** True if `v` is a well-formed version string. Never throws. */
export function isVersion(v: string): boolean {
  try {
    parseVersion(v);
    return true;
  } catch {
    return false;
  }
}

/**
 * Render a tuple in canonical form: `X` bare, `YY` padded to 2, `ZZZ` to 3.
 * Values wider than their padding are emitted in full (`v0.04.1000`).
 */
export function formatVersion(t: VersionTuple): string {
  const [x, y, z] = t;
  for (const n of t) {
    if (!Number.isSafeInteger(n) || n < 0) {
      throw new Error(`Version components must be non-negative safe integers; got ${JSON.stringify(t)}.`);
    }
  }
  return `v${x}.${String(y).padStart(2, "0")}.${String(z).padStart(3, "0")}`;
}

/**
 * The version that follows `cur` under `bump`.
 *
 * - `major` → `X+1`, minor and iteration reset (`v1.00.000`)
 * - `minor` → `Y+1`, iteration reset (`v0.05.000`)
 * - `iteration` → `Z+1`, **with no carry** (see rule 2 above)
 *
 * ⚠ The resets go to `.000`, not `.001`. `spec.md` §25 reset to `001`, which
 * makes the first commit at a new minor indistinguishable from the second: both
 * the reset state and the state after one iteration bump read `v0.05.001`.
 * `INITIAL_VERSION` is `v0.00.000` for the same reason — the version *before*
 * any commit must not collide with the version *of* the first commit.
 */
export function nextVersion(cur: string, bump: VersionBump = "iteration"): string {
  const [x, y, z] = parseVersion(cur);
  switch (bump) {
    case "major":
      return formatVersion([x + 1, 0, 0]);
    case "minor":
      return formatVersion([x, y + 1, 0]);
    case "iteration":
      return formatVersion([x, y, z + 1]);
    default: {
      const never: never = bump;
      throw new Error(`Unknown version bump: ${JSON.stringify(never)}.`);
    }
  }
}

/**
 * Numeric-tuple ordering. `-1` if `a` precedes `b`, `1` if it follows, `0` if
 * they are the same version.
 *
 * ⚠ **Never compare version strings with `<`, `>` or `localeCompare`.** Under a
 * string compare `v0.10.001` sorts *before* `v0.9.001` and `v0.04.1000` before
 * `v0.04.999` — the history renders in the wrong order and the "latest commit"
 * lookup that drives `nextVersion` returns the wrong row, so the next commit
 * silently overwrites an existing version. Usable directly as an `Array#sort`
 * comparator.
 */
export function compareVersions(a: string, b: string): -1 | 0 | 1 {
  const ta = parseVersion(a);
  const tb = parseVersion(b);
  for (let i = 0; i < 3; i++) {
    if (ta[i] < tb[i]) return -1;
    if (ta[i] > tb[i]) return 1;
  }
  return 0;
}

/**
 * The highest version in `versions`, or `INITIAL_VERSION` when there are none.
 *
 * This is the lookup `version.commit` needs: "what does the next commit follow?"
 * It exists so no caller reaches for `Math.max`, `sort().pop()` on raw strings,
 * or `ORDER BY version` in SQL — all three are the string-compare bug in a
 * different costume, and the last one is invisible from TypeScript.
 */
export function latestVersion(versions: readonly string[]): string {
  let best = INITIAL_VERSION;
  for (const v of versions) {
    if (compareVersions(v, best) > 0) best = v;
  }
  return best;
}
