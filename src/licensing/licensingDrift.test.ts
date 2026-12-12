import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { devDir, fileAtOriginMain, originMainRef, siblingRepo } from "../engine/testing/devDir.ts";
import { join } from "node:path";

/**
 * `src/licensing/` is VENDORED from the licence hub, and vendored copies drift.
 *
 * ⚠⚠ **"Drift is caught by" WAS NOT TRUE OF THIS REPO'S GATES.** Every vendored
 * file carries a banner saying *"Drift is caught by: node tools/sync.mjs '<this
 * app>' --check"*, and `core/types.ts` repeats it in prose. Measured 2026-08-28:
 * **nothing here ran it.** Not `npm test`, not `npm run build`, not
 * `tools/release.mjs` — every `sync.mjs` in this repo is `tools/version-sync.mjs`,
 * an unrelated tool that writes `src/version.ts`. The module was in sync by
 * discipline, not by a guard, and a banner that names a check nobody runs reads
 * exactly like a check that runs.
 *
 * ⚠⚠ **This is the hole `sourceHygiene.test.ts` names and could not close.**
 * Its `SKIP` excludes `licensing` from the prose sweep because the module is
 * vendored, which is right for absence-claims and leaves this: *"a vendored
 * module can describe its HOME repo's layout and be wrong about this one, and
 * nothing will say so."* It offers two honest fixes — a drift check against the
 * source repo, or moving the claim out of vendored prose — and calls both bigger
 * than that test. This is the first of them.
 *
 * ⚠⚠ **It SHELLS OUT to the hub's own `--check` rather than reimplementing it.**
 * Copying the banner text and the file walk into this file would create a second
 * definition of "in sync" that must be kept in step with the first — the drift
 * this repo has already met with `PRESET_LABELS` and with a handoff that named
 * five files while the array held twelve. The hub's script IS the definition;
 * asking it is the only reading that cannot disagree with it.
 *
 * ⚠⚠ **`--check` IS NON-NEGOTIABLE.** Without that flag the same script WRITES
 * every vendored file. It is asserted below rather than trusted to a literal, so
 * a future edit that drops it fails loudly instead of mutating the tree during
 * `npm test`.
 *
 * ⚠ It covers 14 files — more than `src/licensing/`: the generated `eula.ts` and
 * `src-tauri/src/licensing.rs` are in the same manifest. That is the point of
 * asking the hub rather than globbing a directory.
 *
 * ⚠ **Skipped when the hub is not checked out beside us**, the rule
 * `chooserDrift.test.ts` follows so a bare clone stays green. ⚠ A skip is not a
 * pass.
 */

const HERE = fileURLToPath(new URL(".", import.meta.url));
/** This repo's root — resolved from HERE, never by our own folder name (`selfRepoName.test.ts`). */
const REPO = join(HERE, "..", "..");
/**
 * The directory holding this repo and its siblings (`~/Dev`).
 *
 * ⚠⚠⚠ **RESOLVED THROUGH `devDir`, AND THIS GATE WENT BLIND WITHOUT IT.** A
 * HERE-relative answer is the worktree's own parent, which holds no sibling
 * repos — so `ABSENT` is true, both drift gates below SKIP, and the bare-clone
 * guard PASSES because a scratch directory genuinely has no `Amalgative*` entry
 * in it. **Measured 2026-09-01 from a worktree named `wt-redact`: 3 tests, 1
 * pass, 0 fail, 2 SKIPPED — green, with the vendored licensing module compared
 * against nothing.** `portableDrift` was fixed this way on 2026-08-30 and this
 * file was left behind; `devDir`'s own docstring predicted it by name.
 *
 * ⚠ It still never spells this repo's own folder name — the constraint
 * `selfRepoName.test.ts` exists for — because `--git-common-dir` names nothing.
 */
const DEV = devDir(join(HERE, "..", "..", ".."));
/**
 * ⚠⚠ **THIS POINTED AT A RETIRED HUB AND REPORTED FALSE DRIFT — 2026-08-28.**
 * The module used to live in a standalone `Amalgative Licence Startup Eula`
 * repo; it is now the `licence/` SUBTREE of `amalgative-support`. The old
 * directory was left in place as a safety copy and still had a working
 * `sync.mjs` that writes the OLD banner, so asking it produced
 * *"DRIFTED, 15 files"* against three applications that were perfectly in sync —
 * only the banner line differs, so every content comparison agreed.
 *
 * ⚠⚠ **AND RUNNING IT WITHOUT `--check` WOULD HAVE REVERTED THE MIGRATION** in
 * all three apps, silently, while turning this gate GREEN on the wrong answer.
 * That is worse than the drift it was written to catch.
 *
 * ⚠ The failure is `chooserDrift.test.ts`'s hazard exactly: a sibling resolved
 * by HARDCODED DIRECTORY NAME, in a workspace where things get renamed and
 * moved. Repointing alone would leave the next move to be found the same way,
 * so the origin is now CHECKED rather than assumed — see below.
 */
const HUB_NAMES = ["amalgative-support", "amalgative_support"] as const;
const HUB_REPO = siblingRepo(DEV, HUB_NAMES);
const HUB = join(HUB_REPO ?? join(DEV, HUB_NAMES[0]), "licence");
const SYNC = join(HUB, "tools", "sync.mjs");
const ABSENT = !existsSync(SYNC);

/**
 * ⚠ This gate reads a MOVING ref — the hub's `origin/main` — so it names the commit it read,
 * on a pass too, like the three Draft drift gates (`devDir.ts`, `originMainRef`). It was the
 * one of the four that did not, and it is the one that moved under a green receipt on
 * 2026-10-07.
 */
test("the hub commit this gate READ is named", { skip: ABSENT }, (t) => {
  const ref = HUB_REPO ? originMainRef(HUB_REPO) : null;
  assert.ok(ref, "the hub is checked out here but `git rev-parse origin/main` did not answer");
  assert.match(ref.sha, /^[0-9a-f]{40}$/);
  t.diagnostic(`licensingDrift compared against the licence hub's origin/main ${ref.sha.slice(0, 8)} (this clone last fetched it ${ref.fetchedAt ?? "NEVER"})`);
});

/**
 * ⚠⚠ **A SKIP MUST MEAN "BARE CLONE", NEVER "THE HUB GOT RENAMED"** — the same
 * failure `chooserDrift.test.ts` guards, and it has already happened once in
 * this workspace: three product renames were in flight on 2026-08-26 and a
 * sibling guard that hardcoded a folder name switched itself off silently.
 *
 * ## ⚠⚠⚠ THE TELL USED TO BE A NAME PREFIX, AND IN THIS WORKSPACE IT COULD NOT FAIL HONESTLY
 *
 * It was *"a bare clone has no Amalgative siblings at all; a renamed hub leaves
 * siblings that simply are not the name we look for"* — `readdirSync(DEV)`
 * filtered by `/^Amalgative/i`. **That inference holds only for a checkout
 * sitting alone.** This workspace holds seven Amalgative repos and a handful of
 * loose `Amalgative*.md`/`.pdf` files, and the hub is simply **not cloned here**
 * — so the count was **11, unconditionally, for ever**, and the test FAILED with
 * *"the hub moved again"* on a machine where nothing had moved.
 *
 * ▶ **Measured 2026-09-11.** It had been carried in the handoffs all day as one
 * of the *"20 environmental failures"*. It is not environmental — it is a guard
 * reporting a defect that is not there, and its own message listed two `.pdf`
 * files as evidence, because it never checked that an entry was a DIRECTORY.
 * ⚠⚠ CLAUDE.md: **a guard that is red on correct code gets deleted, and takes
 * the real check with it.** This one was two lines from being deleted.
 *
 * ▶ **So the tell is now the hub's SHAPE, not its name** — the shape this file
 * already names in its own failure message: `<dir>/licence/tools/sync.mjs`. It
 * fires if and only if something in `DEV` genuinely IS the hub under another
 * name, which is exactly the condition the guard wants, and it no longer cares
 * what that name looks like — a hub renamed to anything at all is still found.
 *
 * ⚠ What this deliberately cannot catch: a hub renamed AND restructured, so that
 * `licence/tools/sync.mjs` is gone. `ABSENT` is then genuinely unanswerable and
 * the gate cannot run either way; the limit is stated rather than papered over.
 */
test("⚠⚠ the licensing skip means a bare clone — NOT a hub that was renamed", () => {
  if (!ABSENT) return; // The hub is where we expect; nothing to prove.
  /* ⚠ DIRECTORIES only. The name-prefix version listed `.pdf` files as evidence
     of a renamed repo, which is how a false positive reads as a careful one. */
  const entries = existsSync(DEV)
    ? readdirSync(DEV).filter((d) => {
        try {
          return statSync(join(DEV, d)).isDirectory();
        } catch {
          return false; /* unreadable is the same as absent for this question */
        }
      })
    : [];
  /* ⚠⚠ The SHAPE, which is what "this is the hub" actually means here. */
  const looksLikeHub = entries.filter((d) => existsSync(join(DEV, d, "licence", "tools", "sync.mjs")));
  assert.deepEqual(
    looksLikeHub,
    [],
    `the licence hub is at none of [${HUB_NAMES.join(", ")}], but ${looksLikeHub.join(", ")} ` +
      "carries `licence/tools/sync.mjs` — so the hub was RENAMED and this file's drift gate is " +
      "SKIPPING, not passing. Add the new name to HUB_NAMES.",
  );
  /* ⚠ And a control for the control: this scan is only meaningful if it looked
     at something. An empty `DEV` would pass the assertion above by vacuity —
     which is the shape CLAUDE.md says is indistinguishable from a real pass. */
  assert.ok(
    entries.length > 0,
    `${DEV} holds no directories at all — devDir resolved somewhere that cannot answer this question`,
  );
});

/**
 * ⚠⚠⚠ **THE MESSAGE ABOVE NAMED A HUB THAT HAS NOT EXISTED SINCE 2026-08-28,
 * AND THAT COST REAL TIME ON 2026-09-10.** It said *"the licence hub is not at
 * \"Amalgative Licence Startup Eula\" … Point HUB at the new name"* — the
 * RETIRED standalone repo — while the constant twenty lines above already
 * pointed at `amalgative-support/licence`. Reading the failure sent me looking
 * for a rename of a repo that had been migrated away from, and the actual
 * situation is neither a rename nor a bare clone: **`amalgative-support` is
 * simply not cloned in this workspace.**
 *
 * ⚠⚠ **That is a THIRD case this guard cannot see**, and it is stated rather
 * than papered over. The tell it uses — *a bare clone has no Amalgative
 * siblings; a renamed one has siblings under another name* — has no branch for
 * *"siblings, but not this one"*, and nothing local can tell that from a rename.
 * So the failure stands (the gate genuinely is not checking anything) and only
 * the INSTRUCTION is corrected. ▶ A guard whose diagnosis is wrong is worse than
 * one that only says something is wrong: the first sends you somewhere.
 */


/**
 * ⚠⚠ **ARE WE ASKING THE RIGHT HUB?** This is the assertion whose absence let a
 * retired repo answer for the live one. It hardcodes NEITHER name: it reads the
 * origin out of a vendored file's own banner — the banner the real hub wrote —
 * and requires the hub we are about to ask to be the one that writes it. A hub
 * that has been retired, moved or forked then fails HERE, naming both strings,
 * instead of reporting a drift that is not there.
 */
test("⚠⚠ the hub we ask is the one our own banners name", { skip: ABSENT }, () => {
  const vendored = readFileSync(join(HERE, "core", "types.ts"), "utf8");
  const origin = vendored.match(/VENDORED from (\S+)\/src\//)?.[1];
  assert.ok(
    origin,
    "a vendored file has no `VENDORED from …` banner — either it is not vendored any more, or the " +
      "banner changed shape and this check has stopped reading it",
  );
  /* ⚠ The tool AT origin/main, like the drift check below — never the checkout's copy. */
  const hubWrites = fileAtOriginMain(HUB_REPO ?? "", "licence/tools/sync.mjs") ?? "";
  assert.ok(hubWrites.length > 1000, `could not read licence/tools/sync.mjs at ${HUB_REPO}'s origin/main — fetch it (\`git -C <hub> fetch origin\`)`);
  assert.ok(
    hubWrites.includes(`VENDORED from ${origin}/`),
    `our vendored files say they came from "${origin}", but the hub at ${HUB} does not write that ` +
      `banner. ⚠ Do NOT re-sync from it — a hub that disagrees about the origin is the wrong hub, ` +
      `and running its writer would push its banners over the real ones while every content ` +
      `comparison kept passing. Point HUB at the repository that owns "${origin}".`,
  );
});

test("⚠⚠ the vendored licensing module has NOT drifted from the hub", { skip: ABSENT }, () => {
  /**
   * ⚠ The flag is asserted, not merely written: without `--check` this same
   * script rewrites every vendored file, and a test that mutated the tree would
   * be far worse than the drift it was added to catch.
   */
  /**
   * ⚠⚠⚠ `--ref origin/main` — THE HUB AT A COMMIT, NOT WHATEVER ITS CHECKOUT HOLDS.
   * 2026-09-14: the Linux host's hub checkout sat on another session's branch one
   * commit behind main, and this gate reported 4 files DRIFTED on a Redline correctly
   * synced to main — refusing the 0.7.1 B cut. Running the writer the message named
   * would have reverted the approved agreement. Owner's call: fix the gate, not the
   * checkout. ⚠ It reads the remote-tracking ref and never fetches.
   */
  /* ⚠⚠ …and the TOOL at origin/main too. The checkout's own sync.mjs is as stale as its
     module files were — on that host it predated `--ref`, ignored it, and read the tree.
     So it is extracted from the ref and pointed at the hub with --hub-repo. */
  const tool = fileAtOriginMain(HUB_REPO ?? "", "licence/tools/sync.mjs");
  assert.ok(tool && tool.length > 1000, `could not read licence/tools/sync.mjs at ${HUB_REPO}'s origin/main — an unhealthy hub is a gate that cannot run, not a skip`);
  /* ⚠ A tool from before --hub-repo would read a temp dir and crash, and the failure would
     read as DRIFT. Say what it is instead. */
  assert.ok(
    tool.includes('"--hub-repo"'),
    `the hub clone's origin/main (${HUB_REPO}) has a licence/tools/sync.mjs older than --ref/--hub-repo, so this ` +
      "gate cannot run — this is NOT drift. Run `git -C <hub> fetch origin` (it does not touch the checkout).",
  );
  const scratch = mkdtempSync(join(tmpdir(), "licensing-drift-"));
  const toolPath = join(scratch, "sync.mjs");
  writeFileSync(toolPath, tool);
  const args = [toolPath, REPO, "--check", "--ref", "origin/main", "--hub-repo", HUB_REPO ?? ""];
  assert.ok(args.includes("--check"), "refusing to run the sync script in WRITE mode from a test");

  const run = spawnSync("node", args, { encoding: "utf8" });
  rmSync(scratch, { recursive: true, force: true });
  assert.equal(run.error, undefined, `could not run the hub's sync script: ${run.error?.message}`);

  const out = `${run.stdout ?? ""}${run.stderr ?? ""}`.trim();
  assert.equal(
    run.status,
    0,
    "the vendored licensing module has drifted from the licence hub's origin/main. ⚠ THIS FAILING IS NEWS, NOT A " +
      "BUG: fix it in the hub, push, and re-run `node licence/tools/sync.mjs \"<this app>\" --ref origin/main` there — " +
      `never by editing \`src/licensing/\` here, which every banner in it forbids.\n\n${out}`,
  );

  /**
   * ⚠⚠ **A green exit is not proof it compared anything.** A script that mapped
   * this product to nothing, or walked an empty directory, could exit 0 just as
   * quietly — and "in sync - 0 files" is the shape every vacuous guard takes.
   * So the COUNT is read back and floored.
   */
  /* ⚠⚠ And the tool must SAY it read the ref. A hub tool older than `--ref` ignores the
     flag and reads its working tree — the very failure above — while exiting just as green. */
  const atRef = out.match(/is in sync at origin\/main \(([0-9a-f]{7})\) - (\d+) files/);
  assert.ok(
    atRef,
    "the hub's sync script at origin/main did not report reading origin/main — the hub clone's origin/main " +
      "predates `--ref`/`--hub-repo` (run `git -C <hub> fetch origin`; it does not touch the checkout). " +
      `Output was:\n${out}`,
  );
  const count = Number(atRef?.[2] ?? -1);
  assert.ok(
    count >= 10,
    `the hub reported only ${count} files compared — the manifest is empty or this product is ` +
      `unmapped, so a green result here would mean nothing. Output was:\n${out}`,
  );
});
