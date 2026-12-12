import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { amalgativeSiblings, siblingRefs } from "./devDir.ts";

/**
 * `amalgativeSiblings` — the scan four bare-clone tripwires share.
 *
 * ⚠⚠ Built against the layout that broke them: GitHub checks this repo out at
 * `<work>/amalgative_redline/amalgative_redline`, so the parent holds ONE entry (self-repo-name-ok: the recorded CI path)
 * and it is this repo. The layouts below call it `amalgative_checkout` — any
 * Amalgative-prefixed name serves, and spelling this repo's own name would trip
 * `selfRepoName.test.ts` in CI, where that IS the folder name. Before 2026-09-14 each tripwire reported it as a renamed
 * sibling. The layouts are made on disk rather than typed as strings, so the
 * real-path comparison is what gets tested.
 */

function layout(entries: string[]): { dev: string; cleanup: () => void } {
  const dev = mkdtempSync(join(tmpdir(), "amed-siblings-"));
  for (const e of entries) mkdirSync(join(dev, e), { recursive: true });
  return { dev, cleanup: () => rmSync(dev, { recursive: true, force: true }) };
}

test("⚠⚠⚠ CI's layout — the only Amalgative directory is THIS checkout, so there are no siblings", () => {
  const { dev, cleanup } = layout(["amalgative_checkout"]);
  try {
    assert.deepEqual(amalgativeSiblings(dev, join(dev, "amalgative_checkout")), [], "the checkout counted itself as a sibling");
  } finally {
    cleanup();
  }
});

test("⚠⚠ a real renamed sibling beside the checkout IS reported — the exclusion is of self only", () => {
  const { dev, cleanup } = layout(["amalgative_checkout", "Amalgative Draft 2", "unrelated"]);
  writeFileSync(join(dev, "amalgative-sheet.pdf"), "not a repo");
  try {
    /* SIZE FIRST — the tripwire is only worth anything if this is non-empty. */
    assert.deepEqual(amalgativeSiblings(dev, join(dev, "amalgative_checkout")), ["Amalgative Draft 2"]);
  } finally {
    cleanup();
  }
});

test("⚠ self is recognised through a symlink — compared by real path, not by spelling", () => {
  const { dev, cleanup } = layout(["amalgative_checkout"]);
  const link = join(mkdtempSync(join(tmpdir(), "amed-siblings-link-")), "checkout");
  symlinkSync(join(dev, "amalgative_checkout"), link);
  try {
    assert.deepEqual(amalgativeSiblings(dev, link), []);
  } finally {
    cleanup();
    rmSync(join(link, ".."), { recursive: true, force: true });
  }
});

test("a directory that does not exist has no siblings", () => {
  assert.deepEqual(amalgativeSiblings(join(tmpdir(), "amed-definitely-not-here-7f3a"), "/nowhere"), []);
});

/* ── siblingRefs: one entry per CLONE ─────────────────────────────────────────── */

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=probe", "-c", "user.email=probe@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
/** A real clone with one commit and an `origin/main` pointing at it. */
function clone(dev: string, name: string): string {
  const dir = join(dev, name);
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "--quiet", "--initial-branch=main");
  git(dir, "commit", "--quiet", "--allow-empty", "-m", "one");
  git(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
  return git(dir, "rev-parse", "HEAD");
}

test("⛔⛔ a WORKTREE of a sibling is the same clone — one entry, named for the clone, the worktrees listed", () => {
  const { dev, cleanup } = layout([]);
  try {
    clone(dev, "amalgative_checkout");
    const hub = clone(dev, "amalgative-hub");
    // ⚠ Named to sort BEFORE the clone, so "first one seen wins" would name the entry wrongly.
    git(join(dev, "amalgative-hub"), "worktree", "add", "--quiet", "-b", "fix", join(dev, "amalgative-a-fix"));
    git(join(dev, "amalgative-hub"), "worktree", "add", "--quiet", "-b", "docs", join(dev, "amalgative-hub-docs"));
    mkdirSync(join(dev, "amalgative-notes")); // not a repository at all

    const refs = siblingRefs(dev, join(dev, "amalgative_checkout"));
    assert.deepEqual(
      refs.map((r) => [r.name, r.originMain, r.worktrees ?? null]),
      [
        ["amalgative-hub", hub, ["amalgative-a-fix", "amalgative-hub-docs"]],
        ["amalgative-notes", null, null],
      ],
    );
    // The scan the drift tests' tripwires use is NOT narrowed: it still sees every directory.
    assert.equal(amalgativeSiblings(dev, join(dev, "amalgative_checkout")).length, 4);

    // ⚠ Removing a worktree — somebody finishing a branch mid-release — changes NOTHING a receipt compares.
    const before = refs.map((r) => [r.name, r.originMain]);
    git(join(dev, "amalgative-hub"), "worktree", "remove", "--force", join(dev, "amalgative-a-fix"));
    assert.deepEqual(siblingRefs(dev, join(dev, "amalgative_checkout")).map((r) => [r.name, r.originMain]), before);
  } finally {
    cleanup();
  }
});

test("⛔ a worktree of THIS repo beside it is not a sibling — from the clone, and from the worktree", () => {
  const { dev, cleanup } = layout([]);
  try {
    clone(dev, "amalgative_checkout");
    const hub = clone(dev, "amalgative-hub");
    git(join(dev, "amalgative_checkout"), "worktree", "add", "--quiet", "-b", "wt", join(dev, "amalgative_checkout-wt"));
    const names = (self: string) => siblingRefs(dev, join(dev, self)).map((r) => [r.name, r.originMain]);
    assert.deepEqual(names("amalgative_checkout"), [["amalgative-hub", hub]]);
    // Run from the worktree, the main checkout is the "other directory" — and is still this repo.
    assert.deepEqual(names("amalgative_checkout-wt"), [["amalgative-hub", hub]]);
  } finally {
    cleanup();
  }
});
