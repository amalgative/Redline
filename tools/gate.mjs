/**
 * **THE GATE, ON A MACHINE.**      npm run gate
 *
 * Owner, 2026-10-06: no GitHub Actions run without the owner's explicit go; the minutes are kept for publishing releases. — then *"ideally we run the gate when we
 * publish, build a local gate that can run?"*
 *
 * `.github/workflows/gate.yml` ran on every push to `main`. It is manual-only now, so that
 * Actions minutes are there for a release. This runs the SAME steps here, in the same order,
 * and writes down what happened:
 *
 *   TypeScript   npm test  →  npm run build  →  npm run audit
 *   Rust         cargo test  →  cargo check  →  npm run notices:check  →  window permissions
 *                                                                          (AMED_REQUIRE_TAURI_GEN=1)
 *
 * ⚠ **`gate.yml` is the definition; `gateSteps.test.ts` holds this list against it.** Add a
 * step there and that test goes red until it is here too.
 *
 *   npm run gate                  the whole gate
 *   npm run gate -- --only ts     one half (ts | rust) — green, but NOT "the gate passed"
 *   npm run gate -- --no-rust     the same as --only ts, said the other way
 *   npm run gate -- --no-fetch    do not fetch the sibling repos first (offline)
 *
 * ## What it leaves behind — `.gate/` (gitignored)
 *
 *   receipts/<commit>.json   this run's receipt, kept per commit (since 2026-10-18 —
 *                     `tools/gateReceipt.mjs` has why); a run on another commit leaves it alone
 *   receipt.json      the same receipt for the LATEST run: the commit, whether the tree was dirty, the host, every step's exit
 *                     code and seconds, the test totals, `passed` — and `siblings`: the
 *                     commit each sibling repo's origin/main was at, which is what the
 *                     drift tests compared against
 *   <n>-<step>.log    each step's full output
 *   skips.txt         every skipped test and why, sorted — diff it against another run's
 *
 * ⚠⚠ **`passed` is true only when EVERY step ran and passed.** A half left out on purpose can
 * be all green and is still not the gate; the receipt says `complete: false` and this exits
 * 3, so nothing downstream can mistake it. The rules are `tools/gateVerdict.mjs` — a
 * cancelled test, a missing summary line and a missing exit code each FAIL a step, because
 * each has been read as green in this repo before.
 *
 * ⚠ Each job stops at its first failing step, as a workflow job does; the OTHER job still
 * runs, as it did on its own runner.
 *
 * ⚠ **Cargo.** On the Mac `cargo` is on PATH. On the Linux host it lives in a distrobox
 * (`editor-build` — NOT `amdr-build`, which is Draft's); with no `cargo` on PATH and
 * `distrobox` present, the Rust steps run inside it. Another box: `AMED_BUILD_BOX=<name>`.
 * With neither, the Rust steps are recorded as NOT RUN and the gate FAILS — a machine that
 * cannot run half the gate has not passed it.
 *
 * ⚠ Exit codes are read from the process, never through a pipe, and every step's output
 * goes to its own file — CLAUDE.md's first rule.
 */
import { spawnSync } from "node:child_process";
import { closeSync, lstatSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { fileURLToPath } from "node:url";
import { failingTests, gateVerdict, parseTestSummary, skipReasons } from "./gateVerdict.mjs";
import { readSiblings } from "./siblingRefs.mjs";
import { cargoRoute } from "./cargoRoute.mjs";
import { receiptPaths } from "./gateReceipt.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url)).replace(/\/$/, "");
const OUT = `${ROOT}/.gate`;

/**
 * The gate's steps, in order. ⚠ Exported, and imported by `gateSteps.test.ts`, which reads
 * `gate.yml` and fails when the two lists differ.
 * `argv` is what runs; `yaml` is the `run:` line in gate.yml it stands for.
 */
export const GATE_STEPS = [
  { job: "ts", id: "npm test", kind: "tests", argv: ["npm", "test"], yaml: "npm test" },
  { job: "ts", id: "npm run build", kind: "command", argv: ["npm", "run", "build"], yaml: "npm run build" },
  { job: "ts", id: "npm run audit", kind: "command", argv: ["npm", "run", "audit"], yaml: "npm run audit" },
  { job: "rust", id: "cargo test", kind: "command", cargo: ["test", "--manifest-path", "src-tauri/Cargo.toml"], yaml: "cargo test --manifest-path src-tauri/Cargo.toml" },
  { job: "rust", id: "cargo check", kind: "command", cargo: ["check", "--manifest-path", "src-tauri/Cargo.toml"], yaml: "cargo check --manifest-path src-tauri/Cargo.toml" },
  { job: "rust", id: "npm run notices:check", kind: "command", argv: ["npm", "run", "notices:check"], needsCargo: true, yaml: "npm run notices:check" },
  {
    job: "rust",
    id: "window permissions",
    kind: "tests",
    argv: ["node", "--import", "tsx", "--import", "./scripts/test-hooks.mjs", "--test", "src/ui/windowCapability.test.ts"],
    env: { AMED_REQUIRE_TAURI_GEN: "1" },
    yaml: "node --import tsx --import ./scripts/test-hooks.mjs --test src/ui/windowCapability.test.ts",
  },
];

/* How cargo is reached — `tools/cargoRoute.mjs`, shared with `release.mjs` since 2026-10-18. */

function main() {
  const args = process.argv.slice(2);
  const only = args.includes("--only") ? args[args.indexOf("--only") + 1] : args.includes("--no-rust") ? "ts" : null;
  if (only !== null && only !== "ts" && only !== "rust") {
    process.stderr.write(`gate: --only takes ts or rust, not "${only}"\n`);
    process.exit(2);
  }
  const leftOut = only ? GATE_STEPS.filter((s) => s.job !== only).map((s) => s.id) : [];

  mkdirSync(OUT, { recursive: true });
  const git = (a) => spawnSync("git", a, { cwd: ROOT, encoding: "utf8" }).stdout.trim();
  const commit = git(["rev-parse", "HEAD"]);
  const dirtyAtStart = git(["status", "--porcelain"]) !== "";
  const cargo = cargoRoute(ROOT);
  // ⚠ `npm run build` STAMPS the commit and the date into `src/version.ts`, so a gate run
  // leaves the tree dirty by one generated file — and `release.mjs` refuses a dirty tree.
  // If that file was clean when the gate started, the gate puts it back when it is done.
  const versionCleanAtStart = git(["status", "--porcelain", "--", "src/version.ts"]) === "";
  const started = new Date();

  process.stdout.write(`gate: ${commit.slice(0, 8)}${dirtyAtStart ? " + uncommitted changes" : ""} on ${hostname()} (${process.platform}, node ${process.version})\n`);
  process.stdout.write(`gate: cargo — ${cargo.via ?? "NOT FOUND (no cargo, no distrobox): the Rust steps cannot run here"}\n`);
  if (only) process.stdout.write(`gate: ⚠ --only ${only} — a green result will NOT be "the gate passed"\n`);
  /**
   * ⚠⚠ A WORKTREE WITH A LINKED `node_modules` CANNOT PASS THE NOTICES STEP, and the first
   * run of this tool is how that was learned: everything was green until
   * `npm run notices:check`, which asks npm for the dependency tree, got "missing:" for
   * hundreds of packages through the symlink and called the notices stale. In the real
   * checkout, same commit, it read "in sync — 675 dependencies".
   * ▶ Said up front rather than left to be diagnosed from a red step. The gate is not
   * weakened for it: the step still runs and still fails — CLAUDE.md, "a worktree is not a
   * substitute for the checkout".
   */
  const linkedModules = (() => {
    try {
      return lstatSync(`${ROOT}/node_modules`).isSymbolicLink();
    } catch {
      return false;
    }
  })();
  if (linkedModules) process.stdout.write("gate: ⚠ node_modules is a SYMLINK (a worktree). `npm run notices:check` will fail here — run the gate in the real checkout for a verdict.\n");

  /**
   * ⚠⚠ **THE SIBLINGS ARE FETCHED FIRST, AND WHAT THE GATE WILL COMPARE AGAINST IS WRITTEN
   * DOWN.** Four drift tests read another repo's `origin/main` at run time. Twice in two days
   * a gate was green on bytes a sibling had already replaced — once because the Mac's Draft
   * clone was two days stale, once because the licence hub moved an hour after the receipt
   * was written. So: fetch each sibling (singly), record the commit, and let `release.mjs`
   * re-run the tests that read them when one has moved since (`gateVerdict.mjs`,
   * `receiptRefusal`).
   * `--no-fetch` reads them as they are and the receipt says it did.
   */
  let siblings = [];
  try {
    siblings = readSiblings(ROOT, { fetch: !args.includes("--no-fetch") });
    for (const x of siblings) {
      const how = x.fetched === true ? "fetched" : x.fetched === false ? "⚠ COULD NOT FETCH — as last fetched" : "not fetched (--no-fetch)";
      process.stdout.write(`gate: sibling ${x.name.padEnd(26)} origin/main ${(x.originMain ?? "none").slice(0, 8)}  ${how}${x.fetchedAt ? `, ${x.fetchedAt}` : ""}${x.worktrees?.length ? `  (+ worktrees of it: ${x.worktrees.join(", ")})` : ""}\n`);
    }
  } catch (e) {
    process.stdout.write(`gate: ⚠ ${e instanceof Error ? e.message : String(e)} — the receipt will not name them, and a cut will refuse it\n`);
    siblings = null;
  }

  const failedJob = new Set();
  const results = [];
  let skips = [];
  GATE_STEPS.forEach((step, n) => {
    const log = `${OUT}/${n + 1}-${step.id.replace(/[^a-z0-9]+/gi, "-")}.log`;
    const base = { id: step.id, job: step.job, kind: step.kind, log: log.replace(`${ROOT}/`, "") };
    if (leftOut.includes(step.id)) {
      results.push({ ...base, ran: false, notRunBecause: `left out (--only ${only})`, exit: null, seconds: 0 });
      return;
    }
    if (failedJob.has(step.job)) {
      results.push({ ...base, ran: false, notRunBecause: "an earlier step of this job failed", exit: null, seconds: 0 });
      return;
    }
    const usesCargo = !!step.cargo || step.needsCargo;
    if (usesCargo && !cargo.via) {
      results.push({ ...base, ran: false, notRunBecause: "no cargo on PATH and no distrobox to find it in", exit: null, seconds: 0 });
      failedJob.add(step.job);
      process.stdout.write(`  ✗ ${step.id.padEnd(24)} NOT RUN — no Rust toolchain\n`);
      return;
    }
    // ⚠ `notices:check` shells out to `cargo metadata`, so on a host whose cargo is in a box
    // it has to run in the box too — it is an npm script, and wrapped the same way.
    const argv = step.cargo ? cargo.cargo(step.cargo) : step.needsCargo ? cargo.shell(step.argv) : step.argv;
    process.stdout.write(`  … ${step.id}\n`);
    const fd = openSync(log, "w");
    const t0 = Date.now();
    const r = spawnSync(argv[0], argv.slice(1), { cwd: ROOT, stdio: ["ignore", fd, fd], env: { ...process.env, ...(step.env ?? {}) } });
    closeSync(fd);
    const seconds = Math.round((Date.now() - t0) / 1000);
    const text = readFileSync(log, "utf8");
    const summary = step.kind === "tests" ? parseTestSummary(text) : undefined;
    if (step.id === "npm test") skips = skipReasons(text);
    const res = { ...base, ran: true, exit: r.status, signal: r.signal ?? undefined, seconds, summary, failing: step.kind === "tests" ? failingTests(text) : undefined };
    results.push(res);
    const v = gateVerdict([res]);
    if (!v.ok) failedJob.add(step.job);
    process.stdout.write(`  ${v.ok ? "✓" : "✗"} ${step.id.padEnd(24)} ${v.judged[0].why}  (${seconds}s)\n`);
    if (!v.ok && res.failing?.length) for (const f of res.failing.slice(0, 12)) process.stdout.write(`      ✖ ${f}\n`);
    if (!v.ok) process.stdout.write(`      see ${res.log}\n`);
  });

  const verdict = gateVerdict(results, leftOut);
  if (versionCleanAtStart && git(["status", "--porcelain", "--", "src/version.ts"]) !== "") {
    spawnSync("git", ["checkout", "--", "src/version.ts"], { cwd: ROOT, stdio: "ignore" });
    process.stdout.write("gate: put src/version.ts back — the build stamps the commit and date into it\n");
  }
  const dirtyAtEnd = git(["status", "--porcelain"]) !== "";
  const receipt = {
    passed: verdict.passed,
    ok: verdict.ok,
    complete: verdict.complete,
    commit,
    dirtyAtStart,
    dirtyAtEnd,
    host: hostname(),
    platform: process.platform,
    node: process.version,
    cargo: cargo.via,
    nodeModulesIsSymlink: linkedModules,
    ...(siblings ? { siblings: siblings.map(({ name, originMain, fetchedAt, fetched, worktrees }) => ({ name, originMain, fetchedAt, fetched, ...(worktrees?.length ? { worktrees } : {}) })) } : {}),
    fixtures: process.env.AMED_FIXTURES ?? null,
    started: started.toISOString(),
    finished: new Date().toISOString(),
    leftOut,
    steps: results.map((r, i) => ({ ...r, verdict: verdict.judged.find((j) => j.id === r.id)?.why ?? results[i].notRunBecause })),
    skipped: skips.length,
  };
  const paths = receiptPaths(ROOT, commit);
  receipt.writtenTo = [paths.byCommit, paths.latest];
  mkdirSync(`${OUT}/receipts`, { recursive: true });
  const body = JSON.stringify(receipt, null, 2) + "\n";
  writeFileSync(paths.byCommit, body);
  writeFileSync(paths.latest, body);
  writeFileSync(`${OUT}/skips.txt`, skips.join("\n") + (skips.length ? "\n" : ""));

  const tests = results.find((r) => r.id === "npm test")?.summary;
  process.stdout.write("\n");
  if (tests) process.stdout.write(`gate: tests ${tests.tests} · pass ${tests.pass} · fail ${tests.fail} · cancelled ${tests.cancelled} · skipped ${tests.skipped}   (skips listed in .gate/skips.txt)\n`);
  if (dirtyAtStart) process.stdout.write("gate: ⚠ the tree had uncommitted changes — this result is about the working tree, not the commit\n");
  if (verdict.passed) process.stdout.write(`gate: PASSED — every step, on ${commit.slice(0, 8)}. Receipt: ${paths.byCommit} (and .gate/receipt.json)\n`);
  else if (verdict.ok) process.stdout.write(`gate: the ${only} half is green — NOT the whole gate (left out: ${leftOut.join(", ")}). Receipt says complete: false.\n`);
  else process.stdout.write(`gate: FAILED — ${verdict.judged.filter((j) => !j.ok).map((j) => `${j.id}: ${j.why}`).join(" · ")}\n`);
  if (!verdict.passed) process.stdout.write(`gate: receipt written to ${paths.byCommit} (and .gate/receipt.json)\n`);
  process.exit(verdict.passed ? 0 : verdict.ok ? 3 : 1);
}

/* ⚠ Only runs when RUN, not when imported by its test. */
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/^.*\//, ""))) main();
