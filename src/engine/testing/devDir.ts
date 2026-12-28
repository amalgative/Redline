/**
 * Where this repo's SIBLING repos live — resolved so that a worktree can find
 * them too.
 *
 * ## The blindness this closes, measured
 *
 * `chooserDrift`, `portableDrift` and `plotDrift` compare files here against
 * `~/Dev/Amalgative Draft`, and each resolved that path relative to its own
 * source file (`HERE/../../../..`). In the real checkout that is `~/Dev` and
 * everything works. **In a worktree it is whatever directory the worktree was
 * created in — typically somewhere under `/tmp` — which contains no sibling
 * repos at all.** Every one of those gates then takes its `ABSENT` branch and
 * SKIPS, and the guard written to catch that (*"the skip means a bare clone, NOT
 * a renamed sibling"*) passes too, because a `/tmp` scratch directory genuinely
 * has no `Amalgative*` entries in it. **31 byte-identity gates go quiet and
 * nothing says so.**
 *
 * ⚠⚠ **AND `chooserDrift`'s HEADER SAYS "Keep resolving from `HERE`", SO READ
 * WHY BEFORE ASSUMING THIS CONTRADICTS IT.** That instruction is about a
 * different hazard: a gate that HARDCODES this repo's own folder name breaks
 * silently when the folder is renamed, and no sibling guard can catch it,
 * because a sibling guard cannot see its own repo. Resolving from `HERE` moves
 * the anchor with the folder and survives a rename.
 *
 * **`--git-common-dir` survives a rename for the same reason — it names nothing
 * — and survives RELOCATION as well, which `HERE` does not.** So it does not
 * override that instruction; it satisfies it by other means. ⚠ The one thing
 * neither may ever do is spell this repo's name, and nothing here does.
 *
 * ## Why it AUGMENTS rather than replaces
 *
 * The git answer is tried first and used only if it actually contains sibling
 * repos; otherwise the caller's `HERE`-relative fallback stands. So this can
 * only ever find MORE than before, never less:
 *
 * | situation | `HERE` | git | result |
 * |---|---|---|---|
 * | the real checkout | finds them | finds them | unchanged |
 * | a worktree beside symlinked siblings | finds them | finds them | unchanged |
 * | **a worktree with no siblings beside it** | **misses** | **finds them** | ✅ gates run |
 * | a genuine bare clone | misses | misses | `ABSENT`, and the bare-clone test runs |
 *
 * ⚠ It is deliberately not an error when `git` is unavailable — a source export
 * with no `.git` is a real way to receive this code, and a guard that throws
 * there would be worse than one that falls back.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** Anything that looks like one of our repos. ⚠ Never this repo's name. */
const SIBLING = /^Amalgative/i;

/** Does this directory hold sibling repos? */
function holdsSiblings(dir: string): boolean {
  try {
    return existsSync(dir) && readdirSync(dir).some((d) => SIBLING.test(d));
  } catch {
    return false;
  }
}

/**
 * The directory containing the REAL checkout, via git, or `undefined`.
 *
 * ⚠ `--path-format=absolute` matters: without it `--git-common-dir` answers `.git`
 * as a RELATIVE path when run from the checkout root, and `dirname` of that is
 * `.` — which resolves against the process's cwd rather than the repo, and is a
 * different answer every time the tests are run from somewhere else.
 */
function gitParent(): string | undefined {
  try {
    const out = execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
      /* ⚠⚠ THIS FILE'S OWN DIRECTORY, never the caller's fallback. The fallback
         is the worktree's PARENT, which is not inside the repository at all —
         `git` there exits non-zero, the helper falls straight back, and the fix
         silently does nothing. Measured: it did exactly that on the first run. */
      cwd: fileURLToPath(new URL(".", import.meta.url)),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (!out) return undefined;
    /* `<checkout>/.git` → `<checkout>` → the directory holding it. ⚠ From a
       linked worktree this is the MAIN checkout, which is the whole point. */
    return dirname(dirname(out));
  } catch {
    return undefined;
  }
}

/**
 * The directory our sibling repos live in.
 *
 * @param fallback the caller's own `HERE`-relative answer, used unless git finds
 *   a directory that actually holds siblings.
 */
export function devDir(fallback: string): string {
  const viaGit = gitParent();
  if (viaGit && viaGit !== fallback && holdsSiblings(viaGit)) return viaGit;
  return fallback;
}

/**
 * A sibling repo's root, trying each spelling in turn — or `null` if none is
 * there.
 *
 * ## ⚠⚠ WHY MORE THAN ONE SPELLING, MEASURED 2026-09-10
 *
 * `devDir` finds the right DIRECTORY on every host. What the gates then did was
 * `join(DEV, "Amalgative Draft", …)`, and **this workspace names it
 * `amalgative_draft`** — snake_case, like every other repo here. So
 * `chooserDrift`, `portableDrift` and `licensingDrift` all took their
 * bare-clone branch, all three failed with *"point DRAFT at the new name"*, and
 * **twelve byte-identity assertions were dark on this machine while the suite
 * reported them as an environmental quirk.**
 *
 * ⚠ The list is tried in order and the FIRST entry stays the canonical
 * spelling, because it is what a failure message should name. Adding a spelling
 * is a one-line edit that the bare-clone guard will demand of anyone who
 * renames again — the mechanism still works, it simply now knows two names
 * instead of one.
 */
export function siblingRepo(dev: string, names: readonly string[]): string | null {
  for (const n of names) {
    const p = join(dev, n);
    try {
      if (existsSync(p) && statSync(p).isDirectory()) return p;
    } catch {
      /* unreadable is the same as absent for this question */
    }
  }
  return null;
}

/**
 * The Amalgative-named DIRECTORIES in `dev` — **this repo's own checkout
 * excluded** — for a bare-clone tripwire to report as "renamed, not absent".
 *
 * ## ⚠⚠⚠ THE TRIPWIRES COUNTED THEMSELVES, AND ONLY CI COULD SHOW IT
 *
 * First measured 2026-09-14, on the gate's first run in CI since billing was
 * restored. GitHub checks this repo out at
 * `/home/runner/work/amalgative_redline/amalgative_redline` (self-repo-name-ok: the
 * recorded CI path, not a path this code resolves), so `dev` holds
 * exactly one entry, `amalgative_redline`, which matches `/^amalgative/i`.
 * `chooserDrift`, `plotDrift`, `portableDrift` and `schemaVersionDrift` each
 * reported it as a renamed sibling — *"these Amalgative siblings exist:
 * amalgative_redline"* — and failed a genuinely bare clone.
 * ⚠ **No local run could see it**: this repo is checked out as `redline-main`
 * and `Amalgative Redline`, neither starts with "amalgative", and CI had not
 * started a job since 2026-08-18. `devDir.ts`'s header already says a sibling
 * guard cannot see its own repo; the converse — it must not SEE ITSELF as a
 * sibling — was never enforced. Four copies of the scan, now one.
 *
 * @param dev  the directory {@link devDir} resolved
 * @param self this repo's root; compared by real path, so a symlinked checkout
 *   is still recognised as itself
 */
/** Sibling repos archived into another product (skip fetch/gate checks). */
const ARCHIVED_SIBLINGS = new Set(["amalgative build", "amalgative_build", "amalgative-build"]);

export function amalgativeSiblings(dev: string, self: string): string[] {
  if (!existsSync(dev)) return [];
  let selfReal: string;
  try {
    selfReal = realpathSync(self);
  } catch {
    selfReal = self;
  }
  return readdirSync(dev, { withFileTypes: true })
    .filter((d) => /^amalgative/i.test(d.name) && !ARCHIVED_SIBLINGS.has(d.name.toLowerCase()))
    .filter((d) => {
      const p = join(dev, d.name);
      try {
        return statSync(p).isDirectory() && realpathSync(p) !== selfReal;
      } catch {
        return false; /* unreadable is the same as absent for this question */
      }
    })
    .map((d) => d.name);
}

/**
 * A file's content at a sibling repo's `origin/main`, or `null`.
 *
 * ## ⚠⚠⚠ THE WORKING TREE IS THE WRONG THING TO COMPARE AGAINST, AND THIS COST A NEAR-MISS
 *
 * A drift gate asks *"has the other repo got what we have?"* — a question about
 * what that repo SHIPS. A checkout answers a different question: what somebody
 * happens to have on disk, on whatever branch, at whatever age.
 *
 * ▶ **Measured 2026-09-10.** `~/Developer/amalgative/amalgative_draft` is
 * **1715 commits behind its own `origin/main`**, its `ColorField.tsx` untouched
 * since the Phase 0 skeleton commit. A gate reading that tree reports
 * `ColorField.tsx` as DRIFTED — and the instruction on that failure is *"port
 * the difference, in whichever direction it belongs"*, which here means copying
 * a 2026-07-24 file over a 2026-09-08 one. **A regression manufactured by a
 * guard.** Against the ref it is byte-identical, and exactly one of the four
 * pinned files really differs.
 *
 * ⚠ This is `amalgative_editor`'s own 2026-09-09 finding — *"a cross-repo guard
 * must read `origin/main`"*, recorded after a drift test passed against a
 * servers checkout on another session's branch — measured a second time, in a
 * second pair of repos, from the opposite direction: there it produced a false
 * PASS, here it would have produced a false FAILURE.
 *
 * ⚠⚠ **`null` means UNHEALTHY, never absent, and callers must not skip on it.**
 * Whether the sibling is there at all is {@link siblingRepo}'s question and is
 * answered before this is called. A repo that exists but cannot answer for its
 * own `origin/main` — never fetched, a different default branch, a shallow
 * clone — is a gate that cannot run, and CLAUDE.md's rule is: skip on ABSENT,
 * never on UNHEALTHY.
 *
 * ⚠ It reads the remote-tracking ref rather than fetching. A clone that has not
 * fetched in months answers with a stale ref — better than a stale tree, since a
 * ref is a shared named thing rather than someone's scratch state, but not
 * proof of freshness, and that limit is stated rather than papered over.
 */
export function fileAtOriginMain(repo: string, relPath: string): string | null {
  try {
    return execFileSync("git", ["-C", repo, "show", `origin/main:${relPath}`], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 32 * 1024 * 1024,
    });
  } catch {
    return null;
  }
}

/**
 * WHICH commit a sibling's `origin/main` is, and when this clone last fetched it — or `null`.
 *
 * ⚠⚠ **A DRIFT GATE READS A MOVING REF, AND UNTIL 2026-10-06 IT NEVER SAID WHICH COMMIT.**
 * That day two hosts gated one landing against Draft and neither could say what they had
 * compared with: the Mac's clone had not fetched for two days, so its gate was GREEN against
 * bytes Draft had already replaced; the Linux host's had fetched two hours after the commit
 * the landing named, so its green was about a different commit again (the four files happened
 * to be identical at both — checked, not assumed). Both were "green on a ref nobody pinned".
 * ▶ A gate cannot pin the ref — reading the sibling's current state is what makes it a drift
 * gate — so the defence is that every run NAMES what it read. `fetchedAt` is the age of that
 * knowledge: `FETCH_HEAD`'s mtime, or null when the clone has never fetched.
 */
export function originMainRef(repo: string): { sha: string; fetchedAt: string | null } | null {
  try {
    const sha = execFileSync("git", ["-C", repo, "rev-parse", "origin/main"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    if (!/^[0-9a-f]{40}$/.test(sha)) return null;
    let fetchedAt: string | null = null;
    try {
      const gitDir = execFileSync("git", ["-C", repo, "rev-parse", "--path-format=absolute", "--git-common-dir"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
      fetchedAt = statSync(join(gitDir, "FETCH_HEAD")).mtime.toISOString();
    } catch {
      fetchedAt = null;
    }
    return { sha, fetchedAt };
  } catch {
    return null;
  }
}

/** One sibling repo, and where it stood when somebody looked. */
export interface SiblingRef {
  name: string;
  /** Its absolute path, so a caller can fetch it. */
  repo: string;
  /** `origin/main`, the ref the drift gates read — null when it has none (not a clone, never fetched). */
  originMain: string | null;
  /** When this clone last fetched, from `FETCH_HEAD`. */
  fetchedAt: string | null;
  /** Other directories beside this checkout that are WORKTREES of the same clone. */
  worktrees?: string[];
}

/**
 * The git directory a checkout's refs live in — one per CLONE, shared by every worktree of
 * it — or null when the directory is not the top of a git checkout.
 * ⚠ `.git` must be IN the directory: asked of a plain folder inside some other repository,
 * git would answer for the repository around it.
 */
function commonGitDir(repo: string): string | null {
  if (!existsSync(join(repo, ".git"))) return null;
  try {
    const d = execFileSync("git", ["-C", repo, "rev-parse", "--path-format=absolute", "--git-common-dir"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    return d ? realpathSync(d) : null;
  } catch {
    return null;
  }
}

/**
 * Every Amalgative sibling beside this checkout, with the commit its `origin/main` is at.
 *
 * ⚠⚠ **FOR THE GATE'S RECEIPT** (`tools/gate.mjs`, `tools/release.mjs`). A gate run is a pass
 * "on this commit" — but `plotDrift`, `portableDrift`, `chooserDrift` and `licensingDrift` each
 * compare against ANOTHER repo's `origin/main`, read at run time. 2026-10-07: `dd020a20`'s
 * gate was green on both hosts; an hour later Sequence pushed the licence hub, and the same
 * gate on the same commit on the same machine FAILED — while its receipt still read PASSED,
 * and everything `release.mjs` checked about that receipt was still true. A receipt that
 * names what the gate compared against can be seen to be about a question nobody is asking
 * any more. (The Linux session's finding.)
 * ⚠ By SCAN, not by a list of names: the name lists live in the drift tests, three of them,
 * and a fourth copy here is how one goes stale alone. A sibling the gates do not read costs
 * a line in the receipt; a sibling they do read and this missed would cost the check itself.
 *
 * ⚠⚠ **ONE ENTRY PER CLONE, NOT PER DIRECTORY.** A git worktree is a second directory on the
 * SAME clone: its `origin/main` is its parent's by construction, so it adds no information —
 * and it is transient. Measured on the Linux host, 2026-10-07: the hub appeared three times
 * (`amalgative-support` and two worktrees of it), all at one commit, and a receipt that named
 * all three would have been refused the moment somebody finished and removed a worktree —
 * for a reason with nothing to do with any code. So worktrees are folded into their clone
 * (named in `worktrees`, so the receipt still says they were there), and **a worktree of
 * THIS repo is not a sibling at all** — it is this repo.
 */
export function siblingRefs(dev: string, self: string): SiblingRef[] {
  const selfGit = commonGitDir(self);
  const out: SiblingRef[] = [];
  const byClone = new Map<string, SiblingRef>();
  for (const name of amalgativeSiblings(dev, self).sort()) {
    const repo = join(dev, name);
    const git = commonGitDir(repo);
    if (git !== null && git === selfGit) continue;
    const ref = originMainRef(repo);
    const entry: SiblingRef = { name, repo, originMain: ref?.sha ?? null, fetchedAt: ref?.fetchedAt ?? null };
    const seen = git === null ? undefined : byClone.get(git);
    if (!seen) {
      if (git !== null) byClone.set(git, entry);
      out.push(entry);
      continue;
    }
    // The same clone again. The entry is named for the MAIN checkout — the one whose `.git`
    // IS the shared directory — because that is the name that outlives its worktrees.
    let main = false;
    try {
      main = realpathSync(join(repo, ".git")) === git;
    } catch {
      main = false;
    }
    const other = main ? seen.name : name;
    if (main) Object.assign(seen, { name, repo });
    seen.worktrees = [...(seen.worktrees ?? []), other].sort();
  }
  return out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/**
 * A DIRECTORY's file names at a sibling repo's `origin/main`, or `null`.
 *
 * ⚠⚠ **THE INVENTORY HALF OF {@link fileAtOriginMain}, AND IT EXISTS FOR THE
 * SAME REASON.** A gate that asks *"what files does the other repo have?"* by
 * `readdirSync`-ing a checkout is asking about somebody's scratch state: a
 * half-ported file sitting unstaged in that tree reads as SHIPPED, and a file
 * deleted on a local branch reads as MISSING and sends a port backwards. Both
 * were live risks here — `~/Developer/amalgative/amalgative_draft` has been
 * measured 1715 commits behind its own `origin/main`.
 *
 * ⚠ Names only, one level, no recursion — which is what an inventory of a flat
 * `ui/common` needs. Directories come back with git's trailing `/`, so a caller
 * filtering by extension drops them for free.
 *
 * ⚠⚠ `null` means UNHEALTHY, never absent, exactly as {@link fileAtOriginMain}
 * does: whether the sibling exists at all is {@link siblingRepo}'s question and
 * is answered first. **Callers must FAIL on `null`, never skip** — a skip
 * condition that overlaps the failure condition is how a dark gate reads as a
 * green one.
 */
export function dirAtOriginMain(repo: string, relPath: string): string[] | null {
  try {
    const out = execFileSync("git", ["-C", repo, "ls-tree", "--name-only", `origin/main:${relPath}`], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 32 * 1024 * 1024,
    });
    return out.split("\n").filter((n) => n.length > 0);
  } catch {
    return null;
  }
}
