import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

/**
 * **No two tracked paths may differ only in letter case — including module STEMS.**
 *
 * ⚠⚠ Found by the Sequence session, 2026-09-14, on its first release tag: its Windows
 * build died in `beforeBuildCommand` with TS1261 (*"differs … only in casing"*) because
 * `DataDateProposal.tsx` and `dataDateProposal.ts` were two files on Linux and ONE
 * module name on a case-insensitive filesystem — every default Windows and macOS
 * install. Every gate it had runs on Linux, where the code is correct, so nothing
 * could see it until a Windows runner did.
 * ⚠ Redline had no such pair when this was written (measured). This keeps it that way
 * on the host where the suite most often runs (Linux).
 * ⚠⚠ STEMS, not whole names: `Foo.tsx` and `foo.ts` are different filenames and a
 * whole-path comparison passes them — it is the import specifier (`./foo`) that collides.
 */
function walkTree(dir: string, rel = ""): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === ".git" || e.name === "node_modules" || e.name === "dist" || e.name === ".gate" || e.name === "target") continue;
    const p = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...walkTree(join(dir, e.name), p));
    else out.push(p);
  }
  return out;
}

const tracked = existsSync(".git")
  ? execFileSync("git", ["ls-files", "-z"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
      .split("\0")
      .filter(Boolean)
  : walkTree(".");

function collisions(keys: string[]): string[][] {
  const by = new Map<string, string[]>();
  for (const k of keys) {
    const low = k.toLowerCase();
    by.set(low, [...(by.get(low) ?? []), k]);
  }
  return [...by.values()].filter((v) => new Set(v).size > 1);
}

test("⚠⚠ no two tracked paths differ only in case", () => {
  /* SIZE FIRST — an empty listing passes any uniqueness check. */
  assert.ok(tracked.length > 1000, `git ls-files returned ${tracked.length} paths`);
  assert.deepEqual(collisions(tracked), []);
});

test("⚠⚠ no two modules share an import specifier on a case-insensitive filesystem", () => {
  const modules = tracked.filter((p) => /\.(tsx?|mts|cts|mjs|cjs|jsx?)$/.test(p));
  assert.ok(modules.length > 500, `only ${modules.length} modules found`);
  const stems = modules.map((p) => p.replace(/\.(tsx?|mts|cts|mjs|cjs|jsx?)$/, ""));
  const bad = collisions(stems);
  assert.deepEqual(bad, [], `these collide as import specifiers on Windows and macOS: ${JSON.stringify(bad)}`);
});

test("⚠ the detector sees a case-only collision when there is one (control)", () => {
  assert.deepEqual(collisions(["a/DataDateProposal", "a/dataDateProposal", "a/other"]), [["a/DataDateProposal", "a/dataDateProposal"]]);
  assert.deepEqual(collisions(["a/Foo", "b/foo"]), []);
});
