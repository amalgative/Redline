/**
 * **Where every sibling repo's `origin/main` is, after fetching it** — for the gate's receipt
 * (`gate.mjs` records it) and for the cut (`release.mjs` compares it).
 *
 * ⚠ The scan itself is `src/engine/testing/devDir.ts`'s `siblingRefs` — the same code the
 * drift tests' own "which commit did I read" lines use — reached through `tsx`, because a
 * `.mjs` run by bare `node` cannot import a `.ts`. One scan, not a second copy of it here.
 *
 * ⚠⚠ **EACH SIBLING IS FETCHED ON ITS OWN.** A fetch of several refs is all-or-nothing: one
 * missing ref aborts the lot and leaves every other ref stale, with an error that names only
 * the missing one (the Linux session, 2026-10-07). And a sibling that cannot be fetched —
 * offline, no remote — is REPORTED (`fetched: false`), not skipped: its `origin/main` is
 * then only as fresh as the last time somebody fetched it, and the receipt says so.
 */
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { failingTests, parseTestSummary } from "./gateVerdict.mjs";

const READ = [
  "--import", "tsx", "--input-type=module", "-e",
  'import { dirname } from "node:path"; const m = await import("./src/engine/testing/devDir.ts"); const self = process.cwd(); console.log("SIBLINGS " + JSON.stringify(m.siblingRefs(m.devDir(dirname(self)), self)));',
];

/**
 * @param {string} root this checkout
 * @param {{ fetch?: boolean }} [opts] `fetch: false` reads the refs as they are
 * @returns {{ name: string, repo: string, originMain: string | null, fetchedAt: string | null, fetched: boolean | null, worktrees?: string[] }[]}
 *   one entry per CLONE — a worktree of a sibling is listed under it, and a worktree of this
 *   repo is left out (`devDir.ts`, `siblingRefs`)
 */
export function readSiblings(root, { fetch = true } = {}) {
  const read = () => {
    const r = spawnSync(process.execPath, READ, { cwd: root, encoding: "utf8" });
    const line = (r.stdout ?? "").split("\n").find((l) => l.startsWith("SIBLINGS "));
    if (r.status !== 0 || !line) throw new Error(`could not read the sibling repos: ${(r.stderr ?? "").trim().split("\n").pop() || `exit ${r.status}`}`);
    return JSON.parse(line.slice("SIBLINGS ".length));
  };
  const before = read();
  if (!fetch) return before.map((s) => ({ ...s, fetched: null }));
  /** @type {Record<string, boolean>} */
  const fetched = {};
  for (const s of before) {
    // ⚠ ONE ref, one repo, one command — see the header.
    fetched[s.name] = s.originMain !== null && spawnSync("git", ["-C", s.repo, "fetch", "--quiet", "origin", "main"], { stdio: "ignore", timeout: 120_000 }).status === 0;
  }
  return read().map((s) => ({ ...s, fetched: fetched[s.name] ?? false }));
}

/**
 * How a test READS a sibling repo: it resolves the directory that holds them (`devDir(`), or
 * reads one at its `origin/main`. ⚠ `devDirUse.test.ts` is what makes `devDir(` a complete
 * marker — it fails any test that finds a sibling directory some other way.
 * ⚠ It also matches a file that only MENTIONS one of these in a comment. That over-reports,
 * which is the safe direction here: one test more is re-run, never one fewer.
 */
const READS_A_SIBLING = /\b(?:devDir|siblingRepo|fileAtOriginMain|dirAtOriginMain|originMainRef|siblingRefs)\s*\(/;

/**
 * Every test file under `src/` that reads a sibling repo — what a moved sibling puts in doubt.
 * @param {string} root this checkout
 * @returns {string[]} paths relative to `root`, sorted
 */
export function siblingReadingTests(root) {
  const out = [];
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".test.ts") && READS_A_SIBLING.test(readFileSync(p, "utf8"))) out.push(relative(root, p));
    }
  };
  walk(join(root, "src"));
  return out.sort();
}

/**
 * Re-run those tests NOW, against the siblings as they are — the cut's answer to "a sibling
 * has moved since the gate passed" (`gateVerdict.mjs`, `receiptRefusal`).
 *
 * ⚠ Run the way `npm test` runs them (same two `--import`s), so a pass here means what a
 * pass in the gate means. Fetch the siblings FIRST (`readSiblings`): these tests read
 * `origin/main` as this clone last fetched it.
 *
 * @param {string} root this checkout
 * @returns {import("./gateVerdict.mjs").SiblingRecheck}
 */
export function recheckSiblingTests(root) {
  const files = siblingReadingTests(root);
  if (files.length === 0) return { files: 0, tests: 0, fail: 0, cancelled: 0, exit: null, failing: [] };
  const r = spawnSync(process.execPath, ["--import", "tsx", "--import", "./scripts/test-hooks.mjs", "--test", ...files], {
    cwd: root,
    encoding: "utf8",
    timeout: 900_000,
    maxBuffer: 256 * 1024 * 1024,
  });
  const log = `${r.stdout ?? ""}\n${r.stderr ?? ""}`;
  const t = parseTestSummary(log);
  return { files: files.length, tests: t?.tests ?? 0, fail: t?.fail ?? 0, cancelled: t?.cancelled ?? 0, exit: r.status, failing: failingTests(log) };
}
