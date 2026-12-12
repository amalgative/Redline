import type { Markup } from "../scene/markup";
import { canonicalJson, sha256Hex } from "./canonical";
import { headCommit, type VersionStore } from "./repo";

/**
 * Commit cadence — when to OFFER a commit, and when to shut up.
 * (`spec_hard.md` §H2.5.)
 *
 * §H2.5 settles two things and they pull in opposite directions:
 *
 * - **Commits are explicit.** Autosave writes markup deltas continuously and is
 *   *not* a commit; auto-committing every tick produces thousands of
 *   meaningless `v0.00.NNN` entries "that hides the four revisions anyone cares
 *   about". `app.autoCommit` exists but defaults **off**.
 * - **…except that slip-sheet/replace-pages offers a commit first**, "because
 *   that is the operation people actually want a restore point before".
 *
 * ⚠ **The offer is not a courtesy — it is what stops `checkout`'s own refusal
 * from biting.** A slip sheet replaces the base PDF under the markups, so
 * every commit made before it now has a `pdfHash` that no longer matches the
 * live document, and `checkout` refuses them all by design (§H2.3). Offering a
 * commit *before* the sheet changes is the one moment at which a restore point
 * can still be made against the sheet it belongs to. Skip the offer and the
 * feature is technically present and practically useless.
 *
 * ⚠ And the other half: **an offer with nothing to commit is nagging.** A
 * prompt that appears every time, including on a document with no markups or
 * no changes since the last commit, trains people to dismiss it — and then it
 * is not there on the one occasion it mattered. Everything below exists to make
 * the offer conditional on there being something to lose.
 */

/** Why a restore point is (or is not) worth offering. */
export interface CadenceAdvice {
  /** Show the offer. */
  offer: boolean;
  /** Machine-readable cause, for tests and telemetry. */
  reason:
    | "unversioned" // no .amed — there is nowhere to commit to
    | "nothing-to-commit" // no markups at all
    | "no-changes" // identical to the tip commit
    | "uncommitted-changes" // ← the only `offer: true` case
    | "never-committed"; // ← …and this one
  /** Sentence to show the user. Empty when `offer` is false. */
  message: string;
  /** Markups that would be captured. */
  markupCount: number;
}

/**
 * Whether to offer a commit before an operation that replaces the base PDF.
 *
 * ⚠ Compares CONTENT, not counts or timestamps. Two markups can be added and
 * two deleted between commits and leave the count identical; comparing the
 * content-address map is the same comparison `diffCommits` makes, so the offer
 * and the diff can never disagree about whether anything changed.
 */
export async function adviseCommitBefore(
  store: VersionStore | null,
  markups: readonly Markup[],
  operation: string,
): Promise<CadenceAdvice> {
  const markupCount = markups.length;
  if (!store) {
    return { offer: false, reason: "unversioned", message: "", markupCount };
  }
  if (markupCount === 0) {
    // Nothing to lose. ⚠ Deliberately checked BEFORE the history lookup: a
    // document with no markups needs no restore point even if it has commits.
    return { offer: false, reason: "nothing-to-commit", message: "", markupCount };
  }

  const head = await headCommit(store);
  if (!head) {
    return {
      offer: true,
      reason: "never-committed",
      message:
        `${operation} replaces this document's underlying sheet. ${markupCount} markup(s) have never been ` +
        `committed, and afterwards a restore point could no longer be made against the sheet they were ` +
        `drawn on. Commit first?`,
      markupCount,
    };
  }

  if (!(await hasUncommittedChanges(store, markups))) {
    return { offer: false, reason: "no-changes", message: "", markupCount };
  }

  return {
    offer: true,
    reason: "uncommitted-changes",
    message:
      `${operation} replaces this document's underlying sheet. There are changes since ${head.version}, ` +
      `and afterwards a restore point could no longer be made against the sheet they were drawn on. ` +
      `Commit first?`,
    markupCount,
  };
}

/**
 * True when the live markups differ from the tip commit.
 *
 * ⚠ An empty document with no history counts as UNCHANGED, not changed. The
 * alternative — treating "nothing vs nothing" as a difference — would make a
 * brand-new document offer a commit of zero markups.
 */
export async function hasUncommittedChanges(
  store: VersionStore,
  markups: readonly Markup[],
): Promise<boolean> {
  const head = await headCommit(store);
  if (!head) return markups.length > 0;

  const entries = await store.getEntries(head.hash);
  if (entries.length !== markups.length) return true;

  const committed = new Map(entries.map((e) => [e.markupId, e.blobHash]));
  for (const m of markups) {
    const was = committed.get(m.id);
    // A new id, or the same id with different content.
    if (was === undefined) return true;
    if (was !== (await sha256Hex(canonicalJson(m)))) return true;
  }
  return false;
}

/**
 * Whether an autosave tick should commit.
 *
 * ⚠⚠ **This returns `false` unless the user opted in, and that default is the
 * whole point of §H2.5.** It is a one-line function on purpose: the temptation
 * is to make auto-commit "smart" — commit every N minutes, or on every tenth
 * change — and each of those reinvents the history-of-noise the explicit-commit
 * rule exists to prevent. Off, or exactly what the user asked for.
 */
export function shouldAutoCommit(settings: { autoCommit: boolean }, changed: boolean): boolean {
  return settings.autoCommit && changed;
}

/** The message an auto-commit records, so the history says where it came from. */
export const AUTO_COMMIT_MESSAGE = "Autosave";
