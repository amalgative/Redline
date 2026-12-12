import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { devDir, fileAtOriginMain, originMainRef, siblingRepo } from "../engine/testing/devDir.ts";

/**
 * `src/updater/` and `src-tauri/src/updater.rs` are VENDORED from the updater module in
 * `amalgative-support`, and vendored copies drift.
 *
 * ⚠⚠ **NOTHING CHECKED THIS COPY UNTIL 2026-10-18, AND IT HAD FALLEN FOUR FILES BEHIND.**
 * Every vendored file's banner says *"Drift is caught by: node updater/tools/sync.mjs … --check"*,
 * and nothing here ran it — the hole `licensingDrift.test.ts` was written to close for the licence
 * module, left open for the updater. Found because Draft's session found ITS copy behind; synced
 * at `7b39d401`. Owner, the same day, asked what to do in parallel: *"Updater drift check"*.
 *
 * ⚠⚠ **IT WAITED FOR THE HUB TOOL TO LEARN `--ref`, ON PURPOSE.** Without it the tool reads the
 * hub CHECKOUT's working tree, which on any host may sit on another session's branch — so this
 * gate would compare against whatever that checkout held and could pass while the published
 * module had moved: a vacuous pass that reads like a real one. The hub gained `--ref` and
 * `--hub-repo` at `amalgative-support@3d8950f` (Sequence's session, approved by the owner).
 *
 * The shape is `licensingDrift.test.ts`'s, deliberately, and every rule there that cost something
 * applies here: it SHELLS OUT to the hub's own `--check` rather than redefining "in sync"; the
 * TOOL is read at `origin/main` too, never the checkout's copy; `--check` is asserted, because
 * without it the same script WRITES every vendored file; and the output must say it read the ref
 * and how many files it compared, because "in sync" over nothing is green as well.
 * ⚠ Skipped only in a bare clone with no hub beside it. A skip is not a pass.
 */

const HERE = fileURLToPath(new URL(".", import.meta.url));
/** This repo's root — from HERE, never by our own folder name (`selfRepoName.test.ts`). */
const REPO = join(HERE, "..", "..");
/** The directory holding this repo and its siblings — through `devDir`, so a worktree finds them. */
const DEV = devDir(join(HERE, "..", "..", ".."));
const HUB_NAMES = ["amalgative-support", "amalgative_support"] as const;
const HUB_REPO = siblingRepo(DEV, HUB_NAMES);
const ABSENT = !HUB_REPO || !existsSync(join(HUB_REPO, "updater", "tools", "sync.mjs"));

test("the hub commit this gate READ is named", { skip: ABSENT }, (t) => {
  const ref = HUB_REPO ? originMainRef(HUB_REPO) : null;
  assert.ok(ref, "the hub is checked out here but `git rev-parse origin/main` did not answer");
  assert.match(ref.sha, /^[0-9a-f]{40}$/);
  t.diagnostic(`updaterDrift compared against the hub's origin/main ${ref.sha.slice(0, 8)} (this clone last fetched it ${ref.fetchedAt ?? "NEVER"})`);
});

/** ⚠ A skip must mean a bare clone, never a hub that was renamed — told by its SHAPE, as `licensingDrift` does. */
test("⚠⚠ the updater skip means a bare clone — NOT a hub that was renamed", () => {
  if (!ABSENT) return;
  const entries = existsSync(DEV)
    ? readdirSync(DEV).filter((d) => {
        try {
          return statSync(join(DEV, d)).isDirectory();
        } catch {
          return false;
        }
      })
    : [];
  const looksLikeHub = entries.filter((d) => existsSync(join(DEV, d, "updater", "tools", "sync.mjs")));
  assert.deepEqual(looksLikeHub, [], `${looksLikeHub.join(", ")} carries updater/tools/sync.mjs but is not one of [${HUB_NAMES.join(", ")}] — the hub was RENAMED and this gate is SKIPPING, not passing. Add the new name to HUB_NAMES.`);
  assert.ok(entries.length > 0, `${DEV} holds no directories at all — devDir resolved somewhere that cannot answer this question`);
});

test("⚠⚠ the hub we ask is the one our own banners name", { skip: ABSENT }, () => {
  const vendored = readFileSync(join(HERE, "core", "host.ts"), "utf8");
  const origin = vendored.match(/VENDORED from (\S+)\/src\//)?.[1];
  assert.ok(origin, "a vendored updater file has no `VENDORED from …` banner — it is not vendored any more, or the banner changed shape");
  const hubWrites = fileAtOriginMain(HUB_REPO ?? "", "updater/tools/sync.mjs") ?? "";
  assert.ok(hubWrites.length > 1000, `could not read updater/tools/sync.mjs at ${HUB_REPO}'s origin/main — fetch it (\`git -C <hub> fetch origin\`)`);
  assert.ok(
    hubWrites.includes(`VENDORED from ${origin}/`),
    `our vendored updater files say they came from "${origin}", and the hub's tool does not write that banner. ⚠ Do NOT re-sync from it: a hub that disagrees about the origin is the wrong hub.`,
  );
});

test("⚠⚠ the vendored updater has NOT drifted from the hub", { skip: ABSENT }, () => {
  /* The TOOL at origin/main — the checkout's copy may predate --ref, ignore it, and read its tree. */
  const tool = fileAtOriginMain(HUB_REPO ?? "", "updater/tools/sync.mjs");
  assert.ok(tool && tool.length > 1000, `could not read updater/tools/sync.mjs at ${HUB_REPO}'s origin/main — an unhealthy hub is a gate that cannot run, not a skip`);
  assert.ok(
    tool.includes('"--hub-repo"') && tool.includes('"--ref"'),
    `the hub clone's origin/main (${HUB_REPO}) has an updater/tools/sync.mjs older than --ref/--hub-repo (amalgative-support@3d8950f), so this gate cannot run — this is NOT drift. Run \`git -C <hub> fetch origin\`.`,
  );
  const scratch = mkdtempSync(join(tmpdir(), "updater-drift-"));
  const toolPath = join(scratch, "sync.mjs");
  writeFileSync(toolPath, tool);
  const args = [toolPath, REPO, "--check", "--ref", "origin/main", "--hub-repo", HUB_REPO ?? ""];
  assert.ok(args.includes("--check"), "refusing to run the sync script in WRITE mode from a test");
  const run = spawnSync("node", args, { encoding: "utf8" });
  rmSync(scratch, { recursive: true, force: true });
  assert.equal(run.error, undefined, `could not run the hub's updater sync script: ${run.error?.message}`);
  const out = `${run.stdout ?? ""}${run.stderr ?? ""}`.trim();
  assert.equal(
    run.status,
    0,
    "the vendored updater has drifted from the hub's origin/main. ⚠ THIS FAILING IS NEWS, NOT A BUG: fix it in the hub, push, and re-run " +
      "`node updater/tools/sync.mjs \"<this app>\" --ref origin/main` there — never by editing `src/updater/` here.\n\n" + out,
  );
  /* ⚠⚠ It must SAY it read the ref, and how much it compared: "in sync" over nothing is green too. */
  const atRef = out.match(/is in sync at origin\/main \(([0-9a-f]{7})\) - (\d+) files/);
  assert.ok(atRef, `the hub's updater sync did not report reading origin/main — it predates --ref. Output was:\n${out}`);
  const count = Number(atRef?.[2] ?? -1);
  // 8 on 2026-10-18, `src-tauri/src/updater.rs` among them.
  assert.ok(count >= 6, `the hub reported only ${count} updater files compared — the manifest is empty or this product is unmapped. Output was:\n${out}`);
});
