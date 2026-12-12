import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * **Has anyone looked at our dependencies lately?**
 *
 * ## ⚠⚠ THIS GUARDS THE RITUAL, NOT THE FACT
 *
 * `tools/dep-check.mjs` answers *what is behind* — it asks the registry, so it
 * must not run in the gate: a test that needs the network fails offline, behind
 * a proxy, and on a slow day, and **a gate that fails for reasons unrelated to
 * the code is one people learn to ignore.**
 *
 * This asks the cheaper question instead: *when did a human last look?* It needs
 * no network and cannot fail for anything but neglect.
 *
 * ⚠ It can be satisfied by touching a date. That is a real weakness and it is
 * the price of not putting the network in the gate — the guard makes the
 * question arrive, it cannot make the answer honest.
 *
 * ## ⚠⚠⚠ WHY IT MATTERS HERE
 *
 * `"pdfjs-dist": "^4"` was set in the FIRST COMMIT and never revisited. A caret
 * pins the major, so `npm update` could never cross to 5 or 6, and nothing ever
 * said so. Measured 2026-09-05: **17 packages behind, 7 by a major, every one
 * of them caret-pinned** — a set that grows silently and by construction.
 * (It turned out pdf.js could not be adopted anyway — Node lacks `Promise.try`
 * — but *nobody knew that either*, which is the same problem.)
 */

const MAX_AGE_DAYS = 90;
const RECORD = fileURLToPath(new URL("../../../deps-checked.json", import.meta.url));

test("⚠⚠ someone has looked at dependency versions in the last 90 days", () => {
  const rec = JSON.parse(readFileSync(RECORD, "utf8")) as { checkedOn?: string };
  assert.ok(rec.checkedOn, "deps-checked.json has no checkedOn date");

  const when = Date.parse(`${rec.checkedOn}T00:00:00Z`);
  assert.ok(Number.isFinite(when), `checkedOn is not a date: ${rec.checkedOn}`);

  /*
   * ⚠ The clock is read here deliberately, and it is the one thing that makes
   * this test non-deterministic. It is the point: the assertion is about
   * elapsed time, and a fixed date would freeze the guard the day it was
   * written.
   */
  const days = Math.floor((Date.now() - when) / 86_400_000);
  assert.ok(
    days <= MAX_AGE_DAYS,
    `dependency versions were last reviewed ${days} days ago (limit ${MAX_AGE_DAYS}).\n` +
      "  Run `node tools/dep-check.mjs`, decide what to do about anything behind,\n" +
      "  then update deps-checked.json. ⚠ Updating the date without looking is\n" +
      "  the one failure mode this guard cannot see.",
  );
});

test("⚠ …and the record still describes real packages", () => {
  // A record naming packages we no longer depend on is a record nobody has
  // regenerated — the same staleness, one level down.
  const rec = JSON.parse(readFileSync(RECORD, "utf8")) as { behind?: Record<string, unknown> };
  const pkg = JSON.parse(
    readFileSync(fileURLToPath(new URL("../../../package.json", import.meta.url)), "utf8"),
  ) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
  const known = new Set([
    ...Object.keys(pkg.dependencies ?? {}),
    ...Object.keys(pkg.devDependencies ?? {}),
  ]);
  const ghosts = Object.keys(rec.behind ?? {}).filter((n) => !known.has(n));
  assert.deepEqual(ghosts, [], `deps-checked.json names packages we do not depend on: ${ghosts.join(", ")}`);
});
