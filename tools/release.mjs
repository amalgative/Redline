#!/usr/bin/env node
/**
 * Cut a release.
 *
 *   node tools/release.mjs beta        next beta build   0.5.0-beta.1 -> beta.2
 *   node tools/release.mjs patch       0.5.0 -> 0.5.1
 *   node tools/release.mjs minor       0.5.0 -> 0.6.0
 *   node tools/release.mjs major       0.5.0 -> 1.0.0
 *   node tools/release.mjs rc          beta -> rc.1
 *   node tools/release.mjs release     rc -> the plain version
 *   node tools/release.mjs first       the CURRENT version, unchanged — only while no v* tag exists
 *
 *   --dry-run    do every CHECK, mutate nothing
 *   --no-build   skip the bundle build (checks + bump + tag only)
 *
 * ⚠⚠ **THE CHECKS ARE THE PRODUCT.** A release script that only bumps numbers
 * is a `sed` command with ceremony. Everything below step 4 exists because the
 * alternative is finding out from a tester.
 *
 * ⚠ **ALL CHECKS RUN BEFORE ANYTHING IS WRITTEN.** A script that bumps the
 * version, then fails the test suite, leaves the repository in a state nobody
 * asked for and the next run refuses because the tree is dirty.
 */
import { readFileSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
/* ⚠ The version arithmetic and its refusals live in `releasePlan.mjs` so the test
   suite can drive them without cutting a release (`releasePlan.test.ts`). */
import { BUMPS, changelogNotes, DRAFT_MARKER, localDate, missingFixturesRefusal, planRelease, releaseStaging, surfaceDiff, surfaceRemovalRefusal, surfaceReport, unreleasedIsDraft, updaterKeyRefusal } from "./releasePlan.mjs";
import { createHash } from "node:crypto";
import { hostname } from "node:os";
import { receiptRefusal, siblingDiff } from "./gateVerdict.mjs";
import { readSiblings, recheckSiblingTests } from "./siblingRefs.mjs";
import { cargoRoute } from "./cargoRoute.mjs";
import { readReceiptFor } from "./gateReceipt.mjs";
const bump = process.argv[2];
const DRY = process.argv.includes("--dry-run");
const NO_BUILD = process.argv.includes("--no-build");

if (!BUMPS.includes(bump)) {
  console.error(`usage: node tools/release.mjs <${BUMPS.join("|")}> [--dry-run] [--no-build]`);
  process.exit(1);
}

const run = (cmd, args, opts = {}) =>
  execFileSync(cmd, args, { encoding: "utf8", stdio: opts.quiet ? ["ignore", "pipe", "pipe"] : "inherit", ...opts });

const fail = (why, fix) => {
  console.error(`\nrelease: REFUSED — ${why}`);
  if (fix) console.error(`  ${fix}`);
  console.error("");
  process.exit(1);
};

const step = (n, what) => console.log(`\n[${n}] ${what}`);

/* ═══ checks ═══════════════════════════════════════════════════════════════ */

step(1, "working tree");
const dirty = run("git", ["status", "--porcelain"], { quiet: true }).trim();
if (dirty) {
  fail(
    `the working tree has uncommitted changes:\n${dirty.split("\n").slice(0, 8).map((l) => "    " + l).join("\n")}`,
    "A release must be reproducible from a commit. Commit or stash first.",
  );
}
const branch = run("git", ["rev-parse", "--abbrev-ref", "HEAD"], { quiet: true }).trim();
if (branch !== "main") {
  // ⚠ Not a warning. A tag on a branch that later gets rebased away points at a
  // commit nobody can find, and the artifacts are already published by then.
  fail(`on branch "${branch}", not main`, "Releases are cut from main so the tag cannot be orphaned.");
}
console.log("  clean, on main");

step(2, "generated files are current");
/*
 * ⚠⚠ THE NOTICES CHECK NEEDS `cargo` (it shells out to `cargo metadata`), and on the Linux host
 * cargo is only in the build box. This step used to REFUSE there and tell you to cut from
 * inside the box — where every sibling fetch fails, so the cut compared against stale copies
 * of Draft and the others (`tools/cargoRoute.mjs` has the measurement). Now the cut runs on
 * the host and only this one check goes into the box. Owner, 2026-10-18: "Run cargo via the
 * container".
 */
const cargo = cargoRoute(process.cwd());
console.log(`  cargo — ${cargo.via ?? "NOT FOUND (no cargo on PATH, no distrobox)"}`);
for (const [what, cmd, needsCargo] of [
  ["version", ["tools/version-sync.mjs", "--check"], false],
  ["notices", ["tools/notices.mjs", "--check"], true],
]) {
  if (!existsSync(cmd[0])) {
    console.log(`  ${what}: no ${cmd[0]} — skipped`);
    continue;
  }
  if (needsCargo && !cargo.via) {
    fail(
      `the ${what} check cannot run here: no cargo on PATH and no distrobox to find it in`,
      "It shells out to `cargo metadata`. Install a Rust toolchain, or name the build box with AMED_BUILD_BOX.",
    );
  }
  try {
    const argv = needsCargo ? cargo.shell(["node", ...cmd]) : ["node", ...cmd];
    run(argv[0], argv.slice(1), { quiet: true });
    console.log(`  ${what}: in sync${needsCargo && cargo.via !== "cargo on PATH" ? ` (run in ${cargo.via})` : ""}`);
  } catch (e) {
    const out = (e.stdout || e.stderr || "").toString();
    /**
     * ⚠ "Stale" and "the checker could not run" are different failures and must
     * not share a message. The notices census shells out to `cargo metadata`,
     * which does not exist on the host — only in the app's build container — so
     * running this outside it reported perfectly current files as stale, which
     * is the kind of wrong diagnosis that costs an hour.
     */
    if (/cargo metadata` failed|command not found|ENOENT/.test(out)) {
      fail(
        `the ${what} check could not RUN here (not that it failed)`,
        `It needs \`cargo\`, reached via: ${cargo.via ?? "nothing"}. ⛔ Do NOT cut from inside the build box to get\n` +
          "  round this: sibling fetches fail there, and the cut would compare against stale copies (tools/cargoRoute.mjs).",
      );
    }
    fail(`${what} generated files are stale`, out.trim().split("\n").slice(-3).join("\n  "));
  }
}

step(3, "changelog");
if (!existsSync("CHANGELOG.md")) fail("no CHANGELOG.md", "Every release must say what changed. Create one.");
const changelog = readFileSync("CHANGELOG.md", "utf8");
/** What counts as a note — `releasePlan.mjs`'s `changelogNotes`, where it is tested. */
const notes = changelogNotes(changelog);
if (!notes) {
  fail(
    "CHANGELOG.md's ## Unreleased section is empty",
    "⚠ Write it for a TESTER — what changed for them, not which module moved.\n  `Removed` is the one never to skip: step 5 refuses a surface removal it does not mention.",
  );
}
if (unreleasedIsDraft(changelog)) {
  fail(
    `CHANGELOG.md's ## Unreleased still carries "${DRAFT_MARKER}"`,
    "It was drafted, not written — a person has to read it, fix it, and delete that line.\n" +
      "  ⚠ The empty-notes check above cannot see this: a draft is full of real sentences.",
  );
}
console.log(`  ${notes.split("\n").length} line(s) of notes`);

/* -- the version ---------------------------------------------------------- */

step(4, "version");
const v = JSON.parse(readFileSync("version.json", "utf8"));
const releaseTags = run("git", ["tag", "-l", "v*"], { quiet: true }).split("\n").map((t) => t.trim()).filter(Boolean);
let plan;
try {
  // ⚠ TODAY, always — passed in so the pure function never reads the clock.
  plan = planRelease(v, bump, releaseTags, localDate());
} catch (e) {
  fail(e.message, "See tools/releasePlan.mjs for what each bump does and refuses.");
}
const { next, from, to, toDisplay } = plan;
console.log(`  ${from}  ->  ${to}   (released ${next.releasedOn})`);

if (run("git", ["tag", "-l", `v${to}`], { quiet: true }).trim()) {
  fail(`tag v${to} already exists`, "A published version is never re-cut. Bump again.");
}

/* -- the updater key ------------------------------------------------------- */

// ⚠ Before anything is written: a release signed for the wrong key cannot be recalled.
{
  const conf = JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8"));
  const why = updaterKeyRefusal(conf, (s) => createHash("sha256").update(s).digest("hex").slice(0, 16));
  if (why) fail(why, "Every installed build trusts exactly one key. See tools/setup-signing-key.sh.");
  console.log(`  updater key ${createHash("sha256").update(conf.plugins.updater.pubkey).digest("hex").slice(0, 16)} (Redline's own)`);
}

/* -- the public surface --------------------------------------------------- */

step(5, "public surface");
/**
 * ⚠ Each app exposes `npm run surface`, which WRITES `surface.json`. It is a
 * script rather than a shared importer because the three apps cannot all load
 * their own code the same way: Editor and Manage run it under `tsx`, and Draft
 * cannot — its registry transitively imports `manifold-3d`, whose `.wasm` Node
 * refuses to resolve — so it runs the census under vitest, which already has
 * Vite's resolution. The release script should not know or care which.
 */
const hasSurface = JSON.parse(readFileSync("package.json", "utf8")).scripts?.surface;
if (!hasSurface) {
  console.log("  no `npm run surface` script — skipped (see versioning.md §4.1)");
} else {
  const before = existsSync("surface.json") ? readFileSync("surface.json", "utf8") : null;
  run("npm", ["run", "surface"], { quiet: true });
  const now = readFileSync("surface.json", "utf8");
  /*
   * ⚠⚠ A DRY RUN PUTS THE BASELINE BACK, UNCONDITIONALLY AND FIRST. Generating the
   * census means WRITING surface.json, and the old code restored it on only one of
   * its branches — a dry-run PATCH whose surface had moved refused BEFORE reaching
   * the restore and left the regenerated file behind (Draft found and fixed the same
   * inversion in its copy). Restoring here, before any branch or refusal, is the
   * only order in which no path can skip it.
   * ⚠ A real run KEEPS the new census: it is in RELEASE_WRITES, so the release
   * commit records it and it becomes the baseline the NEXT release diffs against.
   */
  if (DRY) {
    if (before === null) rmSync("surface.json");
    else writeFileSync("surface.json", before);
  }
  const since = (() => {
    try {
      return run("git", ["describe", "--tags", "--abbrev=0", "--match", "v*"], { quiet: true }).trim() || "the last release";
    } catch {
      return "the last release";
    }
  })();
  if (before === null) {
    console.log("  first run — census recorded");
  } else {
    /*
     * ⚠⚠⚠ A REPORT, NOT A GATE — owner, 2026-09-21: every release is a `patch`,
     * features included. This used to REFUSE a patch that moved the surface, which
     * under that policy would refuse every release carrying a feature. It now prints
     * what changed for users — the list the changelog is written from — and goes on.
     * The one refusal left is a REMOVAL the changelog is silent about; the reasoning
     * is at `surfaceRemovalRefusal` in releasePlan.mjs.
     */
    const diff = surfaceDiff(JSON.parse(before), JSON.parse(now));
    console.log(surfaceReport(diff, since));
    if (before !== now && !diff.sections.length) {
      // The bytes moved and no id did: key order, or a value shape the diff does not read.
      console.log("  (surface.json's bytes changed but no entry did — formatting only)");
    }
    const why = surfaceRemovalRefusal(diff, changelog);
    if (why) {
      if (!DRY) writeFileSync("surface.json", before);
      fail(
        why,
        "A removal breaks something a user already has: a saved setting reset, a macro's action gone, a panel missing.\n" +
          "  Say so under ### Removed in CHANGELOG.md's ## Unreleased, in words a tester understands, then re-run.\n" +
          "  The bump stays `patch` — every release is (PUBLISHING.md).",
      );
    }
  }
}

/* -- the tests ------------------------------------------------------------ */

step(6, "the gate");
/* ⚠⚠ Fixtures FIRST, and in a dry run too — see `missingFixturesRefusal`. A suite
   that skips what it cannot read is green, and green is all the step below checks. */
{
  const probe = run(
    "node",
    [
      "--import", "tsx", "--input-type=module", "-e",
      'const m = await import("./src/engine/testing/fixtures.ts"); console.log(JSON.stringify({ dir: m.FIXTURE_DIR, missing: m.missingFixtures() }));',
    ],
    { quiet: true },
  );
  const { dir, missing } = JSON.parse(probe.trim().split("\n").pop());
  const refusal = missingFixturesRefusal(missing, dir);
  if (refusal) fail(refusal);
  console.log(`  every registered fixture is present in ${dir}/`);
}
/**
 * ⚠⚠ **THE SUITE IS NOT RUN HERE ANY MORE — THE GATE'S RECEIPT IS READ INSTEAD** (owner,
 * 2026-10-06: the release tool requires it). `npm run gate` is the whole gate — the
 * tests, the build, the audit, and the Rust half this step never ran — and it writes
 * `.gate/receipt.json`. A cut needs a PASSING receipt for THIS commit from THIS machine;
 * `receiptRefusal` (`gateVerdict.mjs`) lists every way a real receipt can still not be about
 * this release.
 * ⚠ Checked in a dry run too: it costs nothing, and "would this cut?" should say no for the
 * same reason the cut would.
 * ⚠⚠ **THE FIXTURE REFUSAL ABOVE MUST STAY ABOVE.** A gate run on a host with no fixtures is
 * GREEN — the tests that need them skip — and its receipt is a true PASS for this commit on
 * this machine. `missingFixturesRefusal` is now the only thing standing between that receipt
 * and a cut; while this step ran the suite itself the two were at least in the same breath.
 * `releasePlan.test.ts` holds the order. (Noted by the Linux session reading this change.)
 * ⚠ No --force. A release script with an override is a release script that gets overridden
 * at 6pm on a Friday.
 */
{
  const head = run("git", ["rev-parse", "HEAD"], { quiet: true }).trim();
  /* ⚠ The receipt FOR THIS COMMIT — `.gate/receipts/<commit>.json`, or the latest-run file when
     that is the same commit (`tools/gateReceipt.mjs`). A receipt about another commit is said
     so, by path, instead of being read as this one's. */
  const found = readReceiptFor(process.cwd(), head);
  const receipt = found.receipt;
  if (found.path) console.log(`  receipt: ${found.path}`);
  else if (found.other) console.log(`  ⚠ no receipt for ${head.slice(0, 8)}; the latest gate run here was on ${found.other.commit.slice(0, 8)} (${found.other.path})`);
  /* ⚠⚠ The siblings are fetched NOW and compared with what the receipt recorded: a gate that
     passed against Draft or the licence hub as they were is not a gate on what they are. A
     sibling list that cannot be read at all refuses the cut rather than skipping the check.
     ⚠ A sibling that has MOVED does not refuse by itself — Draft moves several times a day.
     The tests that read a sibling are re-run against it here, now, and `receiptRefusal`
     judges that result; it refuses when they fail, when nothing ran, or when nobody ran them. */
  let siblingsNow;
  try {
    siblingsNow = readSiblings(process.cwd(), { fetch: true });
  } catch (e) {
    fail(`the sibling repos could not be read — ${e instanceof Error ? e.message : String(e)}`, "The gate's drift tests compare against them, so a cut needs to know where they are.");
  }
  const unfetched = siblingsNow.filter((x) => x.fetched === false && x.originMain !== null).map((x) => x.name);
  if (unfetched.length) console.log(`  ⚠ could not fetch: ${unfetched.join(", ")} — compared as last fetched`);
  const since = siblingDiff(receipt?.siblings, siblingsNow);
  let recheck = null;
  if ((since.moved.length || since.appeared.length) && !since.vanished.length && receipt?.commit === head) {
    console.log(`  sibling repos have moved since the gate passed: ${[...since.moved, ...since.appeared].join("; ")}`);
    console.log("  re-running the tests that read a sibling repo, against them as they are now…");
    recheck = recheckSiblingTests(process.cwd());
    console.log(`  ${recheck.files} test files, ${recheck.tests} tests — ${recheck.fail} failed, ${recheck.cancelled} cancelled, exit ${recheck.exit}`);
  }
  const refusal = receiptRefusal(receipt, { commit: head, host: hostname(), siblings: siblingsNow, recheck });
  if (refusal) fail(refusal, "Run `npm run gate` here, on this commit, then cut again. There is deliberately no way to skip this.");
  const t = receipt.steps.find((s) => s.id === "npm test")?.summary;
  console.log(`  the gate passed on ${head.slice(0, 8)} here, finished ${receipt.finished} — ${t ? `${t.pass} passed, ${t.skipped} skipped, 0 failed of ${t.tests}` : "every step exit 0"}`);
}

if (DRY) {
  console.log(`\nrelease: DRY RUN — every check passed. ${from} -> ${to} would be cut.\n`);
  process.exit(0);
}

/* ═══ mutate ═══════════════════════════════════════════════════════════════ */

step(7, "writing");
writeFileSync("version.json", JSON.stringify(next, null, 2) + "\n");
console.log("  version.json");

/* ⚠ The DISPLAY form — the name testers see in the About box and on the download
   page (owner, 2026-09-13). The TAG stays canonical below: tags must sort. */
const heading = `## ${toDisplay} — ${next.releasedOn}`;
writeFileSync(
  "CHANGELOG.md",
  changelog.replace(
    /^## Unreleased\s*$/m,
    `## Unreleased\n\n### Added\n\n### Changed\n\n### Fixed\n\n### Removed\n\n---\n\n${heading}`,
  ),
);
console.log(`  CHANGELOG.md — ${heading}`);
/* ⚠⚠ version-sync AFTER the heading, not before it. It reads CHANGELOG.md to decide
   `isReleased`, and 0.7.0 B1's release commit (a4c48cc6) ran it first — so the
   committed src/version.ts said `isReleased: false` for the released version, and
   `version-sync --check` (the first gate in npm test) went red on main the moment
   anything regenerated it. Draft hit the same order (cd6cae7f). */
run("node", ["tools/version-sync.mjs"], { quiet: true });
console.log("  generated targets (after the heading, so isReleased is true)");

step(8, "commit + tag");
/*
 * ⚠⚠⚠ NOT `git add -A` — see `RELEASE_WRITES` in releasePlan.mjs. Only the files
 * this release wrote are staged, and ANYTHING ELSE that changed while the test
 * suite and the census ran stops the release here, before a commit or a tag
 * exists.
 */
{
  const { stage, unexpected } = releaseStaging(run("git", ["status", "--porcelain", "-z"], { quiet: true }));
  if (unexpected.length) {
    fail(
      `files changed while the release ran that it did not write:\n${unexpected.map((f) => "    " + f).join("\n")}`,
      "Another process or session wrote to the tree. NOTHING was committed or tagged.\n" +
        `  The release's own writes are uncommitted: ${stage.join(", ")}.\n` +
        "  Inspect the files above, restore the release's writes from HEAD, and re-run.",
    );
  }
  run("git", ["add", "--", ...stage], { quiet: true });
}
run("git", ["commit", "-q", "-m", `release: ${to}`], { quiet: true });
run("git", ["tag", "-a", `v${to}`, "-m", `${to} — ${next.releasedOn}`], { quiet: true });
console.log(`  release: ${to}   tag v${to}`);

/* -- build + audit -------------------------------------------------------- */

if (NO_BUILD) {
  console.log("\n  --no-build: stopping before the bundle.\n");
} else {
  step(9, "build");
  run("npm", ["run", "build"], { stdio: "inherit" });

  step(10, "bundle audit");
  try {
    run("node", ["tools/bundle-audit.mjs"], { quiet: true });
    console.log("  clean");
  } catch (e) {
    // ⚠ AFTER the build and BEFORE anything is published: this is the last point
    // at which a bundle carrying something it should not can still be stopped.
    console.error((e.stdout || e.stderr || "").toString());
    fail("the bundle audit failed", "The tag is cut but nothing is published. Fix, then `git tag -d` and re-run.");
  }
}

/* ═══ done ═════════════════════════════════════════════════════════════════ */

console.log(`\nrelease: ${to} is tagged and built, and NOTHING IS PUBLISHED YET.\n`);
console.log("  next:");
console.log("    npm run tauri build          bundle the desktop artifacts");
console.log("    npm run publish:dry          check what would be uploaded");
console.log("    npm run publish:release      upload + write the update manifest");
console.log(`    git push && git push origin v${to}`);
console.log("");
console.log("  ⚠ Publishing is deliberately a separate step. A tag can be deleted;");
console.log("    an artifact somebody has already downloaded cannot.\n");
